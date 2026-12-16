// SPDX-License-Identifier: GPL-3.0-or-later
//
// Genie animation engine (port of the Windhawk mod "macOS Minimize
// Animation"). A Clutter.DeformEffect warps the window mesh: the side facing
// the target necks down to the target's width along an S-curve, then the
// window pours into the target rectangle.
//
// If DeformEffect cannot be used, a scale + translate + fade animation is
// used instead, so windows always animate.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {expandPaintVolumeToStage} from './paintVolume.js';

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const lerp = (a, b, t) => a + (b - a) * t;

let _genieClass;

function genieEffectClass() {
    if (_genieClass !== undefined)
        return _genieClass;
    try {
        _genieClass = GObject.registerClass({
            GTypeName: 'LinHawkGenieEffect',
        }, class LinHawkGenieEffect extends Clutter.DeformEffect {
            _init() {
                super._init();
                this.progress = 0;
                this.direction = 'down';
                // Target in actor-local coordinates.
                this.targetLocal = {x0: 0, x1: 0, y0: 0, y1: 0};
            }

            setup(actor, targetStage, direction) {
                this.direction = direction;
                const [ax, ay] = actor.get_transformed_position();
                this.targetLocal = {
                    x0: targetStage.x - ax,
                    x1: targetStage.x + targetStage.width - ax,
                    y0: targetStage.y - ay,
                    y1: targetStage.y + targetStage.height - ay,
                };
                const vertical = direction === 'up' || direction === 'down';
                this.set_n_tiles(vertical ? 6 : 48, vertical ? 48 : 6);
            }

            vfunc_deform_vertex(width, height, v) {
                const d = this.direction;
                const vertical = d === 'up' || d === 'down';
                const flip = d === 'up' || d === 'left';
                const L = vertical ? height : width;      // length along the flow
                const A = vertical ? width : height;      // length across it
                const t = this.targetLocal;

                // Target in the canonical frame where the flow goes to +along.
                let a0, a1, c0, c1;
                if (vertical) {
                    [c0, c1] = [t.x0, t.x1];
                    [a0, a1] = flip ? [L - t.y1, L - t.y0] : [t.y0, t.y1];
                } else {
                    [c0, c1] = [t.y0, t.y1];
                    [a0, a1] = flip ? [L - t.x1, L - t.x0] : [t.x0, t.x1];
                }
                a0 = Math.max(a0, 1);
                a1 = Math.max(a1, a0 + 1);

                let along = vertical ? v.y : v.x;
                const across = vertical ? v.x : v.y;
                if (flip)
                    along = L - along;

                const p = this.progress;
                // Phase 1: the window bends towards the target.
                // Phase 2 (overlapping): it slides and pours into it.
                const bend = clamp(p / 0.4, 0, 1);
                const pour = clamp((p - 0.2) / 0.8, 0, 1);
                const pourEased = pour * pour * (3 - 2 * pour);

                let newAlong = along + pourEased * a1;
                newAlong = Math.min(newAlong, a1);

                let squeeze;
                if (newAlong >= a0) {
                    squeeze = 1;
                } else {
                    const rel = clamp(newAlong / a0, 0, 1);
                    squeeze = bend * (1 - Math.cos(Math.PI * rel)) / 2;
                    // Rows already pulled down follow the funnel fully.
                    squeeze = Math.max(squeeze, pourEased * rel);
                }
                const left = lerp(0, c0, squeeze);
                const right = lerp(A, c1, squeeze);
                const newAcross = left + (across / A) * (right - left);

                if (flip)
                    newAlong = L - newAlong;
                if (vertical) {
                    v.x = newAcross;
                    v.y = newAlong;
                } else {
                    v.x = newAlong;
                    v.y = newAcross;
                }
            }

            vfunc_modify_paint_volume(volume) {
                return expandPaintVolumeToStage(this.get_actor(), volume);
            }
        });
    } catch (e) {
        console.warn(`LinHawk: genie mesh effect unavailable, using fallback: ${e.message}`);
        _genieClass = null;
    }
    return _genieClass;
}

