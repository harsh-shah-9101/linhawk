// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "macOS Style Dock" + "Taskbar Dock Animation" with your Windhawk
// settings: a floating dock at the bottom of the primary monitor.
//
//  - Files first, then pinned apps, a divider, running apps, a divider and
//    the Trash at the end (empty / full icon, right-click to empty it).
//  - Every icon sits on a rounded tile like the mod's "Squircle Icons": an
//    icon that is a tile already is cropped to fill it, any other shape is
//    shrunk to 72 % onto a dark tile (a light one when its outline is dark),
//    with vibrance 125, a sheen, lit edges and a drop shadow, drawn at the
//    fully magnified size so it stays sharp while it grows.
//  - Magnification with a cosine falloff (max 130 %, radius 100 px), as in
//    Taskbar Dock Animation; neighbours are pushed aside and the dock
//    stretches to fit.
//  - Mac or Windows 11 activity indicators, launch / attention bounce,
//    icons darken while pressed, pill tooltips with a tail.
//  - The dock look ("Dock Color" + "Liquid Glass"): an Apple squircle in
//    #333333 at 15 %, the MacOS Style border (glows along the top and bottom,
//    a light line inside them, a dark line outside the sides) and Liquid
//    Glass "Reflection": the 17 px rim refracts what is behind the dock.
//  - Auto-hide: never, hybrid (hides while a window is maximized: your
//    Windhawk setting), dodge (hides when a window touches it) or always.
//    A hidden dock comes back when the pointer touches the bottom edge.
//  - Right-click the dock (outside the icons) for "Dock Settings".
// It also tells GNOME where each app's icon is, so the genie minimize
// animation pours windows into their own dock icon.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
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

import {accentColor, addChrome, parseColor, removeChrome} from '../lib/util.js';
import * as Look from './dockLook.js';

const ANIM = 220;              // ms: show / hide and un-magnify
const DIVIDER_WIDTH = 1;
const ICON_FILL = 0.8;         // a macOS icon fills 824 of its 1024 px tile
const LAUNCH_BOUNCE = 0.4;     // bounce height, of the icon size (Windhawk kLaunchBounceHeight)
const FILES_IDS = ['org.gnome.Nautilus.desktop', 'nautilus.desktop', 'org.gnome.Files.desktop',
    'nemo.desktop', 'org.kde.dolphin.desktop', 'thunar.desktop'];

const WINDOW_TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY, Meta.WindowType.TOOLBAR, Meta.WindowType.SPLASHSCREEN];

function appWindows(app) {
    return app.get_windows().filter(w => !w.skip_taskbar &&
        w.get_window_type() !== Meta.WindowType.DESKTOP);
}

// GNOME 49 replaced get_maximized() with is_maximized().
function isMaximized(win) {
    if (typeof win.is_maximized === 'function')
        return win.is_maximized();
    const flags = win.get_maximized?.() ?? 0;
    return (flags & Meta.MaximizeFlags.VERTICAL) !== 0;
}

function prefersDark() {
    try {
        const s = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        return s.get_string('color-scheme') === 'prefer-dark';
    } catch (e) {
        return true;
    }
}

