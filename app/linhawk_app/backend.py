# SPDX-License-Identifier: GPL-3.0-or-later
"""Everything the LinHawk app does to the system, without any UI.

GNOME: the LinHawk Shell extension in ~/.local/share/gnome-shell/extensions,
its GSettings (read straight from the extension's compiled schema, so the
app works even before GNOME has loaded the extension) and GNOME Shell's
org.gnome.Shell.Extensions D-Bus API.

Plasma: the KWin effects / scripts / window switchers and the plasmoids of
the Plasma port, switched on and off in kwinrc like System Settings does.

Install, update and uninstall run the repository's own install.sh /
uninstall.sh, from the newest copy available: the one shipped with the app
(/usr/share/linhawk) or one downloaded from GitHub into
~/.local/share/linhawk/src.
"""

import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import threading
import urllib.request
from pathlib import Path

from gi.repository import Gio, GLib

UUID = 'linhawk@harsh-shah-9101.github.io'
SCHEMA = 'org.gnome.shell.extensions.linhawk'
REPO = 'harsh-shah-9101/linhawk'
REPO_URL = f'https://github.com/{REPO}'
USER_AGENT = 'LinHawk-app'

HOME = Path.home()
DATA = Path(os.environ.get('XDG_DATA_HOME') or HOME / '.local/share')
EXT_DIR = DATA / 'gnome-shell/extensions' / UUID
CACHE = DATA / 'linhawk'
DOWNLOADED = CACHE / 'src'

# Extension states (GNOME 46+ names; the numbers never changed).
STATE_ACTIVE = 1
STATE_INACTIVE = 2
STATE_ERROR = 3
STATE_OUT_OF_DATE = 4
STATE_INITIALIZED = 6
STATE_UNINSTALLED = 99


# ---- desktop and versions ---------------------------------------------------

def desktop():
    """'gnome', 'kde' or 'other', from the session."""
    current = (os.environ.get('XDG_CURRENT_DESKTOP', '') + ':' +
               os.environ.get('XDG_SESSION_DESKTOP', '')).lower()
    if 'kde' in current or 'plasma' in current:
        return 'kde'
    if 'gnome' in current or 'ubuntu' in current or 'unity' in current:
        return 'gnome'
    return 'other'


def version_tuple(text):
    return tuple(int(n) for n in re.findall(r'\d+', text or '')[:3]) or (0,)


def bundled_root():
    """The copy of the repository shipped with the app."""
    env = os.environ.get('LINHAWK_DATA')
    if env and Path(env, 'gnome').is_dir():
        return Path(env)
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / 'gnome' / UUID).is_dir():
            return parent
    shared = Path('/usr/share/linhawk')
    return shared if shared.is_dir() else None


def source_version(root):
    try:
        meta = json.loads((Path(root) / 'gnome' / UUID / 'metadata.json').read_text(encoding='utf-8'))
        return meta.get('version-name', '')
    except (OSError, ValueError):
        return ''


def source_root():
    """The newest copy of the repository: downloaded or shipped."""
    candidates = [r for r in (DOWNLOADED, bundled_root()) if r and (Path(r) / 'gnome').is_dir()]
    if not candidates:
        return None
    return max(candidates, key=lambda r: version_tuple(source_version(r)))


def installed_version():
    try:
        return json.loads((EXT_DIR / 'metadata.json').read_text(encoding='utf-8')).get('version-name', '')
    except (OSError, ValueError):
        return ''


def gnome_shell_version():
    try:
        out = subprocess.run(['gnome-shell', '--version'], capture_output=True, text=True, timeout=5).stdout
        return out.strip().replace('GNOME Shell ', '')
    except (OSError, subprocess.SubprocessError):
        return ''


# ---- GNOME Shell --------------------------------------------------------------

