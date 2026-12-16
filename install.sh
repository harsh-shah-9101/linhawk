#!/usr/bin/env bash
# LinHawk installer - Windhawk mods ported to KDE Plasma 6.
#
#   ./install.sh                     install everything and apply the presets
#   ./install.sh --layout            ...and add the top bar + dock panels
#   ./install.sh --layout --replace  ...replacing your current panels
#   ./install.sh --no-presets        install the packages only
#
# Everything installs into your home directory; no root needed. Your KDE
# config files are backed up to ~/.local/share/linhawk/backups/ first, and
# ./uninstall.sh --restore puts them back.
#
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
do_presets=true
do_layout=false
replace_panels=false

for arg in "$@"; do
    case "$arg" in
        --layout) do_layout=true ;;
        --replace) replace_panels=true ;;
        --no-presets) do_presets=false ;;
        -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
        *) echo "unknown option: $arg (see --help)" >&2; exit 2 ;;
    esac
done

die() { echo "error: $*" >&2; exit 1; }
warn() { echo "warning: $*" >&2; }

# ---- checks ----------------------------------------------------------------
for tool in kpackagetool6 kwriteconfig6 dbus-send; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool not found. LinHawk needs KDE Plasma 6.
  Kubuntu 25.04 or newer / Ubuntu with 'sudo apt install kubuntu-desktop',
  Fedora KDE, openSUSE Tumbleweed, Arch, KDE neon..."
done

plasma_version="$(plasmashell --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -n1 || true)"
case "$plasma_version" in
    6.*) ;;
    "") warn "could not read the Plasma version; continuing" ;;
    *) die "Plasma $plasma_version found; LinHawk needs Plasma 6 (Kubuntu 24.04 still ships Plasma 5.27)." ;;
esac

if [ "${XDG_CURRENT_DESKTOP:-}" != "" ] && ! echo "$XDG_CURRENT_DESKTOP" | grep -qi kde; then
    warn "this session is '$XDG_CURRENT_DESKTOP', not Plasma. Packages install now; log into a
  'Plasma (Wayland)' session to see them (choose it on the login screen)."
fi

minor="${plasma_version#6.}"; minor="${minor%%.*}"
if [ -n "$plasma_version" ] && [ "${minor:-0}" -lt 2 ] 2>/dev/null; then
    warn "Plasma $plasma_version: the shake-cursor effect needs Plasma 6.2 or newer."
fi

# ---- backup ----------------------------------------------------------------
backup="$HOME/.local/share/linhawk/backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup"
for f in kwinrc breezerc krunnerrc kglobalshortcutsrc plasmashellrc plasma-org.kde.plasma.desktop-appletsrc; do
    if [ -f "$HOME/.config/$f" ]; then cp -p "$HOME/.config/$f" "$backup/"; fi
done
echo "==> Backed up your KDE settings to $backup"

# ---- packages --------------------------------------------------------------
install_pkg() { # type dir
    local type="$1" dir="$2"
    if kpackagetool6 --type "$type" --upgrade "$dir" >/dev/null 2>&1; then
        echo "    updated   $(basename "$dir")"
    elif kpackagetool6 --type "$type" --install "$dir" >/dev/null; then
        echo "    installed $(basename "$dir")"
    else
        die "could not install $dir"
    fi
}

echo "==> Installing KWin effect, scripts and window switchers"
install_pkg KWin/Effect "$here/kwin/effects/linhawk_genie"
install_pkg KWin/Script "$here/kwin/scripts/linhawk_translucent"
install_pkg KWin/Script "$here/kwin/scripts/linhawk_screen_corners"
for d in "$here"/kwin/tabbox/*/; do
    install_pkg KWin/WindowSwitcher "${d%/}"
done

echo "==> Installing Plasma widgets"
for d in "$here"/plasmoids/*/; do
    install_pkg Plasma/Applet "${d%/}"
done

# ---- presets / layout --------------------------------------------------------
if $do_presets; then
    bash "$here/presets/apply-presets.sh"
fi

if $do_layout; then
    echo "==> Applying the panel layout"
    if $replace_panels; then
        bash "$here/layout/apply-layout.sh" --replace
    else
        bash "$here/layout/apply-layout.sh"
    fi
fi

cat <<EOF

LinHawk is installed.
  - Window effects:  System Settings > Window Management > Desktop Effects
                     (LinHawk Genie Close, Magic Lamp, Wobbly Windows, Shake Cursor)
  - Scripts:         System Settings > Window Management > KWin Scripts
                     (Rounded Screen Corners, Translucent Windows - each has a settings button)
  - Alt+Tab styles:  System Settings > Window Management > Task Switcher > Visualization
                     (LinHawk iTab, LinHawk Flip 3D, LinHawk Radial Wheel)
  - Widgets:         right-click a panel > Add Widgets > "LinHawk"
Undo:              ./uninstall.sh --restore "$backup"
EOF
if ! $do_layout; then
    echo "Tip: ./layout/apply-layout.sh adds the macOS-style top bar and dock."
fi
