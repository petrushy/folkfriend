// Tests for the app-level session status bar.
//
// Run with:  node app/test/sessionStatusBar.test.mjs
//
// This component exists because a session outlives the page that started it.
// It is rendered by App.vue, so the properties worth pinning are that it
// reflects the service wherever the user has navigated to, and that its
// controls act on the session rather than on the microphone directly:
//
//   - It shows nothing at all when no session is open.
//   - Listening / Paused / Mic unavailable follow the service's actual state,
//     not the route.
//   - Pause and Finish go through the session lifecycle, so the session and
//     the capture can never disagree about whether it is listening.
//
// Same harness as the other component tests: the SFC's <script> is lifted out
// and driven against a fake `this` with no Vue runtime.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-session-status-bar');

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

const FAKE_EVENTBUS = `
export const __handlers = {};
export default {
    $emit() {},
    $on(name, fn) { (__handlers[name] = __handlers[name] || []).push(fn); },
    $off(name, fn) {
        if (!__handlers[name]) return;
        __handlers[name] = __handlers[name].filter(h => h !== fn);
    },
};
export function __fire(name, ...args) {
    for (const fn of (__handlers[name] || []).slice()) fn(...args);
}
export function __reset() { for (const k of Object.keys(__handlers)) delete __handlers[k]; }
`;

const FAKE_STORE = `export default { userSettings: { recordSessionAudio: false }, state: { indexLoaded: true } };`;

const FAKE_LIVE = `
export const __calls = [];
const service = {
    sessionId: null,
    isRunning: false,
    elapsedSeconds: 0,
    detections: [],
    micHealthy: true,
    saveState: 'idle',
    saveError: null,
    options: { windowSeconds: 10, stepSeconds: 5 },
    canResume() { return !!this.sessionId; },
    async start(w, s) { __calls.push({ op: 'start', w, s }); this.isRunning = true; },
    async pause() { __calls.push({ op: 'pause' }); this.isRunning = false; },
    async finish() { __calls.push({ op: 'finish' }); this.sessionId = null; this.isRunning = false; return { ok: true }; },
    async retryMicrophone() { __calls.push({ op: 'retryMicrophone' }); this.micHealthy = true; return true; },
    async _persistSession() { __calls.push({ op: 'persist' }); return { ok: true }; },
    // The LED. Scriptable, because the bar's job here is only to ASK for it
    // often enough — the levels themselves are pinned in
    // detectionFreshness.test.mjs.
    __freshness: { level: 'idle', colour: 'grey darken-1', label: 'Listening…', detail: '' },
    __freshnessCalls: 0,
    detectionFreshness() { this.__freshnessCalls++; return this.__freshness; },
};
export function __reset() {
    __calls.length = 0;
    service.sessionId = null;
    service.isRunning = false;
    service.elapsedSeconds = 0;
    service.detections = [];
    service.micHealthy = true;
    service.saveState = 'idle';
    service.saveError = null;
    service.__freshness = { level: 'idle', colour: 'grey darken-1', label: 'Listening…', detail: '' };
    service.__freshnessCalls = 0;
}
export default service;
`;

const FAKE_MDI = `
export const mdiPause = 'pause';
export const mdiRecordCircleOutline = 'record';
export const mdiAlertCircleOutline = 'alert';
export const mdiMicrophoneOff = 'mic-off';
`;

const FAKE_SESSION_ANALYSIS = `export function formatSecondsAsClock(s) { return String(s); }`;


const FAKE_RECORDER = `
export const __state = { muted: false, muteSupported: true, mutedSeconds: 0, calls: [] };
export function __reset() {
    __state.muted = false; __state.muteSupported = true;
    __state.mutedSeconds = 0; __state.calls.length = 0;
}
export default {
    get muted() { return __state.muted; },
    get muteSupported() { return __state.muteSupported; },
    get mutedSeconds() { return __state.mutedSeconds; },
    setMuted(muted) {
        __state.calls.push(muted);
        // Mirrors the real contract: it returns the state actually REACHED,
        // which on a browser that cannot mute is always false.
        if (!__state.muteSupported) return false;
        __state.muted = !!muted;
        return __state.muted;
    },
};
`;

