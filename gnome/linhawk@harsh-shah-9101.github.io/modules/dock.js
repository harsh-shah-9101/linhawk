// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "macOS Style Dock" + "Taskbar Dock Animation":
// a floating pill at the bottom of the primary monitor with pinned and
// running apps, magnifying icons (max 130 %, effect radius 100 px, cosine
// falloff as in the Windhawk mod), running dots, launch and attention
// bounces, hover labels, a right-click menu and three auto-hide modes:
//   never  - always shown, maximized windows stop above it
//   dodge  - hides when a window touches it (your Windhawk "hybrid" mode)
//   always - hidden until the pointer touches the bottom edge
// It also tells GNOME where each app's icon is, so the genie minimize
// animation pours windows into their own dock icon.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {getPointerWatcher} from 'resource:///org/gnome/shell/ui/pointerWatcher.js';

import {addChrome, removeChrome} from '../lib/util.js';

const MARGIN = 8;          // gap between the pill and the screen edge
const PAD = 8;             // pill padding around the icons
const ANIM = 220;          // ms, show/hide and un-magnify
const SEPARATOR_WIDTH = 13;

const WINDOW_TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY, Meta.WindowType.TOOLBAR, Meta.WindowType.SPLASHSCREEN];

function appWindows(app) {
    return app.get_windows().filter(w => !w.skip_taskbar &&
        w.get_window_type() !== Meta.WindowType.DESKTOP);
}

export class Dock {
    constructor(settings, ext) {
        this._settings = settings;
        this._ext = ext;
        this._base = settings.get_int('dock-icon-size');
        this._spacing = settings.get_int('dock-icon-spacing');
        this._maxScale = settings.get_int('dock-max-scale') / 100;
        this._radius = settings.get_int('dock-effect-radius');
        this._mode = settings.get_string('dock-autohide');
        this._full = Math.round(this._base * Math.max(this._maxScale, 1));
        this._slots = [];
        this._hidden = false;
        this._edgeReveal = false;
        this._menuOpen = false;
        this._timeouts = new Set();
        this._trackedWindows = new WeakSet();
    }

