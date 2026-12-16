/*
 * The animation and battery card painted inside the full-screen overlay.
 *
 * Effects (the mod's names): ripple "Wave", linearwave "Linear Wave",
 * edgeglow "Edge Glow", energyfill "Energy Fill". On Windows the mod
 * refracts the desktop through the wave; a Wayland client cannot read the
 * screen, so here the waves are drawn as glowing light instead.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Shapes
import org.kde.kirigami as Kirigami

Item {
    id: content

    // ---- set by the overlay window before play() -----------------------
    property bool pluggedIn: true
    property bool showEffect: true
    property bool showCard: true
    property string animation: "ripple"
    property string colorMode: "accent"     // accent, rainbow, custom
    property color customColor: "#4285F4"
    property bool reverse: false
    property string origin: "bottom"
    property int strength: 16
    property int duration: 1650
    property string motion: "smooth"
    property real effectOpacity: 1.0
    property real dim: 0.0
    property string cardStyle: "minimal"
    property int cardDuration: 4000
    property bool cardDetails: true
    property int percent: -1
    property real remainingMsec: 0

    signal finished()

    // ---- timeline ------------------------------------------------------
    property real t: 0            // effect progress 0..1
    property real hue: 0          // rainbow
    readonly property real envelope: Math.min(1, t / 0.12) * Math.min(1, (1 - t) / 0.35)
    readonly property real wave: reverse ? 1 - t : t
    property bool effectDone: true
    property bool cardDone: true

    readonly property color effectColor: {
        if (colorMode === "rainbow") {
            return Qt.hsla(hue, 0.85, 0.58, 1);
        }
        if (colorMode === "custom") {
            return customColor;
        }
        return Kirigami.Theme.highlightColor;
    }

    readonly property point originPoint: {
        const fx = origin.indexOf("left") >= 0 ? 0 : (origin.indexOf("right") >= 0 ? 1 : 0.5);
        const fy = origin.indexOf("top") >= 0 ? 0 : (origin.indexOf("bottom") >= 0 ? 1 : 0.5);
        return Qt.point(width * fx, height * fy);
    }
    // Distance from the origin to the farthest corner.
    readonly property real reach: {
        const o = originPoint;
        const dx = Math.max(o.x, width - o.x);
        const dy = Math.max(o.y, height - o.y);
        return Math.sqrt(dx * dx + dy * dy);
    }

    function easingFor(name) {
        switch (name) {
        case "linear": return Easing.Linear;
        case "easein": return Easing.InCubic;
        case "easeout": return Easing.OutCubic;
        case "easeinout": return Easing.InOutCubic;
        default: return Easing.InOutSine;
        }
    }

    function play() {
        effectDone = !showEffect;
        cardDone = !showCard;
        if (showEffect) {
            effectAnimation.restart();
        }
        if (showCard) {
            cardAnimation.restart();
        }
        if (effectDone && cardDone) {
            finished();
        }
    }

    function checkFinished() {
        if (effectDone && cardDone) {
            finished();
        }
    }

    NumberAnimation {
        id: effectAnimation
        target: content
        property: "t"
        from: 0
        to: 1
        duration: Math.max(300, content.duration)
        easing.type: content.easingFor(content.motion)
        onFinished: {
            content.effectDone = true;
            content.checkFinished();
        }
    }

    NumberAnimation on hue {
        running: content.colorMode === "rainbow" && effectAnimation.running
        from: 0
        to: 1
        duration: 1600
        loops: Animation.Infinite
    }

    // ---- dim -----------------------------------------------------------
    Rectangle {
        anchors.fill: parent
        color: "black"
        opacity: content.dim * content.envelope
        visible: content.dim > 0 && !content.effectDone
    }

    Item {
        id: effectLayer
        anchors.fill: parent
        opacity: content.effectOpacity * content.envelope
        visible: !content.effectDone

        // ---- Wave: glowing rings growing from the origin ---------------
        Repeater {
            model: content.animation === "ripple" ? 3 : 0
            delegate: Shape {
                id: ring
                required property int index
                anchors.fill: parent
                preferredRendererType: Shape.CurveRenderer
                // Trailing rings lag behind the first one.
                readonly property real lag: index * 0.12
                readonly property real progress: Math.max(0, Math.min(1, (content.wave - (content.reverse ? -lag : lag)) / (1 - lag)))
                readonly property real band: content.strength * (6 - index * 1.5)
                readonly property real radius: Math.max(1, content.reach * progress)
                readonly property real outer: radius + band
                opacity: 1 - index * 0.3

                ShapePath {
                    strokeColor: "transparent"
                    fillGradient: RadialGradient {
                        centerX: content.originPoint.x
                        centerY: content.originPoint.y
                        centerRadius: ring.outer
                        focalX: centerX
                        focalY: centerY
                        GradientStop { position: Math.max(0, (ring.radius - ring.band) / ring.outer); color: "transparent" }
                        GradientStop { position: ring.radius / ring.outer; color: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.85) }
                        GradientStop { position: 1.0; color: "transparent" }
                    }
                    PathAngleArc {
                        centerX: content.originPoint.x
                        centerY: content.originPoint.y
                        radiusX: ring.outer
                        radiusY: ring.outer
                        startAngle: 0
                        sweepAngle: 360
                    }
                }
            }
        }

        // ---- Linear Wave: two fronts sweeping out sideways -------------
        Repeater {
            model: content.animation === "linearwave" ? 2 : 0
            delegate: Rectangle {
                required property int index
                readonly property real distance: Math.max(content.originPoint.x, content.width - content.originPoint.x) * content.wave
                width: content.strength * 10
                height: content.height
                x: content.originPoint.x + (index === 0 ? distance : -distance) - width / 2
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0.0; color: "transparent" }
                    GradientStop { position: 0.5; color: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.8) }
                    GradientStop { position: 1.0; color: "transparent" }
                }
            }
        }

        // ---- Edge Glow: neon light around the screen edges -------------
        Item {
            id: edgeGlow
            anchors.fill: parent
            visible: content.animation === "edgeglow"
            readonly property real glow: content.strength * 4 * (0.6 + 0.4 * Math.sin(content.t * Math.PI))
            readonly property color c: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.9)

            Rectangle { // top
                width: parent.width; height: edgeGlow.glow
                gradient: Gradient {
                    GradientStop { position: 0; color: edgeGlow.c }
                    GradientStop { position: 1; color: "transparent" }
                }
            }
            Rectangle { // bottom
                y: parent.height - height
                width: parent.width; height: edgeGlow.glow
                gradient: Gradient {
                    GradientStop { position: 0; color: "transparent" }
                    GradientStop { position: 1; color: edgeGlow.c }
                }
            }
            Rectangle { // left
                width: edgeGlow.glow; height: parent.height
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0; color: edgeGlow.c }
                    GradientStop { position: 1; color: "transparent" }
                }
            }
            Rectangle { // right
                x: parent.width - width
                width: edgeGlow.glow; height: parent.height
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0; color: "transparent" }
                    GradientStop { position: 1; color: edgeGlow.c }
                }
            }
        }

        // ---- Energy Fill: light rising to the battery level -------------
        Rectangle {
            visible: content.animation === "energyfill"
            readonly property real level: content.percent >= 0 ? content.percent / 100 : 0.6
            width: parent.width
            height: parent.height * level * content.wave
            y: parent.height - height
            gradient: Gradient {
                GradientStop { position: 0.0; color: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.75) }
                GradientStop { position: 0.04; color: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.35) }
                GradientStop { position: 1.0; color: Qt.rgba(content.effectColor.r, content.effectColor.g, content.effectColor.b, 0.12) }
            }
        }
    }

    // ---- battery card ---------------------------------------------------
    function batteryIcon() {
        const p = percent >= 0 ? percent : 50;
        const level = Math.max(0, Math.min(100, Math.round(p / 10) * 10));
        const name = "battery-" + ("00" + level).slice(-3);
        return pluggedIn ? name + "-charging" : name;
    }

    function remainingText() {
        if (!cardDetails || remainingMsec <= 0) {
            return pluggedIn ? i18n("Charging") : i18n("On battery");
        }
        const minutes = Math.round(remainingMsec / 60000);
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        const span = h > 0 ? i18n("%1 h %2 min", h, m) : i18n("%1 min", m);
        return pluggedIn ? i18n("Charging · %1 until full", span) : i18n("On battery · %1 left", span);
    }

    Rectangle {
        id: card

        readonly property bool capsule: content.cardStyle === "capsule"
        readonly property real fromEdge: content.height * 0.14

        anchors.horizontalCenter: parent.horizontalCenter
        y: content.origin.indexOf("top") >= 0 ? fromEdge
           : (content.origin.indexOf("bottom") >= 0 ? content.height - height - fromEdge
              : (content.height - height) / 2)
        width: cardRow.implicitWidth + Kirigami.Units.gridUnit * 2
        height: cardRow.implicitHeight + Kirigami.Units.gridUnit * 1.2
        radius: capsule ? height / 2 : Kirigami.Units.gridUnit
        color: capsule ? "transparent" : Qt.rgba(0.08, 0.08, 0.09, 0.88)
        border.width: capsule ? 0 : 1
        border.color: Qt.rgba(1, 1, 1, 0.08)
        gradient: capsule ? capsuleGradient : null
        opacity: 0
        scale: 0.9
        visible: opacity > 0

        Gradient {
            id: capsuleGradient
            orientation: Gradient.Horizontal
            GradientStop { position: 0; color: Qt.darker(content.effectColor, 1.6) }
            GradientStop { position: 1; color: content.effectColor }
        }

        Row {
            id: cardRow
            anchors.centerIn: parent
            spacing: Kirigami.Units.largeSpacing

            Kirigami.Icon {
                anchors.verticalCenter: parent.verticalCenter
                width: Kirigami.Units.iconSizes.large
                height: width
                source: content.batteryIcon()
                fallback: content.pluggedIn ? "battery-charging" : "battery"
            }

            Column {
                anchors.verticalCenter: parent.verticalCenter
                spacing: 2

                Text {
                    text: content.percent >= 0 ? content.percent + "%" : (content.pluggedIn ? i18n("Plugged in") : i18n("Unplugged"))
                    color: "white"
                    font.pixelSize: Kirigami.Units.gridUnit * 1.6
                    font.weight: Font.DemiBold
                }
                Text {
                    text: content.remainingText()
                    color: Qt.rgba(1, 1, 1, 0.75)
                    font.pixelSize: Kirigami.Units.gridUnit * 0.75
                }
            }
        }

        // Battery level bar along the bottom of the minimal card.
        Rectangle {
            visible: !card.capsule && content.percent >= 0
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            anchors.leftMargin: card.radius
            anchors.bottomMargin: 6
            height: 3
            radius: 1.5
            width: (parent.width - 2 * card.radius) * Math.max(0, content.percent) / 100
            color: content.effectColor
        }
    }

    SequentialAnimation {
        id: cardAnimation
        ParallelAnimation {
            NumberAnimation { target: card; property: "opacity"; from: 0; to: 1; duration: 220; easing.type: Easing.OutQuad }
            NumberAnimation { target: card; property: "scale"; from: 0.9; to: 1; duration: 320; easing.type: Easing.OutBack }
        }
        PauseAnimation { duration: Math.max(500, content.cardDuration) }
        ParallelAnimation {
            NumberAnimation { target: card; property: "opacity"; to: 0; duration: 260; easing.type: Easing.InQuad }
            NumberAnimation { target: card; property: "scale"; to: 0.95; duration: 260; easing.type: Easing.InQuad }
        }
        ScriptAction {
            script: {
                content.cardDone = true;
                content.checkFinished();
            }
        }
    }
}
