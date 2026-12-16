/*
 * Full-screen, click-through overlay on the Wayland layer-shell "overlay"
 * layer (above everything, never takes focus). Needs layer-shell-qt's QML
 * module; when it is missing the applet falls back to OverlayDialog.qml.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Window
import org.kde.layershell as LayerShell

Window {
    id: overlay

    property alias content: content
    signal finished()

    flags: Qt.FramelessWindowHint | Qt.WindowTransparentForInput
           | Qt.WindowDoesNotAcceptFocus | Qt.WindowStaysOnTopHint
    color: "transparent"

    LayerShell.Window.scope: "linhawk-charging"
    LayerShell.Window.layer: LayerShell.Window.LayerOverlay
    LayerShell.Window.anchors: LayerShell.Window.AnchorTop | LayerShell.Window.AnchorBottom
                               | LayerShell.Window.AnchorLeft | LayerShell.Window.AnchorRight
    LayerShell.Window.keyboardInteractivity: LayerShell.Window.KeyboardInteractivityNone
    LayerShell.Window.exclusionZone: -1

    function play(geometry) {
        // x/y only matter on X11; on Wayland the anchors place the window.
        x = geometry.x;
        y = geometry.y;
        width = geometry.width;
        height = geometry.height;
        visible = true;
        content.play();
    }

    OverlayContent {
        id: content
        anchors.fill: parent
        onFinished: overlay.finished()
    }
}
