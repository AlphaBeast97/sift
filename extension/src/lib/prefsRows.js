// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {findShortcutConflict, shortcutFromKey} from './shortcuts.js';
import {detectedTerminals, terminalLabel} from './shellCommand.js';

const BUS_NAME = 'io.github.alphabeast97.Sift';
const BUS_PATH = '/io/github/alphabeast97/Sift';
const BUS_IFACE = 'io.github.alphabeast97.Sift';
export const SETTINGS_KEYS = [
    'glass-brightness', 'glass-light-brightness', 'glass-mode',
    'glass-style', 'glass-radius', 'glass-blur', 'animations', 'app-order',
    'app-grid-layout', 'app-grid-hint-seen', 'grid-icon-size', 'max-results',
    'search-height', 'web-search', 'web-search-engine', 'web-browser',
    'settings-search', 'currency-search', 'content-search',
    'fullscreen-guard', 'grid-labels',
    'disable-overview',
    'update-check',
    'sift-search-shortcut', 'sift-apps-shortcut',
    'sift-workspaces-shortcut',
];
const GNOME_BINDING_SCHEMAS = [
    'org.gnome.shell.keybindings',
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
];

export function valueRow(title, subtitle = '') {
    return new Adw.ActionRow({title, subtitle});
}

export function resetButton(settings, key) {
    const button = new Gtk.Button({
        icon_name: 'edit-undo-symbolic',
        tooltip_text: 'Reset to default',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    button.sensitive = settings.get_user_value(key) !== null;
    button.connect('clicked', () => {
        // GSettings notifies asynchronously; disable now so a double click
        // cannot reset the same key twice.
        button.sensitive = false;
        settings.reset(key);
    });
    return button;
}

export function linkRow(title, subtitle, uri) {
    const row = new Adw.ActionRow({title, subtitle, activatable: true});
    row.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
    row.connect('activated', () => Gio.AppInfo.launch_default_for_uri(uri, null));
    return row;
}

function gnomeBindings() {
    const bindings = [];

    for (const schemaId of GNOME_BINDING_SCHEMAS) {
        const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
        if (!schema)
            continue;

        const gnome = new Gio.Settings({settings_schema: schema});
        for (const key of gnome.list_keys()) {
            const type = gnome.get_value(key).get_type_string();
            const accels = type === 'as'
                ? gnome.get_strv(key)
                : type === 's' ? [gnome.get_string(key)] : [];
            if (accels.length > 0) {
                bindings.push({
                    action: `GNOME's ${key.replaceAll('-', ' ')}`,
                    accels,
                });
            }
        }
    }

    const media = new Gio.Settings({
        schema_id: 'org.gnome.settings-daemon.plugins.media-keys',
    });
    for (const path of media.get_strv('custom-keybindings')) {
        const custom = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
            path,
        });
        const accel = custom.get_string('binding');
        if (accel) {
            bindings.push({
                action: custom.get_string('name') || 'a custom shortcut',
                accels: [accel],
            });
        }
    }

    return bindings;
}

const SHORTCUT_TITLES = {
    'sift-search-shortcut': 'Search',
    'sift-apps-shortcut': 'App grid',
    'sift-workspaces-shortcut': 'Workspace view',
};

function shortcutBindings(settings, key) {
    const bindings = gnomeBindings();
    for (const [otherKey, title] of Object.entries(SHORTCUT_TITLES)) {
        if (otherKey === key)
            continue;
        const accel = shortcutAccel(settings, otherKey);
        if (accel)
            bindings.push({action: `Sift ${title.toLowerCase()}`, accels: [accel]});
    }
    return bindings;
}

function acceleratorLabel(accel) {
    const [ok, keyval, mods] = Gtk.accelerator_parse(accel);
    return ok ? Gtk.accelerator_get_label(keyval, mods) : accel;
}

// Keep in sync with extension/src/overview.js.
const OVERVIEW_DEFAULTS = {
    'sift-search-shortcut': '<Super>',
    'sift-apps-shortcut': '<Super>a',
    'sift-workspaces-shortcut': '<Super>Tab',
};

