// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Mac Island & Dock" (the island), with your Windhawk island's
// settings as defaults: one notch in the middle of the top edge, the Auto
// theme, size 115 %, opacity 90 %, Liquid Glass (light, translucent),
// auto-hide to a thin line after 5 s, the date and time, the control
// center, the battery and the power button.
//
// GNOME's top bar is hidden (an option) and the island is the top of the
// screen, like on Windows. Each item opens the island's own panel under it
// (modules/islandPanels.js), none of GNOME's menus: the clock the calendar,
// the switches icon the control center, the battery its panel, the cover what's
// playing, the power button lock / sleep / log out / restart / power off,
// right-click the island's menu. Hover it and it springs open with the
// title and controls.
//
// Styles (like Windows): Notch (hangs from the top edge with curved
// shoulders, "Notch curve"), Island (a floating pill) and Bar (the whole
// top bar in the island's colours, the items in the middle).
// Themes: Black, Graphite, Light, Accent, Glass, Auto, Auto inverted,
// Custom and Vice (a neon line in pink and teal).
// Sizes and timings come from the mod: a 30 px pill, 12 px padding, 6 px
// spacing, 15 px icons, 13 px text, a 72 x 5 px line.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getPointerWatcher} from 'resource:///org/gnome/shell/ui/pointerWatcher.js';

import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {accentColor, addChrome, parseColor, removeChrome, trackChrome, vertical} from '../lib/util.js';
import {makeIcon} from './islandIcons.js';
import {PanelHost} from './islandPanels.js';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const BARS = 4;

// The mod's metrics (kPillHeight, kIslandPadding, ...), at size 100 %.
const PILL_HEIGHT = 30;
const PADDING = 12;
const SPACING = 6;
const ICON = 15;
const ICON_SLOT = 26;
const TEXT = 13;
const LINE_WIDTH = 72;
const LINE_HEIGHT = 5;
const LINE_HOVER_WIDTH = 96;
const NOTCH_CURVE_STRENGTH = 1.5;

const VICE = [[1.0, 0.16, 0.43], [0.73, 0.40, 1.0], [0.02, 0.85, 0.91]];   // pink, violet, teal

function prefersDark() {
    try {
        return new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})
            .get_string('color-scheme') === 'prefer-dark';
    } catch (e) {
        return true;
    }
}

