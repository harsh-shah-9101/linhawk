import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM

KCM.SimpleKCM {
    property alias cfg_showClock: showClock.checked
    property alias cfg_showSeconds: showSeconds.checked
    property alias cfg_showDate: showDate.checked
    property alias cfg_showMedia: showMedia.checked
    property alias cfg_expandOnHover: expandOnHover.checked
    property alias cfg_pillColor: pillColor.text
    property alias cfg_animationDuration: animationDuration.value

    Kirigami.FormLayout {
        QQC2.CheckBox {
            id: showClock
            Kirigami.FormData.label: i18n("Show:")
            text: i18n("Clock")
        }
        QQC2.CheckBox {
            id: showSeconds
            text: i18n("Seconds")
            enabled: showClock.checked
        }
        QQC2.CheckBox {
            id: showDate
            text: i18n("Date next to the clock")
            enabled: showClock.checked
        }
        QQC2.CheckBox {
            id: showMedia
            text: i18n("What is playing (MPRIS)")
        }
        QQC2.CheckBox {
            id: expandOnHover
            text: i18n("Grow on hover")
        }

        Item { Kirigami.FormData.isSection: true }

        QQC2.TextField {
            id: pillColor
            Kirigami.FormData.label: i18n("Pill colour (#RRGGBB):")
            placeholderText: "#000000"
        }
        QQC2.SpinBox {
            id: animationDuration
            Kirigami.FormData.label: i18n("Animation (ms):")
            from: 0
            to: 1500
            stepSize: 20
        }
    }
}
