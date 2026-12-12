import {run as appScore} from './appScore.test.js';
import {run as format} from './format.test.js';
import {run as fullscreen} from './fullscreen.test.js';
import {run as geometry} from './geometry.test.js';
import {run as glassParams} from './glassParams.test.js';
import {run as gridMath} from './gridMath.test.js';
import {run as gridModel} from './gridModel.test.js';
import {run as keys} from './keys.test.js';
import {run as merge} from './merge.test.js';
import {run as pasteKeys} from './pasteKeys.test.js';
import {run as releaseNotes} from './releaseNotes.test.js';
import {run as settingsSearch} from './settingsSearch.test.js';
import {run as shellCommand} from './shellCommand.test.js';
import {run as shortcuts} from './shortcuts.test.js';
import {run as spring} from './spring.test.js';
import {run as stats} from './stats.test.js';
import {run as statusText} from './statusText.test.js';
import {run as usage} from './usage.test.js';
import {run as update} from './update.test.js';
import {run as webSearch} from './webSearch.test.js';
import {run as windowFilter} from './windowFilter.test.js';
import {run as windowStack} from './windowStack.test.js';

const tests = [
    ['stats', stats],
    ['statusText', statusText],
    ['geometry', geometry],
    ['keys', keys],
    ['appScore', appScore],
    ['format', format],
    ['fullscreen', fullscreen],
    ['glassParams', glassParams],
    ['merge', merge],
    ['pasteKeys', pasteKeys],
    ['settingsSearch', settingsSearch],
    ['shellCommand', shellCommand],
    ['shortcuts', shortcuts],
    ['spring', spring],
    ['gridMath', gridMath],
    ['gridModel', gridModel],
    ['usage', usage],
    ['update', update],
    ['releaseNotes', releaseNotes],
    ['webSearch', webSearch],
    ['windowFilter', windowFilter],
    ['windowStack', windowStack],
];

for (const [name, run] of tests) {
    run();
    print(`ok ${name}`);
}
