// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PageIndicators from 'resource:///org/gnome/shell/ui/pageIndicators.js';

import {FolderTile} from './folderTile.js';
import {
    addToFolder,
    appKey,
    createFolder,
    folderKey,
    normalizeGridLayout,
    orderGridItems,
    parseGridLayout,
    removeFromFolder,
    renameFolder,
    reorderFolderApp,
} from './lib/gridModel.js';
import {gridLayout, moveSelection, pageSelection} from './lib/gridMath.js';

const CHUNK_SIZE = 4;
const SCROLL_TIMEOUT = 150;
const SPACING = 8;
const INDICATOR_HEIGHT = 28;
const FOLDER_HEADER_HEIGHT = 40;

export const AppGrid = GObject.registerClass(
    class AppGrid extends St.BoxLayout {
        _init({apps = null, iconSize = 96, showLabels = true, order = 'az',
            settings = null, onActivate = null, onClose = null} = {}) {
            super._init({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'sift-app-grid',
                x_expand: true,
                y_expand: true,
                layout_manager: new Clutter.FixedLayout(),
            });

            this._apps = apps;
            this._settings = settings;
            this._onActivate = onActivate;
            this._onClose = onClose;
            this._iconSize = iconSize;
            this._showLabels = showLabels;
            this._order = order;
            this._gridLayout = parseGridLayout(
                settings?.get_string('app-grid-layout') ?? '{}');
            this._settingsLayoutId = settings?.connect(
                'changed::app-grid-layout', () => {
                    const text = settings.get_string('app-grid-layout');
                    if (text === JSON.stringify(this._gridLayout))
                        return;
                    this._gridLayout = parseGridLayout(text);
                    if (this._folderId && !this._gridLayout.folders.some(
                        folder => folder.id === this._folderId))
                        this.cancelRename();
                    this._reloadItems();
                });
            this._folderId = null;
            this._renaming = false;
            this._dragItem = null;
            this._dragTile = null;
            this._dragMonitor = null;
            this._syncLabelStyle();
            this._records = [];
            this._tiles = [];
            this._selected = 0;
            this._columns = 6;
            this._rows = 4;
            this._dirty = true;
            this._needsBuild = false;
            this._buildIndex = 0;
            this._chunkId = 0;
            this._prewarmDone = null;
            this._mapId = 0;
            this._layoutId = 0;
            this._scrollTimeoutId = 0;
            this._destroyed = false;

            const padding = new Clutter.Margin({
                left: 24,
                right: 24,
                top: 24,
                bottom: 24,
            });
            this._grid = new IconGrid.IconGrid({
                allow_incomplete_pages: true,
                page_padding: padding,
                column_spacing: SPACING,
                row_spacing: SPACING,
            });
            this._grid.setGridModes([{rows: this._rows, columns: this._columns}]);
            this._grid.layout_manager.fixed_icon_size = iconSize;
            this._grid.layout_manager.columns_per_page = this._columns;
            this._grid.layout_manager.rows_per_page = this._rows;

            this._header = new St.BoxLayout({
                style_class: 'sift-folder-header',
                visible: false,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._backButton = new St.Button({
                style_class: 'sift-folder-back',
                can_focus: false,
                child: new St.Label({text: '‹ All apps'}),
                accessible_name: 'All apps',
            });
            this._backButton.connect('clicked', () => this.closeFolder());
            this._title = new St.Label({
                style_class: 'sift-folder-title',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._renameButton = new St.Button({
                style_class: 'sift-folder-rename',
                can_focus: false,
                child: new St.Icon({
                    icon_name: 'document-edit-symbolic',
                    icon_size: 14,
                }),
                accessible_name: 'Rename folder',
            });
            this._renameButton.connect('clicked', () => this._beginRename());
            this._renameEntry = new St.Entry({
                style_class: 'sift-folder-rename-entry',
                visible: false,
                x_expand: true,
                can_focus: true,
                accessible_name: 'Folder name',
            });
            this._renameEntry.clutter_text.connect('activate',
                () => this._commitRename());
            this._renameEntry.connect('notify::has-key-focus', () => {
                if (this._renaming && !this._renameEntry.has_key_focus())
                    this._commitRename();
            });
            this._header.add_child(this._backButton);
            this._header.add_child(this._title);
            this._header.add_child(this._renameButton);
            this._header.add_child(this._renameEntry);

            this._scroll = new St.ScrollView({
                style_class: 'sift-app-grid-scroll',
                x_expand: true,
                y_expand: true,
                enable_mouse_scrolling: false,
                enable_touch_scrolling: false,
                hscrollbar_policy: St.PolicyType.EXTERNAL,
                vscrollbar_policy: St.PolicyType.NEVER,
                child: this._grid,
            });
            this.add_child(this._header);
            this.add_child(this._scroll);

            // Native scrolling freezes between pages. Turn wheel and touchpad
            // scrolls into whole-page steps instead.
            const scrollController = new Clutter.ScrollController({
                flags: Clutter.ScrollControllerFlags.DISCRETE |
                    Clutter.ScrollControllerFlags.SCROLL_HORIZONTAL |
                    Clutter.ScrollControllerFlags.SCROLL_VERTICAL,
            });
            scrollController.connect('scroll',
                (_controller, _sprite, _source, dx, dy) => this._onScroll(dx, dy));
            this._scroll.add_action(scrollController);

            this._indicators = new PageIndicators.PageIndicators(
                Clutter.Orientation.HORIZONTAL);
            this._indicators.connect('page-activated',
                (_indicators, page) => this.goToPage(page));
            this.add_child(this._indicators);

            this._grid.connect('pages-changed', () => this._syncPages());
            this._grid.connect('notify::allocation', () => this._scheduleLayout());

            this.connect('notify::allocation', () => this.syncSize());
            this.syncSize();
        }

        // The folder header takes its height from the grid area, so the
        // icon grid has to repage when the header appears or goes away.
        _adaptGrid() {
            if (this._destroyed)
                return;
            const headerHeight = this._header.visible
                ? FOLDER_HEADER_HEIGHT : 0;
            const height = this.height - INDICATOR_HEIGHT - headerHeight;
            if (this.width > 0 && height > 0)
                this._grid.layout_manager.adaptToSize(this.width, height);
        }

        // The scroll view is the grid's viewport and the indicators sit below
        // it; sizing both here keeps the icon grid's page height stable from
        // its first allocation, instead of growing it frame by frame.
        syncSize() {
            this._adaptGrid();
            const width = Math.max(0, this.width);
            const height = Math.max(0, this.height);
            const headerHeight = this._header.visible
                ? FOLDER_HEADER_HEIGHT : 0;
            const scrollHeight = Math.max(0,
                height - INDICATOR_HEIGHT - headerHeight);
            const dotsWidth = this._indicators.get_children().reduce(
                (total, dot) => total + (dot.width ||
                    Math.max(0, dot.get_preferred_width(-1)[1])), 0);
            const indicatorWidth = Math.min(width, Math.max(0, dotsWidth));

            this._header.set_size(width, headerHeight);
            this._header.set_position(0, 0);
            this._scroll.set_position(0, headerHeight);
            this._scroll.set_size(width, scrollHeight);
            this._indicators.set_size(indicatorWidth, INDICATOR_HEIGHT);
            this._indicators.set_position(
                Math.floor((width - indicatorWidth) / 2),
                headerHeight + scrollHeight);
        }

        get itemCount() {
            return this._records.length;
        }

        get selectedIndex() {
            return this._selected;
        }

        get iconSize() {
            return this._iconSize;
        }

        setApps(records = []) {
            this._records = records;
            this._selected = Math.min(this._selected,
                Math.max(0, records.length - 1));
            this._needsBuild = true;

            if (this.mapped)
                this._syncTiles();
        }

        // Rebuilds only when there is nothing to reuse; otherwise the existing
        // tiles are reordered and the missing ones are added.
        _syncTiles(onDone = null) {
            if (this._tiles.length === 0) {
                this._build(onDone);
            } else {
                this._reconcile();
                onDone?.();
            }
        }

        refresh() {
            this._reloadItems();
            this._dirty = false;
        }

        setOrder(order) {
            if (order === this._order)
                return;

            this._order = order;
            this._reloadItems();
            // While hidden, leave the grid dirty so the next prewarm refetches
            // and reorders the tiles.
            this._dirty = !this.mapped;
        }

        // App installs and uninstalls can remove folder members; prune before
        // building so a folder never outlives its last pair of apps.
        _reloadItems() {
            this._normalizeLayout();

            if (this._folderId &&
                !this._gridLayout.folders.some(folder => folder.id === this._folderId)) {
                this._folderId = null;
                this._syncFolderHeader();
            }

            const sorted = this._apps
                ? this._apps.gridApps(this._order === 'custom' ? 'az' : this._order)
                : [];
            if (this._folderId) {
                const folder = this._gridLayout.folders.find(item =>
                    item.id === this._folderId);
                const byId = new Map(sorted.map(record => [record.id, record]));
                this.setApps(folder.apps
                    .map(id => byId.get(id))
                    .filter(Boolean)
                    .map(record => ({
                        type: 'app',
                        id: record.id,
                        name: record.name,
                        record,
                    })));
                return;
            }

            this.setApps(orderGridItems(sorted, this._gridLayout,
                this._order === 'custom'));
        }

        _normalizeLayout() {
            if (!this._apps)
                return;

            const ids = this._apps.gridApps('az').map(record => record.id);
            const layout = normalizeGridLayout(this._gridLayout, ids);
            if (JSON.stringify(layout) === JSON.stringify(this._gridLayout))
                return;

            this._gridLayout = layout;
            this._saveLayout();
        }

        _saveLayout() {
            this._settings?.set_string('app-grid-layout',
                JSON.stringify(this._gridLayout));
        }

        setShowLabels(show) {
            if (show === this._showLabels)
                return;

            this._showLabels = show;
            this._syncLabelStyle();
            for (const tile of this._tiles) {
                tile.icon.label.visible = show;
                tile.queue_relayout();
            }
            this._grid.queue_relayout();
            this._scheduleLayout();
        }

        setIconSize(size) {
            if (size === this._iconSize)
                return;

            this._iconSize = size;
            this._grid.layout_manager.fixed_icon_size = size;
            for (const tile of this._tiles)
                tile.icon.setIconSize(size);
            this._repage();
            this._scheduleLayout();
        }

        // The tile padding shrinks by exactly what the label adds, so the
        // style has to switch together with the label visibility.
        _syncLabelStyle() {
            if (this._showLabels)
                this.add_style_class_name('sift-labels');
            else
                this.remove_style_class_name('sift-labels');
        }

        invalidate() {
            this._dirty = true;
        }

        // Builds and lays out tiles while the overlay is hidden. The overlay
        // sizes this widget first, so the icon grid learns its real page size
        // and the first open does not have to repage every tile.
        prewarm(onDone = null) {
            if (this._destroyed)
                return;

            if (this._chunkId) {
                if (onDone)
                    this._prewarmDone = onDone;
                return;
            }

            if (!this._dirty && this._tiles.length > 0) {
                onDone?.();
                return;
            }

            this._adaptGrid();
            this._reloadItems();
            this._dirty = false;
            this._syncTiles(onDone);
        }

        open() {
            if (this._dirty) {
                this._reloadItems();
                this._dirty = false;
            }

            if (this._needsBuild) {
                if (this._tiles.length > 0)
                    this._reconcile();
                else
                    this._startBuild();
            }

            this._selected = 0;
            this._layout();
            this._applySelection();
        }

        close() {
            if (this._chunkId) {
                this._cancelChunks();
                this._needsBuild = true;
            }
            this._tiles[this._selected]?.setForcedHighlight(false);
            this._endDrag();

            if (this._folderId) {
                this._folderId = null;
                this._dirty = true;
                this.cancelRename();
                this._syncFolderHeader();
            }
        }

        get renaming() {
            return this._renaming;
        }

        openFolder(record) {
            if (record.type !== 'folder')
                return;

            this._folderId = record.folder.id;
            this._selected = 0;
            this.cancelRename();
            this._syncFolderHeader();
            this._reloadItems();
            this._layout();
            this._applySelection();
        }

        closeFolder() {
            if (!this._folderId)
                return false;

            this._folderId = null;
            this._selected = 0;
            this.cancelRename();
            this._syncFolderHeader();
            this._reloadItems();
            this._layout();
            this._applySelection();
            return true;
        }

        _syncFolderHeader() {
            const folder = this._folderId
                ? this._gridLayout.folders.find(item => item.id === this._folderId)
                : null;
            if (this._folderId && !folder)
                this._folderId = null;

            this._header.visible = folder !== null;
            if (folder) {
                this._title.text = folder.name;
                this._title.show();
                this._renameButton.show();
            }
            this.syncSize();
        }

        _beginRename() {
            const folder = this._lookupFolder();
            if (!folder || this._renaming)
                return;

            this._renaming = true;
            this._title.hide();
            this._renameButton.hide();
            this._renameEntry.text = folder.name;
            this._renameEntry.show();
            this._renameEntry.clutter_text.grab_key_focus();
            this._renameEntry.clutter_text.set_selection(0, -1);
        }

        _commitRename() {
            if (!this._renaming)
                return;

            this._renaming = false;
            this._renameEntry.hide();
            this._title.show();
            this._renameButton.show();

            const folder = this._lookupFolder();
            if (!folder)
                return;

            const layout = renameFolder(this._gridLayout, folder.id,
                this._renameEntry.text);
            if (layout === this._gridLayout)
                return;

            this._gridLayout = layout;
            this._saveLayout();
            this._syncFolderHeader();
            this.refresh();
        }

        cancelRename() {
            if (!this._renaming)
                return;

            this._renaming = false;
            this._renameEntry.hide();
            this._title.show();
            this._renameButton.show();
            this._renameEntry.text = '';
        }

        _lookupFolder() {
            return this._folderId
                ? this._gridLayout.folders.find(item => item.id === this._folderId)
                : null;
        }

        _itemKey(record) {
            return record.type === 'folder'
                ? folderKey(record.folder.id) : appKey(record.id);
        }

        _setLayout(layout) {
            if (layout === this._gridLayout)
                return;
            this._gridLayout = layout;
            this._saveLayout();
        }

        _makeDraggable(tile, record) {
            const draggable = DND.makeDraggable(tile, {
                timeoutThreshold: 200,
                dragActorMaxSize: 140,
                dragActorOpacity: 180,
            });
            draggable.connect('drag-begin',
                () => this._beginDrag(tile, record));
            draggable.connect('drag-end', () => this._endDrag());
            draggable.connect('drag-cancelled', () => this._endDrag());
        }

        _beginDrag(tile, record) {
            this._dragItem = record;
            this._dragTile = tile;
            tile.add_style_class_name('sift-grid-dragging');

            if (this._dragMonitor)
                return;
            this._dragMonitor = {
                dragMotion: event => this._onDragMotion(event),
                dragDrop: event => this._onDragDrop(event),
            };
            DND.addDragMonitor(this._dragMonitor);
        }

        _endDrag() {
            this._dragTile?.remove_style_class_name('sift-grid-dragging');
            if (this._dragMonitor) {
                DND.removeDragMonitor(this._dragMonitor);
                this._dragMonitor = null;
            }
            this._dragItem = null;
            this._dragTile = null;
        }

        // The icon grid already knows which tile is under the pointer and
        // whether the pointer is on its middle or an edge.
        _dropTarget(stageX, stageY) {
            const [success, x, y] =
                this._grid.transform_stage_point(stageX, stageY);
            if (!success)
                return null;

            const [page, position, location] =
                this._grid.getDropTarget(x, y);
            if (location === IconGrid.DragLocation.INVALID)
                return {location, index: -1};

            return {
                location,
                index: position < 0 ? -1
                    : page * this._columns * this._rows + position,
            };
        }

        _onDragMotion(event) {
            if (!this._dragItem)
                return DND.DragMotionResult.CONTINUE;

            const target = this._dropTarget(event.x, event.y);
            if (!target)
                return DND.DragMotionResult.CONTINUE;

            const {location, index} = target;
            if (this._folderId) {
                if (location === IconGrid.DragLocation.INVALID)
                    return DND.DragMotionResult.MOVE_DROP;
                if (location !== IconGrid.DragLocation.ON_ICON)
                    return DND.DragMotionResult.CONTINUE;
                const item = this._records[index];
                return item && item.id !== this._dragItem.id
                    ? DND.DragMotionResult.MOVE_DROP
                    : DND.DragMotionResult.CONTINUE;
            }

            if (location === IconGrid.DragLocation.ON_ICON) {
                const item = this._records[index];
                if (!item || item.id === this._dragItem.id ||
                    this._dragItem.type !== 'app')
                    return DND.DragMotionResult.CONTINUE;
                return DND.DragMotionResult.MOVE_DROP;
            }

            if (location === IconGrid.DragLocation.START_EDGE ||
                location === IconGrid.DragLocation.END_EDGE ||
                location === IconGrid.DragLocation.EMPTY_SPACE)
                return DND.DragMotionResult.MOVE_DROP;

            return DND.DragMotionResult.CONTINUE;
        }

        _onDragDrop(event) {
            const item = this._dragItem;
            if (!item)
                return DND.DragDropResult.CONTINUE;

            const [stageX, stageY] = event.clutterEvent
                ? event.clutterEvent.get_coords()
                : [event.x, event.y];
            const target = this._dropTarget(stageX, stageY);
            if (!target)
                return DND.DragDropResult.CONTINUE;

            // Returning CONTINUE is required: DND only restores the drag
            // actor and releases its grab on the normal cancel/accept path.
            const {location, index} = target;
            if (this._folderId) {
                const folderId = this._folderId;
                if (location === IconGrid.DragLocation.ON_ICON) {
                    const other = this._records[index];
                    if (other && other.id !== item.id) {
                        this._defer(() => {
                            this._setLayout(reorderFolderApp(this._gridLayout,
                                folderId, item.id, other.id));
                            this.refresh();
                        });
                    }
                } else if (location === IconGrid.DragLocation.INVALID) {
                    this._defer(() => {
                        this._setLayout(removeFromFolder(this._gridLayout,
                            folderId, item.id));
                        this.refresh();
                    });
                }
                return DND.DragDropResult.CONTINUE;
            }

            if (location === IconGrid.DragLocation.ON_ICON) {
                const other = this._records[index];
                if (!other || other.id === item.id)
                    return DND.DragDropResult.CONTINUE;

                if (item.type === 'app' && other.type === 'app') {
                    const id = GLib.uuid_string_random();
                    this._defer(() => {
                        this._setLayout(createFolder(this._gridLayout, item.id,
                            other.id, {id}));
                        this.refresh();
                        this.select(this._records.findIndex(record =>
                            record.id === folderKey(id)));
                    });
                } else if (item.type === 'app' && other.type === 'folder') {
                    const folderId = other.folder.id;
                    const targetId = other.id;
                    this._defer(() => {
                        this._setLayout(addToFolder(this._gridLayout,
                            folderId, item.id));
                        this.refresh();
                        this.select(this._records.findIndex(record =>
                            record.id === targetId));
                    });
                }
                return DND.DragDropResult.CONTINUE;
            }

            if (location === IconGrid.DragLocation.START_EDGE ||
                location === IconGrid.DragLocation.END_EDGE ||
                location === IconGrid.DragLocation.EMPTY_SPACE) {
                this._defer(() => this._reorderTile(item.id, location, index));
            }
            return DND.DragDropResult.CONTINUE;
        }

        // The drag source must survive until DND finishes, so drops land on
        // the next idle rather than destroying the tile inside the callback.
        _defer(action) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this._destroyed)
                    action();
                return GLib.SOURCE_REMOVE;
            });
        }

        _reorderTile(id, location, index) {
            const from = this._records.findIndex(record => record.id === id);
            if (from < 0)
                return;

            const order = this._records.map(record => this._itemKey(record));
            const key = order[from];
            let to = location === IconGrid.DragLocation.START_EDGE
                ? index
                : location === IconGrid.DragLocation.END_EDGE
                    ? index + 1 : order.length;
            if (to < 0)
                to = order.length;
            if (to > from)
                to--;
            to = Math.min(Math.max(to, 0), order.length - 1);
            if (to === from)
                return;

            order.splice(from, 1);
            order.splice(to, 0, key);
            this._gridLayout = {...this._gridLayout, order};
            this._saveLayout();
            this._switchToCustom();
            this.refresh();
            this.select(this._records.findIndex(record => record.id === id));
        }

        // Reordering only makes sense in a persisted Custom order; the first
        // drag explains that once instead of silently changing the sort.
        _switchToCustom() {
            if (this._order === 'custom')
                return;

            this._order = 'custom';
            this._settings?.set_string('app-order', 'custom');
            if (this._settings &&
                !this._settings.get_boolean('app-grid-hint-seen')) {
                this._settings.set_boolean('app-grid-hint-seen', true);
                Main.osdWindowManager?.showAll(
                    new Gio.ThemedIcon({name: 'view-grid-symbolic'}),
                    'Custom app order — drag to arrange', null, null);
            }
        }

        select(index) {
            if (this.itemCount === 0)
                return;

            this._selected = Math.min(Math.max(index, 0), this.itemCount - 1);
            this._applySelection();
        }

        moveSelection(dx, dy) {
            this.select(moveSelection(this._selected, dx, dy,
                this.itemCount, this._columns, this._rows));
        }

        page(direction) {
            this.select(pageSelection(this._selected, direction, this.itemCount,
                this._columns, this._rows));
        }

        // Native scrolling stops between pages, so scrolls become page steps.
        _onScroll(dx, dy) {
            if (this._scrollTimeoutId || (dx === 0 && dy === 0))
                return;

            this.page(dx < 0 || dy < 0 ? -1 : 1);
            this._scrollTimeoutId = GLib.timeout_add_once(
                GLib.PRIORITY_DEFAULT, SCROLL_TIMEOUT, () => {
                    this._scrollTimeoutId = 0;
                });
        }

        activateSelected({newWindow = false} = {}) {
            const record = this._records[this._selected];
            if (!record)
                return;

            if (record.type === 'folder')
                this.openFolder(record);
            else
                this._onActivate?.(record.record, {newWindow});
        }

        goToPage(page, animate = true) {
            if (page < 0 || page >= this._grid.nPages)
                return;

            // A selection move inside the page should not restart the page
            // scroll; only a real offset change or a repage needs it.
            const target = page * this._grid.layout_manager.pageWidth;
            if (Math.abs(this._grid.hadjustment.value - target) < 1) {
                this._indicators.setCurrentPosition(page);
                return;
            }

            this._grid.goToPage(page, animate && this._animationsEnabled());
            this._indicators.setCurrentPosition(page);
        }

        destroy() {
            this._destroyed = true;
            this._endDrag();
            if (this._settingsLayoutId) {
                this._settings.disconnect(this._settingsLayoutId);
                this._settingsLayoutId = 0;
            }
            this._cancelChunks();
            if (this._layoutId) {
                GLib.source_remove(this._layoutId);
                this._layoutId = 0;
            }
            if (this._scrollTimeoutId) {
                GLib.source_remove(this._scrollTimeoutId);
                this._scrollTimeoutId = 0;
            }
            this._tiles = [];
            super.destroy();
        }

        _build(onDone = null) {
            this._cancelChunks();

            for (const tile of this._tiles)
                tile.destroy();
            this._tiles = [];
            this._buildIndex = 0;
            this._needsBuild = false;
            this._layout();

            if (this._records.length === 0) {
                this._syncPages();
                onDone?.();
                return;
            }

            this._prewarmDone = onDone;
            this._chunkId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE,
                () => this._addChunk());
        }

        _startBuild() {
            if (this.mapped) {
                this._build();
                return;
            }

            if (this._mapId)
                return;

            // GNOME 51 dropped Clutter's map signal; the mapped property is
            // the only way to wait for the grid to become visible.
            this._mapId = this.connect('notify::mapped', () => {
                if (!this.mapped)
                    return;

                this.disconnect(this._mapId);
                this._mapId = 0;
                if (this._needsBuild)
                    this._build();
            });
        }

        _addChunk() {
            const end = Math.min(this._buildIndex + CHUNK_SIZE,
                this._records.length);

            for (; this._buildIndex < end; this._buildIndex++)
                this._tiles.push(this._addTile(this._records[this._buildIndex]));

            this._snapLayout();
            this._layout();
            this._syncPages();
            this._applySelection();

            if (this._buildIndex < this._records.length)
                return GLib.SOURCE_CONTINUE;

            this._chunkId = 0;
            const done = this._prewarmDone;
            this._prewarmDone = null;
            done?.();
            return GLib.SOURCE_REMOVE;
        }

        _addTile(record) {
            let tile;
            if (record.type === 'folder') {
                tile = new FolderTile(record.folder, record.records, {
                    iconSize: this._iconSize,
                    showLabels: this._showLabels,
                    onActivate: () => this.openFolder(record),
                });
                tile.accessible_name =
                    `${record.name}, ${record.records.length} apps`;
            } else {
                tile = new AppDisplay.AppIcon(record.record.app, {
                    isDraggable: false,
                    expandTitleOnHover: false,
                });
                tile.activate = button => {
                    const event = Clutter.get_current_event();
                    const state = event ? event.get_state() : 0;
                    this._onActivate?.(record.record, {
                        newWindow: button === Clutter.BUTTON_MIDDLE ||
                            (state & Clutter.ModifierType.CONTROL_MASK) !== 0,
                    });
                };
                const popupMenu = tile.popupMenu.bind(tile);
                tile.popupMenu = () => {
                    const result = popupMenu();
                    const menu = tile._menu;
                    if (menu && !menu._siftHooked) {
                        menu._siftHooked = true;
                        menu.connectObject('activate', (_menu, item) => {
                            // Favourites and Quit leave the overview open;
                            // launching, details and window actions close it.
                            if (item === menu._toggleFavoriteItem ||
                                item === menu._quitItem)
                                return;
                            this._onClose?.();
                        }, tile);
                    }
                    return result;
                };
                tile.accessible_name = record.name;
            }

            tile.can_focus = false;
            tile._siftId = record.id;
            tile._siftType = record.type;
            tile.icon.label.visible = this._showLabels;
            this._grid.appendItem(tile);
            tile.icon.setIconSize(this._iconSize);
            tile.queue_relayout();
            tile.connect('notify::allocation', () => this._scheduleLayout());
            this._makeDraggable(tile, record);
            return tile;
        }

        // Installs and removals touch one or two tiles. Reusing the rest keeps
        // the grid from tearing down and rebuilding every icon in a frame.
        _reconcile() {
            this._cancelChunks();
            this._buildIndex = 0;
            this._needsBuild = false;

            const wanted = new Set(this._records.map(record => record.id));
            const existing = new Map();
            for (const tile of this._tiles) {
                // Folder tiles redraw their member icons and label, which a
                // reused tile would not pick up.
                if (wanted.has(tile._siftId) && tile._siftType !== 'folder')
                    existing.set(tile._siftId, tile);
                else {
                    this._grid.removeItem(tile);
                    tile.destroy();
                }
            }

            const tiles = [];
            for (const record of this._records) {
                let tile = existing.get(record.id);
                if (!tile)
                    tile = this._addTile(record);
                tiles.push(tile);
            }
            this._tiles = tiles;

            const perPage = Math.max(1, this._columns * this._rows);
            for (let i = 0; i < tiles.length; i++) {
                const page = Math.floor(i / perPage);
                const index = i % perPage;
                const [currentPage, currentIndex] =
                    this._grid.getItemPosition(tiles[i]);
                if (currentPage !== page || currentIndex !== index)
                    this._grid.moveItem(tiles[i], page, index);
            }

            this._snapLayout();
            this._layout();
            this._syncPages();
            this._applySelection();
        }

        _cancelChunks() {
            this._prewarmDone = null;
            if (this._chunkId) {
                GLib.source_remove(this._chunkId);
                this._chunkId = 0;
            }
        }

        // Tiles report their icon size only after they have been allocated.
        // Rechecking capacity on the next idle keeps the first open after an
        // icon-size change from using a stale, too-large column count.
        _scheduleLayout() {
            if (this._destroyed || this._layoutId)
                return;

            this._layoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._layoutId = 0;
                this._layout();
                return GLib.SOURCE_REMOVE;
            });
        }

        _layout() {
            if (this._destroyed)
                return;

            const manager = this._grid.layout_manager;
            const width = manager.pageWidth;
            const height = manager.pageHeight;
            if (width <= 0 || height <= 0)
                return;

            const cell = Math.max(this._cellSize(), this._iconSize);
            const layout = gridLayout(width, height, cell,
                this.itemCount, {
                    columnSpacing: manager.columnSpacing,
                    rowSpacing: manager.rowSpacing,
                    padding: manager.pagePadding,
                });
            if (layout.columns === this._columns && layout.rows === this._rows)
                return;

            this._columns = layout.columns;
            this._rows = layout.rows;
            this._grid.setGridModes([{rows: layout.rows, columns: layout.columns}]);
            manager.columns_per_page = layout.columns;
            manager.rows_per_page = layout.rows;
            this._repage();
        }

        // The icon grid sizes cells from the whole tile (icon plus label), not
        // from the icon alone, so capacity has to measure the tiles. Before the
        // first allocation the icon texture has no preferred size yet, so
        // estimate from the icon size and the label height; the next _layout()
        // after allocation replaces the estimate with the real tile size.
        _cellSize() {
            let cell = this._iconSize;
            const label = this._tiles[0]?.icon.label;
            if (this._showLabels && label) {
                const height = label.get_preferred_height(-1)[0];
                if (height > 0)
                    cell += height + 1;
            }

            for (const tile of this._tiles) {
                cell = Math.max(cell,
                    tile.get_preferred_width(-1)[0],
                    tile.get_preferred_height(-1)[0]);
            }
            return cell;
        }

        // Changing the page capacity leaves existing pages at the old size,
        // which makes overflowing icons draw over the next page.
        _repage() {
            if (this._tiles.length === 0)
                return;

            for (const tile of this._tiles)
                this._grid.removeItem(tile);
            for (const tile of this._tiles) {
                this._grid.appendItem(tile);
                // Appending makes the layout manager reapply its cached icon
                // size, which may predate a live size change.
                tile.icon.setIconSize(this._iconSize);
                tile.queue_relayout();
            }
            this._snapLayout();
        }

        // The shell staggers every tile into a new layout; Sift sizes the grid
        // once before revealing it, so that easing reads as a first-open settle.
        _snapLayout() {
            this._grid.layout_manager._shouldEaseItems = false;
        }

        _applySelection() {
            for (let i = 0; i < this._tiles.length; i++)
                this._tiles[i].setForcedHighlight(i === this._selected);

            const pageSize = this._columns * this._rows;
            this.goToPage(Math.floor(this._selected / pageSize));
        }

        _syncPages() {
            const pages = this._grid.nPages;
            this._indicators.setNPages(pages);
            this._indicators.setCurrentPosition(this._grid.currentPage);

            const dots = this._indicators.get_children();
            for (let i = 0; i < dots.length; i++)
                dots[i].accessible_name = `Page ${i + 1}`;

            this.syncSize();
        }

        _animationsEnabled() {
            return St.Settings.get().enable_animations &&
                (this._settings?.get_boolean('animations') ?? true);
        }
    });
