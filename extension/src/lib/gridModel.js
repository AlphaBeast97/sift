// SPDX-License-Identifier: GPL-3.0-or-later

// The app grid layout is stored as JSON in one GSettings key. Folders own
// app ids; order lists top-level apps and folders by key.
export function emptyGridLayout() {
    return {folders: [], order: []};
}

export function appKey(id) {
    return `app:${id}`;
}

export function folderKey(id) {
    return `folder:${id}`;
}

function cleanName(name, fallback = 'New Folder') {
    const text = typeof name === 'string' ? name.trim() : '';
    return text || fallback;
}

// Drops unknown apps, duplicate folder membership and one-app folders.
// `appIds` may be null while reading settings, before the app list exists.
export function normalizeGridLayout(layout, appIds = null) {
    const known = appIds === null ? null : new Set(appIds);
    const claimed = new Set();
    const folders = [];
    const dissolved = new Map();

    for (const folder of Array.isArray(layout?.folders) ? layout.folders : []) {
        if (typeof folder?.id !== 'string' || folder.id === '')
            continue;
        const apps = [];
        for (const id of Array.isArray(folder.apps) ? folder.apps : []) {
            if (typeof id !== 'string' || id === '' || claimed.has(id) ||
                (known !== null && !known.has(id)))
                continue;
            claimed.add(id);
            apps.push(id);
        }

        if (apps.length >= 2)
            folders.push({id: folder.id, name: cleanName(folder.name), apps});
        else if (apps.length === 1)
            dissolved.set(folder.id, apps[0]);
    }

    const folderIds = new Set(folders.map(folder => folder.id));
    const order = [];
    const seen = new Set();
    const add = key => {
        if (seen.has(key))
            return;
        seen.add(key);
        order.push(key);
    };
    for (const key of Array.isArray(layout?.order) ? layout.order : []) {
        if (typeof key !== 'string')
            continue;
        if (key.startsWith('folder:')) {
            const id = key.slice(7);
            if (folderIds.has(id))
                add(key);
            else if (dissolved.has(id))
                add(appKey(dissolved.get(id)));
        } else if (key.startsWith('app:')) {
            const id = key.slice(4);
            if (known !== null && !known.has(id))
                continue;
            add(key);
        }
    }

    return {folders, order};
}

export function parseGridLayout(text) {
    try {
        const data = JSON.parse(text);
        return normalizeGridLayout({
            folders: data?.folders,
            order: data?.order,
        });
    } catch {
        return emptyGridLayout();
    }
}

export function serializeGridLayout(layout) {
    return JSON.stringify(normalizeGridLayout(layout));
}

function folderOf(layout, appId) {
    return layout.folders.find(folder => folder.apps.includes(appId)) ?? null;
}

function withOrder(layout, order) {
    return {folders: layout.folders, order};
}

function insertKeyAfter(order, after, key) {
    if (order.length === 0)
        return order;
    const index = order.indexOf(after);
    if (index < 0)
        return [...order, key];
    return [...order.slice(0, index + 1), key, ...order.slice(index + 1)];
}

// The folder takes the target app's place, so Smart still ranks the folder by
// the best member that made the user drop onto it.
export function createFolder(layout, sourceId, targetId, {id, name = 'New Folder'} = {}) {
    if (!id || sourceId === targetId || folderOf(layout, sourceId) ||
        folderOf(layout, targetId))
        return layout;

    const targetIndex = layout.order.indexOf(appKey(targetId));
    const sourceIndex = layout.order.indexOf(appKey(sourceId));
    const insertAt = targetIndex >= 0 ? targetIndex : sourceIndex;
    let order = layout.order.filter(key =>
        key !== appKey(targetId) && key !== appKey(sourceId));
    if (insertAt >= 0) {
        const before = layout.order.slice(0, insertAt)
            .filter(key => key !== appKey(sourceId)).length;
        order = [...order.slice(0, before), folderKey(id), ...order.slice(before)];
    }

    return {
        folders: [...layout.folders, {
            id, name: cleanName(name), apps: [targetId, sourceId],
        }],
        order,
    };
}

