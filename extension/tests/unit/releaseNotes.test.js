// SPDX-License-Identifier: GPL-3.0-or-later
import {assert, equal} from './assert.js';
import {changelogSection, releaseMarkup} from '../../src/lib/releaseNotes.js';

const CHANGELOG = `# Changelog

## [Unreleased]

## [1.5.1] - 2026-12-11

### Fixed

- Search & <open> things.
- **Bold** text with \`code\`.

## [1.5.0] - 2026-12-11

### Added

- Older entry.

| Query | p50 |
| --- | ---: |
| Exact | 1.6ms |
`;

export function run() {
    const section = changelogSection(CHANGELOG, 'v1.5.1');
    equal(section.split('\n')[0], '### Fixed');
    assert(section.includes('Search & <open> things.'), 'section keeps the entry');
    assert(!section.includes('Older entry.'), 'section stops at the next version');
    assert(!section.includes('[1.5.1] - 2026-12-11'),
        'section drops the version header line');
    equal(changelogSection(CHANGELOG, '1.5.1'), section);
    equal(changelogSection(CHANGELOG, '9.9.9'), '');
    equal(changelogSection('', 'v1.5.1'), '');
    equal(releaseMarkup(''), '');

    const markup = releaseMarkup(section);
    assert(markup.includes('<b>Fixed</b>'), 'headings are bold');
    assert(markup.includes('• Search &amp; &lt;open&gt; things.'),
        'bullets and markup characters are escaped');
    assert(markup.includes('<b>Bold</b>'), 'bold text survives escaping');
    assert(markup.includes('<tt>code</tt>'), 'inline code is monospaced');

    const table = releaseMarkup(changelogSection(CHANGELOG, '1.5.0'));
    assert(table.includes('<tt>\n| Query | p50 |'), 'tables are monospaced');
    assert(!table.includes('| --- |'), 'table separators are dropped');
    assert(table.includes('</tt>'), 'table markup closes');
}
