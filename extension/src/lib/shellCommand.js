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

// The installed known terminals, in preference order. `has(name)` reports
// whether a program is on PATH.
export function detectedTerminals(has) {
    return [...KNOWN.keys()].filter(name => has(name));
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

// What runs: the first word of the setting, else the first detected terminal,
// else the fallback.
export function resolveTerminal(setting, has) {
    const tokens = String(setting ?? '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 0)
        return tokens[0];
    return has ? detectedTerminals(has)[0] ?? FALLBACK_TERMINAL
        : FALLBACK_TERMINAL;
}

// Full argv to launch `command` in a terminal. A multi-word setting is a
// custom prefix used verbatim (e.g. 'alacritty -e'); a bare known name uses
// its table entry; anything else gets the xterm-style '-e'.
export function terminalArgv(setting, command, has) {
    const tokens = String(setting ?? '').trim().split(/\s+/).filter(Boolean);
    const prefix = tokens.length > 0 ? tokens
        : [resolveTerminal('', has)];
    if (tokens.length > 1)
        return [...prefix, 'sh', '-c', command];
    const known = KNOWN.get(prefix[0]);
    return [...prefix, ...(known ?? ['-e']), 'sh', '-c', command];
}

// The top-priority row for a '!'-prefixed query, or null for ordinary text.
export function shellRow(text, setting = '', has = null) {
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

    const name = resolveTerminal(setting, has);
    return {
        kind: 'shell',
        key: 'shell',
        title: `Run “${command}”`,
        subtitle: `In ${terminalLabel(name)}`,
        icon: 'utilities-terminal-symbolic',
        command,
        argv: terminalArgv(setting, command, has),
    };
}
