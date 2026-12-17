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

# Turn back on the docks install.sh turned off.
STATE_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/linhawk"
if [ -f "$STATE_DIR/disabled-docks" ]; then
    sort -u "$STATE_DIR/disabled-docks" | while read -r dock; do
        [ -n "$dock" ] || continue
        if gnome-extensions enable "$dock" 2>/dev/null; then
            echo "Turned $dock back on."
        else
            # GNOME Shell is not running: take it off the disabled list.
            listed=$(gsettings get org.gnome.shell disabled-extensions 2>/dev/null || echo "@as []")
            rest=$(printf '%s' "$listed" | sed -e "s/'$dock'//" -e 's/\[, */[/' -e 's/, *\]/]/' -e 's/, *, */, /')
            [ "$rest" = "[]" ] && rest="@as []"
            gsettings set org.gnome.shell disabled-extensions "$rest" && echo "Turned $dock back on."
        fi
    done
    rm -f "$STATE_DIR/disabled-docks"
fi

if [ "${1:-}" = "--reset" ]; then
    dconf reset -f /org/gnome/shell/extensions/linhawk/
    echo "Settings reset."
fi

echo "LinHawk removed. Log out and back in to finish."
