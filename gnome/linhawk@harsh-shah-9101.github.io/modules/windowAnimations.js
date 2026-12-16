// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of the Windhawk mod "macOS Minimize Animation":
//   - minimize / restore: genie into / out of the window's dock icon
//   - close: genie into the centre of a screen edge (default: up)
//   - open: zoom, genie out of the dock, or GNOME's default
//
// GNOME Shell connects its own window-animation handlers to the window
// manager when it starts (bound functions, so they cannot be overridden).
// LinHawk blocks those handlers while enabled and routes every event
// through its own: windows it animates get the genie, everything else is
// passed to GNOME's original code unchanged. Disabling unblocks them.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {runGenie} from '../lib/genie.js';
import {isExcluded} from '../lib/util.js';

const SIGNALS = ['minimize', 'unminimize', 'map', 'destroy'];
const ANIMATED_TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG];

export class WindowAnimations {
    constructor(settings) {
        this._settings = settings;
        this._blocked = [];
        this._signalIds = [];
        this._running = new Map(); // actor -> {finish}
    }

    enable() {
        const wm = global.window_manager;
        for (const name of SIGNALS) {
            // GNOME's handler is the first one connected for each signal.
            const id = GObject.signal_handler_find(wm, {signalId: name});
            if (id) {
                GObject.signal_handler_block(wm, id);
                this._blocked.push(id);
            }
            this._signalIds.push(wm.connect(name, (shellwm, actor) => this._dispatch(name, shellwm, actor)));
        }
        this._signalIds.push(wm.connect('kill-window-effects', (_wm, actor) => this._finish(actor)));
    }

    disable() {
        const wm = global.window_manager;
        for (const actor of [...this._running.keys()])
            this._finish(actor);
        this._signalIds.forEach(id => wm.disconnect(id));
        this._signalIds = [];
        this._blocked.forEach(id => GObject.signal_handler_unblock(wm, id));
        this._blocked = [];
    }

    // ---- routing ------------------------------------------------------------
    _dispatch(name, shellwm, actor) {
        try {
            switch (name) {
            case 'minimize':
                if (this._wants(actor, 'genie-minimize-enabled'))
                    return this._minimize(shellwm, actor);
                return Main.wm._minimizeWindow(shellwm, actor);
            case 'unminimize':
                if (this._wants(actor, 'genie-minimize-enabled'))
                    return this._unminimize(shellwm, actor);
                return Main.wm._unminimizeWindow(shellwm, actor);
            case 'destroy':
                if (this._wants(actor, 'genie-close-enabled', [Meta.WindowType.NORMAL]))
                    return this._destroy(shellwm, actor);
                return Main.wm._destroyWindow(shellwm, actor);
            case 'map':
                return this._map(shellwm, actor);
            }
        } catch (e) {
            console.error(`LinHawk window animations (${name}): ${e.message}`);
            this._completeNow(name, shellwm, actor);
        }
        return undefined;
    }

    _completeNow(name, shellwm, actor) {
        try {
            if (name === 'minimize')
                shellwm.completed_minimize(actor);
            else if (name === 'unminimize')
                shellwm.completed_unminimize(actor);
            else if (name === 'destroy')
                shellwm.completed_destroy(actor);
            else if (name === 'map')
                shellwm.completed_map(actor);
        } catch (e) {
            // already completed
        }
    }

    _wants(actor, key, types = ANIMATED_TYPES) {
        if (key && !this._settings.get_boolean(key))
            return false;
        const win = actor?.meta_window;
        if (!win || !actor.get_texture?.())
            return false;
        // Same rule as GNOME: no window animations over the overview or
        // during workspace gestures.
        if (Main.wm._shouldAnimate && !Main.wm._shouldAnimate())
            return false;
        if (Main.wm._skippedActors?.has(actor))
            return false;
        // GNOME treats Wayland transients as dialogs for animations.
        const type = Main.wm._getAnimationWindowType
            ? Main.wm._getAnimationWindowType(actor)
            : win.get_window_type();
        if (!types.includes(type))
            return false;
        return !isExcluded(win, this._settings.get_strv('animation-excluded-classes'));
    }

    _duration() {
        return Math.min(Math.max(this._settings.get_int('genie-duration'), 50), 2000);
    }

    _finish(actor) {
        const handle = this._running.get(actor);
        if (handle)
            handle.finish();
    }

    _track(actor, handle) {
        this._running.set(actor, handle);
    }

