// SPDX-License-Identifier: GPL-3.0-or-later
const COUNT_FORMAT = new Intl.NumberFormat();

export function formatCount(value) {
    return COUNT_FORMAT.format(Number.isFinite(value) ? value : 0);
}

export function formatBytes(bytes) {
    const value = Number.isFinite(bytes) ? bytes : 0;
    if (value >= 1_000_000_000)
        return `${(value / 1_000_000_000).toFixed(1)} GB`;
    return `${Math.round(value / 1_000_000)} MB`;
}

export function nameIndexText(status) {
    if (status.state === 'starting' || status.state === 'indexing')
        return `Building the index… ${formatCount(status.indexed)} entries so far.`;
    const parts = [`${formatCount(status.indexed)} entries`];
    if (status.truncated)
        parts.push('entry limit reached');
    if (status.watcher !== 'ok')
        parts.push('change watching is degraded');
    return parts.join(' · ');
}

export function contentIndexText(status) {
    const files = formatCount(status.content_files);
    const used = formatBytes(status.content_bytes);
    const limit = formatBytes(status.content_limit_bytes);
    switch (status.content) {
        case 'off':
            return 'Off. Turn on Search inside files under Search → File contents.';
        case 'unavailable':
            return 'Unavailable. Run sift --doctor or check the journal.';
        case 'indexing':
            return `Indexing… ${files} files, ${used} of ${limit}.`;
        case 'ready': {
            const text = `${files} files, ${used} of ${limit}`;
            return status.content_truncated
                ? `${text} · budget reached; new files are skipped` : text;
        }
        default:
            return 'Unknown. Run sift --doctor.';
    }
}

export function watcherText(status) {
    switch (status.watcher) {
        case 'ok':
            return 'Live. File changes update the index automatically.';
        case 'partial':
            return 'Watching only part of the tree; some changes may be missed.';
        case 'unavailable':
            return 'Unavailable; the index will not update. Run sift --doctor.';
        default:
            return 'Unknown. Run sift --doctor.';
    }
}
