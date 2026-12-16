/*
 * LinHawk Translucent Windows - KWin (Plasma 6) script.
 *
 * Port of the Windhawk mod "Translucent Windows". On Windows the mod swaps
 * window backgrounds for Acrylic/Mica and repaints the theme. On Plasma the
 * compositor does that part: this script sets per-window opacity (with
 * per-application rules, the mod's "Process Rules"), and KWin's Blur effect
 * blurs what shows through, giving the acrylic look.
 *
 * Rules syntax (config key "Rules"):  class=active/inactive; class2=active
 *   e.g. "org.kde.konsole=85/75; dolphin=92"
 * The class is matched against the window's resource class, resource name
 * and desktop file name, case-insensitively.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
"use strict";

function clampPercent(value, fallback) {
    const n = Number(value);
    if (!isFinite(n) || n <= 0) {
        return fallback;
    }
    return Math.min(Math.max(n, 10), 100);
}

function splitList(text) {
    return String(text || "")
        .toLowerCase()
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

function parseRules(text) {
    const rules = {};
    String(text || "").split(";").forEach((chunk) => {
        const eq = chunk.indexOf("=");
        if (eq <= 0) {
            return;
        }
        const name = chunk.slice(0, eq).trim().toLowerCase();
        const values = chunk.slice(eq + 1).split("/");
        const active = clampPercent(values[0], 100);
        const inactive = clampPercent(values.length > 1 ? values[1] : values[0], active);
        if (name) {
            rules[name] = { active: active, inactive: inactive };
        }
    });
    return rules;
}

const config = {
    active: clampPercent(readConfig("ActiveOpacity", 94), 94),
    inactive: clampPercent(readConfig("InactiveOpacity", 86), 86),
    dialog: clampPercent(readConfig("DialogOpacity", 96), 96),
    onlyListed: readConfig("OnlyListed", false) === true,
    rules: parseRules(readConfig("Rules", "")),
    excluded: splitList(readConfig("ExcludedClasses", ""))
};

function namesOf(window) {
    return [window.resourceClass, window.resourceName, window.desktopFileName]
        .map((s) => String(s || "").toLowerCase())
        .filter((s) => s.length > 0);
}

function ruleFor(window) {
    const names = namesOf(window);
    for (let i = 0; i < names.length; ++i) {
        if (Object.prototype.hasOwnProperty.call(config.rules, names[i])) {
            return config.rules[names[i]];
        }
    }
    return null;
}

function isExcluded(window) {
    const names = namesOf(window);
    return names.some((n) => config.excluded.indexOf(n) !== -1);
}

function isCandidate(window) {
    if (!window || window.deleted) {
        return false;
    }
    if (window.desktopWindow || window.dock || window.specialWindow
            || window.popupWindow || window.splash || window.notification
            || window.onScreenDisplay || window.criticalNotification) {
        return false;
    }
    if (!(window.normalWindow || window.dialog)) {
        return false;
    }
    return !isExcluded(window);
}

function targetOpacity(window) {
    // Fullscreen windows (video, games, presentations) stay opaque.
    if (window.fullScreen) {
        return 1.0;
    }
    const rule = ruleFor(window);
    if (!rule && config.onlyListed) {
        return 1.0;
    }
    const isActive = window === workspace.activeWindow;
    if (rule) {
        return (isActive ? rule.active : rule.inactive) / 100;
    }
    if (window.dialog) {
        return config.dialog / 100;
    }
    return (isActive ? config.active : config.inactive) / 100;
}

function apply(window) {
    if (!isCandidate(window)) {
        return;
    }
    const value = targetOpacity(window);
    if (Math.abs(window.opacity - value) > 0.001) {
        window.opacity = value;
    }
}

function applyAll() {
    workspace.windowList().forEach(apply);
}

const tracked = {};

function track(window) {
    if (!window) {
        return;
    }
    const id = String(window.internalId);
    if (tracked[id]) {
        return;
    }
    tracked[id] = true;
    window.fullScreenChanged.connect(() => apply(window));
    window.closed.connect(() => delete tracked[id]);
    apply(window);
}

workspace.windowList().forEach(track);
workspace.windowAdded.connect(track);
// Activation changes which window is "active" and which is "inactive".
workspace.windowActivated.connect(applyAll);
