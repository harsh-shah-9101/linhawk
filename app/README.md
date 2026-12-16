# LinHawk app

A Windhawk-style home for the LinHawk mods, written in Python with GTK 4 and
libadwaita, so it looks and feels like any other Ubuntu app.

- **Home:** every mod as a card with an on/off switch, what it was ported
  from, and a Settings button. A master switch turns LinHawk on or off.
- **A mod's page:** its description, how to try it, a button to the full
  settings page with colour pickers, and every one of its settings, which
  apply at once. *Reset to defaults* per mod or for everything.
- **Install / Update / Reinstall / Uninstall:** runs the repository's own
  `install.sh` / `uninstall.sh` and shows their output, like Windhawk's
  compile window. No password: everything installs into your home folder.
- **Updates:** checks GitHub when it starts and downloads the newest mods
  into `~/.local/share/linhawk/src` when you press Download.
- **Log:** the lines LinHawk wrote to the system log since boot.
- **KDE Plasma 6:** the same home with the KWin effects, scripts, Alt+Tab
  switchers and panel widgets of the Plasma port.

## Install

Download `linhawk_…_all.deb` or `LinHawk-x86_64.AppImage` from the
[releases](https://github.com/harsh-shah-9101/linhawk/releases/latest).

The AppImage uses the system's Python, GTK 4 and libadwaita. On Ubuntu they
are already there; on Fedora install `python3-gobject libadwaita`, on Arch
`python-gobject libadwaita`.

## Run from the repository

```bash
sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-adw-1
bash app/bin/linhawk
```

## Build the packages

```bash
python3 app/build.py        # dist/linhawk_<version>_all.deb and dist/LinHawk.AppDir
```

With `appimagetool` on the PATH it also makes `dist/LinHawk-x86_64.AppImage`.
GitHub Actions builds both, tests them on Ubuntu 24.04 (installs the .deb,
opens the app and every mod page on a virtual screen) and attaches them to a
release for every `v*` tag.
