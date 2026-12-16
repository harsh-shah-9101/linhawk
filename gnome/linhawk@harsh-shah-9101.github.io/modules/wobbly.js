// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of the Windhawk mod "Wobbly Windows" (itself the Compiz / KDE effect).
//
// A grid of masses joined by springs covers the window. While the window is
// dragged the node under the pointer is pinned to it and the others lag
// behind, pulled by their neighbours; after release the grid swings back
// and settles. The grid's displacement warps the window mesh through a
// Clutter.DeformEffect.
//
// Physics constants follow KDE's presets (stiffness, drag, move factor);
// the default is the "High" preset: 3 / 92 / 20.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import {expandPaintVolumeToStage} from '../lib/paintVolume.js';

const GRID = 4;           // nodes per side
const STEP_MS = 1000 / 60;

let _wobblyClass;

function wobblyEffectClass() {
    if (_wobblyClass !== undefined)
        return _wobblyClass;
    try {
        _wobblyClass = GObject.registerClass({
            GTypeName: 'LinHawkWobblyEffect',
        }, class LinHawkWobblyEffect extends Clutter.DeformEffect {
            _init() {
                super._init();
                // Displacement of each node, row-major, in pixels.
                this.dx = new Float64Array(GRID * GRID);
                this.dy = new Float64Array(GRID * GRID);
                this.set_n_tiles(16, 16);
            }

            vfunc_deform_vertex(width, height, v) {
                const gx = Math.min(Math.max(v.x / Math.max(width, 1), 0), 1) * (GRID - 1);
                const gy = Math.min(Math.max(v.y / Math.max(height, 1), 0), 1) * (GRID - 1);
                const x0 = Math.min(Math.floor(gx), GRID - 2);
                const y0 = Math.min(Math.floor(gy), GRID - 2);
                const fx = gx - x0;
                const fy = gy - y0;
                const i00 = y0 * GRID + x0;
                const i10 = i00 + 1;
                const i01 = i00 + GRID;
                const i11 = i01 + 1;
                // Smooth (cubic) weights give rounder bends than linear ones.
                const sx = fx * fx * (3 - 2 * fx);
                const sy = fy * fy * (3 - 2 * fy);
                const w00 = (1 - sx) * (1 - sy);
                const w10 = sx * (1 - sy);
                const w01 = (1 - sx) * sy;
                const w11 = sx * sy;
                v.x += this.dx[i00] * w00 + this.dx[i10] * w10 + this.dx[i01] * w01 + this.dx[i11] * w11;
                v.y += this.dy[i00] * w00 + this.dy[i10] * w10 + this.dy[i01] * w01 + this.dy[i11] * w11;
            }

            vfunc_modify_paint_volume(volume) {
                return expandPaintVolumeToStage(this.get_actor(), volume);
            }
        });
    } catch (e) {
        console.warn(`LinHawk: wobbly windows unavailable on this GNOME version: ${e.message}`);
        _wobblyClass = null;
    }
    return _wobblyClass;
}

