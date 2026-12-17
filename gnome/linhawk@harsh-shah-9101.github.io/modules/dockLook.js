// SPDX-License-Identifier: GPL-3.0-or-later
//
// The dock's look, ported from "macOS Style Dock" (macos-style-dock.wh.cpp):
//
//  - Apple's squircle (continuous corners), the same Bézier table as the mod.
//  - The "MacOS Style" border: glows along the top and bottom (9 %, 12 % of
//    the height, in a lighter shade of the dock colour), a thin light line
//    inside the sides that glow and a faint dark line outside the others.
//  - Liquid Glass, "Reflection": the rim (17 px) shows what is behind the
//    dock mirrored from further in, like the mod's BuildGlassMap/RimShift,
//    with its small blur and the per-pixel brightness limit (80 %).
//  - Squircle icon tiles: an icon that is a tile already is cropped to fill
//    the tile; any other shape is shrunk to 72 % onto a dark tile (#333333),
//    or a light one (#EEEEEE) when its outline is dark ("Prefer Dark").
//    Vibrance 125 (applied to the icon's pixels), a sheen, a glow or shadow along each side and a drop
//    shadow, as the mod's defaults.

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Cairo from 'cairo';

const FRAGMENT = (Shell.SnippetHook ?? Cogl.SnippetHook).FRAGMENT;

// ---- squircle ------------------------------------------------------------
const CORNER_REACH = 1.52866;
const CORNER = [
    [CORNER_REACH, 0],
    [1.08849, 0], [0.86841, 0], [0.66993, 0.06550],
    [0.66993, 0.06550], [0.63149, 0.07491], [0.63149, 0.07491],
    [0.37282, 0.16906], [0.16906, 0.37282], [0.07491, 0.63149],
    [0.07491, 0.63149], [0.06550, 0.66993], [0.06550, 0.66993],
    [0, 0.86841], [0, 1.08849], [0, CORNER_REACH],
];

export function squircleRadius(w, h, r) {
    return Math.max(0, Math.min(Math.min(w, h) / 2 / CORNER_REACH, r));
}

/** Adds a squircle at x, y, w x h with corners r (see squircleRadius). */
export function squircle(cr, x, y, w, h, r) {
    r = squircleRadius(w, h, r);
    const corners = [
        [x + w, y, -1, 0, 0, 1], [x + w, y + h, 0, -1, -1, 0],
        [x, y + h, 1, 0, 0, -1], [x, y, 0, 1, 1, 0],
    ];
    let first = true;
    cr.newSubPath();
    for (const [cx, cy, inX, inY, outX, outY] of corners) {
        const pts = CORNER.map(([a, b]) => [cx + (a * inX + b * outX) * r, cy + (a * inY + b * outY) * r]);
        if (first)
            cr.moveTo(...pts[0]);
        else
            cr.lineTo(...pts[0]);
        first = false;
        for (let i = 1; i + 2 < pts.length; i += 3)
            cr.curveTo(...pts[i], ...pts[i + 1], ...pts[i + 2]);
    }
    cr.closePath();
}

// ---- colours -------------------------------------------------------------
function hsl([r, g, b]) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r)
            h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g)
            h = (b - r) / d + 2;
        else
            h = (r - g) / d + 4;
        h /= 6;
    }
    return [h, s, l];
}

