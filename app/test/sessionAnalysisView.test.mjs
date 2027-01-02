// Component-level tests for the Session Analysis view.
//
// Run with:  node app/test/sessionAnalysisView.test.mjs
//
// The properties worth pinning here are the ones that fail silently:
//
//   1. Live microphone is the default mode, but saved file results win.
//   2. ?follow=1 starts listening AND opens the score with no further taps,
//      and is retried when the tune index arrives rather than dropped.
//   3. LISTENING IS NOT A MODE. Switching tabs — to a file analysis, to Past
//      Sessions — must never stop the microphone or disturb the session. The
//      two analyses keep entirely separate results, so neither can wipe or
//      relabel the other's.
//   4. A session that cannot be saved is not thrown away, and says so.
//   5. The open session cannot be deleted from Past Sessions, because the next
//      autosave would write it straight back.
//
// The component is a plain Options-API object, so its data()/created()/methods
// can be driven against a fake `this` with no Vue runtime — same approach as
// tuneBackgroundDialog.test.mjs and liveScoreFollowComponent.test.mjs.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-session-analysis-view');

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

const FAKE_STORE = `
export const state = { indexLoaded: false, sessionAnalysis: null };
export const __liveSessions = [];
export const __favourites = [];
export const __tuneSets = [];
export const __calls = [];
export let __failEdit = false;
export function __setFailEdit(value) { __failEdit = value; }
export const userSettings = { recordSessionAudio: false, sessionAudioBitrateKbps: 64 };
export default {
    state,
    userSettings,
    updateUserSettings(next) { __calls.push(['updateUserSettings', next.recordSessionAudio]); },
    setSessionAnalysisState(s) { state.sessionAnalysis = s; },
    clearSessionAnalysisState() { state.sessionAnalysis = null; },
    async getLiveSessions() { return __liveSessions.slice(); },
    async getNamedLiveSessions() { return __liveSessions.slice(); },
    async getFavourites() { return __favourites.slice(); },
    async getTuneSets() { return __tuneSets.slice(); },
    async upsertLiveSession(session) {
        __calls.push({ op: 'upsert', session });
        const i = __liveSessions.findIndex(s => s.id === session.id);
        if (i === -1) __liveSessions.push(session); else __liveSessions[i] = session;
        return session;
    },
    async updateLiveSession(id, patch) {
        if (__failEdit) throw new Error('disk full');
        const i = __liveSessions.findIndex(s => s.id === id);
        if (i < 0) throw new Error('deleted');
        __liveSessions[i] = { ...__liveSessions[i], ...patch };
        __calls.push({ op: 'edit', id, patch });
        return __liveSessions[i];
    },
    async deleteLiveSession(id) {
        __calls.push({ op: 'delete', id });
        const i = __liveSessions.findIndex(s => s.id === id);
        if (i !== -1) __liveSessions.splice(i, 1);
    },
    async addFavourite(result) { __calls.push({ op: 'favourite', result }); __favourites.push({ result }); },
    async removeFavourite(id) {
        __calls.push({ op: 'unfavourite', id });
        const i = __favourites.findIndex(f => String(f.result.settingID) === String(id));
        if (i !== -1) __favourites.splice(i, 1);
    },
};
export function __reset() {
    __liveSessions.length = 0;
    __favourites.length = 0;
    __tuneSets.length = 0;
    __calls.length = 0;
    state.sessionAnalysis = null;
    state.sessionWorkspace = null;
    __failEdit = false;
}
`;

const FAKE_EVENTBUS = `
export const __handlers = {};
export const __emitted = [];
export default {
    $emit(name, ...args) { __emitted.push([name, ...args]); },
    $on(name, fn) { (__handlers[name] = __handlers[name] || []).push(fn); },
    $off(name, fn) {
        if (!__handlers[name]) return;
        __handlers[name] = __handlers[name].filter(h => h !== fn);
    },
};
export function __fire(name, ...args) {
    // Varargs, because eventBus.$emit passes several — fileAnalysisUpdate
    // sends (detections, acceptedWindows), and a single-argument fake made the
    // second one silently undefined.
    for (const fn of (__handlers[name] || []).slice()) fn(...args);
}
export function __reset() { for (const k of Object.keys(__handlers)) delete __handlers[k]; __emitted.length = 0; }
`;

// Scriptable stand-in for the live service. __failNextStart makes the
// microphone refuse; __failNextFinish makes the final save fail, which is the
// case where the session must NOT be thrown away.
const FAKE_LIVE_ANALYSIS = `
import store from './fake-store.mjs';
import * as recorder from './fake-recorder.mjs';
export const __starts = [];
export const __calls = [];
export let __failNextStart = false;
export let __failNextFinish = false;
export let __restorable = null;
export let __restoreThrows = false;
export function __setRestoreThrows(v) { __restoreThrows = v; }
export let __recentEnough = true;
export function __setRecentEnough(v) { __recentEnough = v; }
export function __setFailNextStart(v) { __failNextStart = v; }
export function __setFailNextFinish(v) { __failNextFinish = v; }
export function __setRestorable(v) { __restorable = v; }
export const __syncs = [];
const service = {
    // Models the real chain: the view writes the setting, the service
    // reconciles, and the RECORDER ends up active or not. __state.refuse
    // stands in for a start that cannot succeed (no storage, an unreadable
    // manifest), which is what the switch has to report honestly.
    syncAudioRecording() {
        __syncs.push(true);
        const wanted = !!store.userSettings.recordSessionAudio;
        recorder.__state.isActive = wanted && !recorder.__state.refuse && !!service.sessionId;
        return Promise.resolve();
    },
    isRunning: false,
    isPaused: false,
    sessionId: null,
    detections: [],
    elapsedSeconds: 0,
    micHealthy: true,
    saveState: 'idle',
    saveError: null,
    _windowMatches: [],
    _options: null,
    canResume() { return !!this.sessionId && this._options !== null; },
    async start(windowSeconds, stepSeconds) {
        __starts.push({ windowSeconds, stepSeconds });
        // Mirrors the real service: sessionId is assigned before the
        // microphone is touched, so a failure still leaves an open session.
        if (!this.sessionId) { this.sessionId = 'session-' + __starts.length; this._options = {}; }
        if (__failNextStart) { __failNextStart = false; throw new Error('denied'); }
        this.isRunning = true;
    },
    isRecentEnoughToResume() { return !!this.sessionId && (this.isRunning || __recentEnough); },
    async startForFollow(w, sec) {
        __calls.push('startForFollow');
        if (this.isRunning) return { ok: true };
        if (this.sessionId && !this.isRecentEnoughToResume()) {
            const result = await this.finish();
            if (!result.ok) return result;
        }
        await this.start(w, sec);
        return { ok: true };
    },
    async stop() { __calls.push('stop'); this.isRunning = false; },
    async pause() { __calls.push('pause'); this.isRunning = false; },
    async finish() {
        __calls.push('finish');
        this.isRunning = false;
        if (__failNextFinish) {
            __failNextFinish = false;
            this.saveState = 'error';
            this.saveError = 'quota exceeded';
            return { ok: false, error: 'quota exceeded' };
        }
        this.sessionId = null;
        this._options = null;
        this.detections = [];
        return { ok: true };
    },
    async abandon() { __calls.push('abandon'); this.sessionId = null; this.detections = []; },
    async retryMicrophone() { __calls.push('retryMicrophone'); this.micHealthy = true; return true; },
    async restoreOpenSession() {
        __calls.push('restoreOpenSession');
        if (__restoreThrows) { __restoreThrows = false; throw new Error('read failed'); }
        if (!__restorable) return false;
        Object.assign(this, __restorable);
        return true;
    },
    async _persistSession() { __calls.push('persist'); return { ok: true }; },
    applyCorrection(id, selection) { __calls.push({ op: 'applyCorrection', id, selection }); },
    removeDetection(id) {
        __calls.push({ op: 'removeDetection', id });
        this.detections = this.detections.filter(d => d.id !== id);
    },
    rejectTune() {},
};
export function __reset() {
    __starts.length = 0;
    __syncs.length = 0;
    __calls.length = 0;
    __failNextStart = false;
    __failNextFinish = false;
    __restorable = null;
    __restoreThrows = false;
    __recentEnough = true;
    service.isRunning = false;
    service.sessionId = null;
    service.detections = [];
    service._windowMatches = [];
    service._options = null;
    service.micHealthy = true;
    service.saveState = 'idle';
    service.saveError = null;
    service.elapsedSeconds = 0;
}
export default service;
`;

const FAKE_FILE_ANALYSIS = `
export const __calls = [];
const service = {
    isRunning: false,
    async start() { __calls.push('start'); },
    cancel() { __calls.push('cancel'); },
    removeDetection(id) { __calls.push({ op: 'removeDetection', id }); },
};
export function __reset() { __calls.length = 0; service.isRunning = false; }
export default service;
`;

const FAKE_BACKEND = `
export const __dances = {};
export default {
    async settingsFromTuneID() { return []; },
    async dancesFromTuneIDs(ids) {
        return Object.fromEntries(ids.filter(id => __dances[id]).map(id => [id, __dances[id]]));
    },
};
`;

const FAKE_MDI = `
export const mdiOpenInNew = 'open-in-new';
export const mdiClose = 'close';
export const mdiPlaylistPlus = 'playlist-plus';
export const mdiMicrophone = 'microphone';
export const mdiMusicClefTreble = 'clef';
export const mdiStar = 'star';
export const mdiStarOutline = 'star-outline';
export const mdiPause = 'pause';
export const mdiPlay = 'play';
export const mdiRecordCircleOutline = 'record';
export const mdiAlertCircleOutline = 'alert';
export const mdiCalendarPlus = 'calendar-plus';
export const mdiPlus = 'plus';
export const mdiFolderOpenOutline = 'folder-open';
export const mdiFileUploadOutline = 'file-upload';
export const mdiArrowLeft = 'arrow-left';
export const mdiDotsVertical = 'dots-vertical';
export const mdiChevronRight = 'chevron-right';
export const mdiStop = 'stop';
`;