function shortcutAccel(settings, key) {
    const value = settings.get_user_value(key);
    const unset = value === null || value.get_strv().length === 0;
    if (unset && settings.get_boolean('disable-overview'))
        return OVERVIEW_DEFAULTS[key];
    return settings.get_strv(key)[0] ?? '';
}

function shortcutText(settings, key) {
    return acceleratorLabel(shortcutAccel(settings, key)) || 'Not set';
}

function recordShortcut(window, settings, key, title) {
    const dialog = new Adw.Dialog({
        title: `Set ${title.toLowerCase()} shortcut`,
        content_width: 400,
        follows_content_size: true,
    });

    const header = new Adw.HeaderBar();
    const cancel = new Gtk.Button({label: 'Cancel'});
    cancel.connect('clicked', () => dialog.close());
    header.pack_start(cancel);

    const content = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
        margin_top: 4,
        margin_bottom: 24,
        margin_start: 28,
        margin_end: 28,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });

    content.append(new Gtk.Image({
        icon_name: 'input-keyboard-symbolic',
        pixel_size: 32,
        css_classes: ['card'],
        width_request: 64,
        height_request: 64,
        halign: Gtk.Align.CENTER,
        margin_bottom: 10,
    }));
    content.append(new Gtk.Label({
        label: 'Press the new shortcut',
        css_classes: ['title-3'],
    }));
    content.append(new Gtk.Label({
        label: 'Hold Ctrl, Alt, Shift or Super, then press another key.',
        wrap: true,
        justify: Gtk.Justification.CENTER,
        css_classes: ['dim-label'],
        max_width_chars: 34,
        margin_bottom: 12,
    }));

    const error = new Gtk.Label({
        wrap: true,
        justify: Gtk.Justification.CENTER,
        css_classes: ['error'],
        visible: false,
    });
    content.append(error);

    const current = new Gtk.Box({
        spacing: 8,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });
    current.append(new Gtk.Label({
        label: shortcutText(settings, key),
        css_classes: ['keycap'],
    }));
    current.append(new Gtk.Label({
        label: 'Current shortcut',
        css_classes: ['dim-label'],
        valign: Gtk.Align.CENTER,
    }));
    content.append(current);

    const toolbar = new Adw.ToolbarView();
    toolbar.add_top_bar(header);
    toolbar.set_content(content);
    dialog.set_child(toolbar);

    const bindings = shortcutBindings(settings, key);
    const showError = message => {
        error.label = message;
        error.visible = true;
    };

    // Capture on the dialog itself: keys pressed while the Cancel button or
    // the dialog has focus must reach the recorder.
    const controller = new Gtk.EventControllerKey();
    controller.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
    dialog.add_controller(controller);
    controller.connect('key-pressed', (_controller, keyval, _keycode, state) => {
        if (keyval === Gdk.KEY_Escape) {
            dialog.close();
            return Gdk.EVENT_STOP;
        }

        const accel = shortcutFromKey(keyval, state);
        if (!accel)
            return Gdk.EVENT_STOP;

        const conflict = findShortcutConflict(accel, bindings);
        if (conflict) {
            showError(`Already used by ${conflict}.`);
            return Gdk.EVENT_STOP;
        }

        settings.set_strv(key, [accel]);
        dialog.close();
        return Gdk.EVENT_STOP;
    });

    dialog.present(window);
}

export function addShortcutRow(group, window, settings, key, title, subtitle) {
    const row = valueRow(title, subtitle);
    const label = new Gtk.Label({
        valign: Gtk.Align.CENTER,
    });
    const button = new Gtk.Button({
        child: label,
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
        tooltip_text: 'Change shortcut',
    });
    const reset = resetButton(settings, key);

    const sync = () => {
        label.label = shortcutText(settings, key);
        reset.sensitive = settings.get_user_value(key) !== null;
    };
    settings.connect(`changed::${key}`, sync);
    settings.connect('changed::disable-overview', sync);
    sync();
    button.connect('clicked', () => recordShortcut(window, settings, key, title));

    row.add_suffix(button);
    row.add_suffix(reset);
    group.add(row);
}

