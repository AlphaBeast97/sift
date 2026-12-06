// SPDX-License-Identifier: GPL-3.0-or-later
import {assert, equal} from './assert.js';
import {contentIndexText, formatBytes, nameIndexText, watcherText} from '../../src/lib/statusText.js';

export function run() {
    equal(formatBytes(0), '0 MB');
    equal(formatBytes(55_800_000), '56 MB');
    equal(formatBytes(1_500_000_000), '1.5 GB');

    assert(nameIndexText({state: 'indexing', indexed: 12, watcher: 'ok'})
        .startsWith('Building the index…'));
    assert(nameIndexText({
        state: 'ready',
        indexed: 12,
        truncated: true,
        watcher: 'partial',
    }).includes('entry limit reached'));
    assert(nameIndexText({
        state: 'ready',
        indexed: 12,
        truncated: false,
        watcher: 'partial',
    }).includes('change watching is degraded'));

    assert(contentIndexText({content: 'off'}).startsWith('Off.'));
    assert(contentIndexText({
        content: 'indexing',
        content_files: 2,
        content_bytes: 0,
        content_limit_bytes: 64_000_000,
    }).includes('Indexing'));
    const ready = contentIndexText({
        content: 'ready',
        content_files: 2,
        content_bytes: 1_000_000,
        content_limit_bytes: 64_000_000,
        content_truncated: true,
    });
    assert(ready.includes('2 files'));
    assert(ready.includes('1 MB'));
    assert(ready.includes('budget reached'));
    assert(contentIndexText({content: 'unavailable'}).includes('sift --doctor'));

    assert(watcherText({watcher: 'ok'}).includes('Live'));
    assert(watcherText({watcher: 'partial'}).includes('part of the tree'));
    assert(watcherText({watcher: 'unavailable'}).includes('will not update'));
}