    // ---- targets ------------------------------------------------------------
    // The dock (LinHawk's or any other) publishes where the app icon is.
    _iconTarget(actor) {
        const win = actor.meta_window;
        const [ok, geom] = win.get_icon_geometry();
        if (ok && geom.width > 0 && geom.height > 0)
            return {x: geom.x, y: geom.y, width: geom.width, height: geom.height};
        // No icon: the bottom centre of the window's monitor.
        const m = Main.layoutManager.monitors[win.get_monitor()] ?? Main.layoutManager.primaryMonitor;
        const size = 48;
        return {x: m.x + m.width / 2 - size / 2, y: m.y + m.height - size, width: size, height: size};
    }

    _edgeTarget(actor, direction) {
        const win = actor.meta_window;
        const m = Main.layoutManager.monitors[win.get_monitor()] ?? Main.layoutManager.primaryMonitor;
        const s = 40;
        switch (direction) {
        case 'down':
            return {x: m.x + m.width / 2 - s / 2, y: m.y + m.height - 2, width: s, height: 2};
        case 'left':
            return {x: m.x, y: m.y + m.height / 2 - s / 2, width: 2, height: s};
        case 'right':
            return {x: m.x + m.width - 2, y: m.y + m.height / 2 - s / 2, width: 2, height: s};
        case 'up':
        default:
            return {x: m.x + m.width / 2 - s / 2, y: m.y, width: s, height: 2};
        }
    }

    // ---- minimize / restore -----------------------------------------------
    _minimize(shellwm, actor) {
        this._finish(actor);
        actor.remove_all_transitions();
        const handle = runGenie(actor, {
            target: this._iconTarget(actor),
            duration: this._duration(),
            onComplete: () => {
                this._running.delete(actor);
                shellwm.completed_minimize(actor);
            },
        });
        this._track(actor, handle);
    }

    _unminimize(shellwm, actor) {
        this._finish(actor);
        actor.remove_all_transitions();
        const rect = actor.meta_window.get_buffer_rect();
        actor.set_position(rect.x, rect.y);
        actor.show();
        const handle = runGenie(actor, {
            target: this._iconTarget(actor),
            duration: this._duration(),
            reverse: true,
            onComplete: () => {
                this._running.delete(actor);
                shellwm.completed_unminimize(actor);
            },
        });
        this._track(actor, handle);
    }

    // ---- close --------------------------------------------------------------
    _destroy(shellwm, actor) {
        const win = actor.meta_window;
        // GNOME's own bookkeeping for the window.
        win.disconnectObject?.(actor);
        this._finish(actor);
        actor.remove_all_transitions();
        const direction = this._settings.get_string('genie-close-direction');
        const handle = runGenie(actor, {
            target: this._edgeTarget(actor, direction),
            direction,
            duration: this._duration(),
            onComplete: () => {
                this._running.delete(actor);
                shellwm.completed_destroy(actor);
            },
        });
        this._track(actor, handle);
    }

    // ---- open ---------------------------------------------------------------
    _map(shellwm, actor) {
        const mode = this._settings.get_string('open-animation');
        if (mode === 'none' || !this._wants(actor, null, [Meta.WindowType.NORMAL])) {
            Main.wm._mapWindow(shellwm, actor);
            return;
        }
        // Let GNOME do its bookkeeping (dialog dimming etc.) but skip its
        // animation; it completes the map right away and LinHawk animates
        // the now visible window.
        Main.wm.skipNextEffect(actor);
        Main.wm._mapWindow(shellwm, actor);

        if (mode === 'genie') {
            const handle = runGenie(actor, {
                target: this._iconTarget(actor),
                duration: this._duration(),
                reverse: true,
                onComplete: () => this._running.delete(actor),
            });
            this._track(actor, handle);
            return;
        }

        // Zoom: macOS-like pop from 85% with a soft overshoot.
        actor.set_pivot_point(0.5, 0.5);
        actor.set_scale(0.85, 0.85);
        actor.opacity = 0;
        const finish = () => {
            if (!this._running.has(actor))
                return;
            this._running.delete(actor);
            actor.remove_all_transitions();
            actor.set_scale(1, 1);
            actor.opacity = 255;
            actor.set_pivot_point(0, 0);
        };
        this._track(actor, {finish});
        actor.ease({
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: Math.round(this._duration() * 0.6),
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
            onStopped: finish,
        });
    }
}
