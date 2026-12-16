// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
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

function colorRow(settings, key, title, subtitle = '') {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({with_alpha: false}),
        valign: Gtk.Align.CENTER,
    });
    const sync = () => {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(settings.get_string(key)))
            button.rgba = rgba;
    };
    sync();
    const id = settings.connect(`changed::${key}`, sync);
    button.connect('notify::rgba', () => {
        const c = button.rgba;
        const hex = '#' + [c.red, c.green, c.blue]
            .map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
        if (hex !== settings.get_string(key).toUpperCase())
            settings.set_string(key, hex);
    });
    row.add_suffix(button);
    row.activatable_widget = button;
    row.connect('destroy', () => settings.disconnect(id));
    return row;
}

function page(window, name, title, icon) {
    const p = new Adw.PreferencesPage({name, title, icon_name: icon});
    window.add(p);
    return p;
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

        const animations = page(window, 'animations', 'Animations', 'applications-graphics-symbolic');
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

        const switcher = page(window, 'alttab', 'Alt+Tab', 'view-dual-symbolic');
        group(switcher, 'Alt+Tab Flip 3D', '3D window switcher with live window previews.', [
            switchRow(s, 'alttab-enabled', 'Enable'),
            comboRow(s, 'alttab-style', 'Style',
                [['itab', 'iTab (reflections on a black floor)'], ['coverflow', 'Cover Flow'], ['flip3d', 'Flip 3D (Windows Vista)']]),
            spinRow(s, 'alttab-duration', 'Animation duration (ms)', 80, 1500, 10),
            switchRow(s, 'alttab-current-workspace', 'Only windows on the current workspace'),
            spinRow(s, 'alttab-dim', 'Background dim (%)', 0, 100),
        ]);

        const dock = page(window, 'dock', 'Dock', 'user-bookmarks-symbolic');
        group(dock, 'Dock', 'macOS Style Dock with the Taskbar Dock Animation magnification. ' +
            'The installer turns off the Ubuntu Dock so the two do not overlap. Right-click the dock for these settings.', [
            switchRow(s, 'dock-enabled', 'Enable'),
            comboRow(s, 'dock-autohide', 'Auto-hide', [
                ['hybrid', 'Hybrid: hide while a window is maximized'],
                ['dodge', 'Hide when a window touches it'],
                ['always', 'Always (show at the bottom edge)'],
                ['never', 'Never']]),
        ]);
        group(dock, 'Size', '', [
            spinRow(s, 'dock-icon-size', 'Icon size (px)', 24, 128),
            spinRow(s, 'dock-icon-spacing', 'Icon spacing (px)', 0, 40),
            spinRow(s, 'dock-padding-h', 'Horizontal padding (px)', 0, 40),
            spinRow(s, 'dock-padding-v', 'Vertical padding (px)', 0, 40),
            spinRow(s, 'dock-max-scale', 'Magnification (%)', 100, 250, 5, '100 turns magnification off'),
            spinRow(s, 'dock-effect-radius', 'Magnification range (px)', 20, 400, 5),
        ]);
        group(dock, 'Items', '', [
            switchRow(s, 'dock-files-first', 'Keep Files first'),
            switchRow(s, 'dock-show-launchpad', 'Show the applications (Launchpad) button'),
            switchRow(s, 'dock-trash', 'Keep the Trash in the dock'),
            switchRow(s, 'dock-trash-divider', 'Divider before the Trash'),
            comboRow(s, 'dock-indicators', 'App activity indicators',
                [['mac', 'macOS dots'], ['windows', 'Windows 11 bars'], ['none', 'None']]),
            switchRow(s, 'dock-bounce', 'macOS bounce on launch and when an app needs attention'),
            switchRow(s, 'dock-shade-click', 'Darken icons while clicked'),
            switchRow(s, 'dock-click-minimizes', 'Clicking the focused app minimizes it'),
        ]);

        const theme = page(window, 'dock-theme', 'Dock Theme', 'applications-graphics-symbolic');
        group(theme, 'Dock colour', 'The look of the dock itself.', [
            comboRow(s, 'dock-background', 'Background', [
                ['dark', 'Dark'], ['light', 'Light'], ['system', 'System (follows dark style)'],
                ['accent', 'Accent colour'], ['custom', 'Custom'], ['none', 'No background']]),
            colorRow(s, 'dock-background-color', 'Custom background colour'),
            spinRow(s, 'dock-background-opacity', 'Background opacity (%)', 0, 100),
            comboRow(s, 'dock-border', 'Border', [['mac', 'macOS style'], ['standard', 'Standard'], ['none', 'None']]),
            spinRow(s, 'dock-corner-radius', 'Corner radius (% of the height)', 0, 50),
            spinRow(s, 'dock-glow', 'Top glow (%)', 0, 100),
            switchRow(s, 'dock-shadow', 'Drop shadow'),
        ]);
        group(theme, 'Squircle icons', 'Every icon on a macOS tile, lit from the top left.', [
            switchRow(s, 'dock-squircle-icons', 'Squircle icons'),
            comboRow(s, 'dock-tile-color', 'Tile colour',
                [['dark', 'Dark'], ['light', 'Light'], ['system', 'System'], ['custom', 'Custom']]),
            colorRow(s, 'dock-tile-custom', 'Custom tile colour'),
            spinRow(s, 'dock-tile-radius', 'Corner radius (% of the icon)', 0, 50),
            spinRow(s, 'dock-tile-sheen', 'Sheen (%)', 0, 100),
            spinRow(s, 'dock-tile-shadow', 'Drop shadow (%)', 0, 100),
        ]);
        group(theme, 'Tooltips', '', [
            switchRow(s, 'dock-tooltips', 'Show tooltips over icons'),
            switchRow(s, 'dock-tooltip-tail', 'Show the tail'),
            spinRow(s, 'dock-tooltip-radius', 'Corner radius (%)', 0, 50),
            spinRow(s, 'dock-tooltip-font', 'Font size (px)', 8, 32),
        ]);

        const island = page(window, 'island', 'Island', 'view-pin-symbolic');
        group(island, 'Dynamic Island', 'The island in the middle of the top bar: clock, notifications, ' +
            'what is playing and the control center. Click it for the calendar, right-click it for these settings.', [
            switchRow(s, 'island-enabled', 'Enable'),
            switchRow(s, 'island-replace-clock', 'Replace the clock', 'Off: the island only shows next to the clock while music plays'),
            switchRow(s, 'island-expand-on-hover', 'Open on hover'),
            switchRow(s, 'island-show-media', 'Show what is playing'),
            switchRow(s, 'island-show-notifications', 'Show the unread notifications count'),
            switchRow(s, 'island-show-app', 'Show the focused app icon'),
            switchRow(s, 'island-control-center', 'Control center button'),
        ]);
        group(island, 'Look', '', [
            comboRow(s, 'island-style', 'Style',
                [['pill', 'Pill (Dynamic Island)'], ['notch', 'Notch (hangs from the top)'], ['glass', 'Glass']]),
            colorRow(s, 'island-color', 'Colour'),
            colorRow(s, 'island-text-color', 'Text colour'),
            spinRow(s, 'island-opacity', 'Opacity (%)', 10, 100),
            spinRow(s, 'island-height', 'Height (px)', 18, 40),
            spinRow(s, 'island-corner-radius', 'Corner radius (% of the height)', 0, 50),
            spinRow(s, 'island-speed', 'Animation speed (%)', 25, 300, 5),
        ]);

        const desktop = page(window, 'desktop', 'Desktop', 'video-display-symbolic');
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

        const charging = page(window, 'charging', 'Charging', 'battery-full-charging-symbolic');
        const preview = new Adw.ActionRow({title: 'Preview', subtitle: 'Plays the animation now, also on PCs without a battery'});
        for (const [label, value] of [['Plugged', 'plugged'], ['Unplugged', 'unplugged']]) {
            const b = new Gtk.Button({label, valign: Gtk.Align.CENTER});
            b.connect('clicked', () => s.set_string('charging-preview', `${value}:${Date.now()}`));
            preview.add_suffix(b);
        }
        const origins = [
            ['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right'], ['center', 'Centre'],
            ['bottomleft', 'Bottom left'], ['bottomright', 'Bottom right'], ['topleft', 'Top left'], ['topright', 'Top right']];
        group(charging, 'Charging animation', 'The desktop ripples like water when the charger is connected or removed.', [
            switchRow(s, 'charging-enabled', 'Enable'),
            preview,
            comboRow(s, 'charging-effect', 'Effect',
                [['ripple', 'Ripple'], ['linearwave', 'Linear wave'], ['edgeglow', 'Edge glow'], ['energyfill', 'Energy fill']]),
            switchRow(s, 'charging-when-plugged', 'When plugged in'),
            switchRow(s, 'charging-when-unplugged', 'When unplugged'),
            stringRow(s, 'charging-plugged-color', 'Plugged colour (accent, rainbow, a name or #RRGGBB)'),
            stringRow(s, 'charging-unplugged-color', 'Unplugged colour (accent, rainbow, a name or #RRGGBB)'),
            switchRow(s, 'charging-reverse-unplug', 'Reverse the effect on unplug'),
            comboRow(s, 'charging-origin', 'Starts from', origins),
            spinRow(s, 'charging-strength', 'Strength', 0, 40),
            spinRow(s, 'charging-duration', 'Duration (ms)', 300, 5000, 50),
            comboRow(s, 'charging-motion', 'Motion', [['smooth', 'Smooth'], ['linear', 'Linear'],
                ['easein', 'Ease in'], ['easeout', 'Ease out'], ['easeinout', 'Ease in and out']]),
            spinRow(s, 'charging-opacity', 'Opacity (%)', 10, 100),
            spinRow(s, 'charging-dim', 'Dim the screen (%)', 0, 90),
            switchRow(s, 'charging-quiet', 'Quiet mode', 'No animation over full-screen apps and games'),
            stringRow(s, 'charging-sound-plugged', 'Sound when plugged (file path, empty = none)'),
            stringRow(s, 'charging-sound-unplugged', 'Sound when unplugged (file path, empty = none)'),
        ]);
        group(charging, 'Battery card', 'The Fluent card with the battery level.', [
            switchRow(s, 'charging-card-when-plugged', 'Show when plugged in'),
            switchRow(s, 'charging-card-when-unplugged', 'Show when unplugged'),
            comboRow(s, 'charging-card-style', 'Style', [['minimal', 'Fluent Minimal'], ['fluent', 'Fluent']]),
            comboRow(s, 'charging-card-position', 'Position', [['ripple', 'Where the ripple starts'], ...origins]),
            stringRow(s, 'charging-card-color', 'Accent (ripple = same as the effect, accent, a name or #RRGGBB)'),
            switchRow(s, 'charging-card-details', 'Show time to full / time left'),
            spinRow(s, 'charging-card-duration', 'Shown for (ms)', 500, 15000, 250),
            spinRow(s, 'charging-card-opacity', 'Opacity (%)', 10, 100),
            spinRow(s, 'charging-card-font', 'Font size', 10, 48),
        ]);

        const siri = page(window, 'siri', 'Siri', 'system-search-symbolic');
        group(siri, 'Siri Plus Launchpad', 'Press Super to search apps, files, actions and the clipboard. ' +
            'Ctrl+1 to Ctrl+4 pick a category; the dock\'s apps button opens Launchpad.', [
            switchRow(s, 'siri-enabled', 'Enable'),
            switchRow(s, 'siri-super-key', 'Super key opens Siri', 'Off: Super opens the Activities overview as usual'),
            switchRow(s, 'siri-search-everywhere', 'Typing searches everything at once'),
            switchRow(s, 'siri-ignore-accents', 'Ignore accents (acao finds ação)'),
            switchRow(s, 'siri-calculator', 'Calculator'),
            switchRow(s, 'siri-files', 'Search files in your home folder'),
            switchRow(s, 'siri-clipboard', 'Clipboard history', 'Kept in memory only, never written to disk'),
            spinRow(s, 'siri-clipboard-size', 'Clipboard items', 5, 200),
        ]);
        group(siri, 'Look', '', [
            spinRow(s, 'siri-pill-width', 'Bar width (px)', 320, 1200, 10),
            spinRow(s, 'siri-panel-width', 'Results width (px)', 360, 1400, 10),
            spinRow(s, 'siri-transparency', 'Opacity (%)', 20, 100),
            spinRow(s, 'siri-corner-radius', 'Corner radius (px)', 0, 60),
            switchRow(s, 'siri-blur-background', 'Blur the desktop behind'),
            spinRow(s, 'siri-intro-ms', 'Open animation (ms)', 0, 2000, 10),
            spinRow(s, 'siri-outro-ms', 'Close animation (ms)', 0, 2000, 10),
            spinRow(s, 'siri-icon-size', 'Launchpad icon size (px)', 32, 128),
        ]);

        const extras = page(window, 'extras', 'Extras', 'preferences-other-symbolic');
        group(extras, 'Notification center', 'Windows 11 Notification Center Styler: glass notification, calendar and quick settings panels.', [
            switchRow(s, 'nc-enabled', 'Enable'),
            switchRow(s, 'nc-quick-settings', 'Also style quick settings'),
            spinRow(s, 'nc-opacity', 'Panel opacity (%)', 30, 100),
        ]);
        group(extras, 'File operations', 'File Operation Styler: a progress card while Files copies or moves.', [
            switchRow(s, 'fileop-enabled', 'Enable'),
            switchRow(s, 'fileop-bar', 'Show the progress bar'),
            switchRow(s, 'fileop-all-apps', 'Also for other apps that report progress (downloads)'),
        ]);
        group(extras, 'Disk usage', 'Enhanced Disk Usage: disks with styled usage bars in the top bar.', [
            switchRow(s, 'disk-enabled', 'Enable'),
            switchRow(s, 'disk-show-percent', 'Show the system disk % next to the icon'),
            spinRow(s, 'disk-full-percent', 'Turn red when used (%)', 50, 100),
            switchRow(s, 'disk-gloss', 'Gloss on the bars'),
            stringRow(s, 'disk-normal-start', 'Bar colour start'),
            stringRow(s, 'disk-normal-end', 'Bar colour end'),
            stringRow(s, 'disk-full-start', 'Full bar colour start'),
            stringRow(s, 'disk-full-end', 'Full bar colour end'),
        ]);

        // Opened from the dock or island menu: show that page.
        const showPage = () => {
            const name = s.get_string('prefs-page');
            if (!name)
                return;
            window.set_visible_page_name(name);
            s.set_string('prefs-page', '');
        };
        showPage();
        const pageId = s.connect('changed::prefs-page', showPage);
        window.connect('close-request', () => {
            s.disconnect(pageId);
            return false;
        });
    }
}
