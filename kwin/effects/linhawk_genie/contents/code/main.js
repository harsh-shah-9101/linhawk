/*
 * LinHawk Genie Close - KWin (Plasma 6) scripted effect.
 *
 * Port of the close/launch half of the Windhawk mod "macOS Minimize
 * Animation". Minimize and restore are left to KWin's built-in Magic Lamp
 * effect, which already is a real mesh genie; this effect adds what the mod
 * adds on top of it:
 *   - a genie-like close that pours the window into the centre of one screen
 *     edge (mod setting "close_direction": up / down / left / right),
 *   - an optional reverse genie when an application window first opens
 *     (mod setting "launch_animation"),
 *   - an exclusion list matched on the window class (mod setting
 *     "excluded_programs").
 *
 * Scripted effects cannot warp a window mesh, so the "neck" of the genie is
 * approximated: the axis across the flow collapses early and fast while the
 * axis along the flow lags behind, and the window accelerates toward the
 * target point. Visually close to the mod's classic engine.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
"use strict";

const DIRECTION_UP = 0;
const DIRECTION_DOWN = 1;
const DIRECTION_LEFT = 2;
const DIRECTION_RIGHT = 3;

const genie = {
    duration: 450,
    animateClose: true,
    animateOpen: false,
    direction: DIRECTION_UP,
    excluded: [],

    loadConfig() {
        const ms = Number(effect.readConfig("Duration", 450)) || 450;
        genie.duration = animationTime(Math.min(Math.max(ms, 50), 2000));
        genie.animateClose = effect.readConfig("AnimateClose", true) !== false;
        genie.animateOpen = effect.readConfig("AnimateOpen", false) === true;
        genie.direction = Number(effect.readConfig("CloseDirection", DIRECTION_UP)) || 0;
        genie.excluded = String(effect.readConfig("ExcludedClasses", ""))
            .toLowerCase()
            .split(/[,;\s]+/)
            .map((s) => s.replace(/\.exe$/, "").trim())
            .filter((s) => s.length > 0);
    },

    isExcluded(window) {
        if (genie.excluded.length === 0) {
            return false;
        }
        const cls = String(window.windowClass || "").toLowerCase();
        // windowClass is "<resource name> <resource class>".
        const parts = cls.split(" ");
        return genie.excluded.some((name) => parts.indexOf(name) !== -1 || cls === name);
    },

    // Same heuristics as KWin's own scale effect: animate real application
    // windows and dialogs, never popups, OSDs, the lock screen or panels.
    isGenieWindow(window) {
        if (window.windowClass === "plasmashell plasmashell"
                || window.windowClass === "plasmashell org.kde.plasmashell") {
            return window.hasDecoration;
        }
        if (genie.isExcluded(window)) {
            return false;
        }
        if (window.popupWindow || window.lockScreen || window.outline) {
            return false;
        }
        if (window.x11Client && !window.managed) {
            return false;
        }
        if (window.hasDecoration) {
            return true;
        }
        return window.normalWindow || window.dialog;
    },

    screenRect(window) {
        const output = window.screen;
        if (output && output.geometry) {
            return output.geometry;
        }
        return effects.virtualScreenGeometry;
    },

    windowRect(window) {
        return window.frameGeometry || window.geometry;
    },

    // The point on the window's screen the genie flows to (or comes from).
    targetPoint(window, direction) {
        const s = genie.screenRect(window);
        switch (direction) {
        case DIRECTION_DOWN:
            return { x: s.x + s.width / 2, y: s.y + s.height };
        case DIRECTION_LEFT:
            return { x: s.x, y: s.y + s.height / 2 };
        case DIRECTION_RIGHT:
            return { x: s.x + s.width, y: s.y + s.height / 2 };
        case DIRECTION_UP:
        default:
            return { x: s.x + s.width / 2, y: s.y };
        }
    },

    // Builds the animation list. `closing` = towards the point, otherwise
    // out of it. Scale value1 is x, value2 is y.
    buildAnimations(window, direction, closing) {
        const r = genie.windowRect(window);
        const p = genie.targetPoint(window, direction);
        const dx = p.x - (r.x + r.width / 2);
        const dy = p.y - (r.y + r.height / 2);
        const vertical = direction === DIRECTION_UP || direction === DIRECTION_DOWN;

        // Across the flow the window necks down quickly; along it, slowly.
        const neck = 0.04;
        const length = 0.12;
        const full = { value1: 1.0, value2: 1.0 };
        const offset = { value1: dx, value2: dy };
        const none = { value1: 0, value2: 0 };
        const d = genie.duration;

        // Two Scale animations combine multiplicatively in KWin, which lets
        // the two axes follow different curves.
        const crossAxis = vertical ? { value1: neck, value2: 1.0 } : { value1: 1.0, value2: neck };
        const flowAxis = vertical ? { value1: 1.0, value2: length } : { value1: length, value2: 1.0 };

        if (closing) {
            return [
                { type: Effect.Scale, from: full, to: crossAxis, curve: QEasingCurve.OutCubic, duration: d * 0.75 },
                { type: Effect.Scale, from: full, to: flowAxis, curve: QEasingCurve.InQuad, duration: d },
                { type: Effect.Translation, from: none, to: offset, curve: QEasingCurve.InCubic, duration: d },
                { type: Effect.Opacity, from: 1.0, to: 0.0, curve: QEasingCurve.InQuint, duration: d }
            ];
        }
        return [
            { type: Effect.Scale, from: crossAxis, to: full, curve: QEasingCurve.InCubic, duration: d * 0.75, delay: d * 0.25 },
            { type: Effect.Scale, from: flowAxis, to: full, curve: QEasingCurve.OutQuad, duration: d },
            { type: Effect.Translation, from: offset, to: none, curve: QEasingCurve.OutCubic, duration: d },
            { type: Effect.Opacity, from: 0.0, to: 1.0, curve: QEasingCurve.OutQuint, duration: d }
        ];
    },

    setupForcedRoles(window) {
        window.setData(Effect.WindowForceBackgroundContrastRole, true);
        window.setData(Effect.WindowForceBlurRole, true);
    },

    cleanupForcedRoles(window) {
        window.setData(Effect.WindowForceBackgroundContrastRole, null);
        window.setData(Effect.WindowForceBlurRole, null);
    },

    slotWindowAdded(window) {
        if (!genie.animateOpen || effects.hasActiveFullScreenEffect) {
            return;
        }
        if (!window.visible || !genie.isGenieWindow(window)) {
            return;
        }
        if (effect.isGrabbed(window, Effect.WindowAddedGrabRole)) {
            return;
        }
        genie.setupForcedRoles(window);
        // Launches come out of the dock / taskbar edge.
        window.genieOpenAnimation = animate({
            window: window,
            duration: genie.duration,
            animations: genie.buildAnimations(window, DIRECTION_DOWN, false)
        });
    },

    slotWindowClosed(window) {
        if (!genie.animateClose || effects.hasActiveFullScreenEffect) {
            return;
        }
        if (!window.visible || window.skipsCloseAnimation || !genie.isGenieWindow(window)) {
            return;
        }
        if (effect.isGrabbed(window, Effect.WindowClosedGrabRole)) {
            return;
        }
        if (window.genieOpenAnimation) {
            cancel(window.genieOpenAnimation);
            delete window.genieOpenAnimation;
        }
        genie.setupForcedRoles(window);
        window.genieCloseAnimation = animate({
            window: window,
            duration: genie.duration,
            animations: genie.buildAnimations(window, genie.direction, true)
        });
    },

    slotWindowDataChanged(window, role) {
        if (role === Effect.WindowAddedGrabRole) {
            if (window.genieOpenAnimation && effect.isGrabbed(window, role)) {
                cancel(window.genieOpenAnimation);
                delete window.genieOpenAnimation;
                genie.cleanupForcedRoles(window);
            }
        } else if (role === Effect.WindowClosedGrabRole) {
            if (window.genieCloseAnimation && effect.isGrabbed(window, role)) {
                cancel(window.genieCloseAnimation);
                delete window.genieCloseAnimation;
                genie.cleanupForcedRoles(window);
            }
        }
    },

    slotAnimationEnded(window) {
        delete window.genieOpenAnimation;
        delete window.genieCloseAnimation;
        genie.cleanupForcedRoles(window);
    },

    init() {
        genie.loadConfig();
        effect.configChanged.connect(genie.loadConfig);
        effect.animationEnded.connect(genie.slotAnimationEnded);
        effects.windowAdded.connect(genie.slotWindowAdded);
        effects.windowClosed.connect(genie.slotWindowClosed);
        effects.windowDataChanged.connect(genie.slotWindowDataChanged);
    }
};

genie.init();
