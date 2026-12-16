// SPDX-License-Identifier: GPL-3.0-or-later
//
// Search sources for the Siri launcher: apps, actions, Settings pages,
// folders, files (a small background index of your home folder),
// clipboard history and a calculator. No eval(): the calculator has its
// own parser.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {fold} from './util.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

// ---- scoring ----------------------------------------------------------

/** 0 = no match; higher is better. `hay` and `q` are already folded. */
export function score(hay, q) {
    if (!q)
        return 1;
    if (!hay)
        return 0;
    const words = q.split(/\s+/).filter(Boolean);
    let total = 0;
    for (const w of words) {
        let s = 0;
        if (hay.startsWith(w))
            s = 100;
        else if (new RegExp(`(^|[\\s\\-_./])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(hay))
            s = 70;
        else if (hay.includes(w))
            s = 40;
        else if (words.length === 1 && w.length >= 2 && acronym(hay).startsWith(w))
            s = 55;
        if (s === 0)
            return 0;
        total += s;
    }
    return total / words.length;
}

function acronym(text) {
    return text.split(/[\s\-_.]+/).filter(Boolean).map(p => p[0]).join('');
}

// ---- calculator -------------------------------------------------------

export function calculate(input) {
    const text = String(input).replace(/×/g, '*').replace(/÷/g, '/').replace(/,/g, '.').replace(/\s+/g, '');
    if (!/^[\d.+\-*/()%^]+$/.test(text) || !/\d/.test(text) || !/[+\-*/%^]/.test(text.replace(/^-/, '')))
        return null;
    const tokens = text.match(/\d+\.?\d*|\.\d+|[+\-*/()%^]/g);
    if (!tokens || tokens.join('') !== text)
        return null;
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    // expr := term (('+'|'-') term)*
    const expr = () => {
        let v = term();
        while (peek() === '+' || peek() === '-')
            v = next() === '+' ? v + term() : v - term();
        return v;
    };
    const term = () => {
        let v = power();
        while (peek() === '*' || peek() === '/' || peek() === '%') {
            const op = next();
            const r = power();
            v = op === '*' ? v * r : op === '/' ? v / r : v % r;
        }
        return v;
    };
    const power = () => {
        const base = unary();
        if (peek() === '^') {
            next();
            return Math.pow(base, power());
        }
        return base;
    };
    const unary = () => {
        if (peek() === '-') {
            next();
            return -unary();
        }
        if (peek() === '+') {
            next();
            return unary();
        }
        return atom();
    };
    const atom = () => {
        const t = next();
        if (t === '(') {
            const v = expr();
            if (next() !== ')')
                throw new Error('paren');
            return v;
        }
        const v = Number(t);
        if (Number.isNaN(v))
            throw new Error('number');
        return v;
    };
    try {
        const v = expr();
        if (pos !== tokens.length || !Number.isFinite(v))
            return null;
        return Number.parseFloat(v.toPrecision(12)).toString();
    } catch (e) {
        return null;
    }
}

// ---- apps -------------------------------------------------------------

export function installedApps(ignoreAccents) {
    const system = Shell.AppSystem.get_default();
    const apps = [];
    for (const info of system.get_installed()) {
        try {
            if (!info.should_show())
                continue;
            const app = system.lookup_app(info.get_id());
            if (!app)
                continue;
            const keywords = (info.get_keywords?.() ?? []).join(' ');
            apps.push({
                app,
                name: app.get_name(),
                key: fold(app.get_name(), ignoreAccents),
                extra: fold(`${info.get_generic_name?.() ?? ''} ${keywords} ${info.get_executable?.() ?? ''}`, ignoreAccents),
                description: app.get_description() ?? '',
            });
        } catch (e) {
            // broken .desktop file
        }
    }
    apps.sort((a, b) => a.name.localeCompare(b.name));
    return apps;
}

export function recentApps(count) {
    try {
        return Shell.AppUsage.get_default().get_most_used().slice(0, count);
    } catch (e) {
        return [];
    }
}

// ---- actions and settings --------------------------------------------

function spawn(argv) {
    try {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    } catch (e) {
        console.error(`LinHawk: cannot run ${argv[0]}: ${e.message}`);
    }
}

function settingsPage(panel) {
    return () => spawn(['gnome-control-center', panel]);
}

export function actions(openLaunchpad) {
    const sys = SystemActions.getDefault();
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const list = [
        {title: 'Launchpad', subtitle: 'All your apps', icon: 'view-app-grid-symbolic', keys: 'launchpad apps applications all grid', run: openLaunchpad},
        {title: 'Shut down', subtitle: 'Power off the computer', icon: 'system-shutdown-symbolic', keys: 'shut down shutdown power off turn off desligar', run: () => sys.activatePowerOff()},
        {title: 'Restart', subtitle: 'Restart the computer', icon: 'system-reboot-symbolic', keys: 'restart reboot reiniciar', run: () => sys.activateRestart()},
        {title: 'Sleep', subtitle: 'Suspend', icon: 'weather-clear-night-symbolic', keys: 'sleep suspend', run: () => sys.activateSuspend()},
        {title: 'Lock', subtitle: 'Lock the screen', icon: 'system-lock-screen-symbolic', keys: 'lock screen bloquear', run: () => sys.activateLockScreen()},
        {title: 'Sign out', subtitle: 'Log out of this session', icon: 'system-log-out-symbolic', keys: 'sign out log out logout', run: () => sys.activateLogout()},
        {title: 'Screenshot', subtitle: 'Take a screenshot', icon: 'camera-photo-symbolic', keys: 'screenshot screen capture print', run: () => Main.screenshotUI?.open?.()},
        {
            title: 'Dark mode', subtitle: 'Switch between dark and light style', icon: 'weather-clear-night-symbolic',
            keys: 'dark mode light mode theme night',
            run: () => iface.set_string('color-scheme',
                iface.get_string('color-scheme') === 'prefer-dark' ? 'default' : 'prefer-dark'),
        },
        {title: 'Empty trash', subtitle: 'Open the trash', icon: 'user-trash-symbolic', keys: 'trash bin recycle empty lixeira', run: () => openUri('trash:///')},
    ];
    const pages = [
        ['Wi-Fi', 'wifi wi-fi wireless network internet', 'network-wireless-symbolic', 'wifi'],
        ['Network', 'network ethernet vpn proxy', 'network-wired-symbolic', 'network'],
        ['Bluetooth', 'bluetooth devices headphones', 'bluetooth-symbolic', 'bluetooth'],
        ['Displays', 'display displays monitor resolution scale night light', 'video-display-symbolic', 'display'],
        ['Sound', 'sound audio volume speaker microphone', 'audio-speakers-symbolic', 'sound'],
        ['Power', 'power battery energy', 'battery-good-symbolic', 'power'],
        ['Appearance', 'appearance background wallpaper accent dark', 'preferences-desktop-wallpaper-symbolic', 'background'],
        ['Notifications', 'notifications do not disturb', 'preferences-system-notifications-symbolic', 'notifications'],
        ['Apps', 'apps applications default apps startup', 'view-app-grid-symbolic', 'applications'],
        ['Privacy', 'privacy security location camera', 'preferences-system-privacy-symbolic', 'privacy'],
        ['Keyboard', 'keyboard shortcuts input language', 'input-keyboard-symbolic', 'keyboard'],
        ['Mouse & Touchpad', 'mouse touchpad pointer', 'input-mouse-symbolic', 'mouse'],
        ['Printers', 'printers printer', 'printer-symbolic', 'printers'],
        ['Users', 'users accounts password', 'system-users-symbolic', 'user-accounts'],
        ['Date & Time', 'date time clock timezone', 'preferences-system-time-symbolic', 'datetime'],
        ['System / About', 'about system info update', 'computer-symbolic', 'system'],
    ];
    for (const [title, keys, icon, panel] of pages)
        list.push({title, subtitle: 'Settings', icon, keys: `${keys} settings`, run: settingsPage(panel)});
    return list;
}

export function openUri(uri) {
    try {
        Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
    } catch (e) {
        console.error(`LinHawk: cannot open ${uri}: ${e.message}`);
    }
}

export function folders() {
    const dirs = [
        ['Home', GLib.get_home_dir(), 'user-home-symbolic'],
        ['Desktop', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP), 'user-desktop-symbolic'],
        ['Documents', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS), 'folder-documents-symbolic'],
        ['Downloads', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD), 'folder-download-symbolic'],
        ['Music', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC), 'folder-music-symbolic'],
        ['Pictures', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES), 'folder-pictures-symbolic'],
        ['Videos', GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS), 'folder-videos-symbolic'],
    ];
    return dirs.filter(([, path]) => path).map(([title, path, icon]) => ({
        title, subtitle: path, icon, uri: Gio.File.new_for_path(path).get_uri(),
    }));
}

// ---- file index -------------------------------------------------------

const SKIP = new Set(['node_modules', 'snap', '__pycache__', 'venv', 'site-packages', 'target', 'build', 'dist']);
const MAX_ENTRIES = 40000;
const MAX_DEPTH = 5;
const REFRESH_US = 15 * 60 * 1e6;

export class FileIndex {
    constructor(ignoreAccents) {
        this._ignoreAccents = ignoreAccents;
        this.entries = [];
        this._builtAt = 0;
        this._building = false;
        this._cancellable = null;
    }

    refresh() {
        if (this._building || GLib.get_monotonic_time() - this._builtAt < REFRESH_US && this._builtAt)
            return;
        this._build().catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`LinHawk file index: ${e.message}`);
        });
    }

    async _build() {
        this._building = true;
        this._cancellable = new Gio.Cancellable();
        const home = GLib.get_home_dir();
        const found = [];
        const queue = [[Gio.File.new_for_path(home), 0]];
        const attrs = 'standard::name,standard::type,standard::is-hidden,standard::fast-content-type,time::modified';
        while (queue.length && found.length < MAX_ENTRIES) {
            const [dir, depth] = queue.shift();
            let enumerator;
            try {
                enumerator = await dir.enumerate_children_async(attrs,
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, this._cancellable);
            } catch (e) {
                if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw e;
                continue;
            }
            for (;;) {
                const infos = await enumerator.next_files_async(200, GLib.PRIORITY_LOW, this._cancellable);
                if (!infos.length)
                    break;
                for (const info of infos) {
                    const name = info.get_name();
                    if (info.get_is_hidden() || name.startsWith('.'))
                        continue;
                    const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
                    const file = dir.get_child(name);
                    found.push({
                        name,
                        key: fold(name, this._ignoreAccents),
                        uri: file.get_uri(),
                        path: file.get_path(),
                        isDir,
                        type: info.get_attribute_string('standard::fast-content-type') ?? '',
                        mtime: info.get_attribute_uint64('time::modified'),
                    });
                    if (isDir && depth < MAX_DEPTH && !SKIP.has(name))
                        queue.push([file, depth + 1]);
                }
            }
            await enumerator.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
        }
        this.entries = found;
        this._builtAt = GLib.get_monotonic_time();
        this._building = false;
    }

    search(q, limit) {
        const results = [];
        for (const e of this.entries) {
            const s = score(e.key, q);
            if (s > 0)
                results.push([s + (e.isDir ? 5 : 0), e]);
        }
        results.sort((a, b) => b[0] - a[0] || Number(b[1].mtime) - Number(a[1].mtime));
        return results.slice(0, limit).map(r => r[1]);
    }

    recent(limit) {
        return this.entries.filter(e => !e.isDir)
            .sort((a, b) => Number(b.mtime) - Number(a.mtime)).slice(0, limit);
    }

    destroy() {
        this._cancellable?.cancel();
        this.entries = [];
    }
}

export function fileIcon(entry) {
    if (entry.isDir)
        return Gio.ThemedIcon.new('folder');
    try {
        return Gio.content_type_get_icon(entry.type || 'application/octet-stream');
    } catch (e) {
        return Gio.ThemedIcon.new('text-x-generic');
    }
}

// ---- clipboard history -----------------------------------------------

export class ClipboardHistory {
    constructor(size) {
        this.size = size;
        this.items = [];
        this._selection = global.display.get_selection();
        this._id = this._selection.connect('owner-changed', (_s, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._read();
        });
    }

    _read() {
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
            if (!text || !text.trim() || text.length > 100000)
                return;
            this.items = [text, ...this.items.filter(t => t !== text)].slice(0, this.size);
        });
    }

    copy(text) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    }

    destroy() {
        if (this._id)
            this._selection.disconnect(this._id);
        this._id = 0;
        this.items = [];
    }
}