async function loadComponent({ route = { name: 'search' } } = {}) {
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
    await writeFile(path.join(tmpDir, 'fake-store.mjs'), FAKE_STORE);
    await writeFile(path.join(tmpDir, 'fake-live.mjs'), FAKE_LIVE);
    await writeFile(path.join(tmpDir, 'fake-recorder.mjs'), FAKE_RECORDER);
    await writeFile(path.join(tmpDir, 'fake-mdi.mjs'), FAKE_MDI);
    await writeFile(path.join(tmpDir, 'fake-session-analysis.mjs'), FAKE_SESSION_ANALYSIS);

    const sfc = await readFile(path.join(srcDir, 'components', 'SessionStatusBar.vue'), 'utf8');
    const open = sfc.indexOf('<script>');
    const close = sfc.indexOf('</script>');
    let source = sfc.slice(open + '<script>'.length, close);
    for (const [from, to] of [
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from '@/services/store.js'", "from './fake-store.mjs'"],
        ["from '@/services/liveAnalysis.js'", "from './fake-live.mjs'"],
        ["from '@/services/sessionRecorder.js'", "from './fake-recorder.mjs'"],
        ["from '@mdi/js'", "from './fake-mdi.mjs'"],
        ["from '@/js/sessionAnalysis.js'", "from './fake-session-analysis.mjs'"],
        // Real: the levels are the far side of the wiring under test, and a
        // faked one would let the bar render a level the module never
        // produces.
        ["from '@/js/detectionFreshness.mjs'", `from '${path.join(srcDir, 'js', 'detectionFreshness.mjs')}'`],
    ]) {
        assert.ok(source.includes(from), `expected ${JSON.stringify(from)} in the SFC`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, 'bar.mjs'), source);

    const bus = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
    const live = await import(path.join(tmpDir, 'fake-live.mjs'));
    const recorder = await import(path.join(tmpDir, 'fake-recorder.mjs'));
    recorder.__reset();
    bus.__reset();
    live.__reset();

    const mod = await import(`${path.join(tmpDir, 'bar.mjs')}?v=${Math.random()}`);
    const component = mod.default;

    const vm = { $route: route };
    for (const [name, fn] of Object.entries(component.methods)) vm[name] = fn.bind(vm);
    Object.assign(vm, component.data.call(vm));
    for (const [name, fn] of Object.entries(component.computed || {})) {
        Object.defineProperty(vm, name, { get: fn.bind(vm), configurable: true });
    }
    return { vm, component, bus, live, recorder };
}

