// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Monitor Rounded Edges": rounds every monitor's corners (10 px,
// black) and draws a 1 px hairline (#33FFFFFF) around the screen, like a
// MacBook display. Hidden on fullscreen monitors; never takes input.

import Cairo from 'cairo';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {addChrome, cssColor, parseColor, removeChrome} from '../lib/util.js';

// Corner outline as a path from (0, s) to (s, 0), bulging towards (0, 0).
function cornerPath(cr, s, inset, squircle, join) {
    const r = s - inset;
    if (!squircle) {
        cr.arc(s, s, r, Math.PI, 1.5 * Math.PI);
        return;
    }
    const n = 5;
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * (Math.PI / 2);
        const x = s - r * Math.pow(Math.cos(t), 2 / n);
        const y = s - r * Math.pow(Math.sin(t), 2 / n);
        if (i === 0 && !join)
            cr.moveTo(x, y);
        else
            cr.lineTo(x, y);
    }
}

export class ScreenCorners {
    constructor(settings) {
        this._settings = settings;
        this._groups = [];
    }

    enable() {
        this._radius = this._settings.get_int('corners-radius');
        this._squircle = this._settings.get_boolean('corners-squircle');
        this._color = parseColor(this._settings.get_string('corners-color'));
        this._border = this._settings.get_int('corners-border');
        this._borderColor = parseColor(this._settings.get_string('corners-border-color'));
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuild(), this);
        this._rebuild();
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        this._clear();
    }

    _clear() {
        this._groups.forEach(g => removeChrome(g));
        this._groups = [];
    }

    _rebuild() {
        this._clear();
        if (this._radius <= 0 && this._border <= 0)
            return;
        for (const m of Main.layoutManager.monitors) {
            const group = new St.Widget({
                reactive: false,
                x: m.x, y: m.y, width: m.width, height: m.height,
            });
            const s = Math.max(this._radius, this._border);
            // TL, TR, BL, BR
            const corners = [[0, 0, 1, 1], [m.width - s, 0, -1, 1], [0, m.height - s, 1, -1], [m.width - s, m.height - s, -1, -1]];
            for (const [x, y, fx, fy] of corners)
                group.add_child(this._corner(s, x, y, fx, fy));

            if (this._border > 0) {
                const b = this._border;
                const style = `background-color: ${cssColor(this._borderColor)};`;
                const edges = [
                    [s, 0, m.width - 2 * s, b], [s, m.height - b, m.width - 2 * s, b],
                    [0, s, b, m.height - 2 * s], [m.width - b, s, b, m.height - 2 * s],
                ];
                for (const [x, y, w, h] of edges) {
                    if (w > 0 && h > 0)
                        group.add_child(new St.Widget({reactive: false, x, y, width: w, height: h, style}));
                }
            }
            addChrome(group, {top: true, trackFullscreen: true, affectsInputRegion: false, affectsStruts: false});
            this._groups.push(group);
        }
    }

    _corner(s, x, y, flipX, flipY) {
        const area = new St.DrawingArea({reactive: false, x, y, width: s, height: s});
        area.connect('repaint', () => {
            const cr = area.get_context();
            try {
                const [w, h] = area.get_surface_size();
                cr.scale(w / s, h / s);
                // Mirror so that every corner is drawn as top-left.
                cr.translate(flipX < 0 ? s : 0, flipY < 0 ? s : 0);
                cr.scale(flipX, flipY);

                if (this._radius > 0) {
                    const [r, g, b, a] = this._color;
                    cr.moveTo(0, 0);
                    cr.lineTo(0, s);
                    cornerPath(cr, s, 0, this._squircle, true);
                    cr.lineTo(s, 0);
                    cr.closePath();
                    cr.setSourceRGBA(r, g, b, a);
                    cr.fill();
                }
                if (this._border > 0) {
                    const [r, g, b, a] = this._borderColor;
                    cr.newPath();
                    if (this._radius > 0) {
                        cornerPath(cr, s, this._border / 2, this._squircle, false);
                    } else {
                        cr.moveTo(this._border / 2, s);
                        cr.lineTo(this._border / 2, this._border / 2);
                        cr.lineTo(s, this._border / 2);
                    }
                    cr.setLineWidth(this._border);
                    cr.setSourceRGBA(r, g, b, a);
                    cr.stroke();
                }
            } catch (e) {
                console.error(`LinHawk corners: ${e.message}`);
            }
            cr.$dispose();
        });
        return area;
    }
}
