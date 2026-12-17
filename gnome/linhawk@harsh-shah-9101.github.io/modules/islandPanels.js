// SPDX-License-Identifier: GPL-3.0-or-later
//
// The island's own panels, like the Windows mod's (none of GNOME's top bar
// menus): a click on an item opens its panel under it, growing out from
// behind the pill with a little bounce, in the island's theme with 26 px
// corners (kIslandPanelRadius) and an 8 px gap (kPanelGap).
//   control        the control center, like macOS: Wi-Fi (with the
//                  networks), Bluetooth, airplane mode, Do Not Disturb,
//                  night light, dark mode, the display's brightness, the
//                  sound, what's playing and shortcuts
//   calendar       the month with today in red
//   battery        the charge, the time left and the power mode
//   media          the cover, the controls, the volume and each app's volume
//   notifications  the list, clear all, Do Not Disturb
//   power          lock, suspend, log out, restart, power off
//   menu           the island's own menu (right-click)
// Click outside or press Esc to close; a click on another item of the
// island opens that one's panel.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {vertical} from '../lib/util.js';

const ACCENT = [0.04, 0.52, 1.0];        // macOS blue
const TODAY = [1.0, 0.27, 0.23];         // macOS red
const GAP = 8;                           // kPanelGap
const RADIUS = 26;                       // kIslandPanelRadius

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rgba = ([r, g, b], a = 1) =>
    `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;

function hasSchema(id) {
    return !!Gio.SettingsSchemaSource.get_default()?.lookup(id, true);
}

function launchApp(ids, command = null) {
    const system = Shell.AppSystem.get_default();
    for (const id of ids) {
        const app = system.lookup_app(id);
        if (app) {
            app.activate();
            return;
        }
    }
    if (command) {
        try {
            GLib.spawn_command_line_async(command);
        } catch (e) {
            console.error(`LinHawk island: ${e.message}`);
        }
    }
}

function openSettings(panel = '') {
    try {
        GLib.spawn_command_line_async(`gnome-control-center ${panel}`.trim());
    } catch (e) {
        launchApp(['org.gnome.Settings.desktop', 'gnome-control-center.desktop']);
    }
}

function setProperty(proxy, name, variant) {
    proxy.call('org.freedesktop.DBus.Properties.Set',
        new GLib.Variant('(ssv)', [proxy.g_interface_name, name, variant]),
        Gio.DBusCallFlags.NONE, -1, null, null);
}

function duration(seconds) {
    if (!seconds || seconds <= 0)
        return '';
    const h = Math.floor(seconds / 3600);
    const m = Math.round((seconds % 3600) / 60);
    return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

// ---- system services, made once and shared by the panels -------------
class Services {
    constructor() {
        this._cancellable = new Gio.Cancellable();
        this._waiters = new Map();
        this._ready = new Map();
    }

    _get(slot, make, cb) {
        if (this._ready.has(slot)) {
            const value = this._ready.get(slot);
            if (value)
                cb(value);
            return;
        }
        const waiters = this._waiters.get(slot) ?? [];
        waiters.push(cb);
        this._waiters.set(slot, waiters);
        if (waiters.length > 1)
            return;
        make(value => {
            if (this._cancellable.is_cancelled())
                return;
            this._ready.set(slot, value);
            const list = this._waiters.get(slot) ?? [];
            this._waiters.delete(slot);
            if (value)
                list.forEach(f => f(value));
        });
    }

    _proxy(slot, bus, name, path, iface, cb) {
        this._get(slot, done => {
            Gio.DBusProxy.new_for_bus(bus, Gio.DBusProxyFlags.NONE, null, name, path, iface,
                this._cancellable, (_o, res) => {
                    try {
                        done(Gio.DBusProxy.new_for_bus_finish(res));
                    } catch (e) {
                        done(null);
                    }
                });
        }, cb);
    }

    nm(cb) {
        this._get('nm', done => {
            NM.Client.new_async(this._cancellable, (_o, res) => {
                try {
                    done(NM.Client.new_finish(res));
                } catch (e) {
                    done(null);
                }
            });
        }, cb);
    }

    rfkill(cb) {
        this._proxy('rfkill', Gio.BusType.SESSION, 'org.gnome.SettingsDaemon.Rfkill',
            '/org/gnome/SettingsDaemon/Rfkill', 'org.gnome.SettingsDaemon.Rfkill', cb);
    }

    screen(cb) {
        this._proxy('screen', Gio.BusType.SESSION, 'org.gnome.SettingsDaemon.Power',
            '/org/gnome/SettingsDaemon/Power', 'org.gnome.SettingsDaemon.Power.Screen', cb);
    }

    battery(cb) {
        this._proxy('battery', Gio.BusType.SYSTEM, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', cb);
    }

    profiles(cb) {
        // The new name first, then the old one.
        this._get('profiles', done => {
            const tryName = (names, i) => {
                if (i >= names.length) {
                    done(null);
                    return;
                }
                const [name, path] = names[i];
                Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, name, path, name,
                    this._cancellable, (_o, res) => {
                        let proxy = null;
                        try {
                            proxy = Gio.DBusProxy.new_for_bus_finish(res);
                        } catch (e) {
                            // try the next
                        }
                        if (proxy?.get_cached_property('ActiveProfile'))
                            done(proxy);
                        else
                            tryName(names, i + 1);
                    });
            };
            tryName([
                ['org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles'],
                ['net.hadess.PowerProfiles', '/net/hadess/PowerProfiles'],
            ], 0);
        }, cb);
    }

    destroy() {
        this._cancellable.cancel();
        this._waiters.clear();
        this._ready.clear();
    }
}

// ---- the panel host ------------------------------------------------------
export class PanelHost {
    constructor(island) {
        this._island = island;
        this._services = new Services();
        this._panel = null;
    }

    get isOpen() {
        return !!this._panel;
    }

    toggle(kind, source) {
        if (this._panel && this._panel.kind === kind) {
            this.close();
            return;
        }
        this.close(true);
        let panel = null;
        try {
            panel = new Panel(this, kind, source);
            this._panel = panel;
            panel.open();
        } catch (e) {
            console.error(`LinHawk island panel "${kind}": ${e.message}\n${e.stack}`);
            Main.notifyError(`LinHawk: the island's ${kind} panel failed`, e.message);
            this._panel = null;
            panel?.close(true);
            this._island._onPanel(false);
        }
    }

    close(instant = false) {
        const panel = this._panel;
        this._panel = null;
        panel?.close(instant);
    }

    _closed(panel) {
        if (this._panel === panel)
            this._panel = null;
        this._island._onPanel(!!this._panel);
    }

    destroy() {
        this.close(true);
        this._services.destroy();
    }
}

