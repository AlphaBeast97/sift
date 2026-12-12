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
            description: 'How the overlay looks over your desktop.',
        });
        addChoiceRow(glassGroup, settings, 'glass-mode', 'Glass mode',
            'Auto follows your system light/dark setting.',
            [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'],
                ['clear', 'Clear']]);
        addChoiceRow(glassGroup, settings, 'glass-style', 'Glass style',
            'Liquid bends the rim; Crystal sharpens it; Glow adds a halo; Flat has no blur.',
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
            description: 'Lower is denser; higher shows more desktop.',
        });
        const darkBrightnessRow = addIntRow(brightnessGroup, settings,
            'glass-brightness', 'Dark glass', {
                lower: 0,
                upper: 100,
                step: 5,
                subtitle: value => `${value}%`,
            });
        const lightBrightnessRow = addIntRow(brightnessGroup, settings,
            'glass-light-brightness', 'Light glass', {
                lower: 0,
                upper: 100,
                step: 5,
                subtitle: value => `${value}%`,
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

        window.add(appearance);

        const behavior = new Adw.PreferencesPage({
            title: 'Search',
            icon_name: 'edit-find-symbolic',
        });
        const openingGroup = new Adw.PreferencesGroup({
            title: 'Opening Sift',
            description: 'Choose what the Super key opens. Sift never changes GNOME\'s own shortcuts.',
        });
        const overviewRow = new Adw.SwitchRow({
            title: 'Disable the GNOME overview',
            subtitle: 'On: Super, Super+A and Super+Tab open Sift. Off: keep the GNOME overview.',
        });
        settings.bind('disable-overview', overviewRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        openingGroup.add(overviewRow);
        const fullscreenRow = new Adw.SwitchRow({
            title: 'Disable in fullscreen apps',
            subtitle: 'Ignore Sift shortcuts while an app is fullscreen.',
        });
        settings.bind('fullscreen-guard', fullscreenRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        openingGroup.add(fullscreenRow);
        addShortcutRow(openingGroup, window, settings, 'sift-search-shortcut',
            'Search', 'Open Sift search.');
        addShortcutRow(openingGroup, window, settings, 'sift-apps-shortcut',
            'App grid', 'Open the app grid.');
        addShortcutRow(openingGroup, window, settings, 'sift-workspaces-shortcut',
            'Workspace view', 'Open the workspace switcher.');
        behavior.add(openingGroup);

        const resultsGroup = new Adw.PreferencesGroup({
            title: 'Results',
            description: 'Panel size and extra result types.',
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
            subtitle: 'Include Settings panels like Displays and Wi-Fi in results.',
        });
        settings.bind('settings-search', settingsRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        resultsGroup.add(settingsRow);
        const currencyRow = new Adw.SwitchRow({
            title: 'Currency conversion',
            subtitle: 'Convert currencies in search. Rates are fetched once a day.',
        });
        settings.bind('currency-search', currencyRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        resultsGroup.add(currencyRow);
        const settleDimRow = new Adw.SwitchRow({
            title: 'Dim results while settling',
            subtitle: 'Gray out results until they settle after typing.',
        });
        settings.bind('results-settle-dim', settleDimRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        resultsGroup.add(settleDimRow);
        behavior.add(resultsGroup);

        const webGroup = new Adw.PreferencesGroup({
            title: 'Web',
            description: 'A web row below local results. Nothing is sent until you open it.',
        });
        const webRow = new Adw.SwitchRow({
            title: 'Search the web',
            subtitle: 'Offer a web search row, or open a typed address.',
        });
        settings.bind('web-search', webRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        webGroup.add(webRow);
        addBrowserRow(webGroup, settings);
        addEngineRow(webGroup, settings);
        behavior.add(webGroup);

        const commandsGroup = new Adw.PreferencesGroup({
            title: 'Commands',
            description: 'Type ! followed by a command in search to run it in a terminal.',
        });
        addTerminalRow(commandsGroup, settings);
        behavior.add(commandsGroup);

        const contentGroup = new Adw.PreferencesGroup({
            title: 'File contents',
            description: 'Search inside documents, not just file names.',
        });
        const contentRow = new Adw.SwitchRow({
            title: 'Search inside files',
            subtitle: 'Index text, PDF and Office documents in the background.',
        });
        settings.bind('content-search', contentRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        contentGroup.add(contentRow);
        const clearContentRow = valueRow('Clear content index',
            'Delete the content index and turn the setting off.');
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

        const gridGroup = new Adw.PreferencesGroup({
            title: 'App grid',
            description: 'How apps are drawn and ordered.',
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
            description: 'Pick a non-first result twice and it moves to the top for that query. Stays on this machine.',
        });
        const clearRow = valueRow('Clear learned ranking',
            'Forget usage counts and search choices.');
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
            description: 'Checked once a day and whenever this page opens. No usage data is sent.',
        });

        const autoRow = new Adw.SwitchRow({
            title: 'Check for updates automatically',
            subtitle: 'Notify me when a newer Sift is available.',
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
                    changes.label = 'You are up to date. The next release\'s changes will appear here.';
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

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
            description: 'Restore every setting to its default. This cannot be undone.',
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
        page.add(resetGroup);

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
            description: 'Live state from the search service.',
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
            description: 'Folders whose file and folder names are indexed.',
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
            description: 'Names like node_modules match anywhere. Paths like ~/Videos/raw match that folder only.',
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
            description: 'Applies when Search inside files is on (Search page). File names are always searchable.',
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
            'Comma-separated names or globs, like *.bak. Secret files are always skipped.'));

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
            'Use this if search results look stale.');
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
            description: 'Shortcuts work from any app and can be changed under Search → Opening Sift.',
        });
        addGuideShortcutRow(openGroup, settings, 'sift-search-shortcut',
            'Search', 'open search');
        addGuideShortcutRow(openGroup, settings, 'sift-apps-shortcut',
            'App grid', 'open the app grid');
        addGuideShortcutRow(openGroup, settings, 'sift-workspaces-shortcut',
            'Workspace view', 'open the workspace switcher');
        openGroup.add(valueRow('Fullscreen apps',
            'Sift stays closed while an app is fullscreen. Allow it under Search → Opening Sift.'));
        page.add(openGroup);

        const appearanceGroup = new Adw.PreferencesGroup({title: 'Appearance'});
        appearanceGroup.add(valueRow('Glass modes',
            'Auto follows light/dark. Dark and Light use the brightness sliders; Clear is a transparent veil.'));
        appearanceGroup.add(valueRow('Glass styles',
            'Liquid bends the backdrop at the rim, Crystal sharpens it, Glow adds a halo, and Flat skips the blur.'));
        page.add(appearanceGroup);

        const searchGroup = new Adw.PreferencesGroup({title: 'Search'});
        searchGroup.add(valueRow('Start typing',
            'Two characters or more. Matches app, file and folder names.'));
        searchGroup.add(valueRow('Search inside files',
            'Turn on Search → File contents, then type c TODO or in:TODO.'));
        searchGroup.add(valueRow('Move around',
            '↑/↓ or Tab to move. Page Up/Page Down jump. Home/End go to the first or last result.'));
        searchGroup.add(valueRow('Open a result',
            'Enter opens. Ctrl+Enter opens a new window or reveals the file. Ctrl+Space previews with Sushi if installed.'));
        searchGroup.add(valueRow('Calculator',
            'Try 2+2*3 or 15% of 80. Enter or Ctrl+C copies the result.'));
        searchGroup.add(valueRow('Currency conversion',
            'Try 10 USD to EUR. Daily rates; your query is never sent.'));
        searchGroup.add(valueRow('Dice roller',
            'Try roll 4d6 or roll d20. Enter or Ctrl+C copies the total.'));
        searchGroup.add(valueRow('Web results',
            'Turn on Search → Web. Type an address to open it, or a phrase for a web row.'));
        searchGroup.add(valueRow('Settings panels',
            'Turn on Search → Results. Type a panel name like display or wifi.'));
        page.add(searchGroup);

        const gridGroup = new Adw.PreferencesGroup({title: 'App grid'});
        gridGroup.add(valueRow('Navigate apps',
            'Arrow keys move. Page Up/Page Down change page. Home/End jump to the ends.'));
        gridGroup.add(valueRow('Type to search',
            'Start typing to jump back to search.'));
        gridGroup.add(valueRow('Open or manage an app',
            'Enter opens. Right-click for app actions.'));
        gridGroup.add(valueRow('Make folders',
            'Drag an app onto another to make a folder. Drag onto a folder to add; drag out to remove.'));
        gridGroup.add(valueRow('Rename and reorder',
            'Open a folder to rename it. Dragging to a new spot switches ordering to Custom.'));
        page.add(gridGroup);

        const workspaceGroup = new Adw.PreferencesGroup({title: 'Windows and workspaces'});
        workspaceGroup.add(valueRow('Workspace view',
            'Live cards for every workspace. ←/→ switch, ↑/↓ pick a window, typing filters, Enter opens. Esc clears the filter.'));
        workspaceGroup.add(valueRow('Move windows',
            'Drag a window onto a card to move it. Drop on an edge or gap for a new workspace.'));
        workspaceGroup.add(valueRow('Reorder and close',
            'Drag headers to reorder (Ctrl+←/→); Shift+←/→ moves the window. ✕ closes; empty workspaces disappear.'));
        workspaceGroup.add(valueRow('Scroll',
            'Shift+wheel pans the strip. A plain wheel over a card\'s window list scrolls that card.'));
        page.add(workspaceGroup);

        const filesGroup = new Adw.PreferencesGroup({title: 'Files and privacy'});
        filesGroup.add(valueRow('Indexed by default',
            'File and folder names. Hidden files, symlinks, secrets and generated folders are skipped.'));
        filesGroup.add(valueRow('Inside files (opt-in)',
            'Text, PDF and Office contents, indexed only on this computer. Clear it under Search → File contents.'));
        filesGroup.add(valueRow('Stays on this computer',
            'Searches are never sent anywhere. Usage counts stay in ~/.local/state/sift/usage.json.'));
        page.add(filesGroup);

        const limitsGroup = new Adw.PreferencesGroup({
            title: 'Limits',
            description: 'Hard caps on what gets indexed.',
        });
        limitsGroup.add(valueRow('Content index cap',
            '4 MB of text per file. Total size follows the preset under Files → Content search.'));
        limitsGroup.add(valueRow('Name index cap',
            '250,000 entries by default. Change it under Files → Limits and repair.'));
        page.add(limitsGroup);

        return page;
    }
}