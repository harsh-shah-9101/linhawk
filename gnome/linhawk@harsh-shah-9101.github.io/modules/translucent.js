// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Translucent Windows": the focused window is slightly see-through
// (97 %), the others more (88 %). Fullscreen windows, video players,
// browsers and graphics apps stay opaque (editable list).
//
// The opacity is set on the window's surface actors, not on the window
// actor itself, so it never fights with open/close/minimize animations,
// which animate the window actor's own opacity.
//
// Note: Windhawk's "acrylic blur" behind windows has no cheap equivalent in
// GNOME Shell; this module gives the translucency without the blur.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import {isExcluded} from '../lib/util.js';

const TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
const HAS_CHILD_ADDED = GObject.signal_lookup('child-added', Clutter.Actor.$gtype) !== 0;

export class Translucent {
    constructor(settings) {
        this._settings = settings;
        this._actors = new Set();
    }

    enable() {
        this._active = Math.round(255 * this._settings.get_int('translucent-active') / 100);
        this._inactive = Math.round(255 * this._settings.get_int('translucent-inactive') / 100);
        this._excluded = this._settings.get_strv('translucent-excluded-classes');

        global.display.connectObject(
            'notify::focus-window', () => this._updateAll(),
            'window-created', (_d, win) => this._onWindowCreated(win), this);
        for (const actor of global.get_window_actors())
            this._track(actor);
        this._updateAll();
    }

    disable() {
        global.display.disconnectObject(this);
        for (const actor of this._actors) {
            actor.disconnectObject(this);
            actor.meta_window?.disconnectObject(this);
            this._apply(actor, 255);
        }
        this._actors.clear();
    }

    _onWindowCreated(win) {
        const actor = win.get_compositor_private();
        if (actor) {
            this._track(actor);
            this._update(actor);
        }
    }

    _track(actor) {
        if (this._actors.has(actor))
            return;
        this._actors.add(actor);
        const win = actor.meta_window;
        actor.connectObject('destroy', () => this._actors.delete(actor), this);
        if (HAS_CHILD_ADDED)
            actor.connectObject('child-added', () => this._update(actor), this);
        win?.connectObject(
            'notify::fullscreen', () => this._update(actor),
            'notify::wm-class', () => this._update(actor), this);
    }

    _target(actor) {
        const win = actor.meta_window;
        if (!win || !TYPES.includes(win.get_window_type()))
            return 255;
        if (win.fullscreen || isExcluded(win, this._excluded))
            return 255;
        return win.has_focus() || win === global.display.focus_window ? this._active : this._inactive;
    }

    _apply(actor, opacity) {
        for (const child of actor.get_children()) {
            if (child.opacity !== opacity)
                child.ease({opacity, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _update(actor) {
        this._apply(actor, this._target(actor));
    }

    _updateAll() {
        for (const actor of this._actors)
            this._update(actor);
    }
}
