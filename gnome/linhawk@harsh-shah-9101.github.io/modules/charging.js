// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Charging Animation": when the charger is plugged in or pulled out
// a full-screen effect washes over the desktop, followed by a small battery
// card. Effects: ripple, linearwave, edgeglow, energyfill. Defaults follow
// your Windhawk setup: ripple from the bottom, accent colour, strength 16,
// 1650 ms, reversed (contracting) on unplug, minimal card for 4 s.
// The overlay never takes input; clicks go through it.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor, parseColor} from '../lib/util.js';

const UPOWER = 'org.freedesktop.UPower';

const clamp = (v, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
const easeInOutSine = t => -(Math.cos(Math.PI * t) - 1) / 2;

function hsv(h, s, v) {
    const i = Math.floor(h * 6);
    const f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
}

const ORIGINS = {
    topleft: [0, 0], top: [0.5, 0], topright: [1, 0],
    left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
    bottomleft: [0, 1], bottom: [0.5, 1], bottomright: [1, 1],
};

export class Charging {
    constructor(settings) {
        this._settings = settings;
        this._onBattery = null;
        this._percentage = 0;
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, UPOWER,
            '/org/freedesktop/UPower', UPOWER, this._cancellable, (_o, res) => {
                try {
                    this._upower = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    console.log(`LinHawk charging: UPower unavailable (${e.message})`);
                    return;
                }
                this._onBattery = this._upower.get_cached_property('OnBattery')?.unpack() ?? null;
                this._upower.connect('g-properties-changed', () => this._onPowerChanged());
            });
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, UPOWER,
            '/org/freedesktop/UPower/devices/DisplayDevice', `${UPOWER}.Device`, this._cancellable, (_o, res) => {
                try {
                    this._device = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    return;
                }
                const read = () => {
                    this._percentage = this._device.get_cached_property('Percentage')?.unpack() ?? 0;
                    this._isPresent = this._device.get_cached_property('IsPresent')?.unpack() ?? false;
                };
                read();
                this._device.connect('g-properties-changed', read);
            });

        // "Preview" buttons in the settings write this key.
        this._previewId = this._settings.connect('changed::charging-preview', () => {
            const value = this._settings.get_string('charging-preview');
            if (value.startsWith('plugged'))
                this._play(true);
            else if (value.startsWith('unplugged'))
                this._play(false);
        });
    }

    disable() {
        this._cancellable?.cancel();
        if (this._previewId)
            this._settings.disconnect(this._previewId);
        this._previewId = 0;
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = 0;
        this._finishOverlay();
        this._removeCard();
        this._upower = null;
        this._device = null;
    }

    _onPowerChanged() {
        const onBattery = this._upower.get_cached_property('OnBattery')?.unpack();
        if (onBattery === undefined || onBattery === this._onBattery)
            return;
        this._onBattery = onBattery;
        // Contacts can bounce: wait for the state to settle.
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._debounceId = 0;
            this._play(!this._onBattery);
            return GLib.SOURCE_REMOVE;
        });
    }

    _play(plugged) {
        const s = this._settings;
        if (plugged && !s.get_boolean('charging-when-plugged'))
            return;
        if (!plugged && !s.get_boolean('charging-when-unplugged'))
            return;
        this._startOverlay(plugged);
        if (s.get_boolean('charging-card'))
            this._showCard(plugged);
        this._playSound(plugged);
    }

    // ---- colour ---------------------------------------------------------
    _color(plugged) {
        const mode = this._settings.get_string('charging-color-mode');
        if (mode === 'custom')
            return parseColor(this._settings.get_string(plugged ? 'charging-plugged-color' : 'charging-unplugged-color'));
        if (mode === 'rainbow')
            return null;
        if (!plugged)
            return parseColor(this._settings.get_string('charging-unplugged-color'));
        return accentColor();
    }

    _source(cr, base, alpha, hue) {
        const [r, g, b] = base ?? hsv(hue, 0.75, 1);
        return [r, g, b, alpha];
    }

    // ---- overlay ------------------------------------------------------
    _startOverlay(plugged) {
        this._finishOverlay();
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        const area = new St.DrawingArea({
            reactive: false,
            x: m.x, y: m.y, width: m.width, height: m.height,
        });
        Main.uiGroup.add_child(area);
        Main.uiGroup.set_child_above_sibling(area, null);

        const s = this._settings;
        const state = {
            effect: s.get_string('charging-effect'),
            base: this._color(plugged),
            reverse: !plugged && s.get_boolean('charging-reverse-unplug'),
            origin: ORIGINS[s.get_string('charging-origin')] ?? ORIGINS.bottom,
            strength: s.get_int('charging-strength'),
            dim: s.get_int('charging-dim') / 100,
            level: clamp(this._percentage / 100 || (plugged ? 0.6 : 0.6)),
            p: 0,
        };
        area.connect('repaint', () => {
            const cr = area.get_context();
            try {
                const [w, h] = area.get_surface_size();
                this._draw(cr, w, h, state);
            } catch (e) {
                console.error(`LinHawk charging: ${e.message}`);
            }
            cr.$dispose();
        });

        const timeline = new Clutter.Timeline({actor: area, duration: s.get_int('charging-duration')});
        timeline.connect('new-frame', () => {
            state.p = timeline.get_progress();
            area.queue_repaint();
        });
        timeline.connect('completed', () => this._finishOverlay());
        this._overlay = area;
        this._timeline = timeline;
        timeline.start();
    }

    _finishOverlay() {
        this._timeline?.stop();
        this._timeline = null;
        this._overlay?.destroy();
        this._overlay = null;
    }

    _draw(cr, w, h, st) {
        const p = st.p;
        const envelope = Math.sin(Math.PI * clamp(p));
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.setSourceRGBA(0, 0, 0, 0);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);

        if (st.dim > 0) {
            cr.setSourceRGBA(0, 0, 0, st.dim * envelope);
            cr.paint();
        }

        const [ox, oy] = [st.origin[0] * w, st.origin[1] * h];
        const strength = Math.max(st.strength, 1);
        const shift = p * 0.6;

        switch (st.effect) {
        case 'linearwave':
            this._drawWave(cr, w, h, ox, oy, st, strength, shift);
            break;
        case 'edgeglow':
            this._drawEdges(cr, w, h, st, strength, envelope, shift);
            break;
        case 'energyfill':
            this._drawFill(cr, w, h, st, shift);
            break;
        default:
            this._drawRipple(cr, w, h, ox, oy, st, strength, shift);
        }
    }

    _drawRipple(cr, w, h, ox, oy, st, strength, shift) {
        const maxR = Math.max(Math.hypot(ox, oy), Math.hypot(w - ox, oy),
            Math.hypot(ox, h - oy), Math.hypot(w - ox, h - oy));
        const band = strength * 7;
        for (let k = 0; k < 3; k++) {
            const local = clamp((st.p - k * 0.13) / 0.74);
            if (local <= 0 || local >= 1)
                continue;
            const t = st.reverse ? 1 - local : local;
            const r = easeOutCubic(t) * (maxR + band);
            const attack = clamp(local * 7);
            const alpha = 0.85 * attack * (1 - local) * (1 - k * 0.22);
            const [cr0, cg, cb, ca] = this._source(cr, st.base, alpha, (k * 0.3 + shift) % 1);
            const g = new Cairo.RadialGradient(ox, oy, Math.max(r - band, 0), ox, oy, r + band * 0.25);
            g.addColorStopRGBA(0, cr0, cg, cb, 0);
            g.addColorStopRGBA(0.72, cr0, cg, cb, ca);
            g.addColorStopRGBA(1, cr0, cg, cb, 0);
            cr.setSource(g);
            cr.paint();
        }
        // Soft glow at the origin.
        const glow = Math.min(w, h) * 0.45;
        const env = Math.sin(Math.PI * clamp(st.p)) * 0.45;
        const [r, g, b, a] = this._source(cr, st.base, env, shift % 1);
        const grad = new Cairo.RadialGradient(ox, oy, 0, ox, oy, glow);
        grad.addColorStopRGBA(0, r, g, b, a);
        grad.addColorStopRGBA(1, r, g, b, 0);
        cr.setSource(grad);
        cr.paint();
    }

    _drawWave(cr, w, h, ox, oy, st, strength, shift) {
        let dx = w / 2 - ox, dy = h / 2 - oy;
        const len = Math.hypot(dx, dy);
        if (len < 1) {
            this._drawRipple(cr, w, h, ox, oy, st, strength, shift);
            return;
        }
        dx /= len;
        dy /= len;
        const proj = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => (x - ox) * dx + (y - oy) * dy);
        const lo = Math.min(...proj), hi = Math.max(...proj);
        const band = strength * 14;
        const t = st.reverse ? 1 - easeInOutSine(st.p) : easeInOutSine(st.p);
        const centre = lo - band + t * (hi - lo + 2 * band);
        const alpha = 0.8 * Math.sin(Math.PI * clamp(st.p));
        const a0 = centre - band, a1 = centre + band;
        const g = new Cairo.LinearGradient(ox + dx * a0, oy + dy * a0, ox + dx * a1, oy + dy * a1);
        const stops = st.base ? 1 : 5;
        for (let i = 0; i <= stops; i++) {
            const pos = 0.25 + 0.5 * (i / stops);
            const [r, gg, b, a] = this._source(cr, st.base, alpha, (i / 5 + shift) % 1);
            g.addColorStopRGBA(pos, r, gg, b, a);
        }
        g.addColorStopRGBA(0, 0, 0, 0, 0);
        g.addColorStopRGBA(1, 0, 0, 0, 0);
        cr.setSource(g);
        cr.paint();
    }

    _drawEdges(cr, w, h, st, strength, envelope, shift) {
        const size = strength * 9;
        const pulse = envelope * (0.75 + 0.25 * Math.sin(st.p * Math.PI * 4));
        const alpha = 0.9 * pulse;
        const edges = [
            [0, 0, 0, size, 0, 0, w, size],
            [0, h, 0, h - size, 0, h - size, w, size],
            [0, 0, size, 0, 0, 0, size, h],
            [w, 0, w - size, 0, w - size, 0, size, h],
        ];
        edges.forEach(([x0, y0, x1, y1, rx, ry, rw, rh], i) => {
            const [r, g, b, a] = this._source(cr, st.base, alpha, (i * 0.25 + shift) % 1);
            const grad = new Cairo.LinearGradient(x0, y0, x1, y1);
            grad.addColorStopRGBA(0, r, g, b, a);
            grad.addColorStopRGBA(1, r, g, b, 0);
            cr.setSource(grad);
            cr.rectangle(rx, ry, rw, rh);
            cr.fill();
        });
    }

    _drawFill(cr, w, h, st, shift) {
        const rise = easeOutCubic(clamp(st.p / 0.55));
        const fade = 1 - clamp((st.p - 0.65) / 0.35);
        const level = st.reverse ? st.level + (1 - rise) * (1 - st.level) : st.level * rise;
        const top = h * (1 - level);
        const amp = 10 + 6 * Math.sin(st.p * Math.PI);
        cr.moveTo(0, h);
        for (let x = 0; x <= w; x += 16) {
            const y = top + amp * Math.sin(x / 90 + st.p * 14);
            cr.lineTo(x, y);
        }
        cr.lineTo(w, h);
        cr.closePath();
        const g = new Cairo.LinearGradient(0, top, 0, h);
        const [r, gg, b] = this._source(cr, st.base, 1, shift % 1);
        g.addColorStopRGBA(0, r, gg, b, 0.42 * fade);
        g.addColorStopRGBA(1, r, gg, b, 0.12 * fade);
        if (!st.base) {
            const rainbow = new Cairo.LinearGradient(0, 0, w, 0);
            for (let i = 0; i <= 6; i++) {
                const [rr, rg, rb] = hsv((i / 6 + shift) % 1, 0.75, 1);
                rainbow.addColorStopRGBA(i / 6, rr, rg, rb, 0.35 * fade);
            }
            cr.setSource(rainbow);
        } else {
            cr.setSource(g);
        }
        cr.fill();
    }

    // ---- card ---------------------------------------------------------
    _showCard(plugged) {
        this._removeCard();
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        const pct = Math.round(this._percentage);
        const level = Math.min(100, Math.round(pct / 10) * 10);
        const card = new St.BoxLayout({style_class: 'linhawk-charge-card', reactive: false, opacity: 0});
        const icon = new St.Icon({
            icon_name: plugged ? `battery-level-${level}-charging-symbolic` : `battery-level-${level}-symbolic`,
            fallback_icon_name: plugged ? 'battery-good-charging-symbolic' : 'battery-good-symbolic',
            icon_size: 22,
            style_class: 'linhawk-charge-icon',
        });
        const [r, g, b] = this._color(plugged) ?? [0.4, 0.8, 0.4];
        icon.style = `color: rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)});`;
        card.add_child(icon);
        const text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(new St.Label({text: plugged ? 'Charging' : 'On battery', style_class: 'linhawk-charge-title'}));
        if (this._isPresent || pct > 0)
            text.add_child(new St.Label({text: `${pct}%`, style_class: 'linhawk-charge-percent'}));
        card.add_child(text);

        Main.uiGroup.add_child(card);
        Main.uiGroup.set_child_above_sibling(card, null);
        const [, cw] = card.get_preferred_width(-1);
        const [, ch] = card.get_preferred_height(-1);
        card.set_position(Math.round(m.x + (m.width - cw) / 2), Math.round(m.y + m.height - ch - 110));
        card.set_pivot_point(0.5, 0.5);
        card.translation_y = 24;
        card.scale_x = card.scale_y = 0.92;
        card.ease({
            opacity: 255, translation_y: 0, scale_x: 1, scale_y: 1,
            duration: 380, mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });
        this._card = card;
        this._cardId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._settings.get_int('charging-card-duration'), () => {
            this._cardId = 0;
            card.ease({
                opacity: 0, translation_y: 16, duration: 260,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    if (this._card === card)
                        this._removeCard();
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeCard() {
        if (this._cardId)
            GLib.source_remove(this._cardId);
        this._cardId = 0;
        this._card?.destroy();
        this._card = null;
    }

    _playSound(plugged) {
        const path = this._settings.get_string(plugged ? 'charging-sound-plugged' : 'charging-sound-unplugged');
        if (!path)
            return;
        try {
            const file = path.includes('://') ? Gio.File.new_for_uri(path) : Gio.File.new_for_path(path);
            global.display.get_sound_player().play_from_file(file, 'LinHawk charging', null);
        } catch (e) {
            console.error(`LinHawk charging sound: ${e.message}`);
        }
    }
}
