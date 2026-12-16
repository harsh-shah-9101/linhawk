/*
 * LinHawk Island - Plasma 6 applet.
 *
 * Port of the island of the Windhawk mods "Mac Island Dock" and "Dynamic
 * Island for Windows": a black pill in the middle of the top bar. At rest it
 * shows the clock, or the playing track with live bars; on hover it grows
 * (with a little spring) to show the date or the media controls; a click
 * opens a card with the cover art and the full controls.
 *
 * Put it between two flexible spacers in a top panel so it stays centred
 * (layout/apply-layout.sh does that).
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.components as PlasmaComponents3
import org.kde.kirigami as Kirigami

PlasmoidItem {
    id: root

    readonly property var media: mediaLoader.status === Loader.Ready ? mediaLoader.item : null
    readonly property bool mediaActive: Plasmoid.configuration.showMedia && media !== null && media.hasPlayer
    readonly property int animationDuration: Math.max(0, Plasmoid.configuration.animationDuration)
    readonly property color pillColor: Plasmoid.configuration.pillColor || "#000000"
    // Readable text on whatever pill colour was chosen.
    readonly property color onPill: (0.299 * pillColor.r + 0.587 * pillColor.g + 0.114 * pillColor.b) > 0.6
                                    ? "#000000" : "#ffffff"

    property date now: new Date()

    function timeText(date) {
        const format = Plasmoid.configuration.showSeconds
            ? Qt.locale().timeFormat(Locale.LongFormat)
            : Qt.locale().timeFormat(Locale.ShortFormat);
        return Qt.formatTime(date, format);
    }

    function dateText(date) {
        return Qt.formatDate(date, "ddd d MMM");
    }

    preferredRepresentation: compactRepresentation
    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    toolTipMainText: mediaActive ? media.track : dateText(now)
    toolTipSubText: mediaActive ? media.artist : timeText(now)

    Timer {
        interval: Plasmoid.configuration.showSeconds ? 1000 : 5000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: root.now = new Date()
    }

    Loader {
        id: mediaLoader
        source: "MediaSource.qml"
        onStatusChanged: {
            if (status === Loader.Error) {
                console.warn("LinHawk Island: Plasma's MPRIS module is unavailable, media display is off.");
            }
        }
    }

    compactRepresentation: Item {
        id: compact

        readonly property bool hovered: hoverHandler.hovered
        readonly property bool grown: Plasmoid.configuration.expandOnHover && hovered

        Layout.minimumWidth: pill.width + 4
        Layout.preferredWidth: pill.width + 4
        Layout.maximumWidth: pill.width + 4
        Layout.fillHeight: true

        HoverHandler {
            id: hoverHandler
        }

        Rectangle {
            id: pill

            anchors.centerIn: parent
            height: Math.max(compact.height - 6, Kirigami.Units.iconSizes.small + 4)
            width: content.implicitWidth + height * 0.9
            radius: height / 2
            color: root.pillColor

            Behavior on width {
                NumberAnimation {
                    duration: root.animationDuration
                    easing.type: Easing.OutBack
                    easing.overshoot: 1.1
                }
            }

            MouseArea {
                anchors.fill: parent
                onClicked: root.expanded = !root.expanded
            }

            Row {
                id: content
                anchors.centerIn: parent
                spacing: Kirigami.Units.smallSpacing * 2

                // Cover art (or the player's icon) while something plays.
                Kirigami.ShadowedImage {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.mediaActive && source.toString().length > 0
                    width: pill.height - 8
                    height: width
                    radius: width / 2
                    source: root.mediaActive ? root.media.artUrl : ""
                    fillMode: Image.PreserveAspectCrop
                }
                Kirigami.Icon {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.mediaActive && root.media.artUrl.length === 0
                    width: pill.height - 8
                    height: width
                    source: root.mediaActive ? (root.media.iconName || "media-playback-start") : ""
                }

                // Clock, with the date when grown.
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: Plasmoid.configuration.showClock && (!root.mediaActive || !compact.grown)
                    text: (compact.grown || Plasmoid.configuration.showDate && !root.mediaActive
                           ? root.dateText(root.now) + "  " : "") + root.timeText(root.now)
                    color: root.onPill
                    font.weight: Font.DemiBold
                    font.pixelSize: Math.round(pill.height * 0.48)
                }

                // Track title.
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.mediaActive
                    text: root.mediaActive
                          ? (compact.grown && root.media.artist.length > 0
                             ? root.media.track + "  ·  " + root.media.artist
                             : root.media.track)
                          : ""
                    color: root.onPill
                    font.pixelSize: Math.round(pill.height * 0.46)
                    elide: Text.ElideRight
                    width: Math.min(implicitWidth, compact.grown ? Kirigami.Units.gridUnit * 18 : Kirigami.Units.gridUnit * 9)
                }

                // Live bars while playing.
                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.mediaActive && root.media.playing && !compact.grown
                    spacing: 2
                    height: pill.height * 0.5

                    Repeater {
                        model: 4
                        delegate: Rectangle {
                            id: bar
                            required property int index
                            anchors.bottom: parent.bottom
                            width: 3
                            radius: 1.5
                            color: Kirigami.Theme.highlightColor
                            height: parent.height * 0.3

                            SequentialAnimation on height {
                                running: root.mediaActive && root.media.playing
                                loops: Animation.Infinite
                                NumberAnimation {
                                    to: bar.parent.height * (0.55 + 0.45 * ((bar.index * 37) % 10) / 10)
                                    duration: 260 + bar.index * 70
                                    easing.type: Easing.InOutSine
                                }
                                NumberAnimation {
                                    to: bar.parent.height * 0.25
                                    duration: 300 + bar.index * 50
                                    easing.type: Easing.InOutSine
                                }
                            }
                        }
                    }
                }

                // Controls when grown.
                Row {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.mediaActive && compact.grown && root.media.canControl
                    spacing: Kirigami.Units.smallSpacing

                    PillButton {
                        tint: root.onPill
                        iconName: "media-skip-backward"
                        enabled: root.mediaActive && root.media.canGoPrevious
                        onTriggered: root.media.previous()
                    }
                    PillButton {
                        tint: root.onPill
                        iconName: root.mediaActive && root.media.playing ? "media-playback-pause" : "media-playback-start"
                        onTriggered: root.media.playPause()
                    }
                    PillButton {
                        tint: root.onPill
                        iconName: "media-skip-forward"
                        enabled: root.mediaActive && root.media.canGoNext
                        onTriggered: root.media.next()
                    }
                }
            }
        }
    }

    fullRepresentation: ColumnLayout {
        Layout.preferredWidth: Kirigami.Units.gridUnit * 20
        Layout.minimumWidth: Kirigami.Units.gridUnit * 16
        spacing: Kirigami.Units.largeSpacing

        Kirigami.Heading {
            Layout.fillWidth: true
            level: 2
            text: Qt.formatDate(root.now, Qt.locale().dateFormat(Locale.LongFormat))
            wrapMode: Text.Wrap
        }
        PlasmaComponents3.Label {
            Layout.fillWidth: true
            text: root.timeText(root.now)
            opacity: 0.8
        }

        Kirigami.Separator {
            Layout.fillWidth: true
        }

        RowLayout {
            Layout.fillWidth: true
            visible: root.mediaActive
            spacing: Kirigami.Units.largeSpacing

            Kirigami.ShadowedImage {
                Layout.preferredWidth: Kirigami.Units.gridUnit * 5
                Layout.preferredHeight: Kirigami.Units.gridUnit * 5
                radius: Kirigami.Units.cornerRadius
                source: root.mediaActive ? root.media.artUrl : ""
                fillMode: Image.PreserveAspectCrop
                visible: root.mediaActive && root.media.artUrl.length > 0
            }

            ColumnLayout {
                Layout.fillWidth: true
                spacing: Kirigami.Units.smallSpacing

                Kirigami.Heading {
                    Layout.fillWidth: true
                    level: 3
                    text: root.mediaActive ? root.media.track : ""
                    elide: Text.ElideRight
                }
                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    text: root.mediaActive ? root.media.artist : ""
                    elide: Text.ElideRight
                    opacity: 0.8
                }
                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    text: root.mediaActive ? root.media.identity : ""
                    elide: Text.ElideRight
                    font: Kirigami.Theme.smallFont
                    opacity: 0.6
                }
            }
        }

        RowLayout {
            Layout.alignment: Qt.AlignHCenter
            visible: root.mediaActive

            PlasmaComponents3.ToolButton {
                icon.name: "media-skip-backward"
                enabled: root.mediaActive && root.media.canGoPrevious
                onClicked: root.media.previous()
            }
            PlasmaComponents3.ToolButton {
                icon.name: root.mediaActive && root.media.playing ? "media-playback-pause" : "media-playback-start"
                enabled: root.mediaActive && root.media.canControl
                onClicked: root.media.playPause()
            }
            PlasmaComponents3.ToolButton {
                icon.name: "media-skip-forward"
                enabled: root.mediaActive && root.media.canGoNext
                onClicked: root.media.next()
            }
        }

        PlasmaComponents3.Label {
            Layout.fillWidth: true
            visible: !root.mediaActive
            text: i18n("Nothing playing")
            horizontalAlignment: Text.AlignHCenter
            opacity: 0.6
        }
    }
}
