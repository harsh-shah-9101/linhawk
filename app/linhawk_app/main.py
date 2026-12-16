# SPDX-License-Identifier: GPL-3.0-or-later
"""LinHawk: a Windhawk-style home for the LinHawk mods on GNOME and KDE Plasma.

Every mod is a card with its own switch; click a card for its details and
all of its settings. Install, update and uninstall happen in a window that
shows the installer's output, like Windhawk's compile log.
"""

import os
import sys
import threading

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Adw', '1')
from gi.repository import Adw, Gdk, Gio, GLib, Gtk, Pango  # noqa: E402

from . import backend  # noqa: E402
from .mods import HIDDEN_KEYS, label, load_mods  # noqa: E402

APP_ID = 'io.github.harsh_shah_9101.LinHawk'
APP_VERSION = '1.0.0'

CSS = b'''
.hero-title { font-size: 26pt; font-weight: 800; }
.hero-sub { opacity: 0.7; }
.mod-card { padding: 16px; }
.mod-card:hover { background-color: alpha(currentColor, 0.04); }
.mod-icon { background-color: alpha(@accent_bg_color, 0.16); color: @accent_color;
            border-radius: 12px; padding: 10px; }
.mod-title { font-weight: 700; font-size: 12pt; }
.mod-origin { font-size: 9pt; opacity: 0.6; }
.status-pill { border-radius: 99px; padding: 3px 12px; font-weight: 700; font-size: 9pt; }
.status-pill.ok { background-color: alpha(@success_color, 0.18); color: @success_color; }
.status-pill.warn { background-color: alpha(@warning_color, 0.20); color: @warning_color; }
.status-pill.bad { background-color: alpha(@error_color, 0.18); color: @error_color; }
.status-pill.off { background-color: alpha(currentColor, 0.10); }
.section-title { font-weight: 800; font-size: 13pt; margin-top: 18px; }
.log-view { font-family: monospace; font-size: 9.5pt; }
'''


def run_in_thread(work, done):
    """work() in a thread, then done(result, error) on the main loop."""
    def target():
        try:
            result, error = work(), None
        except Exception as e:  # shown to the user
            result, error = None, e
        GLib.idle_add(lambda: done(result, error) and False)
    threading.Thread(target=target, daemon=True).start()


def ask(parent, heading, body, confirm, destructive=False, extra=None, on_yes=None):
    """A yes/no dialog that works on libadwaita 1.4 and later."""
    if hasattr(Adw, 'AlertDialog'):
        dialog = Adw.AlertDialog(heading=heading, body=body)
    else:
        dialog = Adw.MessageDialog(transient_for=parent, heading=heading, body=body)
    dialog.add_response('cancel', 'Cancel')
    dialog.add_response('yes', confirm)
    dialog.set_response_appearance(
        'yes', Adw.ResponseAppearance.DESTRUCTIVE if destructive else Adw.ResponseAppearance.SUGGESTED)
    dialog.set_default_response('yes')
    if extra is not None:
        dialog.set_extra_child(extra)
    dialog.connect('response', lambda _d, r: on_yes() if r == 'yes' and on_yes else None)
    if hasattr(Adw, 'AlertDialog') and isinstance(dialog, Adw.AlertDialog):
        dialog.present(parent)
    else:
        dialog.present()


