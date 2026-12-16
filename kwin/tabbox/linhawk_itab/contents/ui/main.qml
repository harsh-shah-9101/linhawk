/*
 * LinHawk iTab - KWin (Plasma 6) window switcher.
 *
 * Port of the "iTab" style of the Windhawk mod "Alt+Tab Flip 3D": Cover
 * Flow on a glossy black floor. The selected window faces you, the others
 * stand turned 60 degrees towards the middle, packed close together, every
 * window resting on the floor with its reflection below. Title and app name
 * are centred under the windows, with a scroll bar showing the position.
 *
 * Geometry follows the mod (all relative to the screen width W, height H):
 *   box = 0.30 W x 0.42 H, floor 0.14 H below the centre, first side window
 *   0.8 box away, each next one 0.19 box further, sides 0.4 box back,
 *   perspective focal length 0.95 W.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Window
import org.kde.kirigami as Kirigami
import org.kde.kwin as KWin

KWin.TabBoxSwitcher {
    id: tabBox

    // ---- settings (the mod's defaults / your Windhawk values) ----------
    readonly property int animationDuration: 420   // animationDuration
    readonly property real stackSpacing: 1.0        // stackSpacing / 100
    readonly property real sideAngle: 60            // degrees
    readonly property bool showAppName: true        // "iTab (title and app name)"
    readonly property real reflectionOpacity: 0.35

    // Splits "Document — Application" into its two parts.
    function splitCaption(caption) {
        const text = String(caption || "");
        const separators = [" — ", " – ", " - "];
        for (let i = 0; i < separators.length; ++i) {
            const at = text.lastIndexOf(separators[i]);
            if (at > 0) {
                return {
                    title: text.slice(0, at),
                    app: text.slice(at + separators[i].length)
                };
            }
        }
        return { title: text, app: "" };
    }

    Window {
        id: switcherWindow

        flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint
        x: tabBox.screenGeometry.x
        y: tabBox.screenGeometry.y
        width: tabBox.screenGeometry.width
        height: tabBox.screenGeometry.height
        color: "black"
        visible: tabBox.visible

        onVisibleChanged: {
            if (visible) {
                fadeIn.restart();
            }
        }

        Item {
            id: scene
            anchors.fill: parent
            opacity: 0

            NumberAnimation on opacity {
                id: fadeIn
                running: false
                from: 0
                to: 1
                duration: 160
                easing.type: Easing.OutQuad
            }

            readonly property real sw: width
            readonly property real sh: height
            readonly property real boxW: sw * 0.30
            readonly property real boxH: sh * 0.42
            readonly property real floorY: sh * 0.14
            readonly property real frontX: boxW * 0.80
            readonly property real stepX: boxW * 0.19 * tabBox.stackSpacing
            readonly property real stepZ: boxW * 0.40
            readonly property real focal: sw * 0.95

            // Glossy floor: a faint sheen at the horizon fading into black.
            Rectangle {
                x: 0
                y: scene.sh / 2 + scene.floorY
                width: scene.sw
                height: scene.sh - y
                gradient: Gradient {
                    GradientStop { position: 0.0; color: "#161616" }
                    GradientStop { position: 0.35; color: "#050505" }
                    GradientStop { position: 1.0; color: "#000000" }
                }
            }

            Repeater {
                id: cards
                model: tabBox.model

                delegate: Item {
                    id: card

                    required property int index
                    required property string caption
                    required property var windowId
                    required property var icon

                    // Signed distance from the selected window, animated.
                    property real rel: index - tabBox.currentIndex
                    Behavior on rel {
                        NumberAnimation {
                            duration: tabBox.animationDuration
                            easing.type: Easing.OutCubic
                        }
                    }

                    readonly property real srcW: thumb.implicitWidth > 0 ? thumb.implicitWidth : scene.boxW
                    readonly property real srcH: thumb.implicitHeight > 0 ? thumb.implicitHeight : scene.boxH
                    readonly property real fit: Math.min(scene.boxW / srcW, scene.boxH / srcH, 1)
                    readonly property real dist: Math.abs(rel)
                    readonly property real inner: Math.min(dist, 1)
                    readonly property real outer: Math.max(dist - 1, 0)
                    readonly property real side: rel < 0 ? -1 : 1
                    readonly property real posX: side * (inner * scene.frontX + outer * scene.stepX)
                    readonly property real posZ: inner * scene.stepZ + outer * scene.sw * 0.012
                    readonly property real depth: scene.focal / (scene.focal + posZ)
                    readonly property real cw: srcW * fit * depth
                    readonly property real ch: srcH * fit * depth
                    readonly property real brightness: 1 - inner * 0.1 - Math.min(outer * 0.03, 0.3)

                    width: cw
                    height: ch * 2
                    x: scene.sw / 2 + posX * depth - cw / 2
                    y: scene.sh / 2 + scene.floorY * depth - ch
                    z: 1000 - dist * 10
                    opacity: Math.max(0, Math.min(1, 10 - dist))
                    visible: opacity > 0

                    transform: Rotation {
                        origin.x: card.cw / 2
                        origin.y: card.ch
                        axis { x: 0; y: 1; z: 0 }
                        angle: Math.max(-1, Math.min(1, card.rel)) * tabBox.sideAngle
                    }

                    KWin.WindowThumbnail {
                        id: thumb
                        wId: card.windowId
                        width: card.cw
                        height: card.ch
                    }

                    // Darkens windows away from the middle.
                    Rectangle {
                        width: card.cw
                        height: card.ch
                        color: "black"
                        opacity: 1 - card.brightness
                    }

                    // Reflection in the floor.
                    Item {
                        y: card.ch
                        width: card.cw
                        height: card.ch
                        clip: true

                        KWin.WindowThumbnail {
                            wId: card.windowId
                            width: card.cw
                            height: card.ch
                            opacity: tabBox.reflectionOpacity
                            transform: Scale {
                                origin.y: card.ch / 2
                                yScale: -1
                            }
                        }

                        Rectangle {
                            anchors.fill: parent
                            gradient: Gradient {
                                GradientStop { position: 0.0; color: Qt.rgba(0, 0, 0, 0.15) }
                                GradientStop { position: 0.45; color: Qt.rgba(0, 0, 0, 0.92) }
                                GradientStop { position: 1.0; color: "black" }
                            }
                        }
                    }

                    MouseArea {
                        width: card.cw
                        height: card.ch
                        onClicked: {
                            if (tabBox.currentIndex === card.index) {
                                tabBox.model.activate(card.index);
                            } else {
                                tabBox.currentIndex = card.index;
                            }
                        }
                    }
                }
            }

            // ---- title, app name and scroll bar ------------------------
            readonly property Item selectedCard: cards.count > 0 ? cards.itemAt(tabBox.currentIndex) : null
            readonly property var parts: tabBox.splitCaption(selectedCard ? selectedCard.caption : "")

            Column {
                anchors.horizontalCenter: parent.horizontalCenter
                y: scene.sh / 2 + scene.floorY + scene.boxH * 0.55
                z: 2000
                spacing: Kirigami.Units.smallSpacing

                Row {
                    anchors.horizontalCenter: parent.horizontalCenter
                    spacing: Kirigami.Units.smallSpacing * 2

                    Kirigami.Icon {
                        anchors.verticalCenter: parent.verticalCenter
                        width: Kirigami.Units.iconSizes.medium
                        height: width
                        source: scene.selectedCard ? scene.selectedCard.icon : ""
                        visible: scene.selectedCard !== null
                    }

                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: scene.parts.title
                        color: "white"
                        font.pixelSize: Math.round(scene.sh * 0.024)
                        font.weight: Font.DemiBold
                        elide: Text.ElideMiddle
                        width: Math.min(implicitWidth, scene.sw * 0.6)
                    }
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    visible: tabBox.showAppName && text.length > 0
                    text: scene.parts.app
                    color: "#9a9a9a"
                    font.pixelSize: Math.round(scene.sh * 0.017)
                }

                Item {
                    width: 1
                    height: Kirigami.Units.largeSpacing
                }

                // Scroll bar: where the selection is in the list.
                Rectangle {
                    id: track
                    anchors.horizontalCenter: parent.horizontalCenter
                    width: scene.sw * 0.22
                    height: 6
                    radius: 3
                    color: "#2a2a2a"
                    visible: cards.count > 1

                    Rectangle {
                        readonly property real span: track.width - width
                        width: Math.max(track.width / Math.max(cards.count, 1), 24)
                        height: parent.height
                        radius: parent.radius
                        color: "#bdbdbd"
                        x: cards.count > 1 ? span * tabBox.currentIndex / (cards.count - 1) : 0
                        Behavior on x {
                            NumberAnimation { duration: tabBox.animationDuration; easing.type: Easing.OutCubic }
                        }
                    }
                }
            }

            Text {
                anchors.centerIn: parent
                visible: cards.count === 0
                text: "No windows"
                color: "#9a9a9a"
                font.pixelSize: Math.round(scene.sh * 0.024)
            }
        }
    }
}
