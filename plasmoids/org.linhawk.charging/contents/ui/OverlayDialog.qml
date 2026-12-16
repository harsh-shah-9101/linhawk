/*
 * Fallback overlay for systems without layer-shell-qt's QML module (and for
 * X11): a Plasma on-screen-display dialog that is output-only, so clicks go
 * through it, and sits above normal windows.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import org.kde.plasma.core as PlasmaCore

PlasmaCore.Dialog {
    id: overlay

    property alias content: content
    signal finished()

    type: PlasmaCore.Dialog.OnScreenDisplay
    location: PlasmaCore.Types.Floating
    backgroundHints: PlasmaCore.Dialog.NoBackground
    outputOnly: true
    flags: Qt.FramelessWindowHint | Qt.WindowTransparentForInput
           | Qt.WindowDoesNotAcceptFocus | Qt.WindowStaysOnTopHint
    hideOnWindowDeactivate: false
    visible: false

    function play(geometry) {
        content.width = geometry.width;
        content.height = geometry.height;
        x = geometry.x;
        y = geometry.y;
        visible = true;
        content.play();
    }

    mainItem: OverlayContent {
        id: content
        onFinished: overlay.finished()
    }
}
