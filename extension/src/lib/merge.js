// SPDX-License-Identifier: GPL-3.0-or-later
import {abbreviatePath, parentPath} from './format.js';

export function appRow(record) {
    return {
        kind: 'app',
        key: `app:${record.id}`,
        title: record.name,
        subtitle: record.genericName || record.id,
        app: record.app,
        icon: record.app.get_icon(),
    };
}

export function calcRow(calc) {
    const expression = String(calc.expression ?? '');
    return {
        kind: 'calc',
        key: 'calc',
        title: String(calc.result),
        subtitle: expression,
        result: calc.result,
        icon: expression.startsWith('roll ')
            ? 'input-gaming-symbolic'
            : 'accessories-calculator-symbolic',
    };
}

export function emojiRow(match) {
    if (!match || typeof match.emoji !== 'string' ||
        typeof match.shortcode !== 'string' || match.shortcode.length === 0)
        return null;

    return {
        kind: 'emoji',
        key: `emoji:${match.shortcode}`,
        title: `${match.emoji}  :${match.shortcode}:`,
        subtitle: typeof match.name === 'string' ? match.name : '',
        result: match.emoji,
        icon: 'emoji-people-symbolic',
    };
}

export function fileRow(file, home) {
    if (!file || typeof file.path !== 'string' || !file.path.startsWith('/'))
        return null;
    if (file.kind !== 'file' && file.kind !== 'dir')
        return null;
    if (typeof file.name !== 'string' || file.name.length === 0)
        return null;

    return {
        kind: file.kind,
        key: `file:${file.path}`,
        title: file.name,
        subtitle: typeof file.snippet === 'string' && file.snippet.length > 0
            ? file.snippet
            : abbreviatePath(parentPath(file.path), home),
        path: file.path,
        result: file.path,
        icon: file.kind === 'dir' ? 'folder-symbolic' : 'text-x-generic-symbolic',
    };
}

export function mergeRows({emoji = [], calc = null, promoted = [], apps = [],
    settings = [], files = [], web = null, shell = null} = {}, maxRows) {
    // An explicit '!command' query outranks everything else.
    const rows = shell ? [shell] : [];
    rows.push(...emoji.map(emojiRow).filter(Boolean));
    if (calc)
        rows.push(calcRow(calc));
    rows.push(...promoted, ...apps, ...settings, ...files);

    // The web row is a last resort; it never pushes a local result out.
    if (web && rows.length < maxRows)
        rows.push(web);

    return rows.slice(0, Math.max(0, maxRows));
}

export function selectionAfter(rows, key) {
    const index = rows.findIndex(row => row.key === key);
    return index >= 0 ? index : 0;
}

// A promoted or late row that takes first place becomes the default selection;
// rows arriving below the current top leave it alone.
export function defaultSelection(rows, previous, previousIndex, promoted = []) {
    let next = selectionAfter(rows, previous);
    if (previous === 'web' && rows.length > 1)
        next = 0;
    else if (previousIndex === 0 && next > 0 &&
        (rows[0]?.kind === 'setting' || promoted.includes(rows[0])))
        next = 0;
    return next;
}

// Files and folders only reach the UI through the daemon's ranked list, so a
// learned choice needs to be lifted above the rest of the merged results.
export function splitLearned(rows, counts, threshold = 2) {
    if (!counts)
        return {promoted: [], rest: rows};

    const promoted = [];
    const rest = [];
    for (const row of rows) {
        if ((counts.get(row.key) ?? 0) >= threshold)
            promoted.push(row);
        else
            rest.push(row);
    }
    return {promoted, rest};
}
