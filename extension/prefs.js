// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Gtk from 'gi://Gtk?version=4.0';
import Soup from 'gi://Soup?version=3.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {changelogSection, releaseMarkup} from './src/lib/releaseNotes.js';
import {contentIndexText, nameIndexText, watcherText} from './src/lib/statusText.js';
import {
    CONTENT_BUDGETS, SETTINGS_KEYS, addBrowserRow, addChoiceRow, addEngineRow,
    addEntryRow, addGuideShortcutRow, addIntRow, addOrderRow, addShortcutRow,
    addTerminalRow, clearContentIndex, expandHomePath, linkRow,
    readDaemonConfig, readDaemonStatus, reindexDaemon, setListRows, valueRow,
    writeDaemonConfig,
} from './src/lib/prefsRows.js';
import {Updater} from './src/updater.js';
import {usagePath} from './src/usage.js';
export default class SiftPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        window.set_default_size(600, 720);
        window.set_search_enabled(true);
        window.title = 'Sift';

        const appearance = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });
        const glassGroup = new Adw.PreferencesGroup({
            title: 'Glass',
            description: 'The overlay uses the desktop behind it as its backdrop.',
        });
        addChoiceRow(glassGroup, settings, 'glass-mode', 'Glass mode',
            'Auto follows the system color scheme.',
            [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'],
                ['clear', 'Clear']]);
        addChoiceRow(glassGroup, settings, 'glass-style', 'Glass style',
            'Liquid bends the rim, Crystal sharpens the edge, Glow adds a halo, Flat skips the blur.',
            [['liquid', 'Liquid'], ['crystal', 'Crystal'], ['glow', 'Glow'],
                ['flat', 'Flat']]);
        addIntRow(glassGroup, settings, 'glass-radius', 'Corner radius', {
            lower: 0,
            upper: 32,
            step: 2,
            subtitle: value => `${value}px`,
        });
        const blurRow = addIntRow(glassGroup, settings, 'glass-blur',
            'Blur strength', {
                lower: 0,
                upper: 150,
                step: 10,
                subtitle: value => value === 0 ? 'Off' : `${value}%`,
            });
        appearance.add(glassGroup);

        const brightnessGroup = new Adw.PreferencesGroup({
            title: 'Brightness',
            description: 'How much of the desktop shows through. Lower is denser.',
        });
        const darkBrightnessRow = addIntRow(brightnessGroup, settings,
            'glass-brightness', 'Dark glass', {
                lower: 0,
                upper: 100,
                step: 5,
                subtitle: value => value <= 25 ? `Smoked (${value})` :
                    value >= 75 ? `Clear (${value})` : String(value),
            });
        const lightBrightnessRow = addIntRow(brightnessGroup, settings,
            'glass-light-brightness', 'Light glass', {
                lower: 0,
                upper: 100,
                step: 5,
                subtitle: value => value <= 25 ? `Dense (${value})` :
                    value >= 75 ? `Clear (${value})` : String(value),
            });
        appearance.add(brightnessGroup);

        const syncGlassRows = () => {
            const clear = settings.get_string('glass-mode') === 'clear';
            const flat = settings.get_string('glass-style') === 'flat';
            darkBrightnessRow.sensitive = !clear;
            lightBrightnessRow.sensitive = !clear;
            blurRow.sensitive = !flat;
        };
        settings.connect('changed::glass-mode', syncGlassRows);
        settings.connect('changed::glass-style', syncGlassRows);
        syncGlassRows();

        const motionGroup = new Adw.PreferencesGroup({title: 'Motion'});
        const animationsRow = new Adw.SwitchRow({
            title: 'Animations',
            subtitle: 'Animate opening and switching views.',
        });
        settings.bind('animations', animationsRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        motionGroup.add(animationsRow);
        appearance.add(motionGroup);

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
            description: 'Restore every Sift setting to its default. This cannot be undone.',
        });
        const resetRow = valueRow('Reset all settings');
        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        let resetToast = null;
        resetButton.connect('clicked', () => {
            for (const key of SETTINGS_KEYS)
                settings.reset(key);

            if (resetToast)
                return;

            resetToast = new Adw.Toast({title: 'Settings reset'});
            resetToast.connect('dismissed', () => {
                resetToast = null;
            });
            window.add_toast(resetToast);
        });
        resetRow.add_suffix(resetButton);
        resetGroup.add(resetRow);
        appearance.add(resetGroup);

        window.add(appearance);

        const behavior = new Adw.PreferencesPage({
            title: 'Search',
            icon_name: 'edit-find-symbolic',
        });
        const resultsGroup = new Adw.PreferencesGroup({
            title: 'Results',
            description: 'How much the panel shows and which extra rows it includes.',
        });
        addIntRow(resultsGroup, settings, 'search-height', 'Panel height', {
            lower: 144,
            upper: 716,
            step: 52,
            subtitle: value => `${value} px`,
        });
        addIntRow(resultsGroup, settings, 'max-results', 'Maximum results', {
            lower: 4,
            upper: 12,
            step: 1,
            subtitle: value => `${value} results`,
        });
        const settingsRow = new Adw.SwitchRow({
            title: 'Search settings panels',
            subtitle: 'Include GNOME Settings results such as Displays and Wi-Fi.',
        });
        settings.bind('settings-search', settingsRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        resultsGroup.add(settingsRow);
        const currencyRow = new Adw.SwitchRow({
            title: 'Currency conversion',
            subtitle: 'Convert currencies with daily exchange rates. Sift fetches a fixed rate table at most once a day.',
        });
        settings.bind('currency-search', currencyRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        resultsGroup.add(currencyRow);
        behavior.add(resultsGroup);

        const contentGroup = new Adw.PreferencesGroup({
            title: 'File contents',
            description: 'Search inside documents as well as file names. The index stays on this computer.',
        });
        const contentRow = new Adw.SwitchRow({
            title: 'Search inside files',
            subtitle: 'Index text, PDF and modern Office documents in the background. Uses disk space; the first build can take a minute.',
        });
        settings.bind('content-search', contentRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        contentGroup.add(contentRow);
        const clearContentRow = valueRow('Clear content index',
            'Free the disk space used by Search inside files. This turns the setting off; turn it back on to rebuild.');
        const clearContentButton = new Gtk.Button({
            label: 'Clear',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        clearContentButton.connect('clicked', () => {
            settings.set_boolean('content-search', false);
            clearContentIndex(window);
        });
        clearContentRow.add_suffix(clearContentButton);
        contentGroup.add(clearContentRow);
        behavior.add(contentGroup);

        const webGroup = new Adw.PreferencesGroup({
            title: 'Web',
            description: 'The web row sits below local results and only appears when there is room. Nothing is sent to the network until you open it.',
        });
        const webRow = new Adw.SwitchRow({
            title: 'Search the web',
            subtitle: 'Offer a last row that searches, or opens a typed address in your browser.',
        });
        settings.bind('web-search', webRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        webGroup.add(webRow);
        addBrowserRow(webGroup, settings);
        addEngineRow(webGroup, settings);
        behavior.add(webGroup);

        const commandsGroup = new Adw.PreferencesGroup({
            title: 'Commands',
            description: 'Type ! followed by a command in Sift search to run it in a terminal.',
        });
        addTerminalRow(commandsGroup, settings);
        behavior.add(commandsGroup);

        const fullscreenGroup = new Adw.PreferencesGroup({
            title: 'Fullscreen',
            description: 'Keep Sift out of the way while an app fills the screen.',
        });
        const fullscreenRow = new Adw.SwitchRow({
            title: 'Disable in fullscreen apps',
            subtitle: 'Ignore Sift shortcuts while an app is fullscreen.',
        });
        settings.bind('fullscreen-guard', fullscreenRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        fullscreenGroup.add(fullscreenRow);
        behavior.add(fullscreenGroup);

        const gridGroup = new Adw.PreferencesGroup({
            title: 'App grid',
            description: 'How apps are drawn and ordered in the grid.',
        });
        const labelsRow = new Adw.SwitchRow({
            title: 'Show app labels',
            subtitle: 'Show app names under the icons.',
        });
        settings.bind('grid-labels', labelsRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        gridGroup.add(labelsRow);
        addIntRow(gridGroup, settings, 'grid-icon-size', 'Icon size', {
            lower: 64,
            upper: 128,
            step: 8,
            subtitle: value => `${value}px`,
        });
        addOrderRow(gridGroup, settings);
        behavior.add(gridGroup);

        const learningGroup = new Adw.PreferencesGroup({
            title: 'Learning',
            description: 'Usage counts and repeated search choices stay on this machine.',
        });
        learningGroup.add(valueRow('How promotion works',
            'Pick a non-first app, file or folder result twice and it moves to the top for that query and its prefixes.'));
        const clearRow = valueRow('Clear learned ranking',
            'Remove usage counts and search choices.');
        const clearButton = new Gtk.Button({
            label: 'Clear',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        let clearToast = null;
        clearButton.connect('clicked', () => {
            try {
                Gio.File.new_for_path(usagePath()).delete(null);
            } catch {
                // Already gone.
            }

            if (clearToast)
                return;
            clearToast = new Adw.Toast({title: 'Learned ranking cleared'});
            clearToast.connect('dismissed', () => {
                clearToast = null;
            });
            window.add_toast(clearToast);
        });
        clearRow.add_suffix(clearButton);
        learningGroup.add(clearRow);
        behavior.add(learningGroup);

        const overviewGroup = new Adw.PreferencesGroup({
            title: 'Overview',
            description: 'Choose what Super opens. Sift never changes GNOME\'s own shortcuts.',
        });
        const overviewRow = new Adw.SwitchRow({
            title: 'Disable the GNOME overview',
            subtitle: 'Super and Super+A open Sift instead; Activities, the hot corner, swipe and the login overview do nothing. Turn off to keep the GNOME overview.',
        });
        settings.bind('disable-overview', overviewRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        overviewGroup.add(overviewRow);
        behavior.add(overviewGroup);

        const shortcutGroup = new Adw.PreferencesGroup({
            title: 'Sift shortcuts',
            description: 'With the GNOME overview disabled, the defaults are Super, Super+A and Super+Tab; with it enabled, Ctrl+Space, Alt+A and Ctrl+Super+Tab.',
        });
        addShortcutRow(shortcutGroup, window, settings, 'sift-search-shortcut',
            'Search', 'Opens the Sift search panel.');
        addShortcutRow(shortcutGroup, window, settings, 'sift-apps-shortcut',
            'App grid', 'Opens the Sift app grid.');
        addShortcutRow(shortcutGroup, window, settings, 'sift-workspaces-shortcut',
            'Workspace view', 'Opens the workspace and window switcher.');
        behavior.add(shortcutGroup);

        window.add(behavior);
        window.add(this._filesPage(window, settings));
        window.add(this._howToPage(settings));
        window.add(this._aboutPage(window, settings));
    }

    _aboutPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'About',
            icon_name: 'help-about-symbolic',
        });

        const about = new Adw.PreferencesGroup();
        const header = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 12,
            margin_start: 12,
            margin_end: 12,
            margin_top: 12,
            margin_bottom: 12,
        });
        const iconPath = GLib.build_filenamev([
            this.dir?.get_path?.() ?? '', 'icons', 'sift.svg',
        ]);
        if (GLib.file_test(iconPath, GLib.FileTest.EXISTS)) {
            const icon = new Gtk.Image();
            icon.set_from_file(iconPath);
            icon.set_pixel_size(64);
            icon.valign = Gtk.Align.CENTER;
            header.append(icon);
        }
        const titles = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            valign: Gtk.Align.CENTER,
            spacing: 2,
        });
        titles.append(new Gtk.Label({
            label: '<span size="x-large" weight="bold">Sift</span>',
            use_markup: true,
            xalign: 0,
        }));
        titles.append(new Gtk.Label({
            label: this.metadata.description,
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            xalign: 0,
        }));
        titles.append(new Gtk.Label({
            label: this.metadata['version-name'],
            xalign: 0,
            css_classes: ['dim-label'],
        }));
        header.append(titles);
        // Adw puts non-row children after a group's rows, so the header
        // gets its own group to stay on top.
        const headerGroup = new Adw.PreferencesGroup();
        headerGroup.add(header);
        page.add(headerGroup);
        about.add(linkRow('Release notes',
            'Downloads and changes for every version.',
            'https://github.com/AlphaBeast97/sift/releases/latest'));
        about.add(linkRow('Report an issue',
            'Bugs and feature requests on GitHub.',
            'https://github.com/AlphaBeast97/sift/issues'));
        page.add(about);

        const group = new Adw.PreferencesGroup({
            title: 'Sift updates',
            description: 'Sift checks GitHub once a day while enabled, and whenever this page opens. Only the release request is sent.',
        });

        const autoRow = new Adw.SwitchRow({
            title: 'Check for updates automatically',
            subtitle: 'Show a notification when a newer release is available.',
        });
        settings.bind('update-check', autoRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        group.add(autoRow);

        const statusRow = valueRow('Status', 'Checking for updates…');
        const checkButton = new Gtk.Button({
            label: 'Check now',
            valign: Gtk.Align.CENTER,
        });
        const installButton = new Gtk.Button({
            label: 'Install update',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
            sensitive: false,
        });
        statusRow.add_suffix(checkButton);
        statusRow.add_suffix(installButton);
        group.add(statusRow);
        page.add(group);

        const changesGroup = new Adw.PreferencesGroup({
            title: 'What\'s new',
            description: 'Changes in the available release.',
        });
        const changes = new Gtk.Label({
            label: 'Checking for updates…',
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            xalign: 0,
            selectable: true,
            margin_top: 10,
            margin_bottom: 10,
            margin_start: 12,
            margin_end: 12,
            css_classes: ['dim-label'],
        });
        changesGroup.add(new Gtk.ScrolledWindow({
            child: changes,
            height_request: 200,
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        }));
        page.add(changesGroup);

        const systemWide = (this.dir?.get_path?.() ?? '').startsWith('/usr/');
        const releasesUrl = 'https://github.com/AlphaBeast97/sift/releases/latest';
        const systemNote = 'Sift is not in a distro repository yet; download new packages from the release page.';
        if (systemWide) {
            statusRow.subtitle = `Installed system-wide. ${systemNote}`;
            installButton.label = 'Release page';
            installButton.sensitive = true;
        }

        // API-free changelog: raw CHANGELOG.md pinned at the new tag (the
        // same source release bodies are built from). Failure keeps the
        // release-page placeholder.
        const changelogSession = new Soup.Session();
        const changelogCancellable = new Gio.Cancellable();
        let changesToken = 0;
        const fetchChanges = (tag, token) => {
            const message = Soup.Message.new('GET',
                'https://raw.githubusercontent.com/AlphaBeast97/sift/' +
                `${encodeURIComponent(tag)}/CHANGELOG.md`);
            if (!message)
                return;
            message.request_headers.append('User-Agent', 'sift-updater');
            changelogSession.send_and_read_async(message,
                GLib.PRIORITY_DEFAULT, changelogCancellable,
                (session, result) => {
                    if (token !== changesToken)
                        return;
                    try {
                        const bytes = session.send_and_read_finish(result);
                        if (message.status_code !== Soup.Status.OK)
                            return;
                        const section = changelogSection(
                            new TextDecoder().decode(bytes.get_data()), tag);
                        if (!section)
                            return;
                        changes.set_markup(releaseMarkup(section));
                        changes.remove_css_class('dim-label');
                    } catch {
                        // Keep the release-page placeholder.
                    }
                });
        };

        const updater = new Updater({
            currentVersion: this.metadata['version-name'],
            onState: state => {
                const token = ++changesToken;
                statusRow.subtitle = systemWide
                    ? state.state === 'available'
                        ? `Sift ${state.tag} is available. Download the new package from the release page, then install it with your package manager.`
                        : `Installed system-wide. ${systemNote}`
                    : state.message;
                checkButton.sensitive = !['checking', 'downloading', 'installing']
                    .includes(state.state);
                installButton.sensitive = systemWide || state.state === 'available';
                if (state.state === 'checking') {
                    changesGroup.description = 'Changes in the available release.';
                    changes.label = 'Checking for updates…';
                    changes.add_css_class('dim-label');
                } else if (state.state === 'available') {
                    changesGroup.description = `Changes in Sift ${state.tag}.`;
                    changes.label = 'See the release page for the changes.';
                    changes.add_css_class('dim-label');
                    fetchChanges(state.tag, token);
                } else if (state.state === 'current') {
                    changesGroup.description = 'You are running the latest release.';
                    changes.label = 'No update available. New releases appear here with their changelog.';
                    changes.add_css_class('dim-label');
                } else if (state.state === 'error') {
                    changesGroup.description = 'Changes in the available release.';
                    changes.label = 'Could not check for updates.';
                    changes.add_css_class('dim-label');
                }
                if (state.state === 'done')
                    window.add_toast(new Adw.Toast({title: state.message}));
            },
        });

        window.connect('close-request', () => {
            changesToken++;
            changelogCancellable.cancel();
            changelogSession.abort();
            updater.destroy();
            return false;
        });
        checkButton.connect('clicked', () => updater.check());
        installButton.connect('clicked', () => {
            if (systemWide) {
                Gio.AppInfo.launch_default_for_uri(releasesUrl, null);
                return;
            }
            updater.install();
        });
        updater.check();

        return page;
    }

    _filesPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'Files',
            icon_name: 'folder-symbolic',
        });

        let config;
        try {
            config = readDaemonConfig();
        } catch {
            const group = new Adw.PreferencesGroup({
                title: 'File index',
                description: 'The search service could not be reached.',
            });
            group.add(valueRow('Index settings unavailable',
                'Start Sift, then reopen Preferences. If the service still does not start, run sift --doctor.'));
            page.add(group);
            return page;
        }

        let saveTimer = 0;
        const save = () => {
            if (saveTimer)
                GLib.source_remove(saveTimer);
            saveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                saveTimer = 0;
                try {
                    writeDaemonConfig(config);
                    reindexDaemon(window);
                } catch (error) {
                    window.add_toast(new Adw.Toast({
                        title: `Could not save the index settings: ${error.message}`,
                    }));
                }
                return GLib.SOURCE_REMOVE;
            });
        };

        const statusGroup = new Adw.PreferencesGroup({
            title: 'Index status',
            description: 'Live state reported by the search daemon.',
        });
        const refreshStatus = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Refresh status',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        statusGroup.set_header_suffix(refreshStatus);
        const nameStatusRow = valueRow('File and folder names', 'Checking…');
        const contentStatusRow = valueRow('File contents', 'Checking…');
        const watcherStatusRow = valueRow('Changes', 'Checking…');
        statusGroup.add(nameStatusRow);
        statusGroup.add(contentStatusRow);
        statusGroup.add(watcherStatusRow);

        const syncStatus = () => {
            let status;
            try {
                status = readDaemonStatus();
            } catch {
                nameStatusRow.subtitle = 'Unavailable. Start Sift, then refresh.';
                contentStatusRow.subtitle = 'Unavailable.';
                watcherStatusRow.subtitle = 'Unavailable.';
                return;
            }
            nameStatusRow.subtitle = nameIndexText(status);
            contentStatusRow.subtitle = contentIndexText(status);
            watcherStatusRow.subtitle = watcherText(status);
        };
        refreshStatus.connect('clicked', syncStatus);
        settings.connect('changed::content-search', syncStatus);
        page.connect('map', syncStatus);
        syncStatus();
        page.add(statusGroup);

        const rootsGroup = new Adw.PreferencesGroup({
            title: 'Indexed folders',
            description: 'File and folder names under these folders are indexed. File contents are indexed only when Search inside files is on.',
        });
        const rootsList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
        });
        const syncRoots = () => setListRows(rootsList, config.roots, path => {
            config.roots = config.roots.filter(root => root !== path);
            syncRoots();
            save();
        }, 'No folders are indexed.');
        rootsGroup.add(rootsList);
        addEntryRow(rootsGroup, 'Add a folder', value => {
            const path = expandHomePath(value);
            if (config.roots.includes(path))
                return;
            config.roots.push(path);
            syncRoots();
            save();
        });
        syncRoots();
        page.add(rootsGroup);

        const ignoreGroup = new Adw.PreferencesGroup({
            title: 'Ignored folders',
            description: 'A name like node_modules matches any folder with that name. A path like ~/Videos/raw or /mnt/backup matches that exact folder.',
        });
        const ignoreList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
        });
        const syncIgnores = () => setListRows(ignoreList, config.ignores, value => {
            config.ignores = config.ignores.filter(ignore => ignore !== value);
            syncIgnores();
            save();
        }, 'Only the built-in ignores apply.');
        ignoreGroup.add(ignoreList);
        addEntryRow(ignoreGroup, 'Ignore another folder', value => {
            const path = expandHomePath(value);
            if (config.ignores.includes(path))
                return;
            config.ignores.push(path);
            syncIgnores();
            save();
        });
        syncIgnores();
        page.add(ignoreGroup);

        const contentGroup = new Adw.PreferencesGroup({
            title: 'Content search',
            description: 'Applies when Search inside files is on under Search → File contents. File names stay searchable either way.',
        });
        const fileIgnoreRow = new Adw.EntryRow({
            title: 'Ignore file types',
            text: config.fileIgnores.join(', '),
        });
        fileIgnoreRow.connect('changed', () => {
            config.fileIgnores = fileIgnoreRow.text.split(',')
                .map(value => value.trim())
                .filter(Boolean);
            save();
        });
        contentGroup.add(fileIgnoreRow);
        contentGroup.add(valueRow('Patterns',
            'Comma-separated names or globs such as *.bak or package-lock.json. Built-in junk, lockfile and secret patterns always apply.'));

        const budgetRow = new Adw.ComboRow({
            title: 'Index size',
            model: new Gtk.StringList({
                strings: CONTENT_BUDGETS.map(([, label]) => label),
            }),
        });
        const syncBudget = () => {
            const index = CONTENT_BUDGETS.findIndex(([value]) =>
                value === config.contentBudget);
            budgetRow.selected = Math.max(0, index);
            budgetRow.subtitle = CONTENT_BUDGETS[budgetRow.selected][2];
        };
        budgetRow.connect('notify::selected', () => {
            const mode = CONTENT_BUDGETS[budgetRow.selected]?.[0];
            if (!mode || mode === config.contentBudget)
                return;
            const previous = CONTENT_BUDGETS.findIndex(([value]) =>
                value === config.contentBudget);
            config.contentBudget = mode;
            budgetRow.subtitle = CONTENT_BUDGETS[budgetRow.selected][2];
            if (budgetRow.selected < previous) {
                window.add_toast(new Adw.Toast({
                    title: 'Lower limits apply to new files; clear the content index to reclaim space.',
                }));
            }
            save();
        });
        syncBudget();
        settings.bind('content-search', budgetRow, 'sensitive', Gio.SettingsBindFlags.GET);
        contentGroup.add(budgetRow);
        page.add(contentGroup);

        const limitsGroup = new Adw.PreferencesGroup({
            title: 'Limits and repair',
            description: 'Caps for the name index, plus manual rebuilds.',
        });
        const maxRow = new Adw.SpinRow({
            title: 'Maximum indexed entries',
            subtitle: 'Sift stops adding entries after this many.',
            adjustment: new Gtk.Adjustment({
                lower: 1000,
                upper: 2000000,
                step_increment: 10000,
                page_increment: 100000,
            }),
            value: config.maxEntries,
        });
        maxRow.connect('notify::value', () => {
            config.maxEntries = Math.round(maxRow.value);
            save();
        });
        limitsGroup.add(maxRow);

        const rebuildRow = valueRow('Rebuild the index',
            'Changes rebuild automatically. Use this if the index looks stale.');
        const rebuild = new Gtk.Button({
            label: 'Rebuild now',
            valign: Gtk.Align.CENTER,
        });
        rebuild.connect('clicked', () => reindexDaemon(window));
        rebuildRow.add_suffix(rebuild);
        limitsGroup.add(rebuildRow);
        page.add(limitsGroup);

        return page;
    }

    _howToPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'How to use',
            icon_name: 'system-help-symbolic',
        });

        const openGroup = new Adw.PreferencesGroup({
            title: 'Opening Sift',
            description: 'The shortcuts work from any app and can be changed under Search → Sift shortcuts.',
        });
        addGuideShortcutRow(openGroup, settings, 'sift-search-shortcut',
            'Search', 'open search');
        addGuideShortcutRow(openGroup, settings, 'sift-apps-shortcut',
            'App grid', 'open the app grid');
        addGuideShortcutRow(openGroup, settings, 'sift-workspaces-shortcut',
            'Workspace view', 'open the workspace switcher');
        openGroup.add(valueRow('Fullscreen apps',
            'Sift stays closed while an app is fullscreen. Turn off Disable in fullscreen apps under Search → Fullscreen to allow the shortcuts there.'));
        page.add(openGroup);

        const appearanceGroup = new Adw.PreferencesGroup({title: 'Appearance'});
        appearanceGroup.add(valueRow('Glass',
            'Pick Auto, Light, Dark or Clear under Appearance. Auto follows the system color scheme. Dark and Light have their own brightness sliders; lower keeps the glass denser and higher shows more desktop. Corner radius and blur strength are adjustable too. Clear is a nearly transparent veil with clean light text. Liquid bends the backdrop at the rim, Crystal sharpens that bend into a bright edge, Glow replaces it with a soft halo, and Flat skips the blur.'));
        page.add(appearanceGroup);

        const searchGroup = new Adw.PreferencesGroup({title: 'Search'});
        searchGroup.add(valueRow('Start typing',
            'Search needs at least two characters and matches app, file and folder names.'));
        searchGroup.add(valueRow('Search inside files',
            'Turn on Search inside files under Search → File contents, then type c TODO or in:TODO to see matching text with a snippet. The index stays local and can be cleared at any time.'));
        searchGroup.add(valueRow('Move around',
            '↑/↓ or Tab/Shift+Tab move, Page Up/Page Down jump, and Home/End go to the first or last result.'));
        searchGroup.add(valueRow('Open a result',
            'Enter opens the selected app or file. Ctrl+Enter opens apps in a new window and reveals files in the file manager. Ctrl+Space previews a file with GNOME Sushi when it is installed. Esc closes Sift.'));
        searchGroup.add(valueRow('Calculator',
            'Try 2+2*3, 15% of 80, 1 km to m or 2 hours in minutes. Enter or Ctrl+C copies the result.'));
        searchGroup.add(valueRow('Currency conversion',
            'Try 10 USD to EUR or 5 USD to PKR. Sift uses a daily EUR-based rate table covering most world currencies. Turn it off under Search → Results; no rate request is made while it is off.'));
        searchGroup.add(valueRow('Dice roller',
            'Try roll 4d6 or roll d20. Enter or Ctrl+C copies the total.'));
        searchGroup.add(valueRow('Web results',
            'Off by default. Turn on Search the web under Search → Web, then type an address like example.com or localhost:3000 to open it, or a phrase to get a last "Search the web" row. The row appears only when local results leave room, and it never contacts the network until you open it. Pick Default or an installed browser under Search → Web.'));
        searchGroup.add(valueRow('Settings panels',
            'Off by default. Turn on Search settings panels under Search → Results, then type a panel name such as display, sound or wifi to open it directly. Multi-word queries try the meaningful words when needed.'));
        page.add(searchGroup);

        const gridGroup = new Adw.PreferencesGroup({title: 'App grid'});
        gridGroup.add(valueRow('Navigate apps',
            'Arrow keys move between apps, Page Up/Page Down change pages, and Home/End jump to the first or last app.'));
        gridGroup.add(valueRow('Type to search',
            'Start typing in the grid to return to search with that text.'));
        gridGroup.add(valueRow('Open or manage an app',
            'Enter opens the app. Ctrl+Enter or middle-click opens a new window when supported. Right-click for app actions.'));
        gridGroup.add(valueRow('Folders and order',
            'Drag an app onto another to make a folder, or onto a folder to add it. Open a folder to rename it; drag apps out of it to remove them. Dragging to a new position switches the grid to Custom. The first drag explains this once. Recent, Most used and Smart use local launch counts and stay sorted by their own rules.'));
        page.add(gridGroup);

        const workspaceGroup = new Adw.PreferencesGroup({title: 'Windows and workspaces'});
        workspaceGroup.add(valueRow('Workspace view',
            'Click the window button in the search bar or use the workspace shortcut to see every workspace as a fixed-width card with large live thumbnails. About two and a half cards fit across, and each card shows a row and a half at a time; a partly visible card or row means there is more. Left/Right move between workspaces, Up/Down select a window, and Enter opens the selected window or workspace. Type to filter windows by title or app name; the first match is selected and Enter focuses it, Esc clears the filter before closing. Press the workspace shortcut again to return to search.'));
        workspaceGroup.add(valueRow('Move, create and close',
            'Drag a window onto the middle of another card to move it there. Drop it on a card edge, in a gap, or past the last card to create a workspace at that spot. Drag a workspace header to reorder it with its apps. Ctrl+Left/Right reorders the selected workspace and Shift+Left/Right moves the selected window. Click a close button to close a window or every window on a workspace; workspaces left empty disappear, and at most one empty workspace stays. Shift+wheel or a horizontal wheel pans the strip, a plain wheel pans it when not over a scrolling card, and dragging near an edge scrolls automatically.'));
        page.add(workspaceGroup);

        const filesGroup = new Adw.PreferencesGroup({title: 'Files and privacy'});
        filesGroup.add(valueRow('Names by default',
            'Sift indexes file and folder names. Search inside files is opt-in and stores text from text, PDF and Office documents in the local cache.'));
        filesGroup.add(valueRow('What is skipped',
            'Hidden entries, symlinks, unreadable folders, other filesystems, generated folders, and secret filenames such as *.pem and *.key are skipped.'));
        filesGroup.add(valueRow('Stays on this computer',
            'Both indexes are stored locally and searches are not sent anywhere. The optional currency feature makes one fixed daily request for exchange rates; your query is never included.'));
        filesGroup.add(valueRow('Usage stays local',
            'App launch counts and repeated search choices are stored in ~/.local/state/sift/usage.json. Clear them under Search → Learning.'));
        page.add(filesGroup);

        const limitsGroup = new Adw.PreferencesGroup({
            title: 'Limits',
            description: 'What Sift does not do yet.',
        });
        limitsGroup.add(valueRow('Content index cap',
            'Each file is capped at 4 MB of text. The total index is bounded by the Light, Balanced or Deep preset under Files → Content search.'));
        limitsGroup.add(valueRow('Name index cap',
            'Sift stops adding names at the maximum set on the Files page (250,000 by default).'));
        page.add(limitsGroup);

        return page;
    }
}