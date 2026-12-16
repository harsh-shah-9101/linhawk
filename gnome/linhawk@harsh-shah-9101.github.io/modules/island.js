// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Mac Island & Dock" (the island): a Dynamic Island in the middle
// of the top bar that is always there.
//
//  - At rest it shows the clock (GNOME's own clock text and format), the
//    number of unread notifications and, while something plays, the cover
//    and dancing equaliser bars.
//  - Hover it and it springs open (EASE_OUT_BACK): the full date, what's
//    playing with previous / play-pause / next, a "Do not disturb" bell and
//    the control center button.
//  - Click it for the calendar and notifications (GNOME's date menu opens
//    under the island); the control center button opens quick settings.
//  - Right-click it for Control Center, Notifications and Island Settings.
//  - Styles: pill (Dynamic Island), notch (hangs from the top edge like a
//    MacBook's) and glass. Colour, opacity, height, corners and the
//    animation speed are in the settings ("Island" page).
// With "Replace the clock" off, the island sits next to GNOME's clock and
// only shows up while something plays.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {parseColor} from '../lib/util.js';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const BARS = 4;

class Player {
    constructor(busName, onChange) {
        this.busName = busName;
        this._onChange = onChange;
        this.status = 'Stopped';
        this.title = '';
        this.artist = '';
        this.artUrl = '';
        this.desktopEntry = '';
        this.identity = '';
        this.changedAt = 0;
        this._cancellable = new Gio.Cancellable();

        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.NONE, null, busName, MPRIS_PATH,
            'org.mpris.MediaPlayer2.Player', this._cancellable, (_o, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    return;
                }
                this._proxy.connect('g-properties-changed', () => this._sync());
                this._sync();
            });
        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.NONE, null, busName, MPRIS_PATH,
            'org.mpris.MediaPlayer2', this._cancellable, (_o, res) => {
                try {
                    this._root = Gio.DBusProxy.new_finish(res);
                } catch (e) {
                    return;
                }
                this.desktopEntry = this._root.get_cached_property('DesktopEntry')?.unpack() ?? '';
                this.identity = this._root.get_cached_property('Identity')?.unpack() ?? '';
                this._onChange();
            });
    }

    _sync() {
        const status = this._proxy.get_cached_property('PlaybackStatus')?.unpack() ?? 'Stopped';
        let meta = {};
        try {
            meta = this._proxy.get_cached_property('Metadata')?.recursiveUnpack() ?? {};
        } catch (e) {
            // malformed metadata
        }
        const artist = meta['xesam:artist'];
        this.title = String(meta['xesam:title'] ?? '');
        this.artist = Array.isArray(artist) ? artist.join(', ') : String(artist ?? '');
        this.artUrl = String(meta['mpris:artUrl'] ?? '');
        if (status !== this.status)
            this.changedAt = GLib.get_monotonic_time();
        this.status = status;
        this._onChange();
    }

    call(method) {
        this._proxy?.call(method, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    raise() {
        this._root?.call('Raise', null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    destroy() {
        this._cancellable.cancel();
        this._proxy = null;
        this._root = null;
    }
}

export class Island {
    constructor(settings, ext) {
        this._settings = settings;
        this._ext = ext;
        this._players = new Map();
        this._current = null;
        this._expanded = false;
        this._replace = settings.get_boolean('island-replace-clock');
        this._speed = Math.max(0.25, settings.get_int('island-speed') / 100);
        this._height = settings.get_int('island-height');
    }

    _ms(ms) {
        return Math.round(ms / this._speed);
    }

    enable() {
        this._dateMenu = Main.panel.statusArea.dateMenu ?? null;
        this._quick = Main.panel.statusArea.quickSettings ?? null;
        this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._build();

        this._nameWatchId = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus',
            'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
            Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
                const [name, , newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                if (newOwner)
                    this._addPlayer(name);
                else
                    this._removePlayer(name);
            });

        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, new GLib.VariantType('(as)'), Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                try {
                    const [names] = conn.call_finish(res).deepUnpack();
                    names.filter(n => n.startsWith(MPRIS_PREFIX)).forEach(n => this._addPlayer(n));
                } catch (e) {
                    console.error(`LinHawk island: ${e.message}`);
                }
            });
        this._update();
    }

    disable() {
        if (this._nameWatchId)
            Gio.DBus.session.signal_unsubscribe(this._nameWatchId);
        this._nameWatchId = 0;
        for (const p of this._players.values())
            p.destroy();
        this._players.clear();
        this._current = null;
        this._barsTimeline?.stop();
        this._barsTimeline = null;
        if (this._collapseId)
            GLib.source_remove(this._collapseId);
        this._collapseId = 0;
        this._closeMenu();
        this._clockSource?.disconnectObject(this);
        this._indicator?.disconnectObject(this);
        this._notifSettings?.disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);
        // Give GNOME its clock and its menu back.
        if (this._dateMenu) {
            if (this._savedSource)
                this._dateMenu.menu.sourceActor = this._savedSource;
            this._dateMenu.container.show();
        }
        this._savedSource = null;
        this._island?.destroy();
        this._island = null;
        this._notifSettings = null;
    }

    // ---- look ---------------------------------------------------------
    _islandStyle() {
        const s = this._settings;
        const style = s.get_string('island-style');
        const [r, g, b] = parseColor(s.get_string('island-color'), [0, 0, 0, 1]);
        const a = s.get_int('island-opacity') / 100;
        const h = this._height;
        const radius = Math.round(h * s.get_int('island-corner-radius') / 100);
        const fill = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
        let css = `min-height: ${h}px; background-color: ${fill}; color: ${this._textColor};` +
            ` padding: 0 ${Math.round(h * 0.45)}px 0 ${Math.round(h * 0.3)}px; spacing: ${Math.round(h * 0.3)}px;`;
        if (style === 'notch') {
            // Hangs from the top edge of the screen: as tall as the top
            // bar, only the bottom corners are round.
            const panelH = Math.max(h, Main.panel.height || 32);
            css = css.replace(`min-height: ${h}px;`, `min-height: ${panelH}px;`);
            css += ` border-radius: 0 0 ${radius}px ${radius}px;`;
        } else if (style === 'glass') {
            css += ` border-radius: ${radius}px; border: 1px solid rgba(255, 255, 255, 0.18);` +
                ' box-shadow: 0 2px 10px rgba(0, 0, 0, 0.30);';
        } else {
            css += ` border-radius: ${radius}px;`;
        }
        return css;
    }

    // ---- UI -------------------------------------------------------------
    _build() {
        const [tr, tg, tb] = parseColor(this._settings.get_string('island-text-color'), [1, 1, 1, 1]);
        this._textColor = `rgb(${Math.round(tr * 255)}, ${Math.round(tg * 255)}, ${Math.round(tb * 255)})`;
        this._dimText = `rgba(${Math.round(tr * 255)}, ${Math.round(tg * 255)}, ${Math.round(tb * 255)}, 0.6)`;
        const h = this._height;
        const iconSize = Math.round(h * 0.62);

        this._island = new St.BoxLayout({
            style_class: 'linhawk-island',
            style: this._islandStyle(),
            reactive: true,
            track_hover: true,
            y_align: this._settings.get_string('island-style') === 'notch'
                ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
        });

        // Leading: the cover / player icon, or the focused app's icon.
        this._art = new St.Bin({style_class: 'linhawk-island-art', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._island.add_child(this._art);
        this._appIcon = new St.Bin({y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._island.add_child(this._appIcon);

        // The clock.
        this._clock = new St.Label({
            style: `color: ${this._textColor}; font-weight: bold; font-size: ${Math.round(h * 0.5)}px;`,
            y_align: Clutter.ActorAlign.CENTER,
            visible: this._replace,
        });
        this._island.add_child(this._clock);

        // Expanding part: date, what's playing, controls.
        this._details = new St.BoxLayout({style_class: 'linhawk-island-details', y_align: Clutter.ActorAlign.CENTER});
        this._details.clip_to_allocation = true;
        this._date = new St.Label({
            style: `color: ${this._dimText}; font-size: ${Math.round(h * 0.46)}px; padding-right: 4px;`,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._details.add_child(this._date);

        this._media = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 4px;'});
        const text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'linhawk-island-text'});
        this._title = new St.Label({style: `color: ${this._textColor}; font-weight: bold; font-size: ${Math.round(h * 0.44)}px;`});
        this._artist = new St.Label({style: `color: ${this._dimText}; font-size: ${Math.round(h * 0.38)}px;`});
        for (const l of [this._title, this._artist])
            l.clutter_text.ellipsize = 3;
        text.add_child(this._title);
        text.add_child(this._artist);
        this._media.add_child(text);
        const button = (icon, onClick, box) => {
            const b = new St.Button({
                style_class: 'linhawk-island-button',
                style: `color: ${this._textColor};`,
                child: new St.Icon({icon_name: icon, icon_size: Math.round(h * 0.52)}),
                y_align: Clutter.ActorAlign.CENTER,
            });
            b.connect('clicked', onClick);
            box.add_child(b);
            return b;
        };
        button('media-skip-backward-symbolic', () => this._current?.call('Previous'), this._media);
        this._playButton = button('media-playback-pause-symbolic', () => this._current?.call('PlayPause'), this._media);
        button('media-skip-forward-symbolic', () => this._current?.call('Next'), this._media);
        this._details.add_child(this._media);

        this._tools = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER, style: 'spacing: 2px; padding-left: 4px;'});
        this._dndButton = button('preferences-system-notifications-symbolic', () => {
            const banners = this._notifSettings.get_boolean('show-banners');
            this._notifSettings.set_boolean('show-banners', !banners);
        }, this._tools);
        if (this._settings.get_boolean('island-control-center') && this._quick)
            button('emblem-system-symbolic', () => this._openQuickSettings(), this._tools);
        this._details.add_child(this._tools);

        this._details.width = 0;
        this._details.opacity = 0;
        this._island.add_child(this._details);

        // Equaliser.
        this._bars = new St.BoxLayout({style_class: 'linhawk-island-bars', y_align: Clutter.ActorAlign.CENTER, visible: false});
        this._barActors = [];
        for (let i = 0; i < BARS; i++) {
            const bar = new St.Widget({style_class: 'linhawk-island-bar', y_align: Clutter.ActorAlign.CENTER, height: 4});
            this._bars.add_child(bar);
            this._barActors.push(bar);
        }
        this._island.add_child(this._bars);
        const barMax = Math.round(h * 0.55);
        this._barsTimeline = new Clutter.Timeline({actor: this._island, duration: 1000, repeat_count: -1});
        this._barsTimeline.connect('new-frame', () => {
            const t = GLib.get_monotonic_time() / 1e6;
            this._barActors.forEach((bar, i) => {
                const v = 0.5 + 0.5 * Math.sin(t * (5.1 + i * 1.7) + i * 1.3) * Math.sin(t * (2.3 + i * 0.6));
                bar.height = Math.round(3 + (barMax - 3) * Math.abs(v));
            });
        });

        // Unread notifications.
        this._badge = new St.Label({
            style: 'background-color: #ff453a; color: #ffffff; border-radius: 999px; font-weight: bold;' +
                ` font-size: ${Math.round(h * 0.4)}px; padding: 0 ${Math.round(h * 0.2)}px;` +
                ` min-width: ${Math.round(h * 0.38)}px; text-align: center;`,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._island.add_child(this._badge);

        this._island.connect('notify::hover', () => this._onHover());
        this._island.connect('button-release-event', (_a, event) => {
            if (this._fromButton(event))
                return Clutter.EVENT_PROPAGATE;
            const button = event.get_button();
            if (button === Clutter.BUTTON_SECONDARY) {
                this._openMenu();
            } else if (button === Clutter.BUTTON_MIDDLE) {
                this._notifSettings.set_boolean('show-banners', !this._notifSettings.get_boolean('show-banners'));
            } else if (this._replace && this._dateMenu) {
                this._dateMenu.menu.toggle();
            } else {
                this._current?.raise();
            }
            return Clutter.EVENT_STOP;
        });
        this._island.connect('button-press-event', () => Clutter.EVENT_STOP);

        // Put it in the middle of the top bar.
        if (this._replace && this._dateMenu) {
            const box = this._dateMenu.container.get_parent() ?? Main.panel._centerBox;
            const index = box.get_children().indexOf(this._dateMenu.container);
            box.insert_child_at_index(this._island, Math.max(0, index));
            this._dateMenu.container.hide();
            // The calendar opens under the island.
            this._savedSource = this._dateMenu.menu.sourceActor;
            this._dateMenu.menu.sourceActor = this._island;

            this._clockSource = this._dateMenu._clockDisplay;
            this._clockSource?.connectObject('notify::text', () => this._syncClock(), this);
            this._indicator = this._dateMenu._indicator;
            this._indicator?.connectObject('notify::visible', () => this._syncBadge(), this);
            this._syncClock();
            this._syncBadge();
        } else {
            Main.panel._centerBox.add_child(this._island);
        }
        this._notifSettings.connectObject('changed::show-banners', () => this._syncDnd(), this);
        this._syncDnd();

        if (this._settings.get_boolean('island-show-app'))
            Shell.WindowTracker.get_default().connectObject('notify::focus-app', () => this._syncApp(), this);
        this._syncApp();

        // Spring in.
        this._island.set_pivot_point(0.5, 0.5);
        this._island.opacity = 0;
        this._island.scale_x = 0.6;
        this._island.ease({opacity: 255, scale_x: 1, duration: this._ms(420), mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    // True when the click was on one of the island's own buttons.
    _fromButton(event) {
        let actor = global.stage.get_event_actor?.(event) ?? event.get_source?.() ?? null;
        while (actor && actor !== this._island) {
            if (actor instanceof St.Button)
                return true;
            actor = actor.get_parent();
        }
        return false;
    }

    _syncClock() {
        const text = this._clockSource?.text ?? '';
        // GNOME's clock reads "Tue 16 Dec  14:32": the island shows the
        // time and keeps the date for when it opens.
        const match = text.match(/^(.*?)\s*(\d{1,2}[:∶.]\d{2}(?:[:∶.]\d{2})?(?:\s*[AaPp]\.?[Mm]\.?)?)\s*$/);
        if (match) {
            this._clock.text = match[2];
            this._date.text = match[1].trim();
        } else {
            this._clock.text = text.trim();
            this._date.text = '';
        }
        this._date.visible = this._date.text.length > 0;
        if (this._expanded)
            this._resizeDetails();
    }

    _syncBadge() {
        const show = this._settings.get_boolean('island-show-notifications');
        const count = this._indicator?.visible ? (this._indicator._count ?? 0) : 0;
        const visible = show && count > 0;
        this._badge.text = count > 99 ? '99+' : String(count);
        if (visible === this._badgeShown)
            return;
        this._badgeShown = visible;
        this._badge.set_pivot_point(0.5, 0.5);
        this._badge.remove_all_transitions();
        if (visible && !this._badge.visible) {
            this._badge.scale_x = this._badge.scale_y = 0.3;
            this._badge.opacity = 0;
            this._badge.visible = true;
        }
        this._badge.ease({
            scale_x: visible ? 1 : 0.3, scale_y: visible ? 1 : 0.3, opacity: visible ? 255 : 0,
            duration: this._ms(visible ? 320 : 180),
            mode: visible ? Clutter.AnimationMode.EASE_OUT_BACK : Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (this._badge && !this._badgeShown)
                    this._badge.visible = false;
            },
        });
    }

    _syncDnd() {
        const dnd = !this._notifSettings.get_boolean('show-banners');
        this._dndButton.child.icon_name = dnd
            ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic';
        this._dndButton.opacity = dnd ? 160 : 255;
    }

    _syncApp() {
        if (!this._settings.get_boolean('island-show-app') || this._current) {
            this._appIcon.visible = false;
            return;
        }
        const app = Shell.WindowTracker.get_default().focus_app;
        this._appIcon.set_child(app ? app.create_icon_texture(Math.round(this._height * 0.62)) : null);
        this._appIcon.visible = !!app;
    }

    _openQuickSettings() {
        this._quick?.menu?.toggle();
    }

    _openMenu() {
        this._closeMenu();
        const menu = new PopupMenu.PopupMenu(this._island, 0.5, St.Side.TOP);
        if (this._quick)
            menu.addAction('Control Center', () => this._openQuickSettings());
        if (this._dateMenu)
            menu.addAction('Calendar and Notifications', () => this._dateMenu.menu.open(BoxPointer.PopupAnimation.FULL));
        const dnd = new PopupMenu.PopupSwitchMenuItem('Do Not Disturb', !this._notifSettings.get_boolean('show-banners'));
        dnd.connect('toggled', (_i, on) => this._notifSettings.set_boolean('show-banners', !on));
        menu.addMenuItem(dnd);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction('Island Settings…', () => this._ext?.openSettings?.('island'));
        Main.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        this._menuManager = new PopupMenu.PopupMenuManager(this._island);
        this._menuManager.addMenu(menu);
        menu.connect('open-state-changed', (_m, open) => {
            if (!open) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    if (this._menu === menu)
                        this._closeMenu();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        this._menu = menu;
        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _closeMenu() {
        const menu = this._menu;
        this._menu = null;
        if (!menu)
            return;
        try {
            this._menuManager?.removeMenu(menu);
        } catch (e) {
            // already removed
        }
        menu.destroy();
        this._menuManager = null;
    }

    _onHover() {
        if (!this._settings.get_boolean('island-expand-on-hover'))
            return;
        if (this._collapseId) {
            GLib.source_remove(this._collapseId);
            this._collapseId = 0;
        }
        if (this._island.hover) {
            this._expand(true);
        } else {
            this._collapseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                this._collapseId = 0;
                this._expand(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _resizeDetails() {
        this._details.remove_transition('width');
        this._details.width = -1;
        const [, natural] = this._details.get_preferred_width(-1);
        this._details.width = natural;
    }

    _expand(open) {
        if (open === this._expanded || !this._island)
            return;
        this._expanded = open;
        this._details.remove_all_transitions();
        if (open) {
            this._media.visible = !!this._current;
            this._details.width = -1;
            const [, natural] = this._details.get_preferred_width(-1);
            this._details.width = 0;
            this._details.ease({
                width: natural,
                opacity: 255,
                duration: this._ms(420),
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        } else {
            this._details.ease({
                width: 0,
                opacity: 0,
                duration: this._ms(260),
                mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
            });
        }
    }

    // ---- players ------------------------------------------------------
    _addPlayer(name) {
        if (this._players.has(name))
            return;
        this._players.set(name, new Player(name, () => this._update()));
    }

    _removePlayer(name) {
        this._players.get(name)?.destroy();
        this._players.delete(name);
        this._update();
    }

    _pick() {
        const players = [...this._players.values()].filter(p => p.status !== 'Stopped' && (p.title || p.identity));
        const playing = players.filter(p => p.status === 'Playing');
        const pool = playing.length ? playing : players;
        pool.sort((a, b) => b.changedAt - a.changedAt);
        return pool[0] ?? null;
    }

    _update() {
        if (!this._island)
            return;
        const player = this._settings.get_boolean('island-show-media') ? this._pick() : null;
        const had = !!this._current;
        this._current = player;

        if (!player) {
            this._barsTimeline.stop();
            this._bars.visible = false;
            this._art.visible = false;
            this._artKey = null;
            this._syncApp();
            if (this._expanded)
                this._resizeDetails();
            // Next to GNOME's clock the island only lives while music plays.
            if (!this._replace && this._island.visible) {
                this._expand(false);
                this._island.ease({
                    opacity: 0, scale_x: 0.6, duration: this._ms(220),
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: () => {
                        if (this._island && !this._current)
                            this._island.visible = false;
                    },
                });
            }
            return;
        }

        this._title.text = player.title || player.identity;
        this._artist.text = player.artist;
        this._artist.visible = player.artist.length > 0;
        this._playButton.child.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._setArt(player);
        this._appIcon.visible = false;
        this._art.visible = true;
        this._bars.visible = true;

        const playing = player.status === 'Playing';
        this._bars.opacity = playing ? 255 : 90;
        if (playing && !this._barsTimeline.is_playing())
            this._barsTimeline.start();
        else if (!playing) {
            this._barsTimeline.stop();
            this._barActors.forEach(b => (b.height = 3));
        }
        if (this._expanded) {
            this._media.visible = true;
            this._resizeDetails();
        }

        if (!had || !this._island.visible) {
            // A little bounce when music starts, like the Dynamic Island.
            this._island.visible = true;
            this._island.set_pivot_point(0.5, 0.5);
            this._island.remove_all_transitions();
            if (this._island.opacity === 0)
                this._island.scale_x = 0.6;
            else
                this._island.scale_x = 0.92;
            this._island.ease({
                opacity: 255, scale_x: 1, duration: this._ms(380),
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        }
    }

    _setArt(player) {
        if (this._artKey === `${player.busName}|${player.artUrl}`)
            return;
        this._artKey = `${player.busName}|${player.artUrl}`;
        const size = Math.round(this._height * 0.72);
        let icon = null;
        if (player.artUrl.startsWith('file://')) {
            icon = new St.Icon({
                gicon: new Gio.FileIcon({file: Gio.File.new_for_uri(player.artUrl)}),
                icon_size: size,
                style_class: 'linhawk-island-cover',
            });
        } else {
            const app = player.desktopEntry
                ? Shell.AppSystem.get_default().lookup_app(`${player.desktopEntry}.desktop`)
                : null;
            icon = app ? app.create_icon_texture(size)
                : new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: Math.round(size * 0.8)});
        }
        this._art.set_child(icon);
    }
}
