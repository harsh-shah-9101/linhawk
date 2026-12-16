#!/usr/bin/env bash
# Applies the LinHawk panel layout (top bar with island + bottom dock) to the
# running Plasma session.
#
#   ./layout/apply-layout.sh              add the two panels, keep existing ones
#   ./layout/apply-layout.sh --replace    remove existing panels first
#                                         (install.sh backs up the layout before)
#   ICON_SIZE=50 MAX_SCALE=130 ./layout/apply-layout.sh
#
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
replace=false
for arg in "$@"; do
    case "$arg" in
        --replace) replace=true ;;
        *) echo "unknown option: $arg" >&2; exit 2 ;;
    esac
done

icon_size="${ICON_SIZE:-50}"
max_scale="${MAX_SCALE:-130}"

script="$(sed -e "s/@REPLACE_PANELS@/$replace/" \
              -e "s/@ICON_SIZE@/$icon_size/" \
              -e "s/@MAX_SCALE@/$max_scale/" \
              "$here/linhawk-layout.js")"

if command -v qdbus6 >/dev/null 2>&1; then
    qdbus6 org.kde.plasmashell /PlasmaShell org.kde.PlasmaShell.evaluateScript "$script"
elif command -v qdbus >/dev/null 2>&1; then
    qdbus org.kde.plasmashell /PlasmaShell org.kde.PlasmaShell.evaluateScript "$script"
else
    dbus-send --session --print-reply --type=method_call --dest=org.kde.plasmashell \
        /PlasmaShell org.kde.PlasmaShell.evaluateScript "string:$script"
fi
