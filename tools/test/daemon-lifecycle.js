// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Daemon} from '../../extension/src/daemon.js';

const BUS_NAME = 'io.github.alphabeast97.Sift';
const DBUS_NAME = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const DBUS_IFACE = 'org.freedesktop.DBus';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

async function waitFor(predicate, message, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (predicate())
            return;
        await sleep(50);
    }
    throw new Error(message);
}

function busCall(method, params) {
    return Gio.DBus.session.call_sync(DBUS_NAME, DBUS_PATH, DBUS_IFACE, method,
        params, null, Gio.DBusCallFlags.NONE, 2000, null).deepUnpack()[0];
}

function hasOwner() {
    return busCall('NameHasOwner', new GLib.Variant('(s)', [BUS_NAME]));
}

function ownerPid() {
    const owner = busCall('GetNameOwner', new GLib.Variant('(s)', [BUS_NAME]));
    return busCall('GetConnectionUnixProcessID', new GLib.Variant('(s)', [owner]));
}

const daemon = new Daemon();
daemon.enable();
await waitFor(() => daemon.available, 'the daemon starts when the extension enables');
await daemon.query('lifecycle', 5);

const firstPid = ownerPid();
GLib.spawn_command_line_sync(`kill -9 ${firstPid}`);
await waitFor(() => !daemon.available, 'the killed daemon is noticed');

// A query must activate the service again, not just fail until a reload.
const result = await daemon.query('lifecycle', 5);
assert(Array.isArray(result.files), 'the query answers after a restart');
await waitFor(() => daemon.available, 'the query reactivates the daemon');
assert(ownerPid() !== firstPid, 'the restarted daemon is a new process');

daemon.quit();
daemon.disable();
await waitFor(() => !hasOwner(), 'disabling the extension stops the daemon');

print('daemon lifecycle ok');
