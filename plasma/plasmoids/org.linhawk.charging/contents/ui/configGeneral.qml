import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM

KCM.SimpleKCM {
    id: page

    property alias cfg_effectWhenPluggedIn: effectWhenPluggedIn.checked
    property alias cfg_effectWhenUnplugged: effectWhenUnplugged.checked
    property string cfg_animation
    property string cfg_pluggedInColorMode
    property alias cfg_pluggedInColor: pluggedInColor.text
    property string cfg_unpluggedColorMode
    property alias cfg_unpluggedColor: unpluggedColor.text
    property string cfg_unplugDirection
    property string cfg_origin
    property alias cfg_strength: strength.value
    property alias cfg_duration: duration.value
    property string cfg_motion
    property alias cfg_opacity: opacityBox.value
    property alias cfg_dim: dim.value
    property alias cfg_soundPluggedIn: soundPluggedIn.text
    property alias cfg_soundUnplugged: soundUnplugged.text
    property alias cfg_cardWhenPluggedIn: cardWhenPluggedIn.checked
    property alias cfg_cardWhenUnplugged: cardWhenUnplugged.checked
    property string cfg_cardStyle
    property alias cfg_cardDuration: cardDuration.value
    property alias cfg_cardDetails: cardDetails.checked

    readonly property var colorModes: [
        { value: "accent", text: i18n("Accent colour") },
        { value: "rainbow", text: i18n("Rainbow") },
        { value: "custom", text: i18n("Custom") }
    ]

    // ComboBox bound to a string config entry.
    component ChoiceBox: QQC2.ComboBox {
        property string key
        property var owner
        textRole: "text"
        valueRole: "value"
        Component.onCompleted: currentIndex = Math.max(0, indexOfValue(owner["cfg_" + key]))
        onActivated: owner["cfg_" + key] = currentValue
    }

    Kirigami.FormLayout {
        QQC2.CheckBox {
            id: effectWhenPluggedIn
            Kirigami.FormData.label: i18n("Animation:")
            text: i18n("When plugged in")
        }
        QQC2.CheckBox {
            id: effectWhenUnplugged
            text: i18n("When unplugged")
        }
        ChoiceBox {
            owner: page
            key: "animation"
            Kirigami.FormData.label: i18n("Effect:")
            model: [
                { value: "ripple", text: i18n("Wave") },
                { value: "linearwave", text: i18n("Linear Wave") },
                { value: "edgeglow", text: i18n("Edge Glow") },
                { value: "energyfill", text: i18n("Energy Fill") }
            ]
        }
        ChoiceBox {
            owner: page
            key: "pluggedInColorMode"
            Kirigami.FormData.label: i18n("Plugged-in colour:")
            model: page.colorModes
        }
        QQC2.TextField {
            id: pluggedInColor
            placeholderText: "#4285F4"
        }
        ChoiceBox {
            owner: page
            key: "unpluggedColorMode"
            Kirigami.FormData.label: i18n("Unplugged colour:")
            model: page.colorModes
        }
        QQC2.TextField {
            id: unpluggedColor
            placeholderText: "#EA4335"
        }
        ChoiceBox {
            owner: page
            key: "unplugDirection"
            Kirigami.FormData.label: i18n("Unplug direction:")
            model: [
                { value: "forwards", text: i18n("Forwards (expand)") },
                { value: "reverse", text: i18n("Reverse (collapse)") }
            ]
        }
        ChoiceBox {
            owner: page
            key: "origin"
            Kirigami.FormData.label: i18n("Origin:")
            model: [
                { value: "topleft", text: i18n("Top left") },
                { value: "top", text: i18n("Top") },
                { value: "topright", text: i18n("Top right") },
                { value: "left", text: i18n("Left") },
                { value: "center", text: i18n("Center") },
                { value: "right", text: i18n("Right") },
                { value: "bottomleft", text: i18n("Bottom left") },
                { value: "bottom", text: i18n("Bottom") },
                { value: "bottomright", text: i18n("Bottom right") }
            ]
        }
        ChoiceBox {
            owner: page
            key: "motion"
            Kirigami.FormData.label: i18n("Motion:")
            model: [
                { value: "smooth", text: i18n("Smooth") },
                { value: "linear", text: i18n("Linear") },
                { value: "easein", text: i18n("Ease in") },
                { value: "easeout", text: i18n("Ease out") },
                { value: "easeinout", text: i18n("Ease in and out") }
            ]
        }
        QQC2.SpinBox {
            id: strength
            Kirigami.FormData.label: i18n("Strength:")
            from: 0
            to: 40
        }
        QQC2.SpinBox {
            id: duration
            Kirigami.FormData.label: i18n("Duration (ms):")
            from: 300
            to: 5000
            stepSize: 50
        }
        QQC2.SpinBox {
            id: opacityBox
            Kirigami.FormData.label: i18n("Opacity (%):")
            from: 0
            to: 100
        }
        QQC2.SpinBox {
            id: dim
            Kirigami.FormData.label: i18n("Dim screen (%):")
            from: 0
            to: 90
        }

        Item { Kirigami.FormData.isSection: true }

        QQC2.TextField {
            id: soundPluggedIn
            Kirigami.FormData.label: i18n("Sound when plugged in:")
            placeholderText: i18n("/path/to/sound.oga (empty = silent)")
        }
        QQC2.TextField {
            id: soundUnplugged
            Kirigami.FormData.label: i18n("Sound when unplugged:")
            placeholderText: i18n("/path/to/sound.oga (empty = silent)")
        }

        Item { Kirigami.FormData.isSection: true }

        QQC2.CheckBox {
            id: cardWhenPluggedIn
            Kirigami.FormData.label: i18n("Battery card:")
            text: i18n("When plugged in")
        }
        QQC2.CheckBox {
            id: cardWhenUnplugged
            text: i18n("When unplugged")
        }
        ChoiceBox {
            owner: page
            key: "cardStyle"
            Kirigami.FormData.label: i18n("Card style:")
            model: [
                { value: "minimal", text: i18n("Minimal") },
                { value: "capsule", text: i18n("Capsule (gradient)") }
            ]
        }
        QQC2.SpinBox {
            id: cardDuration
            Kirigami.FormData.label: i18n("Card shown for (ms):")
            from: 500
            to: 15000
            stepSize: 250
        }
        QQC2.CheckBox {
            id: cardDetails
            text: i18n("Show time until full / empty")
        }
    }
}
