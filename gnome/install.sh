#!/usr/bin/env bash
# Installs the LinHawk GNOME Shell extension for the current user.
set -euo pipefail

UUID="linhawk@harsh-shah-9101.github.io"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/$UUID"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"

if ! command -v gnome-shell >/dev/null 2>&1; then
    echo "gnome-shell not found: LinHawk for GNOME needs a GNOME session." >&2
    exit 1
fi

version="$(gnome-shell --version | grep -oE '[0-9]+' | head -n1)"
if [ "${version:-0}" -lt 46 ]; then
    echo "GNOME Shell $version detected; LinHawk needs GNOME 46 or newer (Ubuntu 24.04+)." >&2
    exit 1
fi

if ! command -v glib-compile-schemas >/dev/null 2>&1; then
    echo "glib-compile-schemas missing. Install it with: sudo apt install libglib2.0-bin" >&2
    exit 1
fi

echo "Installing to $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "$SRC"/. "$DEST"/
glib-compile-schemas "$DEST/schemas"

# Enable it. A running GNOME Shell only notices new extensions after a
# re-login on Wayland, so also add it to the enabled list directly.
if gnome-extensions enable "$UUID" 2>/dev/null; then
    echo "Enabled."
else
    current="$(gsettings get org.gnome.shell enabled-extensions)"
    if [[ "$current" != *"$UUID"* ]]; then
        if [[ "$current" == "@as []" || "$current" == "[]" ]]; then
            gsettings set org.gnome.shell enabled-extensions "['$UUID']"
        else
            gsettings set org.gnome.shell enabled-extensions "${current%]*}, '$UUID']"
        fi
    fi
    echo "Added to enabled extensions."
fi
gsettings set org.gnome.shell disable-user-extensions false

echo
if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
    echo "Log out and back in to load LinHawk (Wayland cannot restart GNOME Shell in place)."
else
    echo "Press Alt+F2, type r and press Enter to restart GNOME Shell, or log out and back in."
fi
echo "Settings: gnome-extensions prefs $UUID"
echo "Logs:     journalctl -f -o cat /usr/bin/gnome-shell | grep -i linhawk"
