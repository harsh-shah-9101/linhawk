# LinHawk for GNOME (Ubuntu)

> **⚠️ Beta, work in progress.** This is the first test build, and it has not
> yet been run on a real GNOME desktop. Every file passes its syntax checks.
> If something misbehaves, run `bash uninstall.sh` and log out to get stock
> GNOME back. Please [open an issue](https://github.com/harsh-shah-9101/linhawk/issues)
> and include the output of
> `journalctl -b -o cat /usr/bin/gnome-shell | grep -iE "linhawk|error"`.

A GNOME Shell extension that rebuilds Windhawk mods for GNOME. Its default
settings match one real Windhawk setup.

## Status

| Mod | GNOME status |
|---|---|
| macOS Minimize Animation (genie minimize, restore, close; zoom or genie open) | ✅ in this build |
| Wobbly Windows (High preset: stiffness 3, drag 92, move factor 20) | ✅ in this build |
| Alt+Tab Flip 3D (iTab, Cover Flow and Flip 3D styles) | ✅ in this build |
| macOS Style Dock + Taskbar Dock Animation | 🚧 next |
| Mac Island Dock (media island) | 🚧 next |
| Charging Animation | 🚧 next |
| Monitor Rounded Edges | 🚧 next |
| Translucent Windows | 🚧 next |
| Mac Magnifying Cursor (shake to find) | 🚧 next |
| Modern Run Dialog (Super+R) | 🚧 next |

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

## Update

```bash
cd linhawk && git pull && bash gnome/install.sh
```

Log out and back in after updating.

## What to try

- **Minimize** a window. It pours into its spot in the Ubuntu Dock (genie).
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
