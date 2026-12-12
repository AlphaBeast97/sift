// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GlassPanel} from './glass.js';
import {glassIsDark} from './lib/glassParams.js';
import {gridPanel, searchPanel, workspacePanel} from './lib/geometry.js';
import {resolveKey} from './lib/keys.js';
import {
    appRow,
    defaultSelection,
    fileRow,
    mergeRows,
    splitLearned,
} from './lib/merge.js';
import {LEARNED_THRESHOLD} from './lib/appScore.js';
import {isFullscreenWindow} from './lib/fullscreen.js';
import {metaMatches, SettingsSearch} from './lib/settingsSearch.js';
import {parseShellCommand, shellRow} from './lib/shellCommand.js';
import {MOVE, Spring} from './lib/spring.js';
import {webRow} from './lib/webSearch.js';
import {AppGrid} from './appGrid.js';
import {loadFileIcon, openFile, revealFile} from './files.js';
import {EaseDriver, SpringDriver} from './motion.js';
import {PasteKeyboard} from './paste.js';
import {ResultsView} from './results.js';
import {WorkspaceView} from './workspaceView.js';

const OPEN_FADE_MS = 120;
const CLOSE_FADE_MS = 120;
const CONTENT_OUT_MS = 80;
const CONTENT_IN_MS = 120;
const QUERY_DEBOUNCE_MS = 40;
const MIN_QUERY_LENGTH = 2;
const RESULTS_DIM_OPACITY = 150;
const RESULTS_DIM_MS = 90;
const RESULTS_SETTLE_MS = 180;
const FILE_QUERY_LIMIT = 20;
const PREWARM_DELAY_MS = 100;
const VIEW_WARM_MS = 300;
const GLASS_KEYS = new Set([
    'glass-brightness', 'glass-light-brightness', 'glass-mode',
    'glass-style', 'glass-radius', 'glass-blur', 'animations',
]);
const FOOTER_HINTS = {
    search: [
        ['↑↓', 'Navigate'],
        ['Enter', 'Open'],
        ['Ctrl+Space', 'Preview'],
        ['Esc', 'Close'],
    ],
    grid: [
        ['←→↑↓', 'Navigate'],
        ['Enter', 'Open'],
        ['Esc', 'Close'],
    ],
    workspace: [
        ['Type', 'Filter'],
        ['←→', 'Workspaces'],
        ['↑↓', 'Windows'],
        ['Enter', 'Open'],
        ['Esc', 'Close'],
    ],
};

