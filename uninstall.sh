#!/usr/bin/env bash
# LinHawk uninstaller.
#
#   ./uninstall.sh                      remove LinHawk packages, turn its plugins off
#   ./uninstall.sh --restore DIR        ...and restore the config backup in DIR
#                                       (backups: ~/.local/share/linhawk/backups/)
#
# Panels created by the layout script are not removed automatically; remove
# them in panel edit mode, or use --restore with the backup made before the
# layout was applied (plasmashell is restarted to load the old panels).
#
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

restore=""
while [ $# -gt 0 ]; do
    case "$1" in
        --restore) restore="${2:-}"; shift 2 ;;
        -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
done

remove_pkg() { # type id
    kpackagetool6 --type "$1" --remove "$2" >/dev/null 2>&1 && echo "    removed $2" || true
}

echo "==> Turning LinHawk plugins off"
for key in linhawk_genieEnabled linhawk_translucentEnabled linhawk_screen_cornersEnabled; do
    kwriteconfig6 --file kwinrc --group Plugins --key "$key" false
done

echo "==> Removing packages"
remove_pkg KWin/Effect linhawk_genie
remove_pkg KWin/Script linhawk_translucent
remove_pkg KWin/Script linhawk_screen_corners
remove_pkg KWin/WindowSwitcher linhawk_itab
remove_pkg KWin/WindowSwitcher linhawk_flip3d
remove_pkg KWin/WindowSwitcher linhawk_radial
remove_pkg Plasma/Applet org.linhawk.dock
remove_pkg Plasma/Applet org.linhawk.island
remove_pkg Plasma/Applet org.linhawk.charging

if [ -n "$restore" ]; then
    [ -d "$restore" ] || { echo "error: no backup at $restore" >&2; exit 1; }
    echo "==> Restoring config files from $restore"
    # plasmashell rewrites its panel layout when it exits, so stop it while
    # the old layout is copied back, then start it again.
    if [ -f "$restore/plasma-org.kde.plasma.desktop-appletsrc" ]; then
        systemctl --user stop plasma-plasmashell.service 2>/dev/null || kquitapp6 plasmashell 2>/dev/null || true
        sleep 1
    fi
    for f in "$restore"/*; do
        if [ -f "$f" ]; then cp -p "$f" "$HOME/.config/"; fi
    done
    if [ -f "$restore/plasma-org.kde.plasma.desktop-appletsrc" ]; then
        systemctl --user start plasma-plasmashell.service 2>/dev/null || (setsid plasmashell >/dev/null 2>&1 &)
    fi
    echo "    Log out and back in so the restored global shortcuts load."
else
    # Without a backup, at least give the Alt+Tab switcher back.
    current="$(kreadconfig6 --file kwinrc --group TabBox --key LayoutName 2>/dev/null || true)"
    case "$current" in
        linhawk_*) kwriteconfig6 --file kwinrc --group TabBox --key LayoutName thumbnail_grid ;;
    esac
fi

dbus-send --session --type=method_call --dest=org.kde.KWin /KWin org.kde.KWin.reconfigure || true
echo "Done."
