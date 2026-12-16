/*
 * LinHawk Charging Animation - Plasma 6 applet.
 *
 * Port of the Windhawk mod "Charging Animation": when the charger is
 * plugged in or unplugged, plays a full-screen effect (Wave, Linear Wave,
 * Edge Glow or Energy Fill), shows a battery card and optionally plays a
 * sound. The applet itself takes no room in the panel. To preview, enter
 * panel edit mode, right-click it and pick "Test: plugged in".
 *
 * Power state comes from Plasma's "powermanagement" data engine (UPower).
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.plasma5support as P5Support

PlasmoidItem {
    id: root

    property var lastPluggedIn: undefined
    readonly property var cfg: Plasmoid.configuration

    preferredRepresentation: compactRepresentation
    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    Plasmoid.status: PlasmaCore.Types.PassiveStatus

    compactRepresentation: Item {
        Layout.minimumWidth: 0
        Layout.preferredWidth: 0
        Layout.maximumWidth: 0
        Layout.minimumHeight: 0
        Layout.preferredHeight: 0
    }

    Plasmoid.contextualActions: [
        PlasmaCore.Action {
            text: i18n("Test: plugged in")
            icon.name: "battery-charging"
            onTriggered: root.trigger(true)
        },
        PlasmaCore.Action {
            text: i18n("Test: unplugged")
            icon.name: "battery-050"
            onTriggered: root.trigger(false)
        }
    ]

    P5Support.DataSource {
        id: pmSource
        engine: "powermanagement"
        connectedSources: ["AC Adapter", "Battery"]
        interval: 0
        onNewData: (sourceName, data) => {
            if (sourceName === "AC Adapter") {
                root.pluggedInChanged(data["Plugged in"] === true);
            }
        }
    }

    P5Support.DataSource {
        id: executable
        engine: "executable"
        connectedSources: []
        onNewData: (sourceName, data) => disconnectSource(sourceName)
    }

    function batteryPercent() {
        const battery = pmSource.data["Battery"];
        if (!battery || battery["Has Battery"] === false || battery["Percent"] === undefined) {
            return -1;
        }
        return Math.round(Number(battery["Percent"]));
    }

    function remainingMsec() {
        const battery = pmSource.data["Battery"];
        if (!battery) {
            return 0;
        }
        const smoothed = Number(battery["Smoothed Remaining msec"] || 0);
        return smoothed > 0 ? smoothed : Number(battery["Remaining msec"] || 0);
    }

    function pluggedInChanged(pluggedIn) {
        if (lastPluggedIn === undefined) {
            // First reading after login: remember it, play nothing.
            lastPluggedIn = pluggedIn;
            return;
        }
        if (pluggedIn === lastPluggedIn) {
            return;
        }
        lastPluggedIn = pluggedIn;
        trigger(pluggedIn);
    }

    function shellQuote(text) {
        return "'" + String(text).replace(/'/g, "'\\''") + "'";
    }

    function playSound(path) {
        if (!path || String(path).trim().length === 0) {
            return;
        }
        const file = shellQuote(String(path).trim());
        executable.connectSource("pw-play " + file + " 2>/dev/null || paplay " + file
                                 + " 2>/dev/null || aplay -q " + file);
    }

    function trigger(pluggedIn) {
        const showEffect = pluggedIn ? cfg.effectWhenPluggedIn : cfg.effectWhenUnplugged;
        const showCard = pluggedIn ? cfg.cardWhenPluggedIn : cfg.cardWhenUnplugged;

        playSound(pluggedIn ? cfg.soundPluggedIn : cfg.soundUnplugged);
        if (!showEffect && !showCard) {
            return;
        }
        overlayLoader.pending = {
            pluggedIn: pluggedIn,
            showEffect: showEffect,
            showCard: showCard
        };
        if (overlayLoader.active && overlayLoader.status === Loader.Ready) {
            overlayLoader.start();
        } else {
            overlayLoader.active = true;
        }
    }

    // The overlay exists only while it plays. Layer-shell first, Plasma's
    // OSD dialog when layer-shell-qt's QML module is not installed.
    Loader {
        id: overlayLoader

        property var pending: null

        active: false
        source: "OverlayLayerShell.qml"

        function start() {
            if (!item || !pending) {
                return;
            }
            const c = item.content;
            const p = pending;
            pending = null;
            c.pluggedIn = p.pluggedIn;
            c.showEffect = p.showEffect;
            c.showCard = p.showCard;
            c.animation = root.cfg.animation;
            c.colorMode = p.pluggedIn ? root.cfg.pluggedInColorMode : root.cfg.unpluggedColorMode;
            c.customColor = p.pluggedIn ? root.cfg.pluggedInColor : root.cfg.unpluggedColor;
            c.reverse = !p.pluggedIn && root.cfg.unplugDirection === "reverse";
            c.origin = root.cfg.origin;
            c.strength = root.cfg.strength;
            c.duration = root.cfg.duration;
            c.motion = root.cfg.motion;
            c.effectOpacity = Math.max(0, Math.min(100, root.cfg.opacity)) / 100;
            c.dim = Math.max(0, Math.min(90, root.cfg.dim)) / 100;
            c.cardStyle = root.cfg.cardStyle;
            c.cardDuration = root.cfg.cardDuration;
            c.cardDetails = root.cfg.cardDetails;
            c.percent = root.batteryPercent();
            c.remainingMsec = root.remainingMsec();
            item.play(Plasmoid.containment.screenGeometry);
        }

        onStatusChanged: {
            if (status === Loader.Error && String(source).indexOf("OverlayLayerShell") >= 0) {
                console.info("LinHawk Charging: layer-shell QML module missing, using the OSD fallback.");
                source = "OverlayDialog.qml";
            }
        }
        onLoaded: start()

        Connections {
            target: overlayLoader.item
            function onFinished() {
                overlayLoader.active = false;
            }
        }
    }
}
