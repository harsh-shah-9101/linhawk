// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Siri Plus Launchpad" (core, the "Original Siri" mode with the
// Siri theme, as set on your Windows laptop): press Super and a circle with
// the living Siri orb pops in a little larger than the bar (circle zoom),
// settles, then stretches into the glass bar with a bounce; the results box
// springs open under it. Closing sucks the bar back into the circle.
// Type to search apps, actions, Settings pages, folders and files at once,
// or pick a category:
//   Ctrl+1 Applications   Ctrl+2 Files   Ctrl+3 Actions   Ctrl+4 Clipboard
// A calculation shows its result first (Enter copies it). Accents don't
// matter. Empty search shows your most used apps and the categories.
// "Launchpad" (an action, or the dock's apps button) opens a full-screen
// app grid with a zoom animation.
//
// The glass, its sheen and rim, the shadow, the orb and the timings are the
// mod's own (DrawThemedShapeBody, DrawSiriWaveOrb, PillIntroScale, ...),
// drawn with cairo so the round shapes have no square shadow behind them.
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

import {fold, onKeyPress, vertical} from '../lib/util.js';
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

// The mod's layout (kSiriGap, kSiriPad) and intro split (kIntroCircle).
const GAP = 10;
const PAD = 14;
const INTRO_CIRCLE = 0.45;
const MARGIN = 26;           // room around the shapes for their shadow
const RING = 40;             // the chrome ring button

// ---- the mod's curves -------------------------------------------------
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = t => 1 - (1 - clamp(t)) ** 3;               // cubic ease-out
function backOut(t, c1) {                                  // BackOutK
    t = clamp(t);
    const c3 = c1 + 1, u = t - 1;
    return 1 + c3 * u * u * u + c1 * u * u;
}

function addBlur(actor, radius) {
    try {
        const blur = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND, brightness: 0.9});
        if ('radius' in blur)
            blur.radius = radius;
        else
            blur.sigma = radius / 2;
        actor.add_effect(blur);
    } catch (e) {
        // blur not available
    }
}

function roundRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

// A soft drop shadow drawn only outside the shape, so the glass stays clean
// (DrawThemeShadow: strength 0.18, spread 10, down 4).
function drawShadow(cr, W, H, x, y, w, h, r, strength = 0.18, spread = 12, dy = 4) {
    cr.save();
    cr.newPath();
    cr.rectangle(0, 0, W, H);
    roundRect(cr, x, y, w, h, r);
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    cr.clip();
    cr.setFillRule(Cairo.FillRule.WINDING);
    for (let i = spread; i >= 1; i--) {
        const k = 1 - i / (spread + 1);
        roundRect(cr, x - i, y - i + dy, w + 2 * i, h + 2 * i, r + i);
        cr.setSourceRGBA(0, 0, 0, strength * k * k * 0.32);
        cr.fill();
    }
    cr.restore();
}

