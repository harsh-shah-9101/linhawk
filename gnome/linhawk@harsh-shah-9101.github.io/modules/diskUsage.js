// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Enhanced Disk Usage": a drive icon in the top bar opens a list of
// your disks with the mod's styled usage bars: a rounded green gradient
// (#2ECC71 -> #27AE60) that turns red (#E74C3C -> #C0392B) when the disk is
// almost full, a gloss highlight, a soft border, and the text
// "<free> free | <used> used" over "<total> Total" with "used" in bold.
// The bars fill with an animation every time the menu opens.
// Click a disk to open it in Files.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {cssColor, parseColor, vertical} from '../lib/util.js';

Gio._promisify(Gio.File.prototype, 'query_filesystem_info_async');

const BAR_WIDTH = 260;
const BAR_HEIGHT = 12;

function escape(text) {
    return GLib.markup_escape_text(String(text), -1);
}

async function usage(file) {
    const info = await file.query_filesystem_info_async('filesystem::size,filesystem::free',
        GLib.PRIORITY_DEFAULT, null);
    const size = Number(info.get_attribute_uint64('filesystem::size'));
    const free = Number(info.get_attribute_uint64('filesystem::free'));
    return {size, free, used: Math.max(size - free, 0)};
}

const DriveItem = GObject.registerClass(
class DriveItem extends PopupMenu.PopupBaseMenuItem {
    _init(settings, {name, gicon, file}) {
        super._init({style_class: 'linhawk-disk-item'});
        this._settings = settings;
        this._file = file;

        const icon = new St.Icon({gicon, icon_size: 32, style_class: 'linhawk-disk-icon', y_align: Clutter.ActorAlign.CENTER});
        this.add_child(icon);
        const box = new St.BoxLayout({...vertical(), x_expand: true, style_class: 'linhawk-disk-box'});
        box.add_child(new St.Label({text: name, style_class: 'linhawk-disk-name'}));

        this._track = new St.Widget({
            style_class: 'linhawk-disk-track', width: BAR_WIDTH + 2, height: BAR_HEIGHT + 2,
        });
        this._fill = new St.Widget({style_class: 'linhawk-disk-fill', width: 0, height: BAR_HEIGHT});
        this._gloss = new St.Widget({style_class: 'linhawk-disk-gloss', height: Math.round(BAR_HEIGHT / 2), width: 0});
        this._track.add_child(this._fill);
        if (settings.get_boolean('disk-gloss'))
            this._track.add_child(this._gloss);
        box.add_child(this._track);

        this._text = new St.Label({text: '…', style_class: 'linhawk-disk-text'});
        box.add_child(this._text);
        this.add_child(box);
    }

    activate(event) {
        try {
            Gio.AppInfo.launch_default_for_uri(this._file.get_uri(), global.create_app_launch_context(0, -1));
        } catch (e) {
            console.error(`LinHawk disk usage: ${e.message}`);
        }
        super.activate(event);
    }

    async refresh(delay) {
        let u;
        try {
            u = await usage(this._file);
        } catch (e) {
            this._text.text = 'Not available';
            return;
        }
        if (!this._track.get_stage())
            return;
        const s = this._settings;
        const fraction = u.size > 0 ? u.used / u.size : 0;
        const full = fraction * 100 >= s.get_int('disk-full-percent');
        const start = parseColor(s.get_string(full ? 'disk-full-start' : 'disk-normal-start'));
        const end = parseColor(s.get_string(full ? 'disk-full-end' : 'disk-normal-end'));
        this._fill.style = 'background-gradient-direction: horizontal;' +
            `background-gradient-start: ${cssColor(start)}; background-gradient-end: ${cssColor(end)};`;

        const f = GLib.format_size(u.free);
        const used = GLib.format_size(u.used);
        const total = GLib.format_size(u.size);
        this._text.clutter_text.set_markup(
            `${escape(f)} free | <b>${escape(used)} used</b>\n${escape(total)} Total`);

        const width = Math.max(Math.round(BAR_WIDTH * fraction), fraction > 0 ? BAR_HEIGHT : 0);
        this._fill.width = 0;
        this._gloss.width = 0;
        for (const actor of [this._fill, this._gloss]) {
            actor.ease({
                width, delay, duration: 700,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }
});

const DiskButton = GObject.registerClass(
class DiskButton extends PanelMenu.Button {
    _init(settings) {
        super._init(0.5, 'LinHawk disk usage');
        this._settings = settings;
        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        box.add_child(new St.Icon({icon_name: 'drive-harddisk-symbolic', style_class: 'system-status-icon'}));
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER, visible: settings.get_boolean('disk-show-percent')});
        box.add_child(this._label);
        this.add_child(box);
        this.menu.box.add_style_class_name('linhawk-disk-menu');
        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._rebuild();
        });
        this._updateLabel();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            this._updateLabel();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _drives() {
        const drives = [{
            name: 'Computer',
            gicon: Gio.ThemedIcon.new('drive-harddisk-system-symbolic'),
            file: Gio.File.new_for_path('/'),
        }];
        const seen = new Set(['/']);
        const home = GLib.get_home_dir();
        for (const mount of Gio.VolumeMonitor.get().get_mounts()) {
            try {
                if (mount.is_shadowed())
                    continue;
                const root = mount.get_root();
                const path = root.get_path();
                if (!path || seen.has(path))
                    continue;
                seen.add(path);
                drives.push({name: mount.get_name(), gicon: mount.get_symbolic_icon?.() ?? mount.get_icon(), file: root});
            } catch (e) {
                // a mount that went away
            }
        }
        if (!seen.has(home)) {
            drives.splice(1, 0, {
                name: 'Home', gicon: Gio.ThemedIcon.new('user-home-symbolic'), file: Gio.File.new_for_path(home),
            });
        }
        return drives;
    }

    _rebuild() {
        this.menu.removeAll();
        this._drives().forEach((drive, i) => {
            const item = new DriveItem(this._settings, drive);
            this.menu.addMenuItem(item);
            item.refresh(i * 90).catch(() => {});
        });
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Disk Usage Analyzer', () => {
            try {
                Gio.Subprocess.new(['baobab'], Gio.SubprocessFlags.NONE);
            } catch (e) {
                Main.notify('LinHawk', 'Install "baobab" (Disk Usage Analyzer) for this.');
            }
        });
    }

    async _updateLabel() {
        if (!this._label.visible)
            return;
        try {
            const u = await usage(Gio.File.new_for_path('/'));
            this._label.text = ` ${Math.round(100 * u.used / Math.max(u.size, 1))}%`;
        } catch (e) {
            this._label.text = '';
        }
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        super.destroy();
    }
});

export class DiskUsage {
    constructor(settings) {
        this._settings = settings;
    }

    enable() {
        this._button = new DiskButton(this._settings);
        Main.panel.addToStatusArea('linhawk-disk-usage', this._button, 1, 'right');
    }

    disable() {
        this._button?.destroy();
        this._button = null;
    }
}