function rgba([r, g, b], a) {
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a.toFixed(3)})`;
}

function lightness([r, g, b]) {
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mix([r, g, b], [r2, g2, b2], t) {
    return [r + (r2 - r) * t, g + (g2 - g) * t, b + (b2 - b) * t];
}

export class Dock {
    constructor(settings, ext) {
        this._settings = settings;
        this._ext = ext;
        const s = settings;
        this._base = s.get_int('dock-icon-size');
        this._spacing = s.get_int('dock-icon-spacing');
        this._padX = s.get_int('dock-padding-h');
        this._padY = s.get_int('dock-padding-v');
        this._maxScale = Math.max(1, s.get_int('dock-max-scale') / 100);
        this._radius = s.get_int('dock-effect-radius');
        this._mode = s.get_string('dock-autohide');
        this._full = Math.round(this._base * this._maxScale);
        this._gap = Math.max(4, Math.round(this._base / 7));       // dock to screen edge
        this._pillH = this._base + 2 * this._padY;
        this._extra = Math.ceil(this._base * (this._maxScale - 1)) + Math.ceil(this._base * LAUNCH_BOUNCE) + 4;
        this._slots = [];
        this._hidden = false;
        this._edgeReveal = false;
        this._menuOpen = false;
        this._timeouts = new Set();
        this._trackedWindows = new WeakSet();
        this._trashFull = false;
        this._theme = this._makeTheme();
    }

    enable() {
        this._tracker = Shell.WindowTracker.get_default();
        this._appSystem = Shell.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();

        // The container is taller than the dock, so magnified icons stay
        // under the pointer (as the Windhawk mod makes the taskbar taller).
        this._actor = new St.Widget({
            name: 'linhawkDockArea',
            reactive: true,
            track_hover: true,
            height: this._pillH + this._extra,
        });
        this._pill = new St.BoxLayout({
            name: 'linhawkDock',
            reactive: false,
            style: this._theme.pill,
            height: this._pillH,
            y: this._extra,
        });
        // Under the icons: the glass (what is behind, refracted) and the plate
        // (tint, border and glows).
        this._buildGlass();
        this._platePad = this._theme.look.shadow ? 10 : 2;
        this._plate = Look.canvas(1, 1, (cr, w, h) => {
            const p = this._platePad;
            Look.drawPlate(cr, w - 2 * p, h - 2 * p, p, this._theme.look);
        });
        this._actor.add_child(this._plate);
        this._actor.add_child(this._pill);
        addChrome(this._actor, {affectsInputRegion: true, affectsStruts: false});

        // Reserve space for maximized windows only when the dock never hides.
        if (this._mode === 'never') {
            this._strut = new St.Widget({reactive: false, opacity: 0});
            addChrome(this._strut, {affectsStruts: true, affectsInputRegion: false});
        }

        this._menuManager = new PopupMenu.PopupMenuManager(this._actor);
        this._buildTooltip();

        this._actor.connect('motion-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [, ay] = this._actor.get_transformed_position();
            // Above the dock (the magnification room) only keeps icons big.
            if (y >= ay + this._extra - this._base * (this._maxScale - 1) - 2 || this._magnified)
                this._magnify(x);
            return Clutter.EVENT_PROPAGATE;
        });
        this._actor.connect('leave-event', () => {
            this._unmagnify();
            return Clutter.EVENT_PROPAGATE;
        });
        this._actor.connect('button-release-event', (_a, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._openDockMenu();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._actor.connect('notify::hover', () => this._queueVisibility());
        this._actor.connect('notify::translation-y', () => this._syncGlass());
        St.Settings.get().connectObject('notify::gtk-icon-theme', () => {
            Look.forgetIcons();
            this._queueRebuild();
        }, this);
        this._pill.connect('notify::width', () => this._place());

        this._favorites.connectObject('changed', () => this._queueRebuild(), this);
        this._appSystem.connectObject(
            'installed-changed', () => this._queueRebuild(),
            'app-state-changed', (_s, app) => this._onAppState(app), this);
        this._tracker.connectObject('notify::focus-app', () => this._updateIndicators(true), this);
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

        if (this._mode !== 'never')
            this._pointerWatch = getPointerWatcher().addWatch(100, (x, y) => this._onPointer(x, y));

        if (this._settings.get_boolean('dock-trash'))
            this._watchTrash();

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
        this._trashMonitor?.cancel();
        this._trashMonitor = null;
        this._favorites?.disconnectObject(this);
        this._appSystem?.disconnectObject(this);
        this._tracker?.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        for (const actor of global.get_window_actors())
            actor.meta_window?.disconnectObject(this);
        this._closeMenu();
        this._tooltip?.destroy();
        this._tooltip = null;
        removeChrome(this._strut);
        this._strut = null;
        removeChrome(this._actor);
        this._actor = null;
        this._pill = null;
        this._plate = null;
        this._glass = null;
        this._glassClone = null;
        this._slots = [];
    }

    // ---- theme --------------------------------------------------------
    _makeTheme() {
        const s = this._settings;
        const dark = prefersDark();
        const kind = s.get_string('dock-background');
        let fill;
        if (kind === 'light' || (kind === 'system' && !dark))
            fill = [0.8, 0.8, 0.8];
        else if (kind === 'accent')
            fill = accentColor().slice(0, 3);
        else if (kind === 'custom')
            fill = parseColor(s.get_string('dock-background-color'), [0.2, 0.2, 0.2, 1]).slice(0, 3);
        else
            fill = [0.2, 0.2, 0.2];                 // #333333
        const none = kind === 'none';
        const opacityPercent = none ? 0 : s.get_int('dock-background-opacity');
        const light = Look.lightnessOf(fill) > 0.55;
        const look = {
            fill,
            opacity: opacityPercent / 100,
            opacityPercent,
            glass: s.get_string('dock-liquid-glass') !== 'off',
            border: s.get_string('dock-border'),
            glow: none ? 0 : s.get_int('dock-glow') / 100,
            glowSize: 0.12,
            radius: Math.round(this._pillH * s.get_int('dock-corner-radius') / 100),
            shadow: s.get_boolean('dock-shadow'),
        };
        // Dots and dividers: lightness 0.9 at 125/255, dividers at 3/4 of it.
        const ink = light ? [0.1, 0.1, 0.1] : [0.9, 0.9, 0.9];
        const markAlpha = 125 / 255;

        // Squircle tiles: "Prefer Dark" picks #333333 or #EEEEEE per icon;
        // the fixed colours are used when an icon cannot be read.
        const tileKind = s.get_string('dock-tile-color');
        let tile;
        if (tileKind === 'light' || (tileKind === 'system' && !dark))
            tile = parseColor('#EEEEEE');
        else if (tileKind === 'custom')
            tile = parseColor(s.get_string('dock-tile-custom'), [1, 1, 1, 1]);
        else
            tile = parseColor('#333333');

        return {
            pill: `padding: 0 ${Math.max(0, this._padX - Math.round(this._spacing / 2))}px; spacing: 0;`,
            look,
            mark: rgba(ink, markAlpha * 0.75),
            dot: rgba(ink, markAlpha),
            accent: rgba(accentColor(), 1),
            tile: rgba(tile, 1),
            tileColor: tile.slice(0, 3),
            tileKind: tileKind === 'system' ? (dark ? 'dark' : 'light') : tileKind,
            tileLight: lightness(tile) > 0.55,
        };
    }

    // Liquid Glass: a copy of the windows and the wallpaper, moved so it
    // lines up with the screen, seen through the glass shader.
    _buildGlass() {
        const look = this._theme.look;
        if (!look.glass)
            return;
        try {
            const s = this._settings;
            const glass = new St.Widget({reactive: false, clip_to_allocation: true, y: this._extra});
            const clone = new Clutter.Clone({source: global.window_group, reactive: false});
            glass.add_child(clone);
            glass.add_effect_with_name('linhawk-glass', new Look.GlassEffect({
                // The plate is a squircle: its corners reach further in.
                radius: look.radius * 1.2,
                rim: s.get_int('dock-glass-depth'),
                strength: s.get_int('dock-glass-strength') / 100,
                tint: [...look.fill, look.opacity],
                cap: s.get_int('dock-brightness-limit') / 100,
                blur: 1.8,
            }));
            this._actor.add_child(glass);
            this._glass = glass;
            this._glassClone = clone;
        } catch (e) {
            console.warn(`LinHawk dock: no Liquid Glass: ${e.message}`);
            this._glass = null;
            look.glass = false;
        }
    }

    _syncGlass() {
        if (!this._actor || !this._pill)
            return;
        const w = this._pill.width || this._pill.get_preferred_width(-1)[1];
        const h = this._pillH;
        if (this._plate) {
            const p = this._platePad;
            this._plate.set_position(-p, this._extra - p);
            if (this._plate.width !== w + 2 * p || this._plate.height !== h + 2 * p) {
                this._plate.set_size(w + 2 * p, h + 2 * p);
                this._plate.queue_repaint();
            }
        }
        if (!this._glass)
            return;
        this._glass.set_size(w, h);
        const group = global.window_group;
        const [gw, gh] = group.get_size();
        this._glassClone.set_size(gw || global.stage.width, gh || global.stage.height);
        const x = this._actor.x + this._actor.translation_x;
        const y = this._actor.y + this._actor.translation_y + this._extra;
        this._glassClone.set_position(group.x - x, group.y - y);
    }

    _tileStyle() {
        const s = this._settings;
        const f = this._full;
        const r = Math.round(f * s.get_int('dock-tile-radius') / 100);
        const shadow = s.get_int('dock-tile-shadow') / 100;
        // Lit from the top left: top 25 % white, left 15 %, right 5 %,
        // bottom 10 % black (the Windhawk tile defaults).
        let style = `background-color: ${this._theme.tile}; border-radius: ${r}px;` +
            ` border: ${Math.max(1, Math.round(f / 64))}px solid;` +
            ' border-top-color: rgba(255, 255, 255, 0.25); border-left-color: rgba(204, 204, 204, 0.15);' +
            ' border-right-color: rgba(204, 204, 204, 0.05); border-bottom-color: rgba(0, 0, 0, 0.10);';
        if (shadow > 0)
            style += ` box-shadow: 0 ${Math.round(f * 0.05)}px ${Math.round(f * 0.12)}px 0 rgba(0, 0, 0, ${shadow.toFixed(2)});`;
        return {style, radius: r};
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
        // Unpinned apps appear and disappear when they start or quit.
        const pinned = this._favorites.isFavorite(app.get_id()) || app === this._filesApp;
        if (!pinned && (!slot) !== (app.state === Shell.AppState.STOPPED))
            this._queueRebuild();
        else
            this._updateIndicators(true);
    }

    _findFiles() {
        if (!this._settings.get_boolean('dock-files-first'))
            return null;
        for (const id of FILES_IDS) {
            const app = this._appSystem.lookup_app(id);
            if (app)
                return app;
        }
        return null;
    }

    _rebuild() {
        if (!this._pill)
            return;
        this._closeMenu();
        this._hideTooltip();
        this._pill.remove_all_children();
        this._slots = [];

        this._filesApp = this._findFiles();
        const files = this._filesApp;
        const favorites = this._favorites.getFavorites().filter(a => a !== files);
        const running = this._appSystem.get_running()
            .filter(a => a !== files && !favorites.includes(a) && appWindows(a).length > 0);

        if (this._settings.get_boolean('dock-show-launchpad'))
            this._addSlot('launchpad');
        if (files)
            this._addSlot('app', files);
        favorites.forEach(app => this._addSlot('app', app));
        if (running.length > 0 && (favorites.length > 0 || files))
            this._pill.add_child(this._divider());
        running.forEach(app => this._addSlot('app', app));
        if (this._settings.get_boolean('dock-trash')) {
            if (this._settings.get_boolean('dock-trash-divider'))
                this._pill.add_child(this._divider());
            this._trashSlot = this._addSlot('trash');
            this._updateTrashIcon();
        }

        this._updateIndicators(false);
        this._queueIconGeometry();
    }

    // The mod leaves 1.25 x the spacing between an icon and the line; the
    // slots already bring half of it.
    get _dividerSpace() {
        return Math.round(this._spacing * 0.75) * 2 + DIVIDER_WIDTH;
    }

    _divider() {
        const w = this._dividerSpace;
        const height = this._pillH - 2 * Math.round(this._padY * 0.7);
        const box = new St.Widget({width: w, height: this._pillH});
        box._linhawkDivider = true;
        const line = new St.Widget({
            style: `background-color: ${this._theme.mark};`,
            width: DIVIDER_WIDTH,
            height,
        });
        line.set_position(Math.floor((w - DIVIDER_WIDTH) / 2), Math.round((this._pillH - height) / 2));
        box.add_child(line);
        return box;
    }

    _makeIcon(kind, app) {
        const full = this._full;
        const squircle = this._settings.get_boolean('dock-squircle-icons');
        if (squircle && kind !== 'launchpad') {
            let tile = null;
            try {
                tile = this._makeTile(kind === 'app' ? app.get_icon() : this._trashGIcon());
            } catch (e) {
                console.warn(`LinHawk dock tile: ${e.message}`);
            }
            if (tile)
                return tile;
        }
        const box = new St.Widget({width: full, height: full});

        let inner;
        if (kind === 'app') {
            inner = app.create_icon_texture(squircle ? Math.round(full * ICON_FILL) : full);
        } else if (kind === 'trash') {
            inner = new St.Icon({icon_name: 'user-trash', icon_size: squircle ? Math.round(full * ICON_FILL) : full});
        } else {
            inner = new St.Icon({
                icon_name: 'view-app-grid-symbolic',
                icon_size: Math.round(full * 0.5),
                style: 'color: #ffffff;',
            });
        }

        if (squircle || kind === 'launchpad') {
            const {style, radius} = this._tileStyle();
            const tile = new St.Widget({width: full, height: full, style});
            if (kind === 'launchpad') {
                tile.style = `${style} background-gradient-direction: vertical;` +
                    ' background-gradient-start: #5b6cff; background-gradient-end: #b45cff;';
            }
            box.add_child(tile);
            const sheen = this._settings.get_int('dock-tile-sheen') / 100;
            if (sheen > 0) {
                box.add_child(new St.Widget({
                    width: full,
                    height: Math.round(full * 0.5),
                    style: `border-radius: ${radius}px ${radius}px 0 0; background-gradient-direction: vertical;` +
                        ` background-gradient-start: rgba(255, 255, 255, ${sheen.toFixed(2)});` +
                        ' background-gradient-end: rgba(255, 255, 255, 0);',
                }));
            }
            const size = kind === 'launchpad' ? Math.round(full * 0.5) : Math.round(full * ICON_FILL);
            inner.set_size(size, size);
            inner.set_position(Math.round((full - size) / 2), Math.round((full - size) / 2));
        } else {
            inner.set_size(full, full);
        }
        box.add_child(inner);
        box._inner = inner;
        return box;
    }

    _trashGIcon() {
        return new Gio.ThemedIcon({name: this._trashFull ? 'user-trash-full' : 'user-trash'});
    }

    // One drawing: the drop shadow, the tile colour (for shapes), the icon
    // (cropped to the tile when it is a tile already), then the sheen and
    // the lit edges.
    _makeTile(gicon) {
        const info = Look.analyzeIcon(gicon);
        if (!info)
            return null;
        const s = this._settings;
        const t = this._full;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const face = Look.facePicture(info, Math.round(t * scale), s.get_int('dock-tile-vibrance'));
        if (!face)
            return null;
        const r = Math.round(t * s.get_int('dock-tile-radius') / 100);
        const shadow = s.get_int('dock-tile-shadow') / 100;
        const sheen = s.get_int('dock-tile-sheen') / 100;
        const blur = 0.027 * t, drop = 0.0225 * t;
        const m = Math.ceil(blur + drop) + 2;
        const fill = info.tile ? null
            : Look.tileFill(this._theme.tileKind, info.outline, this._theme.tileColor);

        const box = new St.Widget({width: t, height: t});
        const area = Look.canvas(t + 2 * m, t + 2 * m, cr => {
            cr.translate(m, m);
            if (shadow > 0) {
                for (let i = 3; i >= 1; i--) {
                    const g = blur * i / 3;
                    Look.roundRect(cr, -g, drop - g, t + 2 * g, t + 2 * g, r + g);
                    cr.setSourceRGBA(0, 0, 0, shadow / 3);
                    cr.fill();
                }
            }
            if (fill)
                Look.drawTileBack(cr, t, r, fill);
            cr.save();
            Look.roundRect(cr, 0, 0, t, t, r);
            cr.clip();
            Look.drawFace(cr, face, t);
            cr.restore();
            Look.drawTileFront(cr, t, r, {sheen});
        });
        area.set_position(-m, -m);
        box.add_child(area);
        box._inner = null;
        return box;
    }

    _swapIcon(entry) {
        const old = entry.icon;
        const icon = this._makeIcon(entry.kind, entry.app);
        icon.set_pivot_point(0.5, 1);
        icon.set_scale(old.scale_x, old.scale_y);
        icon.set_position(old.x, old.y);
        icon.translation_y = old.translation_y;
        entry.slot.replace_child(old, icon);
        entry.icon = icon;
    }

    _addSlot(kind, app = null) {
        const base = this._base;
        const full = this._full;
        const slotW = base + this._spacing;
        const slotH = this._pillH;

        const slot = new St.Widget({reactive: true, width: slotW, height: slotH});
        const icon = this._makeIcon(kind, app);
        icon.set_pivot_point(0.5, 1);
        icon.set_scale(base / full, base / full);
        icon.set_position(Math.round((slotW - full) / 2), slotH - this._padY - full);
        slot.add_child(icon);

        const dot = new St.Widget({visible: false});
        slot.add_child(dot);

        const entry = {kind, app, slot, icon, dot, scale: 1, slotW};
        this._styleDot(entry, false);
        this._slots.push(entry);
        this._pill.add_child(slot);

        slot.connect('button-press-event', () => {
            this._shade(entry, true);
            return Clutter.EVENT_STOP;
        });
        slot.connect('button-release-event', (_a, event) => {
            this._shade(entry, false);
            this._onClick(entry, event.get_button());
            return Clutter.EVENT_STOP;
        });
        slot.connect('enter-event', () => this._showTooltip(entry));
        slot.connect('leave-event', () => {
            this._shade(entry, false);
            this._hideTooltip();
        });
        return entry;
    }

    _shade(entry, on) {
        if (!this._settings.get_boolean('dock-shade-click'))
            return;
        const name = 'linhawk-shade';
        const has = entry.icon.get_effect(name);
        if (on && !has) {
            const effect = new Clutter.BrightnessContrastEffect();
            effect.set_brightness(-0.25);
            entry.icon.add_effect_with_name(name, effect);
        } else if (!on && has) {
            entry.icon.remove_effect_by_name(name);
        }
    }

    // Mac: a small dot under every running app. Windows 11: a short bar,
    // wider and in the accent colour for the focused app.
    _styleDot(entry, focused) {
        const style = this._settings.get_string('dock-indicators');
        const dot = entry.dot;
        const slotW = Math.round(entry.slotW * entry.scale);
        if (style === 'windows') {
            const w = focused ? Math.round(this._base * 0.35) : Math.round(this._base * 0.12);
            dot.style = `background-color: ${focused ? this._theme.accent : this._theme.dot}; border-radius: 2px;`;
            dot.set_size(w, 3);
            dot.set_position(Math.round((slotW - dot.width) / 2),
                this._pillH - Math.max(3, Math.round(this._padY / 2)) - Math.round(dot.height / 2));
        } else {
            // 4 px at the mod's 38 px icons, centred 0.4 x the padding up.
            const d = Math.max(3, Math.round(4 * this._base / 38));
            dot.style = `background-color: ${this._theme.dot}; border-radius: ${d}px;`;
            dot.set_size(d, d);
            dot.set_position(Math.round((slotW - d) / 2),
                Math.round(this._pillH - 0.4 * this._padY - d / 2));
        }
    }

    _updateIndicators(animate) {
        const style = this._settings.get_string('dock-indicators');
        const focus = this._tracker.focus_app;
        for (const s of this._slots) {
            if (s.kind !== 'app') {
                s.dot.visible = false;
                continue;
            }
            const running = style !== 'none' &&
                s.app.state === Shell.AppState.RUNNING && appWindows(s.app).length > 0;
            const focused = s.app === focus;
            const oldW = s.dot.width;
            this._styleDot(s, focused);
            if (running && !s.dot.visible) {
                s.dot.visible = true;
                if (animate) {
                    s.dot.opacity = 0;
                    s.dot.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                }
            } else if (!running) {
                s.dot.visible = false;
            } else if (animate && style === 'windows' && oldW !== s.dot.width) {
                const w = s.dot.width;
                const x = s.dot.x;
                s.dot.set_size(oldW, 3);
                s.dot.x = x + (w - oldW) / 2;
                s.dot.ease({width: w, x, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            }
        }
    }

    // ---- trash --------------------------------------------------------
    _watchTrash() {
        try {
            this._trash = Gio.File.new_for_uri('trash:///');
            this._trashMonitor = this._trash.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._trashMonitor.connect('changed', () => {
                this._trashId = this._clearTimeout(this._trashId);
                this._trashId = this._timeout(300, () => {
                    this._trashId = 0;
                    this._updateTrashIcon();
                });
            });
        } catch (e) {
            console.warn(`LinHawk dock: cannot watch the Trash: ${e.message}`);
        }
    }

    _updateTrashIcon() {
        if (!this._trash)
            return;
        this._trash.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                try {
                    const info = file.query_info_finish(res);
                    this._trashFull = info.get_attribute_uint32('trash::item-count') > 0;
                } catch (e) {
                    this._trashFull = false;
                }
                if (!this._pill || !this._trashSlot)
                    return;
                const inner = this._trashSlot.icon?._inner;
                if (inner)
                    inner.icon_name = this._trashFull ? 'user-trash-full' : 'user-trash';
                else
                    this._swapIcon(this._trashSlot);
            });
    }

    _openTrash() {
        try {
            Gio.AppInfo.launch_default_for_uri('trash:///', global.create_app_launch_context(0, -1));
        } catch (e) {
            Main.notifyError('LinHawk', `Cannot open the Trash: ${e.message}`);
        }
    }

    // Asks Files to empty the Trash: it shows its own confirmation.
    _emptyTrash() {
        const bus = Gio.DBus.session;
        bus.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
            'org.gnome.Nautilus.FileOperations2', 'EmptyTrash',
            new GLib.Variant('(ba{sv})', [true, {}]), null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
                try {
                    c.call_finish(res);
                } catch (e) {
                    bus.call('org.gnome.Nautilus', '/org/gnome/Nautilus', 'org.gnome.Nautilus.FileOperations',
                        'EmptyTrash', null, null, Gio.DBusCallFlags.NONE, -1, null, (c2, res2) => {
                            try {
                                c2.call_finish(res2);
                            } catch (e2) {
                                this._openTrash();
                            }
                        });
                }
            });
    }

    // ---- layout -------------------------------------------------------
    _place() {
        if (!this._actor || !this._monitor)
            return;
        const m = this._monitor;
        const w = this._pill.width || this._pill.get_preferred_width(-1)[1];
        this._actor.set_size(w, this._pillH + this._extra);
        this._actor.set_position(
            Math.round(m.x + (m.width - w) / 2),
            m.y + m.height - this._gap - this._pillH - this._extra);
        if (this._strut) {
            this._strut.set_position(m.x, m.y + m.height - this._gap - this._pillH);
            this._strut.set_size(m.width, this._pillH + this._gap);
        }
        this._hiddenOffset = this._pillH + this._gap + 6;
        if (this._hidden)
            this._actor.translation_y = this._hiddenOffset;
        this._syncGlass();
    }

    _childWidth(c) {
        const s = this._slots.find(e => e.slot === c);
        return s ? s.slotW : this._dividerSpace;
    }

    // Resting centre of each slot: the dock unmagnified, centred.
    _restCentres() {
        const m = this._monitor;
        const children = this._pill.get_children();
        const widths = children.map(c => this._childWidth(c));
        const padding = Math.max(0, this._padX - Math.round(this._spacing / 2));
        const total = widths.reduce((a, b) => a + b, 0) + 2 * padding;
        let x = m.x + (m.width - total) / 2 + padding;
        const centres = new Map();
        children.forEach((c, i) => {
            centres.set(c, x + widths[i] / 2);
            x += widths[i];
        });
        return {centres, total};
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
        const {centres} = this._restCentres();
        for (const s of this._slots)
            this._applyScale(s, this._scaleFor(Math.abs(pointerX - centres.get(s.slot))), false);
        this._magnified = true;
        this._moveTooltip();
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
        const iconX = Math.round((width - this._full) / 2);
        const dotX = Math.round((width - s.dot.width) / 2);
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
        const {centres} = this._restCentres();
        const m = this._monitor;
        const y = m.y + m.height - this._gap - this._padY - this._base;
        for (const s of this._slots) {
            if (s.kind !== 'app')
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
    _openLaunchpad() {
        const siri = this._ext?.getModule?.('siri');
        if (siri) {
            siri.openLaunchpad();
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        else
            Main.overview.showApps();
    }

    _onClick(entry, button) {
        if (entry.kind === 'launchpad') {
            if (button === Clutter.BUTTON_SECONDARY)
                this._openDockMenu(entry);
            else
                this._openLaunchpad();
            return;
        }
        if (entry.kind === 'trash') {
            if (button === Clutter.BUTTON_SECONDARY)
                this._openTrashMenu(entry);
            else
                this._openTrash();
            return;
        }

        const app = entry.app;
        if (button === Clutter.BUTTON_SECONDARY) {
            this._openAppMenu(entry);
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
            Main.activateWindow(windows[windows.length - 1]);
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
        // The icon is scaled down from its full size, so the translation
        // is in full-size pixels.
        const height = (this._base * LAUNCH_BOUNCE) * (this._full / this._base);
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

    // ---- tooltip: a pill with a tail ------------------------------------
    _buildTooltip() {
        const dark = prefersDark();
        const bg = dark ? 'rgba(40, 40, 42, 0.96)' : 'rgba(246, 246, 246, 0.97)';
        const fg = dark ? '#ffffff' : '#1c1c1e';
        const font = this._settings.get_int('dock-tooltip-font');
        this._tooltip = new St.Widget({opacity: 0, visible: false, reactive: false});
        this._tail = new St.Widget({width: 10, height: 10, style: `background-color: ${bg};`});
        this._tail.set_pivot_point(0.5, 0.5);
        this._tail.rotation_angle_z = 45;
        this._tail.visible = this._settings.get_boolean('dock-tooltip-tail');
        this._label = new St.Label({
            style: `background-color: ${bg}; color: ${fg}; font-size: ${font}px; padding: 5px 13px;` +
                ` border: 1px solid ${dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(0, 0, 0, 0.10)'};` +
                ' box-shadow: 0 3px 10px rgba(0, 0, 0, 0.28);',
        });
        this._tooltip.add_child(this._tail);
        this._tooltip.add_child(this._label);
        Main.uiGroup.add_child(this._tooltip);
    }

    _showTooltip(entry) {
        if (this._menuOpen || !this._tooltip || !this._settings.get_boolean('dock-tooltips'))
            return;
        let text = 'Applications';
        if (entry.kind === 'app')
            text = entry.app.get_name();
        else if (entry.kind === 'trash')
            text = 'Trash';
        this._label.text = text;
        const [, lw] = this._label.get_preferred_width(-1);
        const [, lh] = this._label.get_preferred_height(-1);
        const radius = Math.round(lh * this._settings.get_int('dock-tooltip-radius') / 100);
        this._label.style = this._label.style.replace(/ border-radius: [^;]*;/, '') + ` border-radius: ${radius}px;`;
        this._label.set_position(0, 0);
        this._tail.set_position(Math.round(lw / 2 - 5), Math.round(lh - 7));
        this._tooltip.set_size(lw, lh + 6);
        this._tooltipEntry = entry;
        this._tooltip.visible = true;
        this._moveTooltip();
        this._tooltip.remove_all_transitions();
        this._tooltip.ease({opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _moveTooltip() {
        const entry = this._tooltipEntry;
        if (!entry || !this._tooltip?.visible)
            return;
        const [sx] = entry.slot.get_transformed_position();
        const [sw] = entry.slot.get_transformed_size();
        const [, iy] = entry.icon.get_transformed_position();
        const top = iy - this._tooltip.height - 8;
        this._tooltip.set_position(Math.round(sx + sw / 2 - this._tooltip.width / 2), Math.round(top));
    }

    _hideTooltip() {
        this._tooltipEntry = null;
        this._tooltip?.ease({
            opacity: 0, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._tooltip && !this._tooltipEntry)
                    this._tooltip.visible = false;
            },
        });
    }

    // ---- menus --------------------------------------------------------
    _newMenu(source) {
        this._closeMenu();
        this._hideTooltip();
        this._unmagnify();
        const menu = new PopupMenu.PopupMenu(source, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('linhawk-dock-menu');
        return menu;
    }

    _showMenu(menu) {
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

    _addSettingsItems(menu) {
        menu.addAction('Dock Settings…', () => this._ext?.openSettings?.('dock'));
    }

    _openDockMenu(entry = null) {
        const menu = this._newMenu(entry ? entry.icon : this._pill);
        if (entry?.kind === 'launchpad' || !entry) {
            menu.addAction('Show Applications', () => this._openLaunchpad());
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        this._addSettingsItems(menu);
        this._showMenu(menu);
    }

    _openTrashMenu(entry) {
        const menu = this._newMenu(entry.icon);
        menu.addAction('Open', () => this._openTrash());
        const empty = menu.addAction('Empty Trash…', () => this._emptyTrash());
        empty.setSensitive(this._trashFull);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addSettingsItems(menu);
        this._showMenu(menu);
    }

    _openAppMenu(entry) {
        const app = entry.app;
        const menu = this._newMenu(entry.icon);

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
        if (app !== this._filesApp) {
            if (this._favorites.isFavorite(id))
                menu.addAction('Remove from Dock', () => this._favorites.removeFavorite(id));
            else
                menu.addAction('Keep in Dock', () => this._favorites.addFavorite(id));
        }
        if (windows.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(windows.length > 1 ? 'Quit All Windows' : 'Quit', () => app.request_quit());
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addSettingsItems(menu);
        this._showMenu(menu);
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
                this._updateIndicators(true);
            },
            'unmanaged', () => {
                win.disconnectObject(this);
                this._queueVisibility();
            }, this);
    }

    _dockRect() {
        const m = this._monitor;
        const {total} = this._restCentres();
        return {
            x: m.x + (m.width - total) / 2,
            y: m.y + m.height - this._gap - this._pillH,
            w: total,
            h: this._pillH + this._gap,
        };
    }

    _windows() {
        const workspace = global.workspace_manager.get_active_workspace();
        const monitorIndex = Main.layoutManager.primaryIndex;
        return workspace.list_windows().filter(w =>
            !w.minimized && w.showing_on_its_workspace() && w.get_monitor() === monitorIndex &&
            WINDOW_TYPES.includes(w.get_window_type()));
    }

    _windowOverlaps() {
        const r = this._dockRect();
        return this._windows().some(w => {
            const f = w.get_frame_rect();
            return f.x < r.x + r.w && f.x + f.width > r.x && f.y < r.y + r.h && f.y + f.height > r.y;
        });
    }

    _shouldHide() {
        if (this._mode === 'never' || this._forced)
            return false;
        if (this._actor.hover || this._menuOpen || this._edgeReveal)
            return false;
        if (this._mode === 'always')
            return true;
        if (this._mode === 'hybrid')
            return this._windows().some(w => isMaximized(w));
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
        if (!this._actor)
            return;
        if (this._edgeReveal && !this._actor.hover && !this._menuOpen) {
            // The pointer came from the edge and has left again.
            const [, py] = global.get_pointer();
            const m = this._monitor;
            if (py < m.y + m.height - this._pillH - this._gap - 4)
                this._edgeReveal = false;
        }
        const hide = this._shouldHide();
        if (hide === this._hidden)
            return;
        this._hidden = hide;
        if (hide) {
            this._unmagnify();
            this._hideTooltip();
        }
        this._actor.remove_transition('translation-y');
        const target = hide ? this._hiddenOffset : 0;
        if (!hide)
            this._actor.visible = !this._inFullscreen && !this._inOverview;
        if (!animate) {
            this._actor.translation_y = target;
            this._actor.visible = !hide && !this._inFullscreen && !this._inOverview;
            return;
        }
        this._actor.ease({
            translation_y: target,
            duration: ANIM + 80,
            mode: hide ? Clutter.AnimationMode.EASE_IN_CUBIC : Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                // A hidden dock must not keep its input region.
                if (this._actor && this._hidden)
                    this._actor.visible = false;
            },
        });
    }

    _onPointer(x, y) {
        if (!this._actor || !this._hidden || this._inFullscreen || this._inOverview)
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
            if (this._actor && !this._actor.hover) {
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
            this._hideTooltip();
            this._unmagnify();
        }
        this._syncShown();
    }

    _syncShown() {
        if (!this._actor)
            return;
        const visible = !this._inFullscreen && !this._inOverview && !this._hidden;
        if (visible && !this._actor.visible) {
            this._actor.visible = true;
            this._actor.opacity = 0;
            this._actor.ease({opacity: 255, duration: ANIM, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        } else if (!visible) {
            this._actor.visible = false;
        }
        if (this._strut)
            this._strut.visible = !this._inFullscreen;
    }
}
