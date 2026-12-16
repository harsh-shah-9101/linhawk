// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Mac Magnifying Cursor": shake the mouse and the pointer grows
// (up to 400 %) so you can find it, then shrinks back when you stop.
// A shake is fast movement (above the threshold, 2500 px/s by default)
// with at least two quick changes of direction.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getPointerWatcher} from 'resource:///org/gnome/shell/ui/pointerWatcher.js';

const WINDOW_US = 350000;   // look at the last 350 ms of movement
const HOLD_MS = 450;        // stay big this long after the last shake

function cursorTracker() {
    if (global.backend?.get_cursor_tracker)
        return global.backend.get_cursor_tracker();
    return Meta.CursorTracker.get_for_display(global.display);
}

// Classic arrow, in a 0..1 box (tip at 0, 0).
const ARROW = [[0, 0], [0, 0.86], [0.22, 0.66], [0.36, 0.98], [0.5, 0.92], [0.36, 0.61], [0.64, 0.61]];

export class ShakeCursor {
    constructor(settings) {
        this._settings = settings;
        this._samples = [];
        this._big = false;
        this._hiddenReal = false;
    }

    enable() {
        this._maxScale = this._settings.get_int('shake-max-scale') / 100;
        this._threshold = this._settings.get_int('shake-threshold');
        let size = 24;
        try {
            size = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_int('cursor-size') || 24;
        } catch (e) {
            // keep 24
        }
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._baseSize = size * scale;
        this._fullSize = Math.round(this._baseSize * this._maxScale);
        this._tracker = cursorTracker();
        this._watch = getPointerWatcher().addWatch(16, (x, y) => this._onMove(x, y));
    }

    disable() {
        this._watch?.remove();
        this._watch = null;
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
        this._showReal();
        this._cursor?.destroy();
        this._cursor = null;
        this._samples = [];
    }

    _onMove(x, y) {
        const now = GLib.get_monotonic_time();
        this._samples.push([now, x, y]);
        while (this._samples.length && now - this._samples[0][0] > WINDOW_US)
            this._samples.shift();

        if (this._cursor?.visible)
            this._cursor.set_position(Math.round(x), Math.round(y));

        if (this._isShake(now))
            this._grow(x, y);
    }

    _isShake(now) {
        const s = this._samples;
        if (s.length < 5)
            return false;
        let distance = 0;
        let reversals = 0;
        let lastDir = 0;
        let runStart = s[0][1];
        for (let i = 1; i < s.length; i++) {
            const dx = s[i][1] - s[i - 1][1];
            const dy = s[i][2] - s[i - 1][2];
            distance += Math.hypot(dx, dy);
            const dir = Math.sign(dx);
            if (dir !== 0 && dir !== lastDir) {
                // Count a reversal only after a real stroke, not jitter.
                if (lastDir !== 0 && Math.abs(s[i - 1][1] - runStart) > 30)
                    reversals++;
                runStart = s[i - 1][1];
                lastDir = dir;
            }
        }
        const seconds = Math.max((now - s[0][0]) / 1e6, 0.05);
        return distance / seconds > this._threshold && reversals >= 2;
    }

    _ensureCursor() {
        if (this._cursor)
            return;
        const full = this._fullSize;
        const area = new St.DrawingArea({reactive: false, width: full, height: full, visible: false});
        area.connect('repaint', () => {
            const cr = area.get_context();
            try {
                const [w] = area.get_surface_size();
                const k = w * 0.92;
                const o = w * 0.04;
                cr.translate(o, o);
                cr.moveTo(ARROW[0][0] * k, ARROW[0][1] * k);
                for (const [px, py] of ARROW.slice(1))
                    cr.lineTo(px * k, py * k);
                cr.closePath();
                cr.setLineJoin(Cairo.LineJoin.ROUND);
                cr.setSourceRGBA(0, 0, 0, 1);
                cr.fillPreserve();
                cr.setSourceRGBA(1, 1, 1, 1);
                cr.setLineWidth(Math.max(w * 0.045, 1.5));
                cr.stroke();
            } catch (e) {
                console.error(`LinHawk cursor: ${e.message}`);
            }
            cr.$dispose();
        });
        area.set_pivot_point(0, 0);
        Main.uiGroup.add_child(area);
        this._cursor = area;
    }

    _grow(x, y) {
        this._ensureCursor();
        const c = this._cursor;
        Main.uiGroup.set_child_above_sibling(c, null);
        const offset = -this._fullSize * 0.04;
        c.translation_x = offset;
        c.translation_y = offset;
        if (!this._big) {
            this._big = true;
            c.set_position(Math.round(x), Math.round(y));
            const start = this._baseSize / this._fullSize;
            if (!c.visible) {
                c.set_scale(start, start);
                c.visible = true;
            }
            this._hideReal();
            c.remove_all_transitions();
            c.ease({scale_x: 1, scale_y: 1, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
            this._holdId = 0;
            this._shrink();
            return GLib.SOURCE_REMOVE;
        });
    }

    _shrink() {
        const c = this._cursor;
        if (!c)
            return;
        this._big = false;
        const end = this._baseSize / this._fullSize;
        c.ease({
            scale_x: end, scale_y: end, duration: 280,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
            onComplete: () => {
                if (this._big || !this._cursor)
                    return;
                this._cursor.visible = false;
                this._showReal();
            },
        });
    }

    _hideReal() {
        if (this._hiddenReal || !this._tracker)
            return;
        try {
            if (this._tracker.inhibit_cursor_visibility)
                this._tracker.inhibit_cursor_visibility();
            else
                this._tracker.set_pointer_visible(false);
            this._hiddenReal = true;
        } catch (e) {
            console.error(`LinHawk cursor: cannot hide pointer: ${e.message}`);
        }
    }

    _showReal() {
        if (!this._hiddenReal || !this._tracker)
            return;
        this._hiddenReal = false;
        try {
            if (this._tracker.uninhibit_cursor_visibility)
                this._tracker.uninhibit_cursor_visibility();
            else
                this._tracker.set_pointer_visible(true);
        } catch (e) {
            console.error(`LinHawk cursor: cannot restore pointer: ${e.message}`);
        }
    }
}
