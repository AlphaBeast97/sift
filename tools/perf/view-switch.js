// SPDX-License-Identifier: GPL-3.0-or-later
// Headless view-transition benchmark. Run with `make perf-views`; prints
// frame intervals for opens, switches, dirty rebuilds and grid reopens at
// blur 100/50/0. The numbers are for relative comparison: FrameMeter samples
// the main loop before each redraw and cannot see GPU blur or FBO cost.
// The headless harness can exit nonzero while tearing down after the table
// prints; that is not a failed measurement.
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {FrameMeter} from './frame-meter.js';

const UUID = 'sift@alphabeast97.github.io';
const BLURS = [100, 50, 0];
const ROUNDS = 2;
const OVER_BUDGET_MS = 18;
// 750ms hidden rebuild plus the 300ms view warm that follows it.
const REBUILD_WAIT_MS = 1200;

const now = () => GLib.get_monotonic_time() / 1000;

function median(values) {
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.floor(sorted.length / 2)];
}

function format(milliseconds) {
    return milliseconds.toFixed(1);
}

async function waitFor(predicate, message, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (predicate())
            return;
        await Scripting.sleep(20);
    }
    throw new Error(message);
}

async function settle(api) {
    await waitFor(() => !api.overlay.animating, 'the overlay settles');
    await Scripting.waitLeisure();
}

async function closeOverlay(api) {
    api.overlay.close({immediate: true});
    await Scripting.waitLeisure();
}

async function openView(api, view) {
    api.overlay.open(view);
    await settle(api);
    await Scripting.waitLeisure();
}

async function measure(api, action) {
    await Scripting.waitLeisure();
    const meter = new FrameMeter();
    meter.start();
    // The meter's first tick only sets its baseline. Give it one before the
    // action so a synchronous open or commit stall is recorded as a frame.
    await Scripting.sleep(40);
    const start = now();
    await action();
    const call = now() - start;
    await settle(api);
    meter.stop();
    return {
        call,
        ...meter.summary,
        over: meter._intervals.filter(ms => ms > OVER_BUDGET_MS).length,
    };
}

async function closedOpen(api, view, dirty = false) {
    await closeOverlay(api);
    if (dirty)
        markDirty(api);
    return measure(api, () => api.overlay.open(view));
}

// Exercise the real hidden-rebuild path instead of only setting the flag.
function markDirty(api) {
    api.workspaceView._dirty = true;
    api.workspaceView._scheduleHiddenRebuild();
}

async function switchFrom(api, from, to, {dirty = false, wait = 0} = {}) {
    await closeOverlay(api);
    await openView(api, from);
    if (dirty)
        markDirty(api);
    if (wait > 0)
        await Scripting.sleep(wait);
    return measure(api, () => api.overlay.open(to));
}

async function reopenGrid(api, lastPage) {
    await closeOverlay(api);
    await openView(api, 'grid');
    if (lastPage && api.appGrid._grid.nPages > 1)
        api.appGrid.goToPage(api.appGrid._grid.nPages - 1, false);
    await Scripting.waitLeisure();
    await closeOverlay(api);
    return measure(api, () => api.overlay.open('grid'));
}

function scenarios(api) {
    return [
        ['open grid', () => closedOpen(api, 'grid')],
        ['open workspace', () => closedOpen(api, 'workspace')],
        ['open workspace, dirty', () => closedOpen(api, 'workspace', true)],
        ['search -> grid', () => switchFrom(api, 'search', 'grid')],
        ['search -> workspace', () => switchFrom(api, 'search', 'workspace')],
        ['grid -> workspace', () => switchFrom(api, 'grid', 'workspace')],
        ['workspace -> grid', () => switchFrom(api, 'workspace', 'grid')],
        ['search -> workspace, dirty now',
            () => switchFrom(api, 'search', 'workspace', {dirty: true})],
        ['search -> workspace, rebuilt first',
            () => switchFrom(api, 'search', 'workspace',
                {dirty: true, wait: REBUILD_WAIT_MS})],
        ['reopen grid, page 0', () => reopenGrid(api, false)],
        ['reopen grid, last page', () => reopenGrid(api, true)],
    ];
}

function printRound(label, rounds) {
    const call = median(rounds.map(round => round.call));
    const p50 = median(rounds.map(round => round.p50));
    const p95 = median(rounds.map(round => round.p95));
    const max = Math.max(...rounds.map(round => round.max));
    const over = Math.max(...rounds.map(round => round.over));
    print(`| ${label} | ${format(call)}ms | ${format(p50)}ms | ` +
        `${format(p95)}ms | ${format(max)}ms | ${over} |`);
}

function blur(api, value) {
    api.settings.set_int('glass-blur', value);
    api.overlay.applySettings();
}

export async function run() {
    await waitFor(() => {
        const entry = Main.extensionManager.lookup(UUID);
        return entry?.state === ExtensionState.ACTIVE;
    }, 'the extension is active', 30000);

    const api = Extension.lookupByUUID(UUID).getTestAPI();
    await waitFor(() => !api.appGrid._chunkId &&
        api.appGrid._tiles.length === api.appGrid.itemCount &&
        api.overlay._prewarmPainted && !api.overlay._prewarming,
    'the prewarm finishes', 20000);
    await Scripting.waitLeisure();

    print('');
    print(`<!-- ${global.stage.width}x${global.stage.height}, ` +
        `${api.appGrid.itemCount} grid apps, ${ROUNDS} rounds -->`);

    for (const value of BLURS) {
        blur(api, value);
        await Scripting.waitLeisure();
        print('');
        print(`### Glass blur ${value}%`);
        print('| Scenario | call | p50 | p95 | max | frames over ' +
            `${OVER_BUDGET_MS}ms |`);
        print('| --- | ---: | ---: | ---: | ---: | ---: |');
        for (const [label, scenario] of scenarios(api)) {
            const rounds = [];
            for (let index = 0; index < ROUNDS; index++)
                rounds.push(await scenario());
            printRound(label, rounds);
        }
        await closeOverlay(api);
    }

    blur(api, 100);
}
