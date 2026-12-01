// SPDX-License-Identifier: GPL-3.0-or-later
import {assert} from './assert.js';
import {windowMatches} from '../../src/lib/windowFilter.js';

export function run() {
    assert(windowMatches('', 'Firefox', 'Firefox'), 'empty filter matches');
    assert(windowMatches('   ', 'Firefox', 'Firefox'), 'blank filter matches');
    assert(windowMatches('fire', 'Mozilla Firefox', 'Firefox'),
        'title matches ignore case');
    assert(windowMatches('firefox', 'Inbox', 'Firefox'),
        'app names match');
    assert(windowMatches('fire inbox', 'Inbox', 'Firefox'),
        'every token must match');
    assert(!windowMatches('fire terminal', 'Inbox', 'Firefox'),
        'a missing token rejects the window');
    assert(!windowMatches('chrome', 'Inbox', 'Firefox'),
        'a non-match is rejected');
}
