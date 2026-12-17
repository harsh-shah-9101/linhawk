// SPDX-License-Identifier: GPL-3.0-or-later
//
// The island's icons, drawn like Windows 11's Segoe Fluent Icons that the
// Windows mod uses: thin even strokes with round ends on a 16 unit grid
// (GNOME's symbolic icons are filled and heavier, so they are not used on
// the pill). Each icon is a St.DrawingArea that repaints itself in the
// island's text colour.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

const STROKE = 1.15;

function roundRect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function stroke(cr) {
    cr.setLineWidth(STROKE);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.stroke();
}

const DRAW = {
    // macOS's control center: two switches, one on each side.
    control(cr) {
        roundRect(cr, 1.2, 2.2, 13.6, 5, 2.5);
        stroke(cr);
        cr.arc(4.4, 4.7, 1.45, 0, 2 * Math.PI);
        cr.fill();
        roundRect(cr, 1.2, 8.8, 13.6, 5, 2.5);
        stroke(cr);
        cr.arc(11.6, 11.3, 1.45, 0, 2 * Math.PI);
        cr.fill();
    },

    // A speaker with 0 to 3 waves, or crossed out when muted.
    volume(cr, s) {
        cr.moveTo(1.8, 6);
        cr.lineTo(4.3, 6);
        cr.lineTo(7.6, 3.1);
        cr.lineTo(7.6, 12.9);
        cr.lineTo(4.3, 10);
        cr.lineTo(1.8, 10);
        cr.closePath();
        stroke(cr);
        if (s.muted) {
            cr.moveTo(10.4, 6.2);
            cr.lineTo(14, 9.8);
            cr.moveTo(14, 6.2);
            cr.lineTo(10.4, 9.8);
            stroke(cr);
            return;
        }
        const level = s.level ?? 3;
        for (let i = 1; i <= level; i++) {
            const r = 1.9 + i * 2.15;
            const a = 0.78 - i * 0.04;
            cr.newSubPath();
            cr.arc(7.9, 8, r, -a, a);
            stroke(cr);
        }
    },

    // Low and wide like Windows' (the mod draws it 1.2 times bigger): its
    // charge filled in, a bolt while it charges.
    battery(cr, s) {
        roundRect(cr, 0.8, 4.4, 12.6, 7.2, 2.1);
        stroke(cr);
        roundRect(cr, 14.1, 6.6, 1.3, 2.8, 0.6);
        cr.fill();
        const p = Math.max(0, Math.min(1, (s.percent ?? 100) / 100));
        const inner = 12.6 - 3.2;
        if (p > 0.02) {
            roundRect(cr, 2.4, 6, Math.max(1.2, inner * p), 4, 1);
            cr.fill();
        }
        if (s.charging) {
            // A bolt cut out of the fill, outlined in the icon's colour.
            cr.save();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.moveTo(7.9, 4.0);
            cr.lineTo(5.6, 8.4);
            cr.lineTo(7.4, 8.4);
            cr.lineTo(6.5, 12.0);
            cr.lineTo(9.2, 7.4);
            cr.lineTo(7.4, 7.4);
            cr.closePath();
            cr.setLineWidth(2.2);
            cr.strokePreserve();
            cr.fill();
            cr.restore();
            cr.moveTo(7.9, 4.4);
            cr.lineTo(5.9, 8.2);
            cr.lineTo(7.6, 8.2);
            cr.lineTo(6.8, 11.6);
            cr.lineTo(8.9, 7.6);
            cr.lineTo(7.2, 7.6);
            cr.closePath();
            cr.fill();
        }
    },

    // The bell; crossed out with Do Not Disturb.
    bell(cr, s) {
        cr.moveTo(8, 1.9);
        cr.curveTo(5.6, 1.9, 4, 3.8, 4, 6.3);
        cr.lineTo(4, 9.2);
        cr.lineTo(2.6, 11.3);
        cr.lineTo(13.4, 11.3);
        cr.lineTo(12, 9.2);
        cr.lineTo(12, 6.3);
        cr.curveTo(12, 3.8, 10.4, 1.9, 8, 1.9);
        cr.closePath();
        stroke(cr);
        cr.newSubPath();
        cr.arc(8, 12.6, 1.6, 0.15 * Math.PI, 0.85 * Math.PI);
        stroke(cr);
        if (s.off) {
            cr.moveTo(1.8, 1.8);
            cr.lineTo(14.2, 14.2);
            stroke(cr);
        }
    },

    power(cr) {
        const a = 38 * Math.PI / 180;
        cr.newSubPath();
        cr.arc(8, 8.7, 5.6, -Math.PI / 2 + a, 1.5 * Math.PI - a);
        stroke(cr);
        cr.moveTo(8, 1.7);
        cr.lineTo(8, 7.6);
        stroke(cr);
    },

    previous(cr) {
        roundRect(cr, 2.4, 3.2, 1.6, 9.6, 0.8);
        cr.fill();
        cr.moveTo(13.4, 3.6);
        cr.lineTo(13.4, 12.4);
        cr.lineTo(5.4, 8);
        cr.closePath();
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineWidth(1.4);
        cr.strokePreserve();
        cr.fill();
    },

    next(cr) {
        cr.translate(16, 0);
        cr.scale(-1, 1);
        DRAW.previous(cr);
    },

    play(cr, s) {
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineWidth(1.4);
        if (s.playing) {
            roundRect(cr, 3.8, 2.8, 2.8, 10.4, 1);
            roundRect(cr, 9.4, 2.8, 2.8, 10.4, 1);
            cr.fill();
            return;
        }
        cr.moveTo(4.6, 2.9);
        cr.lineTo(13.2, 8);
        cr.lineTo(4.6, 13.1);
        cr.closePath();
        cr.strokePreserve();
        cr.fill();
    },

    // A music note, before the cover comes.
    music(cr) {
        cr.moveTo(6.2, 12);
        cr.lineTo(6.2, 3.4);
        cr.lineTo(13, 2);
        cr.lineTo(13, 10.6);
        stroke(cr);
        for (const [x, y] of [[4.4, 12.2], [11.2, 10.8]]) {
            cr.newSubPath();
            cr.arc(x, y, 1.9, 0, 2 * Math.PI);
            cr.fill();
        }
    },
};

/**
 * One icon. `colour(state)` gives its [r, g, b, a]; set state with
 * `icon.set({...})`, which repaints it.
 */
export function makeIcon(kind, size, colour, state = {}) {
    const area = new St.DrawingArea({
        width: size,
        height: size,
        y_align: Clutter.ActorAlign.CENTER,
        x_align: Clutter.ActorAlign.CENTER,
    });
    area.state = {...state};
    area.kind = kind;
    area.connect('repaint', a => {
        const cr = a.get_context();
        const [w, h] = a.get_surface_size();
        if (w > 1 && h > 1) {
            const u = Math.min(w, h) / 16;
            cr.translate((w - 16 * u) / 2, (h - 16 * u) / 2);
            cr.scale(u, u);
            const [r, g, b, al] = colour(a.state);
            cr.setSourceRGBA(r, g, b, al);
            try {
                DRAW[a.kind](cr, a.state);
            } catch (e) {
                console.error(`LinHawk island icon ${a.kind}: ${e.message}`);
            }
        }
        cr.$dispose();
    });
    area.set = (s, kind = null) => {
        Object.assign(area.state, s);
        if (kind)
            area.kind = kind;
        area.queue_repaint();
    };
    return area;
}
