# LinHawk — Windhawk mods, ported to KDE Plasma 6

> **⚠️ Beta — not yet tested on a real Plasma desktop.** Every file passes
> its syntax checks, but this first release has not been run on KDE Plasma
> yet, so expect rough edges. The installer backs up your settings first, so
> `./uninstall.sh --restore …` puts everything back. If something breaks,
> please [open an issue](https://github.com/harsh-shah-9101/linhawk/issues)
> and include the output of `journalctl --user -b | grep -iE "linhawk|qml"`.

Windhawk does not run on Linux. Its mods inject C++ into Windows processes
(`explorer.exe`, `dwm.exe`) and hook Win32 functions, and none of that exists
on Linux. LinHawk gives you the same effects by rebuilding each mod with the
tools KDE Plasma provides for this:

- **KWin effects** for window animations
- **KWin scripts** for window rules and screen overlays
- **window-switcher packages** for Alt+Tab
- **Plasma widgets** for the dock, island and charging animation

The timings, curves and sizes come from the mods' own code and from one real
Windhawk setup, so the motion matches what you are used to.

## Requirements

- **KDE Plasma 6** (6.2 or newer recommended), ideally in a **Wayland** session.
- Stock Ubuntu uses GNOME: use the [GNOME version](../gnome/README.md) there, or one of these:
  - **Kubuntu 25.04 or newer** (recommended: Kubuntu 26.04 LTS).
  - Ubuntu 25.04 or newer with Plasma added: `sudo apt install kubuntu-desktop`,
    then pick *Plasma (Wayland)* on the login screen.
  - Fedora KDE, openSUSE Tumbleweed, Arch, KDE neon and others with Plasma 6.
- Kubuntu 24.04 ships Plasma 5.27, which is too old.

These Qt and KDE modules are normally already installed with Plasma. On
Kubuntu/Ubuntu, if a widget or switcher fails to load:

```sh
sudo apt install qml6-module-qtquick-shapes qml6-module-qtquick-effects \
                 qml6-module-org-kde-layershell kdeplasma-addons
```

## Install

```sh
git clone https://github.com/harsh-shah-9101/linhawk.git && cd linhawk/plasma
bash install.sh --layout            # packages + effect settings + top bar and dock
```

| Option | What it does |
| --- | --- |
| *(none)* | Installs everything and applies the effect settings (presets). |
| `--layout` | Also adds the macOS-style top bar with the island, and the dock. Your existing panels stay. |
| `--layout --replace` | Removes your current panels first, so the top bar and dock replace them. |
| `--no-presets` | Installs the packages only and leaves your settings alone. |

Nothing needs root, and everything goes into your home folder. Before any
change, the installer copies your KDE config files to
`~/.local/share/linhawk/backups/<date>/`. To undo:

```sh
bash uninstall.sh --restore ~/.local/share/linhawk/backups/<date>
```

## What each mod became

| Windhawk mod | On Plasma 6 | Where to tweak it |
| --- | --- | --- |
| **Wobbly Windows** | KWin's built-in Wobbly Windows. Preset *High*: stiffness 3, drag 92, move factor 20. | Desktop Effects › Wobbly Windows |
| **macOS Minimize Animation** | Minimize/restore: KWin's **Magic Lamp**, a true genie mesh, set to 450 ms. Close: **LinHawk Genie Close**, which flows the window into the top-centre edge. | Desktop Effects › Magic Lamp / LinHawk Genie Close |
| **Alt+Tab Flip 3D** | Three switchers: **LinHawk iTab** (your style), **LinHawk Flip 3D**, **LinHawk Radial Wheel**. Plasma also ships Cover Switch and Flip Switch. | Task Switcher › Visualization |
| **Translucent Windows** | **LinHawk Translucent Windows** script: per-app opacity rules, plus the Blur effect for the acrylic look. | KWin Scripts › settings button |
| **Invisible Borders** | Breeze window decoration with *No borders* and the outline turned off. | Colors & Themes › Window Decorations |
| **Monitor Rounded Edges** | **LinHawk Rounded Screen Corners** script: radius 10, optional squircle, 1 px inner border, hidden in fullscreen. | KWin Scripts › settings button |
| **Mac Magnifying Cursor** | KWin's built-in **Shake Cursor** effect (Plasma 6.2+), at 4× magnification. | Desktop Effects › Shake Cursor |
| **macOS Style Dock** + **Taskbar Dock Animation** | **LinHawk Dock** widget in a floating, centred panel: cosine magnification up to 130% over 100 px, bounce on launch and on attention, running dots, pinning, drag-and-drop pinning. | Right-click dock › Configure |
| **Mac Island Dock** (island) / **Dynamic Island** | **LinHawk Island** widget in the top bar: a black pill showing the clock or the current track with live bars. It grows into media controls on hover, and a click opens a card. | Right-click island › Configure |
| **Charging Animation** | **LinHawk Charging Animation** widget: Wave, Linear Wave, Edge Glow and Energy Fill effects, a battery card, and a sound. | Panel edit mode › right-click › Configure, or *Test: plugged in* |
| **Modern Run Dialog UI** | **KRunner**, centred, with history and app suggestions, on **Meta+R** (also Alt+Space). | System Settings › Search › KRunner |
| **Siri + Launchpad** / **Startpad** | **Application Dashboard** (a fullscreen launchpad grid) in the dock, and KRunner as the floating search bar. | — |
| Explorer / Start / Settings / Notification Center / Taskbar **stylers** | No equivalent app to restyle. Use Plasma themes, colour schemes, or Kvantum. | System Settings › Colors & Themes |
| Lock Screen Clock Styler, Task Manager tab animation, File hover info, Disk usage, File operation styler | Not ported. Plasma's lock screen, Dolphin and System Monitor already cover most of these. | — |

## Getting the same smoothness

- Use the **Wayland** session. KWin's Wayland compositor has the lowest latency
  and supports high refresh rates.
- In System Settings › General Behavior, leave **Animation speed** at the
  default. KWin scales every effect by it, including LinHawk Genie Close's 450 ms.
- The window switchers, the dock and the island are drawn on the GPU by Qt
  Quick; their animations are timed in milliseconds, not frames, so they also
  stay smooth on 120/144 Hz displays.

## Honest differences from Windows

- **Genie close**: scripted KWin effects cannot bend a window's mesh. The close
  necks the window down on one axis faster than the other while it accelerates
  into the edge. This looks close to the mod's *classic* engine. Minimize and
  restore use Magic Lamp, which is a real mesh genie.
- **Charging Wave**: on Windows the mod refracts the desktop pixels. A Wayland
  program is not allowed to read the screen, so the waves are drawn as glowing
  light rather than distortion.
- **Translucency**: KWin only blurs behind windows that ask for it. For blur
  behind every translucent window (true acrylic), add the community
  *Better Blur* effect (`kwin-effects-forceblur`).
- **Invisible borders with rounded bottom corners**: Breeze rounds only the top
  corners. Add the community *KDE Rounded Corners* effect for all four.
- **iTab app name**: KWin gives the switcher the window title only, so the app
  name comes from the end of the title ("Document — Kate" shows *Kate*).

## Repository layout

```
install.sh / uninstall.sh       install, presets, backup and restore
presets/apply-presets.sh        built-in KWin/Breeze/KRunner settings (edit the values at the top)
layout/                         top bar + dock panel layout (Plasma desktop scripting)
kwin/effects/linhawk_genie      genie close effect (JavaScript)
kwin/scripts/linhawk_translucent        per-app opacity (JavaScript)
kwin/scripts/linhawk_screen_corners     rounded screen corners (QML)
kwin/tabbox/linhawk_*           Alt+Tab switchers (QML)
plasmoids/org.linhawk.*         dock, island, charging animation widgets (QML)
tools/gen_config_ui.py          regenerates the effect/script settings forms
tools/lint.sh                   qmllint + syntax checks
```

After you edit something, reinstall it with `bash install.sh --no-presets`.
KWin loads changed switchers right away, and effects and scripts after you
toggle them off and on. Restart plasmashell to reload the widgets:
`systemctl --user restart plasma-plasmashell`.

## License

GPL-3.0-or-later (see [LICENSE](LICENSE)). Windhawk and its mods are separate projects by their
respective authors; LinHawk shares no code with them and only reproduces
their behaviour on Plasma.
