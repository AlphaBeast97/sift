// SPDX-License-Identifier: GPL-3.0-or-later
import {assert, equal} from './assert.js';
import {releaseChanges, releaseMarkup} from '../../src/lib/releaseNotes.js';

const BODY = `# Sift 2.0.0

Install with \`curl\`.

## Full changelog

### Added

- Search & <open> things.
- **Bold** text.

| Query | p50 |
| --- | ---: |
| Exact | 1.6ms |

### Resource usage

| Metric | Value |
| --- | ---: |
| Shell RSS | 300 MiB |
`;

export function run() {
    equal(releaseChanges(BODY).split('\n')[0], '### Added');
    equal(releaseChanges(BODY).includes('Install with'), false);
    equal(releaseChanges(BODY).includes('Shell RSS'), false);
    equal(releaseChanges(''), '');
    equal(releaseMarkup(''), '');

    const markup = releaseMarkup(BODY);
    assert(markup.includes('<b>Added</b>'), 'headings are bold');
    assert(markup.includes('• Search &amp; &lt;open&gt; things.'),
        'bullets and markup characters are escaped');
    assert(markup.includes('<b>Bold</b>'), 'bold text survives escaping');
    assert(markup.includes('<tt>\n| Query | p50 |'),
        'tables are monospaced');
    assert(!markup.includes('| --- |'), 'table separators are dropped');
    assert(markup.includes('</tt>'), 'table markup closes');
}
