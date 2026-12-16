# LinHawk

Windhawk mods, rebuilt for Linux desktops.

> **⚠️ Beta.** Both ports are new and have not been tested much on real
> desktops yet. Expect rough edges, and please
> [report issues](https://github.com/harsh-shah-9101/linhawk/issues).

Windhawk does not run on Linux, because its mods hook Win32 functions inside
Windows processes. LinHawk recreates the same effects with each desktop's own
extension system. The timings, curves and sizes come from the mods' code and
from one real Windhawk setup.

| Your desktop | Use | Status |
|---|---|---|
| **Ubuntu (GNOME)**, Fedora Workstation | [`gnome/`](gnome/README.md), a GNOME Shell extension | All enabled mods (beta) |
| **KDE Plasma 6** (Kubuntu, Fedora KDE, …) | [`plasma/`](plasma/README.md): KWin effects, scripts and Plasma widgets | All enabled mods |

## Easiest: the LinHawk app

LinHawk has an app like Windhawk's: every mod is a card with its own switch
and settings, and Install / Update / Uninstall are one click (no terminal).

1. Download it from the [latest release](https://github.com/harsh-shah-9101/linhawk/releases/latest):
   - **Ubuntu / Debian:** `linhawk_…_all.deb`. Double-click it, or run
     `sudo apt install ./linhawk_*_all.deb`.
   - **Any other distribution:** `LinHawk-x86_64.AppImage`. Make it
     executable (`chmod +x LinHawk-x86_64.AppImage`) and run it.
2. Open **LinHawk** from your app menu and press **Install**.
3. Log out and back in once.

It works on GNOME 46+ (Ubuntu 24.04 or newer) and KDE Plasma 6, and needs
GTK 4 and libadwaita, which Ubuntu already has. More in [`app/`](app/README.md).

## Quick start: Ubuntu / GNOME

```bash
git clone https://github.com/harsh-shah-9101/linhawk.git
cd linhawk/gnome
bash install.sh
# then log out and back in
```

## Quick start: KDE Plasma 6

```bash
git clone https://github.com/harsh-shah-9101/linhawk.git
cd linhawk/plasma
bash install.sh --layout
```

## License

GPL-3.0. See [LICENSE](LICENSE).