export function addGuideShortcutRow(group, settings, key, title, action) {
    const row = valueRow(title);
    const sync = () => {
        row.subtitle = shortcutAccel(settings, key)
            ? `Press ${shortcutText(settings, key)} to ${action}.`
            : `No shortcut is set; add one under Search → Sift shortcuts to ${action}.`;
    };
    settings.connect(`changed::${key}`, sync);
    settings.connect('changed::disable-overview', sync);
    sync();
    group.add(row);
}

const ORDER_MODES = [
    ['az', 'A-Z'],
    ['recent', 'Recent'],
    ['most-used', 'Most used'],
    ['smart', 'Smart'],
    ['custom', 'Custom'],
];

export const CONTENT_BUDGETS = [
    ['light', 'Light',
        'Up to 128 MB of text or 50,000 files. ~160–240 MB on disk; cached index pages are reclaimable. ~4 MB metadata stays in memory.'],
    ['balanced', 'Balanced',
        'Up to 512 MB of text or 150,000 files. ~600–900 MB on disk; cached index pages are reclaimable. ~14 MB metadata stays in memory.'],
    ['deep', 'Deep',
        'Up to 2 GB of text or 250,000 files. ~2.4–3.6 GB on disk; cached index pages are reclaimable. ~22 MB metadata stays in memory.'],
];

export function addOrderRow(group, settings) {
    const row = new Adw.ComboRow({
        title: 'Order apps',
        subtitle: 'Smart is the default. Dragging an app switches to Custom.',
        model: new Gtk.StringList({
            strings: ORDER_MODES.map(([, label]) => label),
        }),
    });
    const sync = () => {
        const index = ORDER_MODES.findIndex(([value]) =>
            value === settings.get_string('app-order'));
        row.selected = Math.max(0, index);
    };
    row.connect('notify::selected', () => {
        const mode = ORDER_MODES[row.selected]?.[0];
        if (mode && mode !== settings.get_string('app-order'))
            settings.set_string('app-order', mode);
    });
    settings.connect('changed::app-order', sync);
    sync();
    group.add(row);
    return row;
}

const ENGINE_MODES = [
    ['duckduckgo', 'DuckDuckGo'],
    ['google', 'Google'],
    ['bing', 'Bing'],
    ['startpage', 'Startpage'],
];

function browserChoices() {
    const apps = Gio.AppInfo.get_all_for_type('x-scheme-handler/https')
        .map(app => [app.get_id(), app.get_name()])
        .filter(([id]) => id)
        .sort((a, b) => a[1].localeCompare(b[1]));
    return [['', 'Default'], ...apps];
}

export function addBrowserRow(group, settings) {
    const choices = browserChoices();
    const row = new Adw.ComboRow({
        title: 'Browser',
        subtitle: 'Default follows the system browser.',
        model: new Gtk.StringList({
            strings: choices.map(([, label]) => label),
        }),
    });
    const sync = () => {
        const index = choices.findIndex(([value]) =>
            value === settings.get_string('web-browser'));
        row.selected = Math.max(0, index);
    };
    row.connect('notify::selected', () => {
        const browser = choices[row.selected]?.[0];
        if (browser !== undefined &&
            browser !== settings.get_string('web-browser'))
            settings.set_string('web-browser', browser);
    });
    settings.connect('changed::web-browser', sync);
    settings.bind('web-search', row, 'sensitive', Gio.SettingsBindFlags.GET);
    sync();
    group.add(row);
    return row;
}

export function addEngineRow(group, settings) {
    const row = new Adw.ComboRow({
        title: 'Search engine',
        subtitle: 'Used for the web row; typed addresses open directly.',
        model: new Gtk.StringList({
            strings: ENGINE_MODES.map(([, label]) => label),
        }),
    });
    const sync = () => {
        const index = ENGINE_MODES.findIndex(([value]) =>
            value === settings.get_string('web-search-engine'));
        row.selected = Math.max(0, index);
    };
    row.connect('notify::selected', () => {
        const engine = ENGINE_MODES[row.selected]?.[0];
        if (engine && engine !== settings.get_string('web-search-engine'))
            settings.set_string('web-search-engine', engine);
    });
    settings.connect('changed::web-search-engine', sync);
    settings.bind('web-search', row, 'sensitive', Gio.SettingsBindFlags.GET);
    sync();
    group.add(row);
    return row;
}

