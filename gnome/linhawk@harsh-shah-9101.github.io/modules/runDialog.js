// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Modern Run Dialog": Super+R opens GNOME's run dialog (the one
// behind Alt+F2) restyled as a rounded, dark, translucent card. Type a
// command (e.g. "gnome-terminal", "nautilus ~/Downloads", or "r" to restart
// GNOME Shell on X11) and press Enter.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as RunDialogModule from 'resource:///org/gnome/shell/ui/runDialog.js';

export class RunDialog {
    constructor(settings) {
        this._settings = settings;
        this._dialog = null;
    }

    enable() {
        Main.wm.addKeybinding('run-shortcut', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._open());
    }

    disable() {
        Main.wm.removeKeybinding('run-shortcut');
        this._dialog?.destroy();
        this._dialog = null;
    }

    _open() {
        try {
            if (!this._dialog) {
                this._dialog = new RunDialogModule.RunDialog();
                this._dialog.dialogLayout?.add_style_class_name('linhawk-run-dialog');
                this._dialog.connect('destroy', () => (this._dialog = null));
            }
            this._dialog.open();
        } catch (e) {
            console.error(`LinHawk run dialog: ${e.message}`);
            Main.openRunDialog();
        }
    }
}
