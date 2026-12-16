/*
 * MPRIS media state for the island, from Plasma's own media controller
 * backend. Loaded through a Loader: if a Plasma release renames this
 * private module, only the media part of the island stops working.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import org.kde.plasma.private.mpris as Mpris

Item {
    id: media

    Mpris.Mpris2Model {
        id: mpris2Model
    }

    readonly property var player: mpris2Model.currentPlayer
    readonly property bool hasPlayer: player !== null && player !== undefined
                                      && (track.length > 0 || artist.length > 0)
    readonly property string track: player ? (player.track || "") : ""
    readonly property string artist: player ? (player.artist || "") : ""
    readonly property string artUrl: player ? String(player.artUrl || "") : ""
    readonly property string identity: player ? (player.identity || "") : ""
    readonly property string iconName: player ? (player.iconName || "") : ""
    readonly property bool playing: player ? player.playbackStatus === Mpris.PlaybackStatus.Playing : false
    readonly property bool canControl: player ? player.canControl === true : false
    readonly property bool canGoNext: player ? player.canGoNext === true : false
    readonly property bool canGoPrevious: player ? player.canGoPrevious === true : false

    function playPause() {
        if (player) {
            player.PlayPause();
        }
    }

    function next() {
        if (player) {
            player.Next();
        }
    }

    function previous() {
        if (player) {
            player.Previous();
        }
    }
}
