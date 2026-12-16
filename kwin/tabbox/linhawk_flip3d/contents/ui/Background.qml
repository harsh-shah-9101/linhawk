/*
 * Blurred, dimmed wallpaper behind the switcher. Kept in its own file and
 * loaded through a Loader, so that a KWin build without DesktopBackground
 * or a Qt without QtQuick.Effects only loses the wallpaper, not the switcher.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Effects
import org.kde.kwin as KWin

Item {
    id: background

    property rect screenGeometry
    property real blurAmount: 0.20   // blurAmount / 100
    property real dim: 0.25          // dimOpacity / 100

    // DesktopBackground wants the output name; find the output that matches
    // the switcher's screen.
    readonly property string outputName: {
        const screens = KWin.Workspace.screens;
        for (let i = 0; i < screens.length; ++i) {
            const g = screens[i].geometry;
            if (g.x === screenGeometry.x && g.y === screenGeometry.y
                    && g.width === screenGeometry.width && g.height === screenGeometry.height) {
                return screens[i].name;
            }
        }
        return screens.length > 0 ? screens[0].name : "";
    }

    KWin.DesktopBackground {
        id: wallpaper
        anchors.fill: parent
        activity: KWin.Workspace.currentActivity
        desktop: KWin.Workspace.currentDesktop
        outputName: background.outputName
        visible: false
    }

    MultiEffect {
        anchors.fill: parent
        source: wallpaper
        autoPaddingEnabled: false
        blurEnabled: true
        blurMax: 64
        blur: Math.min(1, background.blurAmount * 3)
    }

    Rectangle {
        anchors.fill: parent
        color: "black"
        opacity: background.dim
    }
}
