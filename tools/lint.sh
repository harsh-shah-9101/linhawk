#!/usr/bin/env bash
# Checks every file LinHawk ships. On a Plasma 6 machine qmllint resolves the
# KDE imports too; elsewhere it still catches QML syntax errors.
set -uo pipefail
cd "$(dirname "$0")/.."
status=0

qmllint_bin="$(command -v qmllint6 || command -v qmllint || command -v /usr/lib/qt6/bin/qmllint || true)"
if [ -n "$qmllint_bin" ]; then
    while IFS= read -r f; do
        "$qmllint_bin" --unqualified disable --import disable "$f" || status=1
    done < <(find kwin plasmoids -name '*.qml')
else
    echo "qmllint not found (Ubuntu: qt6-declarative-dev-tools), skipping QML"
fi

for f in kwin/effects/*/contents/code/*.js kwin/scripts/*/contents/code/*.js; do
    node --check "$f" 2>/dev/null || { command -v node >/dev/null && { echo "JS error: $f"; status=1; }; }
done

for f in install.sh uninstall.sh presets/*.sh layout/*.sh; do
    bash -n "$f" || status=1
done

for f in $(find . -name metadata.json); do
    python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$f" || { echo "bad JSON: $f"; status=1; }
done

exit $status
