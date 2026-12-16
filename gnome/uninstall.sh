#!/usr/bin/env bash
# Removes the LinHawk GNOME Shell extension for the current user.
set -euo pipefail

UUID="linhawk@harsh-shah-9101.github.io"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"

gnome-extensions disable "$UUID" 2>/dev/null || true
current="$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo '[]')"
if [[ "$current" == *"$UUID"* ]]; then
    cleaned="$(printf '%s' "$current" | sed -e "s/, *'$UUID'//; s/'$UUID', *//; s/'$UUID'//")"
    gsettings set org.gnome.shell enabled-extensions "$cleaned"
fi

rm -rf "$DEST"

if [ "${1:-}" = "--reset" ]; then
    dconf reset -f /org/gnome/shell/extensions/linhawk/
    echo "Settings reset."
fi

echo "LinHawk removed. Log out and back in to finish."
