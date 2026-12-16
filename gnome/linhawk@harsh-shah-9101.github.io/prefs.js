// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function switchRow(settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function spinRow(settings, key, title, lower, upper, step = 1, subtitle = '') {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 10}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function comboRow(settings, key, title, choices) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(choices.map(c => c[1])),
    });
    const sync = () => {
        const i = choices.findIndex(c => c[0] === settings.get_string(key));
        row.selected = Math.max(i, 0);
    };
    sync();
    const id = settings.connect(`changed::${key}`, sync);
    row.connect('notify::selected', () => {
        const value = choices[row.selected]?.[0];
        if (value && value !== settings.get_string(key))
            settings.set_string(key, value);
    });
    row.connect('destroy', () => settings.disconnect(id));
    return row;
}

function listRow(settings, key, title) {
    const row = new Adw.EntryRow({title, show_apply_button: true});
    row.text = settings.get_strv(key).join(', ');
    row.connect('apply', () => {
        settings.set_strv(key, row.text.split(',').map(s => s.trim()).filter(Boolean));
    });
    return row;
}

function group(page, title, description, rows) {
    const g = new Adw.PreferencesGroup({title, description});
    rows.forEach(r => g.add(r));
    page.add(g);
    return g;
}

export default class LinHawkPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        window.set_default_size(640, 760);

        const animations = new Adw.PreferencesPage({title: 'Animations', icon_name: 'applications-graphics-symbolic'});
        group(animations, 'Minimize animation', 'Genie effect from the macOS Minimize Animation mod.', [
            switchRow(s, 'genie-minimize-enabled', 'Genie minimize and restore'),
            spinRow(s, 'genie-duration', 'Duration (ms)', 50, 2000, 10),
            switchRow(s, 'genie-close-enabled', 'Genie on close'),
            comboRow(s, 'genie-close-direction', 'Close direction',
                [['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right']]),
            comboRow(s, 'open-animation', 'Open animation',
                [['none', 'GNOME default'], ['zoom', 'Zoom'], ['genie', 'Genie']]),
            listRow(s, 'animation-excluded-classes', 'Excluded apps (WM class, comma separated)'),
        ]);
        group(animations, 'Wobbly windows', 'Windows wobble like jelly while you drag them.', [
            switchRow(s, 'wobbly-enabled', 'Enable'),
            spinRow(s, 'wobbly-stiffness', 'Stiffness', 1, 100),
            spinRow(s, 'wobbly-drag', 'Drag (friction)', 1, 100),
            spinRow(s, 'wobbly-move-factor', 'Move factor', 1, 25),
        ]);
        window.add(animations);

        const switcher = new Adw.PreferencesPage({title: 'Alt+Tab', icon_name: 'view-dual-symbolic'});
        group(switcher, 'Alt+Tab Flip 3D', '3D window switcher with live window previews.', [
            switchRow(s, 'alttab-enabled', 'Enable'),
            comboRow(s, 'alttab-style', 'Style',
                [['itab', 'iTab (reflections on a black floor)'], ['coverflow', 'Cover Flow'], ['flip3d', 'Flip 3D (Windows Vista)']]),
            spinRow(s, 'alttab-duration', 'Animation duration (ms)', 80, 1500, 10),
            switchRow(s, 'alttab-current-workspace', 'Only windows on the current workspace'),
            spinRow(s, 'alttab-dim', 'Background dim (%)', 0, 100),
        ]);
        window.add(switcher);
    }
}
