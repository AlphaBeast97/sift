// SPDX-License-Identifier: GPL-3.0-or-later

// One version's section of CHANGELOG.md (the raw file pinned at the release
// tag, fetched without the GitHub API). Empty when the version has none.
export function changelogSection(text, version) {
    const clean = String(text ?? '');
    const ver = String(version ?? '').trim().replace(/^v/u, '');
    const start = clean.indexOf(`## [${ver}]`);
    if (start < 0 || !ver)
        return '';
    const lineEnd = clean.indexOf('\n', start);
    if (lineEnd < 0)
        return '';
    const rest = clean.slice(lineEnd + 1);
    const end = rest.search(/^## \[/mu);
    return (end >= 0 ? rest.slice(0, end) : rest).trim();
}

function escapeMarkup(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

// The changelog section is Markdown. Render the parts it uses and leave
// tables monospaced; anything unrecognised stays readable as plain text.
export function releaseMarkup(section) {
    const lines = String(section ?? '').split('\n');
    const out = [];
    let inTable = false;
    for (const raw of lines) {
        const line = raw.trimEnd();
        if (line.startsWith('|')) {
            if (/^\|?\s*-{3,}/.test(line))
                continue;
            if (!inTable) {
                out.push('<tt>');
                inTable = true;
            }
            out.push(escapeMarkup(line));
            continue;
        }
        if (inTable) {
            out.push('</tt>');
            inTable = false;
        }
        if (/^#{1,6}\s+/.test(line)) {
            out.push(`<b>${escapeMarkup(line.replace(/^#{1,6}\s+/, ''))}</b>`);
            continue;
        }
        let text = escapeMarkup(line)
            .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
            .replace(/`(.+?)`/g, '<tt>$1</tt>')
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
        if (text.startsWith('- '))
            text = `• ${text.slice(2)}`;
        out.push(text);
    }
    if (inTable)
        out.push('</tt>');
    return out.join('\n').trim();
}
