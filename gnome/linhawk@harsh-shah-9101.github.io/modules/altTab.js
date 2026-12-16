// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of the Windhawk mod "Alt+Tab Flip 3D": a 3D window switcher with
// live window clones.
//   itab      - Cover Flow on a glossy black floor with reflections, title and
//               app name centred below and a scroll bar (your style)
//   coverflow - Cover Flow over the blurred desktop
//   flip3d    - the Windows Vista stack, receding up and to the left
//
// Windows fly from their real positions into the layout, flip with eased
// 3D transitions, and the chosen one is activated when Alt is released.
// Geometry matches the mod: e.g. iTab box 0.30 W x 0.42 H, floor 0.14 H
// below the centre, side windows turned 60 degrees.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {vertical} from '../lib/util.js';

const BINDINGS = [
    'switch-applications', 'switch-applications-backward',
    'switch-windows', 'switch-windows-backward',
];

function primaryModifier(mask) {
    if (mask === 0)
        return 0;
    let primary = 1;
    while (mask > 1) {
        mask >>= 1;
        primary <<= 1;
    }
    return primary;
}

// Same window list as GNOME's own switcher.
function getWindows(workspace) {
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, workspace);
    return windows
        .map(w => (w.is_attached_dialog() ? w.get_transient_for() : w))
        .filter((w, i, a) => w && !w.skip_taskbar && a.indexOf(w) === i);
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