// The Siri theme's glass (DrawThemedShapeBody, Theme::Siri): a dark smoky
// body that thins out downwards, a sheen on top, light bouncing back along
// the bottom, the glass's thickness inside the edge and a soft rim.
function drawSiriGlass(cr, x, y, w, h, r, transparency) {
    if (w < 1 || h < 1)
        return;
    const density = clamp((100 - transparency) / 20, 0, 2.5);
    cr.save();
    roundRect(cr, x, y, w, h, r);
    cr.clip();
    const body = new Cairo.LinearGradient(0, y, 0, y + h);
    body.addColorStopRGBA(0, 0.05, 0.05, 0.06, Math.min(1, 0.80 * density));
    body.addColorStopRGBA(0.55, 0.11, 0.11, 0.13, Math.min(1, 0.54 * density));
    body.addColorStopRGBA(1, 0.30, 0.29, 0.34, Math.min(1, 0.26 * density));
    cr.setSource(body);
    cr.paint();

    const sheenH = Math.min(h * 0.42, 34);
    const sheen = new Cairo.LinearGradient(0, y, 0, y + sheenH);
    sheen.addColorStopRGBA(0, 1, 1, 1, 0.18);
    sheen.addColorStopRGBA(0.45, 1, 1, 1, 0.05);
    sheen.addColorStopRGBA(1, 1, 1, 1, 0);
    cr.setSource(sheen);
    cr.rectangle(x, y, w, sheenH);
    cr.fill();

    const bounceH = Math.min(h * 0.30, 22);
    const bounce = new Cairo.LinearGradient(0, y + h - bounceH, 0, y + h);
    bounce.addColorStopRGBA(0, 0.85, 0.88, 1, 0);
    bounce.addColorStopRGBA(1, 0.85, 0.88, 1, 0.09);
    cr.setSource(bounce);
    cr.rectangle(x, y + h - bounceH, w, bounceH);
    cr.fill();

    const tw = 3.5, ti = tw / 2 + 1.2;
    roundRect(cr, x + ti, y + ti, w - 2 * ti, h - 2 * ti, Math.max(0, r - ti));
    cr.setLineWidth(tw);
    cr.setSourceRGBA(1, 1, 1, 0.09);
    cr.stroke();
    cr.restore();

    const rim = new Cairo.LinearGradient(0, y, 0, y + h);
    for (const [o, g, a] of [[0, 0.83, 0.44], [0.1, 0.25, 0.31], [0.25, 0.25, 0.38], [0.5, 0.13, 0.44],
        [0.75, 0.25, 0.56], [0.9, 0.25, 0.56], [1, 0.76, 0.44]])
        rim.addColorStopRGBA(o, g, g, g, a);
    roundRect(cr, x + 0.5, y + 0.5, w - 1, h - 1, Math.max(0, r - 0.5));
    cr.setLineWidth(1);
    cr.setSource(rim);
    cr.stroke();
}

// DrawSiriWaveOrb: colour blobs (blue, orange, cyan, pink, a white lens)
// drifting and breathing inside a dark sphere.
const BLOBS = [
    [0.05, 0.38, 0.95, 0.00, 0.30, 1.00, 0.42, 0.9, 0.5, 0.85],
    [1.00, 0.55, 0.22, -0.42, 0.04, 0.80, 0.34, 1.2, 0.0, 0.95],
    [0.38, 0.86, 1.00, 0.40, -0.06, 0.85, 0.38, 1.0, 2.0, 0.95],
    [1.00, 0.52, 0.91, 0.10, 0.14, 0.60, 0.28, 1.6, 4.0, 0.80],
    [1.00, 0.96, 0.99, 0.00, 0.18, 0.70, 0.26, 1.9, 1.0, 1.00],
];

function drawWaveOrb(cr, cx, cy, R, envelope, t) {
    if (R < 2 || envelope <= 0.001)
        return;
    cr.save();
    cr.arc(cx, cy, R, 0, 2 * Math.PI);
    cr.clip();
    cr.pushGroup();
    cr.setSourceRGBA(0.02, 0.02, 0.035, 1);
    cr.paint();
    cr.setOperator(Cairo.Operator.OVER);
    for (const [r, g, b, bx, by, brx, bry, speed, phase, alpha] of BLOBS) {
        const w = t * speed + phase;
        const px = cx + R * (bx + 0.14 * Math.sin(w * 1.3));
        const py = cy + R * (by + 0.10 * Math.sin(w * 1.7 + 1));
        const breathe = 1 + 0.12 * Math.sin(w * 2.1);
        const rx = R * brx * breathe, ry = R * bry * (2 - breathe);
        cr.save();
        cr.translate(px, py);
        cr.rotate(0.30 * Math.sin(w * 1.1));
        cr.scale(rx, ry);
        const grad = new Cairo.RadialGradient(0, 0, 0, 0, 0, 1);
        grad.addColorStopRGBA(0, r, g, b, alpha);
        grad.addColorStopRGBA(0.5, r, g, b, 0.55 * alpha);
        grad.addColorStopRGBA(1, r, g, b, 0);
        cr.setSource(grad);
        cr.arc(0, 0, 1, 0, 2 * Math.PI);
        cr.fill();
        cr.restore();
    }
    cr.popGroupToSource();
    cr.paintWithAlpha(envelope);
    cr.restore();
}

