// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Windows 11 Notification Center Styler" (WindowGlass theme):
// GNOME's notification + calendar panel (click the clock) and, optionally,
// the quick settings panel become dark glass cards with large rounded
// corners, glassy notification bubbles and calendar, and open with a
// small spring. Notification banners get the same glass look.
// The look itself is in stylesheet.css under .linhawk-nc.

import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class NotificationCenter {
    constructor(settings) {
        this._settings = settings;
        this._styled = [];
    }

    enable() {
        const alpha = this._settings.get_int('nc-opacity') / 100;
        const menus = [Main.panel.statusArea.dateMenu?.menu];
        if (this._settings.get_boolean('nc-quick-settings'))
            menus.push(Main.panel.statusArea.quickSettings?.menu);

        for (const menu of menus.filter(Boolean)) {
            const box = menu.box;
            if (!box)
                continue;
            const saved = box.style;
            box.add_style_class_name('linhawk-nc');
            box.style = `${saved ?? ''} background-color: rgba(24, 24, 28, ${alpha});`;
            menu.connectObject('open-state-changed', (_m, open) => {
                if (open)
                    this._spring(box);
            }, this);
            this._styled.push({menu, box, saved});
        }

        const banners = Main.messageTray?._bannerBin;
        if (banners) {
            banners.add_style_class_name('linhawk-nc-banners');
            this._banners = banners;
        }
    }

    disable() {
        for (const {menu, box, saved} of this._styled) {
            menu.disconnectObject(this);
            box.remove_style_class_name('linhawk-nc');
            box.style = saved;
            box.remove_all_transitions();
            box.set_scale(1, 1);
            box.translation_y = 0;
        }
        this._styled = [];
        this._banners?.remove_style_class_name('linhawk-nc-banners');
        this._banners = null;
    }

    _spring(box) {
        box.remove_all_transitions();
        box.set_pivot_point(0.5, 0);
        box.set_scale(0.96, 0.96);
        box.translation_y = -10;
        box.ease({
            scale_x: 1, scale_y: 1, translation_y: 0,
            duration: 320,
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });
    }
}