const FAKE_SESSION_ANALYSIS = `
export function buildTuneListText(rows) { return rows.map(r => r.title).join(' / '); }
export function buildTuneOptions() { return []; }
export function buildDetectionRow(d) { return { ...d, tuneOptions: [], selectedTuneKey: '' }; }
export function buildUpdatedXsc() { return ''; }
export function formatSecondsAsClock(s) { return String(s); }
export function formatSecondsAsDuration(s) { return String(s); }
export function parseClockTime() { return 0; }
export function parseXscMetadata() { return { linkedAudioFileName: '' }; }
export function tuneOptionValue() { return ''; }
export const MIN_PAST_DETECTION_SECONDS = 15;
`;

const FAKE_FOLLOW = `
export let __clearLastShownCalls = 0;
export function clearLastShown() { __clearLastShownCalls++; }
export function __reset() { __clearLastShownCalls = 0; }
`;
// The live view is mounted app-wide now (LiveViewHost); the view only asks
// for it to open. State on globalThis so every fresh import of the view shares it.
const FAKE_LIVE_VIEW = `
globalThis.__liveView = globalThis.__liveView || { open: false };
export const liveView = globalThis.__liveView;
globalThis.__liveViewOpens = globalThis.__liveViewOpens || { n: 0 };
export async function openLiveView() { globalThis.__liveViewOpens.n++; liveView.open = true; }
export function closeLiveView() { liveView.open = false; }
`;
const FAKE_VUE_COMPONENT = `export default { name: 'stub' };`;

