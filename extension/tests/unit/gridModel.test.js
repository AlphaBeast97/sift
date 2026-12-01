// SPDX-License-Identifier: GPL-3.0-or-later
import {assert, equal} from './assert.js';
import {
    addToFolder,
    appKey,
    createFolder,
    emptyGridLayout,
    folderKey,
    normalizeGridLayout,
    orderGridItems,
    parseGridLayout,
    removeFromFolder,
    renameFolder,
    reorderFolderApp,
    serializeGridLayout,
} from '../../src/lib/gridModel.js';

const app = (id, name) => ({id, name});
const apps = () => [
    app('a.desktop', 'Alpha'),
    app('b.desktop', 'Beta'),
    app('c.desktop', 'Charlie'),
    app('d.desktop', 'Delta'),
];

function ids(items) {
    return items.map(item => item.id).join(',');
}

export function run() {
    equal(parseGridLayout('nope').folders.length, 0, 'bad JSON is empty');
    equal(parseGridLayout('{"folders":[]}').order.length, 0, 'missing order');

    // A one-app folder is not a folder.
    const dissolved = parseGridLayout(JSON.stringify({
        folders: [{id: 'f', name: 'One', apps: ['a.desktop']}],
        order: [appKey('a.desktop'), folderKey('f')],
    }));
    equal(dissolved.folders.length, 0, 'one-app folders dissolve on load');
    equal(dissolved.order.join(','), appKey('a.desktop'),
        'a dissolved folder leaves its app in place');

    equal(serializeGridLayout({
        folders: [{id: 'f', name: ' Pair ', apps: ['a.desktop', 'b.desktop']}],
        order: [],
    }), '{"folders":[{"id":"f","name":"Pair","apps":["a.desktop","b.desktop"]}],"order":[]}',
    'layout serializes folder names');

    const normalized = normalizeGridLayout({
        folders: [
            {id: 'f', name: 'Pair', apps: ['a.desktop', 'gone.desktop']},
            {id: 'g', name: 'Duplicate', apps: ['a.desktop', 'b.desktop']},
        ],
        order: [appKey('a.desktop'), folderKey('g'), appKey('z.desktop')],
    }, ['a.desktop', 'b.desktop']);
    equal(normalized.folders.length, 0, 'missing and duplicate members dissolve');
    equal(ids(orderGridItems(apps(), normalized)), 'a.desktop,b.desktop,c.desktop,d.desktop',
        'dissolved apps return to the grid');

    // Ordering: a folder sits where its best member would.
    const folderLayout = {
        folders: [{id: 'f', name: 'Pair', apps: ['b.desktop', 'd.desktop']}],
        order: [],
    };
    const natural = orderGridItems(apps(), folderLayout);
    equal(ids(natural), 'a.desktop,folder:f,c.desktop',
        'folders take their best member position');
    assert(natural[1].type === 'folder' && natural[1].records.length === 2,
        'the folder item holds its member records');
    equal(natural[1].name, 'Pair', 'folder items carry the folder name');

    // Custom order wins, then missing apps and folders are appended.
    const custom = {
        folders: [
            {id: 'f', name: 'Pair', apps: ['a.desktop', 'b.desktop']},
            {id: 'g', name: 'Other', apps: ['c.desktop', 'd.desktop']},
        ],
        order: [folderKey('g'), appKey('a.desktop'), folderKey('f')],
    };
    equal(ids(orderGridItems(apps(), custom, true)), 'folder:g,folder:f',
        'custom order skips apps inside folders');

    const customTail = {
        folders: [],
        order: [appKey('d.desktop')],
    };
    equal(ids(orderGridItems(apps(), customTail, true)),
        'd.desktop,a.desktop,b.desktop,c.desktop',
        'assets missing from custom order append in sorted order');

    // Folder creation takes the target slot and removes the dragged app.
    const base = {folders: [], order: [
        appKey('a.desktop'), appKey('b.desktop'), appKey('c.desktop'),
    ]};
    const created = createFolder(base, 'c.desktop', 'b.desktop',
        {id: 'new', name: 'New Folder'});
    equal(created.folders[0].apps.join(','), 'b.desktop,c.desktop',
        'the drop target leads the folder');
    equal(created.order.join(','),
        `${appKey('a.desktop')},${folderKey('new')}`,
        'the folder replaces the target and the source is gone');

    const noOrder = createFolder(emptyGridLayout(), 'a.desktop', 'b.desktop',
        {id: 'f'});
    equal(noOrder.order.length, 0, 'folder creation does not invent an order');
    equal(noOrder.folders[0].name, 'New Folder', 'folders get a default name');

    // Adding and removing members.
    const ate = addToFolder(created, 'new', 'a.desktop');
    equal(ate.folders[0].apps.join(','), 'b.desktop,c.desktop,a.desktop',
        'an app joins the folder');
    assert(!ate.order.includes(appKey('a.desktop')),
        'a grouped app leaves the top-level order');

    const left = removeFromFolder(ate, 'new', 'a.desktop');
    equal(left.folders[0].apps.join(','), 'b.desktop,c.desktop',
        'removing one member keeps the folder');
    equal(left.order.join(','),
        `${folderKey('new')},${appKey('a.desktop')}`,
        'the removed app returns next to its folder');

    const one = removeFromFolder(left, 'new', 'c.desktop');
    equal(one.folders.length, 0, 'a one-app folder dissolves');
    equal(one.order.join(','),
        `${appKey('b.desktop')},${appKey('c.desktop')},${appKey('a.desktop')}`,
        'both apps return to the top level where the folder was');

    const renamed = renameFolder(left, 'new', '  Games  ');
    equal(renamed.folders[0].name, 'Games', 'folder names are trimmed');
    equal(renameFolder(renamed, 'new', '   ').folders[0].name, 'Games',
        'an empty name keeps the old one');

    // Folder contents keep their own order.
    const reordered = reorderFolderApp(created, 'new', 'c.desktop', 'b.desktop');
    equal(reordered.folders[0].apps.join(','), 'c.desktop,b.desktop',
        'apps reorder inside a folder');
    const after = reorderFolderApp(created, 'new', 'c.desktop', 'b.desktop', true);
    equal(after.folders[0].apps.join(','), 'b.desktop,c.desktop',
        'inserting after a folder neighbour works');
}
