/*
 * LinHawk Radial Wheel - KWin (Plasma 6) window switcher.
 *
 * Port of the "Radial wheel" style of the Windhawk mod "Alt+Tab Flip 3D":
 * the windows' icons sit around a ring, the app name and window title in the
 * middle. Tab walks the ring clockwise from the top; moving the mouse
 * towards a slice selects it, and a click (or releasing Alt) switches.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Window
import QtQuick.Shapes
import org.kde.kirigami as Kirigami
import org.kde.kwin as KWin

KWin.TabBoxSwitcher {
    id: tabBox

    readonly property int animationDuration: 220
    readonly property real dim: 0.25                // dimOpacity / 100

    function splitCaption(caption) {
        const text = String(caption || "");
        const separators = [" — ", " – ", " - "];
        for (let i = 0; i < separators.length; ++i) {
            const at = text.lastIndexOf(separators[i]);
            if (at > 0) {
                return { title: text.slice(0, at), app: text.slice(at + separators[i].length) };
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
        color: Qt.rgba(0, 0, 0, tabBox.dim)
        visible: tabBox.visible

        onVisibleChanged: {
            if (visible) {
                popIn.restart();
            }
        }

        Item {
            id: wheel

            readonly property int count: Math.max(icons.count, 1)
            readonly property real ringRadius: Math.min(parent.width, parent.height) * 0.20
            readonly property real iconSize: Math.max(Kirigami.Units.iconSizes.large,
                                                      Math.min(Kirigami.Units.iconSizes.huge,
                                                               ringRadius * 2.4 / count))
            readonly property real sliceAngle: 2 * Math.PI / count

            // Angle of slot i: 0 at the top, clockwise.
            function angleOf(i) {
                return -Math.PI / 2 + i * sliceAngle;
            }

            width: ringRadius * 2 + iconSize * 2.2
            height: width
            anchors.centerIn: parent
            scale: 0.9
            opacity: 0

            ParallelAnimation {
                id: popIn
                NumberAnimation { target: wheel; property: "scale"; from: 0.9; to: 1; duration: tabBox.animationDuration; easing.type: Easing.OutBack }
                NumberAnimation { target: wheel; property: "opacity"; from: 0; to: 1; duration: tabBox.animationDuration; easing.type: Easing.OutQuad }
            }

            // The disc.
            Rectangle {
                anchors.fill: parent
                radius: width / 2
                color: Qt.rgba(0.08, 0.08, 0.10, 0.82)
                border.width: 1
                border.color: Qt.rgba(1, 1, 1, 0.10)
            }

            // Highlighted slice under the selection.
            Shape {
                id: slice
                anchors.fill: parent
                preferredRendererType: Shape.CurveRenderer

                property real rotationTarget: wheel.angleOf(tabBox.currentIndex) * 180 / Math.PI
                property real current: rotationTarget
                Behavior on current {
                    RotationAnimation {
                        duration: tabBox.animationDuration
                        easing.type: Easing.OutCubic
                        direction: RotationAnimation.Shortest
                    }
                }

                ShapePath {
                    fillColor: Qt.rgba(Kirigami.Theme.highlightColor.r, Kirigami.Theme.highlightColor.g,
                                       Kirigami.Theme.highlightColor.b, 0.35)
                    strokeColor: Qt.rgba(Kirigami.Theme.highlightColor.r, Kirigami.Theme.highlightColor.g,
                                         Kirigami.Theme.highlightColor.b, 0.8)
                    strokeWidth: 1.5

                    readonly property real cx: slice.width / 2
                    readonly property real cy: slice.height / 2
                    readonly property real outer: slice.width / 2 - 4
                    readonly property real inner: wheel.ringRadius * 0.55
                    readonly property real half: Math.min(wheel.sliceAngle / 2, Math.PI / 3)
                    readonly property real a0: slice.current * Math.PI / 180 - half
                    readonly property real a1: slice.current * Math.PI / 180 + half

                    startX: cx + inner * Math.cos(a0)
                    startY: cy + inner * Math.sin(a0)
                    PathLine { x: cx + outer * Math.cos(a0); y: cy + outer * Math.sin(a0) }
                    PathArc {
                        x: cx + outer * Math.cos(a1); y: cy + outer * Math.sin(a1)
                        radiusX: outer; radiusY: outer
                        useLargeArc: a1 - a0 > Math.PI
                    }
                    PathLine { x: cx + inner * Math.cos(a1); y: cy + inner * Math.sin(a1) }
                    PathArc {
                        x: cx + inner * Math.cos(a0); y: cy + inner * Math.sin(a0)
                        radiusX: inner; radiusY: inner
                        direction: PathArc.Counterclockwise
                        useLargeArc: a1 - a0 > Math.PI
                    }
                }
            }

            Repeater {
                id: icons
                model: tabBox.model

                delegate: Item {
                    id: slot
                    required property int index
                    required property string caption
                    required property var icon
                    required property bool minimized

                    readonly property bool selected: index === tabBox.currentIndex
                    readonly property real angle: wheel.angleOf(index)

                    width: wheel.iconSize
                    height: wheel.iconSize
                    x: wheel.width / 2 + wheel.ringRadius * Math.cos(angle) - width / 2
                    y: wheel.height / 2 + wheel.ringRadius * Math.sin(angle) - height / 2
                    scale: selected ? 1.25 : 1.0
                    opacity: minimized && !selected ? 0.6 : 1.0
                    Behavior on scale { NumberAnimation { duration: tabBox.animationDuration; easing.type: Easing.OutCubic } }

                    Kirigami.Icon {
                        anchors.fill: parent
                        source: slot.icon
                    }
                }
            }

            // Centre: app name and window title.
            readonly property Item selectedSlot: icons.count > 0 ? icons.itemAt(tabBox.currentIndex) : null
            readonly property var parts: tabBox.splitCaption(selectedSlot ? selectedSlot.caption : "")

            Column {
                anchors.centerIn: parent
                width: wheel.ringRadius * 1.1
                spacing: Kirigami.Units.smallSpacing

                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    text: wheel.parts.app.length > 0 ? wheel.parts.app : wheel.parts.title
                    color: "white"
                    font.pixelSize: Math.round(wheel.ringRadius * 0.14)
                    font.weight: Font.DemiBold
                    elide: Text.ElideRight
                }
                Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    visible: wheel.parts.app.length > 0
                    text: wheel.parts.title
                    color: "#b0b0b0"
                    font.pixelSize: Math.round(wheel.ringRadius * 0.09)
                    wrapMode: Text.Wrap
                    maximumLineCount: 3
                    elide: Text.ElideRight
                }
            }
        }

        // Pointing at a slice selects it; clicking switches.
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            onPositionChanged: (mouse) => {
                const dx = mouse.x - width / 2;
                const dy = mouse.y - height / 2;
                if (Math.sqrt(dx * dx + dy * dy) < wheel.ringRadius * 0.45 || icons.count === 0) {
                    return;
                }
                let a = Math.atan2(dy, dx) + Math.PI / 2; // 0 at the top, clockwise
                if (a < 0) {
                    a += 2 * Math.PI;
                }
                const i = Math.round(a / wheel.sliceAngle) % wheel.count;
                if (i !== tabBox.currentIndex) {
                    tabBox.currentIndex = i;
                }
            }
            onClicked: {
                if (icons.count > 0) {
                    tabBox.model.activate(tabBox.currentIndex);
                }
            }
        }
    }
}
