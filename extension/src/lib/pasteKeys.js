// SPDX-License-Identifier: GPL-3.0-or-later

/** Terminals paste with Ctrl+Shift+V. Matched against the window's class and app id. */
const TERMINALS = ['terminal', 'console', 'kgx', 'ptyxis', 'kitty', 'alacritty', 'wezterm', 'konsole',
    'xterm', 'rxvt', 'tilix', 'terminator', 'foot', 'blackbox', 'ghostty', 'warp', 'tabby', 'hyper',
    'guake', 'tilda'];

/** Keyboard layouts whose V key types a Latin letter (Dvorak and Colemak are variants of these). */
const LATIN_LAYOUTS = ['us', 'gb', 'id', 'de', 'fr', 'es', 'it', 'pt', 'br', 'nl', 'be', 'ch', 'at', 'se', 'no',
    'dk', 'fi', 'is', 'pl', 'cz', 'sk', 'hu', 'ro', 'hr', 'si', 'tr', 'ee', 'lv', 'lt', 'ie', 'ca', 'latam', 'au',
    'za', 'nz', 'ph', 'my', 'vn', 'epo'];

/** Whether any of the window's names (class, instance, app id) is a terminal. */
export function isTerminalNames(...names) {
    const text = names.filter(Boolean).join(' ').toLowerCase();
    return TERMINALS.some(name => text.includes(name));
}

/** Whether an input source is a Latin keyboard layout rather than an input method. */
export function isLatinInputSource(type, id) {
    return type === 'xkb' && LATIN_LAYOUTS.includes(id.split(/[+(]/)[0]);
}