class GnomeShell:
    """GNOME Shell's extension API on the session bus."""

    def __init__(self):
        try:
            self._proxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START, None,
                'org.gnome.Shell.Extensions', '/org/gnome/Shell/Extensions',
                'org.gnome.Shell.Extensions', None)
        except GLib.Error:
            self._proxy = None

    @property
    def available(self):
        return self._proxy is not None and self._proxy.get_name_owner() is not None

    def _call(self, method, signature=None, args=None):
        if not self.available:
            return None
        params = GLib.Variant(signature, args) if signature else None
        try:
            return self._proxy.call_sync(method, params, Gio.DBusCallFlags.NONE, 3000, None).unpack()
        except GLib.Error as e:
            print(f'LinHawk: {method} failed: {e.message}')
            return None

    def info(self):
        result = self._call('GetExtensionInfo', '(s)', (UUID,))
        return result[0] if result else {}

    def state(self):
        return int(self.info().get('state', STATE_UNINSTALLED) or STATE_UNINSTALLED)

    def error(self):
        return self.info().get('error', '')

    def set_enabled(self, enabled):
        result = self._call('EnableExtension' if enabled else 'DisableExtension', '(s)', (UUID,))
        if result is None:
            # Not loaded by the Shell yet: write the list GNOME reads at login.
            settings = Gio.Settings.new('org.gnome.shell')
            on = [u for u in settings.get_strv('enabled-extensions') if u != UUID]
            off = [u for u in settings.get_strv('disabled-extensions') if u != UUID]
            (on if enabled else off).append(UUID)
            settings.set_strv('enabled-extensions', on)
            settings.set_strv('disabled-extensions', off)
        return True

    def open_prefs(self):
        if self._call('OpenExtensionPrefs', '(ssa{sv})', (UUID, '', {})) is not None:
            return True
        if self._call('LaunchExtensionPrefs', '(s)', (UUID,)) is not None:
            return True
        try:
            subprocess.Popen(['gnome-extensions', 'prefs', UUID])
            return True
        except OSError:
            return False


def gnome_settings():
    """The extension's settings, or None when it is not installed."""
    schemas = EXT_DIR / 'schemas'
    if not (schemas / 'gschemas.compiled').exists():
        return None
    try:
        source = Gio.SettingsSchemaSource.new_from_directory(
            str(schemas), Gio.SettingsSchemaSource.get_default(), False)
    except GLib.Error:
        return None
    schema = source.lookup(SCHEMA, False)
    return Gio.Settings.new_full(schema, None, None) if schema else None


def reset_keys(settings, prefixes):
    for key in settings.props.settings_schema.list_keys():
        if any(key.startswith(p + '-') for p in prefixes):
            settings.reset(key)


# ---- Plasma -------------------------------------------------------------------

PLASMA_KINDS = {
    'KWin/Effect': ('effect', 'kwin/effects'),
    'KWin/Script': ('script', 'kwin/scripts'),
    'KWin/WindowSwitcher': ('switcher', 'kwin/tabbox'),
    'Plasma/Applet': ('widget', 'plasma/plasmoids'),
}


def _kread(group, key, default=''):
    try:
        out = subprocess.run(['kreadconfig6', '--file', 'kwinrc', '--group', group, '--key', key,
                              '--default', default], capture_output=True, text=True, timeout=5)
        return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return default


def _kwrite(group, key, value):
    subprocess.run(['kwriteconfig6', '--file', 'kwinrc', '--group', group, '--key', key, value],
                   check=False, timeout=5)


def _kwin(path, interface, method, *args):
    cmd = ['dbus-send', '--session', '--type=method_call', '--dest=org.kde.KWin', path,
           f'{interface}.{method}', *args]
    subprocess.run(cmd, check=False, timeout=5, capture_output=True)


