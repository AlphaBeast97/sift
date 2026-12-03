// SPDX-License-Identifier: GPL-3.0-or-later

// Pastes into the window behind Sift: a virtual keyboard sends Ctrl+V, or
// Ctrl+Shift+V in a terminal, once the overlay has let go of the keyboard.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {isLatinInputSource, isTerminalNames} from './lib/pasteKeys.js';

/** Time for the window behind Sift to get the keyboard back. */
const PASTE_DELAY_MS = 120;

/** Linux input key codes for Ctrl, Shift and V, for layouts where the V key types something else. */
const KEY_LEFTCTRL = 29;
const KEY_LEFTSHIFT = 42;
const KEY_V = 47;

/** The input source in use, [type, id] as GNOME keeps them: the most recently used one comes first. */
function currentInputSource() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const [first] = settings.get_value('mru-sources').deep_unpack();
    return first ?? settings.get_value('sources').deep_unpack()[0] ?? ['xkb', 'us'];
}

function onLatinLayout() {
    try {
        const [type, id] = currentInputSource();
        return isLatinInputSource(type, id);
    } catch {
        return true;
    }
}

function isTerminal(window) {
    const app = Shell.WindowTracker.get_default().get_window_app(window);
    return isTerminalNames(window.get_wm_class(), window.get_wm_class_instance(),
        app?.get_id());
}

/** A virtual keyboard, made once: a new device drops its first events while it joins the seat. */
export class PasteKeyboard {
    constructor() {
        this._keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._timeout = 0;
    }

    /** Sends the paste keys to the app window behind Sift, once it has the keyboard. */
    paste() {
        this._cancel();
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            this._timeout = 0;
            const focus = global.stage.get_key_focus();
            if (global.display.focus_window && (!focus || focus === global.stage))
                this._press(isTerminal(global.display.focus_window));
            return GLib.SOURCE_REMOVE;
        });
    }

    _press(terminal) {
        const time = GLib.get_monotonic_time();
        if (onLatinLayout()) {
            const keys = terminal
                ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_v]
                : [Clutter.KEY_Control_L, Clutter.KEY_v];
            keys.forEach(key => this._keyboard.notify_keyval(time, key, Clutter.KeyState.PRESSED));
            [...keys].reverse().forEach(key => this._keyboard.notify_keyval(time, key, Clutter.KeyState.RELEASED));
        } else {
            const codes = terminal
                ? [KEY_LEFTCTRL, KEY_LEFTSHIFT, KEY_V]
                : [KEY_LEFTCTRL, KEY_V];
            codes.forEach(code => this._keyboard.notify_key(time, code, Clutter.KeyState.PRESSED));
            [...codes].reverse().forEach(code => this._keyboard.notify_key(time, code, Clutter.KeyState.RELEASED));
        }
    }

    _cancel() {
        if (this._timeout) {
            GLib.source_remove(this._timeout);
            this._timeout = 0;
        }
    }

    destroy() {
        this._cancel();
        this._keyboard?.run_dispose();
        this._keyboard = null;
    }
}