class LogWindow(Adw.Window):
    """Streams an installer's output, like Windhawk's compile window."""

    def __init__(self, parent, title):
        super().__init__(transient_for=parent, modal=True, title=title,
                         default_width=720, default_height=460)
        view = Adw.ToolbarView()
        header = Adw.HeaderBar()
        self._spinner = Gtk.Spinner(spinning=True)
        header.pack_start(self._spinner)
        view.add_top_bar(header)

        self._buffer = Gtk.TextBuffer()
        text = Gtk.TextView(buffer=self._buffer, editable=False, monospace=True,
                            wrap_mode=Gtk.WrapMode.WORD_CHAR, top_margin=12, bottom_margin=12,
                            left_margin=12, right_margin=12)
        text.add_css_class('log-view')
        self._text = text
        scroll = Gtk.ScrolledWindow(child=text, vexpand=True)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        box.append(scroll)
        self._status = Gtk.Label(xalign=0, margin_start=12, margin_end=12, margin_top=8, margin_bottom=8,
                                 wrap=True)
        box.append(self._status)
        bottom = Gtk.Box(halign=Gtk.Align.END, margin_end=12, margin_bottom=12, spacing=8)
        self._close = Gtk.Button(label='Close', sensitive=False)
        self._close.add_css_class('suggested-action')
        self._close.connect('clicked', lambda *_: self.close())
        bottom.append(self._close)
        box.append(bottom)
        view.set_content(box)
        self.set_content(view)
        self.connect('close-request', lambda *_: not self._close.get_sensitive())

    def line(self, text):
        self._buffer.insert(self._buffer.get_end_iter(), text + '\n')
        mark = self._buffer.create_mark(None, self._buffer.get_end_iter(), False)
        self._text.scroll_to_mark(mark, 0, False, 0, 1)

    def finish(self, ok, message):
        self._spinner.set_spinning(False)
        self._spinner.set_visible(False)
        self._status.set_markup(f"<b>{GLib.markup_escape_text(message)}</b>")
        self._status.add_css_class('success' if ok else 'error')
        self._close.set_sensitive(True)


class ModPage(Adw.NavigationPage):
    """A mod's details and every one of its settings."""

    def __init__(self, window, mod, settings):
        super().__init__(title=mod.name)
        self._window = window
        self._mod = mod
        self._settings = settings
        self._handlers = []

        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(Adw.HeaderBar())
        page = Adw.PreferencesPage()

        head = Adw.PreferencesGroup()
        top = Gtk.Box(spacing=16, margin_bottom=6)
        icon = Gtk.Image(icon_name=mod.icon, pixel_size=40)
        icon.add_css_class('mod-icon')
        top.append(icon)
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, valign=Gtk.Align.CENTER)
        title = Gtk.Label(label=mod.name, xalign=0)
        title.add_css_class('title-1')
        text.append(title)
        origin = Gtk.Label(label=f'Ported from the Windhawk mod “{mod.windhawk}”', xalign=0)
        origin.add_css_class('dim-label')
        text.append(origin)
        top.append(text)
        head.add(top)
        desc = Gtk.Label(label=mod.description, xalign=0, wrap=True)
        head.add(desc)
        page.add(head)

        main = Adw.PreferencesGroup()
        enabled = Adw.SwitchRow(title='Enabled')
        settings.bind(mod.switch_key, enabled, 'active', Gio.SettingsBindFlags.DEFAULT)
        main.add(enabled)
        if mod.try_it:
            main.add(Adw.ActionRow(title='Try it', subtitle=mod.try_it))
        if mod.page:
            open_row = Adw.ActionRow(title='Open the full settings page',
                                     subtitle='Labels, colour pickers and previews', activatable=True)
            open_row.add_suffix(Gtk.Image(icon_name='go-next-symbolic'))
            open_row.connect('activated', lambda *_: window.open_prefs(mod.page))
            main.add(open_row)
        page.add(main)

        group = Adw.PreferencesGroup(title='All settings',
                                     description='Changes apply at once; the mod restarts by itself.')
        reset = Gtk.Button(label='Reset to defaults', valign=Gtk.Align.CENTER)
        reset.add_css_class('flat')
        reset.connect('clicked', self._reset)
        group.set_header_suffix(reset)
        schema = settings.props.settings_schema
        for key in schema.list_keys():
            if key in HIDDEN_KEYS or key == mod.switch_key:
                continue
            if not any(key.startswith(p + '-') for p in mod.prefixes):
                continue
            row = self._row(schema.get_key(key), key)
            if row:
                group.add(row)
        page.add(group)

        toolbar.set_content(page)
        self.set_child(toolbar)
        self.connect('hidden', self._disconnect)

    def _disconnect(self, *_):
        for handler in self._handlers:
            self._settings.disconnect(handler)
        self._handlers = []

    def _reset(self, *_):
        ask(self._window, f'Reset {self._mod.name}?', 'Every setting of this mod goes back to its default.',
            'Reset', destructive=True,
            on_yes=lambda: backend.reset_keys(self._settings, self._mod.prefixes))

    def _row(self, key_info, key):
        s = self._settings
        title = label(key, self._mod.prefixes)
        kind = key_info.get_value_type().dup_string()
        range_type, range_values = key_info.get_range().unpack()
        if kind == 'b':
            row = Adw.SwitchRow(title=title)
            s.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT)
            return row
        if kind == 'i':
            low, high = range_values if range_type == 'range' else (-100000, 100000)
            row = Adw.SpinRow.new_with_range(low, high, 1)
            row.set_title(title)
            s.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT)
            return row
        if kind == 's' and range_type == 'enum':
            choices = list(range_values)
            row = Adw.ComboRow(title=title, model=Gtk.StringList.new([c[:1].upper() + c[1:] for c in choices]))

            def sync(*_):
                value = s.get_string(key)
                if value in choices:
                    row.set_selected(choices.index(value))
            sync()
            self._handlers.append(s.connect(f'changed::{key}', sync))
            row.connect('notify::selected', lambda r, _p: s.get_string(key) != choices[r.get_selected()] and
                        s.set_string(key, choices[r.get_selected()]))
            return row
        if kind in ('s', 'as'):
            row = Adw.EntryRow(title=title, show_apply_button=True)
            if kind == 's':
                row.set_text(s.get_string(key))
                row.connect('apply', lambda r: s.set_string(key, r.get_text().strip()))
            else:
                row.set_text(', '.join(s.get_strv(key)))
                row.connect('apply', lambda r: s.set_strv(
                    key, [x.strip() for x in r.get_text().split(',') if x.strip()]))
            return row
        return None


