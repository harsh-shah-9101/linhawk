/*
 * LinHawk Flip 3D - KWin (Plasma 6) window switcher.
 *
 * Port of the "Flip 3D" style of the Windhawk mod "Alt+Tab Flip 3D": the
 * Windows Vista stack. Windows are turned 30 degrees and recede up and to
 * the left; flipping sends the front window flying out towards the viewer
 * while the next one moves up to the front, and the window that left
 * reappears at the back of the stack.
 *
 * Geometry follows the mod (screen width W, height H):
 *   box 0.48 W x 0.50 H, front window 0.12 W right of and 0.05 H below the
 *   centre, each window behind it 0.065 W left, 0.04 H up and 0.07 W deeper
 *   (compressed for long stacks), perspective focal length 0.95 W.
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
    readonly property real tiltAngle: 30            // tiltAngle, degrees
    readonly property real stackSpacing: 1.0        // stackSpacing / 100
    readonly property bool showTitle: true          // showTitle
    readonly property bool shadows: true            // shadows

    Window {
        id: switcherWindow

        flags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint
        x: tabBox.screenGeometry.x
        y: tabBox.screenGeometry.y
        width: tabBox.screenGeometry.width
        height: tabBox.screenGeometry.height
        color: "#101010"
        visible: tabBox.visible

        onVisibleChanged: {
            if (visible) {
                fadeIn.restart();
            }
        }

        Loader {
            anchors.fill: parent
            source: "Background.qml"
            onLoaded: item.screenGeometry = Qt.binding(() => tabBox.screenGeometry)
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
            readonly property int count: Math.max(cards.count, 1)
            readonly property real density: Math.min(1, 7 / Math.max(count - 1, 1)) * tabBox.stackSpacing
            readonly property real boxW: sw * 0.48
            readonly property real boxH: sh * 0.50
            readonly property real frontX: sw * 0.12
            readonly property real frontY: sh * 0.05
            readonly property real stepX: -sw * 0.065 * density
            readonly property real stepY: -sh * 0.04 * density
            readonly property real stepZ: sw * 0.07 * density
            readonly property real focal: sw * 0.95

            function mod(a, n) {
                return ((a % n) + n) % n;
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

                    // Slot in the stack: 0 is the front, negative is leaving
                    // the front towards the viewer, count is behind the back.
                    property real slot: 0
                    property int targetSlot: -1

                    function retarget() {
                        const n = scene.count;
                        const t = scene.mod(index - tabBox.currentIndex, n);
                        if (targetSlot < 0 || !switcherWindow.visible) {
                            moveAnimation.stop();
                            wrapAnimation.stop();
                            slot = t;
                            targetSlot = t;
                            return;
                        }
                        if (t === targetSlot) {
                            return;
                        }
                        const half = Math.floor(n / 2);
                        const delta = scene.mod(t - targetSlot + half, n) - half;
                        const unwrapped = targetSlot + delta;
                        targetSlot = t;
                        moveAnimation.stop();
                        wrapAnimation.stop();
                        const d = tabBox.animationDuration;
                        if (unwrapped < 0) {
                            // Fly out of the front, come back in at the back.
                            outStep.to = -1;
                            outStep.duration = d * 0.55;
                            jumpStep.value = n;
                            inStep.to = t;
                            inStep.duration = d * 0.45;
                            wrapAnimation.start();
                        } else if (unwrapped > n - 1) {
                            // Shift+Tab: sink out of the back, fly in to the front.
                            outStep.to = n;
                            outStep.duration = d * 0.45;
                            jumpStep.value = -1;
                            inStep.to = t;
                            inStep.duration = d * 0.55;
                            wrapAnimation.start();
                        } else {
                            moveAnimation.to = t;
                            moveAnimation.start();
                        }
                    }

                    Component.onCompleted: retarget()
                    Connections {
                        target: tabBox
                        function onCurrentIndexChanged() {
                            card.retarget();
                        }
                    }
                    Connections {
                        target: cards
                        function onCountChanged() {
                            card.targetSlot = -1;
                            card.retarget();
                        }
                    }
                    Connections {
                        target: switcherWindow
                        function onVisibleChanged() {
                            card.targetSlot = -1;
                            card.retarget();
                        }
                    }

                    NumberAnimation {
                        id: moveAnimation
                        target: card
                        property: "slot"
                        duration: tabBox.animationDuration
                        easing.type: Easing.OutCubic
                    }

                    SequentialAnimation {
                        id: wrapAnimation
                        NumberAnimation {
                            id: outStep
                            target: card
                            property: "slot"
                            easing.type: Easing.InQuad
                        }
                        PropertyAction {
                            id: jumpStep
                            target: card
                            property: "slot"
                        }
                        NumberAnimation {
                            id: inStep
                            target: card
                            property: "slot"
                            easing.type: Easing.OutCubic
                        }
                    }

                    // ---- pose, as in the mod ---------------------------
                    readonly property real srcW: thumb.implicitWidth > 0 ? thumb.implicitWidth : scene.boxW
                    readonly property real srcH: thumb.implicitHeight > 0 ? thumb.implicitHeight : scene.boxH
                    readonly property real fit: Math.min(scene.boxW / srcW, scene.boxH / srcH, 1)
                    readonly property real posX: slot >= 0
                        ? scene.frontX + slot * scene.stepX
                        : scene.frontX - slot * scene.sw * 0.22
                    readonly property real posY: slot >= 0
                        ? scene.frontY + slot * scene.stepY
                        : scene.frontY - slot * scene.sh * 0.10
                    readonly property real posZ: slot >= 0
                        ? slot * scene.stepZ
                        : slot * scene.focal * 0.45
                    readonly property real depth: scene.focal / Math.max(scene.focal + posZ, 1)
                    readonly property real cw: srcW * fit * depth
                    readonly property real ch: srcH * fit * depth
                    readonly property real brightness: slot >= 0 ? 1 - Math.min(slot * 0.07, 0.55) : 1
                    // Leaving the front fades out; beyond the back fades in.
                    readonly property real fade: slot < 0
                        ? Math.pow(Math.max(0, 1 + slot), 2)
                        : Math.max(0, Math.min(1, scene.count - slot))

                    width: cw
                    height: ch
                    x: scene.sw / 2 + posX * depth - cw / 2
                    y: scene.sh / 2 + posY * depth - ch / 2
                    z: 1000 - slot * 10
                    opacity: fade
                    visible: opacity > 0.001

                    transform: Rotation {
                        origin.x: card.cw / 2
                        origin.y: card.ch / 2
                        axis { x: 0; y: 1; z: 0 }
                        // Negative: the right edge recedes, as in Vista.
                        angle: -tabBox.tiltAngle
                    }

                    // Soft shadow behind the window.
                    Rectangle {
                        visible: tabBox.shadows
                        anchors.fill: parent
                        anchors.margins: -Math.max(4, card.cw * 0.012)
                        radius: Math.max(4, card.cw * 0.012)
                        color: Qt.rgba(0, 0, 0, 0.35)
                    }

                    KWin.WindowThumbnail {
                        id: thumb
                        anchors.fill: parent
                        wId: card.windowId
                    }

                    Rectangle {
                        anchors.fill: parent
                        color: "black"
                        opacity: 1 - card.brightness
                    }

                    MouseArea {
                        anchors.fill: parent
                        onClicked: tabBox.model.activate(card.index)
                    }
                }
            }

            // Title of the front window.
            readonly property Item selectedCard: cards.count > 0 ? cards.itemAt(tabBox.currentIndex) : null

            Rectangle {
                visible: tabBox.showTitle && scene.selectedCard !== null
                z: 2000
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.bottom: parent.bottom
                anchors.bottomMargin: scene.sh * 0.06
                width: titleRow.implicitWidth + Kirigami.Units.largeSpacing * 3
                height: titleRow.implicitHeight + Kirigami.Units.largeSpacing * 1.5
                radius: height / 2
                color: Qt.rgba(0, 0, 0, 0.55)

                Row {
                    id: titleRow
                    anchors.centerIn: parent
                    spacing: Kirigami.Units.smallSpacing * 2

                    Kirigami.Icon {
                        anchors.verticalCenter: parent.verticalCenter
                        width: Kirigami.Units.iconSizes.smallMedium
                        height: width
                        source: scene.selectedCard ? scene.selectedCard.icon : ""
                    }

                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        text: scene.selectedCard ? scene.selectedCard.caption : ""
                        color: "white"
                        font.pixelSize: Math.round(scene.sh * 0.02)
                        elide: Text.ElideMiddle
                        width: Math.min(implicitWidth, scene.sw * 0.6)
                    }
                }
            }
        }
    }
}
