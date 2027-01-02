// The app-wide live view: services/liveView.js (opening it from anywhere) and
// components/LiveViewHost.vue (the one overlay, mounted in App.vue).
//
// Run with:  node app/test/liveView.test.mjs
//
// The live view is independent of the session: it only LISTENS. What matters:
//
//   1. Opening it never creates, resumes or saves a session.
//   2. It opens only over a microphone that opened — a full-screen score
//      would hide the reason — and a double tap opens one microphone.
//   3. Closing it hands the microphone back (the service keeps it if a
//      Session Capture is running).
//   5. While a recording plays it follows THAT, from the session's tune list,
//      with no microphone; the microphone needs a tap once playback stops.
//   4. It shows the LISTENER's list, and opening shows that list as it is now.
//
// Same approach as sessionAnalysisView.test.mjs: rewrite imports to fakes and
// drive the module / the component's options object with no Vue runtime.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { loadSessionAnalysisModule, sessionAnalysisTmpDir } from './helpers/loadSessionAnalysis.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-live-view');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ✗ ${name}`);
        console.error(`      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
}

const FAKE_VUE = `export default { observable(o) { return o; } };`;

const FAKE_LIVE = `
export const __calls = [];
export const __next = { activateThrows: false, gate: null };
const service = {
    isListening: false,
    isRunning: false,
    sessionId: null,
    liveDetections: [],
    detections: [],
    async setLiveViewActive(active) {
        __calls.push(['setLiveViewActive', active]);
        if (!active) { if (!this.isRunning) this.isListening = false; return; }
        if (__next.gate) await __next.gate;
        if (__next.activateThrows) throw new Error('NotAllowedError');
        this.isListening = true;
    },
};
export function __reset() {
    __calls.length = 0;
    Object.assign(__next, { activateThrows: false, gate: null });
    Object.assign(service, { isListening: false, isRunning: false, sessionId: null, liveDetections: [], detections: [] });
}
export default service;
`;

const FAKE_BACKEND = `
export const __state = { ready: true };
export default { async indexReady() { return __state.ready; } };
`;

const FAKE_FOLLOW = `
export const __state = { cleared: 0 };
export function clearLastShown() { __state.cleared++; }
`;

const FAKE_PLAYER_HOST = `
export const playerHost = {};
export const __player = { calls: [], currentSeconds: 61.7, error: '' };
for (const name of ['pause', 'togglePlay', 'seekBy', 'skipTune', 'setPlaybackRate', 'toggleLoop']) {
    __player[name] = (...args) => {
        __player.calls.push([name, ...args]);
        if (name === 'pause') playerHost.playback.playing = false;
    };
}
export function sessionPlayer() { return __player; }
export function __resetPlayer() {
    __player.calls.length = 0;
    Object.assign(playerHost, {
        sessionName: '', detections: [], engaged: false,
        playback: { playing: false, detectionId: null, label: '', inTune: false, ended: false },
    });
}
__resetPlayer();
`;

const FAKE_EVENTBUS = `
export const __handlers = {};
export default {
    $on(name, fn) { (__handlers[name] = __handlers[name] || []).push(fn); },
    $off(name, fn) { __handlers[name] = (__handlers[name] || []).filter(h => h !== fn); },
};
export function __fire(name, ...args) { for (const fn of (__handlers[name] || []).slice()) fn(...args); }
`;

async function rewrite(file, replacements, out) {
    let source = await readFile(file, 'utf8');
    if (file.endsWith('.vue')) {
        source = source.slice(source.indexOf('<script>') + '<script>'.length, source.indexOf('</script>'));
    }
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected ${JSON.stringify(from)} in ${path.basename(file)}`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, out), source);
}

