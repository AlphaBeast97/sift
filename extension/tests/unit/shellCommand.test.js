import {assert, equal} from './assert.js';
import {
    detectedTerminals, parseShellCommand, resolveTerminal, shellRow,
    terminalArgv,
} from '../../src/lib/shellCommand.js';

const has = names => name => names.includes(name);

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
    equal(resolveTerminal('alacritty -e', has([])), 'alacritty');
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
        'konsole -e sh -c ls');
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

    assert(shellRow('!ls', '', has(['xterm'])).argv[0] === 'xterm',
        'empty setting uses the first detected terminal');
}