class Window(Adw.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title='LinHawk', default_width=1040, default_height=760)
        self._desktop = backend.desktop()
        self._shell = backend.GnomeShell() if self._desktop != 'kde' else None
        self._settings = None
        self._latest = ''

        self._nav = Adw.NavigationView()
        self.set_content(self._nav)

        self._home = Adw.NavigationPage(title='LinHawk', tag='home')
        self._toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        refresh = Gtk.Button(icon_name='view-refresh-symbolic', tooltip_text='Refresh')
        refresh.connect('clicked', lambda *_: self.refresh())
        header.pack_start(refresh)

        menu = Gio.Menu()
        menu.append('Check for Updates', 'win.check-updates')
        menu.append('Show the Log', 'win.show-log')
        menu.append('Open on GitHub', 'win.github')
        menu.append('About LinHawk', 'win.about')
        header.pack_end(Gtk.MenuButton(icon_name='open-menu-symbolic', menu_model=menu))
        for name, callback in (('check-updates', lambda *_: self.check_updates(manual=True)),
                               ('show-log', lambda *_: self.show_log()),
                               ('github', lambda *_: Gtk.UriLauncher(uri=backend.REPO_URL).launch(self, None, None, None)),
                               ('about', lambda *_: self.show_about())):
            action = Gio.SimpleAction(name=name)
            action.connect('activate', callback)
            self.add_action(action)
        self._toolbar.add_top_bar(header)

        self._banner = Adw.Banner(revealed=False)
        self._banner.connect('button-clicked', lambda *_: self._banner_action and self._banner_action())
        self._banner_action = None
        self._toolbar.add_top_bar(self._banner)

        self._scroll = Gtk.ScrolledWindow(vexpand=True)
        self._toolbar.set_content(self._scroll)
        self._home.set_child(self._toolbar)
        self._nav.add(self._home)

        self.refresh()
        if os.environ.get('LINHAWK_SELFTEST'):
            GLib.timeout_add(1500, self._selftest)
        else:
            GLib.timeout_add_seconds(2, lambda: self.check_updates(manual=False) and False)

    def _selftest(self):
        """CI: open every mod page, then quit. Errors show up as tracebacks."""
        if self._settings:
            mods = self._mods()
            for mod in mods:
                self.open_mod(mod)
                self._nav.pop()
            print(f'selftest: opened {len(mods)} mod pages')
        else:
            print('selftest: no settings (extension not installed)')
        self.get_application().quit()
        return False

    # ---- state ------------------------------------------------------------
    def refresh(self):
        if self._desktop == 'kde':
            self._build_plasma()
        else:
            self._settings = backend.gnome_settings()
            self._build_gnome()

    def _set_banner(self, text, button=None, action=None):
        self._banner.set_title(text)
        self._banner.set_button_label(button)
        self._banner_action = action
        self._banner.set_revealed(bool(text))

    # ---- layout helpers -----------------------------------------------------
    def _page_box(self):
        clamp = Adw.Clamp(maximum_size=1100, tightening_threshold=700)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                      margin_top=24, margin_bottom=32, margin_start=24, margin_end=24)
        clamp.set_child(box)
        self._scroll.set_child(clamp)
        return box

    def _hero(self, box, subtitle, pill_text, pill_kind, buttons):
        hero = Gtk.Box(spacing=18)
        icon = Gtk.Image(icon_name=APP_ID, pixel_size=72)
        hero.append(icon)
        text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, valign=Gtk.Align.CENTER, hexpand=True)
        title = Gtk.Label(label='LinHawk', xalign=0)
        title.add_css_class('hero-title')
        text.append(title)
        sub = Gtk.Label(label=subtitle, xalign=0, wrap=True)
        sub.add_css_class('hero-sub')
        text.append(sub)
        pill = Gtk.Label(label=pill_text, halign=Gtk.Align.START, margin_top=4)
        pill.add_css_class('status-pill')
        pill.add_css_class(pill_kind)
        text.append(pill)
        hero.append(text)
        actions = Gtk.Box(spacing=8, valign=Gtk.Align.CENTER)
        for widget in buttons:
            actions.append(widget)
        hero.append(actions)
        box.append(hero)

    def _section(self, box, text):
        label_widget = Gtk.Label(label=text, xalign=0)
        label_widget.add_css_class('section-title')
        box.append(label_widget)

    def _flow(self, box):
        flow = Gtk.FlowBox(selection_mode=Gtk.SelectionMode.NONE, homogeneous=True,
                           min_children_per_line=1, max_children_per_line=3,
                           column_spacing=12, row_spacing=12)
        box.append(flow)
        return flow

    def _card(self, icon_name, title, origin, description, switch=None, on_open=None, on_settings=None):
        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        card.add_css_class('card')
        card.add_css_class('mod-card')
        top = Gtk.Box(spacing=12)
        icon = Gtk.Image(icon_name=icon_name, pixel_size=24)
        icon.add_css_class('mod-icon')
        top.append(icon)
        names = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, hexpand=True, valign=Gtk.Align.CENTER)
        t = Gtk.Label(label=title, xalign=0, ellipsize=Pango.EllipsizeMode.END)
        t.add_css_class('mod-title')
        names.append(t)
        o = Gtk.Label(label=origin, xalign=0, ellipsize=Pango.EllipsizeMode.END)
        o.add_css_class('mod-origin')
        names.append(o)
        top.append(names)
        if switch is not None:
            switch.set_valign(Gtk.Align.CENTER)
            top.append(switch)
        card.append(top)
        d = Gtk.Label(label=description, xalign=0, yalign=0, wrap=True, lines=3,
                      ellipsize=Pango.EllipsizeMode.END, vexpand=True)
        d.add_css_class('dim-label')
        card.append(d)
        if on_settings:
            bottom = Gtk.Box(halign=Gtk.Align.END)
            button = Gtk.Button(label='Settings')
            button.add_css_class('flat')
            button.connect('clicked', lambda *_: on_settings())
            bottom.append(button)
            card.append(bottom)
        if on_open:
            click = Gtk.GestureClick()

            def released(_gesture, _n, x, y):
                if not _inside_button(card.pick(x, y, Gtk.PickFlags.DEFAULT)):
                    on_open()
            click.connect('released', released)
            card.add_controller(click)
            card.set_cursor_from_name('pointer')
        return card

    # ---- GNOME --------------------------------------------------------------
    def _build_gnome(self):
        box = self._page_box()
        installed = backend.installed_version()
        state = self._shell.state() if self._shell and self._shell.available else None
        source = backend.source_root()
        available = backend.source_version(source) if source else ''
        shell_version = backend.gnome_shell_version()

        pill_kind, pill_text = 'off', 'Not installed'
        self._set_banner('')
        if installed:
            if state == backend.STATE_ACTIVE:
                pill_kind, pill_text = 'ok', 'Running'
            elif state in (backend.STATE_INACTIVE, backend.STATE_INITIALIZED):
                pill_kind, pill_text = 'off', 'Turned off'
            elif state == backend.STATE_ERROR:
                pill_kind, pill_text = 'bad', 'Error'
                self._set_banner(f'LinHawk failed to start: {self._shell.error()}', 'Show Log', self.show_log)
            elif state == backend.STATE_OUT_OF_DATE:
                pill_kind, pill_text = 'bad', 'Not made for this GNOME'
            else:
                pill_kind, pill_text = 'warn', 'Log out to start'
                self._set_banner('LinHawk is installed. Log out and back in to start it.',
                                 'Log Out', self.log_out)
        elif self._desktop == 'other':
            self._set_banner('This is not a GNOME or KDE Plasma session. LinHawk needs GNOME 46+ or Plasma 6.')

        parts = []
        if shell_version:
            parts.append(f'GNOME {shell_version}')
        parts.append(f'version {installed} installed' if installed else 'Windhawk mods for Linux')
        buttons = []
        if not installed:
            install = Gtk.Button(label='Install', sensitive=source is not None)
            install.add_css_class('suggested-action')
            install.add_css_class('pill')
            install.connect('clicked', lambda *_: self.install())
            buttons.append(install)
        else:
            if available and backend.version_tuple(available) > backend.version_tuple(installed):
                update = Gtk.Button(label=f'Update to {available}')
                update.add_css_class('suggested-action')
                update.connect('clicked', lambda *_: self.install())
                buttons.append(update)
            master = Gtk.Switch(active=state == backend.STATE_ACTIVE or state is None and installed != '',
                                valign=Gtk.Align.CENTER, tooltip_text='Turn LinHawk on or off')
            master.connect('notify::active', self._on_master)
            buttons.append(master)
        self._hero(box, ' · '.join(parts), pill_text, pill_kind, buttons)

        if not self._settings:
            status = Adw.StatusPage(icon_name='system-software-install-symbolic', title='Install LinHawk',
                                    description='One click installs the GNOME Shell extension into your home '
                                                'folder (no password needed). Your current dock is turned off '
                                                'so the two do not overlap; Uninstall turns it back on.')
            box.append(status)
        else:
            self._section(box, 'Mods')
            flow = self._flow(box)
            for mod in self._mods():
                switch = Gtk.Switch()
                self._settings.bind(mod.switch_key, switch, 'active', Gio.SettingsBindFlags.DEFAULT)
                flow.append(self._card(mod.icon, mod.name, f'Windhawk: {mod.windhawk}', mod.description,
                                       switch, on_open=lambda m=mod: self.open_mod(m),
                                       on_settings=lambda m=mod: self.open_mod(m)))

        self._manage(box, installed != '', 'gnome')

    def _mods(self):
        return load_mods(backend.source_root(), self._settings.props.settings_schema.list_keys())

    def _on_master(self, switch, _pspec):
        if self._shell:
            self._shell.set_enabled(switch.get_active())
            GLib.timeout_add(600, lambda: self.refresh() and False)

    def open_mod(self, mod):
        if self._settings:
            self._nav.push(ModPage(self, mod, self._settings))

    def open_prefs(self, page=''):
        if self._settings:
            self._settings.set_string('prefs-page', page)
        if not (self._shell and self._shell.open_prefs()):
            self.toast('GNOME could not open the settings. Log out and back in first.')

    # ---- Plasma -------------------------------------------------------------
    def _build_plasma(self):
        box = self._page_box()
        items = backend.plasma_items()
        installed = [i for i in items if i['installed']]
        self._set_banner('')
        self._hero(box, 'KDE Plasma 6 · Windhawk mods for Linux',
                   'Installed' if installed else 'Not installed', 'ok' if installed else 'off',
                   [] if installed else [self._install_button()])
        groups = [('effect', 'Effects'), ('script', 'Window scripts'), ('switcher', 'Alt+Tab switchers'),
                  ('widget', 'Panel widgets')]
        for kind, title in groups:
            members = [i for i in items if i['kind'] == kind]
            if not members:
                continue
            self._section(box, title)
            flow = self._flow(box)
            for item in members:
                switch = None
                if item['installed'] and kind != 'widget':
                    switch = Gtk.Switch(active=backend.plasma_enabled(item))
                    switch.connect('notify::active', lambda s, _p, it=item: self._plasma_toggle(it, s))
                desc = item['description']
                if kind == 'widget':
                    desc += ' Add it: right-click the panel › Add Widgets.' if item['installed'] else ''
                flow.append(self._card(
                    'application-x-addon-symbolic', item['name'].replace('LinHawk ', ''),
                    'Installed' if item['installed'] else 'Not installed', desc, switch,
                    on_settings=(lambda it=item: backend.plasma_configure(it)) if kind != 'widget' else None))
        self._manage(box, bool(installed), 'plasma')

    def _plasma_toggle(self, item, switch):
        backend.plasma_set_enabled(item, switch.get_active())
        if item['kind'] == 'switcher':
            GLib.timeout_add(300, lambda: self.refresh() and False)

    def _install_button(self):
        install = Gtk.Button(label='Install', sensitive=backend.source_root() is not None)
        install.add_css_class('suggested-action')
        install.add_css_class('pill')
        install.connect('clicked', lambda *_: self.install())
        return install

    # ---- manage ---------------------------------------------------------------
    def _manage(self, box, installed, which):
        group = Adw.PreferencesGroup(title='Manage', margin_top=18)

        def row(title, subtitle, icon, callback, css=None):
            r = Adw.ActionRow(title=title, subtitle=subtitle, activatable=True)
            r.add_prefix(Gtk.Image(icon_name=icon))
            r.add_suffix(Gtk.Image(icon_name='go-next-symbolic'))
            if css:
                r.add_css_class(css)
            r.connect('activated', lambda *_: callback())
            group.add(r)

        row('Check for updates', 'Download the newest mods from GitHub', 'software-update-available-symbolic',
            lambda: self.check_updates(manual=True))
        if installed:
            row('Reinstall', 'Install the newest copy again', 'view-refresh-symbolic', self.install)
            if which == 'gnome' and self._settings:
                row('Open the full settings window', 'Every mod with labels and colour pickers',
                    'preferences-system-symbolic', lambda: self.open_prefs(''))
                row('Reset all settings', 'Every mod goes back to the defaults', 'edit-undo-symbolic',
                    self.reset_all)
            row('Show the log', 'What LinHawk wrote to the system log since boot', 'text-x-generic-symbolic',
                self.show_log)
            row('Uninstall', 'Remove LinHawk and give back your old dock', 'user-trash-symbolic',
                self.uninstall, css='error')
        box.append(group)

    # ---- actions ------------------------------------------------------------
    def toast(self, text):
        self._set_banner(text, 'OK', lambda: self._set_banner(''))

    def log_out(self):
        for cmd in (['gnome-session-quit', '--logout'],
                    ['qdbus6', 'org.kde.Shutdown', '/Shutdown', 'org.kde.Shutdown.logout']):
            try:
                Gio.Subprocess.new(cmd, Gio.SubprocessFlags.NONE)
                return
            except GLib.Error:
                continue

    def _run_script(self, title, which, name, args=(), after=None):
        path = backend.script(name, which)
        if not path:
            self.toast(f'{which}/{name} was not found. Use Check for Updates first.')
            return
        log = LogWindow(self, title)
        log.present()
        log.line(f'$ bash {path} {" ".join(args)}'.rstrip())

        def done(code):
            ok = code == 0
            message = 'Done.' if ok else f'Failed (exit code {code}). Nothing else was changed.'
            if ok and after:
                message = after
            log.finish(ok, message)
            self.refresh()
        backend.run_streaming(['bash', str(path), *args], str(path.parent), log.line, done)

    def install(self):
        if self._desktop == 'kde':
            layout = Gtk.CheckButton(label='Also add the top bar and the dock panels')
            ask(self, 'Install LinHawk for Plasma?',
                'Installs into your home folder. Your KDE settings are backed up first.',
                'Install', extra=layout,
                on_yes=lambda: self._run_script('Installing LinHawk', 'plasma', 'install.sh',
                                                ['--layout'] if layout.get_active() else [],
                                                'Installed. Log out and back in to see every change.'))
            return
        keep = Gtk.CheckButton(label='Keep my current dock (Ubuntu Dock / Dash to Dock)')
        ask(self, 'Install LinHawk?',
            'Installs the GNOME Shell extension into your home folder. No password needed.',
            'Install', extra=keep,
            on_yes=lambda: self._run_script('Installing LinHawk', 'gnome', 'install.sh',
                                            ['--keep-dock'] if keep.get_active() else [],
                                            'Installed. Log out and back in to load the new version.'))

    def uninstall(self):
        reset = Gtk.CheckButton(label='Also forget all LinHawk settings')
        which = 'plasma' if self._desktop == 'kde' else 'gnome'
        args_for = (lambda: ['--reset'] if reset.get_active() else []) if which == 'gnome' else \
            (lambda: ['--restore'] if reset.get_active() else [])
        if which == 'plasma':
            reset.set_label('Also restore my KDE settings from the backup')
        ask(self, 'Uninstall LinHawk?', 'Removes LinHawk and turns your old dock back on.',
            'Uninstall', destructive=True, extra=reset,
            on_yes=lambda: self._run_script('Uninstalling LinHawk', which, 'uninstall.sh', args_for(),
                                            'Uninstalled. Log out and back in to finish.'))

    def reset_all(self):
        def do():
            for key in self._settings.props.settings_schema.list_keys():
                self._settings.reset(key)
        ask(self, 'Reset every mod?', 'All LinHawk settings go back to the defaults.', 'Reset',
            destructive=True, on_yes=do)

    def check_updates(self, manual):
        def done(latest, error):
            if error:
                if manual:
                    self.toast(f'Could not reach GitHub: {error}')
                return
            self._latest = latest
            local = max([backend.installed_version(), backend.source_version(backend.source_root() or '')],
                        key=backend.version_tuple)
            if backend.version_tuple(latest) > backend.version_tuple(local):
                self._set_banner(f'LinHawk {latest} is available.', 'Download', self.download)
            elif manual:
                self.toast(f'You have the newest version ({local or latest}).')
        run_in_thread(backend.latest_version, done)

    def download(self):
        log = LogWindow(self, 'Downloading LinHawk')
        log.present()

        def work():
            backend.download_latest(lambda text: GLib.idle_add(lambda: log.line(text) and False))

        def done(_result, error):
            if error:
                log.finish(False, f'Download failed: {error}')
                return
            log.finish(True, 'Downloaded. Press Update (or Reinstall) to install it.')
            self.refresh()
        run_in_thread(work, done)

    def show_log(self):
        log = LogWindow(self, 'LinHawk log')
        log.present()
        log.line('Reading the system log …')

        def done(lines, error):
            if error or not lines:
                log.line('Nothing from LinHawk in this boot\'s log. That usually means no errors.')
            for line in lines or []:
                log.line(line)
            log.finish(True, f'{len(lines or [])} lines.')
        run_in_thread(backend.shell_log, done)

    def show_about(self):
        about = Adw.AboutWindow(
            transient_for=self, application_name='LinHawk', application_icon=APP_ID,
            version=APP_VERSION, developer_name='Harsh Shah', license_type=Gtk.License.GPL_3_0,
            website=backend.REPO_URL, issue_url=f'{backend.REPO_URL}/issues',
            comments='Windhawk mods, ported to GNOME and KDE Plasma.\n'
                     'Not affiliated with Windhawk or Ramen Software.')
        about.present()