await mkdir(tmpDir, { recursive: true });
await loadSessionAnalysisModule();
await writeFile(path.join(tmpDir, 'fake-vue.mjs'), FAKE_VUE);
await writeFile(path.join(tmpDir, 'fake-live.mjs'), FAKE_LIVE);
await writeFile(path.join(tmpDir, 'fake-backend.mjs'), FAKE_BACKEND);
await writeFile(path.join(tmpDir, 'fake-follow.mjs'), FAKE_FOLLOW);
await writeFile(path.join(tmpDir, 'fake-player-host.mjs'), FAKE_PLAYER_HOST);
await writeFile(path.join(tmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
await writeFile(path.join(tmpDir, 'fake-component.mjs'), `export default { name: 'stub' };`);
await rewrite(path.join(srcDir, 'services', 'liveView.js'), [
    ["from 'vue'", "from './fake-vue.mjs'"],
    ["from './liveAnalysis.js'", "from './fake-live.mjs'"],
    ["from './backend.js'", "from './fake-backend.mjs'"],
    ["from '@/js/liveScoreFollow.mjs'", "from './fake-follow.mjs'"],
    ["from './sessionPlayerHost.js'", "from './fake-player-host.mjs'"],
    ["from '@/js/recordingFollow.mjs'", `from '${path.join(srcDir, 'js', 'recordingFollow.mjs')}'`],
], 'liveView.mjs');
await rewrite(path.join(srcDir, 'components', 'LiveViewHost.vue'), [
    ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
    ["from '@/services/liveAnalysis.js'", "from './fake-live.mjs'"],
    ["from '@/components/LiveScoreFollow.vue'", "from './fake-component.mjs'"],
    ["from '@/services/liveView.js'", "from './liveView.mjs'"],
    ["from '@/services/sessionPlayerHost.js'", "from './fake-player-host.mjs'"],
    ["import { navigation } from '@/router/index.js';", "const navigation = globalThis.__navigation;"],
    ["from '@/js/recordingFollow.mjs'", `from '${path.join(srcDir, 'js', 'recordingFollow.mjs')}'`],
    // Real: the host must build the same rows the Session Tools table does.
    ["from '@/js/sessionAnalysis.js'", `from '${path.join(sessionAnalysisTmpDir, 'sessionAnalysis.mjs')}'`],
], 'host.mjs');

const view = await import(path.join(tmpDir, 'liveView.mjs'));
const live = await import(path.join(tmpDir, 'fake-live.mjs'));
const backend = await import(path.join(tmpDir, 'fake-backend.mjs'));
const follow = await import(path.join(tmpDir, 'fake-follow.mjs'));
const bus = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
const host = await import(path.join(tmpDir, 'fake-player-host.mjs'));

function reset() {
    live.__reset();
    host.__resetPlayer();
    for (const k of Object.keys(bus.__handlers)) delete bus.__handlers[k];
    backend.__state.ready = true;
    follow.__state.cleared = 0;
    Object.assign(view.liveView, { open: false, source: 'mic', starting: false, error: '' });
}
const starts = () => live.__calls.filter(c => Array.isArray(c) && c[0] === 'startForFollow');

console.log('\nopenLiveView — one tap from anywhere, listening only');

const activations = () => live.__calls.filter(c => c[0] === 'setLiveViewActive' && c[1] === true);

await test('opens the score over a listener, and never touches a session', async () => {
    reset();
    await view.openLiveView();
    assert.equal(activations().length, 1);
    assert.equal(view.liveView.open, true);
    assert.equal(view.liveView.starting, false);
    assert.equal(live.default.sessionId, null, 'no session was created');
    assert.equal(follow.__state.cleared, 1, 'a fresh listening run forgets what the overlay last showed');
});

await test('joining a listener that is already running keeps the overlay state', async () => {
    reset();
    live.default.isListening = true;
    live.default.isRunning = true;
    live.default.sessionId = 'session-capturing';
    await view.openLiveView();
    assert.equal(view.liveView.open, true);
    assert.equal(follow.__state.cleared, 0);
    assert.equal(live.default.sessionId, 'session-capturing', 'the capture is left exactly as it was');
});

await test('no usable tune index: says so, listens to nothing', async () => {
    reset();
    backend.__state.ready = false;
    await view.openLiveView();
    assert.equal(activations().length, 0);
    assert.equal(view.liveView.open, false);
    assert.ok(view.liveView.error);
});

await test('a refused microphone shows the error instead of an empty score', async () => {
    reset();
    live.__next.activateThrows = true;
    await view.openLiveView();
    assert.equal(view.liveView.open, false);
    assert.match(view.liveView.error, /microphone/i);
    assert.equal(view.liveView.starting, false);
});

await test('a double tap opens one microphone', async () => {
    reset();
    let release;
    live.__next.gate = new Promise(r => { release = r; });
    const first = view.openLiveView();
    const second = view.openLiveView();
    await new Promise(r => setTimeout(r, 0));
    release();
    await Promise.all([first, second]);
    assert.equal(activations().length, 1);
    assert.equal(view.liveView.open, true);
});

await test('closing hands the microphone back', async () => {
    reset();
    await view.openLiveView();
    await view.closeLiveView();
    assert.equal(view.liveView.open, false);
    assert.deepEqual(live.__calls[live.__calls.length - 1], ['setLiveViewActive', false]);
    assert.equal(live.default.isListening, false);
});

await test('opening clears an earlier error', async () => {
    reset();
    view.liveView.error = 'old';
    await view.openLiveView();
    assert.equal(view.liveView.error, '');
});

console.log('\nLiveViewHost — the one overlay');

const navigation = globalThis.__navigation = { popping: false, isPopping() { return this.popping; } };

async function mountHost() {
    for (const k of Object.keys(bus.__handlers)) delete bus.__handlers[k];
    const component = (await import(`${path.join(tmpDir, 'host.mjs')}?v=${Math.random()}`)).default;
    const vm = { $route: { name: 'search' }, pushed: [] };
    vm.$router = {
        push: (to) => { vm.pushed.push(to); return Promise.resolve(); },
        beforeEach: (guard) => { vm.guard = guard; return () => { vm.guard = null; }; },
    };
    Object.assign(vm, component.data.call(vm));
    for (const [name, fn] of Object.entries(component.methods)) vm[name] = fn.bind(vm);
    for (const [name, fn] of Object.entries(component.computed)) {
        Object.defineProperty(vm, name, { get: fn.bind(vm), configurable: true });
    }
    component.created.call(vm);
    return { vm, component };
}

const DETECTION = { id: 'd1', tuneId: 7, settingId: 70, title: 'The Kesh', startSeconds: 12, bestScore: 0.8, alternatives: [] };

await test('Back closes an open view instead of changing the page under it', async () => {
    reset();
    const { vm } = await mountHost();
    const go = popping => { let answer; navigation.popping = popping; vm.guard({}, {}, a => { answer = a; }); return answer; };
    assert.equal(go(true), undefined, 'closed: Back goes back');
    await view.openLiveView();
    assert.equal(go(false), undefined, 'a link still leads on');
    assert.equal(view.liveView.open, true);
    assert.equal(go(true), false);
    assert.equal(view.liveView.open, false);
});

await test('updates become rows with selectable options, as in the tune table', async () => {
    reset();
    const { vm } = await mountHost();
    bus.__fire('liveViewUpdate', [DETECTION]);
    assert.equal(vm.detections.length, 1);
    assert.equal(vm.detections[0].tuneOptions.length, 1, 'the follow view reads tuneOptions');
    assert.equal(vm.detections[0].selectedTuneId, 7);
});

await test('opening reads the list as it is now, not the last update it saw', async () => {
    reset();
    const { vm, component } = await mountHost();
    live.default.liveDetections = [DETECTION];
    live.default.detections = [];
    component.watch['liveView.open'].call(vm, true);
    assert.equal(vm.detections.length, 1, 'the listener\'s list, not the session\'s');
    assert.equal(vm.detections.length, 1);
});

await test('the listener stopping under it closes the overlay', async () => {
    reset();
    await mountHost();
    view.liveView.open = true;
    bus.__fire('liveListeningStopped');
    assert.equal(view.liveView.open, false);
});

await test('a session Pause does not close it', async () => {
    reset();
    await mountHost();
    view.liveView.open = true;
    bus.__fire('liveAnalysisStopped');
    assert.equal(view.liveView.open, true, 'the live view is independent of the capture');
});

await test('the close button releases the listener', async () => {
    reset();
    const { vm } = await mountHost();
    await view.openLiveView();
    await vm.close();
    assert.equal(view.liveView.open, false);
    assert.equal(live.default.isListening, false);
});

await test('opening the tune page closes the view and names the exact version', async () => {
    reset();
    const { vm } = await mountHost();
    await view.openLiveView();
    vm.openTune({ tuneID: 7, settingID: 70, displayName: 'The Kesh' });
    assert.equal(view.liveView.open, false);
    assert.deepEqual(vm.pushed, [{ name: 'tune', query: { tuneID: '7', settingID: '70', displayName: 'The Kesh' } }]);
});

await test('leaving the app unsubscribes', async () => {
    reset();
    const { vm, component } = await mountHost();
    component.beforeDestroy.call(vm);
    for (const name of ['liveViewUpdate', 'liveListeningStopped']) {
        assert.equal((bus.__handlers[name] || []).length, 0, name);
    }
});

console.log('\nFollowing a session recording');

const playing = (over = {}) => Object.assign(host.playerHost.playback, { playing: true, detectionId: 'a', inTune: true }, over);
const TUNES = [
    { id: 'a', tuneId: 7, settingId: 70, title: 'The Kesh', startSeconds: 0, bestScore: 0.8, alternatives: [] },
    { id: 'b', tuneId: 8, settingId: 80, title: 'Wrong', startSeconds: 60, bestScore: 0.6,
        alternatives: [{ tuneId: 9, settingId: 90, title: 'Right', score: 0.5, dataset: 'folkwiki' }],
        selectedTuneId: 9, selectedSettingId: '90', selectedTitle: 'Right', dataset: 'thesession' },
];

await test('a playing recording is followed with no microphone, even without a tune index', async () => {
    reset();
    playing();
    backend.__state.ready = false;
    await view.openLiveView();
    assert.equal(view.liveView.open, true);
    assert.equal(view.liveView.source, 'recording');
    assert.equal(live.__calls.length, 0);
});

await test('paused: the recording while its player is open, the room otherwise', async () => {
    reset();
    host.playerHost.engaged = true;
    await view.openLiveView();
    assert.equal(view.liveView.source, 'recording');
    reset();
    await view.openLiveView();
    assert.equal(view.liveView.source, 'mic');
    reset();
    host.playerHost.engaged = true;
    live.default.isRunning = live.default.isListening = true;
    await view.openLiveView();
    assert.equal(view.liveView.source, 'mic', 'a running Session Capture is about the room');
});

await test('playback stopping never opens the microphone; the tap does', async () => {
    reset();
    playing();
    await view.openLiveView();
    playing({ playing: false, ended: true });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(live.__calls.length, 0);
    assert.equal(view.liveView.source, 'recording');
    await view.listenWithMicrophone();
    assert.equal(view.liveView.source, 'mic');
    assert.equal(live.default.isListening, true);
});

await test('a refused microphone leaves the recording\'s score on screen and says why', async () => {
    reset();
    playing({ playing: false });
    host.playerHost.engaged = true;
    await view.openLiveView();
    live.__next.activateThrows = true;
    await view.listenWithMicrophone();
    assert.equal(view.liveView.open, true);
    assert.equal(view.liveView.source, 'recording');
    assert.match(view.liveView.error, /microphone/i);
});

await test('closed, or playing again, while the microphone opens: it is released', async () => {
    for (const interrupt of [() => view.closeLiveView(), () => playing()]) {
        reset();
        host.playerHost.engaged = true;
        await view.openLiveView();
        let release;
        live.__next.gate = new Promise(r => { release = r; });
        const tap = view.listenWithMicrophone();
        await new Promise(r => setTimeout(r, 0));
        interrupt();
        release();
        await tap;
        assert.equal(live.default.isListening, false);
        assert.equal(view.liveView.source, 'recording');
    }
});

await test('playback starting takes a listening view over without closing it', async () => {
    reset();
    const { vm, component } = await mountHost();
    await view.openLiveView();
    playing();
    component.watch['playerHost.playback.playing'].call(vm, true);
    bus.__fire('liveListeningStopped');
    await new Promise(r => setTimeout(r, 0));
    assert.equal(view.liveView.open, true);
    assert.equal(view.liveView.source, 'recording');
    assert.equal(live.default.isListening, false, 'the microphone is released');
});

await test('closing the view leaves the recording playing', async () => {
    reset();
    playing();
    await view.openLiveView();
    await view.closeLiveView();
    assert.deepEqual(host.__player.calls, []);
});

await test('the host shows the tune under the playhead, as the user corrected it', async () => {
    reset();
    const { vm } = await mountHost();
    host.playerHost.detections = TUNES;
    playing();
    await view.openLiveView();
    assert.equal(vm.recordingDetections[0].tuneId, 7);
    assert.equal(vm.recordingSeconds, 61);
    playing({ detectionId: 'b' });
    const [row] = vm.recordingDetections;
    assert.equal(row.tuneId, 9);
    assert.equal(row.title, 'Right');
    assert.equal(row.dataset, 'folkwiki', 'the picked tune\'s own source');
    assert.equal(row.bestScore, 0.5);
    assert.deepEqual(row.tuneOptions.map(o => o.title), ['Right', 'Wrong'], 'the first guess stays available, once');
    playing({ detectionId: null });
    assert.deepEqual(vm.recordingDetections, []);
});

await test('the overlay\'s controls reach the player', async () => {
    reset();
    const { vm } = await mountHost();
    vm.onTransport({ action: 'toggle' });
    vm.onTransport({ action: 'seek', value: -15 });
    vm.onTransport({ action: 'skip', value: 1 });
    vm.onTransport({ action: 'speed', value: 70 });
    vm.onTransport({ action: 'loop' });
    assert.deepEqual(host.__player.calls, [['togglePlay'], ['seekBy', -15], ['skipTune', 1], ['setPlaybackRate', 0.7], ['toggleLoop']]);
});

await test('the status names what playback is doing', async () => {
    const { recordingStatus } = await import(path.join(srcDir, 'js', 'recordingFollow.mjs'));
    assert.equal(recordingStatus({ playing: true, inTune: true }), 'Playing');
    assert.equal(recordingStatus({ playing: true, inTune: false }), 'Between tunes');
    assert.equal(recordingStatus({ playing: true, inTune: true, loading: true }), 'Loading…');
    assert.equal(recordingStatus({ playing: false, inTune: true }), 'Paused');
    assert.equal(recordingStatus({ playing: false, ended: true }), 'Recording ended');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
