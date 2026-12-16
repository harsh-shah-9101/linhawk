// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Siri Plus Launchpad" (core): press Super and a Siri-style glass
// pill springs open with a living wave orb. Type to search apps, actions,
// Settings pages, folders and files at once, or pick a category:
//   Ctrl+1 Applications   Ctrl+2 Files   Ctrl+3 Actions   Ctrl+4 Clipboard
// A calculation shows its result first (Enter copies it). Accents don't
// matter. Empty search shows your most used apps and the categories.
// "Launchpad" (an action, or the dock's apps button) opens a full-screen
// app grid with a zoom animation.
//
// Not ported (need cloud AI keys or Windows services): voice, Hey Siri,
// chat, weather, phone link, the drop shelf.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {fold, onKeyPress} from '../lib/util.js';
import {
    actions, calculate, ClipboardHistory, FileIndex, fileIcon, folders,
    installedApps, openUri, recentApps, score,
} from '../lib/search.js';

const CATEGORIES = [
    {id: 'apps', title: 'Applications', icon: 'view-app-grid-symbolic', key: Clutter.KEY_1},
    {id: 'files', title: 'Files', icon: 'folder-symbolic', key: Clutter.KEY_2},
    {id: 'actions', title: 'Actions', icon: 'emblem-system-symbolic', key: Clutter.KEY_3},
    {id: 'clipboard', title: 'Clipboard', icon: 'edit-paste-symbolic', key: Clutter.KEY_4},
];

const PILL_HEIGHT = 72;
const ORB = 52;
const ORB_COLORS = [[0.18, 0.42, 1], [0.71, 0.29, 1], [1, 0.29, 0.55]];

function addBlur(actor, radius) {
    try {
        const blur = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND, brightness: 0.8});
        if ('radius' in blur)
            blur.radius = radius;
        else
            blur.sigma = radius / 2;
        actor.add_effect(blur);
    } catch (e) {
        // blur not available
    }
}

// ---- the wave orb ----------------------------------------------------
function createOrb() {
    const orb = new St.DrawingArea({width: ORB, height: ORB, style_class: 'linhawk-siri-orb', y_align: Clutter.ActorAlign.CENTER});
    orb._energy = 0.35;
    orb.connect('repaint', () => {
        const cr = orb.get_context();
        try {
            const [w, h] = orb.get_surface_size();
            const t = GLib.get_monotonic_time() / 1e6;
            const r = Math.min(w, h) / 2;
            cr.arc(w / 2, h / 2, r - 1, 0, 2 * Math.PI);
            cr.clip();
            const bg = new Cairo.RadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r);
            bg.addColorStopRGBA(0, 0.08, 0.08, 0.12, 1);
            bg.addColorStopRGBA(1, 0.02, 0.02, 0.04, 1);
            cr.setSource(bg);
            cr.paint();
            cr.setOperator(Cairo.Operator.ADD);
            ORB_COLORS.forEach(([cr0, cg, cb], i) => {
                const amp = h * (0.08 + 0.22 * orb._energy) * (1 - i * 0.18);
                const freq = 1.6 + i * 0.55;
                const phase = t * (2.2 + i * 0.9) + i * 2.1;
                cr.moveTo(0, h / 2);
                for (let x = 0; x <= w; x += 2) {
                    const u = x / w;
                    const env = Math.sin(Math.PI * u);
                    cr.lineTo(x, h / 2 + Math.sin(u * Math.PI * 2 * freq + phase) * amp * env);
                }
                for (let x = w; x >= 0; x -= 2) {
                    const u = x / w;
                    const env = Math.sin(Math.PI * u);
                    cr.lineTo(x, h / 2 - Math.sin(u * Math.PI * 2 * freq + phase * 1.1) * amp * env * 0.6);
                }
                cr.closePath();
                cr.setSourceRGBA(cr0, cg, cb, 0.55);
                cr.fill();
            });
            const glow = new Cairo.RadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r * 0.6);
            glow.addColorStopRGBA(0, 1, 1, 1, 0.18 + 0.25 * orb._energy);
            glow.addColorStopRGBA(1, 1, 1, 1, 0);
            cr.setSource(glow);
            cr.paint();
        } catch (e) {
            console.error(`LinHawk orb: ${e.message}`);
        }
        cr.$dispose();
    });
    const timeline = new Clutter.Timeline({actor: orb, duration: 1000, repeat_count: -1});
    timeline.connect('new-frame', () => {
        orb._energy = Math.max(0.35, orb._energy * 0.97);
        orb.queue_repaint();
    });
    timeline.start();
    orb.connect('destroy', () => timeline.stop());
    return orb;
}

