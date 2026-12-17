#!/usr/bin/env bash
# Starts a real GNOME Shell (headless, Wayland) with LinHawk enabled, drives it
# with a virtual keyboard and mouse, and saves screenshots, the module states
# and the shell's log in $OUT. Run it inside `dbus-run-session`.
#
#   OUT=/tmp/out dbus-run-session -- bash gnome/tests/shell-test.sh
set -u

UUID="linhawk@harsh-shah-9101.github.io"
OUT="${OUT:-$PWD/gnome-test}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$OUT"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/xdg-$$}"
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
export XDG_SESSION_TYPE=wayland
export GSETTINGS_BACKEND=keyfile

# A private system bus with a fake login manager and a battery, when the
# machine has none (containers).
if [ "${LINHAWK_FAKE_SYSTEM:-0}" = 1 ]; then
    cat > /tmp/lh-system.conf <<'CONF'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>system</type>
  <listen>unix:path=/tmp/lh-system-bus</listen>
  <policy context="default">
    <allow user="*"/><allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/>
  </policy>
</busconfig>
CONF
    dbus-daemon --config-file=/tmp/lh-system.conf --fork
    export DBUS_SYSTEM_BUS_ADDRESS=unix:path=/tmp/lh-system-bus
    python3 -m dbusmock --system --template logind >/dev/null 2>&1 &
    python3 -m dbusmock --system --template upower >/dev/null 2>&1 &
    sleep 2
    gdbus call --system --dest org.freedesktop.UPower --object-path /org/freedesktop/UPower \
        --method org.freedesktop.DBus.Mock.AddDischargingBattery BAT0 Battery 76.0 9000 >/dev/null 2>&1 || true
    gdbus call --system --dest org.freedesktop.UPower --object-path /org/freedesktop/UPower \
        --method org.freedesktop.DBus.Mock.SetupDisplayDevice 2 2 76.0 40.0 52.0 10.0 9000 0 true battery-good-symbolic 1 \
        >/dev/null 2>&1 || echo "no display device mock"
fi

# Install LinHawk and enable it before the shell starts.
bash "$HERE/../install.sh" || true
gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999' 2>/dev/null || true
# The test pointer starts at 0,0: keep it from opening the overview.
gsettings set org.gnome.desktop.interface enable-hot-corners false
# Keep GNOME's own banners ("Screen Lock disabled") off the island.
gsettings set org.gnome.desktop.notifications show-banners false
# Dark style, like the user's desktop, and every island item on.
gsettings set org.gnome.desktop.interface color-scheme prefer-dark
LH="gsettings --schemadir $HOME/.local/share/gnome-shell/extensions/$UUID/schemas set org.gnome.shell.extensions.linhawk"
$LH island-volume true
$LH island-volume-percent true
$LH island-bell true
$LH island-autohide false
# The dock stays up (Liquid Glass is easier to see on a busy wallpaper).
$LH dock-autohide never
WALL="$HOME/linhawk-wall.svg"
cat > "$WALL" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#1d4e89"/><stop offset="0.5" stop-color="#7b2d8b"/><stop offset="1" stop-color="#e36414"/>
  </linearGradient></defs>
  <rect width="1920" height="1080" fill="url(#g)"/>
  <g stroke="#ffffff" stroke-opacity="0.55" stroke-width="6">
    <line x1="0" y1="960" x2="1920" y2="960"/><line x1="0" y1="1000" x2="1920" y2="1000"/>
    <line x1="0" y1="1040" x2="1920" y2="1040"/>
    <line x1="700" y1="900" x2="700" y2="1080"/><line x1="960" y1="900" x2="960" y2="1080"/>
    <line x1="1220" y1="900" x2="1220" y2="1080"/>
  </g>
</svg>
SVG
gsettings set org.gnome.desktop.background picture-uri "file://$WALL"
gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALL"
gsettings set org.gnome.desktop.background picture-options stretched

