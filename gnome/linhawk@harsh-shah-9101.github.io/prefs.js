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

function stringRow(settings, key, title) {
    const row = new Adw.EntryRow({title, show_apply_button: true});
    row.text = settings.get_string(key);
    row.connect('apply', () => settings.set_string(key, row.text.trim()));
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

        const dock = new Adw.PreferencesPage({title: 'Dock', icon_name: 'user-bookmarks-symbolic'});
        group(dock, 'Dock', 'macOS style dock with the Taskbar Dock Animation magnification. ' +
            'The installer turns off the Ubuntu Dock so the two do not overlap.', [
            switchRow(s, 'dock-enabled', 'Enable'),
            spinRow(s, 'dock-icon-size', 'Icon size (px)', 24, 128),
            spinRow(s, 'dock-icon-spacing', 'Icon spacing (px)', 0, 40),
            spinRow(s, 'dock-max-scale', 'Magnification (%)', 100, 250, 5, '100 turns magnification off'),
            spinRow(s, 'dock-effect-radius', 'Magnification radius (px)', 20, 400, 5),
            comboRow(s, 'dock-autohide', 'Auto-hide',
                [['never', 'Never'], ['dodge', 'When a window touches it'], ['always', 'Always']]),
            spinRow(s, 'dock-background-opacity', 'Background opacity (%)', 0, 100),
            switchRow(s, 'dock-show-launchpad', 'Show the applications (Launchpad) button'),
            switchRow(s, 'dock-bounce', 'Bounce on launch and when an app needs attention'),
            switchRow(s, 'dock-click-minimizes', 'Clicking the focused app minimizes it'),
        ]);
        window.add(dock);

        const desktop = new Adw.PreferencesPage({title: 'Desktop', icon_name: 'video-display-symbolic'});
        group(desktop, 'Media island', 'Dynamic Island style media pill in the top bar.', [
            switchRow(s, 'island-enabled', 'Enable'),
            switchRow(s, 'island-show-media', 'Show what is playing'),
            switchRow(s, 'island-expand-on-hover', 'Expand on hover'),
        ]);
        group(desktop, 'Rounded screen corners', 'Monitor Rounded Edges.', [
            switchRow(s, 'corners-enabled', 'Enable'),
            spinRow(s, 'corners-radius', 'Radius (px)', 0, 500),
            switchRow(s, 'corners-squircle', 'Squircle (smooth) corners'),
            stringRow(s, 'corners-color', 'Corner colour (#RRGGBB)'),
            spinRow(s, 'corners-border', 'Border width (px)', 0, 20),
            stringRow(s, 'corners-border-color', 'Border colour (rgba or #RRGGBBAA)'),
        ]);
        group(desktop, 'Translucent windows', 'Opacity only: GNOME Shell has no cheap blur behind windows.', [
            switchRow(s, 'translucent-enabled', 'Enable'),
            spinRow(s, 'translucent-active', 'Focused window opacity (%)', 10, 100),
            spinRow(s, 'translucent-inactive', 'Other windows opacity (%)', 10, 100),
            listRow(s, 'translucent-excluded-classes', 'Always opaque (WM class, comma separated)'),
        ]);
        group(desktop, 'Shake to find the pointer', 'Mac Magnifying Cursor.', [
            switchRow(s, 'shake-enabled', 'Enable'),
            spinRow(s, 'shake-max-scale', 'Maximum size (%)', 150, 800, 10),
            spinRow(s, 'shake-threshold', 'Shake speed threshold (px/s)', 800, 6000, 100, 'Lower = easier to trigger'),
        ]);
        group(desktop, 'Run dialog', 'Modern Run Dialog, opened with Super+R.', [
            switchRow(s, 'run-enabled', 'Enable'),
        ]);
        window.add(desktop);

        const charging = new Adw.PreferencesPage({title: 'Charging', icon_name: 'battery-full-charging-symbolic'});
        const preview = new Adw.ActionRow({title: 'Preview', subtitle: 'Plays the animation now, also on PCs without a battery'});
        for (const [label, value] of [['Plugged', 'plugged'], ['Unplugged', 'unplugged']]) {
            const b = new Gtk.Button({label, valign: Gtk.Align.CENTER});
            b.connect('clicked', () => s.set_string('charging-preview', `${value}:${Date.now()}`));
            preview.add_suffix(b);
        }
        group(charging, 'Charging animation', 'Plays when the charger is connected or removed.', [
            switchRow(s, 'charging-enabled', 'Enable'),
            preview,
            comboRow(s, 'charging-effect', 'Effect',
                [['ripple', 'Ripple'], ['linearwave', 'Linear wave'], ['edgeglow', 'Edge glow'], ['energyfill', 'Energy fill']]),
            switchRow(s, 'charging-when-plugged', 'When plugged in'),
            switchRow(s, 'charging-when-unplugged', 'When unplugged'),
            comboRow(s, 'charging-color-mode', 'Colour',
                [['accent', 'Accent colour'], ['rainbow', 'Rainbow'], ['custom', 'Custom']]),
            stringRow(s, 'charging-plugged-color', 'Plugged colour (custom)'),
            stringRow(s, 'charging-unplugged-color', 'Unplugged colour'),
            switchRow(s, 'charging-reverse-unplug', 'Reverse the effect on unplug'),
            comboRow(s, 'charging-origin', 'Starts from', [
                ['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right'], ['center', 'Centre'],
                ['bottomleft', 'Bottom left'], ['bottomright', 'Bottom right'], ['topleft', 'Top left'], ['topright', 'Top right']]),
            spinRow(s, 'charging-strength', 'Strength', 0, 40),
            spinRow(s, 'charging-duration', 'Duration (ms)', 300, 5000, 50),
            spinRow(s, 'charging-dim', 'Dim the screen (%)', 0, 90),
            switchRow(s, 'charging-card', 'Show the battery card'),
            spinRow(s, 'charging-card-duration', 'Card duration (ms)', 500, 15000, 250),
            stringRow(s, 'charging-sound-plugged', 'Sound when plugged (file path, empty = none)'),
            stringRow(s, 'charging-sound-unplugged', 'Sound when unplugged (file path, empty = none)'),
        ]);
        window.add(charging);
    }
}