// ---- one panel -------------------------------------------------------------
class Panel {
    constructor(host, kind, source) {
        this.kind = kind;
        this._host = host;
        this._services = host._services;
        const island = this._island = host._island;
        this._source = source;
        this._k = island._settings.get_int('island-panel-size') / 100;
        this._speed = island._speed;
        const t = island._theme;
        this._fg = t.fg;
        this._light = t.light;
        this._closing = false;
        this._connected = new Set();
        this._timers = new Set();

        const m = this._monitor = island._monitor;
        this._root = new St.Widget({
            reactive: true, can_focus: true,
            x: m.x, y: m.y, width: m.width, height: m.height,
        });
        this._radius = this.px(RADIUS);
        // The island's own colour (the panel grows out of it), a little
        // more opaque so that its contents read.
        this._bgAlpha = Math.max(t.alpha, Math.min(1, t.alpha + 0.06));
        this._theme = t;
        this._card = new St.Widget({
            reactive: true,
            layout_manager: new Clutter.BinLayout(),
            style: this._cardStyle(this._radius),
        });
        if (island._on('island-glass') && island._on('island-glass-light')) {
            const sheen = new St.DrawingArea({x_expand: true, y_expand: true});
            sheen.connect('repaint', area => this._drawSheen(area, this._shownRadius ?? this._radius));
            this._card.add_child(sheen);
            this._sheen = sheen;
        }
        // The contents, clipped to the shape while it grows (the card's
        // shadow is outside it, so the card itself is not clipped).
        this._clip = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true, y_expand: true,
            clip_to_allocation: true,
        });
        this._box = new St.BoxLayout({
            ...vertical(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            style: `padding: ${this.px(14)}px; spacing: ${this.px(10)}px; color: ${rgba(t.fg)}; ` +
                `font-size: ${this.px(13)}px;`,
        });
        this._clip.add_child(this._box);
        this._card.add_child(this._clip);
        this._root.add_child(this._card);
    }

    px(v) {
        return Math.round(v * this._k);
    }

    _cardStyle(radius) {
        const t = this._theme;
        return `background-color: ${rgba(t.bg, this._bgAlpha)}; border-radius: ${Math.round(radius)}px; ` +
            `border: 1px solid ${t.light ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.10)'}; ` +
            `box-shadow: 0 ${this.px(10)}px ${this.px(34)}px rgba(0, 0, 0, ${t.light ? 0.22 : 0.45});`;
    }

    _ms(v) {
        return Math.round(v / this._speed);
    }

    open() {
        Main.uiGroup.add_child(this._root);
        // Out from behind the pill: under the island (the modal grab still
        // takes every click, see _onPress).
        const islandActor = this._island._actor;
        if (islandActor?.get_parent() === Main.uiGroup)
            Main.uiGroup.set_child_below_sibling(this._root, islandActor);
        this._build();
        this._place();

        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        this._root.grab_key_focus();
        this._root.connect('button-press-event', (_a, event) => this._onPress(event));
        this._root.connect('key-press-event', (_a, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this._host.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._root.connect('destroy', () => this._onDestroy());
        this._island._onPanel(true);

        this._morph(true);
    }

    // Like the mod's panels: the island's shape stretches into the panel,
    // sideways first with a little bounce (a spring of 0.55 s, damping
    // 0.62), downwards 50 ms later straight to its size (0.65 s, no
    // overshoot); its corners go from the pill's to 26 px; the contents
    // fade in once it is 45 % down, sliding 10 px into place. Closing goes
    // back into the island (0.42 s).
    _morph(opening, onDone = null) {
        const card = this._card;
        const m = this._monitor;
        const [ix, iy] = this._island._actor.get_transformed_position();
        const [iw, ih] = this._island._actor.get_transformed_size();
        const from = {x: ix - m.x, y: iy - m.y, w: Math.max(iw, 1), h: Math.max(ih, 1), r: ih / 2};
        if (!this._final) {
            const [, natW] = card.get_preferred_width(-1);
            const [, natH] = card.get_preferred_height(natW);
            this._final = {x: card.x, y: card.y, w: natW, h: natH};
        }
        const to = {...this._final, r: this._radius};
        // (The card has a 1 px border around its contents.)
        this._box.set_size(Math.max(1, to.w - 2), Math.max(1, to.h - 2));
        this._morphTimeline?.stop();

        const spring = (t, seconds, damping) => {
            if (t <= 0)
                return 0;
            if (damping >= 1) {
                const w = 5.8 / seconds;
                return 1 - Math.exp(-w * t) * (1 + w * t);
            }
            const w = 4 / (damping * seconds);
            const wd = w * Math.sqrt(1 - damping * damping);
            return 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + damping * w / wd * Math.sin(wd * t));
        };
        const ease = t => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
        const lerp = (a, b, t) => a + (b - a) * t;
        const total = opening ? 0.75 : 0.42;
        const startOpacity = card.opacity;

        const frame = seconds => {
            let tx, ty;
            if (opening) {
                tx = clamp(spring(seconds, 0.55, 0.62), -0.05, 1.08);
                ty = clamp(spring(seconds - 0.05, 0.65, 1), -0.05, 1.08);
            } else {
                const k = 1 - ease(clamp(seconds / total, 0, 1));
                tx = k;
                ty = k;
            }
            const progress = clamp(ty, 0, 1);
            const x = lerp(from.x, to.x, tx);
            const w = Math.max(1, lerp(from.w, to.w, tx));
            const y = lerp(from.y, to.y, ty);
            const h = Math.max(1, lerp(from.h, to.h, ty));
            card.set_position(Math.round(x), Math.round(y));
            card.set_size(Math.round(w), Math.round(h));
            const r = clamp(lerp(from.r, to.r, progress), 0, Math.min(w, h) / 2);
            this._shownRadius = r;
            card.style = this._cardStyle(r);
            const contents = clamp((progress - 0.45) / 0.55, 0, 1);
            this._box.opacity = Math.round(255 * contents);
            this._box.translation_y = -(1 - progress) * this.px(10);
            card.opacity = opening
                ? Math.round(255 * clamp(seconds / 0.08, 0, 1))
                : Math.round(startOpacity * clamp((1 - seconds / total) / 0.25, 0, 1));
        };

        const finish = () => {
            this._morphTimeline = null;
            if (opening) {
                frame(10);
                // Free again to follow its contents (another page).
                card.set_size(-1, -1);
                this._box.set_size(-1, -1);
                this._box.translation_y = 0;
                this._box.opacity = 255;
                card.opacity = 255;
                this._shownRadius = this._radius;
                card.style = this._cardStyle(this._radius);
            }
            onDone?.();
        };

        if (this._island._ms(1000) <= 0 || !card.get_stage()) {
            finish();
            return;
        }
        const duration = Math.max(1, Math.round(total * 1000 / this._speed));
        const timeline = new Clutter.Timeline({actor: card, duration});
        timeline.connect('new-frame', () => {
            try {
                frame(timeline.get_elapsed_time() / 1000 * this._speed);
            } catch (e) {
                timeline.stop();
            }
        });
        timeline.connect('stopped', () => {
            if (this._morphTimeline === timeline)
                finish();
        });
        this._morphTimeline = timeline;
        frame(0);
        timeline.start();
    }

    close(instant = false) {
        if (this._closing)
            return;
        this._closing = true;
        this._popModal();
        this._host._closed(this);
        if (instant || !this._root.get_parent()) {
            this._root.destroy();
            return;
        }
        this._root.reactive = false;
        if (this._morphTimeline) {
            const t = this._morphTimeline;
            this._morphTimeline = null;
            t.stop();
        }
        const [, natW] = this._card.get_preferred_width(-1);
        const [, natH] = this._card.get_preferred_height(natW);
        this._final = {x: this._card.x, y: this._card.y,
            w: this._card.width || natW, h: this._card.height || natH};
        try {
            this._morph(false, () => this._root.destroy());
        } catch (e) {
            this._root.destroy();
        }
    }

    _popModal() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
    }

    _onDestroy() {
        this._popModal();
        this._reset(false);
        if (!this._closing) {
            this._closing = true;
            this._host._closed(this);
        }
    }

    // Disconnects everything this panel listens to and stops its timers.
    _reset(clear = true) {
        for (const obj of this._connected) {
            try {
                obj.disconnectObject(this);
            } catch (e) {
                // gone
            }
        }
        this._connected.clear();
        for (const id of this._timers)
            GLib.source_remove(id);
        this._timers.clear();
        if (clear)
            this._box.destroy_all_children();
    }

    _connect(obj, ...args) {
        obj.connectObject(...args, this);
        this._connected.add(obj);
    }

    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
    }

    _onPress(event) {
        const [x, y] = event.get_coords();
        if (this._inside(this._card, x, y))
            return Clutter.EVENT_PROPAGATE;
        const item = this._island._itemAt(x, y);
        const source = this._source;
        this._host.close();
        if (item && item !== source)
            item.emit('clicked', 1);
        return Clutter.EVENT_STOP;
    }

    _inside(actor, x, y) {
        const [ax, ay] = actor.get_transformed_position();
        const [aw, ah] = actor.get_transformed_size();
        return x >= ax && x < ax + aw && y >= ay && y < ay + ah;
    }

    // Under the item clicked, inside the screen.
    _place() {
        const m = this._monitor;
        const [, natW] = this._card.get_preferred_width(-1);
        let anchor = m.x + m.width / 2;
        if (this._source?.mapped) {
            const [sx] = this._source.get_transformed_position();
            const [sw] = this._source.get_transformed_size();
            anchor = sx + sw / 2;
        }
        const r = this._island._targetRect();
        const x = clamp(Math.round(anchor - m.x - natW / 2), 10, Math.max(10, m.width - natW - 10));
        const y = r.y + r.h - m.y + this.px(GAP);
        this._card.set_position(x, y);
    }

    _drawSheen(area, radius) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            const r = Math.min(radius, w / 2, h / 2);
            cr.newSubPath();
            cr.arc(w - r, r, r, -Math.PI / 2, 0);
            cr.arc(w - r, h - r, r, 0, Math.PI / 2);
            cr.arc(r, h - r, r, Math.PI / 2, Math.PI);
            cr.arc(r, r, r, Math.PI, 3 * Math.PI / 2);
            cr.closePath();
            cr.clip();
            const k = this._light ? 0.5 : 1;
            const sheen = new Cairo.LinearGradient(0, 0, 0, Math.min(h, 120));
            sheen.addColorStopRGBA(0, 1, 1, 1, 0.12 * k);
            sheen.addColorStopRGBA(1, 1, 1, 1, 0);
            cr.setSource(sheen);
            cr.paint();
        } catch (e) {
            // no sheen
        }
        cr.$dispose();
    }

    // ---- small UI pieces --------------------------------------------------
    _ink(a) {
        return rgba(this._fg, a);
    }

    _tileStyle(extra = '') {
        const bg = this._light ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.08)';
        return `background-color: ${bg}; border-radius: ${this.px(16)}px; padding: ${this.px(10)}px; ${extra}`;
    }

    _tile(extra = '', vert = true) {
        return new St.BoxLayout({
            ...(vert ? vertical() : {}),
            x_expand: true,
            style: this._tileStyle(`spacing: ${this.px(8)}px; ${extra}`),
        });
    }

    _label(text, size = 13, bold = false, alpha = 1, extra = '') {
        const label = new St.Label({
            text: text ?? '',
            y_align: Clutter.ActorAlign.CENTER,
            style: `font-size: ${this.px(size)}px; font-weight: ${bold ? 'bold' : 'normal'}; ` +
                `color: ${this._ink(alpha)}; ${extra}`,
        });
        label.clutter_text.ellipsize = 3;
        return label;
    }

    _icon(name, size = 16, fallback = null) {
        const icon = new St.Icon({icon_name: name, icon_size: this.px(size), y_align: Clutter.ActorAlign.CENTER});
        if (fallback)
            icon.fallback_icon_name = fallback;
        return icon;
    }

    // A round button, blue when on (like macOS).
    _circle(iconName, onClick, size = 30, fallback = null) {
        const icon = this._icon(iconName, size * 0.5, fallback);
        const button = new St.Button({
            child: icon, can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
        });
        const s = this.px(size);
        const set = on => {
            const bg = on ? rgba(ACCENT) : (this._light ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.14)');
            button.style = `width: ${s}px; height: ${s}px; border-radius: ${s}px; background-color: ${bg}; ` +
                `color: ${on ? '#ffffff' : this._ink(0.9)};`;
        };
        set(false);
        if (onClick)
            button.connect('clicked', () => onClick());
        return {button, icon, set};
    }

    _row(iconName, text, onClick, trailing = null) {
        const box = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(10)}px;`});
        if (iconName)
            box.add_child(this._icon(iconName, 16));
        const label = this._label(text, 13);
        label.x_expand = true;
        box.add_child(label);
        if (trailing)
            box.add_child(trailing);
        const button = new St.Button({
            child: box, x_expand: true, can_focus: true,
            style_class: 'linhawk-panel-row',
            style: `border-radius: ${this.px(10)}px; padding: ${this.px(7)}px ${this.px(8)}px;`,
        });
        button.connect('clicked', () => onClick());
        return button;
    }

    _header(title, back = null, trailing = null) {
        const box = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(8)}px;`});
        if (back) {
            const b = this._circle('go-previous-symbolic', back, 26);
            box.add_child(b.button);
        }
        const label = this._label(title, 15, true);
        label.x_expand = true;
        box.add_child(label);
        if (trailing)
            box.add_child(trailing);
        return box;
    }

    // A slider in the island's colours; set() moves it without feedback.
    _slider(onChange) {
        const slider = new Slider.Slider(0);
        slider.x_expand = true;
        slider.y_align = Clutter.ActorAlign.CENTER;
        slider.style = `-barlevel-height: ${this.px(6)}px; -slider-handle-radius: ${this.px(9)}px; ` +
            `color: ${this._light ? '#ffffff' : '#ffffff'}; ` +
            `-barlevel-active-background-color: ${this._ink(0.92)}; ` +
            `-barlevel-background-color: ${this._ink(0.18)}; height: ${this.px(22)}px;`;
        let syncing = false;
        slider.connect('notify::value', () => {
            if (!syncing)
                onChange(slider.value);
        });
        return {
            actor: slider,
            set: v => {
                syncing = true;
                slider.value = clamp(v, 0, 1);
                syncing = false;
            },
        };
    }

    _settings(id) {
        return hasSchema(id) ? new Gio.Settings({schema_id: id}) : null;
    }

    // ---- building -----------------------------------------------------------
    _build() {
        const builders = {
            control: () => this._buildControl(),
            calendar: () => this._buildCalendar(),
            battery: () => this._buildBattery(),
            media: () => this._buildMedia(),
            sound: () => this._buildSound(),
            notifications: () => this._buildNotifications(),
            power: () => this._buildPower(),
            menu: () => this._buildMenu(),
        };
        (builders[this.kind] ?? builders.control)();
    }

    _switchTo(kind) {
        const source = this._source;
        this._host.close(true);
        this._host.toggle(kind, source);
    }

    // ---- control center -------------------------------------------------------
    _buildControl() {
        this._box.width = this.px(360);
        const sp = this.px(10);

        const top = new St.BoxLayout({x_expand: true, style: `spacing: ${sp}px;`});
        const conn = this._tile(`spacing: ${this.px(10)}px;`);
        const right = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${sp}px;`});
        top.add_child(conn);
        top.add_child(right);
        this._box.add_child(top);

        // Wi-Fi: the circle turns it on/off, the name opens the networks.
        const wifi = this._toggleRow('network-wireless-signal-excellent-symbolic', 'Wi-Fi',
            () => this._services.nm(c => this._setWireless(c, !c.wireless_enabled)),
            () => this._wifiPage());
        conn.add_child(wifi.actor);
        this._services.nm(client => {
            const sync = () => {
                const on = client.wireless_enabled;
                const active = client.get_primary_connection?.() ?? client.primary_connection;
                wifi.set(on, active ? active.get_id() : (on ? 'Not connected' : 'Off'));
            };
            this._connect(client, 'notify::wireless-enabled', sync, 'notify::primary-connection', sync);
            sync();
        });

        // Bluetooth and airplane mode (GNOME's rfkill service).
        const bt = this._toggleRow('bluetooth-active-symbolic', 'Bluetooth',
            () => this._services.rfkill(p => {
                const off = p.get_cached_property('BluetoothAirplaneMode')?.unpack() ?? false;
                setProperty(p, 'BluetoothAirplaneMode', new GLib.Variant('b', !off));
            }),
            () => {
                this._host.close(true);
                openSettings('bluetooth');
            });
        const air = this._toggleRow('airplane-mode-symbolic', 'Airplane Mode',
            () => this._services.rfkill(p => {
                const on = p.get_cached_property('AirplaneMode')?.unpack() ?? false;
                setProperty(p, 'AirplaneMode', new GLib.Variant('b', !on));
            }));
        conn.add_child(bt.actor);
        conn.add_child(air.actor);
        bt.actor.visible = false;
        this._services.rfkill(p => {
            const sync = () => {
                const has = p.get_cached_property('BluetoothHasAirplaneMode')?.unpack() ?? false;
                const off = p.get_cached_property('BluetoothAirplaneMode')?.unpack() ?? true;
                const hard = p.get_cached_property('BluetoothHardwareAirplaneMode')?.unpack() ?? false;
                bt.actor.visible = has;
                bt.set(has && !off && !hard, hard ? 'Off (switch)' : off ? 'Off' : 'On');
                const airOn = p.get_cached_property('AirplaneMode')?.unpack() ?? false;
                air.set(airOn, airOn ? 'On' : 'Off');
            };
            this._connect(p, 'g-properties-changed', sync);
            sync();
        });

        // Do Not Disturb, night light, dark mode.
        const notif = this._settings('org.gnome.desktop.notifications');
        if (notif) {
            const dnd = this._toggleTile('notifications-disabled-symbolic', 'Do Not Disturb',
                () => notif.set_boolean('show-banners', !notif.get_boolean('show-banners')));
            const sync = () => dnd.set(!notif.get_boolean('show-banners'));
            this._connect(notif, 'changed::show-banners', sync);
            sync();
            right.add_child(dnd.actor);
        }
        const color = this._settings('org.gnome.settings-daemon.plugins.color');
        if (color) {
            const night = this._toggleTile('night-light-symbolic', 'Night Light',
                () => color.set_boolean('night-light-enabled', !color.get_boolean('night-light-enabled')));
            const sync = () => night.set(color.get_boolean('night-light-enabled'));
            this._connect(color, 'changed::night-light-enabled', sync);
            sync();
            right.add_child(night.actor);
        }
        const iface = this._settings('org.gnome.desktop.interface');
        if (iface) {
            const dark = this._toggleTile('dark-mode-symbolic', 'Dark Mode', () => {
                const isDark = iface.get_string('color-scheme') === 'prefer-dark';
                iface.set_string('color-scheme', isDark ? 'default' : 'prefer-dark');
            }, 'weather-clear-night-symbolic');
            const sync = () => dark.set(iface.get_string('color-scheme') === 'prefer-dark');
            this._connect(iface, 'changed::color-scheme', sync);
            sync();
            right.add_child(dark.actor);
        }

        this._addDisplay();
        this._addSound();
        this._addNowPlaying();

        // Shortcuts.
        const shortcuts = new St.BoxLayout({x_expand: true, style: `spacing: ${sp}px;`});
        const shortcut = (icon, text, fn, fallback = null) => {
            const box = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(4)}px;`});
            const c = this._circle(icon, fn, 40, fallback);
            box.add_child(c.button);
            const label = this._label(text, 10.5, false, 0.75);
            label.x_align = Clutter.ActorAlign.CENTER;
            box.add_child(label);
            shortcuts.add_child(box);
            return c;
        };
        shortcut('camera-photo-symbolic', 'Screenshot', () => {
            this._host.close(true);
            // After the panel is gone, so it is not in the picture.
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 160, () => {
                try {
                    Main.screenshotUI.open()?.catch?.(e => console.error(`LinHawk: ${e.message}`));
                } catch (e) {
                    console.error(`LinHawk: ${e.message}`);
                }
                return GLib.SOURCE_REMOVE;
            });
        });
        shortcut('system-lock-screen-symbolic', 'Lock', () => {
            this._host.close(true);
            SystemActions.getDefault().activateLockScreen();
        });
        shortcut('org.gnome.Settings-symbolic', 'Settings', () => {
            this._host.close(true);
            openSettings();
        }, 'emblem-system-symbolic');
        shortcut('system-shutdown-symbolic', 'Power', () => this._switchTo('power'));
        this._box.add_child(shortcuts);
    }

    _toggleRow(iconName, title, onToggle, onOpen = null) {
        const row = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(9)}px;`});
        const circle = this._circle(iconName, onToggle, 30);
        row.add_child(circle.button);
        const text = new St.BoxLayout({...vertical(), x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(this._label(title, 13, true));
        const sub = this._label('', 11, false, 0.6);
        text.add_child(sub);
        if (onOpen) {
            const open = new St.Button({child: text, x_expand: true, can_focus: true, x_align: Clutter.ActorAlign.FILL});
            open.connect('clicked', () => onOpen());
            row.add_child(open);
        } else {
            row.add_child(text);
        }
        return {
            actor: row,
            set: (on, subtitle = '') => {
                circle.set(on);
                sub.text = subtitle;
                sub.visible = subtitle.length > 0;
            },
        };
    }

    _toggleTile(iconName, title, onToggle, fallback = null) {
        const tile = this._tile('', false);
        const circle = this._circle(iconName, onToggle, 30, fallback);
        tile.add_child(circle.button);
        const label = this._label(title, 12.5, true);
        label.x_expand = true;
        tile.add_child(label);
        // The whole tile toggles.
        const button = new St.Button({child: tile, x_expand: true, can_focus: true, x_align: Clutter.ActorAlign.FILL});
        button.connect('clicked', () => onToggle());
        return {actor: button, set: on => circle.set(on)};
    }

    _setWireless(client, on) {
        try {
            client.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE, 'WirelessEnabled',
                new GLib.Variant('b', on), -1, null, null);
        } catch (e) {
            try {
                client.wireless_enabled = on;
            } catch (e2) {
                console.error(`LinHawk: Wi-Fi: ${e2.message}`);
            }
        }
    }

    _addDisplay() {
        const tile = this._tile();
        tile.add_child(this._label('Display', 13, true));
        const row = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(10)}px;`});
        row.add_child(this._icon('display-brightness-symbolic', 16));
        tile.visible = false;
        this._box.add_child(tile);

        const scale = Main.brightnessManager?.globalScale;
        if (scale && typeof scale.value === 'number') {
            // GNOME 49+
            const slider = this._slider(v => {
                scale.value = v;
            });
            row.add_child(slider.actor);
            tile.add_child(row);
            const sync = () => slider.set(scale.value);
            this._connect(scale, 'notify::value', sync);
            sync();
            tile.visible = true;
            return;
        }
        // GNOME 46-48: the settings daemon.
        this._services.screen(proxy => {
            const read = () => proxy.get_cached_property('Brightness')?.unpack() ?? -1;
            if (read() < 0)
                return;
            const slider = this._slider(v => setProperty(proxy, 'Brightness', new GLib.Variant('i', Math.round(v * 100))));
            row.add_child(slider.actor);
            tile.add_child(row);
            const sync = () => {
                const b = read();
                tile.visible = b >= 0;
                if (b >= 0)
                    slider.set(b / 100);
            };
            this._connect(proxy, 'g-properties-changed', sync);
            sync();
        });
    }

    _addSound(parent = this._box) {
        const tile = this._tile();
        tile.add_child(this._label('Sound', 13, true));
        const row = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(10)}px;`});
        const mute = this._circle('audio-volume-high-symbolic', () => {
            if (this._stream)
                this._stream.change_is_muted(!this._stream.is_muted);
        }, 28);
        row.add_child(mute.button);
        const mixer = Volume.getMixerControl();
        const slider = this._slider(v => {
            const s = this._stream;
            if (!s)
                return;
            s.volume = Math.round(v * mixer.get_vol_max_norm());
            s.push_volume();
            if (s.is_muted && v > 0)
                s.change_is_muted(false);
        });
        row.add_child(slider.actor);
        const percent = this._label('', 11, false, 0.7, `min-width: ${this.px(34)}px; text-align: right;`);
        row.add_child(percent);
        tile.add_child(row);
        parent.add_child(tile);

        const sync = () => {
            const s = this._stream;
            tile.visible = !!s;
            if (!s)
                return;
            const v = s.is_muted ? 0 : s.volume / mixer.get_vol_max_norm();
            slider.set(v);
            percent.text = `${Math.round(v * 100)}%`;
            mute.icon.icon_name = s.is_muted || v <= 0 ? 'audio-volume-muted-symbolic'
                : v < 0.34 ? 'audio-volume-low-symbolic' : v < 0.67 ? 'audio-volume-medium-symbolic'
                    : 'audio-volume-high-symbolic';
            mute.set(!s.is_muted);
        };
        const bind = () => {
            this._stream?.disconnectObject(this);
            this._stream = mixer.get_default_sink();
            if (this._stream)
                this._connect(this._stream, 'notify::volume', sync, 'notify::is-muted', sync);
            sync();
        };
        this._connect(mixer, 'default-sink-changed', bind, 'state-changed', bind);
        bind();
    }

    _addNowPlaying() {
        const player = this._island._current;
        if (!player)
            return;
        const tile = this._tile('', false);
        const cover = this._island._cover(player, this.px(40));
        tile.add_child(cover);
        const text = new St.BoxLayout({...vertical(), x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(this._label(player.title || player.identity, 12.5, true));
        if (player.artist)
            text.add_child(this._label(player.artist, 11, false, 0.6));
        const open = new St.Button({child: text, x_expand: true, x_align: Clutter.ActorAlign.FILL, can_focus: true});
        open.connect('clicked', () => this._switchTo('media'));
        tile.add_child(open);
        const play = this._circle(player.status === 'Playing' ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic', () => {
            player.call('PlayPause');
            play.icon.icon_name = play.icon.icon_name === 'media-playback-pause-symbolic'
                ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        }, 30);
        tile.add_child(play.button);
        tile.add_child(this._circle('media-skip-forward-symbolic', () => player.call('Next'), 30).button);
        this._box.add_child(tile);
    }

    // The networks, like macOS's Wi-Fi menu. A secured new network asks for
    // its password with GNOME's own dialog.
    _wifiPage() {
        this._services.nm(client => {
            this._reset();
            this._box.width = this.px(360);
            const toggle = this._circle('network-wireless-signal-excellent-symbolic',
                () => this._setWireless(client, !client.wireless_enabled), 28);
            this._box.add_child(this._header('Wi-Fi', () => {
                this._reset();
                this._buildControl();
            }, toggle.button));
            const list = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(2)}px;`});
            const scroll = new St.ScrollView({
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: true,
                style: `max-height: ${this.px(340)}px;`,
            });
            if (scroll.set_child)
                scroll.set_child(list);
            else
                scroll.add_actor(list);
            this._box.add_child(scroll);
            this._box.add_child(this._row('preferences-system-symbolic', 'Wi-Fi Settings…', () => {
                this._host.close(true);
                openSettings('wifi');
            }));

            const device = client.get_devices().find(d => d instanceof NM.DeviceWifi);
            const ssidOf = ap => {
                const bytes = ap?.get_ssid();
                return bytes ? NM.utils_ssid_to_utf8(bytes.get_data()) : '';
            };
            const fill = () => {
                list.destroy_all_children();
                toggle.set(client.wireless_enabled);
                if (!device) {
                    list.add_child(this._label('No Wi-Fi adapter', 12, false, 0.6));
                    return;
                }
                if (!client.wireless_enabled) {
                    list.add_child(this._label('Wi-Fi is off', 12, false, 0.6));
                    return;
                }
                const best = new Map();
                for (const ap of device.get_access_points()) {
                    const ssid = ssidOf(ap);
                    if (!ssid)
                        continue;
                    const prev = best.get(ssid);
                    if (!prev || ap.get_strength() > prev.get_strength())
                        best.set(ssid, ap);
                }
                const activeSsid = ssidOf(device.get_active_access_point());
                const aps = [...best.entries()]
                    .sort((a, b) => (b[0] === activeSsid) - (a[0] === activeSsid) || b[1].get_strength() - a[1].get_strength())
                    .slice(0, 14);
                if (!aps.length)
                    list.add_child(this._label('Looking for networks…', 12, false, 0.6));
                for (const [ssid, ap] of aps) {
                    const strength = ap.get_strength();
                    const level = strength > 80 ? 'excellent' : strength > 55 ? 'good' : strength > 30 ? 'ok' : 'weak';
                    const trailing = new St.BoxLayout({style: `spacing: ${this.px(6)}px;`});
                    if (ap.get_wpa_flags() || ap.get_rsn_flags() || (ap.get_flags() & 1))
                        trailing.add_child(this._icon('network-wireless-encrypted-symbolic', 13, 'changes-prevent-symbolic'));
                    if (ssid === activeSsid)
                        trailing.add_child(this._icon('object-select-symbolic', 14));
                    list.add_child(this._row(`network-wireless-signal-${level}-symbolic`, ssid, () => {
                        try {
                            const known = ap.filter_connections(client.get_connections());
                            if (known.length)
                                client.activate_connection_async(known[0], device, ap.get_path(), null, null);
                            else
                                client.add_and_activate_connection_async(null, device, ap.get_path(), null, null);
                        } catch (e) {
                            console.error(`LinHawk: Wi-Fi: ${e.message}`);
                        }
                        this._host.close(true);
                    }, trailing));
                }
            };
            let queued = false;
            const queue = () => {
                if (queued)
                    return;
                queued = true;
                this._timeout(300, () => {
                    queued = false;
                    fill();
                });
            };
            if (device) {
                this._connect(device, 'access-point-added', queue, 'access-point-removed', queue,
                    'notify::active-access-point', queue);
                try {
                    device.request_scan_async(null, null);
                } catch (e) {
                    // scanning not allowed right now
                }
            }
            this._connect(client, 'notify::wireless-enabled', queue);
            fill();
        });
    }

    // ---- calendar ------------------------------------------------------------
    _buildCalendar() {
        this._box.width = this.px(310);
        const now = GLib.DateTime.new_now_local();
        this._month = [now.get_year(), now.get_month()];

        const head = new St.BoxLayout({x_expand: true});
        const day = new St.BoxLayout({...vertical(), x_expand: true});
        day.add_child(this._label(now.format('%A') ?? '', 12, true, 1, `color: ${rgba(TODAY)};`));
        day.add_child(this._label(now.format('%-d %B %Y') ?? '', 15, true));
        head.add_child(day);
        this._box.add_child(head);

        const nav = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(6)}px;`});
        this._monthLabel = this._label('', 13, true);
        this._monthLabel.x_expand = true;
        nav.add_child(this._monthLabel);
        const move = d => {
            let [y, m] = this._month;
            m += d;
            if (m < 1) {
                m = 12;
                y--;
            } else if (m > 12) {
                m = 1;
                y++;
            }
            this._month = [y, m];
            this._fillMonth();
        };
        nav.add_child(this._circle('go-previous-symbolic', () => move(-1), 24).button);
        nav.add_child(this._circle('go-next-symbolic', () => move(1), 24).button);
        this._box.add_child(nav);

        this._grid = new St.Widget({
            layout_manager: new Clutter.GridLayout({column_homogeneous: true, row_homogeneous: true}),
            x_expand: true,
        });
        this._box.add_child(this._grid);
        this._fillMonth();

        const count = (Main.messageTray?.getSources?.() ?? [])
            .reduce((n, s) => n + (s.notifications?.length ?? 0), 0);
        if (count > 0) {
            this._box.add_child(this._row('preferences-system-notifications-symbolic',
                `${count} notification${count === 1 ? '' : 's'}`, () => this._switchTo('notifications')));
        }
        this._box.add_child(this._row('x-office-calendar-symbolic', 'Open Calendar', () => {
            this._host.close(true);
            launchApp(['org.gnome.Calendar.desktop', 'gnome-calendar.desktop'], 'gnome-calendar');
        }));
    }

    _fillMonth() {
        const [y, m] = this._month;
        const grid = this._grid;
        grid.destroy_all_children();
        const layout = grid.layout_manager;
        const first = GLib.DateTime.new_local(y, m, 1, 0, 0, 0);
        this._monthLabel.text = first.format('%B %Y') ?? '';
        let weekStart = 0;
        try {
            weekStart = Shell.util_get_week_start();
        } catch (e) {
            // Sunday
        }
        // Weekday initials (2023-01-01 was a Sunday).
        for (let i = 0; i < 7; i++) {
            const d = GLib.DateTime.new_local(2023, 1, 1 + (weekStart + i) % 7, 0, 0, 0);
            const name = (d.format('%a') ?? '').slice(0, 1).toUpperCase();
            const label = this._label(name, 10.5, true, 0.5);
            label.x_align = Clutter.ActorAlign.CENTER;
            layout.attach(label, i, 0, 1, 1);
        }
        const offset = ((first.get_day_of_week() % 7) - weekStart + 7) % 7;
        const days = GLib.Date.get_days_in_month(m, y);
        const today = GLib.DateTime.new_now_local();
        const isThisMonth = today.get_year() === y && today.get_month() === m;
        const cell = this.px(32);
        for (let d = 1; d <= days; d++) {
            const isToday = isThisMonth && today.get_day_of_month() === d;
            const label = new St.Label({
                text: String(d),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style: `font-size: ${this.px(12.5)}px; font-weight: ${isToday ? 'bold' : 'normal'}; ` +
                    `color: ${isToday ? '#ffffff' : this._ink(0.92)};`,
            });
            const bin = new St.Bin({
                child: label,
                x_align: Clutter.ActorAlign.CENTER,
                style: `width: ${cell}px; height: ${cell}px; border-radius: ${cell}px; ` +
                    `background-color: ${isToday ? rgba(TODAY) : 'transparent'};`,
            });
            const index = offset + d - 1;
            layout.attach(bin, index % 7, 1 + Math.floor(index / 7), 1, 1);
        }
    }

    // ---- battery ----------------------------------------------------------------
    _buildBattery() {
        this._box.width = this.px(300);
        const head = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(12)}px;`});
        const icon = this._icon('battery-full-symbolic', 30);
        head.add_child(icon);
        const text = new St.BoxLayout({...vertical(), x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const percent = this._label('', 24, true);
        const state = this._label('', 12, false, 0.65);
        text.add_child(percent);
        text.add_child(state);
        head.add_child(text);
        this._box.add_child(head);

        this._services.battery(p => {
            const sync = () => {
                const v = name => p.get_cached_property(name)?.unpack();
                const pct = Math.round(v('Percentage') ?? 0);
                const st = v('State') ?? 0;
                icon.icon_name = v('IconName') || 'battery-full-symbolic';
                percent.text = `${pct}%`;
                const charging = st === 1 || st === 5;
                const color = charging ? '#30d158' : (pct <= 20 && st === 2 ? '#ff453a' : this._ink(1));
                icon.style = `color: ${color};`;
                const left = charging ? duration(v('TimeToFull')) : st === 2 ? duration(v('TimeToEmpty')) : '';
                const words = {1: 'Charging', 2: 'On battery', 3: 'Empty', 4: 'Fully charged', 5: 'Not charging', 6: 'On battery'};
                state.text = left ? `${words[st] ?? ''} · ${left} ${charging ? 'until full' : 'left'}` : (words[st] ?? '');
            };
            this._connect(p, 'g-properties-changed', sync);
            sync();
        });

        // Power mode (power-profiles-daemon).
        const modes = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(8)}px;`, visible: false});
        this._box.add_child(modes);
        this._services.profiles(p => {
            const names = [
                ['power-saver', 'Power Saver', 'power-profile-power-saver-symbolic'],
                ['balanced', 'Balanced', 'power-profile-balanced-symbolic'],
                ['performance', 'Performance', 'power-profile-performance-symbolic'],
            ];
            const available = new Set((p.get_cached_property('Profiles')?.recursiveUnpack() ?? [])
                .map(x => x.Profile));
            const circles = [];
            for (const [id, label, iconName] of names) {
                if (available.size && !available.has(id))
                    continue;
                const box = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(4)}px;`});
                const c = this._circle(iconName, () => setProperty(p, 'ActiveProfile', new GLib.Variant('s', id)), 38);
                box.add_child(c.button);
                const l = this._label(label, 10.5, false, 0.75);
                l.x_align = Clutter.ActorAlign.CENTER;
                box.add_child(l);
                modes.add_child(box);
                circles.push([id, c]);
            }
            const sync = () => {
                const active = p.get_cached_property('ActiveProfile')?.unpack();
                circles.forEach(([id, c]) => c.set(id === active));
            };
            this._connect(p, 'g-properties-changed', sync);
            sync();
            modes.visible = circles.length > 0;
        });

        this._box.add_child(this._row('preferences-system-symbolic', 'Battery Settings…', () => {
            this._host.close(true);
            openSettings('power');
        }));
    }

    // ---- what's playing ------------------------------------------------------------
    _buildMedia() {
        this._box.width = this.px(320);
        const player = this._island._current;
        if (!player) {
            this._box.add_child(this._label('Nothing is playing', 13, false, 0.6));
            return;
        }
        const coverBin = new St.Bin({x_align: Clutter.ActorAlign.CENTER, child: this._island._cover(player, this.px(150))});
        this._box.add_child(coverBin);
        const title = this._label(player.title || player.identity, 15, true);
        title.x_align = Clutter.ActorAlign.CENTER;
        this._box.add_child(title);
        if (player.artist) {
            const artist = this._label(player.artist, 12, false, 0.6);
            artist.x_align = Clutter.ActorAlign.CENTER;
            this._box.add_child(artist);
        }
        const controls = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, style: `spacing: ${this.px(14)}px;`});
        controls.add_child(this._circle('media-skip-backward-symbolic', () => player.call('Previous'), 40).button);
        const play = this._circle(player.status === 'Playing' ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic', () => {
            player.call('PlayPause');
            play.icon.icon_name = play.icon.icon_name === 'media-playback-pause-symbolic'
                ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        }, 50);
        play.set(true);
        controls.add_child(play.button);
        controls.add_child(this._circle('media-skip-forward-symbolic', () => player.call('Next'), 40).button);
        this._box.add_child(controls);

        this._addSound();
        this._addMixer();
        this._box.add_child(this._row('window-new-symbolic', `Open ${player.identity || 'the player'}`, () => {
            player.raise();
            this._host.close(true);
        }));
    }

    // The volume item's panel: the output, then each app's volume.
    _buildSound() {
        this._box.width = this.px(320);
        this._addSound();
        this._addMixer();
        this._box.add_child(this._row('preferences-system-symbolic', 'Sound Settings', () => {
            this._host.close(true);
            Gio.Subprocess.new(['gnome-control-center', 'sound'], Gio.SubprocessFlags.NONE);
        }));
    }

    // Each app's volume.
    _addMixer() {
        const mixer = Volume.getMixerControl();
        const tile = this._tile();
        tile.add_child(this._label('Apps', 13, true));
        const list = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(6)}px;`});
        tile.add_child(list);
        this._box.add_child(tile);
        const fill = () => {
            list.destroy_all_children();
            const streams = (mixer.get_sink_inputs?.() ?? []).filter(s => !s.is_event_stream);
            tile.visible = streams.length > 0;
            for (const s of streams) {
                const row = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(8)}px;`});
                row.add_child(this._icon(s.get_icon_name() || 'application-x-executable-symbolic', 18,
                    'audio-x-generic-symbolic'));
                const col = new St.BoxLayout({...vertical(), x_expand: true});
                col.add_child(this._label(s.get_name() || s.get_description() || 'App', 11, false, 0.75));
                const slider = this._slider(v => {
                    s.volume = Math.round(v * mixer.get_vol_max_norm());
                    s.push_volume();
                });
                slider.set(s.is_muted ? 0 : s.volume / mixer.get_vol_max_norm());
                col.add_child(slider.actor);
                row.add_child(col);
                list.add_child(row);
            }
        };
        let queued = false;
        const queue = () => {
            if (queued)
                return;
            queued = true;
            this._timeout(200, () => {
                queued = false;
                fill();
            });
        };
        this._connect(mixer, 'stream-added', queue, 'stream-removed', queue);
        fill();
    }

    // ---- notifications ---------------------------------------------------------------
    _buildNotifications() {
        this._box.width = this.px(360);
        const clear = new St.Button({
            child: this._label('Clear', 12, true, 0.8),
            style_class: 'linhawk-panel-row',
            style: `border-radius: ${this.px(10)}px; padding: ${this.px(4)}px ${this.px(10)}px;`,
            can_focus: true,
        });
        this._box.add_child(this._header('Notifications', null, clear));
        const list = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(6)}px;`});
        const scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            style: `max-height: ${Math.round(this._monitor.height * 0.5)}px;`,
        });
        if (scroll.set_child)
            scroll.set_child(list);
        else
            scroll.add_actor(list);
        this._box.add_child(scroll);

        const all = () => {
            const out = [];
            for (const source of Main.messageTray?.getSources?.() ?? []) {
                for (const n of source.notifications ?? [])
                    out.push([source, n]);
            }
            return out.reverse();
        };
        const fill = () => {
            list.destroy_all_children();
            const items = all();
            clear.visible = items.length > 0;
            if (!items.length) {
                const empty = this._label('No notifications', 13, false, 0.55);
                empty.x_align = Clutter.ActorAlign.CENTER;
                list.add_child(empty);
                return;
            }
            for (const [source, n] of items) {
                const row = new St.BoxLayout({x_expand: true, style: this._tileStyle(`spacing: ${this.px(10)}px;`)});
                const gicon = n.gicon ?? source.icon ?? null;
                const icon = new St.Icon({icon_size: this.px(28), y_align: Clutter.ActorAlign.START});
                if (gicon)
                    icon.gicon = gicon;
                else
                    icon.icon_name = 'dialog-information-symbolic';
                row.add_child(icon);
                const text = new St.BoxLayout({...vertical(), x_expand: true});
                text.add_child(this._label(source.title ?? '', 10.5, false, 0.55));
                text.add_child(this._label(n.title ?? '', 12.5, true));
                const body = n.body ?? n.bannerBodyText ?? '';
                if (body)
                    text.add_child(this._label(body.replace(/\s+/g, ' '), 11.5, false, 0.75));
                row.add_child(text);
                const button = new St.Button({child: row, x_expand: true, can_focus: true, x_align: Clutter.ActorAlign.FILL});
                button.connect('clicked', () => {
                    this._host.close(true);
                    try {
                        n.activate();
                    } catch (e) {
                        console.error(`LinHawk: ${e.message}`);
                    }
                });
                list.add_child(button);
            }
        };
        clear.connect('clicked', () => {
            for (const [, n] of all()) {
                try {
                    n.destroy();
                } catch (e) {
                    // already gone
                }
            }
            fill();
        });
        fill();

        const notif = this._settings('org.gnome.desktop.notifications');
        if (notif) {
            const dnd = this._toggleTile('notifications-disabled-symbolic', 'Do Not Disturb',
                () => notif.set_boolean('show-banners', !notif.get_boolean('show-banners')));
            const sync = () => dnd.set(!notif.get_boolean('show-banners'));
            this._connect(notif, 'changed::show-banners', sync);
            sync();
            this._box.add_child(dnd.actor);
        }
    }

    // ---- power ------------------------------------------------------------------------
    _buildPower() {
        this._box.width = this.px(340);
        const actions = SystemActions.getDefault();
        const row = new St.BoxLayout({x_expand: true, style: `spacing: ${this.px(6)}px;`});
        const add = (icon, text, fn) => {
            const box = new St.BoxLayout({...vertical(), x_expand: true, style: `spacing: ${this.px(5)}px;`});
            const c = this._circle(icon, () => {
                this._host.close(true);
                fn();
            }, 44);
            box.add_child(c.button);
            const label = this._label(text, 10.5, false, 0.8);
            label.x_align = Clutter.ActorAlign.CENTER;
            box.add_child(label);
            row.add_child(box);
        };
        add('system-lock-screen-symbolic', 'Lock', () => actions.activateLockScreen());
        add('weather-clear-night-symbolic', 'Sleep', () => actions.activateSuspend());
        add('system-log-out-symbolic', 'Log Out', () => actions.activateLogout());
        add('system-reboot-symbolic', 'Restart', () => actions.activateRestart());
        add('system-shutdown-symbolic', 'Power Off', () => actions.activatePowerOff());
        this._box.add_child(row);
    }

    // ---- the island's menu (right-click) ------------------------------------------------
    _buildMenu() {
        this._box.width = this.px(260);
        const island = this._island;
        this._box.add_child(this._row('emblem-system-symbolic', 'Control Center', () => this._switchTo('control')));
        this._box.add_child(this._row('x-office-calendar-symbolic', 'Calendar', () => this._switchTo('calendar')));
        this._box.add_child(this._row('preferences-system-notifications-symbolic', 'Notifications',
            () => this._switchTo('notifications')));
        const notif = this._settings('org.gnome.desktop.notifications');
        if (notif) {
            const dnd = this._toggleTile('notifications-disabled-symbolic', 'Do Not Disturb',
                () => notif.set_boolean('show-banners', !notif.get_boolean('show-banners')));
            const sync = () => dnd.set(!notif.get_boolean('show-banners'));
            this._connect(notif, 'changed::show-banners', sync);
            sync();
            this._box.add_child(dnd.actor);
        }
        const hide = island._settings.get_boolean('island-hide-top-bar');
        this._box.add_child(this._row(hide ? 'view-reveal-symbolic' : 'view-conceal-symbolic',
            hide ? "Show GNOME's top bar" : "Hide GNOME's top bar", () => {
                this._host.close(true);
                island._settings.set_boolean('island-hide-top-bar', !hide);
            }));
        this._box.add_child(this._row('preferences-other-symbolic', 'Island Settings…', () => {
            this._host.close(true);
            island._ext?.openSettings?.('island');
        }));
    }
}
