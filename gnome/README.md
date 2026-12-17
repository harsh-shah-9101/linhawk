# LinHawk for GNOME (Ubuntu)

> **⚠️ Beta.** This build has not been run on a real GNOME desktop yet. Every file passes its syntax checks.
> If something misbehaves, run `bash uninstall.sh` and log out to get stock
> GNOME back. Please [open an issue](https://github.com/harsh-shah-9101/linhawk/issues)
> and include the output of
> `journalctl -b -o cat /usr/bin/gnome-shell | grep -iE "linhawk|error"`.

A GNOME Shell extension that rebuilds Windhawk mods for GNOME. Its default
settings match one real Windhawk setup.

## Status

| Windhawk mod | What you get on GNOME |
|---|---|
| macOS Minimize Animation | Genie minimize into the dock icon, genie restore, genie close (up), zoom or genie open |
| Wobbly Windows | Jelly windows while dragging (High preset: stiffness 3, drag 92, move factor 20) |
| Alt+Tab Flip 3D | 3D switcher: iTab (floor + reflections), Cover Flow, Flip 3D |
| macOS Style Dock + Taskbar Dock Animation | Floating dock: Liquid Glass squircle, Files first, Prefer Dark icon tiles, Trash with divider, macOS border, magnification 130 %, bounce, mac / Windows 11 indicators, tooltips with a tail, hybrid auto-hide, own Dock Theme settings page |
| Mac Island Dock | Mac Island instead of GNOME's top bar: date and time, battery, control center, power, what is playing (any MPRIS player), bell, CPU / RAM / network, each opening its own panel (control center with Wi-Fi networks, Bluetooth, airplane mode, Do Not Disturb, night light, dark mode, brightness, sound; calendar; battery and power mode; media with each app's volume; notifications; power); Notch / Island / Bar styles; Black, Graphite, Light, Accent, Glass, Auto, Auto inverted, Custom and Vice themes; Liquid Glass; auto-hide to a line; own Island settings page |
| Charging Animation | The desktop bends like water (GPU refraction ripple / linear wave, as in the Windows mod) or edge glow / energy fill, plus the Fluent Minimal battery card |
| Monitor Rounded Edges | 10 px rounded screen corners with a 1 px hairline |
| Translucent Windows | 97 % focused / 88 % other windows (no blur, see below) |
| Mac Magnifying Cursor | Shake the mouse and the pointer grows to 400 % |
| Modern Run Dialog | Super+R opens a restyled run dialog |
| Siri Plus Launchpad | Super opens Original Siri with the Siri theme: the orb pops in as a zoomed circle, stretches into the glass bar with a bounce and the results box springs open; chrome ring, glass selection; apps, files, actions, Settings pages, calculator, clipboard history; full-screen Launchpad grid |
| Windows 11 Notification Center Styler | Glass notification, calendar and quick-settings panels that open with a spring |
| File Operation Styler | A progress card with a ring and time left while Files copies or moves |
| Enhanced Disk Usage | Top-bar disk menu with the mod's green/red gradient usage bars |

Every feature has its own switch in the settings.

**Not the same as Windows:**
- GNOME Shell cannot blur what is behind an ordinary window cheaply, so
  translucent windows are see-through without the acrylic blur.
- Siri Plus Launchpad: voice, "Hey Siri", AI chat, weather, phone link and
  the drop shelf are not ported (they need cloud AI keys or Windows
  services). Clipboard history is kept in memory only.
- The File Explorer and Settings stylers are not ported: they restyle Windows
  apps that do not exist on Linux.

## Requirements

- GNOME Shell **46 or newer**: Ubuntu 24.04 LTS, 24.10, 25.04, 25.10 or 26.04
  LTS, or Fedora 40 and later.
- Wayland or X11. Both work.

## Install

```bash
git clone https://github.com/harsh-shah-9101/linhawk.git
cd linhawk/gnome
bash install.sh
```

Then **log out and log back in** (on Wayland, GNOME Shell only loads new
extensions at login).

Check that the extension is running:

```bash
gnome-extensions info linhawk@harsh-shah-9101.github.io   # State: ACTIVE
```

Open the settings:

```bash
gnome-extensions prefs linhawk@harsh-shah-9101.github.io
```

