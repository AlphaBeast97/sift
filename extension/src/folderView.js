// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as PageIndicators from 'resource:///org/gnome/shell/ui/pageIndicators.js';

import {moveSelection, pageSelection} from './lib/gridMath.js';

const SPACING = 8;
const PAGE_PADDING = 8;
const HEADER_HEIGHT = 40;
const INDICATOR_HEIGHT = 24;
const MAX_COLUMNS = 4;
const MAX_ROWS = 3;
const OUTER_MARGIN = 32;
const SCROLL_TIMEOUT = 150;
const OPEN_DURATION = 180;
const CLOSE_DURATION = 130;

// A folder opens as a floating panel over the app grid. The grid keeps its
// folder tile and selection; the panel only owns the folder's own apps.
export const FolderView = GObject.registerClass(
    class FolderView extends St.Widget {
        _init({iconSize = 96, showLabels = true, animationsEnabled = null,
            onActivate = null, onMenuClose = null, onRename = null,
            onReorder = null, onRemove = null, onClose = null} = {}) {
            super._init({
                style_class: 'sift-folder-view',
                visible: false,
                reactive: true,
                clip_to_allocation: true,
                layout_manager: new Clutter.FixedLayout(),
            });

            this._iconSize = iconSize;
            this._showLabels = showLabels;
            this._animationsEnabled = animationsEnabled;
            this._onActivate = onActivate;
            this._onMenuClose = onMenuClose;
            this._onRename = onRename;
            this._onReorder = onReorder;
            this._onRemove = onRemove;
            this._onClose = onClose;

            this._folder = null;
            this._records = [];
            this._tiles = [];
            this._selected = 0;
            this._columns = 1;
            this._rows = 1;
            this._panelWidth = 0;
            this._gridHeight = 0;
            this._open = false;
            this._closing = false;
            this._renaming = false;
            this._dragItem = null;
            this._dragTile = null;
            this._dragMonitor = null;
            this._scrollTimeoutId = 0;

            this._backdrop = new St.Button({
                style_class: 'sift-folder-backdrop',
                can_focus: false,
                reactive: true,
                accessible_name: 'Close folder',
            });
            this._backdrop.connect('clicked', () => this._onClose?.());
            this.add_child(this._backdrop);

            this._panel = new St.Widget({
                style_class: 'sift-folder-panel',
                reactive: true,
                layout_manager: new Clutter.FixedLayout(),
                pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            });
            this.add_child(this._panel);

            this._header = new St.BoxLayout({
                style_class: 'sift-folder-panel-header',
                orientation: Clutter.Orientation.HORIZONTAL,
            });
            const backLabel = new St.Label({text: '‹ All apps'});
            backLabel.clutter_text.y_align = Clutter.ActorAlign.CENTER;
            this._backButton = new St.Button({
                style_class: 'sift-folder-back',
                can_focus: false,
                y_align: Clutter.ActorAlign.CENTER,
                child: backLabel,
                accessible_name: 'All apps',
            });
            this._backButton.connect('clicked', () => this._onClose?.());

            this._titleLabel = new St.Label({
                style_class: 'sift-folder-title',
                x_expand: true,
            });
            this._titleLabel.clutter_text.set({
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            this._titleLabel.clutter_text.line_wrap = false;
            this._titleButton = new St.Button({
                style_class: 'sift-folder-title-button',
                can_focus: false,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                child: this._titleLabel,
                accessible_name: 'Rename folder',
            });
            this._titleButton.connect('clicked', () => this._beginRename());

            this._renameEntry = new St.Entry({
                style_class: 'sift-folder-rename-entry',
                visible: false,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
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
            this._header.add_child(this._titleButton);
            this._header.add_child(this._renameEntry);
            this._panel.add_child(this._header);

            const padding = new Clutter.Margin({
                left: PAGE_PADDING,
                right: PAGE_PADDING,
                top: PAGE_PADDING,
                bottom: PAGE_PADDING,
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
            this._grid.connect('pages-changed', () => this._syncIndicators());

            this._scroll = new St.ScrollView({
                style_class: 'sift-folder-scroll',
                enable_mouse_scrolling: false,
                enable_touch_scrolling: false,
                hscrollbar_policy: St.PolicyType.EXTERNAL,
                vscrollbar_policy: St.PolicyType.NEVER,
                child: this._grid,
            });
            this._panel.add_child(this._scroll);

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
            this._panel.add_child(this._indicators);

            this.connect('notify::allocation', () => this._layout());
        }

        get isOpen() {
            return this._open;
        }

        get renaming() {
            return this._renaming;
        }

        get folderId() {
            return this._folder?.id ?? null;
        }

        get itemCount() {
            return this._records.length;
        }

        get selectedIndex() {
            return this._selected;
        }

        get records() {
            return this._records;
        }

        syncSize(width, height) {
            this.set_size(width, height);
            this._layout();
        }

        open(folder, records) {
            this._panel.remove_all_transitions();
            this._backdrop.remove_all_transitions();
            this._closing = false;
            this._open = true;
            this._folder = folder;
            this._setRecords(records);
            this.show();
            this.reactive = true;
            this._layout();

            if (this._animationsEnabled?.()) {
                this._panel.opacity = 0;
                this._panel.set_scale(0.92, 0.92);
                this._backdrop.opacity = 0;
                this._panel.ease({
                    opacity: 255,
                    scale_x: 1,
                    scale_y: 1,
                    duration: OPEN_DURATION,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
                this._backdrop.ease({
                    opacity: 255,
                    duration: OPEN_DURATION,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                this._panel.opacity = 255;
                this._panel.set_scale(1, 1);
                this._backdrop.opacity = 255;
            }
        }

        setFolder(folder, records) {
            if (!this._open)
                return;

            this._folder = folder;
            this._setRecords(records);
            this._layout();
        }

        close(immediate = false) {
            if (!this._open)
                return false;

            this._open = false;
            this.cancelRename();
            this._endDrag();
            this.reactive = false;
            this._panel.remove_all_transitions();
            this._backdrop.remove_all_transitions();

            if (immediate || !this._animationsEnabled?.()) {
                this._finishClose();
                return true;
            }

            this._closing = true;
            this._panel.ease({
                opacity: 0,
                scale_x: 0.94,
                scale_y: 0.94,
                duration: CLOSE_DURATION,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => this._finishClose(),
            });
            this._backdrop.ease({
                opacity: 0,
                duration: CLOSE_DURATION,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
            });
            return true;
        }

        _finishClose() {
            this._panel.remove_all_transitions();
            this._backdrop.remove_all_transitions();
            this._closing = false;
            if (this._scrollTimeoutId) {
                GLib.source_remove(this._scrollTimeoutId);
                this._scrollTimeoutId = 0;
            }
            this.hide();
            this._panel.opacity = 255;
            this._panel.set_scale(1, 1);
            this._backdrop.opacity = 255;
            this._destroyTiles();
        }

        setIconSize(size) {
            if (size === this._iconSize)
                return;

            this._iconSize = size;
            this._grid.layout_manager.fixed_icon_size = size;
            for (const tile of this._tiles)
                tile.icon.setIconSize(size);
            this._layout();
        }

        setShowLabels(show) {
            if (show === this._showLabels)
                return;

            this._showLabels = show;
            for (const tile of this._tiles) {
                tile.icon.label.visible = show;
                tile.queue_relayout();
            }
            this._layout();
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
            if (record)
                this._onActivate?.(record.record, {newWindow});
        }

        goToPage(page, animate = true) {
            if (page < 0 || page >= this._grid.nPages)
                return;

            const target = page * this._grid.layout_manager.pageWidth;
            if (Math.abs(this._grid.hadjustment.value - target) < 1) {
                this._indicators.setCurrentPosition(page);
                return;
            }

            this._grid.goToPage(page,
                animate && (this._animationsEnabled?.() ?? false));
            this._indicators.setCurrentPosition(page);
        }

        _setRecords(records) {
            this._destroyTiles();
            this._records = records;
            this._selected = 0;
            this._syncTitle();

            for (const record of records)
                this._tiles.push(this._addTile(record));

            this._syncIndicators();
            this._applySelection();
        }

        _destroyTiles() {
            this._endDrag();
            for (const tile of this._tiles) {
                this._grid.removeItem(tile);
                tile.destroy();
            }
            this._tiles = [];
        }

        _syncTitle() {
            const name = this._folder?.name ?? '';
            this._titleLabel.text = name;
            this._titleButton.accessible_name = `${name}, rename`;
        }

        _beginRename() {
            if (!this._folder || this._renaming)
                return;

            this._renaming = true;
            this._titleButton.hide();
            this._renameEntry.text = this._folder.name;
            this._renameEntry.show();
            this._renameEntry.clutter_text.grab_key_focus();
            this._renameEntry.clutter_text.set_selection(0, -1);
        }

        _commitRename() {
            if (!this._renaming)
                return;

            const name = this._renameEntry.text;
            this._renaming = false;
            this._renameEntry.hide();
            this._titleButton.show();
            this._onRename?.(name);
        }

        cancelRename() {
            if (!this._renaming)
                return;

            this._renaming = false;
            this._renameEntry.hide();
            this._titleButton.show();
            this._renameEntry.text = '';
        }

        _layout() {
            const width = Math.max(0, this.width);
            const height = Math.max(0, this.height);
            if (width <= 0 || height <= 0)
                return;

            this._backdrop.set_size(width, height);
            this._backdrop.set_position(0, 0);
            if (!this._open)
                return;

            const cell = this._cellSize();
            const maxWidth = Math.max(1, width - OUTER_MARGIN);
            const maxColumns = Math.max(1, Math.min(MAX_COLUMNS,
                Math.floor((maxWidth - PAGE_PADDING * 2 + SPACING) /
                    (cell + SPACING))));
            const panelWidth = Math.min(maxWidth,
                maxColumns * cell + (maxColumns - 1) * SPACING +
                    PAGE_PADDING * 2);
            const columns = Math.max(1, Math.min(maxColumns,
                Math.floor((panelWidth - PAGE_PADDING * 2 + SPACING) /
                    (cell + SPACING))));

            const maxGridHeight = Math.max(1,
                height - OUTER_MARGIN - HEADER_HEIGHT - INDICATOR_HEIGHT);
            const rows = Math.max(1, Math.min(MAX_ROWS,
                Math.floor((maxGridHeight - PAGE_PADDING * 2 + SPACING) /
                    (cell + SPACING))));
            const gridHeight = Math.min(maxGridHeight,
                rows * cell + (rows - 1) * SPACING + PAGE_PADDING * 2);
            const panelHeight = HEADER_HEIGHT + gridHeight + INDICATOR_HEIGHT;

            this._panelWidth = panelWidth;
            this._gridHeight = gridHeight;
            this._panel.set_size(panelWidth, panelHeight);
            this._panel.set_position(
                Math.floor((width - panelWidth) / 2),
                Math.floor((height - panelHeight) / 2));

            this._header.set_position(0, 0);
            this._header.set_size(panelWidth, HEADER_HEIGHT);
            this._scroll.set_position(0, HEADER_HEIGHT);
            this._scroll.set_size(panelWidth, gridHeight);
            this._syncIndicators();

            this._grid.layout_manager.columns_per_page = columns;
            this._grid.layout_manager.rows_per_page = rows;
            const changed = columns !== this._columns || rows !== this._rows;
            if (changed) {
                this._columns = columns;
                this._rows = rows;
                this._grid.setGridModes([{rows, columns}]);
            }
            this._grid.layout_manager.adaptToSize(panelWidth, gridHeight);

            if (!changed)
                return;

            this._repage();
            this._applySelection();
        }

        _cellSize() {
            let cell = this._iconSize + (this._showLabels ? 20 : 0);
            for (const tile of this._tiles) {
                cell = Math.max(cell,
                    tile.get_preferred_width(-1)[0],
                    tile.get_preferred_height(-1)[0]);
            }
            return cell;
        }

        // Changing capacity leaves existing pages at the old size, which makes
        // overflowing icons draw over the next page.
        _repage() {
            if (this._tiles.length === 0)
                return;

            for (const tile of this._tiles)
                this._grid.removeItem(tile);
            for (const tile of this._tiles) {
                this._grid.appendItem(tile);
                tile.icon.setIconSize(this._iconSize);
                tile.queue_relayout();
            }
            this._grid.layout_manager._shouldEaseItems = false;
        }

        _applySelection() {
            for (let i = 0; i < this._tiles.length; i++)
                this._tiles[i].setForcedHighlight(i === this._selected);

            const pageSize = Math.max(1, this._columns * this._rows);
            this.goToPage(Math.floor(this._selected / pageSize));
        }

        _syncIndicators() {
            this._indicators.setNPages(this._grid.nPages);
            this._indicators.setCurrentPosition(this._grid.currentPage);

            const dots = this._indicators.get_children();
            let dotsWidth = 0;
            for (let i = 0; i < dots.length; i++) {
                dots[i].accessible_name = `Page ${i + 1}`;
                dotsWidth += dots[i].width ||
                    Math.max(0, dots[i].get_preferred_width(-1)[1]);
            }

            const width = Math.min(this._panelWidth, dotsWidth);
            this._indicators.set_size(width, INDICATOR_HEIGHT);
            this._indicators.set_position(
                Math.floor((this._panelWidth - width) / 2),
                HEADER_HEIGHT + this._gridHeight);
        }

        _addTile(record) {
            const tile = new AppDisplay.AppIcon(record.record.app, {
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
                        // Favourites and Quit leave the overview open.
                        if (item === menu._toggleFavoriteItem ||
                            item === menu._quitItem)
                            return;
                        this._onMenuClose?.();
                    }, tile);
                }
                return result;
            };
            tile.can_focus = false;
            tile.accessible_name = record.name;
            tile.icon.label.visible = this._showLabels;
            this._grid.appendItem(tile);
            tile.icon.setIconSize(this._iconSize);
            tile.queue_relayout();
            this._makeDraggable(tile, record);
            return tile;
        }

        _makeDraggable(tile, record) {
            const draggable = DND.makeDraggable(tile, {
                timeoutThreshold: 200,
                dragActorMaxSize: 140,
                dragActorOpacity: 180,
            });
            draggable.connect('drag-begin', () => this._beginDrag(tile, record));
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

        _dropTarget(stageX, stageY) {
            const [success, x, y] =
                this._grid.transform_stage_point(stageX, stageY);
            if (!success)
                return null;

            const [page, position, location] = this._grid.getDropTarget(x, y);
            if (location === IconGrid.DragLocation.INVALID)
                return {location, index: -1};

            return {
                location,
                index: page * this._columns * this._rows + position,
            };
        }

        _onDragMotion(event) {
            if (!this._dragItem)
                return DND.DragMotionResult.CONTINUE;

            const target = this._dropTarget(event.x, event.y);
            if (target?.location === IconGrid.DragLocation.ON_ICON) {
                const other = this._records[target.index];
                if (other && other.id !== this._dragItem.id)
                    return DND.DragMotionResult.MOVE_DROP;
                return DND.DragMotionResult.CONTINUE;
            }

            return this._insidePanel(event.x, event.y)
                ? DND.DragMotionResult.CONTINUE
                : DND.DragMotionResult.MOVE_DROP;
        }

        _onDragDrop(event) {
            const item = this._dragItem;
            if (!item)
                return DND.DragDropResult.CONTINUE;

            const [stageX, stageY] = event.clutterEvent
                ? event.clutterEvent.get_coords()
                : [event.x, event.y];
            const target = this._dropTarget(stageX, stageY);
            if (target?.location === IconGrid.DragLocation.ON_ICON) {
                const other = this._records[target.index];
                if (other && other.id !== item.id)
                    this._defer(() => this._onReorder?.(item.id, other.id));
            } else if (!this._insidePanel(stageX, stageY)) {
                this._defer(() => this._onRemove?.(item.id));
            }

            return DND.DragDropResult.CONTINUE;
        }

        _insidePanel(stageX, stageY) {
            const [x, y] = this._panel.get_transformed_position();
            return stageX >= x && stageX <= x + this._panel.width &&
                stageY >= y && stageY <= y + this._panel.height;
        }

        _defer(action) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                action();
                return GLib.SOURCE_REMOVE;
            });
        }
    });
