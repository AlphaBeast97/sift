// SPDX-License-Identifier: GPL-3.0-or-later

// Known terminals and how they take a command to run: '--' (GNOME Terminal,
// Console, Ptyxis), '-e' (xterm-style), a bare command (foot, kitty), or a
// subcommand (WezTerm). Unknown names fall back to '-e', the xterm convention.
const KNOWN = new Map([
    ['gnome-terminal', ['--']],
    ['kgx', ['--']],
    ['ptyxis', ['--']],
    ['konsole', ['-e']],
    ['alacritty', ['-e']],
    ['ghostty', ['-e']],
    ['xterm', ['-e']],
    ['st', ['-e']],
    ['tilix', ['-e']],
    ['foot', []],
    ['kitty', []],
    ['wezterm', ['start', '--']],
]);

const LABELS = new Map([
    ['gnome-terminal', 'GNOME Terminal'],
    ['kgx', 'GNOME Console'],
    ['ptyxis', 'Ptyxis'],
    ['konsole', 'Konsole'],
    ['alacritty', 'Alacritty'],
    ['ghostty', 'Ghostty'],
    ['xterm', 'xterm'],
    ['st', 'st'],
    ['tilix', 'Tilix'],
    ['foot', 'foot'],
    ['kitty', 'kitty'],
    ['wezterm', 'WezTerm'],
]);

export const FALLBACK_TERMINAL = 'gnome-terminal';

// `find(name)` returns the absolute path for a program name, or null. It must
// be the finder's job to search PATH: GLib.spawn_async does not.
export function detectedTerminals(find) {
    if (!find)
        return [];
    return [...KNOWN.keys()].filter(name => find(name) !== null);
}

export function terminalLabel(name) {
    return LABELS.get(name) ?? name;
}

// The command after a leading '!', or null when the text is not a command.
// '!': '' (hint row); '!ls -la': 'ls -la'.
export function parseShellCommand(text) {
    const value = String(text ?? '').trim();
    if (!value.startsWith('!'))
        return null;
    return value.slice(1).trim();
}

// What runs: the first word of the setting when it resolves, else the first
// detected terminal, else the fallback.
export function resolveTerminal(setting, find) {
    const name = String(setting ?? '').trim().split(/\s+/).filter(Boolean)[0];
    if (name && (!find || find(name) !== null))
        return name;
    return detectedTerminals(find)[0] ?? FALLBACK_TERMINAL;
}

// Full argv to launch `command` in a terminal, with argv[0] resolved to an
// absolute path when a finder is given. A multi-word setting is a custom
// prefix used verbatim (e.g. 'alacritty -e'); a bare known name uses its
// table entry; anything else gets the xterm-style '-e'. With keepOpen the
// command is followed by exec of the user's shell so the terminal (and its
// output) stays on screen — the same for every terminal.
export function terminalArgv(setting, command, find, keepOpen = false) {
    const script = keepOpen ? `${command}; exec "\${SHELL:-/bin/sh}"` : command;
    const tokens = String(setting ?? '').trim().split(/\s+/).filter(Boolean);
    const name = tokens.length > 0 ? resolveTerminal(setting, find)
        : resolveTerminal('', find);
    const path = find?.(name) ?? name;
    if (tokens.length > 1 && tokens[0] === name)
        return [path, ...tokens.slice(1), 'sh', '-c', script];
    return [path, ...(KNOWN.get(name) ?? ['-e']), 'sh', '-c', script];
}

// The top-priority row for a '!'-prefixed query, or null for ordinary text.
export function shellRow(text, setting = '', find = null, keepOpen = false) {
    const command = parseShellCommand(text);
    if (command === null)
        return null;

    if (command.length === 0) {
        return {
            kind: 'shell',
            key: 'shell',
            title: 'Type a command to run',
            subtitle: 'Everything after ! runs in your terminal, e.g. !ls -la',
            icon: 'utilities-terminal-symbolic',
            command: '',
            disabled: true,
        };
    }

    return {
        kind: 'shell',
        key: 'shell',
        title: `Run “${command}”`,
        subtitle: `In ${terminalLabel(resolveTerminal(setting, find))}`,
        icon: 'utilities-terminal-symbolic',
        command,
        argv: terminalArgv(setting, command, find, keepOpen),
    };
}
