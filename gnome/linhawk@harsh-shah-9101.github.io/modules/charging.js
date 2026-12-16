// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Charging Animation" 1.1 (DpakB), matched to the Windhawk code.
//
// Wave (ripple) and Linear Wave do what the Windows mod does: they bend the
// real desktop along an expanding Gaussian ring (or straight front) and tint
// the wave very lightly with the event colour. The Windows mod captures the
// screen and refracts the picture; here a live clone of the whole shell is
// refracted by a GPU shader, the same way GNOME's magnifier clones the
// screen. The maths is the mod's:
//   u = (distance - radius) / sigma, envelope = exp(-u^2 / 2)
//   displacement = -strength * u * envelope, light = 5.5 % * envelope
//   sigma = (40 + 38 * spread) px, radius grows with the "Motion" curve,
//   fade-in 180 ms, fade-out from 55 % (72 % when reversed), 24 px edge damping.
// Edge Glow and Energy Fill are drawn with cairo.
//
// The battery card is the mod's Fluent / Fluent (Minimal) card: tinted tile
// with a battery glyph, the percentage, a level bar that fills in 460 ms,
// sliding in over 170 ms and out over 130 ms. It sits on the effect's origin
// (bottom centre by default), kept 28 px inside the usable screen.
//
// Quiet mode skips everything while a full-screen app is running.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor, parseColor, vertical} from '../lib/util.js';

const UPOWER = 'org.freedesktop.UPower';

const clamp = (v, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);
const smooth = t => t * t * (3 - 2 * t);
const easeOut = t => 1 - (1 - t) * (1 - t);

const CURVES = {
    smooth,
    linear: t => t,
    easein: t => t * t,
    easeout: easeOut,
    easeinout: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
};

// Named colours of the Windows mod.
const NAMED = {
    blue: [66, 133, 244], red: [234, 67, 53], green: [52, 168, 83], yellow: [251, 188, 4],
    orange: [255, 128, 32], purple: [150, 92, 255], violet: [150, 92, 255], pink: [255, 92, 170],
    magenta: [232, 64, 220], cyan: [0, 200, 230], teal: [0, 168, 150], white: [240, 244, 255],
    gold: [240, 180, 40], mint: [64, 220, 160],
};

function resolveColor(text) {
    const key = String(text ?? '').trim().toLowerCase();
    if (key === 'rainbow')
        return null;
    if (!key || key === 'accent')
        return accentColor().slice(0, 3);
    if (NAMED[key])
        return NAMED[key].map(v => v / 255);
    return parseColor(key, [66 / 255, 133 / 255, 244 / 255, 1]).slice(0, 3);
}

function hsv(h, s, v) {
    const i = Math.floor(h * 6);
    const f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
}