class WobblyWindow {
    constructor(actor, params, onSettled) {
        this._actor = actor;
        this._params = params;
        this._onSettled = onSettled;
        this._grabbed = false;
        this._anchor = -1;
        this._vx = new Float64Array(GRID * GRID);
        this._vy = new Float64Array(GRID * GRID);
        this._lastX = actor.x;
        this._lastY = actor.y;
        this._accumulator = 0;

        const Effect = wobblyEffectClass();
        this._effect = new Effect();
        actor.add_effect_with_name('linhawk-wobbly', this._effect);

        this._timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._frame());
        this._lastTime = GLib.get_monotonic_time() / 1000;
        this._timeline.start();
        this._destroyId = actor.connect('destroy', () => this.destroy(false));
    }

    grab(pointerX, pointerY) {
        this._grabbed = true;
        const [ax, ay] = this._actor.get_transformed_position();
        const lx = (pointerX - ax) / Math.max(this._actor.width, 1);
        const ly = (pointerY - ay) / Math.max(this._actor.height, 1);
        const col = Math.round(Math.min(Math.max(lx, 0), 1) * (GRID - 1));
        const row = Math.round(Math.min(Math.max(ly, 0), 1) * (GRID - 1));
        this._anchor = row * GRID + col;
    }

    release() {
        this._grabbed = false;
        this._anchor = -1;
    }

    _frame() {
        if (!this._effect)
            return;
        const now = GLib.get_monotonic_time() / 1000;
        this._accumulator += Math.min(now - this._lastTime, 100);
        this._lastTime = now;

        const a = this._actor;
        // Window motion since the last frame: the masses stay where they
        // were (they lag), except the pinned one.
        const mx = a.x - this._lastX;
        const my = a.y - this._lastY;
        this._lastX = a.x;
        this._lastY = a.y;

        const e = this._effect;
        const lag = this._params.moveFactor;
        if (mx !== 0 || my !== 0) {
            for (let i = 0; i < GRID * GRID; i++) {
                if (i === this._anchor)
                    continue;
                e.dx[i] -= mx * lag;
                e.dy[i] -= my * lag;
            }
        }

        let energy = 0;
        while (this._accumulator >= STEP_MS) {
            this._accumulator -= STEP_MS;
            energy = this._step();
        }

        e.invalidate();
        if (!this._grabbed && energy < 0.02)
            this.destroy(true);
    }

    // One physics step; returns the remaining motion.
    _step() {
        const e = this._effect;
        const k = this._params.stiffness;
        const drag = this._params.drag;
        let energy = 0;
        for (let row = 0; row < GRID; row++) {
            for (let col = 0; col < GRID; col++) {
                const i = row * GRID + col;
                if (i === this._anchor) {
                    e.dx[i] = 0;
                    e.dy[i] = 0;
                    this._vx[i] = 0;
                    this._vy[i] = 0;
                    continue;
                }
                // Springs to the four neighbours (relative displacement),
                // plus a weak one to the rest shape so the grid always
                // returns home once released.
                let fx = -e.dx[i] * k * (this._grabbed ? 0.15 : 0.6);
                let fy = -e.dy[i] * k * (this._grabbed ? 0.15 : 0.6);
                const neighbours = [
                    col > 0 ? i - 1 : -1, col < GRID - 1 ? i + 1 : -1,
                    row > 0 ? i - GRID : -1, row < GRID - 1 ? i + GRID : -1,
                ];
                for (const j of neighbours) {
                    if (j < 0)
                        continue;
                    fx += (e.dx[j] - e.dx[i]) * k;
                    fy += (e.dy[j] - e.dy[i]) * k;
                }
                this._vx[i] = (this._vx[i] + fx) * drag;
                this._vy[i] = (this._vy[i] + fy) * drag;
                energy += Math.abs(this._vx[i]) + Math.abs(this._vy[i]) +
                    (Math.abs(e.dx[i]) + Math.abs(e.dy[i])) * 0.05;
            }
        }
        for (let i = 0; i < GRID * GRID; i++) {
            if (i === this._anchor)
                continue;
            e.dx[i] += this._vx[i];
            e.dy[i] += this._vy[i];
            // Keep extreme drags sane.
            e.dx[i] = Math.max(-260, Math.min(260, e.dx[i]));
            e.dy[i] = Math.max(-260, Math.min(260, e.dy[i]));
        }
        return energy;
    }

    destroy(notify = true) {
        if (!this._effect)
            return;
        this._timeline?.stop();
        this._timeline = null;
        if (this._destroyId) {
            this._actor.disconnect(this._destroyId);
            this._destroyId = 0;
        }
        try {
            this._actor.remove_effect(this._effect);
        } catch (e) {
            // actor already gone
        }
        this._effect = null;
        if (notify)
            this._onSettled?.(this);
    }
}

export class Wobbly {
    constructor(settings) {
        this._settings = settings;
        this._windows = new Map(); // actor -> WobblyWindow
        this._ids = [];
    }

    _params() {
        const s = this._settings;
        return {
            // KDE values are percentages; these give the same feel per
            // 60 Hz step with neighbour coupling.
            stiffness: Math.min(0.35, s.get_int('wobbly-stiffness') / 100 * 4),
            drag: Math.min(0.985, s.get_int('wobbly-drag') / 100),
            moveFactor: Math.min(1, 0.4 + s.get_int('wobbly-move-factor') / 25 * 0.6),
        };
    }

    _isMove(op) {
        const names = ['MOVING', 'KEYBOARD_MOVING', 'MOVING_UNCONSTRAINED'];
        return names.some(n => Meta.GrabOp[n] !== undefined && op === Meta.GrabOp[n]);
    }

    enable() {
        if (!wobblyEffectClass())
            return;
        this._ids.push(global.display.connect('grab-op-begin', (_d, window, op) => {
            if (!window || !this._isMove(op))
                return;
            if (window.get_window_type() !== Meta.WindowType.NORMAL)
                return;
            // No wobble for maximized / tiled windows being dragged out:
            // GNOME restores them first, which is a jump, not a motion.
            const actor = window.get_compositor_private();
            if (!actor)
                return;
            let ww = this._windows.get(actor);
            if (!ww) {
                ww = new WobblyWindow(actor, this._params(), w => {
                    for (const [a, v] of this._windows) {
                        if (v === w)
                            this._windows.delete(a);
                    }
                });
                this._windows.set(actor, ww);
            }
            const [px, py] = global.get_pointer();
            ww.grab(px, py);
        }));
        this._ids.push(global.display.connect('grab-op-end', (_d, window) => {
            const actor = window?.get_compositor_private();
            this._windows.get(actor)?.release();
        }));
    }

    disable() {
        this._ids.forEach(id => global.display.disconnect(id));
        this._ids = [];
        for (const ww of [...this._windows.values()])
            ww.destroy(false);
        this._windows.clear();
    }
}