export const SiftOverlay = GObject.registerClass({
    Signals: {
        'closed': {},
    },
}, class SiftOverlay extends St.Widget {
    _init({settings, apps = null, daemon = null, onActivate = null} = {}) {
        super._init({
            name: 'siftOverlay',
            reactive: true,
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._settings = settings;
        this._apps = apps;
        this._daemon = daemon;
        this._onActivate = onActivate;
        this._view = 'search';
        this._monitorIndex = 0;
        this._maxRows = settings.get_int('max-results');
        this._searchHeight = settings.get_int('search-height');
        this._grab = null;
        this._destroyed = false;
        this._state = 'closed';
        this._motionDone = true;
        this._openFade = false;
        this._revealPending = false;
        this._shownView = 'search';
        this._onSettled = null;
        this._geometryTravel = 0;
        this._viewToken = 0;
        this._ease = null;
        this._content = null;
        this._suspendGeometry = false;
        this._daemonCalc = null;
        this._daemonEmoji = [];
        this._daemonFiles = [];
        this._home = GLib.get_home_dir();
        this._browserName = this._resolveBrowser()?.get_name() ?? '';
        this._settingsSearch = new SettingsSearch();
        this._settingsRows = [];
        try {
            this._paste = new PasteKeyboard();
        } catch (error) {
            console.warn(`Sift: cannot paste into the focused window: ${error.message}`);
            this._paste = null;
        }
        this._serviceUnavailable = false;
        this._queryTimer = 0;
        this._queryGeneration = 0;
        this._queryBusy = false;
        this._latestQuery = null;
        this._resultsDimmed = false;
        this._settingsPending = 0;
        this._reindexTimer = 0;
        this._prewarmId = 0;
        this._prewarming = false;
        this._prewarmPainted = false;
        this._prewarmLaterId = 0;
        this._prewarmFrames = 0;
        this._prewarmPhase = 0;
        this._warmId = 0;
        this._warmLaterId = 0;
        this._afterClose = null;
        this._themeId = 0;

        this._syncTheme();
        this._themeId = St.Settings.get().connect('notify::color-scheme', () => {
            this._syncTheme();
            this.applySettings();
        });

        this._panel = new St.Widget({
            style_class: 'sift-panel',
            reactive: true,
            clip_to_allocation: true,
            layout_manager: new Clutter.FixedLayout(),
        });
        this.add_child(this._panel);

        this._glass = new GlassPanel({settings: this._settings});
        this._glass.attach(this._panel);

        this._content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._panel.add_child(this._content);

        const entryBar = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'sift-entry-bar',
            x_expand: true,
        });
        const searchIcon = new St.Icon({
            icon_name: 'edit-find-symbolic',
            icon_size: 20,
            style_class: 'sift-search-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._entry = new St.Entry({
            hint_text: 'Sift Search',
            style_class: 'sift-entry',
            x_expand: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._entry.accessible_name = 'Search';
        this._gridIcon = new St.Icon({
            icon_name: 'view-app-grid-symbolic',
            icon_size: 18,
        });
        this._gridButton = new St.Button({
            style_class: 'sift-grid-button',
            child: this._gridIcon,
            can_focus: false,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Show all applications',
        });
        this._gridButton.connect('clicked', () => this._toggleView());

        this._workspacesIcon = new St.Icon({
            icon_name: 'focus-windows-symbolic',
            icon_size: 18,
        });
        this._workspacesButton = new St.Button({
            style_class: 'sift-grid-button',
            child: this._workspacesIcon,
            can_focus: false,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Show workspaces',
        });
        this._workspacesButton.connect('clicked',
            () => this._toggleWorkspaces());

        entryBar.add_child(searchIcon);
        entryBar.add_child(this._entry);
        entryBar.add_child(this._gridButton);
        entryBar.add_child(this._workspacesButton);

        this._entry.clutter_text.connect('text-changed', () => this._onTextChanged());
        this._entry.connect('button-press-event', () => this._onEntryPress());

        this._results = new ResultsView({maxRows: this._maxRows});
        this._results.onActivate = (row, options) => this._activateRow(row, options);

        this._scroll = new St.ScrollView({
            style_class: 'sift-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            x_expand: true,
            y_expand: true,
        });
        this._scroll.set_child(this._results);

        this._empty = new St.Widget({
            style_class: 'sift-empty',
            x_expand: true,
            y_expand: true,
            layout_manager: new Clutter.BinLayout(),
            visible: false,
        });
        const emptyContent = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'sift-empty-content',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyTitle = new St.Label({
            style_class: 'sift-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
            text: 'Search apps, files, and calculations',
        });
        this._emptyHint = new St.Label({
            style_class: 'sift-empty-hint',
            x_align: Clutter.ActorAlign.CENTER,
            text: '↑↓ Navigate · Enter Open · Esc Close',
        });
        this._showAppsButton = new St.Button({
            style_class: 'sift-empty-button',
            label: 'Show all applications',
            x_align: Clutter.ActorAlign.CENTER,
            can_focus: false,
        });
        this._showAppsButton.connect('clicked', () => this.showApps());
        emptyContent.add_child(this._emptyTitle);
        emptyContent.add_child(this._emptyHint);
        emptyContent.add_child(this._showAppsButton);
        this._empty.add_child(emptyContent);

        this._gridView = new St.Widget({
            style_class: 'sift-grid-view',
            visible: false,
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._grid = new AppGrid({
            apps,
            iconSize: settings.get_int('grid-icon-size'),
            showLabels: settings.get_boolean('grid-labels'),
            order: settings.get_string('app-order'),
            settings,
            onActivate: (record, options) => this._activateRow(appRow(record), options),
            onClose: () => this.close(),
        });
        this._gridView.add_child(this._grid);

        this._workspaceView = new WorkspaceView({
            onActivateWorkspace: workspace =>
                this._activateWorkspace(workspace),
            onActivateWindow: window => this._activateWindow(window),
            onRebuilt: () => this._scheduleViewWarm(),
        });
        this._gridView.add_child(this._workspaceView);

        this._schedulePrewarm();

        const footer = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'sift-footer',
            x_expand: true,
        });
        this._footer = footer;
        this._footerHints = new St.BoxLayout({
            style_class: 'sift-footer-hints',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusLabel = new St.Label({
            style_class: 'sift-footer-hint',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._footerHintRows = new Map();
        footer.add_child(this._footerHints);
        footer.add_child(this._statusLabel);

        this._content.add_child(entryBar);
        this._content.add_child(this._scroll);
        this._content.add_child(this._empty);
        this._content.add_child(this._gridView);
        this._content.add_child(footer);

        this._springs = {
            x: new Spring(0, MOVE),
            y: new Spring(0, MOVE),
            width: new Spring(0, MOVE),
            height: new Spring(0, MOVE),
        };
        this._motion = new SpringDriver(this._panel, Object.values(this._springs),
            () => this._onMotionFrame());

        for (const hints of [FOOTER_HINTS.grid, FOOTER_HINTS.workspace,
            FOOTER_HINTS.search])
            this._setFooterHints(hints);
        this._syncFooter();
        Main.layoutManager.addChrome(this);

        this.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;

            const symbol = Clutter.keyval_name(event.get_key_symbol());
            return this.handleKey(symbol, event.get_state());
        });
        this.connect('button-press-event',
            (actor, event) => this._onButtonPress(actor, event));

        this._settingsId = settings.connect('changed::max-results', () => {
            this._maxRows = settings.get_int('max-results');
            if (this.visible && this._view === 'search')
                this.refreshApps();
        });
        this._gridLabelsId = settings.connect('changed::grid-labels', () => {
            this._grid?.setShowLabels(settings.get_boolean('grid-labels'));
        });
        this._gridIconSizeId = settings.connect('changed::grid-icon-size', () => {
            this._grid?.setIconSize(settings.get_int('grid-icon-size'));
        });
        this._orderId = settings.connect('changed::app-order', () => {
            this._grid?.setOrder(settings.get_string('app-order'));
            if (!this.visible)
                this._prewarmGrid();
        });
        this._searchHeightId = settings.connect('changed::search-height', () => {
            this._searchHeight = settings.get_int('search-height');
            if (this.visible && this._view === 'search')
                this._applyGeometry();
        });
        this._glassSettingsId = settings.connect('changed', (_settings, key) => {
            if (!GLASS_KEYS.has(key))
                return;
            if (key === 'glass-mode')
                this._syncTheme();
            this.applySettings();
        });
        this._webId = settings.connect('changed', (_settings, key) => {
            if (key === 'web-browser')
                this._browserName = this._resolveBrowser()?.get_name() ?? '';
            if (key === 'settings-search') {
                this._settingsRows = [];
                this.refreshApps();
                if (this._settings.get_boolean('settings-search'))
                    this._scheduleQuery();
            }
            if (key === 'web-search' || key === 'web-search-engine' ||
                key === 'web-browser')
                this.refreshApps();
        });
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            if (!this.visible)
                return;
            const view = this._view;
            this.close({immediate: true});
            this.open(view);
        });
    }

    get view() {
        return this._view;
    }

    get closing() {
        return this._state === 'closing';
    }

    get animating() {
        return this._state === 'opening' || this._state === 'closing' ||
            this._motion.running || this._openFade || this._ease?.running;
    }

    get entry() {
        return this._entry;
    }

    get appGrid() {
        return this._grid;
    }

    get workspaceView() {
        return this._workspaceView;
    }

    get glass() {
        return this._glass;
    }

    get scrollView() {
        return this._scroll;
    }

    get emptyVisible() {
        return this._empty.visible;
    }

    applySettings() {
        this._glass?.applySettings();
    }

    get rows() {
        return this._results.rows;
    }

    get maxRows() {
        return this._maxRows;
    }

    get selectedIndex() {
        return this._results.selectedIndex;
    }

    get rowCount() {
        return this._results.rowCount;
    }

    get footerText() {
        if (this._daemon?.unavailable || this._serviceUnavailable)
            return 'Search service unavailable';

        const text = this._entry.text.trim();
        if (text.startsWith('c ') || text.startsWith('in:')) {
            if (!this._settings.get_boolean('content-search'))
                return 'Search inside files is off';
            if (this._daemon?.status?.content === 'unavailable')
                return 'Content search unavailable';
        }

        const status = this._daemon?.status;
        if (status?.state === 'degraded' || status?.watcher === 'unavailable' ||
            status?.watcher === 'partial')
            return 'Search index degraded';
        if (status?.truncated)
            return 'Search index truncated';
        if (status?.content === 'indexing')
            return 'Indexing file contents…';
        if (status?.state === 'indexing' || status?.state === 'starting')
            return 'Indexing files…';
        return '';
    }

    setRows(rows) {
        this._results.setRows(rows);
    }

    _resolveBrowser() {
        const id = this._settings.get_string('web-browser');
        if (id) {
            const apps = Gio.AppInfo.get_all_for_type('x-scheme-handler/https');
            const app = apps.find(candidate => candidate.get_id() === id);
            if (app)
                return app;
        }
        return Gio.AppInfo.get_default_for_uri_scheme('https');
    }

    refreshApps() {
        if (this._view !== 'search')
            return;

        this._results.setMaxRows(this._maxRows);
        const previous = this._results.selectedRow?.key ?? null;
        const previousIndex = this._results.selectedIndex;
        const settingsEnabled = this._settings.get_boolean('settings-search');
        const counts = new Map();
        if (settingsEnabled) {
            for (const row of this._settingsRows)
                counts.set(row.key, this._apps?.settingCount(row.key) ?? 0);
        }
        const settingsCount = row => counts.get(row.key) ?? 0;
        // A weak "work" match in "Network" must not push out a file or folder
        // with that exact name. Learned panels always stay.
        const queryText = this._entry.text.trim();
        const exactFile = this._daemonFiles.some(file =>
            file.name?.toLocaleLowerCase() === queryText.toLocaleLowerCase());
        const settings = settingsEnabled
            ? [...this._settingsRows]
                .filter(row => !exactFile ||
                    settingsCount(row) >= LEARNED_THRESHOLD ||
                    metaMatches({name: row.title, description: row.subtitle},
                        queryText))
                .sort((a, b) => settingsCount(b) - settingsCount(a))
                .slice(0, exactFile ? 1 : 2)
            : [];
        const promoted = settings
            .filter(row => settingsCount(row) >= LEARNED_THRESHOLD);
        const records = this._apps
            ? this._apps.search(this._entry.text, Math.min(4, this._maxRows))
            : [];
        const fileRows = this._daemonFiles
            .map(file => fileRow(file, this._home))
            .filter(Boolean);
        const learned = splitLearned(fileRows,
            this._apps?.learned(this._entry.text) ?? null, LEARNED_THRESHOLD);
        const rows = mergeRows({
            shell: shellRow(this._entry.text,
                this._settings.get_string('shell-terminal'),
                name => GLib.find_program_in_path(name),
                this._settings.get_boolean('shell-keep-open')),
            emoji: this._daemonEmoji,
            calc: this._daemonCalc,
            promoted: learned.promoted,
            apps: [...promoted, ...records.map(appRow)],
            settings: settings.filter(row =>
                settingsCount(row) < LEARNED_THRESHOLD),
            files: learned.rest,
            web: this._settings.get_boolean('web-search')
                ? webRow(this._entry.text,
                    this._settings.get_string('web-search-engine'),
                    this._browserName)
                : null,
        }, this._maxRows);

        this._results.setRows(rows);
        this._results.select(
            defaultSelection(rows, previous, previousIndex, learned.promoted));
        this._syncEmptyState();

        if (this.visible && this._view === 'search')
            this._applyGeometry(true);

        for (let i = 0; i < this._results.rowCount; i++) {
            const row = this._results.rows[i];
            if (row?.kind !== 'file' && row?.kind !== 'dir')
                continue;
            const icon = this._results.iconAt(i);
            if (icon)
                loadFileIcon(row.path, icon);
        }
    }

    onAppsChanged() {
        this.refreshApps();
    }

    onAppsInstalled() {
        this.refreshApps();
        if (this.visible && this._view === 'grid') {
            this._grid?.refresh();
            return;
        }
        this._grid?.invalidate();
        if (!this.visible)
            this._prewarmGrid();
    }

    onDaemonChanged() {
        if (!this._daemon)
            return;

        if (!this._daemon.unavailable)
            this._serviceUnavailable = false;
        this._syncFooter();
    }

    _onEntryPress() {
        if (this._grid?.folderOpen)
            this._grid.closeFolder();
        return Clutter.EVENT_PROPAGATE;
    }

    _onButtonPress(_actor, event) {
        let source = event.get_source();
        if (source === null) {
            // Presses inside a scroll view (the folder's tile list) report
            // no source; hit-test so they are not mistaken for outside
            // clicks, which would close the folder.
            const [x, y] = event.get_coords();
            source = global.stage.get_actor_at_pos(
                Clutter.PickMode.REACTIVE, x, y);
        }
        if (this._grid?.folderOpen) {
            if (!this._grid.folderContains(source)) {
                this._grid.closeFolder();
                // A search click should also focus the entry; every other
                // outside press is swallowed so it cannot launch an app
                // behind the folder.
                if (source === this._entry ||
                    source === this._entry.clutter_text)
                    return Clutter.EVENT_PROPAGATE;
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        const [x, y] = event.get_coords();
        const [px, py] = this._panel.get_transformed_position();
        const [width, height] = this._panel.get_transformed_size();

        if (x < px || x >= px + width || y < py || y >= py + height) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onTextChanged() {
        if (this._state === 'closing' || this._state === 'closed')
            return;

        if (this._view === 'workspace') {
            this._workspaceView?.setFilter(this._entry.text);
            return;
        }

        this._queryGeneration++;
        this._cancelQueryTimer();
        this._daemonCalc = null;
        this._daemonEmoji = [];
        this._daemonFiles = [];
        this._settingsRows = [];
        this.refreshApps();
        this._results.select(0);
        this._scroll.vadjustment.value = 0;
        this._scheduleQuery();
    }

    _scheduleQuery() {
        if (this._view !== 'search')
            return;

        const text = this._entry.text.trim();
        if (text.length < MIN_QUERY_LENGTH) {
            this._maybeUndimResults(this._queryGeneration, true);
            return;
        }

        // '!command' queries are answered locally by the shell row.
        if (parseShellCommand(text) !== null) {
            this._maybeUndimResults(this._queryGeneration, true);
            return;
        }

        this._dimResults();
        const generation = this._queryGeneration;
        this._queryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, QUERY_DEBOUNCE_MS, () => {
            this._queryTimer = 0;
            if (this._settings.get_boolean('settings-search')) {
                this._settingsPending++;
                this._settingsSearch.search(text).then(rows => {
                    this._settingsPending =
                        Math.max(0, this._settingsPending - 1);
                    if (generation !== this._queryGeneration ||
                        !this._settings.get_boolean('settings-search')) {
                        this._maybeUndimResults(generation);
                        return;
                    }
                    this._settingsRows = rows;
                    this.refreshApps();
                    this._maybeUndimResults(generation);
                }).catch(error => {
                    this._settingsPending =
                        Math.max(0, this._settingsPending - 1);
                    logError(error, 'sift: settings search');
                    this._maybeUndimResults(generation);
                });
            }
            this._enqueueQuery(text, generation);
            return GLib.SOURCE_REMOVE;
        });
    }

    _enqueueQuery(text, generation) {
        if (!this._daemon) {
            this._maybeUndimResults(generation);
            return;
        }

        this._latestQuery = {text, generation};
        if (!this._queryBusy)
            this._sendQuery();
    }

    _sendQuery() {
        const query = this._latestQuery;
        if (!query)
            return;

        this._latestQuery = null;
        this._queryBusy = true;

        this._daemon.query(query.text, FILE_QUERY_LIMIT)
            .then(result => {
                if (query.generation !== this._queryGeneration)
                    return;
                this._serviceUnavailable = false;
                this._daemonCalc = result.calc;
                this._daemonEmoji = result.emoji;
                this._daemonFiles = result.files;
                this.refreshApps();
                this._syncFooter();
                this._maybeUndimResults(query.generation);
            })
            .catch(() => {
                if (query.generation !== this._queryGeneration)
                    return;
                this._serviceUnavailable = true;
                this._daemonCalc = null;
                this._daemonEmoji = [];
                this._daemonFiles = [];
                this.refreshApps();
                this._syncFooter();
                this._maybeUndimResults(query.generation);
            })
            .finally(() => {
                this._queryBusy = false;
                if (this._latestQuery && this._latestQuery.generation === this._queryGeneration)
                    this._sendQuery();
                else
                    this._latestQuery = null;
                this._maybeUndimResults(query.generation);
            });
    }

    _cancelQueryTimer() {
        if (!this._queryTimer)
            return;

        GLib.source_remove(this._queryTimer);
        this._queryTimer = 0;
    }

    // While a query is in flight the results are mid-reshuffle; dim them
    // so the swaps read as provisional, then fade back once settled.
    _dimResults() {
        if (!this._settings.get_boolean('results-settle-dim') ||
            !this._animationsEnabled())
            return;
        this._resultsDimmed = true;
        this._results.remove_all_transitions();
        this._results.ease({
            opacity: RESULTS_DIM_OPACITY,
            duration: RESULTS_DIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _maybeUndimResults(generation, force = false) {
        if (!this._resultsDimmed || generation !== this._queryGeneration)
            return;
        if (!force && (this._queryTimer || this._queryBusy ||
            this._latestQuery || this._settingsPending > 0))
            return;
        this._resultsDimmed = false;
        this._results.remove_all_transitions();
        if (this._animationsEnabled()) {
            this._results.ease({
                opacity: 255,
                duration: RESULTS_SETTLE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._results.opacity = 255;
        }
    }

    _resetResultsOpacity() {
        this._resultsDimmed = false;
        this._settingsPending = 0;
        this._results.remove_all_transitions();
        this._results.opacity = 255;
    }

    _syncFooter() {
        if (!this._statusLabel)
            return;

        const text = this.footerText;
        this._statusLabel.text = text;
        this._statusLabel.visible = text !== '';
    }

    // Builds and paints the app grid while the overlay is hidden, so the first
    // open does not pay for tile creation and shader setup in its animation.
    _schedulePrewarm() {
        if (this._prewarmId || this._destroyed)
            return;

        this._prewarmId = GLib.timeout_add(GLib.PRIORITY_LOW,
            PREWARM_DELAY_MS, () => {
                this._prewarmId = 0;
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;

                if (this.visible || this._state !== 'closed')
                    return GLib.SOURCE_REMOVE;

                this._prewarmGrid(true);
                return GLib.SOURCE_REMOVE;
            });
    }

    // The grid needs its final size before it can lay out hidden; without it
    // the first open repages every tile in the middle of the animation.
    _prewarmGrid(paint = false) {
        const rect = this._targetRect('grid');
        if (rect)
            this._sizeContent(rect.width, rect.height);
        this._grid?.prewarm(paint ? () => this._paintPrewarm() : null);
    }

    // A hidden grid is never allocated or painted, so its first real open
    // still builds theme nodes, icon textures and the glass shader. Paint a
    // few near-invisible frames while hidden to pay that cost up front.
    _paintPrewarm() {
        if (this._destroyed || this._prewarmPainted || this._prewarming ||
            this.visible || this._state !== 'closed')
            return;

        const gridRect = this._targetRect('grid');
        const workspaceRect = this._targetRect('workspace');
        if (!gridRect || !workspaceRect)
            return;

        this._prewarmPainted = true;
        this._prewarming = true;
        this._prewarmFrames = 0;
        this._prewarmPhase = 0;

        this._setPanelRectInstant(gridRect);
        this._gridView.visible = true;
        this._grid.visible = true;
        this._workspaceView.visible = false;
        this._grid.open();
        this._glass?.setRect(gridRect);
        this._glass?.open();
        this.reactive = false;
        this.opacity = 1;
        this.show();

        this._prewarmLaterId = global.compositor.get_laters().add(
            Meta.LaterType.BEFORE_REDRAW, () => {
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                if (++this._prewarmFrames < 2)
                    return GLib.SOURCE_CONTINUE;

                if (this._prewarmPhase === 0) {
                    // Paint the workspace at its own size, on top of the grid.
                    // The grid view has to stay visible: the workspace is its
                    // child, and a hidden parent paints neither view.
                    this._prewarmPhase = 1;
                    this._prewarmFrames = 0;
                    this._gridView.visible = true;
                    this._grid.visible = false;
                    this._workspaceView.visible = true;
                    this._setPanelRectInstant(workspaceRect);
                    this._workspaceView.prewarm();
                    return GLib.SOURCE_CONTINUE;
                }

                if (this._prewarmPhase === 1) {
                    // Leave the grid and glass at the size the first grid open
                    // uses, so that open is a no-op resize.
                    this._prewarmPhase = 2;
                    this._prewarmFrames = 0;
                    this._workspaceView.visible = false;
                    this._grid.visible = true;
                    this._gridView.visible = true;
                    this._setPanelRectInstant(gridRect);
                    return GLib.SOURCE_CONTINUE;
                }

                this._prewarmLaterId = 0;
                this._finishPrewarmPaint();
                return GLib.SOURCE_REMOVE;
            });
    }

    _finishPrewarmPaint() {
        if (this._prewarmLaterId) {
            global.compositor.get_laters().remove(this._prewarmLaterId);
            this._prewarmLaterId = 0;
        }
        if (!this._prewarming)
            return;

        this._prewarming = false;
        this.visible = false;
        this.opacity = 255;
        this.reactive = false;
        this._rect = null;
        this._grid?.close();
        this._workspaceView?.close();
        this._gridView.visible = false;
        this._workspaceView.visible = false;
    }

    _syncTheme() {
        const mode = this._settings.get_string('glass-mode');
        const dark = glassIsDark({
            mode,
            systemDark: St.Settings.get().color_scheme ===
                St.SystemColorScheme.PREFER_DARK,
        });
        for (const name of ['sift-dark', 'sift-light', 'sift-clear'])
            this.remove_style_class_name(name);
        if (mode === 'clear')
            this.add_style_class_name('sift-clear');
        else
            this.add_style_class_name(dark ? 'sift-dark' : 'sift-light');
    }

    _syncEmptyState() {
        const search = this.visible && this._view === 'search';
        const query = this._entry.text.trim();
        const empty = search && query !== '' && this._results.rowCount === 0;

        this._empty.visible = empty;
        this._scroll.visible = search && query !== '' && !empty;
        this._results.visible = search && query !== '' && !empty;
        this._footer.visible = !search || query !== '';

        if (empty)
            this._emptyTitle.text = 'No matches';
    }

    _scrollSelectionIntoView() {
        const index = this._results.selectedIndex;
        const row = index >= 0 ? this._results.rowActorAt(index) : null;
        if (!row)
            return;

        const adjustment = this._scroll.vadjustment;
        if (adjustment.page_size <= 0)
            return;

        const top = row.y;
        const bottom = top + row.height;
        if (top < adjustment.value)
            adjustment.value = top;
        else if (bottom > adjustment.value + adjustment.page_size)
            adjustment.value = bottom - adjustment.page_size;
    }

    setMaxRows(maxRows) {
        this._maxRows = maxRows;
        if (this._view === 'search')
            this._applyGeometry();
    }

    open(view = 'search') {
        if (this._destroyed || Main.sessionMode.currentMode !== 'user')
            return;

        if (this._prewarming)
            this._finishPrewarmPaint();

        if (!this.visible &&
            this._settings.get_boolean('fullscreen-guard') &&
            isFullscreenWindow(global.display.focus_window))
            return;

        if (this._state === 'closing') {
            this._reopen(view);
            return;
        }

        if (this.visible) {
            this._setView(view);
            this._entry.clutter_text.grab_key_focus();
            return;
        }

        this._monitorIndex = global.display.get_current_monitor();
        this._maxRows = this._settings.get_int('max-results');
        this._searchHeight = this._settings.get_int('search-height');
        this._state = 'opening';
        this._viewToken++;

        const target = this._targetRect(view);
        if (!target) {
            this._state = 'closed';
            return;
        }

        // The grid lays out once, at its target size, before it is shown.
        this._content.remove_all_transitions();
        this._sizeContent(target.width, target.height);
        this._content.set_position(0, 0);
        this._setViewState(view);
        this._applyGeometry(false);

        const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.OVERVIEW});
        if (!grab) {
            this._state = 'closed';
            return;
        }

        this._grab = grab;
        this.reactive = true;
        this._syncFullscreen();
        this.show();
        this.refreshApps();
        this._glass?.applySettings();

        this._sizeContent(target.width, target.height);
        this._content.set_position(0, 0);
        this._content.opacity = 255;

        if (!this._animationsEnabled()) {
            this.opacity = 255;
            this._panel.set_position(target.x, target.y);
            this._panel.set_size(target.width, target.height);
            this._glass?.setRect(target);
            this._glass?.open();
            this._seedSprings(target);
            this._state = 'open';
        } else {
            this._panel.set_position(target.x, target.y + 12);
            this.opacity = 0;
            this._seedSprings({...target, y: target.y + 12});
            this._glass?.setRect(this._panelRect());
            this._glass?.open();
            this._openFade = true;

            // The stage allocates a freshly shown actor on its first paint, so
            // warming here would be undone. Paint one invisible frame first,
            // then allocate the hidden views before the spring starts; their
            // first reveal otherwise costs a full layout mid-switch.
            let frames = 0;
            this._warmLaterId = global.compositor.get_laters().add(
                Meta.LaterType.BEFORE_REDRAW, () => {
                    if (++frames < 2)
                        return GLib.SOURCE_CONTINUE;
                    this._warmLaterId = 0;
                    if (this._state !== 'opening')
                        return GLib.SOURCE_REMOVE;

                    this._warmViewsNow();
                    this.ease({
                        opacity: 255,
                        duration: OPEN_FADE_MS,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        onComplete: () => {
                            this._openFade = false;
                            this._finishOpening();
                        },
                    });
                    this._springTo(target);
                    return GLib.SOURCE_REMOVE;
                });
        }

        this._entry.clutter_text.grab_key_focus();
        this._daemon?.ensureFresh();
        this._syncFooter();
    }

    close({immediate = false, then = null} = {}) {
        if (this._destroyed || this._state === 'closed' ||
            this._state === 'closing')
            return;

        this._state = 'closing';
        this._afterClose = then;
        if (this._warmLaterId) {
            global.compositor.get_laters().remove(this._warmLaterId);
            this._warmLaterId = 0;
        }
        this._motion.stop();
        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            Main.popModal(grab);
        }

        this.reactive = false;
        this._queryGeneration++;
        this._cancelQueryTimer();
        this._latestQuery = null;
        this._daemonCalc = null;
        this._daemonEmoji = [];
        this._daemonFiles = [];

        if (immediate || !this._animationsEnabled()) {
            this._finishClose();
            return;
        }

        this._ease?.destroy();
        const start = this._panelRect();
        const startY = start.y;
        const endY = this._rect.y + 8;
        const startOpacity = this.opacity;
        this._ease = new EaseDriver(this._panel, CLOSE_FADE_MS, progress => {
            const y = startY + (endY - startY) * progress;
            this._panel.set_position(this._panel.x, y);
            this._glass?.setRect({...start, y});
            this.opacity = Math.round(startOpacity * (1 - progress));
        }, () => this._finishClose());
        this._ease.start();
    }

    _finishClose() {
        this._ease?.destroy();
        this._ease = null;
        this._motion.stop();
        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            Main.popModal(grab);
        }
        this.reactive = false;
        this.remove_all_transitions();
        this._content.remove_all_transitions();
        this._openFade = false;
        this._revealPending = false;
        this._viewToken++;
        this._state = 'closed';
        if (this._warmId) {
            GLib.source_remove(this._warmId);
            this._warmId = 0;
        }
        if (this._warmLaterId) {
            global.compositor.get_laters().remove(this._warmLaterId);
            this._warmLaterId = 0;
        }
        this.visible = false;
        this._glass?.close();
        this._grid?.close();
        this._workspaceView?.close();
        this._entry.text = '';
        this._results.setRows([]);
        this._resetResultsOpacity();
        this._syncEmptyState();
        this._syncFooter();
        this._content.opacity = 255;
        this.opacity = 255;
        this._rect = null;

        const after = this._afterClose;
        this._afterClose = null;
        this.emit('closed');
        after?.();
    }

    _reopen(view) {
        this._afterClose = null;
        const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.OVERVIEW});
        if (!grab) {
            this._finishClose();
            return;
        }

        this._grab = grab;
        this.reactive = true;
        this._ease?.destroy();
        this._ease = null;
        this.remove_all_transitions();
        this._viewToken++;
        this._state = 'opening';
        this._motionDone = false;
        this._revealPending = false;

        const target = this._targetRect(view);
        if (!target) {
            this._finishClose();
            return;
        }

        this._content.remove_all_transitions();
        this._sizeContent(target.width, target.height);
        this._content.set_position(0, 0);
        this._suspendGeometry = true;
        this._setViewState(view);
        this._suspendGeometry = false;
        this._rect = target;
        this._content.opacity = 255;

        this._seedSprings(this._panelRect());
        this._springTo(target);

        this._openFade = true;
        this.ease({
            opacity: 255,
            duration: OPEN_FADE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this._openFade = false;
                this._finishOpening();
            },
        });

        this._entry.clutter_text.grab_key_focus();
    }

    hide() {
        this.close();
    }

    toggle() {
        if (this._state === 'closing')
            this.open('search');
        else if (this.visible)
            this.close();
        else
            this.open('search');
    }

    showApps() {
        if (this._state === 'closing') {
            this.open('grid');
            return;
        }

        if (this.visible)
            this._setView('grid');
        else
            this.open('grid');
    }

    focusSearch() {
        if (this._state === 'closing' || !this.visible)
            this.open('search');
        else
            this._setView('search');

        this._entry.clutter_text.grab_key_focus();
    }

    handleKey(symbol, state = 0, preedit) {
        if (this._destroyed || this._state === 'closing' ||
            this._state === 'closed')
            return Clutter.EVENT_PROPAGATE;

        const composing = preedit ?? this._entry.clutter_text.has_preedit();
        if (composing)
            return Clutter.EVENT_PROPAGATE;

        // A folder rename entry owns typing and Enter; Escape cancels it.
        if (this._view === 'grid' && this._grid?.renaming) {
            if (symbol === 'Escape') {
                this._grid.cancelRename();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
        const action = resolveKey(symbol, {
            ctrl,
            shift,
            view: this._view,
            selectedKind: this._results.selectedRow?.kind ?? null,
        });

        if (!action)
            return Clutter.EVENT_PROPAGATE;

        // In the workspace view, Escape clears the window filter first.
        if (action === 'close' && this._view === 'workspace' &&
            this._entry.text !== '') {
            this._entry.text = '';
            return Clutter.EVENT_STOP;
        }

        // Escape backs out of an open folder before closing the grid.
        if (action === 'close' && this._view === 'grid' &&
            this._grid?.closeFolder())
            return Clutter.EVENT_STOP;

        if (action === 'search-type') {
            this._setView('search');
            return Clutter.EVENT_PROPAGATE;
        }

        // In search the entry owns left/right for caret movement.
        if (this._view === 'search' && (action === 'left' || action === 'right'))
            return Clutter.EVENT_PROPAGATE;

        this._perform(action, ctrl);
        return Clutter.EVENT_STOP;
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._state = 'closed';
        this._afterClose = null;
        this._paste?.destroy();
        this._paste = null;
        this._motion?.destroy();
        this._ease?.destroy();
        this._ease = null;
        this._queryGeneration++;
        this._cancelQueryTimer();
        if (this._reindexTimer) {
            GLib.source_remove(this._reindexTimer);
            this._reindexTimer = 0;
        }
        if (this._prewarmId) {
            GLib.source_remove(this._prewarmId);
            this._prewarmId = 0;
        }
        if (this._warmId) {
            GLib.source_remove(this._warmId);
            this._warmId = 0;
        }
        if (this._warmLaterId) {
            global.compositor.get_laters().remove(this._warmLaterId);
            this._warmLaterId = 0;
        }
        if (this._prewarmLaterId) {
            global.compositor.get_laters().remove(this._prewarmLaterId);
            this._prewarmLaterId = 0;
        }
        this._prewarming = false;

        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            Main.popModal(grab);
        }

        if (this._settingsId) {
            this._settings.disconnect(this._settingsId);
            this._settingsId = 0;
        }
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        if (this._gridLabelsId) {
            this._settings.disconnect(this._gridLabelsId);
            this._gridLabelsId = 0;
        }
        if (this._gridIconSizeId) {
            this._settings.disconnect(this._gridIconSizeId);
            this._gridIconSizeId = 0;
        }
        if (this._orderId) {
            this._settings.disconnect(this._orderId);
            this._orderId = 0;
        }
        if (this._searchHeightId) {
            this._settings.disconnect(this._searchHeightId);
            this._searchHeightId = 0;
        }
        if (this._glassSettingsId) {
            this._settings.disconnect(this._glassSettingsId);
            this._glassSettingsId = 0;
        }
        if (this._webId) {
            this._settings.disconnect(this._webId);
            this._webId = 0;
        }
        if (this._themeId) {
            St.Settings.get().disconnect(this._themeId);
            this._themeId = 0;
        }

        this._grid?.destroy();
        this._grid = null;
        this._workspaceView?.destroy();
        this._workspaceView = null;
        this._glass?.destroy();
        this._glass = null;
        Main.layoutManager.removeChrome(this);
        super.destroy();
    }

    _perform(action, ctrl) {
        switch (action) {
            case 'close':
                this.close();
                break;
            case 'activate':
                this._results.activateSelected({newWindow: false});
                break;
            case 'activate-new':
                this._results.activateSelected({newWindow: true});
                break;
            case 'copy':
                this._copySelected();
                break;
            case 'preview':
                this._previewSelected();
                break;
            case 'next':
            case 'down':
                this._results.move(1);
                this._scrollSelectionIntoView();
                break;
            case 'prev':
            case 'up':
                this._results.move(-1);
                this._scrollSelectionIntoView();
                break;
            case 'page-next':
                this._results.page(1);
                this._scrollSelectionIntoView();
                break;
            case 'page-prev':
                this._results.page(-1);
                this._scrollSelectionIntoView();
                break;
            case 'first':
                this._results.select(0);
                this._scrollSelectionIntoView();
                break;
            case 'last':
                this._results.select(this._results.rowCount - 1);
                this._scrollSelectionIntoView();
                break;
            default:
                this._dispatchView(action, ctrl);
                break;
        }
    }

    _dispatchView(action, ctrl) {
        if (action.startsWith('workspace-'))
            this._dispatchWorkspace(action);
        else
            this._dispatchGrid(action, ctrl);
    }

    _dispatchWorkspace(action) {
        const view = this._workspaceView;
        if (!view)
            return;

        switch (action) {
            case 'workspace-left':
                view.moveSelection(-1);
                break;
            case 'workspace-right':
                view.moveSelection(1);
                break;
            case 'workspace-up':
                view.selectWindow(-1);
                break;
            case 'workspace-down':
                view.selectWindow(1);
                break;
            case 'workspace-move-left':
                view.moveSelectedWorkspace(-1);
                break;
            case 'workspace-move-right':
                view.moveSelectedWorkspace(1);
                break;
            case 'workspace-window-left':
                view.moveSelectedWindow(-1);
                break;
            case 'workspace-window-right':
                view.moveSelectedWindow(1);
                break;
            case 'workspace-first':
                view.select(0);
                break;
            case 'workspace-last':
                view.select(view.cardRecords.length - 1);
                break;
            case 'workspace-activate':
                view.activateSelected();
                break;
        }
    }

    _activateWorkspace(workspace) {
        this.close({then: () => workspace.activate(global.get_current_time())});
    }

    _activateWindow(window) {
        this.close({then: () =>
            Main.activateWindow(window, global.get_current_time())});
    }

    _dispatchGrid(action, ctrl) {
        const grid = this._grid;
        if (!grid)
            return;

        switch (action) {
            case 'grid-left':
                grid.moveSelection(-1, 0);
                break;
            case 'grid-right':
                grid.moveSelection(1, 0);
                break;
            case 'grid-up':
                grid.moveSelection(0, -1);
                break;
            case 'grid-down':
                grid.moveSelection(0, 1);
                break;
            case 'grid-page-prev':
                grid.page(-1);
                break;
            case 'grid-page-next':
                grid.page(1);
                break;
            case 'grid-first':
                grid.select(0);
                break;
            case 'grid-last':
                grid.select(grid.itemCount - 1);
                break;
            case 'grid-activate':
                grid.activateSelected({newWindow: ctrl});
                break;
        }
    }

    _copySelected() {
        const result = this._results.selectedRow?.result;
        if (result == null)
            return;

        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(result));
    }

    _previewSelected() {
        const row = this._results.selectedRow;
        if (row?.kind !== 'file' ||
            !Gio.File.new_for_path(row.path).query_exists(null))
            return;

        const uri = Gio.File.new_for_path(row.path).get_uri();
        this.close({then: () => this._showPreview(uri)});
    }

    _showPreview(uri) {
        // Sushi owns the preview window and its own navigation. It is
        // optional, so a missing service just means no preview.
        Gio.DBus.session?.call(
            'org.gnome.NautilusPreviewer',
            '/org/gnome/NautilusPreviewer',
            'org.gnome.NautilusPreviewer2',
            'ShowFile',
            new GLib.Variant('(ssbs)', [uri, '', true, '']),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch {
                    // No Sushi, no preview.
                }
            });
    }

    _activateRow(row, {newWindow = false} = {}) {
        if (row.kind === 'shell' && !row.command)
            return;

        if (row.kind === 'file' || row.kind === 'dir') {
            if (!Gio.File.new_for_path(row.path).query_exists(null)) {
                this._daemonFiles = this._daemonFiles
                    .filter(file => file.path !== row.path);
                this.refreshApps();
                this._scheduleReindex();
                return;
            }
        }

        // Launch after the fade: a window that takes focus or covers the
        // screen must not cut the close animation short.
        if (row.kind === 'app' && row.app) {
            const id = row.app.get_id();
            this._apps?.recordLaunch(id);
            if (this._settings.get_string('app-order') !== 'az')
                this._grid?.invalidate();
            if (this._view === 'search') {
                const index = this._results.rows.indexOf(row);
                if (index > 0)
                    this._apps?.recordSelection(this._entry.text, id);
            }
        }

        if (row.kind === 'setting' && this._view === 'search') {
            const index = this._results.rows.indexOf(row);
            if (index > 0)
                this._apps?.recordSelection(this._entry.text, row.key);
            this._apps?.recordLaunch(row.key);
        }

        if ((row.kind === 'file' || row.kind === 'dir') &&
            this._view === 'search') {
            const index = this._results.rows.indexOf(row);
            if (index > 0)
                this._apps?.recordSelection(this._entry.text, row.key);
        }

        const activate = () => {
            if (row.kind === 'app' && row.app) {
                if (newWindow && row.app.can_open_new_window())
                    row.app.open_new_window(-1);
                else
                    row.app.activate();
            } else if (row.kind === 'file' || row.kind === 'dir') {
                if (newWindow)
                    revealFile(row.path);
                else
                    openFile(row.path);
            } else if (row.kind === 'calc' || row.kind === 'emoji') {
                St.Clipboard.get_default().set_text(
                    St.ClipboardType.CLIPBOARD, String(row.result));
                this._paste?.paste();
            } else if (row.kind === 'web') {
                try {
                    const browser = this._resolveBrowser();
                    if (browser)
                        browser.launch_uris([row.uri], null);
                    else
                        Gio.AppInfo.launch_default_for_uri(row.uri, null);
                } catch (error) {
                    console.error(`Sift: cannot open ${row.uri}: ${error.message}`);
                }
            } else if (row.kind === 'setting') {
                this._settingsSearch.activate(row, global.get_current_time());
            } else if (row.kind === 'shell' && row.argv) {
                try {
                    GLib.spawn_async(null, row.argv, null, 0, null);
                } catch (error) {
                    console.error(`Sift: cannot run in a terminal: ${error.message}`);
                }
            }

            this._onActivate?.(row, {newWindow});
        };

        this.close({then: activate});
    }

    _scheduleReindex() {
        if (this._reindexTimer)
            return;

        this._reindexTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._reindexTimer = 0;
            this._daemon?.reindex();
            return GLib.SOURCE_REMOVE;
        });
    }

    _toggleView() {
        this._grid?.closeFolder();
        this._setView(this._view === 'grid' ? 'search' : 'grid');
        this._entry.clutter_text.grab_key_focus();
    }

    _toggleWorkspaces() {
        this._grid?.closeFolder();
        this._setView(this._view === 'workspace' ? 'search' : 'workspace');
        this._entry.clutter_text.grab_key_focus();
    }

    _setView(view) {
        const next = view === 'grid' || view === 'workspace' ? view : 'search';
        if (next === this._view) {
            this._entry.clutter_text.grab_key_focus();
            return;
        }

        // Toggled back before the outgoing content faded: stay on the view
        // that is still on screen instead of flashing it out and in again.
        if (next === this._shownView) {
            this._content.remove_all_transitions();
            this._content.opacity = 255;
            this._revealPending = false;
            this._entry.text = '';
            this._view = next;
            const target = this._targetRect(next);
            if (target) {
                this._rect = target;
                this._springTo(target);
            }
            this._entry.clutter_text.grab_key_focus();
            return;
        }

        this._content.remove_all_transitions();
        this._viewToken++;

        if (!this.visible || !this._animationsEnabled() ||
            (this._state !== 'open' && this._state !== 'opening')) {
            this._revealPending = false;
            this._content.opacity = 255;
            this._setViewState(next);
            this._applyGeometry(false);
            this._finishOpening();
            return;
        }

        const token = this._viewToken;
        const target = this._targetRect(next);
        if (!target)
            return;

        // Leaving the grid: install the search view now so results are visible
        // while the panel springs, instead of after a content fade.
        if (next === 'search') {
            this._entry.text = '';
            this._view = next;
            this._rect = target;
            this._revealPending = false;
            this._content.remove_all_transitions();
            this._content.opacity = 255;
            this._content.set_position(0, 0);
            this._sizeContent(target.width, target.height);
            this._setViewState(next);
            this._springTo(target);
            this._finishOpening();
            return;
        }

        this._view = next;
        this._rect = target;
        this._revealPending = false;
        this._springTo(target);

        this._content.ease({
            opacity: 0,
            duration: CONTENT_OUT_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (token !== this._viewToken ||
                    (this._state !== 'open' && this._state !== 'opening'))
                    return;

                // The outgoing content is hidden by opacity 0; resize while it
                // is invisible so the incoming grid lays out once at its target.
                this._sizeContent(target.width, target.height);
                this._content.set_position(0, 0);
                this._setViewState(next);
                this._content.opacity = 0;
                this._revealPending = true;

                if (this._allSettled() ||
                    this._travelLeft() <=
                        Math.max(1, this._geometryTravel * 0.2))
                    this._reveal(token);
            },
        });
    }

    _setViewState(view) {
        this._view = view === 'grid' || view === 'workspace' ? view : 'search';
        this._shownView = this._view;

        const grid = this._view === 'grid';
        const workspace = this._view === 'workspace';
        this._gridView.visible = grid || workspace;
        this._grid.visible = grid;
        this._workspaceView.visible = workspace;
        this._gridIcon.icon_name = grid
            ? 'edit-find-symbolic' : 'view-app-grid-symbolic';
        this._gridButton.accessible_name = grid
            ? 'Show search' : 'Show all applications';
        this._workspacesIcon.icon_name = workspace
            ? 'edit-find-symbolic' : 'focus-windows-symbolic';
        this._workspacesButton.accessible_name = workspace
            ? 'Show search' : 'Show workspaces';
        this._entry.hint_text = workspace ? 'Filter windows' : 'Sift Search';
        this._entry.accessible_name = workspace ? 'Filter windows' : 'Search';

        if (grid) {
            this._entry.text = '';
            this._grid.open();
        } else {
            this._grid.close();
        }

        if (workspace) {
            this._entry.text = '';
            this._workspaceView.open();
        } else {
            this._workspaceView.close();
        }

        if (!grid && !workspace)
            this.refreshApps();

        this._setFooterHints(grid
            ? FOOTER_HINTS.grid
            : workspace ? FOOTER_HINTS.workspace : FOOTER_HINTS.search);
        this._syncEmptyState();
        this._syncFooter();
        this._scheduleViewWarm();
    }

    _setFooterHints(hints) {
        let rows = this._footerHintRows.get(hints);
        if (!rows) {
            rows = [];
            for (const [key, action] of hints) {
                const item = new St.BoxLayout({
                    style_class: 'sift-footer-item',
                    y_align: Clutter.ActorAlign.CENTER,
                });
                item.add_child(new St.Label({
                    style_class: 'sift-footer-key',
                    text: key,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                item.add_child(new St.Label({
                    style_class: 'sift-footer-action',
                    text: action,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                rows.push(item);
                this._footerHints.add_child(item);
            }
            this._footerHintRows.set(hints, rows);
        }

        for (const [key, list] of this._footerHintRows) {
            for (const row of list)
                row.visible = key === hints;
        }
    }

    _targetRect(view = this._view) {
        const monitor = Main.layoutManager.monitors[this._monitorIndex] ??
            Main.layoutManager.primaryMonitor;
        if (!monitor)
            return null;

        const panelBox = Main.layoutManager.panelBox;
        const topBarBottom = panelBox ? panelBox.y + panelBox.height : monitor.y;

        if (view === 'workspace')
            return workspacePanel(monitor, topBarBottom);
        if (view === 'grid')
            return gridPanel(monitor, topBarBottom);

        const compact = this._entry.text.trim() === '';
        return searchPanel(monitor, topBarBottom, this._searchHeight, compact);
    }

    _applyGeometry(animate = false) {
        if (this._suspendGeometry)
            return;

        const rect = this._targetRect();
        if (!rect)
            return;

        if (this._rect && this._rect.x === rect.x && this._rect.y === rect.y &&
            this._rect.width === rect.width && this._rect.height === rect.height)
            return;

        if (!this.visible || !animate || !this._animationsEnabled() ||
            (this._state !== 'open' && this._state !== 'opening')) {
            this._setPanelRectInstant(rect);
            return;
        }

        const growing = rect.width >= this._content.width &&
            rect.height >= this._content.height;
        this._rect = rect;

        if (growing)
            this._sizeContent(rect.width, rect.height);

        this._springTo(rect, growing ? null : () => {
            this._sizeContent(rect.width, rect.height);
        });
    }

    _panelRect() {
        return {
            x: this._panel.x,
            y: this._panel.y,
            width: this._panel.width,
            height: this._panel.height,
        };
    }

    // The content and grid are sized from code, never from their children:
    // the icon grid is several pages wide and would otherwise push its
    // parents wider and taller while it builds. 92 = entry bar 60 + footer 32;
    // the grid is inset 8 px on the sides and bottom.
    _sizeContent(width, height) {
        this._content.set_size(width, height);

        const gridHeight = Math.max(0, height - 92);
        this._gridView.set_size(width, gridHeight);

        // Both views keep their own target size and are clipped by the grid
        // viewport. Resizing the hidden app grid to the search width reflows
        // every tile, and the switch that reveals it pays for that again.
        const viewSize = rect => ({
            width: Math.max(0, rect.width - 16),
            height: Math.max(0, rect.height - 92 - 8),
        });
        for (const [view, rect] of [
            [this._grid, this._targetRect('grid')],
            [this._workspaceView, this._targetRect('workspace')],
        ]) {
            if (!rect)
                continue;
            const size = viewSize(rect);
            view.set_position(8, 0);
            view.set_size(size.width, size.height);
            view.syncSize();
        }
    }

    _seedSprings(rect) {
        this._motion.stop();
        this._springs.x.reset(rect.x);
        this._springs.y.reset(rect.y);
        this._springs.width.reset(rect.width);
        this._springs.height.reset(rect.height);
        this._motionDone = true;
    }

    _springTo(rect, onSettled = null) {
        this._springs.x.setTarget(rect.x);
        this._springs.y.setTarget(rect.y);
        this._springs.width.setTarget(rect.width);
        this._springs.height.setTarget(rect.height);
        this._geometryTravel = Math.max(
            Math.abs(rect.x - this._springs.x.value),
            Math.abs(rect.y - this._springs.y.value),
            Math.abs(rect.width - this._springs.width.value),
            Math.abs(rect.height - this._springs.height.value));
        this._onSettled = onSettled;
        this._motionDone = false;
        this._motion.start();
    }

    _allSettled() {
        return Object.values(this._springs).every(spring => spring.settled);
    }

    _travelLeft() {
        return Math.max(
            Math.abs(this._springs.x.target - this._springs.x.value),
            Math.abs(this._springs.y.target - this._springs.y.value),
            Math.abs(this._springs.width.target - this._springs.width.value),
            Math.abs(this._springs.height.target - this._springs.height.value));
    }

    _onMotionFrame() {
        const rect = {
            x: this._springs.x.value,
            y: this._springs.y.value,
            width: Math.round(this._springs.width.value),
            height: Math.round(this._springs.height.value),
        };
        this._panel.set_position(rect.x, rect.y);
        this._panel.set_size(rect.width, rect.height);
        this._glass?.setRect(rect);

        if (this._revealPending &&
            this._travelLeft() <= Math.max(1, this._geometryTravel * 0.2))
            this._reveal(this._viewToken);

        if (!this._allSettled())
            return;

        this._panel.set_position(this._rect.x, this._rect.y);
        this._panel.set_size(this._rect.width, this._rect.height);
        this._glass?.setRect(this._rect);
        this._glass?.settle();
        this._motionDone = true;

        if (this._revealPending)
            this._reveal(this._viewToken);

        const settled = this._onSettled;
        this._onSettled = null;
        settled?.();
        this._finishOpening();
    }

    _reveal(token) {
        if (token !== this._viewToken || !this._revealPending)
            return;

        this._revealPending = false;
        this._content.remove_all_transitions();
        this._content.opacity = 0;
        this._content.ease({
            opacity: 255,
            duration: CONTENT_IN_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    _finishOpening() {
        if (this._state !== 'opening' || this._openFade || !this._motionDone)
            return;
        this._state = 'open';
        this._scheduleViewWarm();
    }

    // The first reveal of a hidden view costs a full allocation (~20 ms here)
    // and lands in the middle of a switch. Show each hidden view for one
    // hidden frame at idle so the next switch only pays for paint.
    _scheduleViewWarm() {
        if (this._warmId || this._destroyed)
            return;
        this._warmId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE,
            VIEW_WARM_MS, () => {
                this._warmId = 0;
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                if (!this.visible || this._state !== 'open' || this.animating) {
                    if (this.visible && this._state === 'open')
                        this._scheduleViewWarm();
                    return GLib.SOURCE_REMOVE;
                }

                this._warmViewsNow();
                return GLib.SOURCE_REMOVE;
            });
    }

    _warmViewsNow() {
        this._gridView.visible = true;
        this._warmView(this._grid);
        this._warmView(this._workspaceView);
        this._gridView.visible = this._view !== 'search';
    }

    _warmView(view) {
        if (!view || view.visible)
            return;
        view.opacity = 0;
        view.visible = true;
        view.visible = false;
        view.opacity = 255;
    }

    _setPanelRectInstant(rect) {
        if (this._rect && this._rect.x === rect.x && this._rect.y === rect.y &&
            this._rect.width === rect.width && this._rect.height === rect.height)
            return;

        this._rect = rect;
        this._panel.set_position(rect.x, rect.y);
        this._panel.set_size(rect.width, rect.height);
        this._content.remove_all_transitions();
        this._revealPending = false;
        this._content.set_position(0, 0);
        this._sizeContent(rect.width, rect.height);
        this._seedSprings(rect);
        this._glass?.setRect(rect);
        this._glass?.settle();
    }

    _syncFullscreen() {
        this.set_position(0, 0);
        this.set_size(global.screen_width, global.screen_height);
    }

    _animationsEnabled() {
        return this._settings.get_boolean('animations') &&
            St.Settings.get().enable_animations;
    }
});