export function addChoiceRow(group, settings, key, title, subtitle, choices) {
    const row = new Adw.ComboRow({
        title,
        subtitle,
        model: new Gtk.StringList({
            strings: choices.map(([, label]) => label),
        }),
    });
    const sync = () => {
        const index = choices.findIndex(([value]) =>
            value === settings.get_string(key));
        row.selected = Math.max(0, index);
    };
    row.connect('notify::selected', () => {
        const value = choices[row.selected]?.[0];
        if (value && value !== settings.get_string(key))
            settings.set_string(key, value);
    });
    // A stored choice that no longer exists (for example the old frosted
    // style) falls back to the first option instead of showing a stale row.
    if (choices.findIndex(([value]) =>
        value === settings.get_string(key)) < 0)
        settings.set_string(key, choices[0][0]);
    settings.connect(`changed::${key}`, sync);
    sync();
    group.add(row);
    return row;
}

export function addIntRow(group, settings, key, title,
    {lower, upper, step, subtitle = value => String(value)} = {}) {
    const row = valueRow(title);
    const reset = resetButton(settings, key);
    const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: step,
        page_increment: step * 2,
    });
    const scale = new Gtk.Scale({
        adjustment,
        digits: 0,
        draw_value: false,
        hexpand: true,
        valign: Gtk.Align.CENTER,
        width_request: 200,
    });

    const sync = () => {
        row.subtitle = subtitle(settings.get_int(key));
        reset.sensitive = settings.get_user_value(key) !== null;
    };

    adjustment.value = settings.get_int(key);
    adjustment.connect('value-changed', () => {
        settings.set_int(key, Math.round(adjustment.value));
    });
    settings.connect(`changed::${key}`, () => {
        adjustment.value = settings.get_int(key);
        sync();
    });
    sync();

    row.add_suffix(scale);
    row.add_suffix(reset);
    group.add(row);
    return row;
}

function daemonConfigPath() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'sift', 'config.toml']);
}

function readDaemonProperty(name) {
    const reply = Gio.DBus.session.call_sync(
        BUS_NAME, BUS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
        new GLib.Variant('(ss)', [BUS_IFACE, name]),
        null, Gio.DBusCallFlags.NONE, 3000, null);
    const unpacked = reply.deepUnpack();
    const value = Array.isArray(unpacked) ? unpacked[0] : unpacked;
    return typeof value?.deepUnpack === 'function' ? value.deepUnpack() : value;
}

export function readDaemonConfig() {
    const parsed = JSON.parse(readDaemonProperty('Config'));

    return {
        roots: Array.isArray(parsed.roots) ? parsed.roots : [],
        ignores: Array.isArray(parsed.exclude_dirs) ? parsed.exclude_dirs : [],
        fileIgnores: Array.isArray(parsed.exclude_files) ? parsed.exclude_files : [],
        contentBudget: typeof parsed.content_budget === 'string'
            ? parsed.content_budget : 'balanced',
        maxEntries: Number.isInteger(parsed.max_entries) ? parsed.max_entries : 250000,
    };
}

export function readDaemonStatus() {
    return JSON.parse(readDaemonProperty('Status'));
}

