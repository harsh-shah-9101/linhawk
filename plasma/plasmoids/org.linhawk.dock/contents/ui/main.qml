/*
 * LinHawk Dock - Plasma 6 applet.
 *
 * Port of the Windhawk mods "macOS Style Dock" (dock look, magnifying
 * icons) and "Taskbar Dock Animation" (cosine magnification around the
 * pointer, bounce on launch). Put it alone in a floating, centred panel
 * (layout/apply-layout.sh does that) and the panel becomes the dock.
 *
 * Magnification: every icon keeps its resting centre; an icon at distance d
 * from the pointer grows by (maxScale - 1) * (cos(pi * d / radius) + 1) / 2,
 * so the icon under the pointer reaches maxScale and the effect fades out at
 * `effectRadius`. Icons are laid out by their magnified widths, centred.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.extras as PlasmaExtras
import org.kde.kirigami as Kirigami
import org.kde.taskmanager as TaskManager

PlasmoidItem {
    id: root

    readonly property bool vertical: Plasmoid.formFactor === PlasmaCore.Types.Vertical
    readonly property int iconSize: Math.max(16, Plasmoid.configuration.iconSize)
    readonly property int iconSpacing: Math.max(0, Plasmoid.configuration.iconSpacing)
    readonly property real maxScale: Math.max(100, Plasmoid.configuration.maxScale) / 100
    readonly property real effectRadius: Math.max(20, Plasmoid.configuration.effectRadius)
    readonly property int animationDuration: Math.max(0, Plasmoid.configuration.animationDuration)

    preferredRepresentation: fullRepresentation
    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    Plasmoid.constraintHints: Plasmoid.CanFillArea

    TaskManager.VirtualDesktopInfo {
        id: virtualDesktopInfo
    }

    TaskManager.ActivityInfo {
        id: activityInfo
    }

    TaskManager.TasksModel {
        id: tasksModel

        virtualDesktop: virtualDesktopInfo.currentDesktop
        activity: activityInfo.currentActivity
        screenGeometry: Plasmoid.containment.screenGeometry

        filterByVirtualDesktop: Plasmoid.configuration.onlyCurrentDesktop
        filterByScreen: Plasmoid.configuration.onlyCurrentScreen
        filterByActivity: true
        filterNotMinimized: false

        groupMode: TaskManager.TasksModel.GroupApplications
        groupInline: false
        separateLaunchers: false
        hideActivatedLaunchers: true
        launchInPlace: true
        sortMode: TaskManager.TasksModel.SortManual

        launcherList: Plasmoid.configuration.launchers
        onLauncherListChanged: {
            if (JSON.stringify(launcherList) !== JSON.stringify(Plasmoid.configuration.launchers)) {
                Plasmoid.configuration.launchers = launcherList;
            }
        }
    }

    // Click on an app: launch it, bring it to the front, or minimize it
    // when it already is in front. Clicking a group that is in front
    // cycles through its windows.
    function activateTask(index, model) {
        const modelIndex = tasksModel.makeModelIndex(index);
        if (model.IsLauncher || model.IsStartup) {
            tasksModel.requestActivate(modelIndex);
            return;
        }
        if (model.IsGroupParent) {
            const children = tasksModel.rowCount(modelIndex);
            let activeChild = -1;
            for (let i = 0; i < children; ++i) {
                const child = tasksModel.makeModelIndex(index, i);
                if (tasksModel.data(child, TaskManager.AbstractTasksModel.IsActive)) {
                    activeChild = i;
                    break;
                }
            }
            if (activeChild >= 0 && children > 1) {
                tasksModel.requestActivate(tasksModel.makeModelIndex(index, (activeChild + 1) % children));
            } else if (activeChild >= 0 && Plasmoid.configuration.clickMinimizes) {
                tasksModel.requestToggleMinimized(modelIndex);
            } else {
                tasksModel.requestActivate(tasksModel.makeModelIndex(index, 0));
            }
            return;
        }
        if (model.IsActive && Plasmoid.configuration.clickMinimizes) {
            tasksModel.requestToggleMinimized(modelIndex);
        } else {
            tasksModel.requestActivate(modelIndex);
        }
    }

    fullRepresentation: Item {
        id: dock

        readonly property int count: repeater.count
        readonly property real slot: root.iconSize + root.iconSpacing
        // Extra length the magnified icons need: the integral of the cosine
        // bump is (maxScale - 1) * radius, plus one slot of rounding slack.
        readonly property real extraLength: (root.maxScale - 1) * (root.effectRadius + slot)
        readonly property real restLength: count * slot
        readonly property real dockLength: Math.max(slot, restLength + extraLength)
        readonly property real mainLength: root.vertical ? height : width
        readonly property real crossLength: root.vertical ? width : height

        Layout.minimumWidth: root.vertical ? root.iconSize : dockLength
        Layout.preferredWidth: root.vertical ? root.iconSize * root.maxScale : dockLength
        Layout.maximumWidth: root.vertical ? Infinity : dockLength
        Layout.minimumHeight: root.vertical ? dockLength : root.iconSize
        Layout.preferredHeight: root.vertical ? dockLength : root.iconSize * root.maxScale
        Layout.maximumHeight: root.vertical ? dockLength : Infinity

        // Pointer position along the dock, and how much the magnification
        // is engaged (animated, so it eases in and out).
        readonly property real pointer: hover.hovered
            ? (root.vertical ? hover.point.position.y : hover.point.position.x)
            : -1
        property real engaged: hover.hovered ? 1 : 0
        Behavior on engaged {
            NumberAnimation {
                duration: root.animationDuration
                easing.type: Easing.OutCubic
            }
        }

        HoverHandler {
            id: hover
        }

        function scaleAt(i, pointer, engaged, count, mainLength) {
            if (engaged <= 0 || pointer < 0) {
                return 1;
            }
            const restStart = (mainLength - count * slot) / 2;
            const centre = restStart + slot * (i + 0.5);
            const d = Math.abs(pointer - centre) / root.effectRadius;
            if (d >= 1) {
                return 1;
            }
            return 1 + (root.maxScale - 1) * engaged * (Math.cos(Math.PI * d) + 1) / 2;
        }

        // { scales: [...], starts: [...] } for the current pointer.
        readonly property var geometry: {
            const scales = [];
            const starts = [];
            let total = 0;
            for (let i = 0; i < count; ++i) {
                const s = scaleAt(i, pointer, engaged, count, mainLength);
                scales.push(s);
                total += slot * s;
            }
            let at = (mainLength - total) / 2;
            for (let j = 0; j < count; ++j) {
                starts.push(at);
                at += slot * scales[j];
            }
            return { scales: scales, starts: starts };
        }

        Repeater {
            id: repeater
            model: tasksModel

            delegate: Item {
                id: task

                required property int index
                required property var model

                readonly property real magnification: dock.geometry.scales[index] !== undefined ? dock.geometry.scales[index] : 1
                readonly property real start: dock.geometry.starts[index] !== undefined ? dock.geometry.starts[index] : 0
                readonly property real length: dock.slot * magnification
                readonly property real iconPixels: root.iconSize * magnification
                readonly property bool running: !model.IsLauncher && !model.IsStartup
                readonly property int windowCount: model.IsGroupParent ? model.ChildCount : (running ? 1 : 0)

                x: root.vertical ? 0 : start
                y: root.vertical ? start : 0
                width: root.vertical ? dock.crossLength : length
                height: root.vertical ? length : dock.crossLength

                // Bounce away from the screen edge the dock sits on.
                readonly property point bounceDirection: {
                    switch (Plasmoid.location) {
                    case PlasmaCore.Types.TopEdge: return Qt.point(0, 1);
                    case PlasmaCore.Types.LeftEdge: return Qt.point(1, 0);
                    case PlasmaCore.Types.RightEdge: return Qt.point(-1, 0);
                    default: return Qt.point(0, -1);
                    }
                }
                property real bounce: 0

                SequentialAnimation {
                    id: bounceAnimation
                    loops: task.model.IsStartup ? Animation.Infinite : 3
                    running: (Plasmoid.configuration.bounceOnLaunch && task.model.IsStartup)
                             || (Plasmoid.configuration.bounceOnAttention && task.model.IsDemandingAttention)
                    onRunningChanged: {
                        if (!running) {
                            task.bounce = 0;
                        }
                    }
                    NumberAnimation {
                        target: task
                        property: "bounce"
                        from: 0
                        to: root.iconSize * 0.35
                        duration: 260
                        easing.type: Easing.OutQuad
                    }
                    NumberAnimation {
                        target: task
                        property: "bounce"
                        to: 0
                        duration: 260
                        easing.type: Easing.InQuad
                    }
                    PauseAnimation {
                        duration: 120
                    }
                }

                Kirigami.Icon {
                    id: icon
                    width: task.iconPixels
                    height: task.iconPixels
                    x: (task.width - width) / 2 + task.bounceDirection.x * task.bounce
                    y: (task.height - height) / 2 + task.bounceDirection.y * task.bounce
                    source: task.model.decoration
                    active: mouseArea.containsMouse
                    opacity: task.model.IsMinimized ? 0.75 : 1
                }

                // Running dots: one per window, up to three.
                Row {
                    visible: Plasmoid.configuration.showIndicators && task.running
                    spacing: 3
                    x: root.vertical
                        ? (Plasmoid.location === PlasmaCore.Types.RightEdge ? task.width - width - 1 : 1)
                        : (task.width - width) / 2
                    y: root.vertical
                        ? (task.height - height) / 2
                        : (Plasmoid.location === PlasmaCore.Types.TopEdge ? 1 : task.height - height - 1)
                    rotation: root.vertical ? 90 : 0

                    Repeater {
                        model: Math.min(Math.max(task.windowCount, 1), 3)
                        delegate: Rectangle {
                            width: task.model.IsActive ? 6 : 4
                            height: 4
                            radius: 2
                            color: Kirigami.Theme.textColor
                            opacity: task.model.IsActive ? 0.95 : 0.6
                        }
                    }
                }

                PlasmaCore.ToolTipArea {
                    anchors.fill: parent
                    mainText: task.model.display || ""
                    location: Plasmoid.location
                }

                MouseArea {
                    id: mouseArea
                    anchors.fill: parent
                    hoverEnabled: true
                    acceptedButtons: Qt.LeftButton | Qt.MiddleButton | Qt.RightButton
                    onClicked: (mouse) => {
                        const modelIndex = tasksModel.makeModelIndex(task.index);
                        if (mouse.button === Qt.MiddleButton) {
                            tasksModel.requestNewInstance(modelIndex);
                        } else if (mouse.button === Qt.RightButton) {
                            contextMenu.openRelative();
                        } else {
                            root.activateTask(task.index, task.model);
                        }
                    }
                }

                PlasmaExtras.Menu {
                    id: contextMenu
                    visualParent: task
                    placement: {
                        switch (Plasmoid.location) {
                        case PlasmaCore.Types.TopEdge: return PlasmaExtras.Menu.BottomPosedLeftAlignedPopup;
                        case PlasmaCore.Types.LeftEdge: return PlasmaExtras.Menu.RightPosedTopAlignedPopup;
                        case PlasmaCore.Types.RightEdge: return PlasmaExtras.Menu.LeftPosedTopAlignedPopup;
                        default: return PlasmaExtras.Menu.TopPosedLeftAlignedPopup;
                        }
                    }

                    PlasmaExtras.MenuItem {
                        text: task.model.AppName || task.model.display || ""
                        enabled: false
                    }
                    PlasmaExtras.MenuItem {
                        separator: true
                    }
                    PlasmaExtras.MenuItem {
                        text: i18n("New Window")
                        icon: "window-new"
                        visible: task.running
                        onClicked: tasksModel.requestNewInstance(tasksModel.makeModelIndex(task.index))
                    }
                    PlasmaExtras.MenuItem {
                        text: (task.model.IsLauncher || task.model.HasLauncher) ? i18n("Remove from Dock") : i18n("Keep in Dock")
                        icon: (task.model.IsLauncher || task.model.HasLauncher) ? "window-unpin" : "window-pin"
                        visible: String(task.model.LauncherUrlWithoutIcon || "").length > 0
                        onClicked: {
                            const url = task.model.LauncherUrlWithoutIcon;
                            if (task.model.IsLauncher || task.model.HasLauncher) {
                                tasksModel.requestRemoveLauncher(url);
                            } else {
                                tasksModel.requestAddLauncher(url);
                            }
                        }
                    }
                    PlasmaExtras.MenuItem {
                        separator: true
                        visible: task.running
                    }
                    PlasmaExtras.MenuItem {
                        text: task.windowCount > 1 ? i18n("Close All") : i18n("Close")
                        icon: "window-close"
                        visible: task.running
                        onClicked: tasksModel.requestClose(tasksModel.makeModelIndex(task.index))
                    }
                }
            }
        }

        // Drop .desktop files (from the launcher, Dolphin...) to pin them.
        DropArea {
            anchors.fill: parent
            onDropped: (drop) => {
                if (!drop.hasUrls) {
                    return;
                }
                drop.urls.forEach((url) => tasksModel.requestAddLauncher(url));
                drop.acceptProposedAction();
            }
        }

    }
}