const CoverSwitcher = GObject.registerClass({
    GTypeName: 'LinHawkCoverSwitcher',
}, class CoverSwitcher extends St.Widget {
    _init(settings, onClosed) {
        super._init({
            reactive: true,
            can_focus: true,
            style_class: 'linhawk-switcher',
            opacity: 0,
        });
        this._settings = settings;
        this._onClosed = onClosed;
        this._style = settings.get_string('alttab-style');
        this._duration = settings.get_int('alttab-duration');
        this._selected = 0;
        this._items = [];
        this._grab = null;
        this._modifierMask = 0;
        this._showTimeoutId = 0;
        this._closing = false;

        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        this._monitor = monitor;
        this.set_position(monitor.x, monitor.y);
        this.set_size(monitor.width, monitor.height);
        this._W = monitor.width;
        this._H = monitor.height;

        this._buildBackground();

        this._stage = new St.Widget({width: this._W, height: this._H});
        this.add_child(this._stage);

        this._caption = new St.BoxLayout({
            ...vertical(),
            style_class: 'linhawk-switcher-caption',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._titleRow = new St.BoxLayout({style_class: 'linhawk-switcher-title-row', x_align: Clutter.ActorAlign.CENTER});
        this._iconBin = new St.Bin();
        this._title = new St.Label({style_class: 'linhawk-switcher-title'});
        this._title.clutter_text.ellipsize = 3; // PANGO_ELLIPSIZE_END
        this._titleRow.add_child(this._iconBin);
        this._titleRow.add_child(this._title);
        this._app = new St.Label({style_class: 'linhawk-switcher-app', x_align: Clutter.ActorAlign.CENTER});
        this._caption.add_child(this._titleRow);
        this._caption.add_child(this._app);
        this.add_child(this._caption);

        this._track = new St.Widget({style_class: 'linhawk-switcher-track'});
        this._thumb = new St.Widget({style_class: 'linhawk-switcher-thumb'});
        this._track.add_child(this._thumb);
        this.add_child(this._track);

        this._connectKeys();
        this.connect('scroll-event', (_a, event) => {
            const dir = event.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT)
                this._select(this._selected - 1);
            else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT)
                this._select(this._selected + 1);
            return Clutter.EVENT_STOP;
        });
        this.connect('destroy', () => this._onDestroy());
    }

    // ---- background -------------------------------------------------------
    _buildBackground() {
        if (this._style === 'itab') {
            this._background = new St.Widget({
                style_class: 'linhawk-switcher-floor',
                width: this._W,
                height: this._H,
            });
            // The glossy floor, from the horizon down.
            const floor = new St.Widget({
                style_class: 'linhawk-switcher-floor-sheen',
                y: Math.round(this._H / 2 + this._H * 0.14),
                width: this._W,
                height: Math.round(this._H / 2 - this._H * 0.14),
            });
            this._background.add_child(floor);
        } else {
            const dim = this._settings.get_int('alttab-dim') / 100;
            this._background = new St.Widget({
                width: this._W,
                height: this._H,
                style: `background-color: rgba(0, 0, 0, ${dim});`,
            });
            try {
                const blur = new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND, brightness: 0.75});
                if ('radius' in blur)
                    blur.radius = 40;
                else if ('sigma' in blur)
                    blur.sigma = 20;
                this._background.add_effect(blur);
            } catch (e) {
                // no blur: the dim layer alone
            }
        }
        this.add_child(this._background);
    }

    // ---- keyboard ---------------------------------------------------------
    _connectKeys() {
        if (Clutter.KeyController) {
            // GNOME 50+
            const keys = new Clutter.KeyController();
            keys.connect('key-press', controller => {
                const [, keysym, keycode] = controller.get_key();
                const [, pressed, latched, locked] = controller.get_state();
                return this._onKey(keysym, keycode, pressed | latched | locked);
            });
            keys.connect('modifier-change', controller => {
                const [, pressed, latched, locked] = controller.get_state();
                if (this._modifierMask && ((pressed | latched | locked) & this._modifierMask) === 0)
                    this._finish();
                return Clutter.EVENT_STOP;
            });
            this.add_action(keys);
        } else {
            // GNOME 46-49
            this.connect('key-press-event', (_a, event) =>
                this._onKey(event.get_key_symbol(), event.get_key_code(), event.get_state()));
            this.connect('key-release-event', () => {
                if (this._modifierMask) {
                    const [, , mods] = global.get_pointer();
                    if ((mods & this._modifierMask) === 0)
                        this._finish();
                }
                return Clutter.EVENT_STOP;
            });
        }
    }

    _onKey(keysym, keycode, state) {
        const action = global.display.get_keybinding_action(keycode, state);
        const A = Meta.KeyBindingAction;
        if (action === A.SWITCH_WINDOWS || action === A.SWITCH_APPLICATIONS || action === A.SWITCH_GROUP)
            this._select(this._selected + 1);
        else if (action === A.SWITCH_WINDOWS_BACKWARD || action === A.SWITCH_APPLICATIONS_BACKWARD ||
                 action === A.SWITCH_GROUP_BACKWARD)
            this._select(this._selected - 1);
        else if (keysym === Clutter.KEY_Left || keysym === Clutter.KEY_Up)
            this._select(this._selected - 1);
        else if (keysym === Clutter.KEY_Right || keysym === Clutter.KEY_Down || keysym === Clutter.KEY_Tab)
            this._select(this._selected + 1);
        else if (keysym === Clutter.KEY_ISO_Left_Tab)
            this._select(this._selected - 1);
        else if (keysym === Clutter.KEY_Escape)
            this._close();
        else if (keysym === Clutter.KEY_Return || keysym === Clutter.KEY_KP_Enter || keysym === Clutter.KEY_space)
            this._finish();
        else if (keysym === Clutter.KEY_q || keysym === Clutter.KEY_w)
            this._closeSelectedWindow();
        return Clutter.EVENT_STOP;
    }

    // ---- show -------------------------------------------------------------
    show(backward, mask) {
        const workspace = this._settings.get_boolean('alttab-current-workspace')
            ? global.workspace_manager.get_active_workspace()
            : null;
        const windows = getWindows(workspace);
        if (windows.length === 0)
            return false;

        Main.uiGroup.add_child(this);
        this._grab = Main.pushModal(this);
        // Another grab is active (e.g. a menu): behave like GNOME and give up.
        if (!(this._grab.get_seat_state() & Clutter.GrabState.KEYBOARD)) {
            this._popModal();
            Main.uiGroup.remove_child(this);
            return false;
        }
        this._modifierMask = primaryModifier(mask);

        windows.forEach((win, index) => this._items.push(this._createItem(win, index)));
        this._selected = backward ? windows.length - 1 : Math.min(1, windows.length - 1);

        // Released Alt before we got here: switch without showing anything.
        if (this._modifierMask) {
            const [, , mods] = global.get_pointer();
            if ((mods & this._modifierMask) === 0) {
                this._finish(true);
                return true;
            }
        }

        // Fast Alt+Tab users should not see a flash (the mod's showDelay).
        this._showTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 90, () => {
            this._showTimeoutId = 0;
            this._reveal();
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    _reveal() {
        this.ease({opacity: 255, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._layout(true);
    }

    _createItem(win, index) {
        const actor = win.get_compositor_private();
        const frame = win.get_frame_rect();
        const buffer = win.get_buffer_rect();
        const srcW = Math.max(actor?.width ?? frame.width, 1);
        const srcH = Math.max(actor?.height ?? frame.height, 1);
        const box = this._box();
        const fit = Math.min(box.w / srcW, box.h / srcH, 1);
        const w = Math.round(srcW * fit);
        const h = Math.round(srcH * fit);

        const container = new St.Widget({reactive: true, width: w, height: h});
        container.set_pivot_point(0.5, this._style === 'flip3d' ? 0.5 : 1.0);

        if (actor) {
            const clone = new Clutter.Clone({source: actor, width: w, height: h});
            container.add_child(clone);
            if (this._style === 'itab') {
                const reflection = new Clutter.Clone({source: actor, width: w, height: h, y: h, opacity: 95});
                reflection.set_pivot_point(0.5, 0.5);
                reflection.scale_y = -1;
                container.add_child(reflection);
                const fade = new St.Widget({style_class: 'linhawk-switcher-reflection-fade', y: h, width: w, height: h});
                container.add_child(fade);
            }
        }
        const shade = new St.Widget({style: 'background-color: black;', width: w, height: h, opacity: 0});
        container.add_child(shade);

        container.connect('button-release-event', () => {
            this._selected = index;
            this._finish();
            return Clutter.EVENT_STOP;
        });

        this._stage.add_child(container);

        // Start where the window really is, so it flies into the layout.
        const mx = this._monitor.x;
        const my = this._monitor.y;
        const realScale = buffer.width / Math.max(w, 1);
        container.set_scale(realScale, realScale);
        const pivotY = this._style === 'flip3d' ? 0.5 : 1.0;
        container.set_position(
            buffer.x - mx + buffer.width / 2 - w / 2,
            buffer.y - my + buffer.height * pivotY - h * pivotY);
        if (win.minimized)
            container.opacity = 0;

        return {win, container, shade, w, h};
    }

    _box() {
        switch (this._style) {
        case 'flip3d':
            return {w: this._W * 0.48, h: this._H * 0.50};
        case 'coverflow':
            return {w: this._W * 0.42, h: this._H * 0.55};
        default:
            return {w: this._W * 0.30, h: this._H * 0.42};
        }
    }

    // ---- layout -----------------------------------------------------------
    _pose(index) {
        const n = this._items.length;
        const W = this._W;
        const H = this._H;
        const focal = W * 0.95;
        const pose = {x: 0, y: 0, z: 0, angle: 0, brightness: 1, opacity: 1};

        if (this._style === 'flip3d') {
            const box = this._box();
            const density = Math.min(1, 7 / Math.max(n - 1, 1));
            const slot = ((index - this._selected) % n + n) % n;
            pose.x = W * 0.12 - slot * W * 0.065 * density;
            pose.y = H * 0.05 - slot * H * 0.04 * density;
            pose.z = slot * W * 0.07 * density;
            pose.angle = 30;   // right edge recedes, as in Vista
            pose.brightness = 1 - Math.min(slot * 0.07, 0.55);
            pose.order = -slot;
            pose.box = box;
        } else {
            const rel = index - this._selected;
            const dist = Math.abs(rel);
            const inner = Math.min(dist, 1);
            const outer = Math.max(dist - 1, 0);
            const side = rel < 0 ? -1 : 1;
            const box = this._box();
            if (this._style === 'itab') {
                pose.x = side * (inner * box.w * 0.80 + outer * box.w * 0.19);
                pose.floor = H * 0.14;
                pose.z = inner * box.w * 0.40 + outer * W * 0.012;
                pose.angle = -clamp(rel, -1, 1) * 60;
                pose.brightness = 1 - inner * 0.1 - Math.min(outer * 0.03, 0.3);
                pose.opacity = clamp(10 - dist, 0, 1);
            } else {
                pose.x = side * (inner * W * 0.27 + outer * W * 0.075);
                pose.y = -H * 0.02;
                pose.z = inner * W * 0.22 + outer * W * 0.01;
                pose.angle = -clamp(rel, -1, 1) * 50;
                pose.brightness = 1 - inner * 0.2 - Math.min(outer * 0.04, 0.3);
                pose.opacity = clamp(8 - dist, 0, 1);
            }
            pose.order = -dist;
        }
        pose.depth = focal / Math.max(focal + pose.z, 1);
        return pose;
    }

    _layout(first = false) {
        const W = this._W;
        const H = this._H;
        const duration = first ? Math.round(this._duration * 1.1) : this._duration;
        const order = [];

        this._items.forEach((item, index) => {
            const p = this._pose(index);
            const {container, w, h} = item;
            const scale = p.depth;
            let x, y;
            if (this._style === 'itab') {
                // Bottom centre on the (projected) floor.
                x = W / 2 + p.x * p.depth - w / 2;
                y = H / 2 + p.floor * p.depth - h;
            } else {
                x = W / 2 + p.x * p.depth - w / 2;
                y = H / 2 + p.y * p.depth - h / 2;
            }
            container.ease({
                x, y,
                scale_x: scale,
                scale_y: scale,
                rotation_angle_y: p.angle,
                opacity: Math.round(255 * p.opacity),
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            item.shade.ease({
                opacity: Math.round(255 * (1 - p.brightness)),
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            order.push([p.order, container]);
        });

        // Paint far windows first.
        order.sort((a, b) => a[0] - b[0]);
        for (const [, actor] of order)
            this._stage.set_child_above_sibling(actor, null);

        this._updateCaption(duration);
    }

    _updateCaption(duration) {
        const item = this._items[this._selected];
        if (!item)
            return;
        const app = Shell.WindowTracker.get_default().get_window_app(item.win);
        const title = item.win.get_title() ?? '';
        this._title.text = title;
        this._app.text = this._style === 'itab' && app ? app.get_name() : '';
        this._app.visible = this._app.text.length > 0;
        this._iconBin.set_child(app ? app.create_icon_texture(28) : null);

        const H = this._H;
        const W = this._W;
        this._caption.set_width(Math.round(W * 0.7));
        this._caption.set_position(Math.round(W * 0.15),
            Math.round(this._style === 'itab' ? H / 2 + H * 0.14 + H * 0.42 * 0.5 : H * 0.88));

        // Scroll bar.
        const n = this._items.length;
        const trackW = Math.round(W * 0.22);
        this._track.visible = this._style === 'itab' && n > 1;
        this._track.set_size(trackW, 6);
        this._track.set_position(Math.round((W - trackW) / 2), this._caption.y + 74);
        const thumbW = Math.max(Math.round(trackW / Math.max(n, 1)), 24);
        this._thumb.set_size(thumbW, 6);
        this._thumb.ease({
            x: n > 1 ? Math.round((trackW - thumbW) * this._selected / (n - 1)) : 0,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _select(index) {
        const n = this._items.length;
        if (n === 0)
            return;
        this._selected = ((index % n) + n) % n;
        if (this._showTimeoutId) {
            GLib.source_remove(this._showTimeoutId);
            this._showTimeoutId = 0;
            this._reveal();
            return;
        }
        this._layout();
    }

    _closeSelectedWindow() {
        const item = this._items[this._selected];
        if (!item)
            return;
        item.win.delete(global.get_current_time());
    }

    // ---- finish -----------------------------------------------------------
    _finish(immediate = false) {
        if (this._closing)
            return;
        const item = this._items[this._selected];
        if (item)
            Main.activateWindow(item.win);
        this._close(immediate);
    }

    _close(immediate = false) {
        if (this._closing)
            return;
        this._closing = true;
        this._popModal();
        if (immediate || this.opacity === 0) {
            this.destroy();
            return;
        }
        this.ease({
            opacity: 0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }

    _popModal() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
    }

    _onDestroy() {
        if (this._showTimeoutId) {
            GLib.source_remove(this._showTimeoutId);
            this._showTimeoutId = 0;
        }
        this._popModal();
        this._onClosed?.();
    }
});

export class AltTab {
    constructor(settings) {
        this._settings = settings;
        this._popup = null;
    }

    enable() {
        // GNOME passes (display, window, binding) on some versions and
        // (display, window, event, binding) on others: take the binding
        // from wherever it is.
        for (const name of BINDINGS) {
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, (...args) => {
                const binding = args.find(a => a && typeof a.is_reversed === 'function');
                this._start(binding, name);
            });
        }
    }

    disable() {
        this._popup?.destroy();
        this._popup = null;
        // Give the bindings back to GNOME's own switcher.
        for (const name of BINDINGS) {
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL,
                Main.wm._startSwitcher.bind(Main.wm));
        }
    }

    _start(binding, name) {
        if (this._popup)
            return;
        const backward = binding ? binding.is_reversed() : name.endsWith('-backward');
        // Without the binding, assume Alt (GNOME's default).
        const mask = binding ? binding.get_mask() : Clutter.ModifierType.MOD1_MASK;
        let popup = null;
        try {
            popup = new CoverSwitcher(this._settings, () => {
                if (this._popup === popup)
                    this._popup = null;
            });
            this._popup = popup;
            if (!popup.show(backward, mask))
                popup.destroy();
        } catch (e) {
            console.error(`LinHawk Alt+Tab: ${e.message}\n${e.stack}`);
            Main.notifyError('LinHawk: Alt+Tab failed', e.message);
            popup?.destroy();
            this._popup = null;
        }
    }
}
