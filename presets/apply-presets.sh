#!/usr/bin/env bash
# LinHawk presets: configures KDE Plasma 6's built-in effects and settings to
# match the Windhawk mods (with the values taken from the Windhawk setup this
# project was ported from). Safe to run again; install.sh backs up the
# config files first.
#
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

kw() { # file group key value
    kwriteconfig6 --file "$1" --group "$2" --key "$3" -- "$4"
}

# ---------------------------------------------------------------------------
# Values (edit here). Defaults = your Windhawk settings.
# ---------------------------------------------------------------------------
# Wobbly Windows: preset "High" = Stiffness 3, Drag 92, Move Factor 20.
WOBBLY_STIFFNESS=3
WOBBLY_DRAG=92
WOBBLY_MOVE_FACTOR=20
WOBBLY_RESIZE=true

# macOS Minimize Animation: duration_ms 450, close_animation on, direction up.
GENIE_DURATION_MS=450
GENIE_ANIMATE_CLOSE=true
GENIE_CLOSE_DIRECTION=0      # 0 up, 1 down, 2 left, 3 right
GENIE_ANIMATE_OPEN=false     # launch_animation was off

# Mac Magnifying Cursor: maxScalePercent 400.
SHAKE_MAGNIFICATION=4

# Alt+Tab Flip 3D: style iTab. Others: linhawk_flip3d, linhawk_radial,
# or Plasma's own: thumbnail_grid, org.kde.breeze.desktop, coverswitch, flipswitch.
TABBOX_LAYOUT=linhawk_itab

# Monitor Rounded Edges: radius 10, black, 1px #33FFFFFF border, hide in fullscreen.
CORNER_RADIUS=10
CORNER_SQUIRCLE=false
CORNER_COLOR="0,0,0"
CORNER_BORDER=1
CORNER_BORDER_COLOR="255,255,255,51"
CORNER_HIDE_FULLSCREEN=true

# Translucent Windows.
TRANSLUCENT_ACTIVE=94
TRANSLUCENT_INACTIVE=86

# ---------------------------------------------------------------------------
echo "==> Window effects"
# Wobbly Windows (built in)
kw kwinrc Plugins wobblywindowsEnabled true
kw kwinrc Effect-wobblywindows Stiffness "$WOBBLY_STIFFNESS"
kw kwinrc Effect-wobblywindows Drag "$WOBBLY_DRAG"
kw kwinrc Effect-wobblywindows MoveFactor "$WOBBLY_MOVE_FACTOR"
kw kwinrc Effect-wobblywindows MoveWobble true
kw kwinrc Effect-wobblywindows ResizeWobble "$WOBBLY_RESIZE"
kw kwinrc Effect-wobblywindows AdvancedMode false

# Genie minimize / restore: Magic Lamp (built in); Squash would compete.
kw kwinrc Plugins magiclampEnabled true
kw kwinrc Plugins squashEnabled false
kw kwinrc Effect-magiclamp AnimationDuration "$GENIE_DURATION_MS"

# Genie close: LinHawk effect, replaces Plasma's open/close animations.
kw kwinrc Plugins linhawk_genieEnabled true
kw kwinrc Plugins scaleEnabled false
kw kwinrc Plugins glideEnabled false
kw kwinrc Plugins fadeEnabled false
kw kwinrc Effect-linhawk_genie Duration "$GENIE_DURATION_MS"
kw kwinrc Effect-linhawk_genie AnimateClose "$GENIE_ANIMATE_CLOSE"
kw kwinrc Effect-linhawk_genie CloseDirection "$GENIE_CLOSE_DIRECTION"
kw kwinrc Effect-linhawk_genie AnimateOpen "$GENIE_ANIMATE_OPEN"

# Shake cursor to find it (built in since Plasma 6.2).
kw kwinrc Plugins shakecursorEnabled true
kw kwinrc Effect-shakecursor Magnification "$SHAKE_MAGNIFICATION"

# Blur behind translucent surfaces (the acrylic part of Translucent Windows).
kw kwinrc Plugins blurEnabled true
kw kwinrc Plugins linhawk_translucentEnabled true
kw kwinrc Script-linhawk_translucent ActiveOpacity "$TRANSLUCENT_ACTIVE"
kw kwinrc Script-linhawk_translucent InactiveOpacity "$TRANSLUCENT_INACTIVE"

# Rounded screen corners.
kw kwinrc Plugins linhawk_screen_cornersEnabled true
kw kwinrc Script-linhawk_screen_corners Radius "$CORNER_RADIUS"
kw kwinrc Script-linhawk_screen_corners Squircle "$CORNER_SQUIRCLE"
kw kwinrc Script-linhawk_screen_corners Color "$CORNER_COLOR"
kw kwinrc Script-linhawk_screen_corners BorderThickness "$CORNER_BORDER"
kw kwinrc Script-linhawk_screen_corners BorderColor "$CORNER_BORDER_COLOR"
kw kwinrc Script-linhawk_screen_corners HideInFullscreen "$CORNER_HIDE_FULLSCREEN"

echo "==> Alt+Tab switcher: $TABBOX_LAYOUT"
kw kwinrc TabBox LayoutName "$TABBOX_LAYOUT"
kw kwinrc TabBox HighlightWindows false
kw kwinrc TabBox ShowTabBox true
kw kwinrc TabBox DelayTime 90            # showDelay 90 ms
kw kwinrc TabBox MinimizedMode 0         # includeMinimized: show minimized windows too

echo "==> Invisible window borders (Breeze)"
kw kwinrc org.kde.kdecoration2 BorderSize None
kw kwinrc org.kde.kdecoration2 BorderSizeAuto false
kw breezerc Common OutlineIntensity OutlineOff

echo "==> Run dialog: KRunner, centred, with history, on Meta+R"
kw krunnerrc General FreeFloating true
kw krunnerrc General historyBehavior CompletionSuggestion
kw krunnerrc General RetainPriorSearch false
kwriteconfig6 --file kglobalshortcutsrc --group services --group org.kde.krunner.desktop \
    --key _launch -- "$(printf 'Alt+Space\tAlt+F2\tSearch\tMeta+R')"

echo "==> Reloading KWin"
dbus-send --session --type=method_call --dest=org.kde.KWin /KWin org.kde.KWin.reconfigure || true
dbus-send --session --type=method_call --dest=org.kde.KWin /Scripting org.kde.kwin.Scripting.start || true
echo "Presets applied. Global shortcut changes (Meta+R) apply after logging out and in."