# Run the shell the way Ubuntu does (Ubuntu Dock, AppIndicators, Yaru) when
# the Ubuntu session is installed.
MODE=()
if [ -f /usr/share/gnome-shell/modes/ubuntu.json ]; then
    MODE=(--mode=ubuntu)
    echo "Session mode: ubuntu"
fi
gnome-shell --headless --wayland --virtual-monitor 1920x1080 --unsafe-mode "${MODE[@]}" \
    > "$OUT/shell.log" 2>&1 &
SHELL_PID=$!

call() { gdbus call --session --dest org.gnome.Shell "$@"; }
for _ in $(seq 1 90); do
    call --object-path /org/gnome/Shell --method org.freedesktop.DBus.Properties.Get \
        org.gnome.Shell ShellVersion >/dev/null 2>&1 && break
    sleep 1
done
echo "Shell: $(call --object-path /org/gnome/Shell --method org.freedesktop.DBus.Properties.Get org.gnome.Shell ShellVersion 2>&1)"
sleep 6

ev() {
    call --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1" 2>&1
}
shot() {
    call --object-path /org/gnome/Shell/Screenshot --method org.gnome.Shell.Screenshot.Screenshot \
        false false "$OUT/$1.png" >/dev/null 2>&1 || echo "screenshot $1 failed"
    echo "--- $1"
}
# A close-up of the island (x y w h around the top centre).
crop() {
    area "$1" 660 0 600 90
}
area() {
    call --object-path /org/gnome/Shell/Screenshot --method org.gnome.Shell.Screenshot.ScreenshotArea \
        "$2" "$3" "$4" "$5" false "$OUT/$1.png" >/dev/null 2>&1 || echo "area $1 failed"
    echo "--- $1"
}
step() { echo; echo "=== $1"; }

