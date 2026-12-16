// SPDX-License-Identifier: GPL-3.0-or-later
//
// LinHawk: Windhawk mods ported to GNOME Shell.
// Every module is isolated: one that fails to start is logged and skipped,
// the rest keep working. A module restarts when one of its settings changes.

import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WindowAnimations} from './modules/windowAnimations.js';
import {Wobbly} from './modules/wobbly.js';
import {AltTab} from './modules/altTab.js';
import {Dock} from './modules/dock.js';
import {Island} from './modules/island.js';
import {Charging} from './modules/charging.js';
import {ScreenCorners} from './modules/screenCorners.js';
import {Translucent} from './modules/translucent.js';
import {ShakeCursor} from './modules/shakeCursor.js';
import {RunDialog} from './modules/runDialog.js';
import {Siri} from './modules/siri.js';
import {NotificationCenter} from './modules/notifications.js';
import {FileOps} from './modules/fileOps.js';
import {DiskUsage} from './modules/diskUsage.js';

// prefix: settings keys starting with "<prefix>-" belong to the module.
// enabledKey: null = always on (the module checks its own keys live).
const MODULES = [
    {name: 'windowAnimations', Class: WindowAnimations, prefixes: ['genie', 'open', 'animation'], enabledKey: null},
    {name: 'wobbly', Class: Wobbly, prefixes: ['wobbly'], enabledKey: 'wobbly-enabled'},
    {name: 'altTab', Class: AltTab, prefixes: ['alttab'], enabledKey: 'alttab-enabled'},
    {name: 'dock', Class: Dock, prefixes: ['dock'], enabledKey: 'dock-enabled'},
    {name: 'island', Class: Island, prefixes: ['island'], enabledKey: 'island-enabled'},
    {name: 'charging', Class: Charging, prefixes: ['charging'], enabledKey: 'charging-enabled'},
    {name: 'corners', Class: ScreenCorners, prefixes: ['corners'], enabledKey: 'corners-enabled'},
    {name: 'translucent', Class: Translucent, prefixes: ['translucent'], enabledKey: 'translucent-enabled'},
    {name: 'shake', Class: ShakeCursor, prefixes: ['shake'], enabledKey: 'shake-enabled'},
    {name: 'run', Class: RunDialog, prefixes: ['run'], enabledKey: 'run-enabled'},
    {name: 'siri', Class: Siri, prefixes: ['siri'], enabledKey: 'siri-enabled'},
    {name: 'notifications', Class: NotificationCenter, prefixes: ['nc'], enabledKey: 'nc-enabled'},
    {name: 'fileOps', Class: FileOps, prefixes: ['fileop'], enabledKey: 'fileop-enabled'},
    {name: 'diskUsage', Class: DiskUsage, prefixes: ['disk'], enabledKey: 'disk-enabled'},
];

// Keys a running module reacts to by itself (no restart).
const LIVE_KEYS = ['charging-preview'];

export default class LinHawkExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._running = new Map();
        this._pending = new Map();
        for (const module of MODULES)
            this._start(module);
        this._settingsId = this._settings.connect('changed', (_s, key) => this._onChanged(key));
    }

    disable() {
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
        for (const id of this._pending.values())
            GLib.source_remove(id);
        this._pending.clear();
        for (const module of [...MODULES].reverse())
            this._stop(module);
        this._running = null;
        this._settings = null;
    }

    /** A running module by name, for modules that work together. */
    getModule(name) {
        return this._running?.get(name) ?? null;
    }

    /** Opens the LinHawk settings window on one page (dock, island, ...). */
    openSettings(page = '') {
        try {
            this._settings?.set_string('prefs-page', page);
            this.openPreferences();
        } catch (e) {
            console.error(`LinHawk: cannot open the settings: ${e.message}`);
        }
    }

    _start(module) {
        if (module.enabledKey && !this._settings.get_boolean(module.enabledKey))
            return;
        let instance = null;
        try {
            instance = new module.Class(this._settings, this);
            instance.enable();
            this._running.set(module.name, instance);
        } catch (e) {
            console.error(`LinHawk: module ${module.name} failed to start: ${e.message}\n${e.stack}`);
            // Clean up what it built before failing, and say so on screen.
            try {
                instance?.disable();
            } catch (e2) {
                // half built
            }
            const where = (e.stack ?? '').split('\n')[0].replace(/^.*\/(modules|lib)\//, '$1/');
            Main.notifyError(`LinHawk: “${module.name}” could not start`, `${e.message}\n${where}`);
        }
    }

    _stop(module) {
        const instance = this._running?.get(module.name);
        if (!instance)
            return;
        this._running.delete(module.name);
        try {
            instance.disable();
        } catch (e) {
            console.error(`LinHawk: module ${module.name} failed to stop: ${e.message}`);
        }
    }

    _onChanged(key) {
        if (LIVE_KEYS.includes(key))
            return;
        const module = MODULES.find(m => m.prefixes.some(p => key.startsWith(`${p}-`)));
        if (!module || (!module.enabledKey && this._running.has(module.name)))
            return;
        // Debounce: sliders fire many changes per second.
        const old = this._pending.get(module.name);
        if (old)
            GLib.source_remove(old);
        this._pending.set(module.name, GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._pending.delete(module.name);
            this._stop(module);
            this._start(module);
            return GLib.SOURCE_REMOVE;
        }));
    }
}
