// SPDX-License-Identifier: GPL-3.0-or-later

// Window search is an all-tokens substring match over titles and app names.
// There are only a handful of windows, so lowercasing per keystroke is free.
export function windowMatches(query, title, appName = '') {
    const tokens = query.trim().toLocaleLowerCase().split(/\s+/)
        .filter(Boolean);
    if (tokens.length === 0)
        return true;

    const haystack = `${title ?? ''} ${appName}`.toLocaleLowerCase();
    return tokens.every(token => haystack.includes(token));
}
