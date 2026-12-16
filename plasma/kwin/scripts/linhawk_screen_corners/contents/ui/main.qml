/*
 * LinHawk Rounded Screen Corners - KWin (Plasma 6) declarative script.
 *
 * Port of the Windhawk mod "Monitor Rounded Edges": paints anti-aliased
 * rounded (or squircle) corners on every output, plus an optional thin inner
 * border along the screen edges, and hides itself in fullscreen.
 *
 * The overlay is made of small KWin-internal windows (four corners and four
 * edge strips per output) instead of one fullscreen window. They are marked
 * transparent for input; should a KWin version not honour that, only the
 * corner squares and the 1px strips would catch clicks, never the screen.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Window
import QtQml
import org.kde.kwin as KWinComponents

Item {
    id: root

    // ---- configuration -------------------------------------------------
    function readSetting(key, fallback) {
        try {
            if (typeof KWin !== "undefined" && KWin.readConfig) {
                const value = KWin.readConfig(key, fallback);
                return value === undefined || value === null ? fallback : value;
            }
        } catch (e) {
            console.warn("linhawk_screen_corners: cannot read", key, e);
        }
        return fallback;
    }

    // Accepts "#RRGGBB", "#AARRGGBB" (Windhawk style) and KConfig's
    // "r,g,b" / "r,g,b,a".
    function parseColor(value, fallback) {
        if (value === undefined || value === null) {
            return fallback;
        }
        if (typeof value === "object" && value.r !== undefined) {
            return value; // already a color
        }
        const text = String(value).trim();
        const parts = text.split(",");
        if (parts.length >= 3) {
            const a = parts.length > 3 ? Number(parts[3]) / 255 : 1;
            return Qt.rgba(Number(parts[0]) / 255, Number(parts[1]) / 255, Number(parts[2]) / 255, a);
        }
        if (/^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(text)) {
            return Qt.color(text.charAt(0) === "#" ? text : "#" + text);
        }
        return fallback;
    }

    readonly property int radius: Math.max(0, Math.min(500, Number(readSetting("Radius", 10))))
    readonly property bool squircle: readSetting("Squircle", false) === true || readSetting("Squircle", false) === "true"
    readonly property color cornerColor: parseColor(readSetting("Color", "#000000"), "#000000")
    readonly property int borderThickness: Math.max(0, Math.min(20, Number(readSetting("BorderThickness", 1))))
    readonly property color borderColor: parseColor(readSetting("BorderColor", "#33ffffff"), "#33ffffff")
    readonly property bool hideInFullscreen: String(readSetting("HideInFullscreen", true)) !== "false"
    readonly property bool dynamicBorder: String(readSetting("DynamicBorder", false)) === "true"

    // ---- fullscreen tracking -------------------------------------------
    // Name of the output that currently shows an active fullscreen window.
    property string fullscreenOutput: ""

    function updateFullscreen() {
        const w = KWinComponents.Workspace.activeWindow;
        if (w && w.fullScreen && w.output) {
            fullscreenOutput = w.output.name;
        } else {
            fullscreenOutput = "";
        }
    }

    Connections {
        target: KWinComponents.Workspace
        function onActiveWindowChanged() {
            root.updateFullscreen();
        }
    }

    // Catches fullscreen toggles of the already active window.
    Timer {
        interval: 500
        repeat: true
        running: root.hideInFullscreen || root.dynamicBorder
        onTriggered: root.updateFullscreen()
    }

    // ---- one set of windows per output ---------------------------------
    // Shared window setup: frameless, never focused, transparent for input.
    // "outputOnly" is the property KWin checks to let pointer events pass
    // through its own internal windows.
    readonly property int overlayFlags: Qt.BypassWindowManagerHint | Qt.FramelessWindowHint
                                        | Qt.WindowTransparentForInput | Qt.WindowDoesNotAcceptFocus
                                        | Qt.WindowStaysOnTopHint

    Instantiator {
        model: KWinComponents.Workspace.screens

        delegate: QtObject {
            id: deco

            required property var modelData
            readonly property rect area: modelData ? modelData.geometry : Qt.rect(0, 0, 0, 0)
            readonly property bool fullscreenHere: modelData !== undefined && modelData !== null
                                                   && root.fullscreenOutput === modelData.name
            readonly property bool showCorners: root.radius > 0
                                                && !(fullscreenHere && root.hideInFullscreen && !root.dynamicBorder)
            readonly property bool showBorder: root.borderThickness > 0 && !fullscreenHere

            // corner: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right
            property Instantiator corners: Instantiator {
                model: 4

                delegate: Window {
                    id: cornerWindow

                    required property int index
                    property bool outputOnly: true
                    readonly property int size: root.radius
                    readonly property bool borderShown: deco.showBorder

                    flags: root.overlayFlags
                    color: "transparent"
                    visible: deco.showCorners && size > 0
                    width: size
                    height: size
                    x: (index === 0 || index === 2) ? deco.area.x : deco.area.x + deco.area.width - size
                    y: (index === 0 || index === 1) ? deco.area.y : deco.area.y + deco.area.height - size

                    onBorderShownChanged: canvas.requestPaint()
                    onSizeChanged: canvas.requestPaint()
                    onVisibleChanged: if (visible) canvas.requestPaint()

                    Canvas {
                        id: canvas
                        anchors.fill: parent
                        antialiasing: true

                        onPaint: {
                            const ctx = getContext("2d");
                            const r = cornerWindow.size;
                            ctx.reset();
                            ctx.clearRect(0, 0, width, height);
                            if (r <= 0) {
                                return;
                            }
                            // Draw the top-left case, mirrored for the others.
                            ctx.save();
                            const flipX = cornerWindow.index === 1 || cornerWindow.index === 3;
                            const flipY = cornerWindow.index === 2 || cornerWindow.index === 3;
                            ctx.translate(flipX ? r : 0, flipY ? r : 0);
                            ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);

                            // Curve from (0, r) to (r, 0) around the centre (r, r):
                            // a circle (exponent 2) or a superellipse (exponent 5).
                            const exponent = root.squircle ? 5 : 2;
                            const steps = Math.max(12, Math.min(96, Math.round(r)));
                            const points = [];
                            for (let i = 0; i <= steps; ++i) {
                                const t = (Math.PI / 2) * (i / steps);
                                const c = Math.pow(Math.cos(t), 2 / exponent);
                                const s = Math.pow(Math.sin(t), 2 / exponent);
                                points.push([r - r * c, r - r * s]);
                            }

                            // Inner border: stroke the curve first; the fill
                            // below covers its outer half, leaving the
                            // configured thickness visible.
                            if (cornerWindow.borderShown && root.borderThickness > 0) {
                                ctx.beginPath();
                                ctx.moveTo(points[0][0], points[0][1]);
                                for (let j = 1; j < points.length; ++j) {
                                    ctx.lineTo(points[j][0], points[j][1]);
                                }
                                ctx.lineWidth = root.borderThickness * 2;
                                ctx.strokeStyle = root.borderColor;
                                ctx.stroke();
                            }

                            ctx.beginPath();
                            ctx.moveTo(0, 0);
                            for (let k = 0; k < points.length; ++k) {
                                ctx.lineTo(points[k][0], points[k][1]);
                            }
                            ctx.closePath();
                            ctx.fillStyle = root.cornerColor;
                            ctx.fill();
                            ctx.restore();
                        }
                    }
                }
            }

            // edge: 0 top, 1 bottom, 2 left, 3 right. Runs between the corners.
            property Instantiator edges: Instantiator {
                model: 4

                delegate: Window {
                    required property int index
                    property bool outputOnly: true
                    readonly property int t: root.borderThickness
                    readonly property int r: root.radius
                    readonly property bool horizontal: index === 0 || index === 1

                    flags: root.overlayFlags
                    color: root.borderColor
                    visible: deco.showBorder && width > 0 && height > 0
                    width: horizontal ? Math.max(0, deco.area.width - 2 * r) : t
                    height: horizontal ? t : Math.max(0, deco.area.height - 2 * r)
                    x: horizontal ? deco.area.x + r : (index === 2 ? deco.area.x : deco.area.x + deco.area.width - t)
                    y: horizontal ? (index === 0 ? deco.area.y : deco.area.y + deco.area.height - t) : deco.area.y + r
                }
            }
        }
    }
}