PRE="const ext = Main.extensionManager.lookup('$UUID'); const L = ext?.stateObj;
const Clutter = imports.gi.Clutter; const GLib = imports.gi.GLib;
const seat = Clutter.get_default_backend().get_default_seat();
global._lhKeys ??= seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
global._lhMouse ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
const now = () => GLib.get_monotonic_time();
const key = (k, down) => global._lhKeys.notify_keyval(now(), k, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
const move = (x, y) => global._lhMouse.notify_absolute_motion(now(), x, y);
const click = (x, y, b = 1) => { move(x, y); global._lhMouse.notify_button(now(), b, Clutter.ButtonState.PRESSED); global._lhMouse.notify_button(now(), b, Clutter.ButtonState.RELEASED); };
const center = a => { const [x, y] = a.get_transformed_position(); const [w, h] = a.get_transformed_size(); return [x + w / 2, y + h / 2]; };"

step "state"
ev "Main.overview.hide(); 'ok'"
sleep 2
ev "JSON.stringify(Main.extensionManager.getUuids().map(u => [u, Main.extensionManager.lookup(u)?.state, String(Main.extensionManager.lookup(u)?.error ?? '')]))"
ev "$PRE
JSON.stringify({state: ext?.state, error: String(ext?.error ?? ''), running: L?._running ? [...L._running.keys()] : null,
  panelBoxVisible: Main.layoutManager.panelBox.visible,
  island: (() => { const i = L?.getModule('island'); if (!i?._actor) return null; const a = i._actor;
     return {x: a.x, y: a.y, w: a.width, h: a.height, visible: a.visible, mapped: a.mapped, opacity: a.opacity, items: i._items.filter(b => b.visible).length}; })()})"
shot 01-desktop

step "island hover (move to the top centre)"
ev "$PRE move(960, 4); 'ok'"
sleep 1.5
shot 02-island-hover
crop 02b-island-close
ev "$PRE const i = L.getModule('island'); const b = i._items.find(x => x.accessible_name === 'Control center'); const [x, y] = center(b); move(x, y); JSON.stringify({x, y})"
sleep 0.8
crop 02c-island-item-hover
ev "$PRE move(960, 400); 'away'"
sleep 0.5

step "island panel opening (mid-animation)"
ev "$PRE const i = L.getModule('island'); i._panels.toggle('control', null); 'opening'"
sleep 0.15
shot 03a-panel-opening
sleep 1.2
ev "$PRE L.getModule('island')._panels.close(); 'closing'"
sleep 0.15
shot 03b-panel-closing
sleep 0.8

for panel in control sound calendar battery power menu; do
    step "island panel: $panel"
    ev "$PRE const i = L.getModule('island'); i._panels.toggle('$panel', null); JSON.stringify({open: i._panels.isOpen})"
    sleep 1.2
    shot "03-panel-$panel"
    ev "$PRE L.getModule('island')._panels.close(true); 'closed'"
    sleep 0.4
done

step "island: click the clock with the mouse"
ev "$PRE const i = L.getModule('island'); if (i._minimized) i._expandFromLine(); 'ok'"
sleep 0.8
ev "$PRE const i = L.getModule('island'); const [x, y] = center(i._clock); click(x, y); JSON.stringify({x, y})"
sleep 1.2
shot 04-clock-click
ev "$PRE key(Clutter.KEY_Escape, true); key(Clutter.KEY_Escape, false); 'esc'"
sleep 0.6

step "Siri: press Super"
ev "$PRE key(Clutter.KEY_Super_L, true); 'super down'"
sleep 0.1
ev "$PRE key(Clutter.KEY_Super_L, false); 'super up'"
sleep 0.25
shot 05-siri-intro
sleep 1.2
ev "$PRE const s = L.getModule('siri'); JSON.stringify({popup: !!s?._popup, overview: Main.overview.visible})"
shot 06-siri-open
ev "$PRE const p = L.getModule('siri')._popup; if (p) p._entry.text = 'term'; 'typed'"
sleep 0.8
shot 07-siri-search
ev "$PRE key(Clutter.KEY_Escape, true); key(Clutter.KEY_Escape, false); key(Clutter.KEY_Escape, true); key(Clutter.KEY_Escape, false); 'esc'"
sleep 1

step "Alt+Tab with two windows"
for t in One Two; do
    WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland zenity --info --title "Window $t" --text "LinHawk test window $t" >/dev/null 2>&1 &
done
sleep 4
ev "$PRE key(Clutter.KEY_Alt_L, true); key(Clutter.KEY_Tab, true); key(Clutter.KEY_Tab, false); 'alt+tab'"
sleep 1.2
ev "$PRE JSON.stringify({switcher: !!L.getModule('altTab')?._popup, windows: global.display.get_tab_list(0, null).length})"
shot 08-alttab
ev "$PRE key(Clutter.KEY_Alt_L, false); 'released'"
sleep 1
shot 09-after-alttab

step "dock"
ev "$PRE const d = L.getModule('dock'); JSON.stringify(d?._actor ? {x: d._actor.x, y: d._actor.y, w: d._actor.width, h: d._actor.height,
  visible: d._actor.visible, glass: !!d._glass, glassW: d._glass?.width, plate: d._plate?.width,
  tiles: d._slots.map(s => [s.kind, s.app?.get_id() ?? '', s.icon._inner === null ? 'tile' : 'fallback'])} : null)"
ev "$PRE move(960, 600); 'away'"
sleep 1
area 10a-dock-close 460 940 1000 140
ev "$PRE move(960, 1050); 'ok'"
sleep 1.5
shot 10-dock
area 10b-dock-magnified 460 900 1000 180

step "notifications"
ev "JSON.stringify(Main.messageTray.getSources().flatMap(s => s.notifications.map(n => [n.title, n.body ?? n.bannerBodyText ?? ''])))"

step "LinHawk lines in the shell log"
grep -n -i -E "linhawk|JS ERROR|TypeError|ReferenceError|SyntaxError|Gjs-CRITICAL|Extension .* had error" "$OUT/shell.log" | head -80

kill "$SHELL_PID" 2>/dev/null
wait "$SHELL_PID" 2>/dev/null
exit 0