// ---- Siri popup --------------------------------------------------------
const SiriPopup = GObject.registerClass({
    GTypeName: 'LinHawkSiriPopup',
}, class SiriPopup extends St.Widget {
    _init(owner, category) {
        super._init({reactive: true, can_focus: false});
        this._owner = owner;
        this._settings = owner._settings;
        this._category = category ?? null;
        this._rows = [];
        this._selected = 0;
        this._closing = false;

        const m = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        this._monitor = m;
        this.set_position(m.x, m.y);
        this.set_size(m.width, m.height);

        const transparency = this._settings.get_int('siri-transparency') / 100;
        this._glass = `background-color: rgba(18, 18, 22, ${transparency});` +
            `border-radius: ${this._settings.get_int('siri-corner-radius')}px;`;

        this._backdrop = new St.Widget({reactive: true, width: m.width, height: m.height, opacity: 0,
            style: 'background-color: rgba(0, 0, 0, 0.22);'});
        if (this._settings.get_boolean('siri-blur-background'))
            addBlur(this._backdrop, 30);
        this._backdrop.connect('button-release-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._backdrop);

        this._pillWidth = Math.min(this._settings.get_int('siri-pill-width'), m.width - 40);
        this._panelWidth = Math.min(this._settings.get_int('siri-panel-width'), m.width - 40);

        // Pill
        this._pill = new St.BoxLayout({
            style_class: 'linhawk-siri-pill',
            reactive: true,
            height: PILL_HEIGHT,
            width: this._pillWidth,
            style: `background-color: rgba(18, 18, 22, ${transparency});`,
        });
        this._pill.clip_to_allocation = true;
        this._orb = createOrb();
        this._pill.add_child(this._orb);
        this._chip = new St.Label({style_class: 'linhawk-siri-chip', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._pill.add_child(this._chip);
        this._entry = new St.Entry({
            style_class: 'linhawk-siri-entry',
            hint_text: 'Search',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
        });
        this._pill.add_child(this._entry);
        this._moreButton = new St.Button({
            style_class: 'linhawk-siri-more',
            child: new St.Icon({icon_name: 'view-more-horizontal-symbolic', icon_size: 18}),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._moreButton.connect('clicked', () => {
            this._category = null;
            this._entry.text = '';
            this._refresh();
        });
        this._pill.add_child(this._moreButton);
        this.add_child(this._pill);

        // Panel
        this._panel = new St.BoxLayout({
            style_class: 'linhawk-siri-panel',
            vertical: true,
            reactive: true,
            width: this._panelWidth,
            style: this._glass,
            opacity: 0,
        });
        this._scroll = new St.ScrollView({
            style_class: 'linhawk-siri-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            style: `max-height: ${Math.round(m.height * 0.58)}px;`,
        });
        this._list = new St.BoxLayout({vertical: true, style_class: 'linhawk-siri-list'});
        if (this._scroll.set_child)
            this._scroll.set_child(this._list);
        else
            this._scroll.add_actor(this._list);
        this._panel.add_child(this._scroll);
        this.add_child(this._panel);

        const top = Math.round(m.height * 0.18);
        this._pill.set_position(Math.round((m.width - this._pillWidth) / 2), top);
        this._panel.set_position(Math.round((m.width - this._panelWidth) / 2), top + PILL_HEIGHT + 14);

        this._entry.clutter_text.connect('text-changed', () => {
            this._orb._energy = 1;
            this._queueRefresh();
        });
        onKeyPress(this._entry.clutter_text, (keysym, state) => this._onKey(keysym, state));
        this.connect('destroy', () => this._onDestroy());
    }

    open() {
        Main.uiGroup.add_child(this);
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (!(this._grab.get_seat_state() & Clutter.GrabState.KEYBOARD)) {
            Main.popModal(this._grab);
            this._grab = null;
            this.destroy();
            return false;
        }
        this._entry.grab_key_focus();
        this._refresh();

        const intro = this._settings.get_int('siri-intro-ms');
        this._backdrop.ease({opacity: 255, duration: intro * 0.6, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        // The pill grows out of a circle (the orb), with a little bounce.
        const finalX = this._pill.x;
        this._pill.set_pivot_point(0.5, 0.5);
        this._pill.width = PILL_HEIGHT;
        this._pill.x = finalX + (this._pillWidth - PILL_HEIGHT) / 2;
        this._pill.set_scale(0.6, 0.6);
        this._pill.opacity = 0;
        this._pill.ease({
            width: this._pillWidth, x: finalX, scale_x: 1, scale_y: 1, opacity: 255,
            duration: intro, mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });
        this._panel.translation_y = -18;
        this._panel.set_pivot_point(0.5, 0);
        this._panel.scale_y = 0.94;
        this._panel.ease({
            opacity: 255, translation_y: 0, scale_y: 1,
            delay: Math.round(intro * 0.25), duration: Math.round(intro * 0.85),
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });
        return true;
    }

    close(then = null) {
        if (this._closing)
            return;
        this._closing = true;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        then?.();
        const outro = this._settings.get_int('siri-outro-ms');
        this._panel.ease({
            opacity: 0, translation_y: -14, duration: Math.round(outro * 0.6),
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
        });
        this._backdrop.ease({opacity: 0, duration: outro, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        const x = this._pill.x + (this._pill.width - PILL_HEIGHT) / 2;
        this._pill.ease({
            width: PILL_HEIGHT, x, scale_x: 0.6, scale_y: 0.6, opacity: 0,
            duration: outro, mode: Clutter.AnimationMode.EASE_IN_BACK,
            onStopped: () => this.destroy(),
        });
    }

    _onDestroy() {
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this._owner._popupClosed(this);
    }

    // ---- keys ---------------------------------------------------------
    _onKey(keysym, state) {
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        if (ctrl) {
            const cat = CATEGORIES.find(c => c.key === keysym);
            if (cat) {
                this._setCategory(cat.id);
                return Clutter.EVENT_STOP;
            }
        }
        switch (keysym) {
        case Clutter.KEY_Escape:
            if (this._entry.text)
                this._entry.text = '';
            else if (this._category)
                this._setCategory(null);
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Super_L:
        case Clutter.KEY_Super_R:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._select(this._selected + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._select(this._selected - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            this._rows[this._selected]?.activate();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_BackSpace:
            if (!this._entry.text && this._category) {
                this._setCategory(null);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _setCategory(id) {
        this._category = id;
        this._refresh();
    }

    // ---- results ------------------------------------------------------
    _queueRefresh() {
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            this._refreshId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        if (this._closing)
            return;
        const cat = CATEGORIES.find(c => c.id === this._category);
        this._chip.visible = !!cat;
        this._chip.text = cat ? cat.title : '';
        this._entry.hint_text = cat ? `Search ${cat.title.toLowerCase()}` : 'Search';

        this._list.destroy_all_children();
        this._rows = [];
        const q = fold(this._entry.text.trim(), this._settings.get_boolean('siri-ignore-accents'));

        if (!q && !cat)
            this._buildHome();
        else if (!cat && this._settings.get_boolean('siri-search-everywhere'))
            this._buildEverything(q);
        else
            this._buildCategory(cat?.id ?? 'apps', q);

        if (this._rows.length === 0 && (q || cat)) {
            this._list.add_child(new St.Label({text: q ? 'No results' : 'Nothing here yet', style_class: 'linhawk-siri-empty'}));
        }
        this._select(0);
    }

    _buildHome() {
        const recents = recentApps(8);
        if (recents.length) {
            this._header('Recent');
            const row = new St.BoxLayout({style_class: 'linhawk-siri-recent'});
            for (const app of recents) {
                const b = new St.Button({style_class: 'linhawk-siri-tile', can_focus: false});
                const box = new St.BoxLayout({vertical: true});
                box.add_child(app.create_icon_texture(44));
                const label = new St.Label({text: app.get_name(), style_class: 'linhawk-siri-tile-label'});
                label.clutter_text.ellipsize = 3;
                box.add_child(label);
                b.set_child(box);
                b.connect('clicked', () => this._launchApp(app));
                row.add_child(b);
            }
            this._list.add_child(row);
        }
        this._header('Search in');
        for (const c of CATEGORIES) {
            this._row({
                icon: c.icon, title: c.title, hint: `Ctrl+${CATEGORIES.indexOf(c) + 1}`,
                run: () => this._setCategory(c.id), keepOpen: true,
            });
        }
    }

    _buildEverything(q) {
        const calc = this._settings.get_boolean('siri-calculator') ? calculate(this._entry.text) : null;
        if (calc !== null) {
            this._row({
                icon: 'accessories-calculator-symbolic', title: `= ${calc}`, subtitle: 'Enter copies the result',
                run: () => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, calc),
            });
        }
        this._section('Applications', 'apps', this._apps(q, 6));
        this._section('Actions', 'actions', this._actions(q, 4));
        const dirs = this._folders(q, 3);
        const files = this._settings.get_boolean('siri-files') ? this._files(q, 6) : [];
        this._section('Folders', null, dirs);
        this._section('Documents and files', 'files', files);
    }

    _buildCategory(id, q) {
        switch (id) {
        case 'files': {
            const items = q ? [...this._folders(q, 5), ...this._files(q, 40)] : this._recentFiles(25);
            this._section(q ? 'Files' : 'Recently changed', null, items);
            if (!this._owner.index.entries.length)
                this._list.add_child(new St.Label({text: 'Indexing your files…', style_class: 'linhawk-siri-empty'}));
            break;
        }
        case 'actions':
            this._section('Actions', null, this._actions(q, 60));
            break;
        case 'clipboard':
            this._section('Clipboard', null, this._clipboard(q));
            break;
        default:
            this._section(q ? 'Applications' : 'All applications', null, this._apps(q, q ? 40 : 400));
        }
    }

    _apps(q, limit) {
        const scored = [];
        for (const a of this._owner.apps) {
            const s = Math.max(score(a.key, q), score(a.extra, q) * 0.6);
            if (s > 0)
                scored.push([s, a]);
        }
        if (q)
            scored.sort((x, y) => y[0] - x[0]);
        return scored.slice(0, limit).map(([, a]) => ({
            gicon: a.app.get_icon(), title: a.name, subtitle: a.description,
            run: () => this._launchApp(a.app),
        }));
    }

    _actions(q, limit) {
        return this._owner.actions
            .map(a => [Math.max(score(fold(a.title), q), score(fold(a.keys), q) * 0.8), a])
            .filter(([s]) => s > 0)
            .sort((x, y) => (q ? y[0] - x[0] : 0))
            .slice(0, limit)
            .map(([, a]) => ({icon: a.icon, title: a.title, subtitle: a.subtitle, run: a.run}));
    }

    _folders(q, limit) {
        return folders()
            .filter(f => q && score(fold(f.title), q) > 0)
            .slice(0, limit)
            .map(f => ({icon: f.icon, title: f.title, subtitle: f.subtitle, run: () => openUri(f.uri)}));
    }

    _files(q, limit) {
        if (!q)
            return [];
        return this._owner.index.search(q, limit).map(e => this._fileItem(e));
    }

    _recentFiles(limit) {
        return this._owner.index.recent(limit).map(e => this._fileItem(e));
    }

    _fileItem(e) {
        const home = GLib.get_home_dir();
        const dir = GLib.path_get_dirname(e.path ?? '');
        return {
            gicon: fileIcon(e), title: e.name,
            subtitle: dir.startsWith(home) ? `~${dir.slice(home.length)}` : dir,
            run: () => openUri(e.uri),
        };
    }

    _clipboard(q) {
        const history = this._owner.clipboard?.items ?? [];
        return history
            .filter(t => !q || fold(t).includes(q))
            .map(t => ({
                icon: 'edit-paste-symbolic',
                title: t.replace(/\s+/g, ' ').slice(0, 120),
                subtitle: t.length > 120 ? `${t.length} characters` : 'Enter copies it again',
                run: () => this._owner.clipboard.copy(t),
            }));
    }

    _header(text, showAll = null) {
        const box = new St.BoxLayout({style_class: 'linhawk-siri-header'});
        box.add_child(new St.Label({text, x_expand: true, style_class: 'linhawk-siri-header-label'}));
        if (showAll) {
            const b = new St.Button({label: 'Show all', style_class: 'linhawk-siri-showall', can_focus: false});
            b.connect('clicked', () => this._setCategory(showAll));
            box.add_child(b);
        }
        this._list.add_child(box);
    }

    _section(title, showAll, items) {
        if (!items.length)
            return;
        this._header(title, showAll);
        items.forEach(item => this._row(item));
    }

    _row({icon, gicon, title, subtitle, hint, run, keepOpen = false}) {
        const button = new St.Button({style_class: 'linhawk-siri-row', can_focus: false, x_expand: true});
        const box = new St.BoxLayout({x_expand: true});
        const iconActor = new St.Icon({icon_size: 28, style_class: 'linhawk-siri-row-icon', y_align: Clutter.ActorAlign.CENTER});
        if (gicon)
            iconActor.gicon = gicon;
        else
            iconActor.icon_name = icon ?? 'application-x-executable-symbolic';
        box.add_child(iconActor);
        const text = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const t = new St.Label({text: title ?? '', style_class: 'linhawk-siri-row-title'});
        t.clutter_text.ellipsize = 3;
        text.add_child(t);
        if (subtitle) {
            const s = new St.Label({text: subtitle, style_class: 'linhawk-siri-row-subtitle'});
            s.clutter_text.ellipsize = 3;
            text.add_child(s);
        }
        box.add_child(text);
        if (hint)
            box.add_child(new St.Label({text: hint, style_class: 'linhawk-siri-row-hint', y_align: Clutter.ActorAlign.CENTER}));
        button.set_child(box);

        const index = this._rows.length;
        const entry = {
            actor: button,
            activate: () => {
                if (keepOpen) {
                    run();
                    return;
                }
                this.close(() => {
                    try {
                        run();
                    } catch (e) {
                        console.error(`LinHawk Siri: ${e.message}`);
                    }
                });
            },
        };
        button.connect('clicked', () => entry.activate());
        button.connect('notify::hover', () => {
            if (button.hover)
                this._select(index, false);
        });
        this._rows.push(entry);
        this._list.add_child(button);
        // Rows slide in one after another.
        button.opacity = 0;
        button.translation_y = 6;
        button.ease({
            opacity: 255, translation_y: 0,
            delay: Math.min(index, 10) * 14, duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _select(index, scroll = true) {
        if (!this._rows.length) {
            this._selected = 0;
            return;
        }
        this._rows[this._selected]?.actor.remove_style_pseudo_class('selected');
        this._selected = ((index % this._rows.length) + this._rows.length) % this._rows.length;
        const actor = this._rows[this._selected].actor;
        actor.add_style_pseudo_class('selected');
        if (scroll) {
            const adj = this._scroll.vadjustment ?? this._scroll.get_vscroll_bar?.()?.get_adjustment();
            if (adj) {
                const box = actor.get_allocation_box();
                if (box.y1 < adj.value)
                    adj.value = Math.max(box.y1 - 30, 0);
                else if (box.y2 > adj.value + adj.page_size)
                    adj.value = box.y2 - adj.page_size + 8;
            }
        }
    }

    _launchApp(app) {
        this.close(() => app.activate());
    }
});

// ---- Launchpad ----------------------------------------------------------
const Launchpad = GObject.registerClass({
    GTypeName: 'LinHawkLaunchpad',
}, class Launchpad extends St.Widget {
    _init(owner) {
        super._init({reactive: true});
        this._owner = owner;
        this._settings = owner._settings;
        this._closing = false;
        const m = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        this.set_position(m.x, m.y);
        this.set_size(m.width, m.height);

        this._backdrop = new St.Widget({reactive: true, width: m.width, height: m.height, opacity: 0,
            style: 'background-color: rgba(0, 0, 0, 0.38);'});
        addBlur(this._backdrop, 50);
        this._backdrop.connect('button-release-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._backdrop);

        this._content = new St.BoxLayout({vertical: true, width: Math.round(m.width * 0.8), height: Math.round(m.height * 0.82)});
        this._content.set_position(Math.round(m.width * 0.1), Math.round(m.height * 0.08));
        this._entry = new St.Entry({
            style_class: 'linhawk-launchpad-entry', hint_text: 'Search',
            x_align: Clutter.ActorAlign.CENTER, can_focus: true,
        });
        this._content.add_child(this._entry);

        this._scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            y_expand: true,
        });
        this._grid = new St.Widget({
            layout_manager: new Clutter.FlowLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                homogeneous: true, column_spacing: 18, row_spacing: 22,
            }),
            style_class: 'linhawk-launchpad-grid',
            x_expand: true,
        });
        if (this._scroll.set_child)
            this._scroll.set_child(this._grid);
        else
            this._scroll.add_actor(this._grid);
        this._content.add_child(this._scroll);
        this.add_child(this._content);

        this._entry.clutter_text.connect('text-changed', () => this._fill());
        onKeyPress(this._entry.clutter_text, keysym => {
            if (keysym === Clutter.KEY_Escape || keysym === Clutter.KEY_Super_L || keysym === Clutter.KEY_Super_R) {
                if (this._entry.text && keysym === Clutter.KEY_Escape)
                    this._entry.text = '';
                else
                    this.close();
                return Clutter.EVENT_STOP;
            }
            if (keysym === Clutter.KEY_Return || keysym === Clutter.KEY_KP_Enter) {
                if (this._first)
                    this._launch(this._first);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('destroy', () => {
            if (this._grab)
                Main.popModal(this._grab);
            this._grab = null;
            this._owner._launchpadClosed(this);
        });
        this._fill();
    }

    _fill() {
        this._grid.destroy_all_children();
        const size = this._settings.get_int('siri-icon-size');
        const q = fold(this._entry.text.trim(), this._settings.get_boolean('siri-ignore-accents'));
        let apps = this._owner.apps.filter(a => score(a.key, q) > 0 || score(a.extra, q) > 0);
        if (q)
            apps = apps.sort((x, y) => score(y.key, q) - score(x.key, q));
        this._first = apps[0]?.app ?? null;
        for (const a of apps) {
            const tile = new St.Button({style_class: 'linhawk-launchpad-tile', can_focus: false});
            const box = new St.BoxLayout({vertical: true, width: size + 44});
            const icon = a.app.create_icon_texture(size);
            icon.x_align = Clutter.ActorAlign.CENTER;
            box.add_child(icon);
            const label = new St.Label({text: a.name, style_class: 'linhawk-launchpad-label', x_align: Clutter.ActorAlign.CENTER});
            label.clutter_text.ellipsize = 3;
            box.add_child(label);
            tile.set_child(box);
            tile.connect('clicked', () => this._launch(a.app));
            this._grid.add_child(tile);
        }
    }

    open() {
        Main.uiGroup.add_child(this);
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (!(this._grab.get_seat_state() & Clutter.GrabState.KEYBOARD)) {
            this.destroy();
            return false;
        }
        this._entry.grab_key_focus();
        this._backdrop.ease({opacity: 255, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._content.set_pivot_point(0.5, 0.5);
        this._content.set_scale(1.08, 1.08);
        this._content.opacity = 0;
        this._content.ease({scale_x: 1, scale_y: 1, opacity: 255, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        return true;
    }

    close(then = null) {
        if (this._closing)
            return;
        this._closing = true;
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        then?.();
        this._backdrop.ease({opacity: 0, duration: 220, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        this._content.ease({
            scale_x: 1.08, scale_y: 1.08, opacity: 0, duration: 220,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onStopped: () => this.destroy(),
        });
    }

    _launch(app) {
        this.close(() => app.activate());
    }
});

// ---- module ---------------------------------------------------------------
export class Siri {
    constructor(settings) {
        this._settings = settings;
        this._popup = null;
        this._launchpad = null;
    }

    enable() {
        const ignore = this._settings.get_boolean('siri-ignore-accents');
        this.index = new FileIndex(ignore);
        this.clipboard = this._settings.get_boolean('siri-clipboard')
            ? new ClipboardHistory(this._settings.get_int('siri-clipboard-size')) : null;
        this.apps = installedApps(ignore);
        this.actions = actions(() => this.openLaunchpad());
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            this.apps = installedApps(ignore);
        }, this);

        if (this._settings.get_boolean('siri-super-key')) {
            // Take the Super key over from the Activities overview: block its
            // handler(s) and connect ours.
            this._blockedIds = [];
            const id = GObject.signal_handler_find(global.display, {signalId: 'overlay-key'});
            if (id) {
                GObject.signal_handler_block(global.display, id);
                this._blockedIds.push(id);
            }
            this._overlayId = global.display.connect('overlay-key', () => this._onSuper());
        }
        if (this._settings.get_boolean('siri-files'))
            this.index.refresh();
    }

    disable() {
        if (this._overlayId)
            global.display.disconnect(this._overlayId);
        this._overlayId = 0;
        for (const id of this._blockedIds ?? [])
            GObject.signal_handler_unblock(global.display, id);
        this._blockedIds = [];
        Shell.AppSystem.get_default().disconnectObject(this);
        this._popup?.destroy();
        this._popup = null;
        this._launchpad?.destroy();
        this._launchpad = null;
        this.index?.destroy();
        this.index = null;
        this.clipboard?.destroy();
        this.clipboard = null;
    }

    _onSuper() {
        if (this._popup || this._launchpad) {
            this._popup?.close();
            this._launchpad?.close();
            return;
        }
        if (Main.overview.visible) {
            Main.overview.hide();
            return;
        }
        this.open();
    }

    open(category = null) {
        if (this._popup)
            return;
        if (Main.overview.visible)
            Main.overview.hide();
        if (this._settings.get_boolean('siri-files'))
            this.index.refresh();
        this._popup = new SiriPopup(this, category);
        if (!this._popup.open())
            this._popup = null;
    }

    openLaunchpad() {
        if (this._launchpad)
            return;
        this._popup?.close();
        if (Main.overview.visible)
            Main.overview.hide();
        this._launchpad = new Launchpad(this);
        if (!this._launchpad.open())
            this._launchpad = null;
    }

    _popupClosed(popup) {
        if (this._popup === popup)
            this._popup = null;
    }

    _launchpadClosed(pad) {
        if (this._launchpad === pad)
            this._launchpad = null;
    }
}
