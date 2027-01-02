// Marking the line being played when the app plays a score
// (components/AbcDisplay.vue). The SFC's <script> with faked imports, driven
// against a fake `this`. The real thing in a browser: test/e2e/play-line.mjs.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-abc-play-line');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
}

await mkdir(tmpDir, { recursive: true });
await writeFile(path.join(tmpDir, 'store.mjs'), `
export default { userSettings: {}, updateUserSettings(s) { this.saved = { ...s }; } };`);
await writeFile(path.join(tmpDir, 'bus.mjs'), `
const handlers = [];
export default { $on(n, f) { handlers.push([n, f]); }, $off() {}, $emit(n) { handlers.forEach(([m, f]) => m === n && f()); } };`);
await writeFile(path.join(tmpDir, 'playSound.mjs'), 'export const playSound = {}; export function setPlaySound() {}');
await writeFile(path.join(tmpDir, 'empty.mjs'), 'export default {};');

const sfc = await readFile(path.join(srcDir, 'components', 'AbcDisplay.vue'), 'utf8');
let source = sfc.slice(sfc.indexOf('<script>') + 8, sfc.indexOf('</script>'));
for (const [from, to] of [
    ["from '@/services/store.js'", "from './store.mjs'"],
    ["from 'abcjs'", "from './empty.mjs'"],
    ["from '@/eventBus'", "from './bus.mjs'"],
    ["from '@/services/mic.js'", "from './empty.mjs'"],
    ["from '@/services/playSound.js'", "from './playSound.mjs'"],
    ["from '@/services/practiceFollow.js'", "from './empty.mjs'"],
]) {
    assert.ok(source.includes(from), `expected ${from} in the SFC`);
    source = source.replace(from, to);
}
source = source
    .replace(/import \{([^}]*)\} from '@mdi\/js';/, (_, names) => names.split(',').map(n => `const ${n.trim()} = '';`).join(' '))
    .replace(/import \{([^}]*)\} from '@\/js\/[^']*';/g, (_, names) => names.split(',').map(n => `const ${n.trim()} = () => {};`).join(' '));
await writeFile(path.join(tmpDir, 'display.mjs'), source);
const component = (await import(path.join(tmpDir, 'display.mjs'))).default;
const store = (await import(path.join(tmpDir, 'store.mjs'))).default;
const bus = (await import(path.join(tmpDir, 'bus.mjs'))).default;

globalThis.window = { requestAnimationFrame: () => 1, cancelAnimationFrame() {} };

function playing({ on = true, followLine = null } = {}) {
    store.userSettings = { liveAutoCenter: on };
    const vm = { followLine, followAutoScroll: true, canListen: true, listening: false, $refs: {}, listens: 0, $emit(name) { if (name === 'listen') vm.listens++; } };
    for (const [name, fn] of Object.entries(component.methods)) vm[name] = fn.bind(vm);
    Object.assign(vm, component.data.call(vm));
    for (const name of ['markedLine', 'scrollsToLine', 'appPlaying', 'followOn']) {
        Object.defineProperty(vm, name, { get: component.computed[name].bind(vm) });
    }
    Object.assign(vm, { paused: false, midiBuffer: {}, audioContext: {}, seconds: 0 });
    vm._audioElapsedSeconds = () => vm.seconds;
    vm.playbackTimer = { stop() {}, noteTimings: [0, 1, 2, 3].map(line => ({ type: 'event', milliseconds: line * 1000, line })) };
    vm.at = seconds => { vm.seconds = seconds; vm._syncPlaybackTimerToAudio(); return vm.markedLine; };
    bus.$on('markLineChanged', vm._readMarkLine);
    return vm;
}

await test('the line follows the sound, and back to the top on a repeat', () => {
    const vm = playing();
    assert.deepEqual([0.1, 1.1, 2.5, 3.1, 0].map(vm.at), [0, 1, 2, 3, 0]);
});

await test('nothing is marked when the setting is off', () => {
    assert.equal(playing({ on: false }).at(1.1), null);
});

await test('stopping clears the line', () => {
    const vm = playing();
    vm.at(1.1);
    vm._stopPlaybackTimer();
    assert.equal(vm.markedLine, null);
});

await test('the button saves the live view\'s setting, and every score follows it', () => {
    const vm = playing({ on: false });
    const other = playing({ on: false });
    other.at(2.5);
    vm.toggleFollow();
    assert.equal(vm.listens, 0, 'the microphone is not for the app\'s own playing');
    assert.equal(store.saved.liveAutoCenter, true);
    assert.equal(other.markedLine, 2);
});

await test('Follow listens to the user only while the app is not playing', () => {
    const vm = playing();
    vm.at(1.1);
    vm.paused = true;
    assert.equal(vm.followOn, true, 'paused is still the app\'s turn');
    vm._stopPlaybackTimer();
    assert.equal(vm.followOn, false, 'nobody is being followed');
    vm.toggleFollow();
    assert.equal(vm.listens, 1);
    assert.equal(store.userSettings.liveAutoCenter, true, 'the setting is left alone');
    vm.canListen = false;
    vm.toggleFollow();
    assert.deepEqual([vm.listens, store.userSettings.liveAutoCenter], [1, false]);
});

await test('a line the page asks for comes first, whatever the setting', () => {
    for (const on of [true, false]) assert.equal(playing({ on, followLine: 3 }).at(0), 3);
});

await test('the page stays where it is after a scroll by hand, and while paused', () => {
    const vm = playing();
    vm.at(1.1);
    assert.equal(vm.scrollsToLine, true);
    vm._holdPlayScroll();
    assert.equal(vm.scrollsToLine, false);
    vm._releasePlayScroll();
    vm.paused = true;
    assert.equal(vm.scrollsToLine, false);
    vm._holdPlayScroll();
    vm.paused = false;
    assert.equal(vm.scrollsToLine, true, 'the tap on ▶ itself is not a scroll');
});

await rm(tmpDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
