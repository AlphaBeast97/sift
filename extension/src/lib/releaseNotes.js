// SPDX-License-Identifier: GPL-3.0-or-later

// Keep only the changelog part of the GitHub release body.
export function releaseChanges(body) {
    const text = String(body ?? '');
    const start = text.indexOf('## Full changelog');
    const changes = start >= 0
        ? text.slice(start + '## Full changelog'.length)
        : text;
    const end = changes.indexOf('### Resource usage');
    return (end >= 0 ? changes.slice(0, end) : changes).trim();
}

function escapeMarkup(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

// The GitHub body is Markdown. Render the parts the changelog uses and leave
// tables monospaced; anything unrecognised stays readable as plain text.
export function releaseMarkup(body) {
    const lines = releaseChanges(body).split('\n');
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