async function run() {
    await rm(tmpDir, { recursive: true, force: true });

    console.log('\nthe session bar follows the session, not the route');

    await test('nothing is shown when no session is open', async () => {
        const { vm, component } = await loadComponent();
        component.created.call(vm);
        assert.equal(vm.hasSession, false);
    });

    await test('a restored offline session offers recording from the saved preference', async () => {
        const { vm, component, bus } = await loadComponent();
        const store = (await import(path.join(tmpDir, 'fake-store.mjs'))).default;
        component.created.call(vm);
        vm.indexLoaded = false;
        store.userSettings.recordSessionAudio = true;
        bus.__fire('liveAnalysisRestored');
        assert.equal(vm.audioRequested, true);
        assert.equal(vm.audioRecording, false);
        store.userSettings.recordSessionAudio = false;
    });

    await test('an app that is recording the room says so, on every route', async () => {
        // The privacy half of the feature: the indicator has to follow the user
        // off the page they started the session from, which is the whole reason
        // this bar exists.
        const { vm, component, bus } = await loadComponent({ route: { name: 'favourites' } });
        component.created.call(vm);
        assert.equal(vm.audioRecording, false);
        bus.__fire('sessionAudioState', { recording: true, stoppedReason: null, error: '' });
        assert.equal(vm.audioRecording, true);
        bus.__fire('sessionAudioState', { recording: false, stoppedReason: null, error: '' });
        assert.equal(vm.audioRecording, false);
    });

    await test('a recording that stopped early is reported, and says the session is safe', async () => {
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: false, stoppedReason: 'storage', error: 'Ran out of free storage.',
        });
        assert.equal(vm.audioError, 'Ran out of free storage.');
    });

    await test('a browser that never could record is not an error to report', async () => {
        // Nothing was promised, so there is nothing to warn about — and a
        // permanent banner on such a browser would just be noise.
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: false, stoppedReason: 'unsupported', error: 'This browser cannot record audio.',
        });
        assert.equal(vm.audioError, '');
    });

    await test('a session opened elsewhere is picked up on any route', async () => {
        const { vm, component, live } = await loadComponent({ route: { name: 'tune' } });
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        live.default.detections = [{ id: 'a' }, { id: 'b' }];
        live.default.elapsedSeconds = 300;

        component.created.call(vm);

        assert.equal(vm.hasSession, true, 'the bar is not a Session Analysis feature');
        assert.equal(vm.capturing, true);
        assert.equal(vm.tuneCount, 2);
        assert.equal(vm.elapsedSeconds, 300);
        assert.equal(vm.status.label, 'Listening');
    });

    await test('the status distinguishes listening, paused and a dead microphone', async () => {
        const { vm, component, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);
        assert.equal(vm.status.label, 'Listening');

        live.default.micHealthy = false;
        vm._sync();
        assert.equal(vm.status.label, 'Mic unavailable',
            'a session that has stopped hearing anything must not still say Listening');

        live.default.micHealthy = true;
        live.default.isRunning = false;
        vm._sync();
        assert.equal(vm.status.label, 'Paused');
    });

    await test('it keeps up with the session while the user is on another page', async () => {
        const { vm, component, bus, live } = await loadComponent({ route: { name: 'favourites' } });
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);

        bus.__fire('liveAnalysisTimerTick', 42);
        bus.__fire('liveAnalysisUpdate', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
        assert.equal(vm.elapsedSeconds, 42);
        assert.equal(vm.tuneCount, 3);

        live.default.micHealthy = false;
        bus.__fire('liveAnalysisMicState', { healthy: false, reason: 'track ended' });
        assert.equal(vm.status.label, 'Mic unavailable');
    });

    await test('a save failure is visible from anywhere, and retryable', async () => {
        const { vm, component, bus, live } = await loadComponent({ route: { name: 'tune' } });
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);

        live.default.saveState = 'error';
        live.default.saveError = 'quota exceeded';
        bus.__fire('liveAnalysisSaveState', { state: 'error', error: 'quota exceeded' });
        assert.equal(vm.saveState, 'error');
        assert.equal(vm.saveError, 'quota exceeded');

        await vm.retrySave();
        assert.ok(live.__calls.some(c => c.op === 'persist'));
    });

    console.log('\nits controls act on the session, not the microphone');

    await test('Pause goes through the session lifecycle', async () => {
        const { vm, component, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);

        await vm.pause();

        assert.deepEqual(live.__calls.map(c => c.op), ['pause'],
            'never micService.stopContinuous() directly — the session would still think it was listening');
        assert.equal(vm.capturing, false);
    });

    await test('Resume restarts with the session\'s own analysis options', async () => {
        const { vm, component, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = false;
        live.default.options = { windowSeconds: 8, stepSeconds: 4 };
        component.created.call(vm);

        await vm.resume();

        const start = live.__calls.find(c => c.op === 'start');
        assert.ok(start);
        assert.equal(start.w, 8, 'not the defaults — the session was recorded at its own settings');
        assert.equal(start.s, 4);
        assert.equal(vm.capturing, true);
    });

    await test('an explicit retry asks the service to reacquire', async () => {
        const { vm, component, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        live.default.micHealthy = false;
        component.created.call(vm);

        await vm.retryMicrophone();
        assert.ok(live.__calls.some(c => c.op === 'retryMicrophone'));
        assert.equal(vm.micHealthy, true);
    });

    await test('the chip stops saying REC once the audio is muted', async () => {
        // A chip that still read REC over a silenced recording would be worse
        // than no chip: it is the one claim the user checks at a glance.
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: true, muted: true, muteSupported: true, mutedSeconds: 42,
        });
        assert.equal(vm.audioRecording, true);
        assert.equal(vm.audioMuted, true);
        assert.equal(vm.audioMutedSeconds, 42);
    });

    await test('tapping mute goes through the recorder and adopts what it reports', async () => {
        const { vm, component, recorder } = await loadComponent();
        component.created.call(vm);
        vm.toggleAudioMute();
        assert.deepEqual(recorder.__state.calls, [true]);
        assert.equal(vm.audioMuted, true);
        vm.toggleAudioMute();
        assert.deepEqual(recorder.__state.calls, [true, false]);
        assert.equal(vm.audioMuted, false);
    });

    await test('the bar never shows itself as muted when the mute did not take', async () => {
        // On a browser that cannot clone the capture track there is nothing to
        // mute. Showing "MUTED" there would tell the user the room is not being
        // recorded while it is.
        const { vm, component, recorder } = await loadComponent();
        component.created.call(vm);
        recorder.__state.muteSupported = false;
        vm.toggleAudioMute();
        assert.equal(vm.audioMuted, false);
        assert.equal(vm.audioMuteSupported, false);
    });

    await test('a browser that never could record is not reported', async () => {
        // Nothing was promised, so there is nothing to tell the user about.
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: false, stoppedReason: 'unsupported',
            error: 'This browser cannot record audio.',
        });
        assert.equal(vm.audioError, '');
    });

    await test('a session whose recording cannot be read IS reported', async () => {
        // A different claim entirely: recording works on this device and is off
        // for this one session, for a reason the user can act on. Sharing the
        // 'unsupported' reason left it silently swallowed — recording simply
        // stayed off with nothing on screen.
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: false, stoppedReason: 'manifest-unsupported',
            error: 'This session\'s recording was made by a newer version of the app.',
        });
        assert.match(vm.audioError, /newer version/);

        bus.__fire('sessionAudioState', {
            recording: false, stoppedReason: 'unreadable',
            error: 'Could not read this session\'s existing recording.',
        });
        assert.match(vm.audioError, /Could not read/);
    });

    await test('another feature\'s event cannot clear the recording indicator', async () => {
        // Dropbox backup reused sessionAudioState for its own notifications,
        // with a payload carrying only { sessionId }. Every recorder field then
        // read undefined and this handler reset them all — so a backup landing
        // mid-session cleared the REC chip, the muted indicator and any storage
        // error WHILE RECORDING CONTINUED, on a 30 s timer.
        //
        // The bar renders straight from this payload, so the rule is simply
        // that only the recorder may send it. Dropbox has its own event now,
        // and this asserts the bar does not listen to it.
        const { vm, component, bus } = await loadComponent();
        component.created.call(vm);
        bus.__fire('sessionAudioState', {
            recording: true, muted: true, muteSupported: true, mutedSeconds: 42,
            stoppedReason: null, error: '',
        });
        assert.equal(vm.audioRecording, true);

        bus.__fire('dropboxStateChanged', { sessionId: 'abc' });

        assert.equal(vm.audioRecording, true, 'still recording, and still says so');
        assert.equal(vm.audioMuted, true);
        assert.equal(vm.audioMutedSeconds, 42);
    });

    await test('unsubscribing on destroy stops it reacting to a later session', async () => {
        const { vm, component, bus, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);
        component.beforeDestroy.call(vm);

        bus.__fire('liveAnalysisTimerTick', 999);
        assert.notEqual(vm.elapsedSeconds, 999);
    });

    await test('the LED is refreshed on every clock tick, not only on updates', async () => {
        // The single property that makes the indicator worth having: it has to
        // change while NOTHING is happening. A light driven by
        // liveAnalysisUpdate alone stays green for ever the moment the room
        // stops playing — which is exactly the twenty minutes of conversation
        // it exists to report.
        const { vm, component, bus, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);

        live.default.__freshness = { level: 'red', colour: 'red darken-2', label: 'Tune over?', detail: 'Last match 3 min ago' };
        bus.__fire('liveAnalysisTimerTick', 400);

        assert.equal(vm.freshness.level, 'red');
        assert.equal(vm.freshness.label, 'Tune over?');
    });

    await test('the LED also follows a new detection', async () => {
        const { vm, component, bus, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);

        live.default.__freshness = { level: 'green', colour: 'green darken-1', label: 'Following', detail: '' };
        bus.__fire('liveAnalysisUpdate', [{ tuneId: 1 }]);
        assert.equal(vm.freshness.level, 'green');
    });

    await test('it stops asking once destroyed', async () => {
        const { vm, component, bus, live } = await loadComponent();
        live.default.sessionId = 'session-1';
        live.default.isRunning = true;
        component.created.call(vm);
        component.beforeDestroy.call(vm);

        const before = live.default.__freshnessCalls;
        bus.__fire('liveAnalysisTimerTick', 999);
        bus.__fire('liveAnalysisUpdate', []);
        assert.equal(live.default.__freshnessCalls, before);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    await rm(tmpDir, { recursive: true, force: true });
    if (failed) process.exit(1);
}

run().catch(e => {
    console.error(e);
    process.exit(1);
});