async function writeFakes() {
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, 'fake-store.mjs'), FAKE_STORE);
    await writeFile(path.join(tmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
    await writeFile(path.join(tmpDir, 'fake-live-analysis.mjs'), FAKE_LIVE_ANALYSIS);
    await writeFile(path.join(tmpDir, 'fake-file-analysis.mjs'), FAKE_FILE_ANALYSIS);
    await writeFile(path.join(tmpDir, 'fake-backend.mjs'), FAKE_BACKEND);
    await writeFile(path.join(tmpDir, 'fake-mdi.mjs'), FAKE_MDI);
    await writeFile(path.join(tmpDir, 'fake-session-analysis.mjs'), FAKE_SESSION_ANALYSIS);
    await writeFile(path.join(tmpDir, 'fake-follow.mjs'), FAKE_FOLLOW);
    await writeFile(path.join(tmpDir, 'fake-component.mjs'), FAKE_VUE_COMPONENT);
    await writeFile(path.join(tmpDir, 'fake-live-view.mjs'), FAKE_LIVE_VIEW);
    await writeFile(path.join(tmpDir, 'fake-session-import.mjs'), `
import store from './fake-store.mjs';
export const __calls = [];
export const __next = { audio: { kept: true, error: '', code: '' }, fail: null };
export function __reset() {
    __calls.length = 0;
    __next.audio = { kept: true, error: '', code: '' };
    __next.fail = null;
}
export async function saveImportedSession(args) {
    __calls.push(args);
    if (__next.fail) throw __next.fail;
    const session = { id: 'session-imported', startedAt: args.startedAt, name: args.name || 'Dated', tunes: [] };
    await store.upsertLiveSession(session);
    return { session, audio: __next.audio };
}
`);
    // Session audio is covered by sessionAudio.test.mjs against the real
    // store; here it only has to resolve, and report that nothing is recorded.
    await writeFile(path.join(tmpDir, 'fake-recorder.mjs'), `
// isActive is what the switch now reads while a session is open, so it has to
// be here: the switch tracks the RECORDER, not the stored preference, and must
// never claim to be recording something that is not being recorded.
export const __state = { available: true, isActive: false, refuse: false };
export default {
    get available() { return __state.available; },
    get isActive() { return __state.isActive; },
};`);
    await writeFile(path.join(tmpDir, 'fake-audio-store.mjs'), `
export let __manifests = [];
export function __setManifests(m) { __manifests = m; }
export async function listManifests() { return __manifests; }
export async function playbackReadManifest(id) { return __manifests.find(m => m.sessionId === id); }
export async function reclaimOrphans() { return 0; }
export const importedMimeType = file => (/\\.mp3$/.test(file.name) ? 'audio/mpeg' : 'audio/mp4');
export const isSliceable = type => type === 'audio/mpeg';
export const MAX_IMPORT_AUDIO_BYTES = 300 * 1024 * 1024;
`);
    // The view reads the backup label and whether a session's backup is
    // waiting on a decision, so the header can say so with the panel closed.
    // The shared player (App.vue owns it). State on globalThis so a test can
    // drive what the player reports and stand in for the player itself.
    await writeFile(path.join(tmpDir, 'fake-mp3-conversion.mjs'), `
export const conversion = { sessionId: null, importing: false };
export const isHeavyHere = () => !!globalThis.__heavy;`);
    await writeFile(path.join(tmpDir, 'fake-player-host.mjs'), `
        globalThis.__playerHost = globalThis.__playerHost || {
            sessionId: '', detections: [], listening: false, shown: false,
            playback: { playing: false, detectionId: null, label: '' },
        };
        export const playerHost = globalThis.__playerHost;
        export function sessionPlayer() { return globalThis.__sessionPlayer || null; }
        export function showPlayerIn(slot) { playerHost.shown = !!slot; }
        export function parkPlayer() { playerHost.shown = false; }
    `);
    await writeFile(path.join(tmpDir, 'fake-dropbox.mjs'), `
export const __state = { label: 'Local only', conflict: '' };
export function backupStatus() { return __state.label; }
export function sessionConflictMessage() { return __state.conflict; }
`);

    const sfc = await readFile(path.join(srcDir, 'views', 'SessionAnalysis.vue'), 'utf8');
    const open = sfc.indexOf('<script>');
    const close = sfc.indexOf('</script>');
    assert.ok(open !== -1 && close > open, 'expected a <script> block in the SFC');
    let source = sfc.slice(open + '<script>'.length, close);

    const replacements = [
        ["from '@/js/dateFormat.mjs'", `from '${path.join(srcDir, 'js', 'dateFormat.mjs')}'`],
        ["from '@/js/sessionPlan.mjs'", `from '${path.join(srcDir, 'js', 'sessionPlan.mjs')}'`],
        ["from '@/services/store.js'", "from './fake-store.mjs'"],
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from '@mdi/js'", "from './fake-mdi.mjs'"],
        ["from '@/services/backend.js'", "from './fake-backend.mjs'"],
        ["from '@/services/liveAnalysis.js'", "from './fake-live-analysis.mjs'"],
        ["from '@/services/fileSessionAnalysis.js'", "from './fake-file-analysis.mjs'"],
        ["from '@/components/VolumeMeter.vue'", "from './fake-component.mjs'"],
        ["from '@/services/liveView.js'", "from './fake-live-view.mjs'"],
        ["from '@/components/DropboxBackup.vue'", "from './fake-component.mjs'"],
        ["from '@/components/SessionPlan.vue'", "from './fake-component.mjs'"],
        ["from '@/components/NativeTakes.vue'", "from './fake-component.mjs'"],
        ["from '@/components/ConvertRecording.vue'", "from './fake-component.mjs'"],
        ["from '@/components/ShrinkRecording.vue'", "from './fake-component.mjs'"],
        ["from '@/components/ConversionProgress.vue'", "from './fake-component.mjs'"],
        ["from '@/services/mp3Conversion.js'", "from './fake-mp3-conversion.mjs'"],
        ["from '@/js/mp3Convert.mjs'", `from '${path.join(srcDir, 'js', 'mp3Convert.mjs')}'`],
        ["from '@/services/sessionPlayerHost.js'", "from './fake-player-host.mjs'"],
        ["from '@/services/sessionAudioStore.js'", "from './fake-audio-store.mjs'"],
        ["from '@/services/sessionRecorder.js'", "from './fake-recorder.mjs'"],
        ["from '@/js/sessionAnalysis.js'", "from './fake-session-analysis.mjs'"],
        ["from '@/services/dropbox.js'", "from './fake-dropbox.mjs'"],
        ["from '@/services/sessionImport.js'", "from './fake-session-import.mjs'"],
        // The pure helper is used for real: its date and name rules are what
        // the form is pre-filled with, and faking them would test nothing.
        ["from '@/js/sessionImport.mjs'", `from '${path.join(srcDir, 'js', 'sessionImport.mjs')}'`],
        // Making sets: the run and selection rules are pure, and the point of
        // the cases below is that the view uses them, so they are real too.
        ["from '@/js/mutedAudio.mjs'", `from '${path.join(srcDir, 'js', 'mutedAudio.mjs')}'`],
        ["from '@/js/sessionSets.mjs'", `from '${path.join(srcDir, 'js', 'sessionSets.mjs')}'`],
        ["from '@/js/setMembership.mjs'", `from '${path.join(srcDir, 'js', 'setMembership.mjs')}'`],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in the SFC`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, 'view.mjs'), source);
}

// Builds a vm and runs created(). `created()` kicks off an async _initialise(),
// so callers await `settle()` before asserting on what mode it landed in.
async function mountView({
    query = {}, indexLoaded = false, saved = null,
    running = false, sessionId = undefined, detections = [], restorable = null,
    restoreThrows = false,
} = {}) {
    const store = await import(path.join(tmpDir, 'fake-store.mjs'));
    const bus = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
    const live = await import(path.join(tmpDir, 'fake-live-analysis.mjs'));
    const file = await import(path.join(tmpDir, 'fake-file-analysis.mjs'));

    bus.__reset();
    live.__reset();
    file.__reset();
    store.__reset();
    store.state.indexLoaded = indexLoaded;
    store.state.sessionAnalysis = saved;
    live.default.isRunning = running;
    live.default.sessionId = sessionId !== undefined ? sessionId : (running ? 'session-preexisting' : null);
    if (live.default.sessionId) live.default._options = {};
    live.default.detections = detections;
    if (restorable) live.__setRestorable(restorable);
    // Set before created() runs: _initialise() calls restoreOpenSession()
    // synchronously on its first tick, so a flag set afterwards is too late.
    if (restoreThrows) live.__setRestoreThrows(true);

    globalThis.__liveView = globalThis.__liveView || { open: false };
    globalThis.__liveView.open = false;
    globalThis.__liveViewOpens = { n: 0 };
    const mod = await import(`${path.join(tmpDir, 'view.mjs')}?v=${Math.random()}`);
    const component = mod.default;

    const ticks = [];
    const vm = {
        $route: { query },
        $nextTick: (fn) => { ticks.push(fn); },
    };
    for (const [name, fn] of Object.entries(component.methods)) vm[name] = fn.bind(vm);
    Object.assign(vm, component.data.call(vm));
    // ⚠️ Computeds are installed as PLAIN GETTERS, evaluated on every read.
    //
    // Vue's are cached against their reactive dependencies, and a computed that
    // reads a non-reactive object (store.userSettings is a plain object
    // assigned in the store's constructor) has NO dependencies — so Vue
    // evaluates it once and freezes that value for the life of the component.
    // This harness cannot reproduce that: an uncached getter always looks
    // correct. A stale record-audio switch shipped past these tests for exactly
    // that reason.
    //
    // So: anything whose value must track a change to a non-reactive source
    // belongs in `data`, refreshed explicitly — and its test must assert on the
    // data field, not on a computed. A green test here is not evidence that a
    // computed updates in a real Vue runtime.
    for (const [name, fn] of Object.entries(component.computed || {})) {
        Object.defineProperty(vm, name, { get: fn.bind(vm), configurable: true });
    }
    component.created.call(vm);

    const settle = async () => {
        for (let i = 0; i < 5; i++) {
            const queued = ticks.splice(0, ticks.length);
            for (const fn of queued) await fn();
            await Promise.resolve();
            await new Promise(r => setTimeout(r, 0));
        }
    };

    const recorder = await import(path.join(tmpDir, 'fake-recorder.mjs'));
    recorder.__state.available = true;
    const audio = await import(path.join(tmpDir, 'fake-audio-store.mjs'));
    audio.__setManifests([]);
    const dropbox = await import(path.join(tmpDir, 'fake-dropbox.mjs'));
    dropbox.__state.label = 'Local only';
    dropbox.__state.conflict = '';
    return { vm, component, settle, bus, live, file, store, audio, recorder, dropbox };
}

await writeFakes();

console.log('\ndefault mode');

await test('recording may start before the tune index, recognition alone still waits', async () => {
    const { vm, settle } = await mountView({ indexLoaded: false });
    await settle();
    vm.recordAudio = false;
    assert.equal(vm.canStartLive, false);
    vm.recordAudio = true;
    assert.equal(vm.canStartLive, true);
});

await test('opens on the live microphone with nothing saved', async () => {
    const { vm, settle } = await mountView();
    await settle();
    assert.equal(vm.viewMode, 'live');
});

await test('saved file results switch it back to file mode', async () => {
    const saved = {
        version: 3,
        audioFile: { name: 'session.mp3', size: 1 },
        detections: [{ id: 'a', tuneId: 1 }],
        analysisStage: 'done',
    };
    const { vm, settle } = await mountView({ saved });
    await settle();

    assert.equal(vm.viewMode, 'file', 'saved file work outranks the live default');
    assert.equal(vm.file.detections.length, 1, 'and its results are restored');
    assert.equal(vm.audioFile.name, 'session.mp3');
});

await test('a saved state with no file and no detections leaves live mode alone', async () => {
    const { vm, settle } = await mountView({ saved: { version: 3, detections: [] } });
    await settle();
    assert.equal(vm.viewMode, 'live');
});

console.log('\n?follow=1 — opens the live view, which never starts a session');

const opens = () => globalThis.__liveViewOpens.n;

await test('opens the live view once the page is on screen, and starts no capture', async () => {
    const { settle, live } = await mountView({ query: { live: '1', follow: '1' }, indexLoaded: true });
    assert.equal(opens(), 0, 'not before the view is on screen');
    await settle();
    assert.equal(opens(), 1);
    assert.equal(live.__starts.length, 0, 'the live view only listens');
    assert.equal(live.default.sessionId, null);
});

await test('a paused session is left paused', async () => {
    const { vm, settle, live } = await mountView({
        query: { live: '1', follow: '1' }, indexLoaded: true, running: false, sessionId: 'session-paused',
    });
    await settle();
    assert.equal(opens(), 1);
    assert.equal(live.__starts.length, 0, 'resuming a capture is a deliberate act on its own card');
    assert.ok(!live.__calls.includes('startForFollow'));
    assert.equal(vm.live.capturing, false);
    assert.equal(vm.captureStatus.label, 'Paused');
});

await test('a session restored after a reload is shown paused, not continued or filed away', async () => {
    const { vm, settle, live } = await mountView({
        query: { live: '1', follow: '1' },
        indexLoaded: true,
        restorable: {
            sessionId: 'restored-follow', isRunning: false, _options: {},
            detections: [{ id: 'r1', tuneId: 1, settingId: '10', title: 'Earlier', startSeconds: 0, endSeconds: 30, bestScore: 0.9 }],
            elapsedSeconds: 120,
        },
    });
    await settle();
    assert.equal(live.default.sessionId, 'restored-follow');
    assert.equal(live.__starts.length, 0);
    assert.ok(!live.__calls.includes('finish'));
    assert.equal(vm.live.capturing, false);
    assert.equal(opens(), 1);
});

await test('leaving the view before it is on screen withdraws the open', async () => {
    const { vm, component, settle } = await mountView({ query: { live: '1', follow: '1' }, indexLoaded: true });
    component.beforeDestroy.call(vm);
    await settle();
    assert.equal(opens(), 0, 'no microphone for a screen nobody is looking at');
});

console.log('\nSession Capture');

await test('Start session capture starts a capture, and the card says so', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true });
    await settle();
    assert.equal(vm.captureStatus.label, 'Not capturing');
    assert.equal(vm.canStartLive, true);
    await vm.startLiveAnalysis();
    assert.equal(live.__starts.length, 1);
    assert.equal(vm.live.capturing, true);
    assert.equal(vm.captureStatus.label, 'Capturing');
    assert.equal(opens(), 0, 'starting a capture does not open the live view');
});

await test('Pause and Resume keep the same session', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    const id = live.default.sessionId;
    await vm.pauseLive();
    assert.equal(vm.captureStatus.label, 'Paused');
    await vm.resumeLive();
    assert.equal(live.default.sessionId, id);
    assert.equal(vm.captureStatus.label, 'Capturing');
});

await test('Close session files it away and the card is back to Start', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    await vm.closeSession();
    assert.ok(live.__calls.includes('finish'));
    assert.equal(live.default.sessionId, null);
    assert.equal(vm.captureStatus.label, 'Not capturing');
    assert.equal(vm.closingSession, false);
});

await test('Close session keeps the session, and says so, if saving it fails', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    live.__setFailNextFinish(true);
    await vm.closeSession();
    assert.ok(live.default.sessionId, 'the in-memory copy is the only one, and it stays');
    assert.match(vm.workspaceError, /quota exceeded/);
});

await test('a capture with unsaved table edits is not closed', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    vm.pendingSessionPatch = { tunes: [] };
    await vm.closeSession();
    assert.ok(!live.__calls.includes('finish'));
    assert.ok(vm.workspaceError);
});

await test('a capture resumed from the session bar shows on the card', async () => {
    const { vm, settle, bus, live } = await mountView({ indexLoaded: true, running: false, sessionId: 'session-paused' });
    await settle();
    assert.equal(vm.captureStatus.label, 'Paused');
    // The bar calls the service directly; the card only hears the event.
    await live.default.start(10, 5);
    bus.__fire('liveAnalysisStarted');
    assert.equal(vm.captureStatus.label, 'Capturing');
});

await test('the Live view button opens the live view without touching the capture', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: false, sessionId: 'session-paused' });
    await settle();
    await vm.openLive();
    assert.equal(opens(), 1);
    assert.equal(live.__starts.length, 0);
});

console.log('\nlistening is not a mode');

await test('switching to Past Sessions does not stop the microphone', async () => {
    const { vm, component, live } = await mountView({ indexLoaded: true, running: true });
    vm.viewMode = 'history';
    await component.watch.viewMode.call(vm, 'history', 'live');

    assert.ok(!live.__calls.includes('stop'), 'the session carries on while you look at it');
    assert.ok(!live.__calls.includes('pause'));
    assert.equal(live.default.isRunning, true);
});

await test('switching to file analysis does not stop the microphone either', async () => {
    // This used to stop listening, and only when coming DIRECTLY from live —
    // going live → history → file left it running. Two behaviours for the same
    // destination is worse than either one of them.
    const { vm, component, live } = await mountView({ indexLoaded: true, running: true });
    vm.viewMode = 'file';
    await component.watch.viewMode.call(vm, 'file', 'live');

    assert.ok(!live.__calls.includes('stop'));
    assert.equal(live.default.isRunning, true);
});

await test('the live tune list survives a round trip through another tab', async () => {
    const detections = [{ id: 'a', tuneId: 1, settingId: 2, sourceUrl: '', dataset: '', title: 'Tune A', startSeconds: 0, endSeconds: 5, bestScore: 0.9 }];
    const { vm, component, settle } = await mountView({
        indexLoaded: true, running: true, detections,
    });
    await settle();
    assert.equal(vm.live.detections.length, 1);

    vm.viewMode = 'history';
    await component.watch.viewMode.call(vm, 'history', 'live');
    vm.viewMode = 'live';
    await component.watch.viewMode.call(vm, 'live', 'history');

    assert.equal(vm.live.detections.length, 1, 'nothing about the session was reset');
});

await test('live and file results do not overwrite each other', async () => {
    const { vm, settle, bus } = await mountView({ indexLoaded: true, running: true });
    await settle();

    bus.__fire('liveAnalysisUpdate', [
        { id: 'live-1', tuneId: 1, settingId: '10', title: 'Live tune', startSeconds: 0, endSeconds: 5, bestScore: 0.9 },
    ]);
    bus.__fire('fileAnalysisUpdate', [
        { id: 'file-1', tuneId: 2, settingId: '20', title: 'File tune', startSeconds: 0, endSeconds: 5, bestScore: 0.8 },
    ], 7);

    assert.equal(vm.live.detections.length, 1);
    assert.equal(vm.live.detections[0].title, 'Live tune');
    assert.equal(vm.file.detections.length, 1);
    assert.equal(vm.file.detections[0].title, 'File tune');
    assert.equal(vm.file.summary.acceptedWindows, 7);
});

await test('a file analysis stage does not relabel the live session', async () => {
    const { vm, settle, bus } = await mountView({ indexLoaded: true, running: true });
    await settle();
    bus.__fire('fileAnalysisStage', 'analyzing');

    assert.equal(vm.file.stage, 'analyzing');
    assert.equal(vm.live.capturing, true, 'the live session is untouched by it');
});

console.log('\nthe microphone tells the truth');

await test('a lost microphone is reported, and a retry reacquires it', async () => {
    const { vm, settle, bus, live } = await mountView({ indexLoaded: true, running: true });
    await settle();

    bus.__fire('liveAnalysisMicState', { healthy: false, reason: 'track ended' });
    assert.equal(vm.live.micHealthy, false);
    assert.equal(vm.live.micMessage, 'track ended');

    await vm.retryMicrophone();
    assert.ok(live.__calls.includes('retryMicrophone'));
    assert.equal(vm.live.micHealthy, true);
});

await test('recovery clears the warning on its own', async () => {
    const { vm, settle, bus } = await mountView({ indexLoaded: true, running: true });
    await settle();
    bus.__fire('liveAnalysisMicState', { healthy: false, reason: 'track ended' });
    bus.__fire('liveAnalysisMicState', { healthy: true, reason: '' });
    assert.equal(vm.live.micHealthy, true);
    assert.equal(vm.live.micMessage, '');
});

await test('pausing releases capture but keeps the session', async () => {
    const { vm, settle } = await mountView({ indexLoaded: true, running: true });
    await settle();
    assert.equal(vm.live.capturing, true);

    await vm.pauseLive();
    assert.equal(vm.live.capturing, false);
    assert.equal(vm.live.hasSession, true, 'pausing keeps the session');
});

console.log('\nsaving, finishing and deleting');

await test('a save failure is surfaced and can be retried', async () => {
    const { vm, settle, bus, live } = await mountView({ indexLoaded: true, running: true });
    await settle();

    bus.__fire('liveAnalysisSaveState', { state: 'error', error: 'quota exceeded' });
    assert.equal(vm.live.saveState, 'error');
    assert.equal(vm.live.saveError, 'quota exceeded');

    await vm.retrySave();
    assert.ok(live.__calls.includes('persist'), 'retrying actually writes again');
});

await test('a selected historical session deletes independently', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: true });
    await settle();
    store.__liveSessions.push({ id: 'old-session', startedAt: 1, tunes: [] });
    await vm.refreshPastSessions();
    vm.selectSession('old-session');
    globalThis.window = { confirm: () => true };
    try { await vm.deleteSelectedSession(); } finally { delete globalThis.window; }
    assert.ok(store.__calls.some(c => c.op === 'delete' && c.id === 'old-session'));
    assert.equal(store.__liveSessions.length, 0);
});

await test('the strip\'s × closes a past session back to the list, and touches nothing', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: true });
    await settle();
    store.__liveSessions.push({ id: 'old-session', startedAt: 1, tunes: [] });
    await vm.refreshPastSessions();
    vm.selectSession('old-session');
    assert.equal(vm.viewMode, 'history');
    await vm.closeViewer();
    assert.equal(vm.selectedSession, null);
    assert.equal(vm.viewMode, 'live');
    assert.equal(vm.activeSession, null, 'no session open: the list is shown');
    assert.equal(store.__liveSessions.length, 1, 'closing the view deletes nothing');
});

await test('the strip\'s × on a capturing session asks first, and a no keeps it capturing', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    globalThis.window = { confirm: () => false };
    try { await vm.closeViewer(); } finally { delete globalThis.window; }
    assert.ok(!live.__calls.includes('finish'), 'not closed');
    globalThis.window = { confirm: () => true };
    try { await vm.closeViewer(); } finally { delete globalThis.window; }
    assert.ok(live.__calls.includes('finish'), 'closed after a yes');
});

console.log('\ncorrections and reload recovery');

await test('correcting a live row goes to the service, not just the view', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, running: true });
    await settle();
    const detection = {
        id: 'row-1', tuneId: 1, dataset: 'thesession',
        tuneOptions: [{ value: 'k', tuneId: 99, settingId: '990', title: 'Corrected', sourceUrl: '' }],
        selectedTuneKey: 'k',
    };

    vm.onTuneChange(detection);

    const correction = live.__calls.find(c => c.op === 'applyCorrection');
    assert.ok(correction, 'the service owns the list that gets saved');
    assert.equal(correction.selection.tuneId, 99);
    assert.equal(correction.selection.title, 'Corrected');
});

await test('correcting a file row persists locally instead', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, saved: null });
    await settle();
    vm.viewMode = 'file';
    const detection = {
        id: 'row-1', tuneId: 1,
        tuneOptions: [{ value: 'k', tuneId: 99, settingId: '990', title: 'Corrected', sourceUrl: '' }],
        selectedTuneKey: 'k',
    };

    vm.onTuneChange(detection);
    assert.ok(!live.__calls.some(c => c.op === 'applyCorrection'),
        'file analysis has nothing to do with the live service');
});

console.log('\nreload recovery');

await test('a restore that fails does not silently start a new session', async () => {
    const { vm, settle, live } = await mountView({ indexLoaded: true, restoreThrows: true });
    await settle();

    assert.ok(vm.live.restoreError, 'a read that failed is not "there is no session"');
    assert.equal(live.__starts.length, 0);
});

await test('an unfinished session is restored on load without opening the mic', async () => {
    const { vm, settle, live } = await mountView({
        indexLoaded: true,
        restorable: {
            sessionId: 'restored-1',
            isRunning: false,
            _options: {},
            detections: [{ id: 'r1', tuneId: 1, settingId: '10', title: 'From last night', startSeconds: 0, endSeconds: 30, bestScore: 0.9 }],
            elapsedSeconds: 120,
        },
    });
    await settle();

    assert.ok(live.__calls.includes('restoreOpenSession'));
    assert.equal(vm.viewMode, 'live');
    assert.equal(vm.live.hasSession, true);
    assert.equal(vm.live.capturing, false, 'a page load never opens a microphone on its own');
    assert.equal(vm.live.detections.length, 1);
    assert.equal(live.__starts.length, 0);
});

await test('Resume uses the saved recording preference while paused offline', async () => {
    const { vm, settle, store } = await mountView({ sessionId: 'offline', running: false, indexLoaded: false });
    await settle();
    store.userSettings.recordSessionAudio = true;
    vm._syncLiveFromService();
    assert.equal(vm.recordAudio, true);
    store.userSettings.recordSessionAudio = false;
});

await test('a restored session with no analysis options offers Finish but not Resume', async () => {
    const { vm, settle } = await mountView({
        indexLoaded: true,
        restorable: {
            sessionId: 'restored-2',
            isRunning: false,
            _options: null, // saved by an older build — the matches are gone
            detections: [{ id: 'r1', tuneId: 1, settingId: '10', title: 'Old', startSeconds: 0, endSeconds: 30, bestScore: 0.9 }],
            elapsedSeconds: 60,
        },
    });
    await settle();

    assert.equal(vm.live.hasSession, true);
    assert.equal(vm.live.canResume, false,
        'clustering cannot continue without the window and step it was recorded with');
});

console.log('\nPast Sessions');

await test('listening time is preferred over wall-clock, with a fallback', async () => {
    const { vm, settle } = await mountView({ indexLoaded: true });
    await settle();

    assert.equal(vm.listenedSeconds({ listenedSeconds: 3600, tunes: [] }), 3600);
    // Older records predate listenedSeconds; the last tune's end is on the same
    // clock as the tune times, unlike endedAt - startedAt which also counts
    // however long the session spent paused.
    assert.equal(vm.listenedSeconds({ tunes: [{ endSeconds: 240 }] }), 240);
    assert.equal(vm.listenedSeconds({ tunes: [] }), 0);
});

await test('starring a tune from a past session uses the real favourites path', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: true });
    await settle();

    await vm.toggleFavourite({ tuneId: 42, settingId: '420', title: 'The Kesh' });
    const added = store.__calls.find(c => c.op === 'favourite');
    assert.ok(added);
    assert.equal(added.result.settingID, '420');
    assert.equal(added.result.displayName, 'The Kesh');
    assert.equal(vm.isTuneFavourited({ settingId: '420' }), true);

    await vm.toggleFavourite({ tuneId: 42, settingId: '420', title: 'The Kesh' });
    assert.ok(store.__calls.some(c => c.op === 'unfavourite' && c.id === '420'));
    assert.equal(vm.isTuneFavourited({ settingId: '420' }), false);
});

await test('saved sessions use the shared table and export without disturbing capture', async () => {
    const { vm, settle, store, live, bus } = await mountView({ running: true, detections: [{ id: 'live', tuneId: 1, title: 'Current tune' }] });
    await settle();
    store.__liveSessions.push({ id: 'old', name: 'Last Sunday', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Old tune', startSeconds: 0, endSeconds: 60 },
    ] });
    await vm.openSessionPicker();
    vm.selectSession('old');
    assert.equal(vm.viewMode, 'history');
    assert.equal(vm.activeDetections[0].title, 'Old tune');
    bus.__fire('liveAnalysisUpdate', [{ id: 'new-live', tuneId: 3, title: 'Another current tune' }]);
    assert.equal(vm.activeDetections[0].title, 'Old tune', 'background updates cannot replace the selected session');
    let exported;
    vm.downloadText = (name, text) => { exported = { name, text }; };
    vm.downloadTuneList();
    assert.equal(exported.text, 'Old tune');
    assert.equal(exported.name, 'Last Sunday-tunes.txt');
    assert.equal(live.default.isRunning, true);
    assert.ok(!live.__calls.includes('stop'));
});

await test('removing and renaming a saved session persist without changing live results', async () => {
    const { vm, settle, store, live } = await mountView({ running: true });
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Old tune', startSeconds: 0, endSeconds: 60 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    await vm.renameSession('Our favourite evening');
    await vm.removeDetection(vm.activeDetections[0].id);
    assert.equal(store.__liveSessions[0].name, 'Our favourite evening');
    assert.equal(store.__liveSessions[0].customName, true);
    assert.deepEqual(store.__liveSessions[0].tunes, []);
    assert.equal(live.default.isRunning, true);
});

await test('removing a stored tune leaves a marker, so the capturing device drops it too', async () => {
    const { vm, settle, store } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Kept', startSeconds: 0, endSeconds: 60 },
        { tuneId: 3, settingId: '30', title: 'Wrong', startSeconds: 60, endSeconds: 70 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    await vm.removeDetection(vm.activeDetections[1].id);
    const edit = store.__calls.filter(c => c.op === 'edit').pop();
    assert.deepEqual(edit.patch.removedTunes, [{ tuneId: 3, startSeconds: 60, endSeconds: 70 }]);
});

await test('two removals before the first save lands keep both markers', async () => {
    const { vm, settle, store } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, title: 'A', startSeconds: 0, endSeconds: 60 },
        { tuneId: 3, title: 'B', startSeconds: 60, endSeconds: 70 },
        { tuneId: 4, title: 'C', startSeconds: 70, endSeconds: 80 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    store.__setFailEdit(true);
    await vm.removeDetection(vm.activeDetections[1].id);
    await vm.removeDetection(vm.activeDetections[1].id);
    store.__setFailEdit(false);
    await vm.retrySessionEdit();
    assert.deepEqual(store.__liveSessions[0].removedTunes.map(r => r.tuneId), [3, 4]);
});

await test('a failed historical edit keeps the edited list for retry', async () => {
    const { vm, settle, store } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, title: 'Old tune', startSeconds: 0, endSeconds: 60 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    store.__setFailEdit(true);
    await vm.removeDetection(vm.activeDetections[0].id);
    assert.deepEqual(vm.activeDetections, []);
    assert.equal(store.__liveSessions[0].tunes.length, 1);
    assert.match(vm.workspaceError, /not been saved/);
    assert.ok(vm.pendingSessionPatch);
    store.__setFailEdit(false);
    await vm.retrySessionEdit();
    assert.deepEqual(store.__liveSessions[0].tunes, []);
    assert.equal(vm.pendingSessionPatch, null);
});

await test('editing a stored session keeps its audio offsets', async () => {
    // savedTunes() re-serialises the whole list, so a field it forgets is
    // permanently dropped — and then synced, to devices where the recording
    // never existed to re-derive it from. Nothing on screen shows the loss
    // until every ▶ and every timeline block has quietly gone.
    const { vm, settle, store } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Kept', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 12, audioEndSeconds: 70, audioAnchorSeconds: 7 },
        { tuneId: 3, settingId: '30', title: 'Dropped', startSeconds: 60, endSeconds: 120,
            audioStartSeconds: 72, audioEndSeconds: 130 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');

    await vm.removeDetection(vm.activeDetections[1].id);

    const kept = store.__liveSessions[0].tunes;
    assert.equal(kept.length, 1);
    assert.equal(kept[0].audioStartSeconds, 12, 'the surviving row keeps its offset');
    assert.equal(kept[0].audioEndSeconds, 70);
    assert.equal(kept[0].audioAnchorSeconds, 7, 'and where playback should start');
});

await test('a stored tune with no recording stores nulls, not undefined', async () => {
    const { vm, settle, store } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'A', startSeconds: 0, endSeconds: 60 },
        { tuneId: 3, settingId: '30', title: 'B', startSeconds: 60, endSeconds: 120 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    await vm.removeDetection(vm.activeDetections[1].id);

    const kept = store.__liveSessions[0].tunes[0];
    assert.equal(kept.audioStartSeconds, null);
    assert.ok('audioEndSeconds' in kept);
});

await test('a tune whose audio is not written yet gets no play button', async () => {
    // Segments land every few minutes, so a tune recognised just now is real
    // and stamped but NOT on disk. Offering ▶ meant clamping to the end of the
    // last stored segment and playing unrelated audio from minutes earlier,
    // which looks exactly like a working button.
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([{
        sessionId: 'old', bytes: 1, segments: [{ index: 0, startSeconds: 0, durationSeconds: 180 }],
    }]);
    store.__liveSessions.push({ id: 'old', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Stored', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 30, audioEndSeconds: 90 },
        { tuneId: 3, settingId: '30', title: 'Pending', startSeconds: 190, endSeconds: 240,
            audioStartSeconds: 200, audioEndSeconds: 250 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('old');
    await vm.refreshAudioSessions();

    assert.equal(vm.hasAudioFor(vm.activeDetections[0]), true, 'inside a stored segment');
    assert.equal(vm.hasAudioFor(vm.activeDetections[1]), false, 'past everything on disk');
});

await test('no play button at all for a session with no recording here', async () => {
    // Audio is never synced, so a session record from another device must not
    // offer a ▶ over a recording this device does not have.
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([]);
    store.__liveSessions.push({ id: 'remote', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'From the phone', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 10, audioEndSeconds: 70 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('remote');
    await vm.refreshAudioSessions();

    assert.equal(vm.audioSessionId, 'remote'); // Player may discover Dropbox audio; rows still require coverage.
    assert.equal(vm.hasAudioFor(vm.activeDetections[0]), false);
});

await test('coverage keeps growing as segments land, not just for the first', async () => {
    // The handler skipped a session already known to have audio, which was
    // right when its only job was to make the player appear — and silently
    // wrong once it also tracked coverage. The coverage then froze at the first
    // segment, so no tune after the first three minutes ever gained a ▶ until
    // the view was reloaded: the whole of a three-hour session bar its opening.
    const { vm, settle, store, bus, audio } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'live', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Early', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 30, audioEndSeconds: 90 },
        { tuneId: 3, settingId: '30', title: 'Later', startSeconds: 200, endSeconds: 260,
            audioStartSeconds: 200, audioEndSeconds: 260 },
    ] });

    audio.__setManifests([{
        sessionId: 'live', bytes: 1,
        segments: [{ index: 0, startSeconds: 0, durationSeconds: 180 }],
    }]);
    await vm.refreshPastSessions();
    vm.selectSession('live');
    await vm.refreshAudioSessions();
    assert.equal(vm.hasAudioFor(vm.activeDetections[1]), false, 'not written yet');

    // The second segment lands, and the session is ALREADY in audioSessionIDs.
    audio.__setManifests([{
        sessionId: 'live', bytes: 2,
        segments: [
            { index: 0, startSeconds: 0, durationSeconds: 180 },
            { index: 1, startSeconds: 180, durationSeconds: 180 },
        ],
    }]);
    bus.__fire('sessionAudioState', { sessionId: 'live', recording: true });
    await settle();

    assert.deepEqual(vm.audioRanges, [{ from: 0, to: 360 }]);
    assert.equal(vm.hasAudioFor(vm.activeDetections[1]), true, 'the button arrives with the audio');
});

await test('a tune inside a HOLE in the recording gets no play button', async () => {
    // Recovering from a full disk deliberately steps the clock past the segment
    // that could not be stored, so a resumed recording has a real gap. A single
    // "covered up to" figure says everything before the last segment is
    // playable, so a tune in the hole gets a ▶ that finds no segment and fails
    // — which reads as a broken button rather than as missing audio.
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([{
        sessionId: 'gappy', bytes: 2, totalSeconds: 540,
        segments: [
            { index: 0, startSeconds: 0, durationSeconds: 180 },
            // 180–360 was lost to a full disk.
            { index: 2, startSeconds: 360, durationSeconds: 180 },
        ],
    }]);
    store.__liveSessions.push({ id: 'gappy', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Before', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 30, audioEndSeconds: 90 },
        { tuneId: 3, settingId: '30', title: 'In the hole', startSeconds: 200, endSeconds: 260,
            audioStartSeconds: 250, audioEndSeconds: 300 },
        { tuneId: 4, settingId: '40', title: 'After', startSeconds: 400, endSeconds: 460,
            audioStartSeconds: 400, audioEndSeconds: 460 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('gappy');
    await vm.refreshAudioSessions();

    assert.deepEqual(vm.audioRanges, [{ from: 0, to: 180 }, { from: 360, to: 540 }]);
    assert.equal(vm.hasAudioFor(vm.activeDetections[0]), true);
    assert.equal(vm.hasAudioFor(vm.activeDetections[1]), false, 'nothing was recorded there');
    assert.equal(vm.hasAudioFor(vm.activeDetections[2]), true, 'and the audio after it still plays');
});

await test('a tune heard while the recording was muted has no play button', async () => {
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([{
        sessionId: 'muted', bytes: 1, totalSeconds: 600, mutedRanges: [{ from: 200, to: 500 }],
        segments: [{ index: 0, startSeconds: 0, durationSeconds: 600 }],
    }]);
    const tune = (tuneId, from, to) => ({ tuneId, settingId: `${tuneId}0`, title: `T${tuneId}`, startSeconds: from,
        endSeconds: to, audioAnchorSeconds: from - 5, audioStartSeconds: from, audioEndSeconds: to });
    store.__liveSessions.push({ id: 'muted', startedAt: 1000, tunes: [
        tune(2, 100, 190), tune(3, 210, 300), tune(4, 450, 560), tune(5, 570, 590),
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('muted');
    await vm.refreshAudioSessions();
    assert.deepEqual(vm.activeDetections.map(d => vm.hasAudioFor(d)), [true, false, true, true]);
});

await test('contiguous segments are one range, not many', async () => {
    // Segment ends are wall-clock measurements, so consecutive ones meet within
    // microseconds rather than exactly. Treating that as a gap would fragment
    // the whole recording and drop the button from most rows.
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([{
        sessionId: 'live', bytes: 3, totalSeconds: 540,
        segments: [
            { index: 0, startSeconds: 0, durationSeconds: 180.004 },
            { index: 1, startSeconds: 180.004, durationSeconds: 179.998 },
            { index: 2, startSeconds: 360.002, durationSeconds: 180.01 },
        ],
    }]);
    store.__liveSessions.push({ id: 'live', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'Late', startSeconds: 400, endSeconds: 460,
            audioStartSeconds: 500, audioEndSeconds: 540 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('live');
    await vm.refreshAudioSessions();

    assert.equal(vm.audioRanges.length, 1);
    assert.equal(vm.hasAudioFor(vm.activeDetections[0]), true);
});

console.log('\nthe recording card only exists where there is a recording');

await test('a saved session with no audio shows no recording card at all', async () => {
    // It was gated on there being an ACTIVE SESSION, not on there being a
    // recording — so every session ever saved carried a full card of backup
    // explanation and Delete buttons about audio that did not exist, which at
    // phone width pushed the tune list off the first screen.
    const { vm, settle, store, audio } = await mountView();
    await settle();
    audio.__setManifests([]);
    store.__liveSessions.push({ id: 'quiet', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'A reel', startSeconds: 0, endSeconds: 60 },
    ] });
    await vm.refreshPastSessions();
    vm.selectSession('quiet');
    await vm.refreshAudioSessions();

    assert.equal(vm.audioSessionId, 'quiet', 'it is still the session being looked at');
    assert.equal(vm.hasSessionRecording, false, 'but there is nothing to play or back up');
});

await test('a session with a recording still shows it', async () => {
    const { vm, settle, store, audio } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'taped', startedAt: 1000, tunes: [
        { tuneId: 2, settingId: '20', title: 'A reel', startSeconds: 0, endSeconds: 60,
            audioStartSeconds: 30, audioEndSeconds: 50 },
    ] });
    audio.__setManifests([{ sessionId: 'taped', bytes: 1,
        segments: [{ index: 0, startSeconds: 0, durationSeconds: 180 }] }]);
    await vm.refreshPastSessions();
    vm.selectSession('taped');
    await vm.refreshAudioSessions();

    assert.equal(vm.hasSessionRecording, true);
});

await test('a session recording right now shows it before its first segment lands', async () => {
    // Segments are written every three minutes, so a card gated only on what
    // is on disk would appear part way through the first tune — its own kind
    // of surprise, on the one screen where the user has just turned recording
    // on and is looking for confirmation.
    const { vm, settle, audio } = await mountView({ running: true });
    await settle();
    audio.__setManifests([]);
    await vm.refreshAudioSessions();
    assert.equal(vm.hasSessionRecording, false, 'not recording: nothing to show');

    await vm.setRecordAudio(true);
    assert.equal(vm.hasSessionRecording, true);
    // The preference is remembered as the default for the next session, and
    // the fake store keeps it across mounts exactly as the real one does.
    await vm.setRecordAudio(false);
});

await test('the backup state travels in the header, so collapsing cannot hide it', async () => {
    const { vm, settle, store, audio, dropbox } = await mountView();
    await settle();
    store.__liveSessions.push({ id: 'taped', startedAt: 1000, tunes: [] });
    audio.__setManifests([{ sessionId: 'taped', bytes: 1,
        segments: [{ index: 0, startSeconds: 0, durationSeconds: 180 }] }]);
    await vm.refreshPastSessions();
    vm.selectSession('taped');
    await vm.refreshAudioSessions();

    dropbox.__state.label = 'Backed up';
    assert.equal(vm.sessionBackupLabel, 'Backed up');
    assert.equal(vm.sessionNeedsReview, false);

    // A conflict is the one backup state waiting on the user, and the only one
    // allowed to open the panel by itself.
    dropbox.__state.conflict = 'A newer version of this session is in Dropbox.';
    assert.equal(vm.sessionNeedsReview, true);
});

await test('the record-audio switch reaches the RUNNING session', async () => {
    // The whole reason it moved off the Settings page: whether tonight is one
    // to record is a per-session decision, and a session keeps listening while
    // the user is on another route. Writing the preference alone would only
    // affect the NEXT session.
    const { vm, settle, store, live } = await mountView({ running: true });
    await settle();
    assert.equal(vm.recordAudio, false);

    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, true);
    assert.deepEqual(store.__calls.filter(c => c[0] === 'updateUserSettings'),
        [['updateUserSettings', true]], 'remembered as the default for next time');
    assert.equal(live.__syncs.length, 1, 'and applied to the session already running');

    await vm.setRecordAudio(false);
    assert.equal(vm.recordAudio, false);
    assert.equal(live.__syncs.length, 2);
});

await test('it can be decided before a session is started', async () => {
    // Whether an evening is one to record is usually known walking in, so the
    // switch is on the start card too — with no session open it simply sets
    // what the next one does.
    const { vm, settle, live } = await mountView();
    await settle();
    assert.equal(vm.live.hasSession, false);
    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, true);
    assert.equal(live.__syncs.length, 1, 'harmless with nothing running');
});

await test('the switch is disabled where recording is impossible', async () => {
    const { vm, settle, recorder } = await mountView();
    await settle();
    assert.equal(vm.audioRecordingAvailable, true);
    recorder.__state.available = false;
    assert.equal(vm.audioRecordingAvailable, false);
    assert.match(vm.recordAudioLabel, /unavailable/);
    recorder.__state.available = true;
});

await test('the switch does not go stale when the setting changes', async () => {
    // store.userSettings is a PLAIN object assigned in the store's constructor,
    // so a computed reading it has no reactive dependency and Vue caches the
    // first value for the life of the component. The switch then showed a
    // frozen position: it read "Recording this session's audio" while nothing
    // was being recorded, and only ever appeared to work if Settings had been
    // opened first, because Settings.vue puts the same object in its own data()
    // and Vue deep-observes it there.
    const { vm, settle, store } = await mountView({ running: true });
    await settle();

    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, true);

    await vm.setRecordAudio(false);
    assert.equal(vm.recordAudio, false, 'it follows the change, not the first render');

    // And a change made anywhere else still reaches it.
    store.userSettings.recordSessionAudio = true;
    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, true);
});

await test('the switch cannot claim to be recording when it is not', async () => {
    // With a session open it reads the RECORDER, not the stored preference, so
    // a start that cannot succeed snaps it back off with the reason in the
    // session bar — rather than leaving the user believing the evening is being
    // kept. That is the honest direction of the two.
    const { vm, settle, recorder } = await mountView({ running: true });
    await settle();
    recorder.__state.refuse = true;

    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, false, 'the tap did not make it true');
    recorder.__state.refuse = false;
});

await test('recording stopping on its own reaches the switch', async () => {
    // Storage running out stops the recorder without anything on this page
    // asking, and the switch has to follow — it announces its state on the
    // event bus, which is where this listens.
    const { vm, settle, bus, recorder } = await mountView({ running: true });
    await settle();
    await vm.setRecordAudio(true);
    assert.equal(vm.recordAudio, true);

    recorder.__state.isActive = false;
    bus.__fire('sessionAudioState', {
        sessionId: 'abc', recording: false, stoppedReason: 'storage',
    });
    assert.equal(vm.recordAudio, false);
});

await test('with no session open the switch shows what the next one will do', async () => {
    // Nothing is running to report, so the stored preference is the honest
    // answer — and it is what the next session starts as.
    const { vm, settle, store } = await mountView();
    await settle();
    store.userSettings.recordSessionAudio = true;
    assert.equal(vm._recordAudioState(), true);
    store.userSettings.recordSessionAudio = false;
    assert.equal(vm._recordAudioState(), false);
});

await test('the row under the playhead is the transport: ⏸ pauses, ▶ resumes in place', async () => {
    // Playing a tune from the list used to leave its ▶ unchanged, so stopping
    // meant scrolling back up to the player. The current row now toggles;
    // any other row starts its own tune.
    const { vm, settle } = await mountView();
    await settle();
    const calls = [];
    globalThis.__sessionPlayer = {
        togglePlay: () => calls.push('toggle'),
        playTune: (d) => calls.push(`tune:${d.id}`),
    };
    const a = { id: 'a' };
    const b = { id: 'b' };

    globalThis.__playerHost.playback = { playing: true, detectionId: 'a' };
    assert.equal(vm.isPlayingDetection(a), true);
    assert.equal(vm.isPlayingDetection(b), false);
    vm.playDetection(a);
    vm.playDetection(b);
    assert.deepEqual(calls, ['toggle', 'tune:b']);

    // Paused inside tune A: A shows ▶ again, and tapping it resumes rather
    // than jumping back to the tune's start.
    calls.length = 0;
    globalThis.__playerHost.playback = { playing: false, detectionId: 'a' };
    assert.equal(vm.isPlayingDetection(a), false);
    vm.playDetection(a);
    assert.deepEqual(calls, ['toggle']);

    // With no transport row (nothing playable yet), every row starts its tune.
    calls.length = 0;
    globalThis.__playerHost.playback = { playing: true, detectionId: null };
    vm.playDetection(a);
    assert.deepEqual(calls, ['tune:a']);
});

await test('leaving the page parks the shared player instead of stopping it', async () => {
    // Opening a tune's score is a route change that destroys this view. The
    // player used to live here and died with it, stopping the recording
    // mid-tune; now the view only lends it a place on screen.
    const { vm, component, settle } = await mountView();
    await settle();
    const host = globalThis.__playerHost;
    host.sessionId = '';
    vm.$refs = { playerSlot: {} };
    Object.defineProperty(vm, 'audioSessionId', { get: () => 'session-a', configurable: true });
    vm._placePlayer();
    assert.equal(host.sessionId, 'session-a');
    assert.equal(host.shown, true);
    component.beforeDestroy.call(vm);
    assert.equal(host.shown, false, 'parked');
    assert.equal(host.sessionId, 'session-a', 'and still on the same recording, so it keeps playing');
});


console.log('\nsaving an imported recording');

async function mountAnalysedFile() {
    const mounted = await mountView({ indexLoaded: true });
    await mounted.settle();
    const imports = await import(path.join(tmpDir, 'fake-session-import.mjs'));
    imports.__reset();
    const { vm, bus } = mounted;
    vm.viewMode = 'file';
    vm.audioFile = { name: 'Tuesday session.m4a', size: 2048, lastModified: new Date(2026, 8, 22, 23, 0).getTime() };
    vm.file.summary.durationSeconds = 3600;
    bus.__fire('fileAnalysisUpdate', [
        { id: 'f1', tuneId: 1, settingId: '10', title: 'Reel', startSeconds: 0, endSeconds: 60, bestScore: 0.8 },
    ], 3);
    return { ...mounted, imports };
}

await test('saving is offered only once the whole file has been scanned', async () => {
    const { vm, bus } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'analyzing');
    assert.equal(vm.canOfferImportSave, false, 'a half-scanned list would be a session missing its end');
    bus.__fire('fileAnalysisStage', 'done');
    assert.equal(vm.canOfferImportSave, true);
});

await test('the form is pre-filled from the file, never over what was typed', async () => {
    const { vm, bus } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    assert.equal(vm.importSave.name, 'Tuesday session');
    // Ends at the file's date, so starts an hour before it.
    assert.equal(vm.importSave.recordedAt, '2026-09-22T22:00');

    vm.importSave.name = 'The Cobblestone';
    vm.importSave.recordedAt = '2026-09-22T21:30';
    bus.__fire('fileAnalysisStage', 'done');
    assert.equal(vm.importSave.name, 'The Cobblestone');
    assert.equal(vm.importSave.recordedAt, '2026-09-22T21:30');
});

await test('saving hands over the rows on screen, the file and the chosen date', async () => {
    const { vm, bus, imports } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    vm.importSave.recordedAt = '2026-09-22T21:30';
    await vm.saveImportToSessions();

    assert.equal(imports.__calls.length, 1);
    const call = imports.__calls[0];
    assert.equal(call.file, vm.audioFile);
    assert.equal(call.rows, vm.file.detections, 'the corrected rows, not the service\'s list');
    assert.equal(call.durationSeconds, 3600);
    assert.equal(call.startedAt, new Date(2026, 8, 22, 21, 30).getTime());
    assert.equal(call.keepAudio, true, 'the audio is kept unless the user says not to');
    assert.equal(vm.importSave.savedSessionId, 'session-imported');
    assert.ok(vm.pastSessions.some(s => s.id === 'session-imported'), 'and it is in Past Sessions');

    await vm.saveImportToSessions();
    assert.equal(imports.__calls.length, 1, 'a second tap does not save a second copy');
});

await test('the format is chosen before saving, and only where it makes a difference', async () => {
    const { vm, bus, imports } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    assert.equal(vm.importOffersMp3, true, 'an hour of M4A');
    assert.equal(vm.importFormat, 'mp3', 'what is recommended');
    assert.equal(vm.importMp3Bytes, 86400000);
    globalThis.__heavy = true;
    assert.equal(vm.importFormat, 'original', 'unless this device may not manage it');
    vm.importSave.format = 'mp3';
    assert.equal(vm.importFormat, 'mp3', 'which the user may overrule');
    globalThis.__heavy = false;
    vm.importSave.format = 'original';
    assert.equal(vm.importFormat, 'original');
    vm.importSave.keepAudio = false;
    assert.equal(vm.importOffersMp3, false);
    vm.importSave.keepAudio = true;
    await vm.saveImportToSessions();
    assert.equal(imports.__calls[0].format, 'original');

    vm.audioFile = { name: 'evening.wav', size: 400 * 1024 * 1024 };
    assert.equal(vm.importOriginalTooLarge, true);
    vm.importSave.format = '';
    globalThis.__heavy = true;
    assert.equal(vm.importFormat, 'mp3', 'the original could not be kept');
    globalThis.__heavy = false;
    vm.audioFile = { name: 'Tuesday.mp3', size: 1 };
    assert.equal(vm.importOffersMp3, false);
});

await test('a conversion that failed is said, since line marking will be missing', async () => {
    const { vm, bus, imports } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    imports.__next.audio = { kept: true, conversionError: 'out of memory', error: '', code: '' };
    await vm.saveImportToSessions();
    assert.match(vm.importSave.audioNote, /original format.*out of memory/);
});

await test('a session saved without its audio says so, as a warning beside the success', async () => {
    const { vm, bus, imports } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    imports.__next.audio = { kept: false, error: 'Not enough free storage to keep this recording.', code: 'storage' };
    await vm.saveImportToSessions();
    assert.equal(vm.importSave.savedSessionId, 'session-imported');
    assert.equal(vm.importSave.error, '');
    assert.match(vm.importSave.audioNote, /without its audio: Not enough free storage/);
});

await test('a failed save is reported and can be tried again', async () => {
    const { vm, bus, imports } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    imports.__next.fail = new Error('disk full');
    await vm.saveImportToSessions();
    assert.equal(vm.importSave.savedSessionId, null);
    assert.match(vm.importSave.error, /disk full/);
    assert.equal(vm.importSave.saving, false);
    imports.__next.fail = null;
    await vm.saveImportToSessions();
    assert.equal(vm.importSave.savedSessionId, 'session-imported');
});

await test('an unreadable date blocks the save rather than inventing one', async () => {
    const { vm, bus } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    vm.importSave.recordedAt = '';
    assert.equal(vm.importRecordedAtValid, false);
});

await test('the saved session opens in Past Sessions', async () => {
    const { vm, bus } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    await vm.saveImportToSessions();
    await vm.openImportedSession();
    assert.equal(vm.viewMode, 'history');
    assert.equal(vm.selectedSession.id, 'session-imported');
});

await test('choosing another file starts the form again', async () => {
    const { vm, bus } = await mountAnalysedFile();
    bus.__fire('fileAnalysisStage', 'done');
    await vm.saveImportToSessions();
    vm.setAudioFile({ name: 'another.mp3', size: 10 });
    assert.equal(vm.importSave.savedSessionId, null);
    assert.equal(vm.importSave.name, '');
});

console.log('\nmaking sets from the tune list');

// Two sets, the second after a break the session was PAUSED through: on the
// listening clock the tunes are back to back; only the wall clock shows it.
const T = 1_700_000_000_000;
const pausedEvening = () => ({ id: 'eve', name: 'Last Sunday', startedAt: 1000, tunes: [
    { tuneId: 1, settingId: '10', title: 'Kesh, The', startSeconds: 0, endSeconds: 130, startedAtMs: T, endedAtMs: T + 120000 },
    { tuneId: 2, settingId: '20', title: 'Silver Spear, The', startSeconds: 131, endSeconds: 260, startedAtMs: T + 131000, endedAtMs: T + 250000 },
    { tuneId: 3, settingId: '30', title: 'Butterfly, The', startSeconds: 261, endSeconds: 390, startedAtMs: T + 900000, endedAtMs: T + 1020000 },
    { tuneId: 4, settingId: '40', title: 'Morning Dew, The', startSeconds: 391, endSeconds: 520, startedAtMs: T + 1031000, endedAtMs: T + 1150000 },
] });

await test('a saved session is split into its sets, and a run opens the dialog in played order', async () => {
    const { vm, settle, store, bus } = await mountView({ indexLoaded: true });
    await settle();
    store.__liveSessions.push(pausedEvening());
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    const runs = vm.detectionRuns;
    assert.deepEqual(runs.map(r => r.rows.map(x => x.title)),
        [['Kesh, The', 'Silver Spear, The'], ['Butterfly, The', 'Morning Dew, The']]);
    assert.deepEqual(runs.map(r => r.number), [1, 2]);
    vm.makeSetFromRun(runs[1]);
    const [name, payload] = bus.__emitted.find(e => e[0] === 'showAddToSet');
    assert.equal(name, 'showAddToSet');
    assert.deepEqual(payload.tunes.map(t => [t.tuneID, t.settingID]), [[3, '30'], [4, '40']]);
    assert.equal(payload.name, 'Last Sunday · set 2');
    assert.equal(payload.notes, 'From the session Last Sunday.');
});

await test('ticked rows go to the dialog in played order, whatever order they were ticked in', async () => {
    const { vm, settle, store, bus } = await mountView({ indexLoaded: true });
    await settle();
    store.__liveSessions.push(pausedEvening());
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    const rows = vm.activeDetections;
    vm.toggleRowSelected(rows[3]);
    vm.toggleRowSelected(rows[0]);
    vm.toggleRowSelected(rows[2]);
    vm.toggleRowSelected(rows[2]);
    assert.equal(vm.selectedRows.length, 2);
    vm.makeSetFromSelection();
    const payload = bus.__emitted.find(e => e[0] === 'showAddToSet')[1];
    assert.deepEqual(payload.tunes.map(t => t.title), ['Kesh, The', 'Morning Dew, The']);
    assert.equal(payload.name, 'Last Sunday', 'a hand-picked set is not numbered');
    // A run header toggles its own rows only.
    vm.toggleRunSelected(vm.detectionRuns[1]);
    assert.equal(vm.runSelectionState(vm.detectionRuns[1]), 'all');
    assert.equal(vm.runSelectionState(vm.detectionRuns[0]), 'some');
});

await test('a tune with no score available cannot be ticked, and select-all skips it', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: false });
    await settle();
    store.__favourites.push({ result: { settingID: '20', displayName: 'Silver Spear, The',
                                        setting: { tune_id: 2, setting_id: '20', abc: 'X:1' } } });
    store.__liveSessions.push(pausedEvening());
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    assert.deepEqual(vm.activeDetections.map(vm.canUseInSet), [false, true, false, false],
        'with no index loaded only the starred tune has a score');
    vm.toggleSelectAllRows();
    assert.deepEqual(vm.selectedRows.map(r => r.title), ['Silver Spear, The']);
    assert.equal(vm.allSelectableSelected, true);
});

await test('a live tick survives a re-cluster that renumbers the rows, and goes with its row', async () => {
    const { vm, settle, bus, component } = await mountView({ running: true, indexLoaded: true, detections: [
        { id: '1-0-0', tuneId: 1, title: 'Kesh, The', startSeconds: 0, endSeconds: 120 },
        { id: '2-1-118', tuneId: 2, title: 'Silver Spear, The', startSeconds: 118, endSeconds: 240 },
    ] });
    await settle();
    vm.viewMode = 'live';
    vm._syncLiveFromService();
    vm.toggleRowSelected(vm.activeDetections[1]);
    // The next cycle renumbers the row (an earlier blip dropped, a merge).
    bus.__fire('liveAnalysisUpdate', [
        { id: '1-0-0-m', tuneId: 1, title: 'Kesh, The', startSeconds: 0, endSeconds: 120 },
        { id: '2-0-118', tuneId: 2, title: 'Silver Spear, The', startSeconds: 118, endSeconds: 250 },
    ]);
    component.watch.activeDetections.call(vm, vm.activeDetections);
    assert.deepEqual(vm.selectedRows.map(r => r.title), ['Silver Spear, The']);
    // The row disappears: the tick is dropped rather than coming back later.
    bus.__fire('liveAnalysisUpdate', [
        { id: '1-0-0', tuneId: 1, title: 'Kesh, The', startSeconds: 0, endSeconds: 250 },
    ]);
    component.watch.activeDetections.call(vm, vm.activeDetections);
    assert.deepEqual(vm.selectedRowKeys, []);
});

await test('switching sessions or modes clears the ticks', async () => {
    const { vm, settle, component } = await mountView({ indexLoaded: true });
    await settle();
    vm.selectedRowKeys = ['0'];
    component.watch.viewMode.call(vm, 'history');
    assert.deepEqual(vm.selectedRowKeys, []);
    vm.selectedRowKeys = ['0'];
    component.watch['activeSession.id'].handler.call(vm, 'other');
    assert.deepEqual(vm.selectedRowKeys, []);
});

await test('editing a saved session keeps each tune\'s wall-clock span', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: true });
    await settle();
    store.__liveSessions.push(pausedEvening());
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    await vm.removeDetection(vm.activeDetections[0].id);
    const tunes = store.__liveSessions[0].tunes;
    assert.equal(tunes.length, 3);
    assert.equal(tunes[1].startedAtMs, T + 900000, 'or the session would stop splitting into sets after one edit');
    assert.equal(tunes[1].endedAtMs, T + 1020000);
});

await test('a run is named by a set only when it played every tune of that set', async () => {
    const { vm, settle, store } = await mountView({ indexLoaded: true });
    await settle();
    const e = id => ({ result: { settingID: 's' + id, setting: { tune_id: id } } });
    store.__tuneSets.push({ id: 'r10', name: 'Reels 10', entries: [e(1), e(2)] });
    store.__tuneSets.push({ id: 'part', name: 'Partly played', entries: [e(3), e(9)] });
    await vm.loadTuneSets();
    store.__liveSessions.push(pausedEvening());
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    const [first, second] = vm.detectionRuns;
    assert.deepEqual(first.savedAs.map(s => s.name), ['Reels 10']);
    assert.deepEqual(second.savedAs, [], 'one tune of a set played is not the set');
    assert.deepEqual(second.includes, []);
    assert.equal(first.number, null, 'a saved run is called by its set name, not a number');
    assert.equal(second.number, 1, 'so the unnamed runs are numbered without a gap');
});

await test('the list is split by tune type, and a correction to another type splits it again', async () => {
    const { __dances } = await import(path.join(tmpDir, 'fake-backend.mjs'));
    Object.assign(__dances, { 1: 'jig', 2: 'reel', 3: 'slip jig' });
    const { vm, settle, store, component } = await mountView({ indexLoaded: true });
    await settle();
    // Not in the index, so its type comes from the favourite.
    store.__favourites.push({ result: { settingID: '40', setting: { tune_id: 4, dance: 'slip jig', abc: 'X:1' } } });
    // A short stop between the first two: a new type needs one.
    const evening = pausedEvening();
    Object.assign(evening.tunes[1], { startSeconds: 141, startedAtMs: T + 141000 });
    store.__liveSessions.push(evening);
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    await component.watch.detectedTuneIDs.call(vm);
    await settle();
    assert.deepEqual(vm.detectionRuns.map(r => r.rows.length), [1, 1, 2]);
    vm.activeDetections[1].selectedTuneId = 1;
    assert.deepEqual(vm.detectionRuns.map(r => r.rows.length), [2, 2]);
    for (const id of Object.keys(__dances)) delete __dances[id];
});

await test('types not known before the index loaded are asked for again when it has', async () => {
    const { __dances } = await import(path.join(tmpDir, 'fake-backend.mjs'));
    const { vm, settle, store, bus } = await mountView({ indexLoaded: false });
    await settle();
    // A short stop between the first two: a new type needs one.
    const evening = pausedEvening();
    Object.assign(evening.tunes[1], { startSeconds: 141, startedAtMs: T + 141000 });
    store.__liveSessions.push(evening);
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    await vm.loadTuneTypes();
    assert.deepEqual(vm.detectionRuns.map(r => r.rows.length), [2, 2]);
    Object.assign(__dances, { 1: 'jig', 2: 'reel' });
    bus.__fire('indexLoaded');
    await settle();
    assert.deepEqual(vm.detectionRuns.map(r => r.rows.length), [1, 1, 2]);
    for (const id of Object.keys(__dances)) delete __dances[id];
});

await test('rows show the type of tune, from a starred setting until the index is loaded', async () => {
    const { vm, settle, store, bus, component } = await mountView({ indexLoaded: false });
    const backend = await import(path.join(tmpDir, 'fake-backend.mjs'));
    await settle();
    store.__liveSessions.push(pausedEvening());
    store.__favourites.push({ result: { settingID: '20', setting: { tune_id: 2, dance: 'hornpipe', abc: 'A' } } });
    await vm.refreshPastSessions();
    vm.selectSession('eve');
    component.watch.detectedTuneIDs.call(vm);
    await settle();
    const shown = () => vm.activeDetections.map(vm.tuneTypeFor);
    assert.deepEqual(shown(), ['', 'hornpipe', '', '']);
    Object.assign(backend.__dances, { 1: 'jig', 2: 'reel', 7: 'polska' });
    bus.__fire('indexLoaded');
    await settle();
    assert.deepEqual(shown(), ['jig', 'reel', '', ''], 'the index answers, and an unknown tune shows nothing');
    // Another tune chosen for a row: the watcher looks the new one up.
    vm.activeDetections[2].selectedTuneId = 7;
    assert.equal(vm.detectedTuneIDs, '1,2,7,4');
    component.watch.detectedTuneIDs.call(vm);
    await settle();
    assert.deepEqual(shown(), ['jig', 'reel', 'polska', '']);
    assert.ok(vm.savedTunes().every(tune => !('dance' in tune) && !('type' in tune)), 'looked up, not stored');
    for (const id of Object.keys(backend.__dances)) delete backend.__dances[id];
});

await rm(tmpDir, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
