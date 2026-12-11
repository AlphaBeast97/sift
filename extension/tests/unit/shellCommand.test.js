import {assert, equal} from './assert.js';
import {
    detectedTerminals, parseShellCommand, resolveTerminal, shellRow,
    terminalArgv,
} from '../../src/lib/shellCommand.js';

const has = names => name =>
    names.includes(name) ? `/usr/bin/${name}` : null;

export function run() {
    equal(parseShellCommand('ls'), null);
    equal(parseShellCommand(''), null);
    equal(parseShellCommand('!'), '');
    equal(parseShellCommand('!ls -la'), 'ls -la');
    equal(parseShellCommand('  !  make test  '), 'make test');
    equal(parseShellCommand('echo !important'), null);

    equal(detectedTerminals(has(['kitty', 'gnome-terminal'])).join(','),
        'gnome-terminal,kitty');
    equal(detectedTerminals(has([])).length, 0);

    equal(resolveTerminal('', has(['foot'])), 'foot');
    equal(resolveTerminal('', has([])), 'gnome-terminal');
    equal(resolveTerminal('alacritty -e', has(['alacritty'])), 'alacritty');
    equal(resolveTerminal('alacritty -e', null), 'alacritty');
    equal(resolveTerminal(null, null), 'gnome-terminal');

    equal(terminalArgv('gnome-terminal', 'ls').join(' '),
        'gnome-terminal -- sh -c ls');
    equal(terminalArgv('alacritty', 'ls').join(' '),
        'alacritty -e sh -c ls');
    equal(terminalArgv('foot', 'ls').join(' '), 'foot sh -c ls');
    equal(terminalArgv('wezterm', 'ls').join(' '),
        'wezterm start -- sh -c ls');
    equal(terminalArgv('myterm -x', 'ls').join(' '), 'myterm -x sh -c ls');
    equal(terminalArgv('unknownterm', 'ls').join(' '),
        'unknownterm -e sh -c ls');
    equal(terminalArgv('', 'ls', has(['konsole'])).join(' '),
        '/usr/bin/konsole -e sh -c ls');
    equal(terminalArgv('', 'ls').join(' '), 'gnome-terminal -- sh -c ls');
    equal(terminalArgv('foot', 'echo "a | b"').at(-1), 'echo "a | b"');

    equal(shellRow('files', 'foot'), null);

    const hint = shellRow('!', 'foot');
    equal(hint.kind, 'shell');
    equal(hint.command, '');
    equal(hint.disabled, true);

    const row = shellRow('!ls -la', 'foot');
    equal(row.kind, 'shell');
    equal(row.key, 'shell');
    equal(row.title, 'Run “ls -la”');
    equal(row.subtitle, 'In foot');
    equal(row.command, 'ls -la');
    equal(row.argv.join(' '), 'foot sh -c ls -la');

    const named = shellRow('!pwd', 'gnome-terminal');
    equal(named.subtitle, 'In GNOME Terminal');

    assert(shellRow('!ls', '', has(['xterm'])).argv[0] === '/usr/bin/xterm',
        'empty setting uses the first detected terminal, by absolute path');

    // GLib.spawn_async does not search PATH, so argv[0] must be absolute.
    equal(terminalArgv('kitty', 'ls', has(['kitty'])).join(' '),
        '/usr/bin/kitty sh -c ls');
    // A configured terminal the shell cannot find falls back to a detected one.
    const fallback = shellRow('!ls', 'kitty', has(['kgx']));
    equal(fallback.subtitle, 'In GNOME Console');
    equal(fallback.argv.join(' '), '/usr/bin/kgx -- sh -c ls');
    equal(resolveTerminal('kitty', has([])), 'gnome-terminal');

    // keepOpen is uniform: every terminal execs the user's shell after.
    equal(terminalArgv('kitty', 'ls', null, true).at(-1),
        'ls; exec "${SHELL:-/bin/sh}"');
    equal(terminalArgv('foot', 'ls', null, true).at(-1),
        'ls; exec "${SHELL:-/bin/sh}"');
    equal(terminalArgv('kitty', 'ls').join(' '), 'kitty sh -c ls');
    equal(shellRow('!ls', 'foot', null, true).argv.at(-1),
        'ls; exec "${SHELL:-/bin/sh}"');
}
