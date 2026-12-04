// SPDX-License-Identifier: GPL-3.0-or-later
import {assert, equal} from './assert.js';
import {
    compareVersions,
    downloadUrl,
    isNewer,
    parseChecksums,
    parseVersion,
    releaseTag,
} from '../../src/lib/update.js';

const SHA = 'a'.repeat(64);

export function run() {
    equal(parseVersion('v1.2.3')?.join('.'), '1.2.3');
    equal(parseVersion('1.2.3')?.join('.'), '1.2.3');
    equal(parseVersion('nope'), null);

    equal(compareVersions('v1.2.3', '1.2.4'), -1);
    equal(compareVersions('v2.0.0', '1.9.9'), 1);
    equal(compareVersions('v1.0.0', '1.0.0'), 0);
    assert(isNewer('v1.1.0', '1.0.0'), 'a newer tag is newer');
    assert(!isNewer('v1.0.0', '1.0.0'), 'the same tag is not newer');

    const sums = parseChecksums(
        `${SHA}  siftd\n${SHA} *sift@example.zip\nignored\n`);
    equal(sums.get('siftd'), SHA);
    equal(sums.get('sift@example.zip'), SHA);
    equal(sums.size, 2);

    equal(downloadUrl('v1.3.0', 'sift-linux-x86_64.tar.gz'),
        'https://github.com/AlphaBeast97/sift/releases/download/v1.3.0/sift-linux-x86_64.tar.gz');

    equal(releaseTag('https://github.com/AlphaBeast97/sift/releases/tag/v1.3.0'),
        'v1.3.0');
    equal(releaseTag('https://github.com/AlphaBeast97/sift/releases/latest'), null);
}
