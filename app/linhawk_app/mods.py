# SPDX-License-Identifier: GPL-3.0-or-later
"""The GNOME mods, as the extension's settings know them.

The list below is built in; gnome/mods.json in the newest downloaded copy of
the mods replaces it, and any other "<mod>-enabled" setting still gets a
card, so new mods show up after an update without a new app.
"""

import json
from dataclasses import dataclass, field, fields
from pathlib import Path


@dataclass
class Mod:
    id: str
    name: str
    windhawk: str          # the Windhawk mod it was ported from
    description: str
    icon: str              # a symbolic icon name
    switch_key: str        # the setting that turns it on and off
    prefixes: list = field(default_factory=list)   # its settings' key prefixes
    page: str = ''         # its page in the extension's settings window
    try_it: str = ''


GNOME_MODS = [
    Mod('genie', 'Genie Minimize', 'macOS Minimize Animation',
        'Windows pour into their dock icon when minimized and flow back out. '
        'Genie or zoom when they open and close.',
        'window-minimize-symbolic', 'genie-minimize-enabled', ['genie', 'open', 'animation'], 'animations',
        'Minimize a window.'),
    Mod('wobbly', 'Wobbly Windows', 'Wobbly Windows',
        'Windows wobble like jelly while you drag them and settle when you let go.',
        'input-mouse-symbolic', 'wobbly-enabled', ['wobbly'], 'animations',
        'Drag a window by its title bar and shake it.'),
    Mod('alttab', 'Alt+Tab Flip 3D', 'Alt+Tab Flip 3D',
        'A 3D window switcher with live previews: iTab with reflections, Cover Flow or Flip 3D.',
        'view-dual-symbolic', 'alttab-enabled', ['alttab'], 'alttab',
        'Hold Alt and press Tab.'),
    Mod('dock', 'macOS Dock', 'macOS Style Dock + Taskbar Dock Animation',
        'A floating dock with magnifying icons on squircle tiles, Files first, the Trash, '
        'bounces, indicators and hybrid auto-hide.',
        'user-bookmarks-symbolic', 'dock-enabled', ['dock'], 'dock',
        'Hover the dock at the bottom of the screen.'),
    Mod('island', 'Dynamic Island', 'Mac Island Dock',
        'The clock becomes a Dynamic Island: notifications, what is playing, Do not disturb '
        'and the control center.',
        'view-pin-symbolic', 'island-enabled', ['island'], 'island',
        'Hover the clock in the top bar.'),
    Mod('charging', 'Charging Animation', 'Charging Animation',
        'The desktop ripples like water when you plug the charger in or out, with a battery card.',
        'battery-full-charging-symbolic', 'charging-enabled', ['charging'], 'charging',
        'Plug the charger in, or press Preview in its settings.'),
    Mod('corners', 'Rounded Screen Corners', 'Monitor Rounded Edges',
        'Smooth rounded (or squircle) corners on every monitor.',
        'video-display-symbolic', 'corners-enabled', ['corners'], 'desktop'),
    Mod('translucent', 'Translucent Windows', 'Translucent Windows',
        'Focused and background windows become slightly see-through.',
        'weather-fog-symbolic', 'translucent-enabled', ['translucent'], 'desktop'),
    Mod('shake', 'Shake to Find the Pointer', 'Mac Magnifying Cursor',
        'Shake the mouse and the pointer grows so you can find it.',
        'find-location-symbolic', 'shake-enabled', ['shake'], 'desktop',
        'Shake the mouse quickly left and right.'),
    Mod('run', 'Run Dialog', 'Modern Run Dialog',
        'A modern Run box on Super+R.',
        'system-run-symbolic', 'run-enabled', ['run'], 'desktop',
        'Press Super+R.'),
    Mod('siri', 'Siri + Launchpad', 'Siri Plus Launchpad',
        'Super opens a Siri-style search bar for apps, files, settings, a calculator and '
        'clipboard history; the dock opens Launchpad.',
        'system-search-symbolic', 'siri-enabled', ['siri'], 'siri',
        'Press Super and type.'),
    Mod('nc', 'Notification Center', 'Windows 11 Notification Center Styler',
        'Glass notification, calendar and quick settings panels that open with a spring.',
        'preferences-system-notifications-symbolic', 'nc-enabled', ['nc'], 'extras'),
    Mod('fileop', 'File Operations', 'File Operation Styler',
        'A progress card while Files copies or moves.',
        'folder-download-symbolic', 'fileop-enabled', ['fileop'], 'extras'),
    Mod('disk', 'Disk Usage', 'Enhanced Disk Usage',
        'Your disks with coloured usage bars in the top bar.',
        'drive-harddisk-symbolic', 'disk-enabled', ['disk'], 'extras'),
]

def load_mods(source_root, schema_keys):
    """The mods to show: mods.json if there is one, else the built-in list,
    plus a plain card for any other "<prefix>-enabled" setting."""
    mods = GNOME_MODS
    if source_root:
        try:
            data = json.loads((Path(source_root) / 'gnome' / 'mods.json').read_text(encoding='utf-8'))
            names = {f.name for f in fields(Mod)}
            mods = [Mod(**{k: v for k, v in item.items() if k in names}) for item in data['mods']]
        except (OSError, ValueError, KeyError, TypeError):
            mods = GNOME_MODS
    mods = [m for m in mods if m.switch_key in schema_keys]
    known = {p for m in mods for p in m.prefixes} | {m.switch_key for m in mods}
    for key in sorted(schema_keys):
        if not key.endswith('-enabled') or key in known:
            continue
        prefix = key[:-len('-enabled')]
        if any(prefix == k or prefix.startswith(k + '-') for k in known):
            continue
        name = prefix.replace('-', ' ').title()
        mods.append(Mod(prefix, name, name, 'A new LinHawk mod.', 'application-x-addon-symbolic', key, [prefix]))
    return mods


# Settings the app never shows: written by the extension's own buttons.
HIDDEN_KEYS = {'prefs-page', 'charging-preview'}

WORDS = {
    'ms': '(ms)', 'nc': 'Notification center', 'alttab': 'Alt+Tab', 'qs': 'quick settings',
    'h': 'horizontal', 'v': 'vertical', 'autohide': 'auto-hide',
}


def label(key, prefixes):
    rest = key
    for p in sorted(prefixes, key=len, reverse=True):
        if key.startswith(p + '-'):
            rest = key[len(p) + 1:]
            break
    words = [WORDS.get(w, w) for w in rest.split('-')]
    text = ' '.join(words)
    return text[:1].upper() + text[1:]