def plasma_items():
    """The Plasma port's packages, read from their metadata.json."""
    root = source_root()
    if not root:
        return []
    items = []
    for meta in sorted((Path(root) / 'plasma').glob('*/**/metadata.json')):
        try:
            data = json.loads(meta.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        plugin = data.get('KPlugin', {})
        kind = PLASMA_KINDS.get(data.get('KPackageStructure', ''))
        if not kind or not plugin.get('Id'):
            continue
        items.append({
            'id': plugin['Id'],
            'name': plugin.get('Name', plugin['Id']),
            'description': plugin.get('Description', ''),
            'kind': kind[0],
            'installed': (DATA / kind[1] / plugin['Id']).exists(),
            'default': bool(plugin.get('EnabledByDefault', False)),
        })
    return items


def plasma_enabled(item):
    if item['kind'] in ('effect', 'script'):
        value = _kread('Plugins', f"{item['id']}Enabled", 'true' if item['default'] else 'false')
        return value == 'true'
    if item['kind'] == 'switcher':
        return _kread('TabBox', 'LayoutName', '') == item['id']
    return item['installed']


def plasma_set_enabled(item, enabled):
    if item['kind'] in ('effect', 'script'):
        _kwrite('Plugins', f"{item['id']}Enabled", 'true' if enabled else 'false')
        if item['kind'] == 'effect':
            _kwin('/Effects', 'org.kde.kwin.Effects', 'loadEffect' if enabled else 'unloadEffect',
                  f"string:{item['id']}")
    elif item['kind'] == 'switcher':
        _kwrite('TabBox', 'LayoutName', item['id'] if enabled else 'thumbnail_grid')
    _kwin('/KWin', 'org.kde.KWin', 'reconfigure')


def plasma_configure(item):
    module = {'effect': 'kcm_kwin_effects', 'script': 'kcm_kwin_scripts',
              'switcher': 'kcm_kwintabbox'}.get(item['kind'])
    if not module:
        return False
    for cmd in (['systemsettings', module], ['kcmshell6', module]):
        try:
            subprocess.Popen(cmd)
            return True
        except OSError:
            continue
    return False


# ---- running the install scripts ------------------------------------------------

def run_streaming(argv, cwd, on_line, on_done):
    """Runs argv in a thread; on_line(text) per output line, then on_done(code),
    both on the main loop."""
    def work():
        code = -1
        try:
            process = subprocess.Popen(argv, cwd=cwd, stdout=subprocess.PIPE,
                                       stderr=subprocess.STDOUT, text=True, bufsize=1)
            for line in process.stdout:
                GLib.idle_add(on_line, line.rstrip('\n'))
            code = process.wait()
        except OSError as e:
            GLib.idle_add(on_line, f'error: {e}')
        GLib.idle_add(on_done, code)
    threading.Thread(target=work, daemon=True).start()


def script(name, which):
    """Path of gnome/install.sh, plasma/uninstall.sh..."""
    root = source_root()
    if not root:
        return None
    path = Path(root) / which / name
    return path if path.exists() else None


# ---- updates --------------------------------------------------------------------

def _get(url, timeout=20):
    request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    return urllib.request.urlopen(request, timeout=timeout)


def latest_version():
    """The version on GitHub (main branch)."""
    url = f'https://raw.githubusercontent.com/{REPO}/main/gnome/{UUID}/metadata.json'
    with _get(url) as response:
        return json.load(response).get('version-name', '')


def _safe_extract(archive, dest):
    dest = Path(dest).resolve()
    for member in archive.getmembers():
        target = (dest / member.name).resolve()
        if dest not in target.parents and target != dest:
            raise ValueError(f'unsafe path in the download: {member.name}')
        if member.issym() or member.islnk():
            link = (target.parent / member.linkname).resolve()
            if dest not in link.parents:
                raise ValueError(f'unsafe link in the download: {member.name}')
    try:
        archive.extractall(dest, filter='data')
    except TypeError:   # Python < 3.12
        archive.extractall(dest)


def download_latest(on_line):
    """Downloads the main branch into ~/.local/share/linhawk/src. Blocking:
    call it from a thread."""
    CACHE.mkdir(parents=True, exist_ok=True)
    url = f'https://codeload.github.com/{REPO}/tar.gz/refs/heads/main'
    on_line(f'Downloading {REPO_URL} …')
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        tarball = Path(tmp) / 'linhawk.tar.gz'
        with _get(url, timeout=60) as response, open(tarball, 'wb') as out:
            shutil.copyfileobj(response, out)
        on_line('Unpacking …')
        with tarfile.open(tarball) as archive:
            _safe_extract(archive, tmp)
        top = next((p for p in Path(tmp).iterdir() if p.is_dir() and (p / 'gnome').is_dir()), None)
        if top is None:
            raise ValueError('the download does not look like LinHawk')
        if DOWNLOADED.exists():
            shutil.rmtree(DOWNLOADED)
        shutil.move(str(top), str(DOWNLOADED))
    for sh in DOWNLOADED.glob('*/*.sh'):
        sh.chmod(0o755)
    on_line(f'Downloaded version {source_version(DOWNLOADED)}.')


# ---- log ------------------------------------------------------------------------

def shell_log(limit=400):
    """LinHawk's lines from this boot's GNOME Shell / KWin log."""
    commands = [
        ['journalctl', '--user', '-b', '-o', 'short', '--no-pager'],
        ['journalctl', '-b', '-o', 'short', '--no-pager', '_COMM=gnome-shell'],
        ['journalctl', '-b', '-o', 'short', '--no-pager', '_COMM=kwin_wayland'],
    ]
    lines = []
    for cmd in commands:
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=15).stdout
        except (OSError, subprocess.SubprocessError):
            continue
        lines += [l for l in out.splitlines() if 'linhawk' in l.lower()]
    seen = set()
    unique = [l for l in lines if not (l in seen or seen.add(l))]
    return unique[-limit:]