function tomlString(value) {
    if (/[\r\n]/.test(value))
        throw new Error('A value cannot contain a new line.');
    return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function writeDaemonConfig(config) {
    const text = `roots = [${config.roots.map(tomlString).join(', ')}]\n` +
        `exclude_dirs = [${config.ignores.map(tomlString).join(', ')}]\n` +
        `exclude_files = [${config.fileIgnores.map(tomlString).join(', ')}]\n` +
        `content_budget = ${tomlString(config.contentBudget)}\n` +
        `max_entries = ${Math.max(0, Math.round(config.maxEntries))}\n`;
    const path = daemonConfigPath();
    const file = Gio.File.new_for_path(path);
    const parent = file.get_parent();

    if (!parent.query_exists(null))
        parent.make_directory_with_parents(null);

    const [ok] = file.replace_contents(new TextEncoder().encode(text), null,
        false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    if (!ok)
        throw new Error(`Could not save ${path}`);
}

export function expandHomePath(path) {
    if (path === '~')
        return GLib.get_home_dir();
    if (path.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]);
    return path;
}

function displayHomePath(path) {
    const home = GLib.get_home_dir();
    if (path === home)
        return '~';
    if (path.startsWith(`${home}/`))
        return `~${path.slice(home.length)}`;
    return path;
}

export function reindexDaemon(window) {
    Gio.DBus.session.call(BUS_NAME, BUS_PATH, BUS_IFACE, 'Reindex',
        null, null, Gio.DBusCallFlags.NONE, 1000, null,
        (source, result) => {
            try {
                source.call_finish(result);
            } catch (error) {
                if (window.get_visible()) {
                    window.add_toast(new Adw.Toast({
                        title: `Index rebuild failed: ${error.message}`,
                    }));
                }
            }
        });
}

export function clearContentIndex(window) {
    Gio.DBus.session.call(BUS_NAME, BUS_PATH, BUS_IFACE, 'ClearContent',
        null, null, Gio.DBusCallFlags.NONE, 1000, null,
        (source, result) => {
            try {
                source.call_finish(result);
                window.add_toast(new Adw.Toast({title: 'Content index cleared'}));
            } catch (error) {
                if (window.get_visible()) {
                    window.add_toast(new Adw.Toast({
                        title: `Could not clear the content index: ${error.message}`,
                    }));
                }
            }
        });
}

export function setListRows(list, values, onRemove, emptyText) {
    let child = list.get_first_child();
    while (child) {
        const next = child.get_next_sibling();
        list.remove(child);
        child = next;
    }

    if (values.length === 0) {
        list.append(new Adw.ActionRow({title: emptyText, sensitive: false}));
        return;
    }

    for (const value of values) {
        const row = new Adw.ActionRow({title: displayHomePath(value)});
        const remove = new Gtk.Button({
            icon_name: 'user-trash-symbolic',
            tooltip_text: `Remove ${displayHomePath(value)}`,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        remove.connect('clicked', () => onRemove(value));
        row.add_suffix(remove);
        list.append(row);
    }
}

// Terminal picker for '!command' rows: detected terminals, plus a custom
// prefix (e.g. 'alacritty -e') stored verbatim in the same setting.
export function addTerminalRow(group, settings) {
    const detected = detectedTerminals(name =>
        GLib.find_program_in_path(name));
    const customIndex = detected.length;
    const current = settings.get_string('shell-terminal').trim();
    const firstToken = current.split(/\s+/)[0];
    const isCustom = current !== '' &&
        !(detected.includes(firstToken) && current === firstToken);

    const list = new Gtk.StringList();
    for (const name of detected)
        list.append(terminalLabel(name));
    list.append('Custom…');

    const row = new Adw.ComboRow({
        title: 'Terminal for ! commands',
        subtitle: 'Runs commands typed with a ! prefix in Sift search.',
        model: list,
        selected: isCustom || detected.length === 0 ? customIndex
            : Math.max(0, detected.indexOf(firstToken)),
    });
    group.add(row);

    const keepOpenRow = new Adw.SwitchRow({
        title: 'Keep terminal open',
        subtitle: 'Leave a shell open after a ! command finishes so its output stays on screen.',
    });
    settings.bind('shell-keep-open', keepOpenRow, 'active',
        Gio.SettingsBindFlags.DEFAULT);
    group.add(keepOpenRow);

    const entry = addEntryRow(group, 'Custom terminal command', value => {
        settings.set_string('shell-terminal', value);
    });
    entry.text = isCustom ? current : '';
    entry.visible = row.selected === customIndex;

    row.connect('notify::selected', () => {
        if (row.selected === customIndex) {
            entry.visible = true;
        } else {
            entry.visible = false;
            settings.set_string('shell-terminal', detected[row.selected]);
        }
    });
    return row;
}

export function addEntryRow(group, title, onApply) {
    const row = new Adw.EntryRow({title});
    row.show_apply_button = true;
    row.connect('apply', () => {
        const value = row.text.trim();
        if (!value)
            return;
        onApply(value);
        row.text = '';
    });
    group.add(row);
    return row;
}