Or right-click the dock (Dock Settings…) or the island (Island Settings…).
The settings window has a page per mod, like Windhawk: Animations, Alt+Tab,
Dock, Dock Theme, Island, Desktop, Charging, Siri and Extras.

## Update

```bash
cd linhawk && git pull && bash gnome/install.sh
```

Log out and back in after updating.

## The dock

The installer turns off the **Ubuntu Dock** (or Dash to Dock) so it does not
sit on top of the LinHawk dock. `uninstall.sh` turns it back on. To keep your
current dock instead, install with `bash install.sh --keep-dock`.

Pinned apps are your GNOME favourites. Right-click an icon to keep it in the
dock or remove it. Files always comes first and the Trash last (right-click
it to empty it). Auto-hide is *hybrid* by default, as in your Windhawk
setup: the dock hides while a window is maximized and comes back when the
pointer touches the bottom edge.

The dock looks like your Windows one: an Apple squircle in #333333 at 15 %,
the macOS border (glows along the top and bottom, a dark line outside the
sides) and Liquid Glass *Reflection*: its 17 px rim bends what is behind it.
Icons sit on tiles the way the mod draws them: an icon that is a tile already
fills it, any other shape sits at 72 % on a dark tile (a light one when its
outline is dark), with vibrance, a sheen and lit edges. Everything is on the
Dock Theme page.

## What to try

- **Minimize** a window. It pours into its own dock icon (genie).
  Click the dock icon and it flows back out.
- **Close** a window. It is sucked up into the top edge.
- **Open** an app. It zooms in with a small overshoot.
- **Drag** a window by its title bar and shake it. It wobbles like jelly and
  settles when you let go.
- Press **Alt+Tab** and keep holding Alt. The iTab switcher shows live windows
  on a black floor with reflections. Tab and Shift+Tab, the arrow keys or the
  mouse wheel move through them, Q closes the selected window, and Esc
  cancels. Release Alt to switch. Change the style to Cover Flow or Flip 3D in
  the settings.
- **Hover the dock.** The icons magnify under the pointer. Click an app to
  launch it (it bounces), click the focused app to minimize it, middle-click
  to open a new window, and right-click for the window list and pin/quit.
- **Look at the top of the screen.** A notch shows the date and time, the
  control center, the battery and the power button, and takes the clock's
  place, and GNOME's top bar is hidden (it still shows in the Activities
  overview; turn this off in Island settings). After 5 seconds away it
  shrinks to a thin line; move the mouse to the top centre (or click the
  line) and it springs back. Each item opens its own panel under it: the
  time the calendar, the switches icon the control center (Wi-Fi networks,
  Bluetooth, brightness, sound...), the battery, the power button. Press
  Esc or click outside to close it; right-click the island for its menu.
- **Play music** in Spotify, Firefox or Rhythmbox. The island shows the cover
  and dancing bars. Hover it for the title and the play controls; click the
  cover for the player card.
- **Plug the charger in or out**, or open the settings and press
  *Charging → Preview*.
- **Shake the mouse** quickly left and right. The pointer grows.
- Press **Super+R** and type a command.
- Press **Super**. The Siri bar springs open. Type an app name, a file name,
  `wifi`, `restart` or `12*7+3`. Arrow keys and Enter pick a result,
  Ctrl+1 to Ctrl+4 switch to Applications, Files, Actions and Clipboard, and
  Esc closes. Type `launchpad` (or click the dock's apps button) for the
  full-screen app grid. Super no longer opens the Activities overview. Turn
  that back on with *Siri → Super key opens Siri*.
- Click the **clock**. The notification and calendar panel is glass now.
- **Copy a big folder** in Files. A progress card slides in at the bottom right.
- Click the **drive icon** in the top bar to see your disks.

## Uninstall

```bash
bash uninstall.sh            # remove the extension
bash uninstall.sh --reset    # also forget its settings
```

## Troubleshooting

- **Nothing changed after installing:** you need to log out and back in. Then
  check `gnome-extensions info linhawk@harsh-shah-9101.github.io`.
- **State: ERROR:** run `journalctl -b -o cat /usr/bin/gnome-shell | grep -i linhawk`
  and post the output in an issue.
- **One feature misbehaves:** turn it off in the settings. Every feature has
  its own switch, and the others keep working.
