import {equal} from './assert.js';
import {isLatinInputSource, isTerminalNames} from '../../src/lib/pasteKeys.js';

export function run() {
    equal(isTerminalNames('org.gnome.Console', 'gnome-terminal-server'), true);
    equal(isTerminalNames('Alacritty', null, null), true);
    equal(isTerminalNames('firefox', 'Navigator'), false);
    equal(isTerminalNames(), false);

    equal(isLatinInputSource('xkb', 'us'), true);
    equal(isLatinInputSource('xkb', 'us+intl'), true);
    equal(isLatinInputSource('xkb', 'ru'), false);
    equal(isLatinInputSource('ibus', 'us'), false);
}