def _inside_button(widget):
    while widget is not None:
        if isinstance(widget, (Gtk.Button, Gtk.Switch)):
            return True
        widget = widget.get_parent()
    return False


class Application(Adw.Application):
    def __init__(self):
        super().__init__(application_id=APP_ID, flags=Gio.ApplicationFlags.DEFAULT_FLAGS)

    def do_startup(self):
        Adw.Application.do_startup(self)
        provider = Gtk.CssProvider()
        provider.load_from_data(CSS, len(CSS)) if _old_css_api() else provider.load_from_string(CSS.decode())
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
                                                  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        quit_action = Gio.SimpleAction(name='quit')
        quit_action.connect('activate', lambda *_: self.quit())
        self.add_action(quit_action)
        self.set_accels_for_action('app.quit', ['<Control>q'])

    def do_activate(self):
        window = self.props.active_window or Window(self)
        window.present()


def _old_css_api():
    return not hasattr(Gtk.CssProvider, 'load_from_string')


def main():
    if '--check' in sys.argv:
        # Used by the build: everything imports and the backend answers.
        print('desktop:', backend.desktop())
        print('source:', backend.source_root(), backend.source_version(backend.source_root() or ''))
        root = backend.source_root()
        print('mods.json:', bool(root) and (root / 'gnome' / 'mods.json').exists())
        return 0
    return Application().run([a for a in sys.argv if a != '--check'])


if __name__ == '__main__':
    sys.exit(main())
