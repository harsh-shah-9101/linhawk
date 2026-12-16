#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Builds the LinHawk app packages into dist/:

    linhawk_<version>_all.deb   Ubuntu / Debian (double-click to install)
    LinHawk.AppDir/             turned into LinHawk-x86_64.AppImage by
                                appimagetool when it is installed

Pure Python (no dpkg-deb needed), so it runs on any OS. The .deb holds the
app and a copy of the mods (gnome/ and plasma/) in /usr/share/linhawk.
"""

import gzip
import io
import os
import re
import shutil
import subprocess
import tarfile
import time
from pathlib import Path

APP = Path(__file__).resolve().parent
ROOT = APP.parent
DIST = ROOT / 'dist'
APP_ID = 'io.github.harsh_shah_9101.LinHawk'
NAME = 'linhawk'
# The app's version, without importing GTK.
VERSION = re.search(r"APP_VERSION = '([^']+)'", (APP / 'linhawk_app' / 'main.py').read_text(encoding='utf-8')).group(1)
SKIP = {'__pycache__', '.git', 'dist', '.github'}

CONTROL = f'''Package: {NAME}
Version: {VERSION}
Architecture: all
Maintainer: Harsh Shah <harsh-shah-9101@users.noreply.github.com>
Section: gnome
Priority: optional
Homepage: https://github.com/harsh-shah-9101/linhawk
Depends: python3 (>= 3.10), python3-gi, gir1.2-gtk-4.0, gir1.2-adw-1 (>= 1.4)
Recommends: gnome-shell (>= 46) | plasma-workspace (>= 6), glib2.0-bin
Description: Windhawk mods for GNOME and KDE Plasma
 LinHawk brings popular Windhawk mods to Linux: a macOS dock, a Dynamic
 Island, genie and wobbly windows, a 3D Alt+Tab, a charging animation,
 Siri-style search and more.
 .
 This app installs and updates the mods for your user and turns each one
 on, off and sets it up, like Windhawk does on Windows.
'''


def tree(stage):
    """Lays the files out as they are installed, under stage/usr."""
    usr = stage / 'usr'
    share = usr / 'share' / NAME

    def copy(src, dest):
        def ignore(_dir, names):
            return [n for n in names if n in SKIP or n.endswith('.pyc')]
        shutil.copytree(src, dest, ignore=ignore)

    copy(APP / 'linhawk_app', share / 'app' / 'linhawk_app')
    copy(ROOT / 'gnome', share / 'gnome')
    copy(ROOT / 'plasma', share / 'plasma')
    for f in ('LICENSE', 'README.md'):
        shutil.copy2(ROOT / f, share / f)

    (usr / 'bin').mkdir(parents=True)
    shutil.copy2(APP / 'bin' / NAME, usr / 'bin' / NAME)
    data = APP / 'data'
    places = {
        f'{APP_ID}.desktop': usr / 'share/applications',
        f'{APP_ID}.svg': usr / 'share/icons/hicolor/scalable/apps',
        f'{APP_ID}.metainfo.xml': usr / 'share/metainfo',
    }
    for name, dest in places.items():
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy2(data / name, dest / name)
    doc = usr / 'share/doc' / NAME
    doc.mkdir(parents=True)
    (doc / 'copyright').write_text(
        'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\n'
        'Upstream-Name: LinHawk\nSource: https://github.com/harsh-shah-9101/linhawk\n\n'
        'Files: *\nCopyright: Harsh Shah\nLicense: GPL-3.0-or-later\n'
        ' On Debian systems the full text is in /usr/share/common-licenses/GPL-3.\n',
        encoding='utf-8', newline='\n')


def executable(path):
    name = path.name
    return name == NAME or name.endswith('.sh') or name == 'AppRun'


def add_tree(tar, stage, mtime):
    """Adds stage/* as ./..., owned by root, with Debian's modes."""
    for path in sorted(stage.rglob('*')):
        rel = './' + path.relative_to(stage).as_posix()
        info = tarfile.TarInfo(rel)
        info.uid = info.gid = 0
        info.uname = info.gname = 'root'
        info.mtime = mtime
        if path.is_dir():
            info.type = tarfile.DIRTYPE
            info.mode = 0o755
            tar.addfile(info)
        else:
            data = path.read_bytes()
            info.size = len(data)
            info.mode = 0o755 if executable(path) else 0o644
            tar.addfile(info, io.BytesIO(data))


def targz(build, mtime):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.GNU_FORMAT) as tar:
        build(tar)
    return gzip.compress(raw.getvalue(), mtime=mtime)


def ar_member(name, data, mtime):
    header = (f'{name:<16}{mtime:<12}{0:<6}{0:<6}{"100644":<8}{len(data):<10}`\n').encode()
    assert len(header) == 60
    return header + data + (b'\n' if len(data) % 2 else b'')


def build_deb(stage):
    mtime = int(os.environ.get('SOURCE_DATE_EPOCH', time.time()))
    size_kb = sum(p.stat().st_size for p in stage.rglob('*') if p.is_file()) // 1024 + 1
    control = CONTROL.replace('Section:', f'Installed-Size: {size_kb}\nSection:', 1)

    def control_tar(tar):
        info = tarfile.TarInfo('./control')
        data = control.encode()
        info.size, info.mode, info.mtime = len(data), 0o644, mtime
        tar.addfile(info, io.BytesIO(data))

    deb = DIST / f'{NAME}_{VERSION}_all.deb'
    with open(deb, 'wb') as out:
        out.write(b'!<arch>\n')
        out.write(ar_member('debian-binary', b'2.0\n', mtime))
        out.write(ar_member('control.tar.gz', targz(control_tar, mtime), mtime))
        out.write(ar_member('data.tar.gz', targz(lambda t: add_tree(t, stage, mtime), mtime), mtime))
    return deb


def build_appdir(stage):
    appdir = DIST / 'LinHawk.AppDir'
    shutil.copytree(stage, appdir)
    (appdir / 'AppRun').write_text(
        '#!/bin/sh\n'
        '# Uses the system Python with GTK 4 and libadwaita (python3-gi, gir1.2-adw-1).\n'
        'here="$(dirname "$(readlink -f "$0")")"\n'
        'exec "$here/usr/bin/linhawk" "$@"\n', encoding='utf-8', newline='\n')
    (appdir / 'AppRun').chmod(0o755)
    (appdir / 'usr/bin' / NAME).chmod(0o755)
    shutil.copy2(APP / 'data' / f'{APP_ID}.desktop', appdir / f'{APP_ID}.desktop')
    shutil.copy2(APP / 'data' / f'{APP_ID}.svg', appdir / f'{APP_ID}.svg')
    # .DirIcon must be a PNG; rsvg-convert (librsvg2-bin) makes one.
    if shutil.which('rsvg-convert'):
        subprocess.run(['rsvg-convert', '-w', '256', '-h', '256', '-o', str(appdir / '.DirIcon'),
                        str(APP / 'data' / f'{APP_ID}.svg')], check=True)
    tool = shutil.which('appimagetool')
    if not tool:
        print('appimagetool not found: AppDir only')
        return appdir
    env = dict(os.environ, ARCH='x86_64', APPIMAGE_EXTRACT_AND_RUN='1')
    image = DIST / 'LinHawk-x86_64.AppImage'
    subprocess.run([tool, '--no-appstream', str(appdir), str(image)], check=True, env=env)
    return image


def main():
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir()
    stage = DIST / 'stage'
    tree(stage)
    print('built', build_deb(stage))
    print('built', build_appdir(stage))
    shutil.rmtree(stage)


if __name__ == '__main__':
    main()