function rgba([r, g, b], a = 1) {
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a.toFixed(3)})`;
}

class Player {
    constructor(busName, onChange) {
        this.busName = busName;
        this._onChange = onChange;
        this.status = 'Stopped';
        this.title = '';
        this.artist = '';
        this.artUrl = '';
        this.desktopEntry = '';
        this.identity = '';
        this.changedAt = 0;
        this._cancellable = new Gio.Cancellable();

        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.NONE, null, busName, MPRIS_PATH,
            'org.mpris.MediaPlayer2.Player', this._cancellable, (_o, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    return;
                }
                this._proxy.connect('g-properties-changed', () => this._sync());
                this._sync();
            });
        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.NONE, null, busName, MPRIS_PATH,
            'org.mpris.MediaPlayer2', this._cancellable, (_o, res) => {
                try {
                    this._root = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    return;
                }
                this.desktopEntry = this._root.get_cached_property('DesktopEntry')?.unpack() ?? '';
                this.identity = this._root.get_cached_property('Identity')?.unpack() ?? '';
                this._onChange();
            });
    }

    _sync() {
        const status = this._proxy.get_cached_property('PlaybackStatus')?.unpack() ?? 'Stopped';
        let meta = {};
        try {
            meta = this._proxy.get_cached_property('Metadata')?.recursiveUnpack() ?? {};
        } catch (e) {
            // malformed metadata
        }
        const artist = meta['xesam:artist'];
        this.title = String(meta['xesam:title'] ?? '');
        this.artist = Array.isArray(artist) ? artist.join(', ') : String(artist ?? '');
        this.artUrl = String(meta['mpris:artUrl'] ?? '');
        if (status !== this.status)
            this.changedAt = GLib.get_monotonic_time();
        this.status = status;
        this._onChange();
    }

    call(method) {
        this._proxy?.call(method, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    raise() {
        this._root?.call('Raise', null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    destroy() {
        this._cancellable.cancel();
        this._proxy = null;
        this._root = null;
    }
}

export class Island {
    constructor(settings, ext) {
        this._settings = settings;
        this._ext = ext;
        const s = settings;
        this._style = s.get_string('island-style');
        this._k = s.get_int('island-size') / 100;
        this._speed = Math.max(0.25, s.get_int('island-speed') / 100);
        this._players = new Map();
        this._current = null;
        this._expanded = false;
        this._minimized = false;
        this._items = [];
        this._timeouts = new Set();
        this._cpuLast = null;
        this._netLast = null;
    }

    _ms(ms) {
        return Math.round(ms / this._speed);
    }

    _px(v) {
        return Math.round(v * this._k);
    }

    _on(key) {
        return this._settings.get_boolean(key);
    }

    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
        return id;
    }

    _clear(id) {
        if (id && this._timeouts.has(id)) {
            GLib.source_remove(id);
            this._timeouts.delete(id);
        }
        return 0;
    }

    // ---- life -----------------------------------------------------------
    enable() {
        this._dateMenu = Main.panel.statusArea.dateMenu ?? null;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._theme = this._makeTheme();
        this._panels = new PanelHost(this);

        if (this._on('island-hide-top-bar'))
            this._hideTopBar();
        this._build();
        this._takeOverClock();
        if (this._style === 'bar' && !this._topBarHidden)
            this._paintBar();

        this._interface.connectObject(
            'changed::color-scheme', () => this._retheme(),
            'changed::clock-format', () => this._tick(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._relayout(false), this);
        Main.panel.connectObject('notify::height', () => this._relayout(false), this);

        this._watchPlayers();
        if (this._volumeItem)
            this._watchVolume();
        if (this._on('island-battery'))
            this._watchBattery();

        this._tick();
        this._clockId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        if (this._on('island-cpu') || this._on('island-ram') || this._on('island-net-speed')) {
            this._usage();
            this._usageId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._usage();
                return GLib.SOURCE_CONTINUE;
            });
        }
        if (this._on('island-autohide'))
            this._pointerWatch = getPointerWatcher().addWatch(100, (x, y) => this._onPointer(x, y));

        this._update();
        this._relayout(false);
        // Drop in from the top edge.
        this._actor.opacity = 0;
        this._actor.translation_y = -this._px(PILL_HEIGHT);
        this._actor.ease({
            opacity: 255, translation_y: 0, duration: this._ms(480),
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });
        this._scheduleHide();
    }

    disable() {
        this._panels?.destroy();
        this._panels = null;
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        for (const id of [this._clockId, this._usageId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._clockId = this._usageId = 0;
        this._pointerWatch?.remove();
        this._pointerWatch = null;
        if (this._nameWatchId)
            Gio.DBus.session.signal_unsubscribe(this._nameWatchId);
        this._nameWatchId = 0;
        for (const p of this._players.values())
            p.destroy();
        this._players.clear();
        this._current = null;
        this._mixer?.disconnectObject(this);
        this._sink?.disconnectObject(this);
        this._mixer = this._sink = null;
        this._volumeItem = this._volumeIcon = this._volumeText = null;
        this._icons = [];
        this._batteryCancel?.cancel();
        this._battery?.disconnectObject(this);
        this._battery = null;
        this._barsTimeline?.stop();
        this._barsTimeline = null;

        this._interface?.disconnectObject(this);
        this._notifSettings?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.panel.disconnectObject(this);
        this._indicator?.disconnectObject(this);
        this._dateMenu?.container.disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);

        // Give GNOME its clock and its top bar back.
        this._dateMenu?.container.show();
        this._restoreTopBar();
        if (this._barStyleSaved !== undefined) {
            Main.panel.style = this._barStyleSaved;
            this._barStyleSaved = undefined;
        }
        if (this._actor)
            removeChrome(this._actor);
        this._actor = null;
        this._interface = null;
        this._notifSettings = null;
    }

    // ---- theme ------------------------------------------------------------
    _makeTheme() {
        const s = this._settings;
        let name = s.get_string('island-theme');
        const dark = prefersDark();
        if (name === 'auto')
            name = dark ? 'black' : 'light';
        else if (name === 'autoinverted')
            name = dark ? 'light' : 'black';
        const t = {name, bg: [0, 0, 0], alpha: 1, fg: [1, 1, 1], light: false, vice: false};
        switch (name) {
        case 'graphite':
            t.bg = [0.17, 0.17, 0.19];
            break;
        case 'light':
            t.bg = [0.96, 0.96, 0.97];
            t.fg = [0.02, 0.02, 0.03];
            t.light = true;
            break;
        case 'accent':
            t.bg = accentColor().slice(0, 3).map(c => c * 0.55);
            break;
        case 'glass':
            t.bg = [0.19, 0.19, 0.21];
            t.alpha = 0.94;
            break;
        case 'vice':
            t.bg = [0.09, 0.08, 0.13];
            t.alpha = 0.93;
            t.fg = [0.88, 0.91, 0.96];
            t.vice = true;
            break;
        case 'custom':
            t.bg = parseColor(s.get_string('island-custom-background'), [0.11, 0.11, 0.12, 1]).slice(0, 3);
            t.fg = parseColor(s.get_string('island-custom-text'), [1, 1, 1, 1]).slice(0, 3);
            t.light = 0.2126 * t.bg[0] + 0.7152 * t.bg[1] + 0.0722 * t.bg[2] > 0.6;
            break;
        }
        // Opacity; the translucent Liquid Glass lets more through.
        t.alpha *= s.get_int('island-opacity') / 100;
        if (s.get_boolean('island-glass') && s.get_boolean('island-glass-translucent'))
            t.alpha *= 0.82;
        return t;
    }

    _retheme() {
        if (!this._actor)
            return;
        this._theme = this._makeTheme();
        if (this._style === 'bar')
            this._paintBar();
        this._themeClass();
        this._relayout(false);
        this._bg.queue_repaint();
        for (const icon of this._icons ?? [])
            icon.queue_repaint();
    }

    // Texts like the mod's: semibold, 13 px, figures of one width; 6 px
    // between items (2 px here: each item's hover capsule reaches 2 px past
    // its slot on both sides).
    _contentStyle() {
        const t = this._theme;
        return `color: ${rgba(t.fg, this._ink(0.95))}; font-size: ${this._px(TEXT)}px; font-weight: 600; ` +
            `font-feature-settings: "tnum"; spacing: ${Math.max(0, this._px(SPACING) - 2 * this._px(2))}px;`;
    }

    // The hover capsule's colour follows the theme (see stylesheet.css).
    _themeClass() {
        if (!this._content)
            return;
        const light = !!this._theme.light;
        this._content.remove_style_class_name(light ? 'linhawk-island-dark' : 'linhawk-island-light');
        this._content.add_style_class_name(light ? 'linhawk-island-light' : 'linhawk-island-dark');
    }

    _paintBar() {
        if (this._barStyleSaved === undefined)
            this._barStyleSaved = Main.panel.style;
        const t = this._theme;
        Main.panel.style = `background-color: ${rgba(t.bg, t.alpha)}; color: ${rgba(t.fg)};`;
    }

    // ---- geometry ---------------------------------------------------------
    get _monitor() {
        return Main.layoutManager.primaryMonitor;
    }

    get _height() {
        if (this._style === 'bar')
            return Math.max(this._px(PILL_HEIGHT * 0.8), Main.panel.height || 32);
        return this._px(PILL_HEIGHT);
    }

    _curve() {
        return this._settings.get_int('island-notch-curve') / 100 * NOTCH_CURVE_STRENGTH;
    }

    // The curves beside a notch (NotchShoulder) and under it (NotchRadius).
    get _shoulder() {
        return this._style === 'notch' ? Math.round(this._height / 4 * this._curve() ** 2) : 0;
    }

    _targetRect() {
        const m = this._monitor;
        if (this._minimized) {
            const w = this._px(LINE_WIDTH);
            const h = Math.max(3, this._px(LINE_HEIGHT));
            return {x: Math.round(m.x + (m.width - w) / 2), y: m.y + 3, w, h};
        }
        const h = this._height;
        if (this._style === 'bar' && this._topBarHidden)
            return {x: m.x, y: m.y, w: m.width, h};
        const [, natural] = this._content.get_preferred_width(h);
        const w = Math.round(natural + 2 * (this._px(PADDING) + this._shoulder));
        let y = m.y;
        if (this._style === 'pill') {
            const panelH = this._topBarHidden || !Main.layoutManager.panelBox.visible ? 0 : Main.panel.height;
            y = m.y + Math.max(panelH ? 0 : this._px(6), Math.round((panelH - h) / 2));
        }
        return {x: Math.round(m.x + (m.width - w) / 2), y, w, h};
    }

    _relayout(animate, mode = Clutter.AnimationMode.EASE_OUT_CUBIC, duration = 260) {
        if (!this._actor || !this._monitor)
            return;
        this._content.set_style(this._contentStyle());
        const r = this._targetRect();
        if (!animate) {
            this._actor.remove_transition('x');
            this._actor.remove_transition('y');
            this._actor.remove_transition('width');
            this._actor.remove_transition('height');
            this._actor.set_position(r.x, r.y);
            this._actor.set_size(r.w, r.h);
            return;
        }
        this._actor.ease({x: r.x, y: r.y, width: r.w, height: r.h, duration: this._ms(duration), mode});
    }

    // ---- drawing ------------------------------------------------------------
    _shape(cr, w, h) {
        if (this._minimized || this._style !== 'notch') {
            // The pill, and the minimized line.
            const r = h / 2;
            cr.newSubPath();
            cr.arc(r, r, r, Math.PI / 2, 3 * Math.PI / 2);
            cr.arc(w - r, r, r, -Math.PI / 2, Math.PI / 2);
            cr.closePath();
            return;
        }
        // A notch against the top edge: shoulders that flare into the edge,
        // round corners under it.
        const s = this._shoulder;
        const r = Math.max(0, Math.min(Math.round(h / 4 * this._curve()), h / 2, (w - 2 * s) / 2));
        const side = Math.min(s, h - r);
        cr.moveTo(0, 0);
        cr.curveTo(s * 0.55, 0, s, side * 0.45, s, side);
        cr.lineTo(s, h - r);
        cr.arcNegative(s + r, h - r, r, Math.PI, Math.PI / 2);
        cr.lineTo(w - s - r, h);
        cr.arcNegative(w - s - r, h - r, r, Math.PI / 2, 0);
        cr.lineTo(w - s, side);
        cr.curveTo(w - s, side * 0.45, w - s * 0.55, 0, w, 0);
        cr.closePath();
    }

    _draw(area) {
        const [w, h] = area.get_surface_size();
        const cr = area.get_context();
        const t = this._theme;
        if (w < 2 || h < 2) {
            cr.$dispose();
            return;
        }

        if (this._minimized) {
            // The minimized line, in the text colour.
            this._shape(cr, w, h);
            const a = this._settings.get_int('island-line-opacity') / 100;
            cr.setSourceRGBA(...t.fg, Math.max(0.12, a));
            cr.fill();
            cr.$dispose();
            return;
        }
        if (this._style === 'bar') {
            // With GNOME's top bar hidden the island draws the whole bar;
            // otherwise the bar is the top bar itself (see _paintBar).
            if (this._topBarHidden) {
                cr.rectangle(0, 0, w, h);
                cr.setSourceRGBA(...t.bg, t.alpha);
                cr.fill();
                if (this._on('island-glass') && this._on('island-glass-light')) {
                    cr.rectangle(0, h - 1, w, 1);
                    cr.setSourceRGBA(1, 1, 1, t.light ? 0.10 : 0.12);
                    cr.fill();
                }
            }
            cr.$dispose();
            return;
        }

        this._shape(cr, w, h);
        cr.setSourceRGBA(...t.bg, t.alpha);
        cr.fillPreserve();

        const glass = this._on('island-glass');
        if (glass && this._on('island-glass-light')) {
            // macOS 27 glass: a sheen from the top, a lit bevel, light along
            // the bottom.
            const k = t.light ? 0.5 : 1;
            const sheen = new Cairo.LinearGradient(0, 0, 0, h);
            sheen.addColorStopRGBA(0, 1, 1, 1, 0.16 * k);
            sheen.addColorStopRGBA(0.55, 1, 1, 1, 0.02 * k);
            sheen.addColorStopRGBA(1, 1, 1, 1, 0.07 * k);
            cr.setSource(sheen);
            cr.fillPreserve();
            const edge = new Cairo.LinearGradient(0, 0, 0, h);
            edge.addColorStopRGBA(0, 1, 1, 1, this._style === 'notch' ? 0 : 0.30 * k);
            edge.addColorStopRGBA(0.6, 1, 1, 1, 0.10 * k);
            edge.addColorStopRGBA(1, 1, 1, 1, 0.26 * k);
            cr.setLineWidth(1.2);
            cr.setSource(edge);
            cr.stroke();
        } else if (glass) {
            cr.setLineWidth(1);
            cr.setSourceRGBA(1, 1, 1, t.light ? 0.25 : 0.12);
            cr.stroke();
        } else {
            cr.newPath();
        }

        if (t.vice) {
            // The neon line along the bottom: a wide glow, then the core.
            const s = this._shoulder;
            const x0 = s + h / 3;
            const x1 = w - s - h / 3;
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (const [width, alpha] of [[6, 0.18], [3.5, 0.35], [1.6, 1]]) {
                const grad = new Cairo.LinearGradient(x0, 0, x1, 0);
                grad.addColorStopRGBA(0, ...VICE[0], alpha);
                grad.addColorStopRGBA(0.5, ...VICE[1], alpha);
                grad.addColorStopRGBA(1, ...VICE[2], alpha);
                cr.setSource(grad);
                cr.setLineWidth(width);
                cr.moveTo(x0, h - 2.5);
                cr.lineTo(x1, h - 2.5);
                cr.stroke();
            }
        }
        cr.$dispose();
    }

    // ---- building -------------------------------------------------------------
    // An item: Windows lights a capsule behind it under the mouse (the slot,
    // 4 px in from the pill's top and bottom, 2 px past its sides) and
    // squeezes its icon when pressed.
    _item(child, onClick, name = '', padX = null) {
        const pad = padX ?? Math.round((this._px(ICON_SLOT) - this._px(ICON)) / 2) + this._px(2);
        const b = new St.Button({
            style_class: 'linhawk-island-item',
            style: `padding: 0 ${pad}px; height: ${this._px(PILL_HEIGHT) - 2 * this._px(4)}px;`,
            child,
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            accessible_name: name,
        });
        child.set_pivot_point(0.5, 0.5);
        b.connect('notify::pressed', () => {
            child.remove_transition('scale-x');
            child.remove_transition('scale-y');
            const down = b.pressed;
            child.ease({
                scale_x: down ? 0.82 : 1, scale_y: down ? 0.82 : 1,
                duration: this._ms(down ? 90 : 320),
                mode: down ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_OUT_BACK,
            });
        });
        if (onClick)
            b.connect('clicked', () => onClick(b));
        this._items.push(b);
        return b;
    }

    // A Fluent-style icon (modules/islandIcons.js) in the island's colours.
    _glyph(kind, scale = 1, state = {}) {
        const icon = makeIcon(kind, Math.round(this._px(ICON) * scale), s => this._iconColor(s), state);
        this._icons.push(icon);
        return icon;
    }

    _iconColor(state) {
        if (state.charging && this._on('island-battery-charge-color'))
            return [0.19, 0.82, 0.35, 0.95];
        return [...this._theme.fg, this._ink(0.95)];
    }

    // Like the mod's Fg(): on a light background texts and icons get darker.
    _ink(alpha) {
        if (this._theme.light && alpha >= 0.35)
            alpha = Math.min(1, 0.55 + alpha * 0.5);
        return alpha;
    }

    _label(text = '', style = '') {
        return new St.Label({text, y_align: Clutter.ActorAlign.CENTER, style});
    }

    _build() {
        this._icons = [];
        this._actor = new St.Widget({
            name: 'linhawkIsland',
            reactive: true,
            track_hover: true,
            clip_to_allocation: true,
            layout_manager: new Clutter.BinLayout(),
        });
        this._bg = new St.DrawingArea({x_expand: true, y_expand: true});
        this._bg.connect('repaint', area => this._draw(area));
        this._actor.connect('notify::width', () => this._bg.queue_repaint());
        this._actor.connect('notify::height', () => this._bg.queue_repaint());
        this._actor.add_child(this._bg);

        this._content = new St.BoxLayout({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: this._contentStyle(),
        });
        this._themeClass();
        this._actor.add_child(this._content);
        const c = this._content;

        // In the mod's order: the app in focus, the control center, the
        // volume, the battery, the clock, the bell, what's playing, the
        // power button, then the usage figures.
        this._appIcon = new St.Bin({y_align: Clutter.ActorAlign.CENTER, visible: false});
        c.add_child(this._appIcon);

        if (this._on('island-control-center')) {
            c.add_child(this._item(this._glyph('control'),
                b => this._panels.toggle('control', b), 'Control center'));
        }

        if (this._on('island-volume')) {
            const volBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
            this._volumeIcon = this._glyph('volume', 1, {level: 3});
            this._volumeText = this._label('', `margin-left: ${this._px(1)}px;`);
            this._volumeText.visible = false;
            volBox.add_child(this._volumeIcon);
            volBox.add_child(this._volumeText);
            this._volumeItem = this._item(volBox, b => this._panels.toggle('sound', b), 'Volume');
            this._volumeItem.reactive = true;
            this._volumeItem.connect('scroll-event', (_a, event) => this._onVolumeScroll(event));
            c.add_child(this._volumeItem);
        }

        // The battery glyph is low and wide: 1.2 times the others, like the
        // mod's, its percentage close beside it.
        this._batteryIcon = this._glyph('battery', 1.2, {percent: 100});
        this._batteryText = this._label('', `margin-left: ${this._px(2)}px;`);
        const batteryBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        batteryBox.add_child(this._batteryIcon);
        batteryBox.add_child(this._batteryText);
        this._batteryItem = this._item(batteryBox, b => this._panels.toggle('battery', b), 'Battery',
            this._px(5));
        this._batteryItem.visible = false;
        c.add_child(this._batteryItem);

        // The clock: semibold, figures of one width, AM/PM smaller; its slot
        // 12 px wider than the text, like the mod's.
        this._clockLabel = this._label('');
        this._clockLabel.clutter_text.use_markup = true;
        this._clock = this._item(this._clockLabel, b => this._panels.toggle('calendar', b), 'Calendar',
            this._px(6) + this._px(2));
        this._clock.visible = this._on('island-clock');
        c.add_child(this._clock);

        if (this._on('island-bell')) {
            const bellBox = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER, style: `spacing: ${this._px(2)}px;`});
            this._bellIcon = this._glyph('bell');
            this._bellCount = this._label('', `font-size: ${this._px(11)}px; font-weight: bold;`);
            bellBox.add_child(this._bellIcon);
            bellBox.add_child(this._bellCount);
            c.add_child(this._item(bellBox, b => this._panels.toggle('notifications', b), 'Notifications'));
            this._notifSettings.connectObject('changed::show-banners', () => this._syncBell(), this);
        }

        // What's playing: its cover (rounded), then the title and buttons
        // when it opens, and the equaliser.
        this._art = this._item(new St.Bin({y_align: Clutter.ActorAlign.CENTER}),
            b => this._panels.toggle('media', b), 'Now playing');
        this._art.visible = false;
        c.add_child(this._art);

        this._details = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            style: `spacing: ${this._px(2)}px;`,
        });
        this._text = new St.BoxLayout({
            ...vertical(),
            y_align: Clutter.ActorAlign.CENTER,
            style: `max-width: ${this._px(220)}px; margin: 0 ${this._px(4)}px;`,
        });
        this._title = this._label('', `font-size: ${this._px(12)}px;`);
        this._artist = this._label('', `font-size: ${this._px(10.5)}px; font-weight: normal;`);
        this._artist.opacity = 150;
        for (const l of [this._title, this._artist])
            l.clutter_text.ellipsize = 3;
        this._text.add_child(this._title);
        this._text.add_child(this._artist);
        this._details.add_child(this._text);
        this._controls = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        this._controls.add_child(this._item(this._glyph('previous', 0.85), () => this._current?.call('Previous'),
            'Previous'));
        this._playIcon = this._glyph('play', 0.85, {playing: true});
        this._controls.add_child(this._item(this._playIcon, () => this._current?.call('PlayPause'), 'Play or pause'));
        this._controls.add_child(this._item(this._glyph('next', 0.85), () => this._current?.call('Next'), 'Next'));
        this._details.add_child(this._controls);
        c.add_child(this._details);

        this._bars = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            reactive: true,
            style: `spacing: ${Math.max(1, this._px(2))}px; margin: 0 ${this._px(4)}px;`,
        });
        this._barActors = [];
        for (let i = 0; i < BARS; i++) {
            const bar = new St.Widget({
                y_align: Clutter.ActorAlign.CENTER,
                height: 3,
                width: Math.max(2, this._px(3)),
                style: `border-radius: 2px; background-color: ${rgba(VICE[2])};`,
            });
            this._bars.add_child(bar);
            this._barActors.push(bar);
        }
        this._bars.connect('button-release-event', () => {
            this._panels.toggle('media', this._art.visible ? this._art : this._bars);
            return Clutter.EVENT_STOP;
        });
        c.add_child(this._bars);
        const barMax = this._px(PILL_HEIGHT * 0.45);
        this._barsTimeline = new Clutter.Timeline({actor: this._actor, duration: 1000, repeat_count: -1});
        this._barsTimeline.connect('new-frame', () => {
            const t = GLib.get_monotonic_time() / 1e6;
            this._barActors.forEach((bar, i) => {
                const v = 0.5 + 0.5 * Math.sin(t * (5.1 + i * 1.7) + i * 1.3) * Math.sin(t * (2.3 + i * 0.6));
                bar.height = Math.round(3 + (barMax - 3) * Math.abs(v));
            });
        });

        if (this._on('island-power'))
            c.add_child(this._item(this._glyph('power'), b => this._panels.toggle('power', b), 'Power'));

        // CPU, RAM, network speed.
        this._usageLabel = this._label('', `font-size: ${this._px(11)}px; margin: 0 ${this._px(4)}px;`);
        this._usageLabel.visible = false;
        c.add_child(this._usageLabel);

        // Right-click: the island's own menu; a click on the line opens it.
        this._actor.connect('button-release-event', (_a, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                this._panels.toggle('menu', this._actor);
                return Clutter.EVENT_STOP;
            }
            if (this._minimized) {
                this._expandFromLine();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._actor.connect('notify::hover', () => this._onHover());

        if (this._on('island-focused-app')) {
            Shell.WindowTracker.get_default().connectObject('notify::focus-app', () => {
                this._syncApp();
                this._relayout(true);
            }, this);
        }
        this._syncApp();

        // Over the top bar.
        addChrome(this._actor, {affectsInputRegion: true, trackFullscreen: true});
        const ui = Main.layoutManager.uiGroup;
        const panelBox = Main.layoutManager.panelBox;
        if (panelBox && panelBox.get_parent() === ui)
            ui.set_child_above_sibling(this._actor, panelBox);
    }

    // GNOME's clock hides while the island shows the time; the calendar
    // opens under the island.
    _takeOverClock() {
        const dm = this._dateMenu;
        if (!dm)
            return;
        if (this._on('island-clock')) {
            dm.container.hide();
            // The top bar shows its items again after the lock screen.
            dm.container.connectObject('notify::visible', () => {
                if (dm.container.visible && this._actor)
                    dm.container.hide();
            }, this);
        }
        this._indicator = dm._indicator ?? null;
        this._indicator?.connectObject('notify::visible', () => this._syncBell(), this);
        this._syncBell();
    }

    // ---- clock -----------------------------------------------------------------
    _tick() {
        if (!this._clockLabel || !this._interface)
            return;
        const s = this._settings;
        let format = s.get_string('island-clock-format');
        if (format === 'system')
            format = this._interface.get_string('clock-format') === '24h' ? '24h' : '12h';
        const seconds = s.get_boolean('island-clock-seconds') ? ':%S' : '';
        const time = format === '24h' ? `%H:%M${seconds}` : `%-l:%M${seconds}`;
        const date = [];
        if (s.get_boolean('island-clock-weekday'))
            date.push('%a');
        if (s.get_boolean('island-clock-date'))
            date.push(s.get_string('island-date-order') === 'daymonth' ? '%-d %b' : '%b %-d');
        if (s.get_boolean('island-clock-year'))
            date.push('%Y');
        const now = GLib.DateTime.new_now_local();
        // The date, two spaces, the time; with 12 hours AM/PM after it,
        // smaller (the mod's SmallClockMarker).
        const main = now.format([date.join(' '), time].filter(Boolean).join('  ')) ?? '';
        const marker = format === '24h' ? '' : now.format('%p') ?? '';
        const markup = GLib.markup_escape_text(main, -1) +
            (marker ? ` <span size="smaller">${GLib.markup_escape_text(marker, -1)}</span>` : '');
        if (markup !== this._clockMarkup) {
            const before = this._clockMarkup?.length ?? 0;
            this._clockMarkup = markup;
            this._clockLabel.clutter_text.set_markup(markup);
            if (before !== markup.length)
                this._relayout(true);
        }
    }

    // ---- volume ------------------------------------------------------------------
    _watchVolume() {
        this._mixer = Volume.getMixerControl();
        this._mixer.connectObject('default-sink-changed', () => this._bindSink(),
            'state-changed', () => this._bindSink(), this);
        this._bindSink();
    }

    _bindSink() {
        this._sink?.disconnectObject(this);
        this._sink = this._mixer?.get_default_sink() ?? null;
        this._sink?.connectObject('notify::volume', () => this._syncVolume(),
            'notify::is-muted', () => this._syncVolume(), this);
        this._syncVolume();
    }

    // The mod's four glyphs: muted, then 0 to 3 waves.
    _syncVolume() {
        if (!this._volumeIcon)
            return;
        const sink = this._sink;
        const max = this._mixer?.get_vol_max_norm() || 65536;
        const v = sink ? sink.volume / max : 0;
        const muted = !sink || sink.is_muted || v <= 0.001;
        const level = v < 0.01 ? 0 : v < 0.34 ? 1 : v < 0.67 ? 2 : 3;
        this._volumeIcon.set({muted, level});
        const show = this._on('island-volume-percent') && !!sink;
        const text = show ? `${Math.round(v * 100)}%` : '';
        if (text !== this._volumeText.text || show !== this._volumeText.visible) {
            this._volumeText.text = text;
            this._volumeText.visible = show;
            this._relayout(true);
        }
    }

    // Scrolled, like on Windows: 2 % a step.
    _onVolumeScroll(event) {
        const sink = this._sink;
        if (!sink)
            return Clutter.EVENT_PROPAGATE;
        const max = this._mixer.get_vol_max_norm();
        let step = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP: step = 1; break;
        case Clutter.ScrollDirection.DOWN: step = -1; break;
        case Clutter.ScrollDirection.SMOOTH: {
            const [, dy] = event.get_scroll_delta();
            step = -dy;
            break;
        }
        }
        if (!step)
            return Clutter.EVENT_STOP;
        sink.volume = Math.round(Math.max(0, Math.min(max, sink.volume + step * max * 0.02)));
        if (sink.is_muted && step > 0)
            sink.change_is_muted(false);
        sink.push_volume();
        return Clutter.EVENT_STOP;
    }

    // ---- battery ---------------------------------------------------------------
    _watchBattery() {
        this._batteryCancel = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null,
            'org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice',
            'org.freedesktop.UPower.Device', this._batteryCancel, (_o, res) => {
                try {
                    this._battery = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (e) {
                    return;
                }
                this._battery.connectObject('g-properties-changed', () => this._syncBattery(), this);
                this._syncBattery();
            });
    }

    _syncBattery() {
        const p = this._battery;
        if (!p || !this._batteryItem)
            return;
        const present = p.get_cached_property('IsPresent')?.unpack() ?? false;
        const type = p.get_cached_property('Type')?.unpack() ?? 0;
        const shown = present && type === 2;   // 2 = battery
        const changed = shown !== this._batteryItem.visible;
        this._batteryItem.visible = shown;
        if (!shown) {
            if (changed)
                this._relayout(true);
            return;
        }
        const percent = Math.round(p.get_cached_property('Percentage')?.unpack() ?? 0);
        const state = p.get_cached_property('State')?.unpack() ?? 0;
        const charging = state === 1 || state === 4;   // charging, fully charged
        this._batteryIcon.set({percent, charging: state === 1});
        const showPercent = this._on('island-battery-percent');
        this._batteryText.text = showPercent ? `${percent}%` : '';
        this._batteryText.visible = showPercent;
        void charging;
        if (changed)
            this._relayout(true);
    }

    // ---- notifications -------------------------------------------------------
    _syncBell() {
        if (!this._bellIcon)
            return;
        const count = this._indicator?.visible ? (this._indicator._count ?? 0) : 0;
        const dnd = !this._notifSettings.get_boolean('show-banners');
        this._bellIcon.set({off: dnd});
        this._bellCount.text = count > 0 ? String(Math.min(count, 99)) : '';
        this._bellCount.visible = count > 0;
        this._relayout(true);
    }

    // ---- usage -------------------------------------------------------------------
    _read(path) {
        try {
            const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
            return ok ? new TextDecoder().decode(bytes) : '';
        } catch (e) {
            return '';
        }
    }

    _usage() {
        const parts = [];
        if (this._on('island-cpu')) {
            const f = this._read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
            const idle = (f[3] ?? 0) + (f[4] ?? 0);
            const total = f.reduce((a, b) => a + b, 0);
            if (this._cpuLast) {
                const dt = total - this._cpuLast.total;
                const di = idle - this._cpuLast.idle;
                parts.push(`CPU ${dt > 0 ? Math.round(100 * (1 - di / dt)) : 0}%`);
            }
            this._cpuLast = {idle, total};
        }
        if (this._on('island-ram')) {
            const mem = this._read('/proc/meminfo');
            const total = Number(mem.match(/MemTotal:\s+(\d+)/)?.[1] ?? 0);
            const avail = Number(mem.match(/MemAvailable:\s+(\d+)/)?.[1] ?? 0);
            if (total)
                parts.push(`RAM ${Math.round(100 * (1 - avail / total))}%`);
        }
        if (this._on('island-net-speed')) {
            let rx = 0, tx = 0;
            for (const line of this._read('/proc/net/dev').split('\n').slice(2)) {
                const [name, rest] = line.split(':');
                if (!rest || name.trim() === 'lo')
                    continue;
                const f = rest.trim().split(/\s+/).map(Number);
                rx += f[0];
                tx += f[8];
            }
            const now = GLib.get_monotonic_time() / 1e6;
            if (this._netLast) {
                const dt = Math.max(0.5, now - this._netLast.t);
                const fmt = b => b > 1e6 ? `${(b / 1e6).toFixed(1)}M` : `${Math.round(b / 1e3)}K`;
                parts.push(`↓${fmt((rx - this._netLast.rx) / dt)} ↑${fmt((tx - this._netLast.tx) / dt)}`);
            }
            this._netLast = {rx, tx, t: now};
        }
        const text = parts.join('   ');
        const was = this._usageLabel.visible;
        this._usageLabel.text = text;
        this._usageLabel.visible = text.length > 0;
        if (was !== this._usageLabel.visible || text.length !== (this._usageLen ?? 0))
            this._relayout(true);
        this._usageLen = text.length;
    }

    // ---- focused app -------------------------------------------------------------
    _syncApp() {
        if (!this._on('island-focused-app') || this._current) {
            this._appIcon.visible = false;
            return;
        }
        const app = Shell.WindowTracker.get_default().focus_app;
        this._appIcon.set_child(app ? app.create_icon_texture(this._px(18)) : null);
        this._appIcon.visible = !!app;
    }

    // ---- panels, GNOME's top bar ---------------------------------------------------
    // Called by the panel host: no auto-hide while a panel is open.
    _onPanel(open) {
        this._menuOpen = open;
        if (open) {
            this._hideId = this._clear(this._hideId);
            if (this._minimized)
                this._expandFromLine();
        } else {
            this._scheduleHide();
        }
    }

    // The island item under a point of the screen, if any.
    _itemAt(x, y) {
        for (const item of this._items) {
            if (!item.mapped)
                continue;
            const [ix, iy] = item.get_transformed_position();
            const [iw, ih] = item.get_transformed_size();
            if (x >= ix && x < ix + iw && y >= iy && y < iy + ih)
                return item;
        }
        return null;
    }

    // Like on Windows, the island is the top of the screen: GNOME's top bar
    // is hidden and gives its room back to the windows. It comes back in the
    // Activities overview.
    _hideTopBar() {
        const box = Main.layoutManager.panelBox;
        if (!box)
            return;
        this._topBarHidden = true;
        try {
            Main.layoutManager.untrackChrome(box);
        } catch (e) {
            // not tracked
        }
        trackChrome(box, {affectsStruts: false, trackFullscreen: false});
        box.hide();
        box.connectObject('notify::visible', () => {
            if (box.visible && this._topBarHidden && !Main.overview.visible)
                box.hide();
        }, this);
        Main.overview.connectObject(
            'showing', () => box.show(),
            'hidden', () => box.hide(), this);
    }

    _restoreTopBar() {
        if (!this._topBarHidden)
            return;
        this._topBarHidden = false;
        const box = Main.layoutManager.panelBox;
        box.disconnectObject(this);
        Main.overview.disconnectObject(this);
        try {
            Main.layoutManager.untrackChrome(box);
        } catch (e) {
            // not tracked
        }
        trackChrome(box, {affectsStruts: true, trackFullscreen: true});
        box.show();
    }

    // ---- hover, auto-hide --------------------------------------------------------
    _onHover() {
        if (this._minimized)
            return;
        if (this._on('island-expand-on-hover') && this._current) {
            this._collapseId = this._clear(this._collapseId);
            if (this._actor.hover) {
                this._setExpanded(true);
            } else {
                this._collapseId = this._timeout(350, () => {
                    this._collapseId = 0;
                    this._setExpanded(false);
                });
            }
        }
        this._scheduleHide();
    }

    _setExpanded(open) {
        if (open === this._expanded)
            return;
        this._expanded = open;
        this._syncDetails();
        if (open)
            this._relayout(true, Clutter.AnimationMode.EASE_OUT_BACK, 420);
        else
            this._relayout(true, Clutter.AnimationMode.EASE_IN_OUT_CUBIC, 260);
    }

    _syncDetails() {
        const p = this._current;
        const titleAlways = this._on('island-media-title');
        const buttonsAlways = this._on('island-media-buttons');
        const show = !!p && (this._expanded || titleAlways || buttonsAlways);
        this._details.visible = show;
        if (!show)
            return;
        this._text.visible = this._expanded || titleAlways;
        this._controls.visible = this._expanded || buttonsAlways;
    }

    _scheduleHide() {
        if (!this._on('island-autohide') || !this._actor)
            return;
        this._hideId = this._clear(this._hideId);
        if (this._minimized || this._menuOpen || this._actor.hover)
            return;
        const delay = Math.max(300, this._settings.get_int('island-autohide-delay') * 100);
        this._hideId = this._timeout(delay, () => {
            this._hideId = 0;
            if (!this._menuOpen && !this._actor?.hover && !this._pointerNear)
                this._minimize();
        });
    }

    _minimize() {
        if (this._minimized || !this._actor)
            return;
        this._setExpanded(false);
        this._minimized = true;
        this._content.ease({
            opacity: 0, duration: this._ms(120), mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._minimized && this._content)
                    this._content.visible = false;
            },
        });
        this._relayout(true, Clutter.AnimationMode.EASE_IN_OUT_CUBIC, 320);
        this._bg.queue_repaint();
    }

    _expandFromLine() {
        if (!this._minimized || !this._actor)
            return;
        this._minimized = false;
        this._content.remove_all_transitions();
        this._content.visible = true;
        this._content.opacity = 0;
        this._relayout(true, Clutter.AnimationMode.EASE_OUT_BACK, 420);
        this._content.ease({
            opacity: 255, delay: this._ms(120), duration: this._ms(220),
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._bg.queue_repaint();
        this._scheduleHide();
    }

    _onPointer(x, y) {
        if (!this._actor)
            return;
        const m = this._monitor;
        const cx = m.x + m.width / 2;
        let near;
        if (this._minimized) {
            near = y <= m.y + this._px(10) && Math.abs(x - cx) <= this._px(LINE_HOVER_WIDTH) / 2 + 8;
            if (near)
                this._expandFromLine();
        } else {
            const [ax, ay] = this._actor.get_transformed_position();
            const [aw, ah] = this._actor.get_transformed_size();
            near = x >= ax - 8 && x <= ax + aw + 8 && y >= ay - 4 && y <= ay + ah + 8;
            if (this._pointerNear && !near)
                this._scheduleHide();
        }
        this._pointerNear = near;
    }

    // ---- players -------------------------------------------------------------------
    _watchPlayers() {
        if (!this._on('island-media'))
            return;
        this._nameWatchId = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus',
            'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
            Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
                const [name, , newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                if (newOwner)
                    this._addPlayer(name);
                else
                    this._removePlayer(name);
            });
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, new GLib.VariantType('(as)'), Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                try {
                    const [names] = conn.call_finish(res).deepUnpack();
                    names.filter(n => n.startsWith(MPRIS_PREFIX)).forEach(n => this._addPlayer(n));
                } catch (e) {
                    console.error(`LinHawk island: ${e.message}`);
                }
            });
    }

    _addPlayer(name) {
        if (this._players.has(name))
            return;
        this._players.set(name, new Player(name, () => this._update()));
    }

    _removePlayer(name) {
        this._players.get(name)?.destroy();
        this._players.delete(name);
        this._update();
    }

    _pick() {
        const players = [...this._players.values()].filter(p => p.status !== 'Stopped' && (p.title || p.identity));
        const playing = players.filter(p => p.status === 'Playing');
        const pool = playing.length ? playing : players;
        pool.sort((a, b) => b.changedAt - a.changedAt);
        return pool[0] ?? null;
    }

    _cover(player, size) {
        if (player.artUrl.startsWith('file://')) {
            return new St.Icon({
                gicon: new Gio.FileIcon({file: Gio.File.new_for_uri(player.artUrl)}),
                icon_size: size,
            });
        }
        const app = player.desktopEntry
            ? Shell.AppSystem.get_default().lookup_app(`${player.desktopEntry}.desktop`)
            : null;
        return app ? app.create_icon_texture(size)
            : new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: Math.round(size * 0.8)});
    }

    _update() {
        if (!this._actor)
            return;
        const player = this._on('island-media') ? this._pick() : null;
        const had = !!this._current;
        this._current = player;

        if (!player) {
            this._barsTimeline.stop();
            this._bars.visible = false;
            this._art.visible = false;
            this._artKey = null;
            this._expanded = false;
            this._syncDetails();
            this._syncApp();
            if (had)
                this._relayout(true);
            return;
        }

        this._title.text = player.title || player.identity;
        this._artist.text = player.artist;
        this._artist.visible = player.artist.length > 0;
        this._playIcon.set({playing: player.status === 'Playing'});
        const key = `${player.busName}|${player.artUrl}`;
        if (this._artKey !== key) {
            this._artKey = key;
            this._art.child.set_child(this._cover(player, this._px(18)));
        }
        this._appIcon.visible = false;
        this._art.visible = true;
        this._bars.visible = true;
        this._syncDetails();

        const playing = player.status === 'Playing';
        this._bars.opacity = playing ? 255 : 90;
        if (playing && !this._barsTimeline.is_playing())
            this._barsTimeline.start();
        else if (!playing) {
            this._barsTimeline.stop();
            this._barActors.forEach(b => (b.height = 3));
        }

        if (!had) {
            // Music started: out of the line, with a bounce like the
            // Dynamic Island.
            if (this._minimized)
                this._expandFromLine();
            else
                this._relayout(true, Clutter.AnimationMode.EASE_OUT_BACK, 480);
            this._scheduleHide();
        } else {
            this._relayout(true);
        }
    }
}
