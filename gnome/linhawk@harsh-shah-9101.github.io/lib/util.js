// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small helpers shared by the LinHawk modules.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Adds an actor to the shell chrome on every GNOME version LinHawk supports.
 * GNOME 46-49 know `affectsInputRegion` (needed on X11 so that the overlay
 * does not swallow clicks); GNOME 50 removed it and rejects unknown keys, so
 * the call is retried without it.
 *
 * @param {Clutter.Actor} actor
 * @param {object} params {top, trackFullscreen, affectsStruts, affectsInputRegion}
 */
export function addChrome(actor, params = {}) {
    const {top = false, ...rest} = params;
    const ui = Main.layoutManager.uiGroup;
    ui.add_child(actor);
    if (!top && ui.contains(global.top_window_group))
        ui.set_child_below_sibling(actor, global.top_window_group);
    trackChrome(actor, rest);
}

export function trackChrome(actor, params = {}) {
    try {
        Main.layoutManager.trackChrome(actor, {...params});
    } catch (e) {
        if (!('affectsInputRegion' in params))
            throw e;
        const {affectsInputRegion: _ignored, ...rest} = params;
        Main.layoutManager.trackChrome(actor, rest);
    }
}

export function removeChrome(actor) {
    if (!actor)
        return;
    try {
        Main.layoutManager.untrackChrome(actor);
    } catch (e) {
        // not tracked
    }
    actor.get_parent()?.remove_child(actor);
    actor.destroy();
}

/**
 * Parses "#RGB", "#RRGGBB", "#RRGGBBAA", "#AARRGGBB" (Windhawk style when
 * `argb`), "rgb(...)" and "rgba(...)" into [r, g, b, a] with 0..1 channels.
 */
export function parseColor(text, fallback = [0, 0, 0, 1]) {
    const s = String(text ?? '').trim();
    let m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
    if (m)
        return [m[1] / 255, m[2] / 255, m[3] / 255, m[4] === undefined ? 1 : Number(m[4])];
    m = s.match(/^#?([0-9a-f]+)$/i);
    if (!m)
        return fallback;
    const hex = m[1];
    const byte = i => parseInt(hex.substr(i, 2), 16) / 255;
    if (hex.length === 3)
        return [...hex].map(c => parseInt(c + c, 16) / 255).concat(1);
    if (hex.length === 6)
        return [byte(0), byte(2), byte(4), 1];
    if (hex.length === 8)
        return [byte(0), byte(2), byte(4), byte(6)];
    return fallback;
}

export function cssColor([r, g, b, a]) {
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

/** GNOME's accent colour (GNOME 47+), else the classic GNOME blue. */
export function accentColor() {
    const named = {
        blue: '#3584e4', teal: '#2190a4', green: '#3a944a', yellow: '#c88800',
        orange: '#ed5b00', red: '#e62d42', pink: '#d56199', purple: '#9141ac', slate: '#6f8396',
    };
    try {
        const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (settings.settings_schema.has_key('accent-color'))
            return parseColor(named[settings.get_string('accent-color')] ?? named.blue);
    } catch (e) {
        // older GNOME
    }
    // Ubuntu's Yaru orange when running on Ubuntu without accent colours.
    return parseColor(GLibOsName().includes('ubuntu') ? '#e95420' : named.blue);
}

function GLibOsName() {
    try {
        const [ok, bytes] = Gio.File.new_for_path('/etc/os-release').load_contents(null);
        return ok ? new TextDecoder().decode(bytes).toLowerCase() : '';
    } catch (e) {
        return '';
    }
}

/** wm_class and the sandboxed app id, lower-cased, for exclusion lists. */
export function windowNames(metaWindow) {
    return [metaWindow?.get_wm_class?.(), metaWindow?.get_wm_class_instance?.(),
        metaWindow?.get_sandboxed_app_id?.(), metaWindow?.get_gtk_application_id?.()]
        .filter(Boolean)
        .map(s => String(s).toLowerCase());
}

export function isExcluded(metaWindow, list) {
    const excluded = (list ?? []).map(s => String(s).toLowerCase().replace(/\.desktop$/, ''));
    return windowNames(metaWindow).some(n => excluded.includes(n));
}

/**
 * Calls handler(keysym, modifierState) for key presses on actor, before the
 * actor's own key handling. GNOME 50 replaced key signals with
 * Clutter.KeyController; GNOME 46-49 use the key-press-event signal.
 * The handler returns Clutter.EVENT_STOP or Clutter.EVENT_PROPAGATE.
 */
export function onKeyPress(actor, handler) {
    if (Clutter.KeyController) {
        const controller = new Clutter.KeyController();
        controller.connect('key-press', c => {
            const [, keysym] = c.get_key();
            const [, pressed, latched, locked] = c.get_state();
            return handler(keysym, pressed | latched | locked);
        });
        actor.add_action(controller);
        return;
    }
    actor.connect('key-press-event', (_a, event) => handler(event.get_key_symbol(), event.get_state()));
}

/** Lower-case, accents removed: "Ação" -> "acao". */
export function fold(text, ignoreAccents = true) {
    const s = String(text ?? '').toLowerCase();
    return ignoreAccents ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s;
}

let _orientation = null;

/**
 * Constructor params for a vertical St.BoxLayout: GNOME 48 added
 * `orientation` and GNOME 50 removed `vertical`.
 */
export function vertical() {
    if (_orientation === null) {
        try {
            new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}).destroy();
            _orientation = true;
        } catch (e) {
            _orientation = false;
        }
    }
    return _orientation ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};
}

/**
 * True when a modal grab from Main.pushModal() did not get the keyboard
 * (another menu or popup holds it). GNOME 50 removed
 * Clutter.Grab.get_seat_state(); there a grab always counts as taken.
 */
export function grabLostKeyboard(grab) {
    if (!grab || typeof grab.get_seat_state !== 'function')
        return false;
    return !(grab.get_seat_state() & Clutter.GrabState.KEYBOARD);
}
