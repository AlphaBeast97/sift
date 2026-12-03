// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

const ICON_GAP = 6;

// A folder tile mirrors the small parts of AppDisplay.AppIcon that the grid
// uses: icon.label, icon.setIconSize() and setForcedHighlight().
export const FolderTile = GObject.registerClass(
    class FolderTile extends St.Button {
        _init(folder, records, {iconSize = 96, showLabels = true, onActivate = null} = {}) {
            super._init({
                style_class: 'sift-folder-tile',
                can_focus: false,
                reactive: true,
                pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            });

            // DND needs a delegate and a drag actor; the tile stays in the
            // grid while a preview follows the pointer.
            this._delegate = this;
            this._folder = folder;
            this._records = records;
            this._iconSize = iconSize;
            this._onActivate = onActivate;

            this._box = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'sift-folder-box',
                x_expand: true,
                y_expand: true,
            });
            this._iconArea = new St.Widget({
                style_class: 'sift-folder-icon',
                width: iconSize,
                height: iconSize,
                x_align: Clutter.ActorAlign.CENTER,
                layout_manager: new Clutter.GridLayout({
                    column_homogeneous: true,
                    row_homogeneous: true,
                }),
            });
            this._label = new St.Label({
                style_class: 'sift-folder-label',
                text: folder.name,
                visible: showLabels,
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            this._label.clutter_text.line_wrap = false;

            this._box.add_child(this._iconArea);
            this._box.add_child(this._label);
            this.set_child(this._box);

            this.icon = {
                label: this._label,
                setIconSize: size => this.setIconSize(size),
            };
            this._renderIcons();
        }

        _renderIcons() {
            for (const child of this._iconArea.get_children())
                child.destroy();

            const layout = this._iconArea.layout_manager;
            const size = Math.max(16,
                Math.floor((this._iconSize - ICON_GAP * 3) / 2));
            this._records.slice(0, 4).forEach((record, index) => {
                const bin = new St.Bin({
                    width: size,
                    height: size,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    child: record.app.create_icon_texture(size),
                });
                layout.attach(bin, index % 2, Math.floor(index / 2), 1, 1);
            });
        }

        setIconSize(size) {
            if (size === this._iconSize)
                return;

            this._iconSize = size;
            this._iconArea.set_size(size, size);
            this._renderIcons();
            this.queue_relayout();
        }

        // St.Button clicks go through vfunc_clicked, not activate(); AppIcon
        // overrides the same hook.
        vfunc_clicked() {
            this._onActivate?.(this);
        }

        setForcedHighlight(highlighted) {
            if (highlighted)
                this.add_style_class_name('sift-folder-selected');
            else
                this.remove_style_class_name('sift-folder-selected');
        }

        getDragActor() {
            return new FolderTile(this._folder, this._records, {
                iconSize: this._iconSize,
                showLabels: false,
            });
        }

        getDragActorSource() {
            return this;
        }
    });
