// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "File Operation Styler": while Files (Nautilus) copies, moves or
// deletes, a glass card slides in at the bottom right with a progress ring
// (7 px), a big percentage, the time left and a thin progress bar (8 px).
// When the job finishes the ring closes into a check mark and the card
// fades away. Click the card to bring Files to the front.
//
// Progress comes from the "launcher entry" signal that Files sends to the
// dock (com.canonical.Unity.LauncherEntry). Other apps that send it, such as
// some browsers while downloading, can be shown too (see the settings).

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {accentColor, vertical} from '../lib/util.js';

const RING = 64;
const MARGIN = 24;
const FILES_IDS = ['org.gnome.Nautilus.desktop', 'nautilus.desktop', 'org.gnome.Nautilus'];

class Card {
    constructor(owner, appId) {
        this._owner = owner;
        this.appId = appId;
        this.target = 0;
        this.shown = 0;
        this.done = false;
        this._start = GLib.get_monotonic_time();
        this._startProgress = 0;

        const app = Shell.AppSystem.get_default().lookup_app(appId);
        this.app = app;
        const isFiles = FILES_IDS.includes(appId);

        this.actor = new St.BoxLayout({style_class: 'linhawk-fileop-card', reactive: true, opacity: 0});
        this.ring = new St.DrawingArea({width: RING, height: RING, y_align: Clutter.ActorAlign.CENTER});
        this.ring.connect('repaint', () => this._drawRing());
        this.actor.add_child(this.ring);

        const text = new St.BoxLayout({...vertical(), x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.title = new St.Label({
            text: isFiles ? 'Copying files' : `${app?.get_name() ?? 'App'} is working`,
            style_class: 'linhawk-fileop-title',
        });
        this.detail = new St.Label({text: 'Starting…', style_class: 'linhawk-fileop-detail'});
        this.track = new St.Widget({style_class: 'linhawk-fileop-track', x_expand: true});
        this.fill = new St.Widget({style_class: 'linhawk-fileop-fill', width: 0});
        const [r, g, b] = accentColor();
        this.color = [r, g, b];
        this.fill.style = `background-color: rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)});`;
        this.track.add_child(this.fill);
        text.add_child(this.title);
        text.add_child(this.detail);
        if (owner._settings.get_boolean('fileop-bar'))
            text.add_child(this.track);
        this.actor.add_child(text);

        this.actor.connect('button-release-event', () => {
            app?.activate();
            return Clutter.EVENT_STOP;
        });

        Main.layoutManager.addTopChrome(this.actor);
        this.timeline = new Clutter.Timeline({actor: this.actor, duration: 1000, repeat_count: -1});
        this.timeline.connect('new-frame', () => this._tick());
        this.timeline.start();
    }

    show() {
        this.actor.translation_x = 60;
        this.actor.ease({opacity: 255, translation_x: 0, duration: 380, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    update(progress) {
        if (this.done)
            return;
        if (this.target === 0 && progress > 0) {
            this._start = GLib.get_monotonic_time();
            this._startProgress = progress;
        }
        this.target = Math.min(Math.max(progress, 0), 1);
        const pct = Math.round(this.target * 100);
        const elapsed = (GLib.get_monotonic_time() - this._start) / 1e6;
        const gained = this.target - this._startProgress;
        let left = '';
        if (gained > 0.02 && elapsed > 1.5) {
            const seconds = Math.max(0, Math.round(elapsed * (1 - this.target) / gained));
            left = seconds < 60 ? ` · about ${seconds} s left` : ` · about ${Math.round(seconds / 60)} min left`;
        }
        this.detail.text = `${pct}%${left}`;
    }

    finish(success) {
        if (this.done)
            return;
        this.done = true;
        if (success) {
            this.target = 1;
            this.title.text = FILES_IDS.includes(this.appId) ? 'Done' : 'Finished';
            this.detail.text = '100%';
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, success ? 1600 : 300, () => {
            this.actor?.ease({
                opacity: 0, translation_x: 40, duration: 300,
                mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                onStopped: () => this.destroy(),
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _tick() {
        // Glide towards the reported value instead of jumping.
        this.shown += (this.target - this.shown) * 0.12;
        if (Math.abs(this.target - this.shown) < 0.001)
            this.shown = this.target;
        const w = this.track.width;
        if (w > 0)
            this.fill.width = Math.round(w * this.shown);
        this.ring.queue_repaint();
    }

    _drawRing() {
        const cr = this.ring.get_context();
        try {
            const [w, h] = this.ring.get_surface_size();
            const scale = w / RING;
            const thickness = 7 * scale;
            const r = Math.min(w, h) / 2 - thickness / 2 - 1;
            const cx = w / 2, cy = h / 2;
            const [cr0, cg, cb] = this.color;
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineWidth(thickness);
            cr.setSourceRGBA(1, 1, 1, 0.12);
            cr.arc(cx, cy, r, 0, 2 * Math.PI);
            cr.stroke();
            const t = GLib.get_monotonic_time() / 1e6;
            if (this.shown <= 0.001 && !this.done) {
                // Waiting for the first progress: a spinning arc.
                const a = t * 5;
                cr.setSourceRGBA(cr0, cg, cb, 1);
                cr.arc(cx, cy, r, a, a + 1.2);
                cr.stroke();
            } else {
                const start = -Math.PI / 2;
                cr.setSourceRGBA(cr0, cg, cb, 1);
                cr.arc(cx, cy, r, start, start + 2 * Math.PI * this.shown);
                cr.stroke();
            }
            if (this.done && this.target >= 1) {
                // Check mark.
                cr.setLineWidth(4 * scale);
                cr.setSourceRGBA(1, 1, 1, 1);
                cr.moveTo(cx - r * 0.38, cy + r * 0.02);
                cr.lineTo(cx - r * 0.08, cy + r * 0.32);
                cr.lineTo(cx + r * 0.42, cy - r * 0.3);
                cr.stroke();
            } else {
                const pct = `${Math.round(this.shown * 100)}`;
                cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
                cr.setFontSize(18 * scale);
                const ext = cr.textExtents(pct);
                cr.setSourceRGBA(1, 1, 1, 1);
                cr.moveTo(cx - ext.width / 2 - ext.xBearing, cy - ext.height / 2 - ext.yBearing);
                cr.showText(pct);
            }
        } catch (e) {
            console.error(`LinHawk file operations: ${e.message}`);
        }
        cr.$dispose();
    }

    destroy() {
        if (!this.actor)
            return;
        this.timeline.stop();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
        this.actor = null;
        this._owner._cardGone(this);
    }
}

export class FileOps {
    constructor(settings) {
        this._settings = settings;
        this._cards = new Map();
    }

    enable() {
        this._allApps = this._settings.get_boolean('fileop-all-apps');
        this._signalId = Gio.DBus.session.signal_subscribe(null, 'com.canonical.Unity.LauncherEntry',
            'Update', null, null, Gio.DBusSignalFlags.NONE,
            (_c, _sender, _path, _iface, _signal, params) => this._onUpdate(params));
        Main.layoutManager.connectObject('monitors-changed', () => this._layout(), this);
    }

    disable() {
        if (this._signalId)
            Gio.DBus.session.signal_unsubscribe(this._signalId);
        this._signalId = 0;
        Main.layoutManager.disconnectObject(this);
        for (const card of [...this._cards.values()])
            card.destroy();
        this._cards.clear();
    }

    _onUpdate(params) {
        let appUri, props;
        try {
            [appUri, props] = params.deepUnpack();
        } catch (e) {
            return;
        }
        const appId = String(appUri).replace(/^application:\/\//, '');
        if (!this._allApps && !FILES_IDS.includes(appId))
            return;
        const get = key => props[key]?.unpack?.();
        const visible = get('progress-visible');
        const progress = get('progress');

        let card = this._cards.get(appId);
        if (visible === true || (visible === undefined && card && typeof progress === 'number')) {
            if (!card || card.done) {
                card?.destroy();
                card = new Card(this, appId);
                this._cards.set(appId, card);
                this._layout();
                card.show();
            }
            if (typeof progress === 'number')
                card.update(progress);
        } else if (visible === false && card) {
            card.finish(card.target >= 0.9);
        }
    }

    _cardGone(card) {
        if (this._cards.get(card.appId) === card)
            this._cards.delete(card.appId);
        this._layout();
    }

    _layout() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        let bottom = m.y + m.height - MARGIN - 70; // stay clear of the dock
        for (const card of this._cards.values()) {
            if (!card.actor)
                continue;
            const [, w] = card.actor.get_preferred_width(-1);
            const [, h] = card.actor.get_preferred_height(w);
            card.actor.set_position(Math.round(m.x + m.width - w - MARGIN), Math.round(bottom - h));
            bottom -= h + 12;
        }
    }
}
