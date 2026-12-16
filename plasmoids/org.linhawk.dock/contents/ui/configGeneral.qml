import QtQuick
import QtQuick.Layouts
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM

KCM.SimpleKCM {
    property alias cfg_iconSize: iconSize.value
    property alias cfg_iconSpacing: iconSpacing.value
    property alias cfg_maxScale: maxScale.value
    property alias cfg_effectRadius: effectRadius.value
    property alias cfg_animationDuration: animationDuration.value
    property alias cfg_bounceOnLaunch: bounceOnLaunch.checked
    property alias cfg_bounceOnAttention: bounceOnAttention.checked
    property alias cfg_showIndicators: showIndicators.checked
    property alias cfg_onlyCurrentDesktop: onlyCurrentDesktop.checked
    property alias cfg_onlyCurrentScreen: onlyCurrentScreen.checked
    property alias cfg_clickMinimizes: clickMinimizes.checked

    Kirigami.FormLayout {
        QQC2.SpinBox {
            id: iconSize
            Kirigami.FormData.label: i18n("Icon size:")
            from: 16
            to: 128
        }
        QQC2.SpinBox {
            id: iconSpacing
            Kirigami.FormData.label: i18n("Icon spacing:")
            from: 0
            to: 40
        }

        Item { Kirigami.FormData.isSection: true }

        QQC2.SpinBox {
            id: maxScale
            Kirigami.FormData.label: i18n("Magnification (%):")
            from: 100
            to: 250
            stepSize: 5
        }
        QQC2.SpinBox {
            id: effectRadius
            Kirigami.FormData.label: i18n("Magnification range (px):")
            from: 20
            to: 400
            stepSize: 10
        }
        QQC2.SpinBox {
            id: animationDuration
            Kirigami.FormData.label: i18n("Animation (ms):")
            from: 0
            to: 1000
            stepSize: 10
        }
        QQC2.Label {
            text: i18n("Keep the panel thick enough for magnified icons: icon size × magnification + a few pixels.")
            wrapMode: Text.Wrap
            Layout.maximumWidth: Kirigami.Units.gridUnit * 22
            font: Kirigami.Theme.smallFont
            opacity: 0.8
        }

        Item { Kirigami.FormData.isSection: true }

        QQC2.CheckBox {
            id: bounceOnLaunch
            Kirigami.FormData.label: i18n("Behaviour:")
            text: i18n("Bounce while an app launches")
        }
        QQC2.CheckBox {
            id: bounceOnAttention
            text: i18n("Bounce when an app needs attention")
        }
        QQC2.CheckBox {
            id: showIndicators
            text: i18n("Show dots under running apps")
        }
        QQC2.CheckBox {
            id: clickMinimizes
            text: i18n("Clicking the app in front minimizes it")
        }
        QQC2.CheckBox {
            id: onlyCurrentDesktop
            text: i18n("Only windows on the current desktop")
        }
        QQC2.CheckBox {
            id: onlyCurrentScreen
            text: i18n("Only windows on this screen")
        }
    }
}