/**
 * Picks the flow direction from the window towards the target rectangle.
 *
 * @param {object} win window rect {x, y, width, height} (stage)
 * @param {object} target target rect (stage)
 * @returns {string} up | down | left | right
 */
export function directionTowards(win, target) {
    const wcx = win.x + win.width / 2;
    const wcy = win.y + win.height / 2;
    const tcx = target.x + target.width / 2;
    const tcy = target.y + target.height / 2;
    if (tcy >= win.y + win.height)
        return 'down';
    if (tcy <= win.y)
        return 'up';
    return Math.abs(tcx - wcx) > Math.abs(tcy - wcy) && tcx > wcx ? 'right'
        : Math.abs(tcx - wcx) > Math.abs(tcy - wcy) ? 'left'
            : tcy > wcy ? 'down' : 'up';
}

/**
 * Runs a genie on a window actor.
 *
 * @param {Clutter.Actor} actor the window actor
 * @param {object} params
 * @param {object} params.target stage rect to pour into / come out of
 * @param {string} [params.direction] up/down/left/right (default: towards target)
 * @param {number} params.duration ms
 * @param {boolean} [params.reverse] true = come out of the target (restore/open)
 * @param {Function} params.onComplete called once, when done or stopped
 * @returns {{finish: Function}} call finish() to jump to the end
 */
export function runGenie(actor, {target, direction, duration, reverse = false, onComplete}) {
    const [ax, ay] = actor.get_transformed_position();
    const winRect = {x: ax, y: ay, width: actor.width, height: actor.height};
    const dir = direction ?? directionTowards(winRect, target);
    const Effect = genieEffectClass();

    let done = false;
    let timeline = null;
    let effect = null;

    const cleanup = () => {
        if (done)
            return;
        done = true;
        if (timeline) {
            timeline.stop();
            timeline = null;
        }
        if (effect) {
            actor.remove_effect(effect);
            effect = null;
        }
        actor.remove_transition?.('linhawk-genie');
        actor.set_scale(1, 1);
        actor.set_translation(0, 0, 0);
        actor.set_pivot_point(0, 0);
        actor.opacity = 255;
        onComplete?.();
    };

    if (Effect) {
        try {
            effect = new Effect();
            effect.setup(actor, target, dir);
            effect.progress = reverse ? 1 : 0;
            actor.add_effect_with_name('linhawk-genie', effect);

            timeline = new Clutter.Timeline({actor, duration});
            timeline.connect('new-frame', () => {
                if (!effect)
                    return;
                const raw = timeline.get_progress();
                const t = reverse ? 1 - raw : raw;
                effect.progress = t;
                // Fade only in the very last part, when the window is a sliver.
                actor.opacity = Math.round(255 * (1 - clamp((t - 0.85) / 0.15, 0, 1)));
                effect.invalidate();
            });
            timeline.connect('completed', cleanup);
            timeline.start();
            return {finish: cleanup};
        } catch (e) {
            console.warn(`LinHawk: genie failed, using fallback: ${e.message}`);
            if (effect) {
                actor.remove_effect(effect);
                effect = null;
            }
            timeline = null;
        }
    }

    // Fallback: shrink into / grow out of the target.
    const sx = Math.max(target.width / Math.max(actor.width, 1), 0.02);
    const sy = Math.max(target.height / Math.max(actor.height, 1), 0.02);
    const tx = target.x + target.width / 2 - (ax + actor.width / 2);
    const ty = target.y + target.height / 2 - (ay + actor.height / 2);
    actor.set_pivot_point(0.5, 0.5);
    const collapsed = {scale_x: sx, scale_y: sy, translation_x: tx, translation_y: ty, opacity: 0};
    const open = {scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, opacity: 255};
    if (reverse) {
        actor.set_scale(sx, sy);
        actor.set_translation(tx, ty, 0);
        actor.opacity = 0;
    }
    actor.ease({
        ...(reverse ? open : collapsed),
        duration,
        mode: reverse ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_IN_QUAD,
        onStopped: cleanup,
    });
    return {
        finish: () => {
            actor.remove_all_transitions();
            cleanup();
        },
    };
}