function rgbOf([h, s, l]) {
    if (s === 0)
        return [l, l, l];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const f = t => {
        t = (t + 1) % 1;
        if (t < 1 / 6)
            return p + (q - p) * 6 * t;
        if (t < 1 / 2)
            return q;
        if (t < 2 / 3)
            return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

export function lightnessOf(c) {
    return hsl(c)[2];
}

/** The colour with its HSL lightness moved by delta (the mod's ShiftLightness). */
export function shiftLightness(c, delta) {
    const [h, s, l] = hsl(c);
    return rgbOf([h, s, Math.max(0, Math.min(1, l + delta))]);
}

// ---- the dock's plate ------------------------------------------------------
/**
 * The dock's background and "MacOS Style" border in a w x h box drawn `pad`
 * pixels in (room for the dark lines outside). look: {fill [r,g,b],
 * opacity 0-1, opacityPercent, glass (bool: the glass tints instead),
 * border 'mac' | 'standard' | 'none', glow 0-1, glowSize (share of the
 * height), radius, shadow (bool, needs pad >= 9)}.
 */
export function drawPlate(cr, w, h, pad, look) {
    const r = look.radius ?? Math.round(h * 0.3);
    const fill = look.fill;
    const L = lightnessOf(fill);
    const lighter = shiftLightness(fill, (1 - L) * 0.7);
    const darker = shiftLightness(fill, -L * 0.7);
    const shape = (dx = 0, dy = 0) => squircle(cr, pad + dx, pad + dy, w, h, r);

    // An optional soft shadow, only outside the shape (the glass shows
    // through the inside).
    if (look.shadow && pad >= 9) {
        cr.save();
        cr.rectangle(0, 0, w + 2 * pad, h + 2 * pad);
        shape();
        cr.setFillRule(Cairo.FillRule.EVEN_ODD);
        cr.clip();
        cr.setFillRule(Cairo.FillRule.WINDING);
        for (let i = 6; i >= 1; i--) {
            squircle(cr, pad - i, pad - i + 3, w + 2 * i, h + 2 * i, r + i);
            cr.setSourceRGBA(0, 0, 0, 0.035);
            cr.fill();
        }
        cr.restore();
    }

    if (!look.glass && look.opacity > 0) {
        shape();
        cr.setSourceRGBA(...fill, look.opacity);
        cr.fill();
    }
    if (look.border === 'standard') {
        const light = L > 0.55;
        shape();
        squircle(cr, pad + 1, pad + 1, w - 2, h - 2, Math.max(0, r - 1));
        cr.setFillRule(Cairo.FillRule.EVEN_ODD);
        cr.setSourceRGBA(...(light ? [0.05, 0.05, 0.05] : [0.9, 0.9, 0.9]), light ? 0.53 : 0.49);
        cr.fill();
        cr.setFillRule(Cairo.FillRule.WINDING);
        return;
    }
    if (look.border !== 'mac')
        return;

    // Lines stronger on a more opaque dock: 20 % at opacity 0 up to 65 % at 30.
    const t = Math.max(0, Math.min(1, look.opacityPercent / 30));
    const lineAlpha = 0.20 + 0.45 * t;

    // Glows along the top and bottom, inside the shape.
    const reach = look.glowSize * h;
    if (look.glow > 0 && reach > 0) {
        cr.save();
        shape();
        cr.clip();
        for (const top of [true, false]) {
            const y0 = top ? pad : pad + h;
            const y1 = top ? pad + reach : pad + h - reach;
            const g = new Cairo.LinearGradient(0, y0, 0, y1);
            g.addColorStopRGBA(0, ...lighter, look.glow);
            g.addColorStopRGBA(0.45, ...lighter, look.glow * 0.45);
            g.addColorStopRGBA(1, ...lighter, 0);
            cr.setSource(g);
            cr.rectangle(pad, Math.min(y0, y1), w, Math.abs(y1 - y0));
            cr.fill();
        }
        cr.restore();
    }

    // A thin light line inside the top and bottom (the sides that glow):
    // the shape less itself moved in by a pixel.
    const lit = look.glow > 0 && reach > 0;
    for (const [dx, dy, light] of [[0, 1, lit], [0, -1, lit], [1, 0, false], [-1, 0, false]]) {
        cr.save();
        if (light) {
            shape();
            cr.clip();
            shape();
            shape(dx, dy);
            cr.setFillRule(Cairo.FillRule.EVEN_ODD);
            cr.setSourceRGBA(...lighter, lineAlpha * 0.5);
        } else {
            // A faint dark line outside: the shape moved out, less itself.
            shape(-dx, -dy);
            cr.clip();
            shape(-dx, -dy);
            shape();
            cr.setFillRule(Cairo.FillRule.EVEN_ODD);
            cr.setSourceRGBA(...darker, lineAlpha);
        }
        cr.fill();
        cr.restore();
    }
    cr.setFillRule(Cairo.FillRule.WINDING);
}

// ---- Liquid Glass ----------------------------------------------------------
const GLASS_DECLARATIONS = `
uniform sampler2D tex;
uniform vec2 size;
uniform float radius;
uniform float rim;
uniform float strength;
uniform vec4 tint;
uniform float cap;
uniform float bend;
uniform float blur;
float rim_shift(float u) {
    return u < 0.25 ? u * u / 0.25 : 2.0 * u - 0.25;
}
vec4 look_up(vec2 uv) {
    vec2 px = blur / size;
    vec4 c = texture2D(tex, uv) * 0.4;
    c += texture2D(tex, clamp(uv + vec2(px.x, px.y), 0.0, 1.0)) * 0.15;
    c += texture2D(tex, clamp(uv + vec2(-px.x, px.y), 0.0, 1.0)) * 0.15;
    c += texture2D(tex, clamp(uv + vec2(px.x, -px.y), 0.0, 1.0)) * 0.15;
    c += texture2D(tex, clamp(uv + vec2(-px.x, -px.y), 0.0, 1.0)) * 0.15;
    return c;
}
`;

const GLASS_CODE = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 p = uv * size;
vec2 hs = size * 0.5;
float r = min(radius, min(hs.x, hs.y));
vec2 a = abs(p - hs);
vec2 q = a - (hs - vec2(r));
vec2 o = max(q, 0.0);
float depth = r - min(max(q.x, q.y), 0.0) - length(o);
float inside = clamp(depth + 0.5, 0.0, 1.0);
vec2 from_uv = uv;
if (bend > 0.5 && depth >= 0.0 && depth < rim) {
    float round_r = max(r, rim);
    vec2 n = max(a - (hs - vec2(round_r)), 0.0);
    float len = length(n);
    if (len > 0.0) {
        float u = 1.0 - depth / rim;
        float shift = rim * rim_shift(u) * strength / len;
        vec2 d = -sign(p - hs) * n * shift;
        from_uv = clamp((p + d) / size, vec2(0.0), vec2(1.0));
    }
}
vec4 c = look_up(from_uv);
float lum = dot(c.rgb, vec3(0.299, 0.587, 0.114));
float most = cap * c.a;
if (lum > most && lum > 0.0)
    c.rgb *= most / lum;
c.rgb = mix(c.rgb, tint.rgb * c.a, tint.a);
cogl_color_out = c * inside;
`;

export const GlassEffect = GObject.registerClass(
class LinHawkGlassEffect extends Shell.GLSLEffect {
    _init(params = {}) {
        super._init();
        this._params = {radius: 20, rim: 17, strength: 1.2, tint: [0.2, 0.2, 0.2, 0.15],
            cap: 0.8, bend: true, blur: 1.2, ...params};
        this._loc = {};
        for (const name of ['size', 'radius', 'rim', 'strength', 'tint', 'cap', 'bend', 'blur'])
            this._loc[name] = this.get_uniform_location(name);
    }

    vfunc_build_pipeline() {
        this.add_glsl_snippet(FRAGMENT, GLASS_DECLARATIONS, GLASS_CODE, false);
    }

    setParams(params) {
        Object.assign(this._params, params);
        this.queue_repaint();
    }

    vfunc_paint_target(node, paintContext) {
        const actor = this.get_actor();
        const p = this._params;
        const [w, h] = actor ? actor.get_size() : [1, 1];
        const rim = Math.min(p.rim, Math.min(w, h) / 4);
        this.set_uniform_float(this._loc.size, 2, [Math.max(1, w), Math.max(1, h)]);
        this.set_uniform_float(this._loc.radius, 1, [p.radius]);
        this.set_uniform_float(this._loc.rim, 1, [rim]);
        this.set_uniform_float(this._loc.strength, 1, [p.strength]);
        this.set_uniform_float(this._loc.tint, 4, p.tint);
        this.set_uniform_float(this._loc.cap, 1, [p.cap]);
        this.set_uniform_float(this._loc.bend, 1, [p.bend ? 1 : 0]);
        this.set_uniform_float(this._loc.blur, 1, [p.blur]);
        super.vfunc_paint_target(node, paintContext);
    }
});

// ---- icon tiles -------------------------------------------------------------
const ALPHA_SHOWN = 64;
const ALPHA_SOLID = 224;
const TILE_MIN_COVERAGE = 0.84;
const TILE_MIN_ASPECT = 0.9;
const TILE_FLAT_FROM = 0.25;
const TILE_FLAT_SHARE = 0.9;
const TILE_EDGE_DEPTH = 0.03;
export const TILE_TRIM = 0.015;
export const SHAPE_SIZE = 0.72;
export const LONG_SHAPE_SIZE = 0.8;
const ANALYSIS = 96;

let _theme = null;
const _cache = new Map();

function iconTheme() {
    if (!_theme) {
        _theme = new St.IconTheme();
        try {
            const name = St.Settings.get().gtk_icon_theme;
            if (name)
                _theme.set_custom_theme(name);
        } catch (e) {
            // the default theme
        }
    }
    return _theme;
}

export function forgetIcons() {
    _cache.clear();
    _theme = null;
}

function fileOf(gicon) {
    if (gicon instanceof Gio.FileIcon)
        return gicon.get_file().get_path();
    const flags = St.IconLookupFlags?.FORCE_SIZE ?? 0;
    const info = iconTheme().lookup_by_gicon(gicon, ANALYSIS, flags);
    return info?.get_filename() ?? null;
}

/**
 * How an icon sits on its tile, like the mod's DrawSquircleIcon: {file,
 * tile (it is a tile already), box [x, y, w, h] of what is shown as
 * fractions of the image, aspect, outline (0-1 lightness of its edge)}, or
 * null when it cannot be read.
 */
export function analyzeIcon(gicon) {
    if (!gicon)
        return null;
    const key = gicon.to_string();
    if (_cache.has(key))
        return _cache.get(key);
    let result = null;
    try {
        const file = fileOf(gicon);
        if (file) {
            const pb = GdkPixbuf.Pixbuf.new_from_file_at_size(file, ANALYSIS, ANALYSIS);
            result = measure(pb);
            if (result)
                result.file = file;
        }
    } catch (e) {
        result = null;
    }
    _cache.set(key, result);
    return result;
}

function measure(pb) {
    if (!pb.get_has_alpha())
        return {tile: true, box: [0, 0, 1, 1], aspect: 1, outline: 0.5};
    const w = pb.get_width(), h = pb.get_height();
    const n = pb.get_n_channels(), stride = pb.get_rowstride();
    const px = pb.get_pixels();
    const A = (x, y) => px[y * stride + x * n + 3];
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    let sx0 = w, sy0 = h, sx1 = -1, sy1 = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const a = A(x, y);
            if (a < ALPHA_SHOWN)
                continue;
            x0 = Math.min(x0, x); x1 = Math.max(x1, x);
            y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            if (a < ALPHA_SOLID)
                continue;
            sx0 = Math.min(sx0, x); sx1 = Math.max(sx1, x);
            sy0 = Math.min(sy0, y); sy1 = Math.max(sy1, y);
        }
    }
    if (x1 < 0)
        return null;
    const shown = (x, y) => x >= 0 && y >= 0 && x < w && y < h && A(x, y) >= ALPHA_SHOWN;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    let solid = 0, weight = 0, lightness = 0;
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const i = y * stride + x * n;
            const a = px[i + 3];
            if (a >= ALPHA_SOLID)
                solid++;
            if (!shown(x, y) || (shown(x - 1, y) && shown(x + 1, y) && shown(x, y - 1) && shown(x, y + 1)))
                continue;
            lightness += (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255 * (a / 255);
            weight += a / 255;
        }
    }
    const aspect = Math.min(bw, bh) / Math.max(bw, bh);
    const depth = Math.max(1, Math.round(Math.max(bw, bh) * TILE_EDGE_DEPTH));
    const flat = (vert, end) => {
        if (sx1 < 0)
            return false;
        const length = vert ? sy1 - sy0 + 1 : sx1 - sx0 + 1;
        const from = Math.floor(length * TILE_FLAT_FROM), to = length - from;
        let found = 0;
        for (let i = from; i < to; i++) {
            for (let d = 0; d < depth; d++) {
                const x = vert ? (end ? sx1 - d : sx0 + d) : sx0 + i;
                const y = vert ? sy0 + i : (end ? sy1 - d : sy0 + d);
                if (A(x, y) >= ALPHA_SOLID) {
                    found++;
                    break;
                }
            }
        }
        return found >= TILE_FLAT_SHARE * (to - from);
    };
    const tile = aspect >= TILE_MIN_ASPECT && solid >= TILE_MIN_COVERAGE * bw * bh &&
        flat(false, false) && flat(false, true) && flat(true, false) && flat(true, true);
    return {
        tile,
        box: [x0 / w, y0 / h, bw / w, bh / h],
        aspect,
        outline: weight > 0 ? lightness / weight : 0,
    };
}

// The mod's Vibrance on straight (not premultiplied) RGBA pixels: above 100
// dull colours gain the most, the most vivid hardly any; below, all fade
// toward grey.
function vibrate(pb, percent) {
    if (percent === 100 || !pb.get_has_alpha())
        return pb;
    const v = (percent - 100) / 100;
    const w = pb.get_width(), h = pb.get_height(), stride = pb.get_rowstride();
    const px = pb.get_pixels();
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * stride + x * 4;
            if (!px[i + 3])
                continue;
            const r = px[i], g = px[i + 1], b = px[i + 2];
            const gray = 0.299 * r + 0.587 * g + 0.114 * b;
            const vivid = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
            const k = v < 0 ? 1 + v : 1 + v * (1 - vivid);
            px[i] = Math.max(0, Math.min(255, Math.round(gray + (r - gray) * k)));
            px[i + 1] = Math.max(0, Math.min(255, Math.round(gray + (g - gray) * k)));
            px[i + 2] = Math.max(0, Math.min(255, Math.round(gray + (b - gray) * k)));
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(px), GdkPixbuf.Colorspace.RGB, true, 8, w, h, stride);
}

let _dir = null;

function cacheDir() {
    if (!_dir) {
        _dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'linhawk-dock-icons']);
        GLib.mkdir_with_parents(_dir, 0o700);
    }
    return _dir;
}

/**
 * The icon's face as a PNG of `size` x `size` pixels, like the mod's
 * DrawSquircleIcon: a tile already, cropped to fill it; any other shape
 * shrunk to 72 % (80 % when long) in the middle of a clear square. Null
 * when it cannot be made.
 */
export function facePicture(info, size, vibrance = 125) {
    if (!info?.file)
        return null;
    const key = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5,
        `${info.file}|${size}|${vibrance}|${info.tile}`, -1);
    const path = GLib.build_filenamev([cacheDir(), `${key}.png`]);
    if (GLib.file_test(path, GLib.FileTest.EXISTS))
        return path;
    try {
        const [bx, by, bw, bh] = info.box;
        let face;
        if (info.tile) {
            const m = Math.max(bw, bh) * TILE_TRIM;
            const cw = bw - 2 * m, ch = bh - 2 * m;
            const load = Math.ceil(size / Math.min(cw, ch));
            const src = GdkPixbuf.Pixbuf.new_from_file_at_size(info.file, load, load);
            const sw = src.get_width(), sh = src.get_height();
            const x = Math.max(0, Math.round((bx + m) * sw)), y = Math.max(0, Math.round((by + m) * sh));
            const w = Math.max(1, Math.min(sw - x, Math.round(cw * sw)));
            const h = Math.max(1, Math.min(sh - y, Math.round(ch * sh)));
            face = src.new_subpixbuf(x, y, w, h).scale_simple(size, size, GdkPixbuf.InterpType.HYPER);
        } else {
            const share = info.aspect >= 0.85 ? SHAPE_SIZE : LONG_SHAPE_SIZE;
            const load = Math.max(1, Math.round(size * share / Math.max(bw, bh)));
            const src = GdkPixbuf.Pixbuf.new_from_file_at_size(info.file, load, load);
            const sw = src.get_width(), sh = src.get_height();
            const x = Math.max(0, Math.floor(bx * sw)), y = Math.max(0, Math.floor(by * sh));
            const w = Math.max(1, Math.min(sw - x, Math.ceil(bw * sw)));
            const h = Math.max(1, Math.min(sh - y, Math.ceil(bh * sh)));
            face = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, size, size);
            face.fill(0);
            const dx = Math.max(0, Math.round((size - w) / 2)), dy = Math.max(0, Math.round((size - h) / 2));
            src.new_subpixbuf(x, y, w, h).copy_area(0, 0, Math.min(w, size), Math.min(h, size), face, dx, dy);
        }
        if (!face.get_has_alpha())
            face = face.add_alpha(false, 0, 0, 0);
        face = vibrate(face, vibrance);
        face.savev(path, 'png', [], []);
        return path;
    } catch (e) {
        console.warn(`LinHawk dock: icon face for ${info.file}: ${e.message}`);
        return null;
    }
}

/** Draws a PNG face at 0, 0 scaled to t x t. */
export function drawFace(cr, path, t) {
    const surface = Cairo.ImageSurface.createFromPNG(path);
    const pw = surface.getWidth();
    cr.save();
    cr.scale(t / pw, t / pw);
    cr.setSourceSurface(surface, 0, 0);
    try {
        cr.getSource().setFilter(Cairo.Filter.GOOD);
    } catch (e) {
        // the default filter
    }
    cr.paint();
    cr.restore();
}

/** Prefer Dark: a dark tile unless the shape's outline is very dark. */
export function tileFill(kind, outline, custom) {
    const light = [0xEE / 255, 0xEE / 255, 0xEE / 255];
    const dark = [0x33 / 255, 0x33 / 255, 0x33 / 255];
    switch (kind) {
    case 'light': return light;
    case 'dark': return dark;
    case 'preferlight': return outline >= 0.75 ? dark : light;
    case 'auto': return outline >= 0.55 ? dark : light;
    case 'custom': return custom;
    case 'preferdark':
    default:
        return outline > 0.35 ? dark : light;
    }
}

export function roundRect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

/** The tile's colour, under the icon (t x t, corners r). */
export function drawTileBack(cr, t, r, fill) {
    roundRect(cr, 0, 0, t, t, r);
    cr.setSourceRGBA(...fill, 1);
    cr.fill();
}

/**
 * Over the icon: the sheen (15 %, half way down) and each side's glow or
 * shadow (top white 25 % over 5 %, bottom black 10 % over 10 %, left
 * #CCCCCC 15 % over 5 %, right #CCCCCC 5 % over 10 %), inside the tile.
 */
export function drawTileFront(cr, t, r, opts = {}) {
    const sheen = opts.sheen ?? 0.15;
    const sheenSize = opts.sheenSize ?? 0.5;
    cr.save();
    roundRect(cr, 0, 0, t, t, r);
    cr.clip();
    if (sheen > 0) {
        const g = new Cairo.LinearGradient(0, 0, 0, t * sheenSize);
        g.addColorStopRGBA(0, 1, 1, 1, sheen);
        g.addColorStopRGBA(1, 1, 1, 1, 0);
        cr.setSource(g);
        cr.rectangle(0, 0, t, t * sheenSize);
        cr.fill();
    }
    const edges = opts.edges ?? [
        ['top', [1, 1, 1], 0.25, 0.05],
        ['bottom', [0, 0, 0], 0.10, 0.10],
        ['left', [0.8, 0.8, 0.8], 0.15, 0.05],
        ['right', [0.8, 0.8, 0.8], 0.05, 0.10],
    ];
    for (const [side, color, opacity, size] of edges) {
        const reach = Math.max(1, size * t);
        let g;
        if (side === 'top')
            g = new Cairo.LinearGradient(0, 0, 0, reach);
        else if (side === 'bottom')
            g = new Cairo.LinearGradient(0, t, 0, t - reach);
        else if (side === 'left')
            g = new Cairo.LinearGradient(0, 0, reach, 0);
        else
            g = new Cairo.LinearGradient(t, 0, t - reach, 0);
        g.addColorStopRGBA(0, ...color, opacity);
        g.addColorStopRGBA(0.5, ...color, opacity * 0.35);
        g.addColorStopRGBA(1, ...color, 0);
        cr.setSource(g);
        cr.rectangle(0, 0, t, t);
        cr.fill();
    }
    cr.restore();
}

/** A drawing area that repaints itself with draw(cr, w, h). */
export function canvas(w, h, draw) {
    const area = new St.DrawingArea({width: w, height: h});
    area.connect('repaint', a => {
        const cr = a.get_context();
        try {
            const [sw, sh] = a.get_surface_size();
            draw(cr, sw, sh);
        } catch (e) {
            console.error(`LinHawk dock drawing: ${e.message}`);
        }
        cr.$dispose();
    });
    return area;
}