export function addToFolder(layout, folderId, appId) {
    const folder = layout.folders.find(item => item.id === folderId);
    if (!folder || folder.apps.includes(appId) || folderOf(layout, appId))
        return layout;

    return {
        folders: layout.folders.map(item => item.id === folderId
            ? {...item, apps: [...item.apps, appId]}
            : item),
        order: layout.order.filter(key => key !== appKey(appId)),
    };
}

export function removeFromFolder(layout, folderId, appId) {
    const folder = layout.folders.find(item => item.id === folderId);
    if (!folder || !folder.apps.includes(appId))
        return layout;

    const apps = folder.apps.filter(id => id !== appId);
    if (apps.length >= 2) {
        const folders = layout.folders.map(item => item.id === folderId
            ? {...item, apps}
            : item);
        return {
            folders,
            order: insertKeyAfter(layout.order, folderKey(folderId),
                appKey(appId)),
        };
    }

    const folders = layout.folders.filter(item => item.id !== folderId);
    let order = layout.order.filter(key => key !== folderKey(folderId));
    if (layout.order.includes(folderKey(folderId))) {
        const index = layout.order.indexOf(folderKey(folderId));
        const replacement = apps.length === 1
            ? [appKey(apps[0]), appKey(appId)]
            : [appKey(appId)];
        order = [...order.slice(0, index), ...replacement, ...order.slice(index)];
    }
    return withOrder({folders}, order);
}

export function renameFolder(layout, folderId, name) {
    return {
        folders: layout.folders.map(folder => folder.id === folderId
            ? {...folder, name: cleanName(name, folder.name)}
            : folder),
        order: layout.order,
    };
}

export function reorderFolderApp(layout, folderId, appId, targetId, after = false) {
    const folder = layout.folders.find(item => item.id === folderId);
    if (!folder || appId === targetId || !folder.apps.includes(appId) ||
        !folder.apps.includes(targetId))
        return layout;

    const apps = folder.apps.filter(id => id !== appId);
    let index = apps.indexOf(targetId);
    if (index < 0)
        return layout;
    if (after)
        index++;
    apps.splice(index, 0, appId);

    return {
        folders: layout.folders.map(item => item.id === folderId
            ? {...item, apps}
            : item),
        order: layout.order,
    };
}

// Builds the visible tiles. With a natural sort, a folder appears where its
// best-ranked member would be; with Custom, the stored order wins.
export function orderGridItems(sortedApps, layout, custom = false) {
    const folders = layout?.folders ?? [];
    const folderById = new Map(folders.map(folder => [folder.id, folder]));
    const appFolder = new Map();
    for (const folder of folders) {
        for (const id of folder.apps)
            appFolder.set(id, folder.id);
    }

    const records = new Map(sortedApps.map(record => [record.id, record]));
    const placed = new Set();
    const items = [];

    const pushApp = record => {
        if (!record || appFolder.has(record.id))
            return;
        items.push({
            type: 'app',
            id: record.id,
            name: record.name,
            record,
        });
    };
    const pushFolder = folder => {
        if (!folder || placed.has(folder.id))
            return;
        const members = folder.apps
            .map(id => records.get(id))
            .filter(Boolean);
        if (members.length < 2)
            return;
        placed.add(folder.id);
        items.push({
            type: 'folder',
            id: folderKey(folder.id),
            name: folder.name,
            folder,
            records: members,
        });
    };

    if (!custom) {
        for (const record of sortedApps) {
            const folderId = appFolder.get(record.id);
            if (folderId)
                pushFolder(folderById.get(folderId));
            else
                pushApp(record);
        }
        return items;
    }

    const seen = new Set();
    for (const key of layout?.order ?? []) {
        if (key.startsWith('folder:')) {
            pushFolder(folderById.get(key.slice(7)));
        } else if (key.startsWith('app:')) {
            const record = records.get(key.slice(4));
            pushApp(record);
            if (record)
                seen.add(record.id);
        }
    }
    for (const record of sortedApps) {
        if (!seen.has(record.id))
            pushApp(record);
    }
    for (const folder of folders)
        pushFolder(folder);
    return items;
}
