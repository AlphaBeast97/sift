// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';

import {assert, equal} from './assert.js';

const SCHEMA = 'org.gnome.shell.extensions.sift';

export function run() {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source.lookup(SCHEMA, true);
    assert(schema !== null, 'schema is installed');
    const settings = new Gio.Settings({schema_id: SCHEMA});

    equal(settings.get_int('glass-brightness'), 50);
    equal(settings.get_int('glass-light-brightness'), 50);
    equal(settings.get_string('glass-mode'), 'auto');
    equal(settings.get_string('glass-style'), 'liquid');
    equal(settings.get_int('glass-radius'), 18);
    equal(settings.get_int('glass-blur'), 100);
    equal(settings.get_boolean('animations'), true);
    equal(settings.get_string('app-order'), 'smart');
    equal(settings.get_string('app-grid-layout'), '{}');
    equal(settings.get_boolean('app-grid-hint-seen'), false);
    equal(settings.get_int('max-results'), 6);
    equal(settings.get_int('search-height'), 404);
    equal(settings.get_boolean('web-search'), false);
    equal(settings.get_string('web-search-engine'), 'duckduckgo');
    equal(settings.get_string('web-browser'), '');
    equal(settings.get_boolean('settings-search'), false);
    equal(settings.get_boolean('currency-search'), true);
    equal(settings.get_boolean('content-search'), false);
    equal(settings.get_boolean('fullscreen-guard'), true);
    equal(settings.get_boolean('grid-labels'), true);
    equal(settings.get_int('grid-icon-size'), 96);
    equal(settings.get_boolean('disable-overview'), true);
    equal(settings.get_boolean('update-check'), true);
    equal(settings.get_boolean('results-settle-dim'), false);
    equal(settings.get_strv('sift-search-shortcut').join(','), '<Control>space');
    equal(settings.get_strv('sift-apps-shortcut').join(','), '<Alt>a');
    equal(settings.get_strv('sift-workspaces-shortcut').join(','),
        '<Control><Super>Tab');

    const range = key => settings.get_range(key).recursiveUnpack()[1];

    equal(range('glass-brightness').join(','), '0,100');
    equal(range('glass-light-brightness').join(','), '0,100');
    equal(range('glass-radius').join(','), '0,32');
    equal(range('glass-blur').join(','), '0,150');
    equal(range('grid-icon-size').join(','), '64,128');
    equal(range('max-results').join(','), '4,12');
    equal(range('search-height').join(','), '144,716');

    equal(schema.list_keys().sort().join(','),
        'animations,app-grid-hint-seen,app-grid-layout,app-order,content-search,currency-search,disable-overview,fullscreen-guard,glass-blur,glass-brightness,glass-light-brightness,glass-mode,glass-radius,glass-style,grid-icon-size,grid-labels,max-results,results-settle-dim,search-height,settings-search,shell-keep-open,shell-terminal,sift-apps-shortcut,sift-search-shortcut,sift-workspaces-shortcut,update-check,web-browser,web-search,web-search-engine');
}