    enable() {
        this._tracker = Shell.WindowTracker.get_default();
        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();

        this._pill = new St.BoxLayout({
            name: 'linhawkDock',
            style_class: 'linhawk-dock',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.END,
            style: `background-color: rgba(28, 28, 30, ${this._settings.get_int('dock-background-opacity') / 100});` +
                `padding: 0 ${PAD}px; spacing: 0;`,
        });
        this._pill.set_height(this._base + 2 * PAD);
        addChrome(this._pill, {affectsInputRegion: true, affectsStruts: false});

        // Reserve space for maximized windows only when the dock never hides.
        if (this._mode === 'never') {
            this._strut = new St.Widget({reactive: false, opacity: 0});
            addChrome(this._strut, {affectsStruts: true, affectsInputRegion: false});
        }

        this._menuManager = new PopupMenu.PopupMenuManager(this._pill);
        this._label = new St.Label({style_class: 'linhawk-dock-label', opacity: 0, visible: false});
        Main.uiGroup.add_child(this._label);

        this._pill.connect('motion-event', (_a, event) => {
            const [x] = event.get_coords();
            this._magnify(x);
            return Clutter.EVENT_PROPAGATE;
        });
        this._pill.connect('leave-event', () => {
            this._unmagnify();
            return Clutter.EVENT_PROPAGATE;
        });
        this._pill.connect('notify::hover', () => this._queueVisibility());
        this._pill.connect('notify::width', () => this._place());

        this._favorites.connectObject('changed', () => this._queueRebuild(), this);
        this._appSystem.connectObject(
            'installed-changed', () => this._queueRebuild(),
            'app-state-changed', (_s, app) => this._onAppState(app), this);
        this._tracker.connectObject('notify::focus-app', () => this._updateIndicators(), this);
        global.display.connectObject(
            'window-created', (_d, win) => {
                this._trackWindow(win);
                this._queueIconGeometry();
                this._queueVisibility();
            },
            'restacked', () => this._queueVisibility(),
            'in-fullscreen-changed', () => this._updateFullscreen(),
            'window-demands-attention', (_d, win) => this._onAttention(win),
            'window-marked-urgent', (_d, win) => this._onAttention(win), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._queueVisibility(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        Main.overview.connectObject(
            'showing', () => this._setOverview(true),
            'hidden', () => this._setOverview(false), this);

        for (const actor of global.get_window_actors())
            this._trackWindow(actor.meta_window);

        if (this._mode !== 'never') {
            this._pointerWatch = getPointerWatcher().addWatch(100, (x, y) => this._onPointer(x, y));
        }

        this._rebuild();
        this._place();
        this._updateFullscreen();
        this._updateVisibility(false);
    }

    disable() {
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        this._pointerWatch?.remove();
        this._pointerWatch = null;
        this._favorites?.disconnectObject(this);
        this._appSystem?.disconnectObject(this);
        this._tracker?.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        for (const actor of global.get_window_actors())
            actor.meta_window?.disconnectObject(this);
        this._closeMenu();
        this._label?.destroy();
        this._label = null;
        removeChrome(this._strut);
        this._strut = null;
        removeChrome(this._pill);
        this._pill = null;
        this._slots = [];
    }

    // ---- helpers ------------------------------------------------------
    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
        return id;
    }

    _clearTimeout(id) {
        if (id && this._timeouts.has(id)) {
            GLib.source_remove(id);
            this._timeouts.delete(id);
        }
        return 0;
    }

    get _monitor() {
        return Main.layoutManager.primaryMonitor;
    }

    // ---- content ------------------------------------------------------
    _queueRebuild() {
        this._rebuildId = this._clearTimeout(this._rebuildId);
        this._rebuildId = this._timeout(50, () => {
            this._rebuildId = 0;
            this._rebuild();
        });
    }

    _onAppState(app) {
        const slot = this._slots.find(s => s.app === app);
        if (app.state === Shell.AppState.STARTING && slot)
            this._bounce(slot, 3, () => app.state === Shell.AppState.STARTING);
        // Apps appear and disappear when they start or quit.
        const pinned = this._favorites.isFavorite(app.get_id());
        if (!pinned && (!slot) !== (app.state === Shell.AppState.STOPPED))
            this._queueRebuild();
        else
            this._updateIndicators();
    }

    _apps() {
        const favorites = this._favorites.getFavorites();
        const running = this._appSystem.get_running()
            .filter(a => !favorites.includes(a) && appWindows(a).length > 0);
        return {favorites, running};
    }

    _rebuild() {
        if (!this._pill)
            return;
        this._closeMenu();
        this._pill.remove_all_children();
        this._slots = [];

        if (this._settings.get_boolean('dock-show-launchpad'))
            this._addSlot(null);

        const {favorites, running} = this._apps();
        favorites.forEach(app => this._addSlot(app));
        if (running.length > 0 && favorites.length > 0)
            this._pill.add_child(this._separator());
        running.forEach(app => this._addSlot(app));

        this._updateIndicators();
        this._queueIconGeometry();
    }

    _separator() {
        const height = Math.round(this._base * 0.7);
        const box = new St.Widget({width: SEPARATOR_WIDTH, height: this._base + 2 * PAD});
        const line = new St.Widget({style_class: 'linhawk-dock-separator', width: 1, height});
        line.set_position(Math.floor(SEPARATOR_WIDTH / 2), Math.round((this._base + 2 * PAD - height) / 2));
        box.add_child(line);
        return box;
    }

    _addSlot(app) {
        const base = this._base;
        const full = this._full;
        const slotW = base + this._spacing;
        const slotH = base + 2 * PAD;

        const slot = new St.Widget({reactive: true, width: slotW, height: slotH});
        let icon;
        if (app) {
            icon = app.create_icon_texture(full);
        } else {
            icon = new St.Bin({
                style_class: 'linhawk-dock-launchpad',
                width: full,
                height: full,
                child: new St.Icon({icon_name: 'view-app-grid-symbolic', icon_size: Math.round(full * 0.5)}),
            });
        }
        icon.set_size(full, full);
        icon.set_pivot_point(0.5, 1);
        icon.set_scale(base / full, base / full);
        icon.set_position(Math.round((slotW - full) / 2), slotH - PAD - full);
        slot.add_child(icon);

        const dot = new St.Widget({style_class: 'linhawk-dock-dot', width: 5, height: 5, visible: false});
        dot.set_position(Math.round((slotW - 5) / 2), slotH - 6);
        slot.add_child(dot);

        const entry = {app, slot, icon, dot, scale: 1, slotW};
        this._slots.push(entry);
        this._pill.add_child(slot);

        slot.connect('button-press-event', () => {
            icon.opacity = 170;
            return Clutter.EVENT_STOP;
        });
        slot.connect('button-release-event', (_a, event) => {
            icon.opacity = 255;
            this._onClick(entry, event.get_button());
            return Clutter.EVENT_STOP;
        });
        slot.connect('enter-event', () => this._showLabel(entry));
        slot.connect('leave-event', () => {
            icon.opacity = 255;
            this._hideLabel();
        });
        return entry;
    }

    _updateIndicators() {
        const focus = this._tracker.focus_app;
        for (const s of this._slots) {
            if (!s.app)
                continue;
            const running = s.app.state === Shell.AppState.RUNNING && appWindows(s.app).length > 0;
            s.dot.visible = running;
            s.dot.opacity = s.app === focus ? 255 : 150;
        }
    }

    // ---- layout -------------------------------------------------------
    _place() {
        if (!this._pill || !this._monitor)
            return;
        const m = this._monitor;
        const [, natW] = this._pill.get_preferred_width(-1);
        const h = this._base + 2 * PAD;
        this._pill.set_position(
            Math.round(m.x + (m.width - natW) / 2),
            m.y + m.height - h - MARGIN);
        if (this._strut) {
            this._strut.set_position(m.x, m.y + m.height - h - MARGIN);
            this._strut.set_size(m.width, h + MARGIN);
        }
        this._hiddenOffset = h + MARGIN + 4;
        if (this._hidden)
            this._pill.translation_y = this._hiddenOffset;
    }

    // Resting centre of each slot: the pill unmagnified, centred.
    _restCentres() {
        const m = this._monitor;
        const widths = this._pill.get_children().map(c => {
            const s = this._slots.find(e => e.slot === c);
            return s ? s.slotW : SEPARATOR_WIDTH;
        });
        const total = widths.reduce((a, b) => a + b, 0) + 2 * PAD;
        let x = m.x + (m.width - total) / 2 + PAD;
        const centres = new Map();
        this._pill.get_children().forEach((c, i) => {
            centres.set(c, x + widths[i] / 2);
            x += widths[i];
        });
        return centres;
    }

    _scaleFor(distance) {
        if (distance >= this._radius)
            return 1;
        const k = Math.cos((Math.PI / 2) * (distance / this._radius));
        return 1 + (this._maxScale - 1) * k * k;
    }

    _magnify(pointerX) {
        if (this._maxScale <= 1 || this._menuOpen)
            return;
        const centres = this._restCentres();
        for (const s of this._slots) {
            const scale = this._scaleFor(Math.abs(pointerX - centres.get(s.slot)));
            this._applyScale(s, scale, false);
        }
        this._magnified = true;
    }

    _unmagnify() {
        if (!this._magnified)
            return;
        this._magnified = false;
        for (const s of this._slots)
            this._applyScale(s, 1, true);
        this._queueIconGeometry();
    }

    _applyScale(s, scale, animate) {
        const base = this._base;
        const width = Math.round(s.slotW * scale);
        const iconScale = (base * scale) / this._full;
        const slotH = base + 2 * PAD;
        const iconX = Math.round((width - this._full) / 2);
        const dotX = Math.round((width - 5) / 2);
        s.scale = scale;
        if (animate) {
            const p = {duration: ANIM, mode: Clutter.AnimationMode.EASE_OUT_CUBIC};
            s.slot.ease({width, ...p});
            s.icon.ease({scale_x: iconScale, scale_y: iconScale, x: iconX, ...p});
            s.dot.ease({x: dotX, ...p});
        } else {
            s.slot.remove_all_transitions();
            s.icon.remove_transition('scale-x');
            s.icon.remove_transition('scale-y');
            s.icon.remove_transition('x');
            s.dot.remove_all_transitions();
            s.slot.width = width;
            s.icon.set_scale(iconScale, iconScale);
            s.icon.x = iconX;
            s.icon.y = slotH - PAD - this._full;
            s.dot.x = dotX;
        }
    }

    // ---- icon geometry for the genie animation ------------------------
    _queueIconGeometry() {
        this._geometryId = this._clearTimeout(this._geometryId);
        this._geometryId = this._timeout(ANIM + 50, () => {
            this._geometryId = 0;
            this._updateIconGeometry();
        });
    }

    _updateIconGeometry() {
        if (!this._pill)
            return;
        const centres = this._restCentres();
        const m = this._monitor;
        const y = m.y + m.height - MARGIN - PAD - this._base;
        for (const s of this._slots) {
            if (!s.app)
                continue;
            const cx = centres.get(s.slot);
            const rect = new Mtk.Rectangle({
                x: Math.round(cx - this._base / 2), y: Math.round(y),
                width: this._base, height: this._base,
            });
            for (const w of appWindows(s.app))
                w.set_icon_geometry(rect);
        }
    }

    // ---- clicks -------------------------------------------------------
    _onClick(entry, button) {
        const app = entry.app;
        if (!app) {
            const siri = this._ext?.getModule?.('siri');
            if (siri) {
                siri.openLaunchpad();
                return;
            }
            if (Main.overview.visible)
                Main.overview.hide();
            else
                Main.overview.showApps();
            return;
        }
        if (button === Clutter.BUTTON_SECONDARY) {
            this._openMenu(entry);
            return;
        }
        if (button === Clutter.BUTTON_MIDDLE) {
            this._launchNew(entry);
            return;
        }

        const windows = appWindows(app);
        if (windows.length === 0) {
            this._launchNew(entry);
            return;
        }

        const focused = this._tracker.focus_app === app;
        if (focused && this._settings.get_boolean('dock-click-minimizes')) {
            const visible = windows.filter(w => !w.minimized && w.can_minimize());
            if (visible.length > 0) {
                visible.forEach(w => w.minimize());
                return;
            }
        }
        if (focused && windows.length > 1) {
            // Cycle through the app's windows, like macOS with several windows.
            const next = windows[windows.length - 1];
            Main.activateWindow(next);
            return;
        }
        // Bring back every minimized window, then focus the most recent one.
        windows.filter(w => w.minimized).reverse().forEach(w => w.unminimize());
        Main.activateWindow(windows[0]);
    }

    _launchNew(entry) {
        const app = entry.app;
        if (app.can_open_new_window())
            app.open_new_window(-1);
        else
            app.activate();
        if (app.state !== Shell.AppState.RUNNING || appWindows(app).length === 0)
            this._bounce(entry, 2);
        if (Main.overview.visible)
            Main.overview.hide();
    }

    // ---- bounce -------------------------------------------------------
    _bounce(entry, times, keepGoing = null) {
        if (!this._settings.get_boolean('dock-bounce') || entry.bouncing)
            return;
        entry.bouncing = true;
        const height = this._base * 0.55;
        const step = remaining => {
            if (!this._pill || !entry.icon.get_stage()) {
                entry.bouncing = false;
                return;
            }
            entry.icon.ease({
                translation_y: -height,
                duration: 260,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => entry.icon.ease({
                    translation_y: 0,
                    duration: 360,
                    mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                    onComplete: () => {
                        const more = remaining > 1 || (keepGoing?.() && remaining > -6);
                        if (more)
                            step(remaining - 1);
                        else
                            entry.bouncing = false;
                    },
                }),
            });
        };
        // Make sure the dock is visible while it bounces.
        this._forceShow(times * 650);
        step(times);
    }

    _onAttention(win) {
        const app = this._tracker.get_window_app(win);
        if (!app || this._tracker.focus_app === app)
            return;
        const entry = this._slots.find(s => s.app === app);
        if (entry)
            this._bounce(entry, 3);
    }

    // ---- hover label --------------------------------------------------
    _showLabel(entry) {
        if (this._menuOpen || !this._label)
            return;
        this._label.text = entry.app ? entry.app.get_name() : 'Applications';
        this._label.visible = true;
        this._labelEntry = entry;
        this._labelId = this._clearTimeout(this._labelId);
        this._labelId = this._timeout(40, () => {
            this._labelId = 0;
            if (!this._label || this._labelEntry !== entry)
                return;
            const [sx] = entry.slot.get_transformed_position();
            const [sw] = entry.slot.get_transformed_size();
            const [, lw] = this._label.get_preferred_width(-1);
            const [, lh] = this._label.get_preferred_height(-1);
            const top = this._pill.y + this._pill.translation_y - (this._base * (this._maxScale - 1)) - lh - 10;
            this._label.set_position(Math.round(sx + sw / 2 - lw / 2), Math.round(top));
            this._label.ease({opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        });
    }

    _hideLabel() {
        this._labelEntry = null;
        this._labelId = this._clearTimeout(this._labelId);
        this._label?.ease({
            opacity: 0, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._label && !this._labelEntry)
                    this._label.visible = false;
            },
        });
    }

    // ---- menu ---------------------------------------------------------
    _openMenu(entry) {
        this._closeMenu();
        this._hideLabel();
        this._unmagnify();
        const app = entry.app;
        const menu = new PopupMenu.PopupMenu(entry.icon, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('linhawk-dock-menu');

        const windows = appWindows(app);
        for (const w of windows) {
            const title = w.get_title() || app.get_name();
            menu.addAction(title.length > 60 ? `${title.slice(0, 57)}…` : title, () => Main.activateWindow(w));
        }
        if (windows.length > 0)
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        if (app.can_open_new_window())
            menu.addAction('New Window', () => this._launchNew(entry));
        const id = app.get_id();
        if (this._favorites.isFavorite(id))
            menu.addAction('Remove from Dock', () => this._favorites.removeFavorite(id));
        else
            menu.addAction('Keep in Dock', () => this._favorites.addFavorite(id));
        if (windows.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction('Quit', () => app.request_quit());
        }

        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menuManager.addMenu(menu);
        menu.connect('open-state-changed', (_m, open) => {
            this._menuOpen = open;
            if (!open) {
                this._timeout(0, () => {
                    if (this._menu === menu)
                        this._closeMenu();
                });
            }
            this._queueVisibility();
        });
        this._menu = menu;
        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _closeMenu() {
        const menu = this._menu;
        this._menu = null;
        this._menuOpen = false;
        if (!menu)
            return;
        try {
            this._menuManager?.removeMenu(menu);
        } catch (e) {
            // already removed
        }
        menu.destroy();
    }

    // ---- auto-hide ----------------------------------------------------
    _trackWindow(win) {
        if (!win || this._trackedWindows.has(win))
            return;
        this._trackedWindows.add(win);
        win.connectObject(
            'position-changed', () => this._queueVisibility(),
            'size-changed', () => this._queueVisibility(),
            'notify::minimized', () => {
                this._queueVisibility();
                this._updateIndicators();
            },
            'unmanaged', () => {
                win.disconnectObject(this);
                this._queueVisibility();
            }, this);
    }

    _dockRect() {
        const m = this._monitor;
        const centres = [...this._restCentres().values()];
        const w = centres.length ? (centres[centres.length - 1] - centres[0]) + this._base + this._spacing + 2 * PAD : 0;
        const h = this._base + 2 * PAD;
        return {x: m.x + (m.width - w) / 2, y: m.y + m.height - h - MARGIN, w, h: h + MARGIN};
    }

    _windowOverlaps() {
        const r = this._dockRect();
        const workspace = global.workspace_manager.get_active_workspace();
        const monitorIndex = Main.layoutManager.primaryIndex;
        return workspace.list_windows().some(w => {
            if (w.minimized || !w.showing_on_its_workspace() || w.get_monitor() !== monitorIndex)
                return false;
            if (!WINDOW_TYPES.includes(w.get_window_type()))
                return false;
            const f = w.get_frame_rect();
            return f.x < r.x + r.w && f.x + f.width > r.x && f.y < r.y + r.h && f.y + f.height > r.y;
        });
    }

    _shouldHide() {
        if (this._mode === 'never' || this._forced)
            return false;
        if (this._pill.hover || this._menuOpen || this._edgeReveal)
            return false;
        if (this._mode === 'always')
            return true;
        return this._windowOverlaps();
    }

    _queueVisibility() {
        if (this._visibilityId)
            return;
        this._visibilityId = this._timeout(120, () => {
            this._visibilityId = 0;
            this._updateVisibility(true);
        });
    }

    _updateVisibility(animate) {
        if (!this._pill)
            return;
        if (this._edgeReveal && !this._pill.hover && !this._menuOpen) {
            // The pointer came from the edge and has left again.
            const [, py] = global.get_pointer();
            const m = this._monitor;
            if (py < m.y + m.height - this._base - 2 * PAD - MARGIN - 4)
                this._edgeReveal = false;
        }
        const hide = this._shouldHide();
        if (hide === this._hidden)
            return;
        this._hidden = hide;
        if (hide) {
            this._unmagnify();
            this._hideLabel();
        }
        this._pill.remove_transition('translation-y');
        const target = hide ? this._hiddenOffset : 0;
        if (!hide)
            this._pill.visible = !this._inFullscreen && !this._inOverview;
        if (!animate) {
            this._pill.translation_y = target;
            this._pill.visible = !hide && !this._inFullscreen && !this._inOverview;
            return;
        }
        this._pill.ease({
            translation_y: target,
            duration: ANIM + 80,
            mode: hide ? Clutter.AnimationMode.EASE_IN_CUBIC : Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                // A hidden dock must not keep its input region (X11).
                if (this._pill && this._hidden)
                    this._pill.visible = false;
            },
        });
    }

    _onPointer(x, y) {
        if (!this._pill || !this._hidden || this._inFullscreen || this._inOverview)
            return;
        const m = this._monitor;
        if (x < m.x || x >= m.x + m.width || y < m.y + m.height - 2 || y > m.y + m.height)
            return;
        const r = this._dockRect();
        if (x < r.x - 40 || x > r.x + r.w + 40)
            return;
        this._edgeReveal = true;
        this._updateVisibility(true);
        // Hide again if the pointer leaves without using the dock.
        this._edgeId = this._clearTimeout(this._edgeId);
        this._edgeId = this._timeout(1200, () => {
            this._edgeId = 0;
            if (this._pill && !this._pill.hover) {
                this._edgeReveal = false;
                this._updateVisibility(true);
            }
        });
    }

    _forceShow(ms) {
        this._forced = true;
        this._updateVisibility(true);
        this._forceId = this._clearTimeout(this._forceId);
        this._forceId = this._timeout(ms, () => {
            this._forceId = 0;
            this._forced = false;
            this._queueVisibility();
        });
    }

    _updateFullscreen() {
        this._inFullscreen = !!this._monitor?.inFullscreen;
        this._syncShown();
    }

    _setOverview(shown) {
        this._inOverview = shown;
        if (shown) {
            this._closeMenu();
            this._hideLabel();
            this._unmagnify();
        }
        this._syncShown();
    }

    _syncShown() {
        if (!this._pill)
            return;
        const visible = !this._inFullscreen && !this._inOverview && !this._hidden;
        if (visible && !this._pill.visible) {
            this._pill.visible = true;
            this._pill.opacity = 0;
            this._pill.ease({opacity: 255, duration: ANIM, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        } else if (!visible) {
            this._pill.visible = false;
        }
        if (this._strut)
            this._strut.visible = !this._inFullscreen;
    }
}