// The "glow" circle: four colours orbiting a soft luminous core.
function drawGlowOrb(cr, cx, cy, size, alpha, t) {
    if (size < 4 || alpha <= 0.001)
        return;
    const radius = size * 0.29;
    t *= 2.8;
    for (const [r, g, b, phase] of [[0.10, 0.55, 1, 0], [0.48, 0.20, 1, 1.57], [1, 0.20, 0.62, 3.14], [0.10, 0.88, 0.78, 4.71]]) {
        const a = t + phase, orbit = size * 0.13;
        const x = cx + Math.cos(a) * orbit, y = cy + Math.sin(a * 1.17) * orbit;
        const grad = new Cairo.RadialGradient(x, y, 0, x, y, radius);
        grad.addColorStopRGBA(0, r, g, b, 0.92 * alpha);
        grad.addColorStopRGBA(0.55, r, g, b, 0.52 * alpha);
        grad.addColorStopRGBA(1, r, g, b, 0);
        cr.setSource(grad);
        cr.arc(x, y, radius, 0, 2 * Math.PI);
        cr.fill();
    }
    cr.setSourceRGBA(0.88, 0.94, 1, 0.72 * alpha);
    cr.arc(cx, cy, size * 0.10, 0, 2 * Math.PI);
    cr.fill();
}

// DrawChromeRing: a polished metal ring with two light spots travelling
// round it (white, a touch of blue then amber at their rim).
function createChromeRing(size) {
    const area = new St.DrawingArea({width: size, height: size, reactive: false});
    area.connect('repaint', () => {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            const c = w / 2, cy = h / 2;
            const lw = 1.6, R = Math.min(w, h) / 2 - lw / 2 - 1.3;
            cr.setLineWidth(1);
            cr.setSourceRGBA(0, 0, 0, 0.22);
            cr.arc(c, cy, R + lw * 0.5, 0, 2 * Math.PI);
            cr.stroke();
            cr.setLineWidth(lw);
            cr.setSourceRGBA(1, 1, 1, 0.16);
            cr.arc(c, cy, R, 0, 2 * Math.PI);
            cr.stroke();
            const phase = (GLib.get_monotonic_time() / 1e6 * 0.42) % 1;
            const spot = Math.min(80, Math.max(9, 2 * Math.PI * R * 0.09));
            for (let k = 0; k < 2; k++) {
                const ang = (phase + 0.5 * k) * 2 * Math.PI - Math.PI / 2;
                const x = c + R * Math.cos(ang), y = cy + R * Math.sin(ang);
                const size2 = spot * (k ? 0.85 : 1), a = k ? 0.6 : 1;
                const g = new Cairo.RadialGradient(x, y, 0, x, y, size2);
                g.addColorStopRGBA(0, 1, 1, 1, a);
                g.addColorStopRGBA(0.30, 0.96, 0.98, 1, 0.85 * a);
                g.addColorStopRGBA(0.55, 0.62, 0.80, 1, 0.50 * a);
                g.addColorStopRGBA(0.78, 1, 0.86, 0.58, 0.22 * a);
                g.addColorStopRGBA(1, 1, 1, 1, 0);
                cr.setSource(g);
                cr.arc(c, cy, R, 0, 2 * Math.PI);
                cr.stroke();
            }
        } catch (e) {
            console.error(`LinHawk ring: ${e.message}`);
        }
        cr.$dispose();
    });
    const timeline = new Clutter.Timeline({actor: area, duration: 1000, repeat_count: -1});
    timeline.connect('new-frame', () => area.queue_repaint());
    area.connect('destroy', () => timeline.stop());
    timeline.start();
    return area;
}

