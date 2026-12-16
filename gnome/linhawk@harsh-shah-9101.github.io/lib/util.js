// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small helpers shared by the LinHawk modules.

import Gio from 'gi://Gio';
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