const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);
const rgba = ([r, g, b], a = 1) => `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;

const ORIGINS = {
    topleft: [0, 0], top: [0.5, 0], topright: [1, 0],
    left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
    bottomleft: [0, 1], bottom: [0.5, 1], bottomright: [1, 1],
};

function originPoint(name, w, h) {
    const [fx, fy] = ORIGINS[name] ?? ORIGINS.bottom;
    // The mod uses the last pixel row/column, not the edge itself.
    return [Math.min(fx * w, w - 1), Math.min(fy * h, h - 1)];
}

// ---- refraction shader -------------------------------------------------

const DECLARATIONS = `
uniform vec2 uSize;
uniform vec2 uCenter;
uniform vec2 uDir;
uniform float uLinear;
uniform float uRadius;
uniform float uSigma;
uniform float uStrength;
uniform float uAlpha;
uniform float uEdge;
uniform float uDim;
uniform vec3 uColor;
uniform float uRainbow;
uniform float uHue;
`;

// Runs as the texture lookup of the offscreen copy of the screen.
const LOOKUP = `
vec2 st = cogl_tex_coord.st;
vec2 p = st * uSize;
vec2 d = p - uCenter;
float dist;
vec2 dir;
if (uLinear > 0.5) {
    float proj = dot(d, uDir);
    dist = abs(proj);
    dir = proj < 0.0 ? -uDir : uDir;
} else {
    dist = max(length(d), 1.0);
    dir = d / dist;
}
float u = (dist - uRadius) / uSigma;
float env = exp(-0.5 * u * u);
float disp = -uStrength * u * env;
float e = clamp(min(min(p.x, uSize.x - p.x), min(p.y, uSize.y - p.y)) / uEdge, 0.0, 1.0);
e = e * e * (3.0 - 2.0 * e);
vec2 q = (p + dir * disp * e) / uSize;
vec4 orig = texture2D(cogl_sampler, st);
vec4 moved = texture2D(cogl_sampler, q);
vec4 c = mix(orig, moved, clamp(env * 4.0, 0.0, 1.0) * uAlpha);
c.rgb *= 1.0 - uDim;
vec3 col = uColor;
if (uRainbow > 0.5) {
    float h = fract(atan(d.y, d.x) / 6.2831853 + uHue);
    col = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
}
float light = 0.055 * env * uAlpha;
c.rgb = col * light + c.rgb * (1.0 - light);
c.a = light + c.a * (1.0 - light);
cogl_texel = c;
`;

let RefractionEffect = null;
function refractionClass() {
    if (RefractionEffect)
        return RefractionEffect;
    const Hook = Shell.SnippetHook ?? Cogl.SnippetHook;
    RefractionEffect = GObject.registerClass({
        GTypeName: 'LinHawkRefractionEffect',
    }, class LinHawkRefractionEffect extends Shell.GLSLEffect {
        vfunc_build_pipeline() {
            this.add_glsl_snippet(Hook.TEXTURE_LOOKUP, DECLARATIONS, LOOKUP, true);
        }

        setUniforms(values) {
            this._locations ??= {};
            for (const [name, value] of Object.entries(values)) {
                this._locations[name] ??= this.get_uniform_location(name);
                const arr = Array.isArray(value) ? value : [value];
                this.set_uniform_float(this._locations[name], arr.length, arr);
            }
            this.queue_repaint();
        }
    });
    return RefractionEffect;
}

// ---- module ------------------------------------------------------------------

export class Charging {
    constructor(settings) {
        this._settings = settings;
        this._onBattery = null;
        this._percentage = -1;
        this._timeToFull = 0;
        this._timeToEmpty = 0;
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
                    const present = this._device.get_cached_property('IsPresent')?.unpack() ?? false;
                    const pct = this._device.get_cached_property('Percentage')?.unpack();
                    this._percentage = present && typeof pct === 'number' ? Math.round(pct) : -1;
                    this._timeToFull = Number(this._device.get_cached_property('TimeToFull')?.unpack() ?? 0);
                    this._timeToEmpty = Number(this._device.get_cached_property('TimeToEmpty')?.unpack() ?? 0);
                    this._updateCardText();
                };
                read();
                this._device.connect('g-properties-changed', read);
            });

        // The Preview buttons in the settings write this key.
        this._previewId = this._settings.connect('changed::charging-preview', () => {
            const value = this._settings.get_string('charging-preview');
            if (value.startsWith('plugged'))
                this._play(true, true);
            else if (value.startsWith('unplugged'))
                this._play(false, true);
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
        this._finishEffect();
        this._removeCard();
        this._upower = null;
        this._device = null;
    }

    _onPowerChanged() {
        const onBattery = this._upower.get_cached_property('OnBattery')?.unpack();
        if (onBattery === undefined || onBattery === this._onBattery)
            return;
        this._onBattery = onBattery;
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._debounceId = 0;
            this._play(!this._onBattery, false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _play(plugged, preview) {
        const s = this._settings;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        if (!preview && s.get_boolean('charging-quiet') && monitor.inFullscreen)
            return;
        const origin = originPoint(s.get_string('charging-origin'), monitor.width, monitor.height);
        const colorKey = s.get_string(plugged ? 'charging-plugged-color' : 'charging-unplugged-color');
        const color = resolveColor(colorKey);

        if (s.get_boolean(plugged ? 'charging-when-plugged' : 'charging-when-unplugged'))
            this._startEffect(plugged, monitor, origin, color);
        if (s.get_boolean(plugged ? 'charging-card-when-plugged' : 'charging-card-when-unplugged'))
            this._showCard(plugged, monitor, origin, color);
        this._playSound(plugged);
    }

    // ---- background effect --------------------------------------------
    _startEffect(plugged, m, origin, color) {
        this._finishEffect();
        const s = this._settings;
        const effect = s.get_string('charging-effect');
        const state = {
            effect,
            plugged,
            color,
            reverse: !plugged && s.get_boolean('charging-reverse-unplug'),
            origin,
            strength: s.get_int('charging-strength'),
            opacity: s.get_int('charging-opacity') / 100,
            dim: s.get_int('charging-dim') / 100,
            curve: CURVES[s.get_string('charging-motion')] ?? smooth,
            level: clamp((this._percentage < 0 ? 60 : this._percentage) / 100),
            scale: St.ThemeContext.get_for_stage(global.stage).scale_factor,
            t: 0,
            elapsed: 0,
        };
        const far = Math.max(...[[0, 0], [m.width, 0], [0, m.height], [m.width, m.height]]
            .map(([x, y]) => Math.hypot(x - origin[0], y - origin[1])));
        state.maxRadius = far + 100 * state.scale;

        let started = false;
        if (effect === 'ripple' || effect === 'linearwave') {
            try {
                started = this._startRefraction(m, state);
            } catch (e) {
                console.error(`LinHawk charging: refraction unavailable, using glow (${e.message})`);
                this._finishEffect();
            }
        }
        if (!started)
            this._startCairo(m, state);
    }

    _startRefraction(m, state) {
        const Effect = refractionClass();
        // A live copy of the whole shell, placed on the stage above it, as the
        // magnifier does. It never takes input.
        const container = new Clutter.Actor({
            reactive: false, x: m.x, y: m.y, width: m.width, height: m.height,
            clip_to_allocation: true,
        });
        const clone = new Clutter.Clone({source: Main.layoutManager.uiGroup, reactive: false, x: -m.x, y: -m.y});
        container.add_child(clone);
        const fx = new Effect();
        container.add_effect(fx);
        global.stage.add_child(container);
        // Keep the battery card above the wave.
        if (this._card)
            global.stage.set_child_above_sibling(this._card.actor, null);

        const linear = state.effect === 'linearwave';
        const [ox, oy] = state.origin;
        let dir = [m.width / 2 - ox, m.height / 2 - oy];
        const len = Math.hypot(...dir);
        dir = len < Math.max(4, Math.min(m.width, m.height) * 0.02) ? [1, 0] : [dir[0] / len, dir[1] / len];
        const reach = Math.max(...[[0, 0], [m.width, 0], [0, m.height], [m.width, m.height]]
            .map(([x, y]) => Math.abs((x - ox) * dir[0] + (y - oy) * dir[1]))) + 100 * state.scale;

        const duration = this._settings.get_int('charging-duration');
        const startTime = GLib.get_monotonic_time();
        const update = () => {
            const elapsed = (GLib.get_monotonic_time() - startTime) / 1000;
            const t = clamp(elapsed / duration);
            const travel = state.curve(t);
            const along = state.reverse ? 1 - travel : travel;
            const radius = along * (linear ? reach : state.maxRadius);
            const spread = linear ? along : Math.min(1, radius / Math.max(1, state.maxRadius));
            const sigma = (40 + 38 * spread) * state.scale;
            const fadeIn = smooth(clamp(elapsed / 180));
            const outStart = state.reverse ? 0.72 : 0.55;
            const fadeOut = 1 - smooth(clamp((t - outStart) / (1 - outStart)));
            fx.setUniforms({
                uSize: [m.width, m.height],
                uCenter: [ox, oy],
                uDir: dir,
                uLinear: linear ? 1 : 0,
                uRadius: radius,
                uSigma: sigma,
                uStrength: state.strength * state.scale * fadeIn * fadeOut,
                uAlpha: fadeIn * fadeOut * state.opacity,
                uEdge: 24 * state.scale,
                uDim: state.dim * fadeIn * fadeOut,
                uColor: state.color ?? [1, 1, 1],
                uRainbow: state.color ? 0 : 1,
                uHue: t * 0.2,
            });
        };
        update();

        const timeline = new Clutter.Timeline({actor: container, duration});
        timeline.connect('new-frame', () => update());
        timeline.connect('completed', () => this._finishEffect());
        this._effectActor = container;
        this._timeline = timeline;
        timeline.start();
        return true;
    }

    _startCairo(m, state) {
        const area = new St.DrawingArea({reactive: false, x: m.x, y: m.y, width: m.width, height: m.height});
        global.stage.add_child(area);
        if (this._card)
            global.stage.set_child_above_sibling(this._card.actor, null);
        area.connect('repaint', () => {
            const cr = area.get_context();
            try {
                const [w, h] = area.get_surface_size();
                cr.scale(w / m.width, h / m.height);
                this._draw(cr, m.width, m.height, state);
            } catch (e) {
                console.error(`LinHawk charging: ${e.message}`);
            }
            cr.$dispose();
        });
        const duration = this._settings.get_int('charging-duration');
        const startTime = GLib.get_monotonic_time();
        const timeline = new Clutter.Timeline({actor: area, duration});
        timeline.connect('new-frame', () => {
            state.elapsed = (GLib.get_monotonic_time() - startTime) / 1000;
            state.t = clamp(state.elapsed / duration);
            area.queue_repaint();
        });
        timeline.connect('completed', () => this._finishEffect());
        this._effectActor = area;
        this._timeline = timeline;
        timeline.start();
    }

    _finishEffect() {
        this._timeline?.stop();
        this._timeline = null;
        this._effectActor?.destroy();
        this._effectActor = null;
    }

    _colorAt(state, phase) {
        return state.color ?? hsv(((phase % 1) + 1) % 1, 0.7, 1);
    }

    _draw(cr, w, h, st) {
        const fadeIn = smooth(clamp(st.elapsed / 180));
        const outStart = st.reverse ? 0.72 : 0.55;
        const fadeOut = 1 - smooth(clamp((st.t - outStart) / (1 - outStart)));
        const alpha = fadeIn * fadeOut * st.opacity;
        if (st.dim > 0) {
            cr.setSourceRGBA(0, 0, 0, st.dim * fadeIn * fadeOut);
            cr.paint();
        }
        if (st.effect === 'energyfill')
            this._drawFill(cr, w, h, st, alpha);
        else if (st.effect === 'edgeglow')
            this._drawEdges(cr, w, h, st, alpha);
        else
            this._drawRing(cr, st, alpha);
    }

    // Fallback for the refraction wave when shaders are unavailable: the
    // wave's light band only.
    _drawRing(cr, st, alpha) {
        const travel = st.curve(st.t);
        const r = (st.reverse ? 1 - travel : travel) * st.maxRadius;
        const sigma = (40 + 38 * Math.min(1, r / st.maxRadius)) * st.scale;
        const [ox, oy] = st.origin;
        const [cr0, cg, cb] = this._colorAt(st, st.t * 0.2);
        const g = new Cairo.RadialGradient(ox, oy, Math.max(r - sigma * 2.5, 0), ox, oy, r + sigma * 2.5);
        g.addColorStopRGBA(0, cr0, cg, cb, 0);
        g.addColorStopRGBA(0.5, cr0, cg, cb, 0.22 * alpha);
        g.addColorStopRGBA(1, cr0, cg, cb, 0);
        cr.setSource(g);
        cr.paint();
    }

    // A band swells out of the borders and a bright spot runs around them,
    // starting at the border nearest the origin.
    _drawEdges(cr, w, h, st, alpha) {
        const band = (10 + st.strength * 2.2) * st.scale;
        const perimeter = 2 * (w + h);
        const swell = Math.sin(Math.PI * clamp(st.t)) ** 0.6;
        const edges = [
            [0, 0, 0, band, 0, 0, w, band],
            [0, h, 0, h - band, 0, h - band, w, band],
            [0, 0, band, 0, 0, 0, band, h],
            [w, 0, w - band, 0, w - band, 0, band, h],
        ];
        edges.forEach(([x0, y0, x1, y1, rx, ry, rw, rh], i) => {
            const [r, g, b] = this._colorAt(st, i * 0.25 + st.t * 0.2);
            const grad = new Cairo.LinearGradient(x0, y0, x1, y1);
            grad.addColorStopRGBA(0, r, g, b, 0.75 * alpha * swell);
            grad.addColorStopRGBA(1, r, g, b, 0);
            cr.setSource(grad);
            cr.rectangle(rx, ry, rw, rh);
            cr.fill();
        });
        // The travelling spot, measured clockwise from the top-left corner.
        const [ox, oy] = st.origin;
        let start;
        if (oy >= h - 1)
            start = w + h + (w - ox);
        else if (oy <= 0)
            start = ox;
        else if (ox <= 0)
            start = 2 * w + h + (h - oy);
        else
            start = w + oy;
        const pos = (start + st.curve(st.t) * perimeter * (st.reverse ? -1 : 1) + perimeter * 2) % perimeter;
        let sx, sy;
        if (pos < w)
            [sx, sy] = [pos, 0];
        else if (pos < w + h)
            [sx, sy] = [w, pos - w];
        else if (pos < 2 * w + h)
            [sx, sy] = [w - (pos - w - h), h];
        else
            [sx, sy] = [0, h - (pos - 2 * w - h)];
        const [r, g, b] = this._colorAt(st, st.t);
        const spot = new Cairo.RadialGradient(sx, sy, 0, sx, sy, band * 4);
        spot.addColorStopRGBA(0, 1, 1, 1, 0.9 * alpha);
        spot.addColorStopRGBA(0.25, r, g, b, 0.7 * alpha);
        spot.addColorStopRGBA(1, r, g, b, 0);
        cr.setSource(spot);
        cr.paint();
    }

    // Liquid up to the battery level: dark body, lit meniscus with a slow
    // wave, soft glow above. Climbs over the first third, then holds and fades.
    _drawFill(cr, w, h, st, alpha) {
        const rise = st.curve(clamp(st.t / 0.33));
        const level = st.reverse ? st.level * (1 - rise) : st.level * rise;
        const top = h * (1 - level);
        const amp = (4 + st.strength * 0.6) * st.scale;
        const wave = x => top + amp * Math.sin(x / (110 * st.scale) + st.elapsed / 380);
        const [r, g, b] = this._colorAt(st, st.t * 0.2);

        cr.moveTo(0, h);
        for (let x = 0; x <= w + 16; x += 16)
            cr.lineTo(x, wave(x));
        cr.lineTo(w, h);
        cr.closePath();
        const body = new Cairo.LinearGradient(0, top, 0, h);
        body.addColorStopRGBA(0, r, g, b, 0.38 * alpha);
        body.addColorStopRGBA(1, r * 0.25, g * 0.25, b * 0.25, 0.55 * alpha);
        cr.setSource(body);
        cr.fill();

        // Meniscus and glow.
        cr.setLineWidth(3 * st.scale);
        cr.moveTo(0, wave(0));
        for (let x = 16; x <= w + 16; x += 16)
            cr.lineTo(x, wave(x));
        cr.setSourceRGBA(Math.min(1, r + 0.35), Math.min(1, g + 0.35), Math.min(1, b + 0.35), 0.9 * alpha);
        cr.stroke();
        const glow = new Cairo.LinearGradient(0, top - 80 * st.scale, 0, top);
        glow.addColorStopRGBA(0, r, g, b, 0);
        glow.addColorStopRGBA(1, r, g, b, 0.25 * alpha);
        cr.setSource(glow);
        cr.rectangle(0, top - 80 * st.scale, w, 80 * st.scale);
        cr.fill();
    }

    // ---- battery card (Fluent / Fluent Minimal) -------------------------
    _theme() {
        let light = false;
        try {
            const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            light = iface.get_string('color-scheme') !== 'prefer-dark';
            if (light && iface.get_string('gtk-theme').toLowerCase().includes('dark'))
                light = false;
        } catch (e) {
            // dark
        }
        return light ? {
            light, top: [250 / 255, 250 / 255, 251 / 255], bottom: [237 / 255, 237 / 255, 241 / 255],
            hairline: 'rgba(0, 0, 0, 0.10)', title: '#1c1c1e', detail: 'rgba(97, 100, 107, 0.96)',
            track: 'rgba(0, 0, 0, 0.11)', shadow: 0.22, tintTop: 0.03, tintBottom: 0.04,
        } : {
            light, top: [45 / 255, 46 / 255, 50 / 255], bottom: [30 / 255, 31 / 255, 35 / 255],
            hairline: 'rgba(255, 255, 255, 0.12)', title: '#ffffff', detail: 'rgba(200, 203, 211, 0.94)',
            track: 'rgba(255, 255, 255, 0.11)', shadow: 0.34, tintTop: 0.07, tintBottom: 0.05,
        };
    }

    _detailLine(plugged) {
        const pct = this._percentage;
        if (pct >= 100 && plugged)
            return 'Fully charged';
        const fmt = seconds => {
            const hrs = Math.floor(seconds / 3600);
            const min = Math.round((seconds % 3600) / 60);
            return hrs > 0 ? `${hrs} h ${min} min` : `${min} min`;
        };
        if (plugged)
            return this._timeToFull > 0 ? `Charging · ${fmt(this._timeToFull)} until full` : 'Charging';
        return this._timeToEmpty > 0 ? `On battery · ${fmt(this._timeToEmpty)} left` : 'On battery';
    }

    _showCard(plugged, m, origin, effectColor) {
        this._removeCard();
        const s = this._settings;
        const minimal = s.get_string('charging-card-style') !== 'fluent';
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const theme = this._theme();
        const cardColorKey = s.get_string('charging-card-color');
        const accent = (cardColorKey === 'ripple' ? effectColor : resolveColor(cardColorKey)) ?? hsv(0.6, 0.7, 1);
        const base = clamp(s.get_int('charging-card-font'), 8, 64);

        const titlePx = Math.max(12, Math.round(base * (minimal ? 1.05 : 1.55)));
        const detailPx = Math.max(9, Math.round(base * 0.62));
        const pad = minimal ? 9 : 18;
        const tile = minimal ? 22 : 42;
        const gap = minimal ? 8 : 14;
        const barH = minimal ? 3 : 4;
        const barGap = minimal ? 5 : 11;
        const minTextW = minimal ? 56 : 104;
        const radius = minimal ? 6 : 8;

        const panelTop = mix(theme.top, accent, theme.tintTop);
        const panelBottom = mix(theme.bottom, accent, theme.tintBottom);
        const card = new St.BoxLayout({
            reactive: false,
            opacity: 0,
            style: `padding: ${pad}px; spacing: ${gap}px; border-radius: ${radius}px;` +
                `border: 1px solid ${theme.hairline};` +
                'background-gradient-direction: vertical;' +
                `background-gradient-start: ${rgba(panelTop, 0.94)}; background-gradient-end: ${rgba(panelBottom, 0.94)};` +
                `box-shadow: 0 4px ${minimal ? 14 : 18}px rgba(0, 0, 0, ${theme.shadow});`,
        });

        // Tinted tile with the battery glyph.
        const tileBox = new St.Bin({
            width: tile, height: tile, y_align: Clutter.ActorAlign.CENTER,
            style: `border-radius: ${minimal ? Math.max(4, Math.round(tile * 0.26)) : 8}px;` +
                'background-gradient-direction: vertical;' +
                `background-gradient-start: ${rgba(accent, 0.22)}; background-gradient-end: ${rgba(accent, 0.11)};`,
        });
        const glyphW = Math.round(tile * (minimal ? 0.68 : 0.56));
        const glyphH = Math.round(tile * (minimal ? 0.34 : 0.28));
        const glyphColor = theme.light ? mix(accent, [24 / 255, 24 / 255, 26 / 255], 0.45) : mix([1, 1, 1], accent, 0.45);
        const glyph = new St.DrawingArea({width: glyphW, height: glyphH,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        glyph.connect('repaint', () => {
            const cr = glyph.get_context();
            try {
                const [w, h] = glyph.get_surface_size();
                this._drawBattery(cr, w, h, this._percentage, glyphColor);
            } catch (e) {
                console.error(`LinHawk charging card: ${e.message}`);
            }
            cr.$dispose();
        });
        tileBox.set_child(glyph);
        card.add_child(tileBox);

        const text = new St.BoxLayout({...vertical(), y_align: Clutter.ActorAlign.CENTER});
        const title = new St.Label({
            text: this._titleText(),
            style: `font-size: ${titlePx}px; font-weight: 600; color: ${theme.title};`,
        });
        text.add_child(title);
        let detail = null;
        if (!minimal && s.get_boolean('charging-card-details')) {
            detail = new St.Label({
                text: this._detailLine(plugged),
                style: `font-size: ${detailPx}px; color: ${theme.detail}; padding-top: 3px;`,
            });
            text.add_child(detail);
        }
        const showBar = this._percentage >= 0;
        let track = null, fill = null;
        if (showBar) {
            track = new St.Widget({
                height: barH,
                style: `margin-top: ${barGap}px; border-radius: ${barH / 2}px; background-color: ${theme.track};`,
            });
            const lowRed = !plugged && this._percentage <= 20;
            const barColor = lowRed ? mix([232 / 255, 84 / 255, 66 / 255], accent, 0.2)
                : theme.light ? mix(accent, [16 / 255, 16 / 255, 18 / 255], 0.14) : accent;
            const barTop = theme.light ? barColor : mix(barColor, [1, 1, 1], 0.15);
            fill = new St.Widget({
                height: barH, width: 0,
                style: `border-radius: ${barH / 2}px; background-gradient-direction: vertical;` +
                    `background-gradient-start: ${rgba(barTop)}; background-gradient-end: ${rgba(barColor)};`,
            });
            track.add_child(fill);
            text.add_child(track);
        }
        card.add_child(text);

        // On the stage, above the wave. Width: the widest line, at least the
        // minimum bar width.
        global.stage.add_child(card);
        const textW = Math.max(title.get_preferred_width(-1)[1],
            detail ? detail.get_preferred_width(-1)[1] : 0, showBar ? minTextW : 0);
        if (track)
            track.width = textW;
        title.width = textW;

        // Centre on the origin, kept 28 px inside the usable area (above the
        // dock when the LinHawk dock is on).
        const [, cw] = card.get_preferred_width(-1);
        const [, ch] = card.get_preferred_height(cw);
        const work = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const margin = 28;
        const dockSpace = s.get_boolean('dock-enabled') ? s.get_int('dock-icon-size') + 26 : 0;
        const position = s.get_string('charging-card-position');
        const anchor = position === 'ripple' ? origin : originPoint(position, m.width, m.height);
        const minX = work.x + margin, maxX = Math.max(minX, work.x + work.width - margin - cw);
        const minY = work.y + margin, maxY = Math.max(minY, work.y + work.height - margin - dockSpace - ch);
        card.set_position(
            Math.round(clamp(m.x + anchor[0] - cw / 2, minX, maxX)),
            Math.round(clamp(m.y + anchor[1] - ch / 2, minY, maxY)));

        // Slide in 10 px over 170 ms; the bar fills over 460 ms.
        card.translation_y = 10 * scale;
        card.ease({
            opacity: Math.round(255 * s.get_int('charging-card-opacity') / 100), translation_y: 0,
            duration: 170, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        if (fill) {
            fill.ease({
                width: Math.round(textW * clamp(this._percentage / 100)),
                duration: 460, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        this._card = {actor: card, title, detail, glyph, fill, textW, plugged};
        this._cardTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._updateCardText();
            return GLib.SOURCE_CONTINUE;
        });
        this._cardId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(600, s.get_int('charging-card-duration')), () => {
            this._cardId = 0;
            card.ease({
                opacity: 0, translation_y: 6 * scale, duration: 130,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => {
                    if (this._card?.actor === card)
                        this._removeCard();
                },
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _titleText() {
        if (this._percentage >= 0)
            return `${this._percentage}%`;
        return this._onBattery === false ? 'AC' : '--';
    }

    _updateCardText() {
        const c = this._card;
        if (!c)
            return;
        c.title.text = this._titleText();
        if (c.detail)
            c.detail.text = this._detailLine(c.plugged);
        c.glyph.queue_repaint();
        if (c.fill && !c.fill.get_transition('width'))
            c.fill.width = Math.round(c.textW * clamp(this._percentage / 100));
    }

    _drawBattery(cr, width, height, percent, [r, g, b]) {
        const nubW = Math.max(1.5, width * 0.07);
        const nubGap = Math.max(1, width * 0.04);
        const bodyW = width - nubW - nubGap;
        const thick = Math.max(1, height * 0.10);
        const rounded = (x, y, w, h, rad) => {
            rad = Math.min(rad, w / 2, h / 2);
            cr.newSubPath();
            cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
            cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
            cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
            cr.arc(x + rad, y + rad, rad, Math.PI, 1.5 * Math.PI);
            cr.closePath();
        };
        cr.setSourceRGBA(r, g, b, 0.96);
        cr.setLineWidth(thick);
        rounded(thick / 2, thick / 2, bodyW - thick, height - thick, height * 0.30);
        cr.stroke();
        const nubH = height * 0.44;
        rounded(bodyW + nubGap * 0.5, (height - nubH) / 2, nubW, nubH, nubH * 0.44);
        cr.fill();
        if (percent >= 0) {
            const inset = thick + Math.max(1, height * 0.12);
            const innerH = Math.max(1.5, height - inset * 2);
            const fillW = Math.max(0, bodyW - inset * 2) * clamp(percent / 100);
            if (fillW > 0.5) {
                rounded(inset, inset, fillW, innerH, innerH / 2);
                cr.fill();
            }
        }
    }

    _removeCard() {
        for (const id of [this._cardId, this._cardTimer]) {
            if (id)
                GLib.source_remove(id);
        }
        this._cardId = 0;
        this._cardTimer = 0;
        this._card?.actor.destroy();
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