// ---- Siri popup --------------------------------------------------------
const SiriPopup = GObject.registerClass({
    GTypeName: 'LinHawkSiriPopup',
}, class SiriPopup extends St.Widget {
    _init(owner, category) {
        super._init({reactive: true, can_focus: false});
        this._owner = owner;
        const s = this._settings = owner._settings;
        this._category = category ?? null;
        this._rows = [];
        this._selected = 0;
        this._closing = false;

        const m = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        this._monitor = m;
        this.set_position(m.x, m.y);
        this.set_size(m.width, m.height);

        // Settings (the mod's names in brackets).
        this._pillW = Math.min(s.get_int('siri-pill-width'), m.width - 40);
        this._pillH = s.get_int('siri-pill-height');
        this._panelW = Math.min(s.get_int('siri-panel-width'), m.width - 40);
        this._panelR = s.get_int('siri-corner-radius');
        this._transparency = s.get_int('siri-transparency');
        this._introMs = s.get_int('siri-intro-ms');
        this._outroMs = s.get_int('siri-outro-ms');
        this._zoom = 1 + s.get_int('siri-circle-zoom') / 100;                // CircleZoom
        this._bounce = s.get_int('siri-bounce') / 100 * 2.8;                  // PillBounce
        this._panelBounce = s.get_int('siri-panel-bounce') / 100 * 2.0;      // PanelBounce
        this._orbStyle = s.get_string('siri-orb-style');
        const overshoot = 1 + 0.2 * s.get_int('siri-bounce') / 100;
        this._topPad = Math.ceil(this._pillH * Math.max(0, this._zoom * overshoot - 1) / 2 + 2);   // SiriTopPad

        // The dimmed, blurred desktop behind; a click on it closes.
        this._backdrop = new St.Widget({reactive: true, width: m.width, height: m.height, opacity: 0,
            style: 'background-color: rgba(0, 0, 0, 0.12);'});
        if (s.get_boolean('siri-blur-background'))
            addBlur(this._backdrop, Math.round(s.get_int('siri-blur') * 0.6));
        this._backdrop.connect('button-release-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._backdrop);

        // Where things go (monitor coordinates).
        this._cx = Math.round(m.width / 2);
        this._pillTop = Math.round(m.height * 0.16);
        this._panelTop = this._pillTop + this._pillH + GAP;
        this._panelMaxH = Math.round(m.height * 0.58) + 2 * PAD;

        // One canvas draws the glass shapes, their shadows and the orb.
        const canvasW = Math.max(this._pillW, this._panelW) + 2 * MARGIN;
        const canvasH = this._topPad + this._pillH + GAP + this._panelMaxH * 1.2 + 2 * MARGIN;
        this._canvas = new St.DrawingArea({width: canvasW, height: Math.round(canvasH)});
        this._canvas.set_position(this._cx - Math.round(canvasW / 2), this._pillTop - this._topPad - MARGIN);
        this._canvas.connect('repaint', area => this._draw(area));
        this.add_child(this._canvas);

        // The bar's content.
        const fontPx = Math.round(clamp(this._pillH * 0.24, 15, 30));
        this._pill = new St.BoxLayout({
            style_class: 'linhawk-siri-pill',
            reactive: true,
            width: this._pillW,
            height: this._pillH,
            opacity: 0,
            style: `padding: 0 ${Math.round(this._pillH * 0.2)}px 0 ${Math.round(this._pillH * 0.26)}px;`,
        });
        this._pill.set_position(this._cx - Math.round(this._pillW / 2), this._pillTop);
        this._searchIcon = new St.Icon({
            icon_name: 'edit-find-symbolic',
            icon_size: Math.round(fontPx * 0.95),
            style_class: 'linhawk-siri-search-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pill.add_child(this._searchIcon);
        this._chip = new St.Label({style_class: 'linhawk-siri-chip', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._pill.add_child(this._chip);
        this._entry = new St.Entry({
            style_class: 'linhawk-siri-entry',
            hint_text: 'Search',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            style: `font-size: ${fontPx}px;`,
        });
        this._pill.add_child(this._entry);
        const ringBox = new St.Widget({layout_manager: new Clutter.BinLayout(), width: RING, height: RING});
        ringBox.add_child(new St.Icon({
            icon_name: 'view-more-horizontal-symbolic', icon_size: 18,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        }));
        if (s.get_boolean('siri-chrome-ring'))
            ringBox.add_child(createChromeRing(RING));
        this._moreButton = new St.Button({
            style_class: 'linhawk-siri-more',
            child: ringBox,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._moreButton.connect('clicked', () => {
            this._category = null;
            this._entry.text = '';
            this._refresh();
        });
        this._pill.add_child(this._moreButton);
        this.add_child(this._pill);

        // The results box's content (its glass is drawn on the canvas).
        this._panel = new St.BoxLayout({
            style_class: 'linhawk-siri-panel',
            ...vertical(),
            reactive: true,
            width: this._panelW,
            opacity: 0,
        });
        this._panel.set_position(this._cx - Math.round(this._panelW / 2), this._panelTop);
        this._scroll = new St.ScrollView({
            style_class: 'linhawk-siri-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            style: `max-height: ${Math.round(m.height * 0.58)}px;`,
        });
        this._list = new St.BoxLayout({...vertical(), style_class: 'linhawk-siri-list'});
        if (this._scroll.set_child)
            this._scroll.set_child(this._list);
        else
            this._scroll.add_actor(this._list);
        this._panel.add_child(this._scroll);
        this.add_child(this._panel);
        this._panel.connect('notify::height', () => this._animate());

        // Animation state: the bar's intro (0 = a dot, 1 = open) and the
        // results box (0 = closed, 1 = open), as in the mod.
        this._intro = this._introMs > 0 ? 0 : 1;
        this._expand = 0;
        this._panelShown = 0;
        this._timeline = new Clutter.Timeline({actor: this, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._frame());

        this._entry.clutter_text.connect('text-changed', () => this._queueRefresh());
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
        try {
            this._entry.grab_key_focus();
            this._refresh();
            this._backdrop.ease({
                opacity: 255, duration: Math.round(Math.max(120, this._introMs * 0.6)),
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._openedAt = GLib.get_monotonic_time();
            this._animate();
        } catch (e) {
            if (this._grab) {
                Main.popModal(this._grab);
                this._grab = null;
            }
            throw e;
        }
        // Safety net: if the animation clock never ticks, show the bar and
        // the results anyway.
        this._safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(200, this._introMs * 2.5), () => {
            this._safetyId = 0;
            if (!this._closing && this._pill.opacity < 255)
                this._settle();
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    _settle() {
        this._intro = 1;
        this._expand = 1;
        this._panelShown = this._panel.height;
        this._pill.opacity = 255;
        this._panel.opacity = 255;
        this._panel.translation_y = 0;
        this._backdrop.opacity = 255;
        this._canvas.queue_repaint();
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
        this._backdrop.ease({
            opacity: 0, duration: Math.max(100, this._outroMs),
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
        this._closedAt = GLib.get_monotonic_time();
        this._closeFrom = {intro: this._intro, expand: this._expand};
        if (this._outroMs <= 0) {
            this.destroy();
            return;
        }
        this._animate();
        // Safety net: gone even if the animation clock stops.
        if (this._safetyId)
            GLib.source_remove(this._safetyId);
        this._safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._outroMs + 400, () => {
            this._safetyId = 0;
            this.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onDestroy() {
        this._timeline?.stop();
        this._timeline = null;
        if (this._safetyId)
            GLib.source_remove(this._safetyId);
        this._safetyId = 0;
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this._owner._popupClosed(this);
    }

    // ---- animation ----------------------------------------------------
    _animate() {
        if (this._timeline && !this._timeline.is_playing()) {
            this._lastFrame = GLib.get_monotonic_time();
            this._timeline.start();
        }
    }

    _frame() {
        try {
            this._step();
        } catch (e) {
            // Never leave Siri stuck half open: jump to the end state.
            console.error(`LinHawk Siri animation: ${e.message}\n${e.stack}`);
            this._timeline?.stop();
            if (this._closing)
                this.destroy();
            else
                this._settle();
        }
    }

    _step() {
        const now = GLib.get_monotonic_time();
        const dt = Math.min(0.05, (now - (this._lastFrame ?? now)) / 1e6);
        this._lastFrame = now;
        let settled;
        if (this._closing) {
            // The box folds away first, then the bar is sucked into the
            // circle and gone.
            const t = (now - this._closedAt) / 1000 / this._outroMs;
            this._expand = this._closeFrom.expand * (1 - clamp(t / 0.6));
            this._intro = this._closeFrom.intro * (1 - clamp(t));
            if (t >= 1) {
                this.destroy();
                return;
            }
            settled = false;
        } else {
            const ms = (now - this._openedAt) / 1000;
            this._intro = this._introMs > 0 ? clamp(ms / this._introMs) : 1;
            // The box starts once the bar is nearly stretched.
            const start = this._introMs * 0.55, length = Math.max(1, this._introMs * 0.9);
            this._expand = clamp((ms - start) / length);
            settled = this._intro >= 1 && this._expand >= 1;
        }

        // The box glides to the height of its content.
        const target = this._panel.height;
        if (!this._panelShown)
            this._panelShown = target;
        this._panelShown += (target - this._panelShown) * (1 - Math.exp(-dt * 16));
        if (Math.abs(target - this._panelShown) > 0.5)
            settled = false;
        else
            this._panelShown = target;
        // The orb keeps moving while it shows.
        if (this._intro < INTRO_CIRCLE && this._orbStyle !== 'none')
            settled = false;

        const content = clamp((this._intro - 0.75) / 0.25);         // PillContentAlpha
        this._pill.opacity = Math.round(255 * content);
        const panelContent = clamp((this._expand - 0.55) / 0.45);  // SiriContentAlpha
        this._panel.opacity = Math.round(255 * panelContent);
        this._panel.translation_y = Math.round((1 - panelContent) * -8);
        this._canvas.queue_repaint();
        if (settled)
            this._timeline.stop();
    }

    // The bar's shape now (ComputeSiriLayout with PillIntroScale/Width).
    _pillRect() {
        const p = this._intro, H = this._pillH;
        const t = clamp(p / INTRO_CIRCLE);
        let scale;
        if (this._closing)
            scale = 0.12 + 0.88 * t * t;
        else if (t < 0.6)
            scale = 0.5 + (this._zoom - 0.5) * backOut(t / 0.6, this._bounce);
        else
            scale = lerp(this._zoom, 1, ease((t - 0.6) / 0.4));
        const wt = (p - INTRO_CIRCLE) / (1 - INTRO_CIRCLE);
        const stretch = this._closing ? ease(wt) : (wt <= 0 ? 0 : backOut(wt, this._bounce));
        const d = H * scale;
        const w = Math.max(d, d + (this._pillW - H) * stretch);
        return {w, h: d, alpha: ease(p / INTRO_CIRCLE)};
    }

    _draw(area) {
        const cr = area.get_context();
        try {
            const [W, Hc] = area.get_surface_size();
            const cx = W / 2;
            const pillCy = MARGIN + this._topPad + this._pillH / 2;

            // The results box: grows out of the bar, its corners turning
            // from the bar's round ends to the box's radius, with a bounce.
            const ex = backOut(this._expand, this._panelBounce);
            if (ex > 0.001 && this._panelShown > 1) {
                const top = pillCy + this._pillH / 2 + GAP;
                const w = lerp(this._pillW, this._panelW, clamp(ex));
                const h = Math.max(1, this._panelShown * ex);
                const r = Math.min(lerp(this._pillH / 2, this._panelR, clamp(ex)), h / 2, w / 2);
                const x = cx - w / 2;
                cr.pushGroup();
                drawShadow(cr, W, Hc, x, top, w, h, r);
                drawSiriGlass(cr, x, top, w, h, r, this._transparency);
                cr.popGroupToSource();
                cr.paintWithAlpha(Math.min(1, this._expand * 4));
            }

            // The bar (or the circle it starts as).
            const pill = this._pillRect();
            if (pill.alpha > 0.001 && pill.w > 1) {
                const x = cx - pill.w / 2, y = pillCy - pill.h / 2;
                cr.pushGroup();
                drawShadow(cr, W, Hc, x, y, pill.w, pill.h, pill.h / 2);
                drawSiriGlass(cr, x, y, pill.w, pill.h, pill.h / 2, this._transparency);
                cr.popGroupToSource();
                cr.paintWithAlpha(pill.alpha);
            }

            // The orb inside the circle, gone as the bar stretches.
            if (this._intro < INTRO_CIRCLE && this._intro > 0.001) {
                const envelope = 1 - ease(this._intro / INTRO_CIRCLE);
                const t = GLib.get_monotonic_time() / 1e6;
                if (this._orbStyle === 'wave')
                    drawWaveOrb(cr, cx, pillCy, Math.min(pill.w, pill.h) / 2, envelope, t);
                else if (this._orbStyle === 'glow')
                    drawGlowOrb(cr, cx, pillCy, Math.min(pill.w, pill.h), envelope * 0.72, t);
            }
        } catch (e) {
            console.error(`LinHawk Siri: ${e.message}`);
        }
        cr.$dispose();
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
        this._searchIcon.icon_name = cat ? cat.icon : 'edit-find-symbolic';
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
                const box = new St.BoxLayout({...vertical()});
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
        const text = new St.BoxLayout({...vertical(), x_expand: true, y_align: Clutter.ActorAlign.CENTER});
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

        this._content = new St.BoxLayout({...vertical(), width: Math.round(m.width * 0.8), height: Math.round(m.height * 0.82)});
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
            const box = new St.BoxLayout({...vertical(), width: size + 44});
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
            // Take the Super key over from the Activities overview and from
            // every other handler (Ubuntu Dock / Dash to Dock connect their
            // own): block them all, then connect ours.
            this._blockedAll = 0;
            try {
                this._blockedAll = GObject.signal_handlers_block_matched(global.display,
                    {signalId: 'overlay-key'});
            } catch (e) {
                const id = GObject.signal_handler_find(global.display, {signalId: 'overlay-key'});
                if (id) {
                    GObject.signal_handler_block(global.display, id);
                    this._blockedIds = [id];
                }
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
        if (this._blockedAll)
            GObject.signal_handlers_unblock_matched(global.display, {signalId: 'overlay-key'});
        this._blockedAll = 0;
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
        // A popup still fading out does not block a new one.
        if (this._popup?._closing) {
            this._popup.destroy();
            this._popup = null;
        }
        if (this._popup || this._launchpad) {
            this._popup?.close();
            this._launchpad?.close();
            return;
        }
        // An overview that is still sliding in was opened by another handler
        // of this same key press (a dock connected after us): Siri wins.
        if (Main.overview.visible && !Main.overview.animationInProgress) {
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
        let popup = null;
        try {
            popup = new SiriPopup(this, category);
            this._popup = popup;
            if (!popup.open()) {
                this._popup = null;
                Main.notify('LinHawk Siri', 'Siri could not take the keyboard (another window or menu has it). Try again.');
            }
        } catch (e) {
            console.error(`LinHawk Siri: ${e.message}\n${e.stack}`);
            Main.notifyError('LinHawk: Siri could not open', `${e.message}\n${(e.stack ?? '').split('\n')[0]}`);
            try {
                popup?.destroy();
            } catch (e2) {
                // half built
            }
            this._popup = null;
        }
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
