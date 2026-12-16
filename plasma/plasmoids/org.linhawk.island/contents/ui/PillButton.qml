/*
 * Small round media button drawn on the island pill.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import org.kde.kirigami as Kirigami

Item {
    id: button

    property string iconName
    property color tint: "white"
    signal triggered()

    width: Kirigami.Units.iconSizes.smallMedium + 4
    height: width
    opacity: enabled ? 1 : 0.4

    Rectangle {
        anchors.fill: parent
        radius: width / 2
        color: Qt.rgba(button.tint.r, button.tint.g, button.tint.b, mouse.containsMouse ? 0.18 : 0)
    }

    Kirigami.Icon {
        anchors.centerIn: parent
        width: Kirigami.Units.iconSizes.small
        height: width
        source: button.iconName
        color: button.tint
        isMask: true
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        hoverEnabled: true
        enabled: button.enabled
        onClicked: button.triggered()
    }
}
