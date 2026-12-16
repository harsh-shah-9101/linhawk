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
| **Ubuntu (GNOME)**, Fedora Workstation | [`gnome/`](gnome/README.md), a GNOME Shell extension | Early test build: genie animations, wobbly windows and 3D Alt+Tab. More mods are coming. |
| **KDE Plasma 6** (Kubuntu, Fedora KDE, …) | [`plasma/`](plasma/README.md): KWin effects, scripts and Plasma widgets | All enabled mods |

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
