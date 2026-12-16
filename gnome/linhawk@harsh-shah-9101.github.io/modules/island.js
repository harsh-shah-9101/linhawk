// SPDX-License-Identifier: GPL-3.0-or-later
//
// Port of "Mac Island Dock" (island part): a Dynamic-Island style pill in
// the middle of the top bar. When something plays (Spotify, Firefox,
// Rhythmbox, any MPRIS player) it shows the cover or app icon and dancing
// equaliser bars. Hover it and it springs open (EASE_OUT_BACK) with the
// title, artist and previous / play-pause / next buttons. Click the cover
// to bring the player to the front.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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
    constructor(settings) {
        this._settings = settings;
        this._players = new Map();
        this._current = null;
        this._expanded = false;
    }

    enable() {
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
        this._island?.destroy();
        this._island = null;
    }

    // ---- UI -------------------------------------------------------------
    _build() {
        this._island = new St.BoxLayout({
            style_class: 'linhawk-island',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            opacity: 0,
        });

        this._art = new St.Bin({style_class: 'linhawk-island-art', reactive: true, y_align: Clutter.ActorAlign.CENTER});
        this._art.connect('button-release-event', () => {
            this._current?.raise();
            return Clutter.EVENT_STOP;
        });
        this._island.add_child(this._art);

        // Expanding part: title, artist, controls.
        this._details = new St.BoxLayout({style_class: 'linhawk-island-details', y_align: Clutter.ActorAlign.CENTER});
        this._details.clip_to_allocation = true;
        const text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'linhawk-island-text'});
        this._title = new St.Label({style_class: 'linhawk-island-title'});
        this._artist = new St.Label({style_class: 'linhawk-island-artist'});
        for (const l of [this._title, this._artist])
            l.clutter_text.ellipsize = 3;
        text.add_child(this._title);
        text.add_child(this._artist);
        this._details.add_child(text);

        const button = (icon, method) => {
            const b = new St.Button({
                style_class: 'linhawk-island-button',
                child: new St.Icon({icon_name: icon, icon_size: 14}),
                y_align: Clutter.ActorAlign.CENTER,
            });
            b.connect('clicked', () => this._current?.call(method));
            this._details.add_child(b);
            return b;
        };
        button('media-skip-backward-symbolic', 'Previous');
        this._playButton = button('media-playback-pause-symbolic', 'PlayPause');
        button('media-skip-forward-symbolic', 'Next');
        this._details.width = 0;
        this._details.opacity = 0;
        this._island.add_child(this._details);

        // Equaliser.
        this._bars = new St.BoxLayout({style_class: 'linhawk-island-bars', y_align: Clutter.ActorAlign.CENTER});
        this._barActors = [];
        for (let i = 0; i < BARS; i++) {
            const bar = new St.Widget({style_class: 'linhawk-island-bar', y_align: Clutter.ActorAlign.CENTER, height: 4});
            this._bars.add_child(bar);
            this._barActors.push(bar);
        }
        this._island.add_child(this._bars);

        this._barsTimeline = new Clutter.Timeline({actor: this._island, duration: 1000, repeat_count: -1});
        this._barsTimeline.connect('new-frame', () => {
            const t = GLib.get_monotonic_time() / 1e6;
            this._barActors.forEach((bar, i) => {
                const v = 0.5 + 0.5 * Math.sin(t * (5.1 + i * 1.7) + i * 1.3) * Math.sin(t * (2.3 + i * 0.6));
                bar.height = Math.round(3 + 11 * Math.abs(v));
            });
        });

        this._island.connect('notify::hover', () => {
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
        });

        const box = Main.panel._centerBox;
        box.add_child(this._island);
    }

    _expand(open) {
        if (open === this._expanded || !this._island)
            return;
        this._expanded = open;
        this._details.remove_all_transitions();
        if (open) {
            this._details.width = -1;
            const [, natural] = this._details.get_preferred_width(-1);
            this._details.width = 0;
            this._details.ease({
                width: natural,
                opacity: 255,
                duration: 420,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        } else {
            this._details.ease({
                width: 0,
                opacity: 0,
                duration: 260,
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
        this._current = player;

        if (!player) {
            if (this._island.visible) {
                this._expand(false);
                this._barsTimeline.stop();
                this._island.ease({
                    opacity: 0, scale_x: 0.6, duration: 220,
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

        const playing = player.status === 'Playing';
        this._bars.opacity = playing ? 255 : 90;
        if (playing && !this._barsTimeline.is_playing())
            this._barsTimeline.start();
        else if (!playing) {
            this._barsTimeline.stop();
            this._barActors.forEach(b => (b.height = 3));
        }

        if (!this._island.visible || this._island.opacity < 255) {
            this._island.visible = true;
            this._island.set_pivot_point(0.5, 0.5);
            if (this._island.opacity === 0)
                this._island.scale_x = 0.6;
            this._island.ease({
                opacity: 255, scale_x: 1, duration: 380,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        }
    }

    _setArt(player) {
        if (this._artKey === `${player.busName}|${player.artUrl}`)
            return;
        this._artKey = `${player.busName}|${player.artUrl}`;
        let icon = null;
        if (player.artUrl.startsWith('file://')) {
            icon = new St.Icon({
                gicon: new Gio.FileIcon({file: Gio.File.new_for_uri(player.artUrl)}),
                icon_size: 20,
                style_class: 'linhawk-island-cover',
            });
        } else {
            const app = player.desktopEntry
                ? Shell.AppSystem.get_default().lookup_app(`${player.desktopEntry}.desktop`)
                : null;
            icon = app ? app.create_icon_texture(20)
                : new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 16});
        }
        this._art.set_child(icon);
    }
}
