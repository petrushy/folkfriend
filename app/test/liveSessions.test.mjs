// Unit tests for saved live-listening sessions ("Past Sessions"): the
// store.js CRUD/cap/export-import safety, and the liveAnalysis.js
// orchestration that decides when a session is fresh vs resumed, when it gets
// saved, and how Stop/Clear finalize it.
//
// Run with:  node app/test/liveSessions.test.mjs
//
// The properties worth pinning here are not "does it save a record". They are
// the ones that make Resume/Clear actually work as described to the user:
//
//   - History is recorded UNCONDITIONALLY, never gated by geoTagDetections —
//     that setting controls only whether a location gets attached.
//   - A session is saved on the EDGE (the tail tune changes), not every
//     analysis cycle, so an hours-long session doesn't hammer IndexedDB.
//   - start() called a second time on an already-open session RESUMES rather
//     than resets — the whole point of Stop no longer being destructive.
//   - stop() flushes the tail tune's current endSeconds even when the edge
//     tracker itself has gone quiet, so the stored copy is never stale by
//     however long the last tune kept playing.
//   - clear() is the only thing that finalizes (endedAt) and resets state so
//     the next start() is unambiguously fresh.
//
// store.js is loaded from source with its imports rewritten to in-memory
// fakes, following sightings.test.mjs's loadStore(). liveAnalysis.js is
// loaded from source the same way, following liveAnalysisReject.test.mjs's
// loadService() — real clustering/collapse, fake microphone/backend/geo/store.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

import { loadSessionAnalysisModule, sessionAnalysisTmpDir } from './helpers/loadSessionAnalysis.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const storeTmpDir = path.join(here, '.tmp-live-sessions-store');
const serviceTmpDir = path.join(here, '.tmp-live-sessions-service');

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

// --- store.js half ----------------------------------------------------------

const STORE_FAKES = {
    // Failures are injected at the IndexedDB boundary, which is where they
    // actually happen (quota, a closed connection). Faking a rejecting
    // store.upsertLiveSession() instead tests a layer that cannot fail in
    // production — store._dbSet used to swallow the error, so the real code
    // never saw one and the whole save-error path was dead.
    'fake-idb.mjs': `
export const __db = new Map();
export let __failWrites = new Set();
export let __failReads = new Set();
export function __failWritesTo(key) { __failWrites.add(key); }
export function __failReadsOf(key) { __failReads.add(key); }
export function __allowAll() { __failWrites.clear(); __failReads.clear(); }
export async function get(key) {
    if (__failReads.has(key)) throw new Error('read failed');
    return __db.get(key);
}
export async function set(key, value) {
    if (__failWrites.has(key)) throw new Error('QuotaExceededError');
    __db.set(key, value);
}
export async function del(key) { __db.delete(key); }
`,
    'fake-eventbus.mjs': `
export const __events = [];
export default { $emit: (name, payload) => __events.push({ name, payload }), $on() {}, $off() {} };
`,
    'fake-sync.mjs': `
export const __records = [];
export const __subs = [];
export function pushFavouriteRecords() {}
export function pendingFavourites() { return new Map(); }
export function forgetPendingFavourite() {}
export function getFavouritesSyncState() { return { pending: 0 }; }
export function subscribeFavourites() { return () => {}; }
export function subscribeCollection(uid, name, handlers) {
    __subs.push({ uid, name, handlers });
    return () => {};
}
export function pushRecord(uid, name, record) { __records.push({ op: 'push', name, record }); }
export function pushRecords(uid, name, records) {
    for (const record of records) __records.push({ op: 'push', name, record });
}
export function deleteRecord(uid, name, id) { __records.push({ op: 'delete', name, id }); }
export function deleteRecords(uid, name, ids) {
    for (const id of ids) __records.push({ op: 'delete', name, id });
}
export function __reset() { __records.length = 0; __subs.length = 0; }
`,
    'fake-ai.mjs': `
export const DEFAULT_MODEL = 'claude-haiku-4-5';
export function resolveModel(model) { return model || DEFAULT_MODEL; }
export function estimateCostUsd() { return 0; }
export async function generateNoteForTune() { return { status: 'no-discussion' }; }
`,
    'fake-firebase-auth.mjs': `
export class GoogleAuthProvider {}
export const browserPopupRedirectResolver = {};
export async function signInWithPopup() {}
export async function signOut() {}
`,
    'fake-firebase-analytics.mjs': `
export function logEvent() {}
`,
};

class FakeLocalStorage {
    constructor() { this.map = new Map(); }
    getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
    setItem(key, value) { this.map.set(key, String(value)); }
    removeItem(key) { this.map.delete(key); }
}

async function loadStore() {
    await mkdir(storeTmpDir, { recursive: true });
    for (const [name, source] of Object.entries(STORE_FAKES)) {
        await writeFile(path.join(storeTmpDir, name), source);
    await writeFile(path.join(storeTmpDir, 'fake-audio-store.mjs'), `
// store.js deletes a session's recording alongside the record. That path is
// covered against the real store in sessionAudio.test.mjs; here it only has to
// resolve.
export async function deleteSessionAudio() {}
export const __reclaimCalls = [];
// The cloud copy goes with an explicit session delete, so the fake records it:
// "delete session" leaving three hours of a room in the user's Dropbox, with
// the record that pointed at it gone, is the failure this covers.
export const __cloudDeleted = [];
export async function deleteCloudAudio(id) { __cloudDeleted.push(id); return true; }
export async function reclaimAudioForMissingSessions(ids) {
    __reclaimCalls.push([...(ids || [])]);
    return 0;
}
`);
    }
    for (const name of ['schema.js', 'places.mjs']) {
        await writeFile(
            path.join(storeTmpDir, name.replace('.js', '.mjs')),
            await readFile(path.join(srcDir, 'js', name), 'utf8'),
        );
    }

    let source = await readFile(path.join(srcDir, 'services', 'store.js'), 'utf8');
    const replacements = [
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from 'idb-keyval'", "from './fake-idb.mjs'"],
        ["from '@/js/schema'", "from './schema.mjs'"],
        ["from '@/js/places.mjs'", "from './places.mjs'"],
        ["from './aiSummary.js'", "from './fake-ai.mjs'"],
        ["from './sessionAudioStore.js'", "from './fake-audio-store.mjs'"],
        ["from 'firebase/auth'", "from './fake-firebase-auth.mjs'"],
        ["from './sync.js'", "from './fake-sync.mjs'"],
        ["from 'firebase/analytics'", "from './fake-firebase-analytics.mjs'"],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in store.js`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(storeTmpDir, 'store.mjs'), source);

    globalThis.localStorage = new FakeLocalStorage();

    const idb = await import(path.join(storeTmpDir, 'fake-idb.mjs'));
    idb.__db.clear();
    idb.__allowAll();
    const bus = await import(path.join(storeTmpDir, 'fake-eventbus.mjs'));
    bus.__events.length = 0;

    const mod = await import(`${path.join(storeTmpDir, 'store.mjs')}?v=${Math.random()}`);
    const audio = await import(path.join(storeTmpDir, 'fake-audio-store.mjs'));
    audio.__cloudDeleted.length = 0;
    return { store: mod.default, bus, idb, audio };
}

// --- liveAnalysis.js half ----------------------------------------------------

const FAKE_MIC = `
export let __healthy = true;
export let __startCalls = 0;
export function __setHealthy(v) { __healthy = v; }
export function __resetCalls() { __startCalls = 0; }
export function __reset() { __healthy = true; __startCalls = 0; __pcm = new Float32Array(0); }
export let __pcm = new Float32Array(0);
export function __setPcm(n) { __pcm = new Float32Array(n); }
export default {
    audioCtx: null,
    sampleRate: 44100,
    async startContinuous() { __startCalls++; },
    async stopContinuous() {},
    async ensureMicHealthy() { return __healthy; },
    getContinuousAudio() { return __pcm; },
    checkSoundLost() { return !!globalThis.__soundLost; },
    noteAnalysisTime() {},
};`;
// Controllable: a test can hold a transcription open across a Pause, which is
// the window in which a stale loop does its damage.
const FAKE_BACKEND = `
export const __calls = [];
export let __pending = null;
export function __holdNext() {
    let release;
    __pending = { promise: new Promise(r => { release = r; }), release };
    return __pending;
}
// What every un-held call answers. A test of the cadence needs a backend that
// answers quickly and the same way each time.
export let __response = null;
export function __respondWith(r) { __response = r; }
export function __reset() { __calls.length = 0; __pending = null; __response = null; }
export default {
    async transcribePCMSignal() { return { contour: 'stuvwxyzstuvwxyz' }; },
    async transcribeAndQueryPCMSignal(pcm, sampleRate) {
        __calls.push({ length: pcm.length, sampleRate, at: Date.now() });
        if (__pending) {
            const held = __pending;
            __pending = null;
            return held.promise;
        }
        return __response ? JSON.parse(JSON.stringify(__response)) : { results: [] };
    },
};`;
const FAKE_GEO = `
export let __fix = null;
export function __setFix(f) { __fix = f; }
export function __reset() { __fix = null; }
export default { beginSession() {}, async getFix() { return __fix; } };
`;
const FAKE_STORE = `
export const __sessions = [];
export let __upsertCalls = 0;
// A queue of per-call delays (ms), consumed in call order, so a test can make
// an EARLIER write finish LATER than a write made after it — the only way to
// actually exercise a write-ordering race rather than coincidentally passing
// because two equal delays preserve call order.
export let __delays = [];
export function __setDelays(ds) { __delays = ds.slice(); }
// Makes the next N writes reject, for the save-failure paths.
export let __failUpserts = 0;
export function __failNextUpserts(n) { __failUpserts = n; }
export const userSettings = { geoTagDetections: false, recordSessionAudio: false, sessionAudioBitrateKbps: 64 };
export default {
    userSettings,
    state: { indexLoaded: true },
    async addSighting() {},
    async upsertLiveSession(session) {
        __upsertCalls++;
        const delay = __delays.length ? __delays.shift() : 0;
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (__failUpserts > 0) { __failUpserts--; throw new Error('quota exceeded'); }
        const record = { ...session };
        const i = __sessions.findIndex(s => s.id === record.id);
        if (i === -1) __sessions.unshift(record); else __sessions[i] = record;
        return record;
    },
    async deleteLiveSession(id) {
        const index = __sessions.findIndex(s => s.id === id);
        if (index >= 0) __sessions.splice(index, 1);
    },
    async getLiveSessions() { return __sessions.slice(); },
    async getLiveSessionsStrict() { return __sessions.slice(); },
    async setOpenLiveSession(state) { __openSession = state; },
    async getOpenLiveSession() { return __openSession; },
    async clearOpenLiveSession() { __openSession = null; },
};
export let __openSession = null;
export function __setOpenSession(s) { __openSession = s; }
export function __reset() {
    __sessions.length = 0;
    __upsertCalls = 0;
    __delays = [];
    __failUpserts = 0;
    __openSession = null;
    userSettings.geoTagDetections = false;
    userSettings.recordSessionAudio = false;
}
`;
const FAKE_EVENTBUS = `
export const __emits = [];
export default { $emit(name, payload) { __emits.push({ name, payload }); }, $on() {}, $off() {} };
`;
const FAKE_RECORDER = `
// Session audio is a separate concern from the session state machine these
// tests cover, and the real recorder needs a MediaRecorder node does not have.
// sessionAudio.test.mjs drives the real one.
export const __calls = [];
export function __reset() {
    __calls.length = 0;
    recorder.isActive = false;
    recorder.isRecording = false;
    recorder.stoppedReason = null;
    __resumeDelayMs = 0;
    __maxConcurrent = 0;
    __inFlight = 0;
}
export let __resumeDelayMs = 0;
export function __setResumeDelay(ms) { __resumeDelayMs = ms; }
// How many reconcile operations were ever in flight at once. Serialisation is
// not observable from the end state alone — the late read and the re-read each
// cover the other — so this is what pins it.
export let __maxConcurrent = 0;
let __inFlight = 0;
export function __resetConcurrency() { __maxConcurrent = 0; __inFlight = 0; }
function __enter() { __inFlight++; __maxConcurrent = Math.max(__maxConcurrent, __inFlight); }
function __exit() { __inFlight--; }
const recorder = {
    isRecording: false, isActive: false, audioSeconds: null, stoppedReason: null,
    // A resume/begin makes the recorder ACTIVE, which is what the "carries on
    // recording after an opt-out" case turns on: a paused recorder still holds
    // its session, so anything guarding on isActive alone restarts it.
    async begin() { __calls.push('begin'); recorder.isActive = true; return true; },
    // resume() reads the manifest in the real one, so it does NOT settle
    // synchronously. That gap IS the race: an OFF arriving inside it sees
    // isActive false, concludes there is nothing to stop, and the older ON then
    // finishes and starts recording anyway. A fake that resolves immediately
    // has no such window and certifies the bug as fixed.
    async resume() {
        __calls.push('resume');
        __enter();
        try {
            if (__resumeDelayMs) await new Promise(r => setTimeout(r, __resumeDelayMs));
            recorder.isActive = true;
            if (recorder.stoppedReason === 'storage') recorder.stoppedReason = null;
            return true;
        } finally { __exit(); }
    },
    async stop() { __calls.push('stop'); recorder.isRecording = false; },
    async end(id) {
        this.finishedId = id;
        __calls.push('end');
        __enter();
        try {
            if (__resumeDelayMs) await new Promise(r => setTimeout(r, __resumeDelayMs));
            recorder.isActive = false;
            recorder.isRecording = false;
        } finally { __exit(); }
    },
    async discard(id) { __calls.push(['discard', id]); recorder.isActive = false; },
    // Refuses while stopped, exactly as the real one does. Without that a test
    // of "an ordinary Resume recovers from a full disk" passes against code
    // that never clears the stop.
    // Spans a tick like the real one, which opens a MediaRecorder behind a
    // transition promise. That matters for the overlap test: the crossed state
    // this guards against is an ensureRecording() landing while an end() is
    // still tearing the recorder down.
    async ensureRecording() {
        __calls.push('ensureRecording');
        if (recorder.stoppedReason) return false;
        __enter();
        try {
            if (__resumeDelayMs) await new Promise(r => setTimeout(r, __resumeDelayMs));
            if (recorder.isActive) recorder.isRecording = true;
            return recorder.isActive;
        } finally { __exit(); }
    },
    // Only resume() clears it, mirroring _clearStorageStop().
    __stopForStorage() { recorder.stoppedReason = 'storage'; recorder.isRecording = false; },
};
export default recorder;`;

// stop() QUEUES its save rather than waiting for it, so the previous test's
// last write can still be in flight when the next test starts — and land in
// the shared fake store after it was reset, e.g. overwriting the resume state
// a restore test just wrote. Drain it before building another instance.
let previousService = null;

async function loadService({ keepStore = false } = {}) {
    if (previousService) await previousService._saveChain.catch(() => {});
    await mkdir(serviceTmpDir, { recursive: true });
    await loadSessionAnalysisModule();

    await writeFile(path.join(serviceTmpDir, 'fake-mic.mjs'), FAKE_MIC);
    await writeFile(path.join(serviceTmpDir, 'fake-backend.mjs'), FAKE_BACKEND);
    await writeFile(path.join(serviceTmpDir, 'fake-geo.mjs'), FAKE_GEO);
    await writeFile(path.join(serviceTmpDir, 'fake-store.mjs'), FAKE_STORE);
    await writeFile(path.join(serviceTmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
    await writeFile(path.join(serviceTmpDir, 'fake-recorder.mjs'), FAKE_RECORDER);

    let source = await readFile(path.join(srcDir, 'services', 'liveAnalysis.js'), 'utf8');
    const sessionAnalysisCopy = path.join(sessionAnalysisTmpDir, 'sessionAnalysis.mjs');
    const biasModule = path.join(srcDir, 'js', 'biasResults.mjs');
    const replacements = [
        ["from './mic.js'", "from './fake-mic.mjs'"],
        ["from './backend.js'", "from './fake-backend.mjs'"],
        ["from './geo.js'", "from './fake-geo.mjs'"],
        ["from './sessionRecorder.js'", "from './fake-recorder.mjs'"],
        ["from './store.js'", "from './fake-store.mjs'"],
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from '@/js/sessionAnalysis.js'", `from '${sessionAnalysisCopy}'`],
        ["from '@/js/biasResults.mjs'", `from '${biasModule}'`],
        ["from '@/js/detectionFreshness.mjs'", `from '${path.join(srcDir, 'js', 'detectionFreshness.mjs')}'`],
        ["from '@/js/tuneCapture.mjs'", `from '${path.join(srcDir, 'js', 'tuneCapture.mjs')}'`],
        ["from '@/js/liveCadence.mjs'", `from '${path.join(srcDir, 'js', 'liveCadence.mjs')}'`],
        ["from '@/js/scorePosition.mjs'", `from '${path.join(srcDir, 'js', 'scorePosition.mjs')}'`],
        ["from '@/js/audioKeep.mjs'", `from '${path.join(srcDir, 'js', 'audioKeep.mjs')}'`],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in liveAnalysis.js`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(serviceTmpDir, 'liveAnalysis.mjs'), source);

    const store = await import(path.join(serviceTmpDir, 'fake-store.mjs'));
    const geo = await import(path.join(serviceTmpDir, 'fake-geo.mjs'));
    const bus = await import(path.join(serviceTmpDir, 'fake-eventbus.mjs'));
    const mic = await import(path.join(serviceTmpDir, 'fake-mic.mjs'));
    const backend = await import(path.join(serviceTmpDir, 'fake-backend.mjs'));
    backend.__reset();
    // keepStore models a RELOAD: a brand new service instance over storage
    // that still holds what the previous one wrote.
    if (!keepStore) store.__reset();
    geo.__reset();
    mic.__reset();
    bus.__emits.length = 0;

    const mod = await import(`${path.join(serviceTmpDir, 'liveAnalysis.mjs')}?v=${Math.random()}`);
    const service = mod.default;
    previousService = service;

    const recorder = await import(path.join(serviceTmpDir, 'fake-recorder.mjs'));
    recorder.__reset();
    return { service, store, geo, bus, mic, backend, recorder };
}

// One window match, as _runLoop would push it.
function match(tuneId, startSeconds, score = 0.7) {
    return {
        startSeconds,
        tuneId,
        settingId: String(tuneId * 10),
        sourceUrl: '',
        dataset: '',
        displayName: `tune-${tuneId}`,
        score,
        alternatives: [],
    };
}

// Feeds a run of consecutive windows for one tune, at the service's step, and
// re-clusters — what _runLoop would do on each accepted cycle.
function play(service, tuneId, fromSeconds, windowCount, score = 0.7) {
    for (let i = 0; i < windowCount; i++) {
        service._windowMatches.push(
            match(tuneId, fromSeconds + i * service.options.stepSeconds, score));
    }
    service.elapsedSeconds =
        fromSeconds + (windowCount - 1) * service.options.stepSeconds;
    service._recluster();
}

async function run() {
    await test('individual and bulk session deletion preserve Dropbox archives', async () => {
        const { store, audio } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        await store.upsertLiveSession({ id: 's2', startedAt: 2, tunes: [] });
        audio.__cloudDeleted.length = 0;
        await store.deleteLiveSession('s1');
        await store.clearLiveSessions();
        assert.deepEqual(audio.__cloudDeleted, []);
        assert.deepEqual(await store.getLiveSessions(), []);
    });

    await test('a backup refuses to be written rather than be incomplete', async () => {
        // Every ordinary getter answers a failed read with [], which is right
        // for rendering a list and catastrophic for a backup: the file is
        // written, looks whole, and has silently lost an entire category. The
        // user finds out while restoring it, which is the one moment they can
        // no longer do anything about it.
        const { store, idb } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });

        idb.__failReadsOf('liveSessions');
        await assert.rejects(() => store.exportUserData());
        idb.__allowAll();

        const json = JSON.parse(await store.exportUserData());
        assert.equal(json.version, 6);
        assert.equal(json.liveSessions.length, 1, 'sessions travel in the backup');
    });

    await test('the backup carries session metadata but never audio', async () => {
        // The tune list, times, place and the playback offsets are what cannot
        // be regenerated. The audio is hundreds of megabytes and does not
        // belong in a file people mail to themselves.
        const { store } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, name: 'The Cobblestone', customName: true, tunes: [
            { tuneId: 2, title: 'The Kesh', startSeconds: 0, endSeconds: 60,
                audioStartSeconds: 30, audioEndSeconds: 90, audioAnchorSeconds: 25 },
        ] });

        const json = await store.exportUserData();
        const parsed = JSON.parse(json);
        assert.equal(parsed.liveSessions[0].name, 'The Cobblestone');
        assert.equal(parsed.liveSessions[0].tunes[0].audioAnchorSeconds, 25,
            'the playback offsets survive, so a restored session can still seek');

        // Structural, not a string search: the payload's top-level keys are a
        // fixed set, and none of them is an audio store.
        assert.deepEqual(Object.keys(parsed).sort(), [
            'exportedAt', 'favouriteItems', 'historyItems', 'liveSessions',
            'places', 'tuneSets', 'tuneSightings', 'userSettings', 'version',
        ]);
        assert.ok(!Object.keys(parsed).some(k => k.startsWith('sessionAudio')));
        assert.ok(!('segments' in parsed.liveSessions[0]), 'no audio manifest rides along');
    });

    await rm(storeTmpDir, { recursive: true, force: true });
    await rm(serviceTmpDir, { recursive: true, force: true });

    console.log('\nstore — saved live sessions (Past Sessions)');

    await test('upsertLiveSession creates then updates by id, not duplicates', async () => {
        const { store } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1000, endedAt: null, tunes: [{ tuneId: 1 }] });
        await store.upsertLiveSession({ id: 's1', startedAt: 1000, endedAt: 2000, tunes: [{ tuneId: 1 }, { tuneId: 2 }] });
        const sessions = await store.getLiveSessions();
        assert.equal(sessions.length, 1, 'the second call updates in place rather than duplicating');
        assert.equal(sessions[0].tunes.length, 2);
        assert.equal(sessions[0].endedAt, 2000);
    });

    await test('every session write advances updatedAt, monotonically', async () => {
        // The one field that tells another device whether its copy of a session
        // is ahead of or behind the one in front of it. Dropbox arbitrates on
        // it; without it, it compared the two copies whole and called every
        // ordinary cross-device difference a conflict.
        const { store } = await loadStore();
        const first = await store.upsertLiveSession({ id: 's1', startedAt: 1000, tunes: [] });
        assert.ok(first.updatedAt > 0, 'a saved session carries a stamp');

        const second = await store.upsertLiveSession({ id: 's1', startedAt: 1000, tunes: [{ tuneId: 1 }] });
        assert.ok(second.updatedAt >= first.updatedAt, 'a later write is never older');

        const edited = await store.updateLiveSession('s1', { name: 'Renamed' });
        assert.ok(edited.updatedAt > second.updatedAt, 'an edit advances it too');

        // A copy that arrived stamped ahead of this device's clock — skew, or a
        // device whose clock is simply right where this one is slow. Wall clock
        // alone would write a LOWER stamp here, and this device could then
        // never replace that copy in Dropbox again.
        const ahead = await store.upsertLiveSession({ id: 's2', startedAt: 2000, tunes: [], updatedAt: Date.now() + 600_000 });
        assert.ok(ahead.updatedAt > Date.now() + 599_000, 'it steps past a future stamp rather than behind it');
    });

    await test('saved sessions are retained beyond the former 300-session limit', async () => {
        const { store } = await loadStore();
        for (let i = 0; i < 301; i++) {
            await store.upsertLiveSession({ id: `s${i}`, startedAt: i, endedAt: i, tunes: [] });
        }
        const sessions = await store.getLiveSessions();
        assert.equal(sessions.length, 301);
        assert.ok(sessions.some(s => s.id === 's0'), 'the oldest session is still saved');
        assert.ok(sessions.some(s => s.id === 's300'), 'the most recent session survives');
    });

    await test('deleteLiveSession removes exactly one record and emits an event', async () => {
        const { store, bus } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        await store.upsertLiveSession({ id: 's2', startedAt: 2, tunes: [] });
        bus.__events.length = 0;
        await store.deleteLiveSession('s1');
        const sessions = await store.getLiveSessions();
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0].id, 's2');
        assert.ok(bus.__events.some(e => e.name === 'liveSessionsChanged'));
    });

    await test('clearLiveSessions empties the list and emits an event', async () => {
        const { store, bus } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        bus.__events.length = 0;
        await store.clearLiveSessions();
        assert.equal((await store.getLiveSessions()).length, 0);
        assert.ok(bus.__events.some(e => e.name === 'liveSessionsChanged'));
    });

    await test('exportUserData reports version 6 and includes liveSessions', async () => {
        const { store } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [{ tuneId: 1 }] });
        const exported = JSON.parse(await store.exportUserData());
        assert.equal(exported.version, 6);
        assert.equal(exported.liveSessions.length, 1);
    });

    await test('an older backup without liveSessions does not wipe existing sessions', async () => {
        const { store } = await loadStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        await store.importUserData(JSON.stringify({ version: 4, historyItems: [], favouriteItems: [] }));
        assert.equal((await store.getLiveSessions()).length, 1, 'an older backup must not delete sessions');
    });

    console.log('\nstore — a failed write is a failure, not a success');

    await test('a failed session write rejects instead of reporting success', async () => {
        const { store, idb } = await loadStore();
        idb.__failWritesTo('liveSessions');

        await assert.rejects(
            () => store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] }),
            // store._dbSet swallows write errors, which is right for data that
            // can be re-fetched and catastrophically wrong here: the session
            // lives in memory until this write lands, so a swallowed failure
            // means the UI is told it saved and Finish then discards the only
            // copy. Session persistence uses the strict path.
            /Quota/,
        );
    });

    await test('a failed read never presents as an empty collection', async () => {
        const { store, idb } = await loadStore();
        await store.upsertLiveSession({ id: 'keep-me', startedAt: 1, tunes: [{ tuneId: 1 }] });
        idb.__failReadsOf('liveSessions');

        await assert.rejects(() => store.upsertLiveSession({ id: 's2', startedAt: 2, tunes: [] }));

        // The mutation reads the current list, changes it and writes it back.
        // Substituting [] for a failed read would write that empty array over
        // a history we simply could not see — one unreadable read becoming a
        // wiped log.
        idb.__allowAll();
        const kept = await store.getLiveSessions();
        assert.equal(kept.length, 1, 'the stored history is untouched by a failed read');
        assert.equal(kept[0].id, 'keep-me');
    });

    await test('a failed resume-state write is reported too', async () => {
        const { store, idb } = await loadStore();
        idb.__failWritesTo('openLiveSession');
        await assert.rejects(() => store.setOpenLiveSession({ sessionId: 's1' }),
            'resume state that silently failed to save is a session that cannot be recovered');
    });

    await test('names include the matching place only when enabled, and manual names survive', async () => {
        const { store } = await loadStore();
        store.getPlaces = async () => [{ id: 'pub', name: 'The Cobblestone', lat: 53.35, lon: -6.28 }];
        const record = { id: 'named', startedAt: 1757000000000, tunes: [], lat: 53.35, lon: -6.28 };
        store.userSettings.geoTagDetections = false;
        const plain = await store.upsertLiveSession(record);
        assert.ok(plain.name);
        assert.ok(!plain.name.includes('Cobblestone'));
        store.userSettings.geoTagDetections = true;
        const placed = await store.upsertLiveSession(record);
        assert.ok(placed.name.includes('The Cobblestone'));
        const renamed = await store.upsertLiveSession({ ...placed, name: 'Sunday reels', customName: true });
        assert.equal(renamed.name, 'Sunday reels');
    });

    await test('editing stored tunes preserves metadata and cannot resurrect a deleted session', async () => {
        const { store } = await loadStore();
        await store.upsertLiveSession({ id: 'edited', startedAt: 1000, name: 'Evening', customName: true, tunes: [{ tuneId: 1 }] });
        await Promise.all([
            store.updateLiveSession('edited', { name: 'Renamed' }),
            store.updateLiveSession('edited', { tunes: [] }),
        ]);
        const [saved] = await store.getLiveSessions();
        assert.equal(saved.name, 'Renamed');
        assert.equal(saved.startedAt, 1000);
        assert.deepEqual(saved.tunes, []);
        await store.deleteLiveSession('edited');
        await assert.rejects(store.updateLiveSession('edited', { tunes: [{ tuneId: 2 }] }));
        assert.deepEqual(await store.getLiveSessions(), []);
    });

    console.log('\nliveAnalysis.js — fresh vs resume, and when a session is saved');

    await test('fresh start() saves the empty session before any detection', async () => {
        const { service, store } = await loadService();
        assert.equal(service.sessionId, null);
        await service.start(10, 5);
        assert.ok(service.sessionId, 'a fresh session gets an id');
        await service._saveChain;
        assert.equal(store.__sessions.length, 1, 'the session is saved without a Finish action');
        await service.stop();
    });

    await test('starting a planned session captures INTO it: same id and name, no longer planned', async () => {
        const { service, store } = await loadService();
        const planned = { id: 'session-planned-1', startedAt: 5, name: 'Thursday at The Crown', customName: true, planned: true };
        await service.start(10, 5, { plannedSession: planned });
        assert.equal(service.sessionId, planned.id, 'no second record beside the planned one');
        await service._saveChain;
        const saved = store.__sessions.find(s => s.id === planned.id);
        assert.ok(saved);
        assert.equal(saved.name, 'Thursday at The Crown');
        assert.equal(saved.planned, false);
        assert.ok(saved.startedAt > 5, 'the session starts now, not at the planned time');
        assert.equal('plan' in saved, false, 'the plan is the store\'s to keep, not the service\'s to write');
        await service.stop();
    });

    await test('a CLOSED session can be continued: its tunes stay, it is open again, same record', async () => {
        const { service, store } = await loadService();
        const closed = {
            id: 'session-closed-1', startedAt: 1000, endedAt: 9000, name: 'Saturday', customName: true,
            listenedSeconds: 300,
            tunes: [
                { tuneId: 1, settingId: 10, title: 'The Kesh', startSeconds: 0, endSeconds: 130, bestScore: 0.7, alternatives: [] },
                { tuneId: 2, settingId: 20, title: 'Morning Dew', startSeconds: 131, endSeconds: 260, bestScore: 0.7, alternatives: [] },
            ],
        };
        await service.continueSession(closed, 10, 5);
        assert.equal(service.sessionId, closed.id);
        assert.equal(service.isRunning, true);
        assert.deepEqual(service.detections.map(d => d.tuneId), [1, 2], 'the tunes it had are kept');
        assert.ok(service.elapsedSeconds >= 300, 'the clock carries on, so new tunes come after');
        await service._saveChain;
        const saved = store.__sessions.find(s => s.id === closed.id);
        assert.equal(saved.endedAt, null, 'open again');
        assert.equal(saved.startedAt, 1000, 'still the evening it began');
        assert.deepEqual(saved.tunes.map(t => t.tuneId), [1, 2]);
        await service.stop();
    });

    await test('a planned session is refused while another session is open', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        await assert.rejects(service.start(10, 5, { plannedSession: { id: 'other', startedAt: 1 } }), /Close the current session/);
        await service.stop();
    });

    await test('the session saves on each tune change, not on a repeat of the same tail tune', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);

        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__upsertCalls, 2);
        assert.equal(store.__sessions[0].tunes.length, 1);

        // Re-clustering again while the SAME tune is still the tail must not
        // trigger a second save — that is the whole point of the edge tracker.
        play(service, 1, 30, 2);
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__upsertCalls, 2, 'no save fires while the tail tune has not changed');

        play(service, 2, 60, 6);
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__upsertCalls, 3, 'a genuine tune change triggers a save');
        assert.equal(store.__sessions[0].tunes.length, 2);

        await service.stop();
    });

    await test('start() twice while a session is open resumes rather than resets', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        const detectionsBefore = service.detections.length;
        const windowMatchesBefore = service._windowMatches.length;
        const elapsedBefore = service.elapsedSeconds;
        const sessionIdBefore = service.sessionId;

        await service.stop();
        assert.equal(service.sessionId, sessionIdBefore, 'stop must not end the session');

        await service.start(10, 5); // "Resume"
        assert.equal(service.sessionId, sessionIdBefore, 'resuming keeps the same session id');
        assert.equal(service.detections.length, detectionsBefore, 'the list is not wiped');
        assert.equal(service._windowMatches.length, windowMatchesBefore);
        assert.equal(service.elapsedSeconds, elapsedBefore, 'elapsed time is not reset to 0');

        await service.finish();
        assert.equal(service.sessionId, null, 'finish() is what actually ends it');
    });

    await test('clear() during an active session ends up finalized despite stop()\'s own flush racing it', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();

        // finish() while still running calls stop() internally first (flush #1,
        // endedAt: null) and then makes its own finalizing write (flush #2,
        // endedAt: set). Real IndexedDB writes are not instant, and nothing
        // guarantees #1 finishes before #2 starts — so make #1 the SLOWER of
        // the two: if the writes are not correctly ordered, #1 lands last and
        // silently reverts the session to "open".
        store.__setDelays([50, 0]);
        assert.equal(service.isRunning, true);
        await service.finish();

        // Give a wrongly-unordered flush #1 time to land and clobber flush #2
        // before checking — the bug is only visible once that slow write
        // actually resolves, not at the instant clear() returns.
        await new Promise(resolve => setTimeout(resolve, 80));

        assert.ok(store.__sessions[0].endedAt,
            'the session must end up finalized, not reverted to open by a late-landing flush');
    });

    await test('Pause returns once the microphone is released, without waiting for a slow save', async () => {
        // Field report: Pause spun for a long time on the recording iPad late
        // in a session — it waited for a save that rewrites every stored
        // session and several MB of resume state.
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const callsBefore = store.__upsertCalls;

        store.__setDelays([200]);
        const started = Date.now();
        await service.pause();
        assert.ok(Date.now() - started < 150, 'Pause did not wait for the 200 ms write');
        assert.equal(service.isRunning, false);
        assert.equal(service.saveState, 'saving', 'the save is still in flight, and says so');

        await service._saveChain;
        assert.equal(store.__upsertCalls, callsBefore + 1, 'and it still lands');
        assert.equal(service.saveState, 'saved');
    });

    await test("stop() flushes the tail tune's current endSeconds even without a new edge", async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__upsertCalls, 2);
        const savedEndBefore = store.__sessions[0].tunes[0].endSeconds;

        // The tune keeps playing — the live detection's endSeconds advances,
        // but the tail tune has not CHANGED, so the edge tracker stays quiet.
        service.detections[service.detections.length - 1].endSeconds = savedEndBefore + 100;
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__upsertCalls, 2, 'no new edge fires while the same tune keeps playing');
        assert.equal(store.__sessions[0].tunes[0].endSeconds, savedEndBefore,
            'the stored copy is stale until something forces a re-serialize');

        await service.stop();
        await service._saveChain;
        assert.equal(store.__sessions[0].tunes[0].endSeconds, savedEndBefore + 100,
            "stop() re-serializes the CURRENT detections regardless of the edge tracker");
    });

    await test('finish() finalizes the session and resets service state', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const sessionId = service.sessionId;

        await service.finish();

        assert.equal(service.sessionId, null);
        assert.deepEqual(service.detections, []);
        assert.deepEqual(service._windowMatches, []);
        assert.equal(service.elapsedSeconds, 0);
        assert.equal(store.__sessions[0].id, sessionId);
        assert.ok(store.__sessions[0].endedAt, 'the finalized record carries an end time');
    });

    await test('finish() drops a short last tune from the saved session', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        play(service, 2, 40, 1);    // one window, still "playing now"
        assert.deepEqual(service.detections.map(d => d.tuneId), [1, 2],
            'while listening the last tune is kept however short');

        await service.finish();

        assert.deepEqual(store.__sessions[0].tunes.map(t => t.tuneId), [1],
            'once finished nothing is playing, so the blip is a fluke like any other');
    });

    console.log('\nliveAnalysis.js — edits reach the saved list');

    await test('a corrected tune survives the next re-cluster', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        const row = service.detections[service.detections.length - 1];

        service.applyCorrection(row.id, {
            tuneId: 99, settingId: '990', title: 'What it really was',
            sourceUrl: '', dataset: 'thesession',
        });
        assert.equal(service.detections[0].tuneId, 99);

        // The correction lives in the window matches, so clustering — which
        // rebuilds detections from scratch every cycle — reproduces it rather
        // than overwriting it. Recording it on the detection object could not
        // survive this, because the ids are not stable across a re-cluster.
        service._recluster();
        assert.equal(service.detections[0].tuneId, 99, 'the detector does not win it back');
        assert.equal(service.detections[0].title, 'What it really was');

        await service.stop();
    });

    await test('a correction reaches the saved record', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();

        service.applyCorrection(service.detections[0].id, {
            tuneId: 99, settingId: '990', title: 'What it really was',
            sourceUrl: '', dataset: 'thesession',
        });
        await service._persistSession();

        assert.equal(store.__sessions[0].tunes[0].tuneId, 99);
        assert.equal(store.__sessions[0].tunes[0].title, 'What it really was');
        await service.stop();
    });

    await test('removing the last detection is saved, not silently kept', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        assert.equal(store.__sessions[0].tunes.length, 1);

        service.removeDetection(service.detections[0].id);
        assert.deepEqual(service.detections, []);
        await service._persistSession();

        // An empty list is a real edit once the session has a record. Treating
        // it as "nothing to save" left the removed tune in Past Sessions.
        assert.equal(store.__sessions[0].tunes.length, 0,
            'the removal has to reach the stored copy');
        await service.stop();
    });

    await test('a session with no recognised tunes remains saved', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        await service._persistSession();
        assert.equal(store.__sessions.length, 1,
            'empty sessions are saved automatically too');
        await service.stop();
    });

    await test('Clear keeps the named session and microphone, and persists an empty list', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        const id = service.sessionId;
        await service.rename('Sunday session');
        await service.clearTunes();
        assert.equal(service.sessionId, id);
        assert.equal(service.isRunning, true);
        assert.equal(store.__sessions[0].name, 'Sunday session');
        assert.deepEqual(store.__sessions[0].tunes, []);
        assert.deepEqual(service._windowMatches, []);
        await service.stop();
    });

    await test('deleting a session waits for queued saves and never recreates it', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        await service._saveChain;
        play(service, 1, 0, 6);
        store.__setDelays([30]);
        service._persistSession();
        await service.deleteSession();
        assert.equal(service.sessionId, null);
        assert.equal(service.isRunning, false);
        assert.deepEqual(store.__sessions, []);
        await service._persistSession();
        assert.deepEqual(store.__sessions, []);
    });

    console.log('\nliveAnalysis.js — failures stay recoverable');

    await test('a failed final save keeps the session rather than dropping it', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        // Paused first, so the only write finish() makes is its own finalizing
        // one — otherwise the injected failure lands on stop()'s flush instead.
        await service.pause();

        store.__failNextUpserts(1);
        const result = await service.finish();

        assert.equal(result.ok, false, 'the caller is told');
        assert.ok(service.sessionId, 'and the only remaining copy is still here');
        assert.equal(service.detections.length, 1);
        assert.equal(service.saveState, 'error');

        // Retrying is all that should be needed.
        const retry = await service._persistSession({ endedAt: Date.now() });
        assert.equal(retry.ok, true);
        assert.equal(service.saveState, 'saved');
    });

    await test('a save failure is reported and cleared again on success', async () => {
        const { service, store, bus } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);

        store.__failNextUpserts(1);
        const failed = await service._persistSession();
        assert.equal(failed.ok, false);
        assert.ok(bus.__emits.some(e => e.name === 'liveAnalysisSaveState' && e.payload.state === 'error'));

        const ok = await service._persistSession();
        assert.equal(ok.ok, true);
        assert.equal(service.saveError, null);
        await service.stop();
    });

    await test('a microphone that cannot be reacquired stops analysis rather than repeating stale audio', async () => {
        const { service, mic } = await loadService();
        await service.start(10, 5);
        mic.__setHealthy(false);

        const healthy = await service.retryMicrophone();
        assert.equal(healthy, false);
        assert.equal(service.micHealthy, false, 'and the state says so, so the UI can too');

        mic.__setHealthy(true);
        assert.equal(await service.retryMicrophone(), true);
        assert.equal(service.micHealthy, true);
        await service.stop();
    });

    console.log('\nliveAnalysis.js — checkpoints and stale loops');

    await test('a continuing tune is checkpointed without any explicit save', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const writesAfterEdge = store.__upsertCalls;

        // The tail tune has not changed, so the edge trigger stays silent — but
        // the tune's duration and the elapsed time have moved on, and before
        // the checkpoint was wired into the loop a twenty-minute tune stored
        // nothing after its first cycle.
        service.detections[0].endSeconds += 600;
        service.elapsedSeconds += 600;
        service._scheduleCheckpoint(1);
        await new Promise(resolve => setTimeout(resolve, 40));

        assert.ok(store.__upsertCalls > writesAfterEdge, 'the checkpoint fired on its own');
        assert.equal(store.__sessions[0].listenedSeconds, service.elapsedSeconds,
            'and it recorded the listening time, not just the tunes');
        await service.stop();
    });

    await test('a stream of updates cannot postpone a checkpoint for ever', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._persistSession();

        // A pure debounce is reset by every update, and the loop produces one
        // every few seconds — so during exactly the long unbroken session the
        // checkpoint exists for, it would never fire.
        service._lastCheckpointAt = Date.now() - 10 * 60 * 1000;
        service._scheduleCheckpoint();
        assert.equal(service._checkpointTimer, null,
            'an overdue checkpoint saves now rather than pushing the deadline out again');
        await service.stop();
    });

    // --- How fast a tune appears (js/liveCadence.mjs) ---------------------

    const TUNE_RESULT = (contour) => ({
        contour,
        results: [{ setting: { tune_id: 7, dataset: 'thesession' }, setting_id: 70, score: 0.9, display_name: 'Early tune' }],
    });

    await test('one confident window updates both live lists, but Finish still filters a blip', async () => {
        const { service, mic, backend, store } = await loadService();
        // Drive one real cycle at a time without the initial five-second wait.
        const cycle = service._runLoop.bind(service);
        service._runLoop = async () => {};
        service._sleepCancellable = async () => { service._generation++; };
        await service.start(10, 5);
        mic.__setPcm(441000);
        play(service, 1, 0, 4);
        service._liveMatches = service._windowMatches.map(m => ({ ...m }));
        service._reclusterLive();

        async function hear(id, rival, time) {
            service.listenSeconds = service.elapsedSeconds = time;
            backend.__respondWith({
                contour: 'abcdefghijklmnopqrstuvwx',
                results: [
                    { setting: { tune_id: id }, setting_id: id * 10, score: 0.52, display_name: 'Winner' },
                    { setting: { tune_id: 9 }, setting_id: 90, score: rival, display_name: 'Rival' },
                ],
            });
            await cycle(service.options, true, service._generation);
            assert.deepEqual(service.liveDetections.map(d => d.tuneId), service.detections.map(d => d.tuneId));
        }

        await hear(2, 0.45, 20);
        assert.deepEqual(service.detections.map(d => d.tuneId), [1], 'ambiguous match waits');
        await hear(2, 0.30, 22);
        assert.deepEqual(service.detections.map(d => d.tuneId), [1, 2], 'clear match releases both');
        service.rejectTune(2);
        assert.deepEqual(service.liveDetections.map(d => d.tuneId), [1]);
        assert.deepEqual(service.detections.map(d => d.tuneId), [1]);
        await hear(3, 0.30, 24);
        assert.deepEqual(service.detections.map(d => d.tuneId), [1, 3]);
        await service.finish();
        assert.deepEqual(store.__sessions[0].tunes.map(t => t.tuneId), [1]);
    });

    await test('the first query runs before a whole window has been heard, and a fast device steps faster than configured', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        backend.__respondWith(TUNE_RESULT('a'.repeat(40)));
        const startedAt = Date.now();
        // A 6 s window and a 6 s step: the old loop made its first call at 6 s
        // and its second at 12 s.
        await service.start(6, 6);
        for (let i = 0; i < 1000 && backend.__calls.length < 2; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();
        assert.ok(backend.__calls.length >= 2, 'two cycles ran');
        const first = backend.__calls[0].at - startedAt;
        const gap = backend.__calls[1].at - backend.__calls[0].at;
        assert.ok(first < 5500, `first query at ${first} ms, not after the full 6 s window`);
        assert.ok(gap < 3000, `a near-instant backend steps at the 2 s floor, not the configured 6 s (gap ${gap} ms)`);
        assert.ok(gap >= 1900, `the step never drops below the floor (gap ${gap} ms)`);
        assert.equal(service._liveStepSeconds, 2,
            'the measured step is what decides how much a run of matches is worth');
    });

    await test('a partial window counts only with a real contour; a full window is judged as before', async () => {
        // A 1 s window holds 44100 samples at the fake rate; 4096 is partial.
        let { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        backend.__respondWith(TUNE_RESULT('abc'));
        await service.start(1, 0.05);
        for (let i = 0; i < 200 && backend.__calls.length < 3; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();
        assert.ok(backend.__calls.length >= 3);
        assert.deepEqual(service.detections, [],
            'a three-note contour from a second of audio must not name a tune');

        ({ service, mic, backend } = await loadService());
        mic.__setPcm(4096);
        backend.__respondWith(TUNE_RESULT('a'.repeat(12)));
        await service.start(1, 0.05);
        for (let i = 0; i < 200 && service.detections.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();
        assert.equal(service.detections.length, 1, 'a partial window with a usable contour shows its tune');

        ({ service, mic, backend } = await loadService());
        mic.__setPcm(44100);
        backend.__respondWith(TUNE_RESULT('abc'));
        await service.start(1, 0.05);
        for (let i = 0; i < 200 && service.detections.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();
        assert.equal(service.detections.length, 1,
            'the contour bar is only for partial windows — a full one is unchanged');
    });

    await test('a window with too much sound missing is not searched, nor judged a break', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(44100);
        backend.__respondWith(TUNE_RESULT('a'.repeat(12)));
        let judged = 0;
        service._reportAnalysedWindow = () => { judged++; };
        globalThis.__soundLost = true;
        try {
            await service.start(1, 0.05);
            await new Promise(r => setTimeout(r, 1300));
            assert.deepEqual([backend.__calls.length, judged, service.detections.length], [0, 0, 0]);
            globalThis.__soundLost = false;
            for (let i = 0; i < 200 && !service.detections.length; i++) await new Promise(r => setTimeout(r, 10));
            assert.equal(service.detections.length, 1, 'and it carries on once the sound is complete');
        } finally {
            globalThis.__soundLost = false;
            await service.stop();
        }
    });

    await test('a list that keeps jumping does not save at every jump', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(44100);
        backend.__respondWith(TUNE_RESULT('a'.repeat(12)));
        const asked = [];
        service._maybeSaveSessionSnapshot = () => { asked.push(service.detections.length); return Promise.resolve(); };
        await service.start(1, 0.05);
        try {
            service._lastCheckpointAt = Date.now();
            for (let i = 0; i < 200 && !service.detections.length; i++) await new Promise(r => setTimeout(r, 10));
            await new Promise(r => setTimeout(r, 200));
            assert.equal(service.detections.length, 1);
            assert.equal(asked.length, 0, 'just saved: wait');
            assert.ok(service._checkpointTimer, 'but the checkpoint still holds it');
            service._lastCheckpointAt = Date.now() - 16_000;
            for (let i = 0; i < 200 && !asked.length; i++) await new Promise(r => setTimeout(r, 10));
            assert.ok(asked.length > 0);
        } finally {
            await service.stop();
        }
    });

    await test('offline Follow gets a contour without a query or break judgement', async () => {
        const { service, store, mic, backend } = await loadService();
        store.default.state.indexLoaded = false;
        mic.__setPcm(44100);
        let judged = 0;
        service._reportAnalysedWindow = () => { judged++; };
        try {
            await service.start(1, 0.05);
            for (let i = 0; i < 200 && !service.scorePosition; i++) await new Promise(r => setTimeout(r, 10));
            assert.equal(service.scorePosition?.contour, 'stuvwxyzstuvwxyz');
            assert.equal(backend.__calls.length, 0);
            assert.equal(judged, 0);
        } finally {
            store.default.state.indexLoaded = true;
            await service.stop();
        }
    });

    await test('each window publishes what was heard for the follow view, and Pause clears it', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(44100);
        backend.__respondWith(TUNE_RESULT('stuvwxyzstuvwxyz'));
        const before = Date.now();
        await service.start(1, 0.05);
        for (let i = 0; i < 200 && !service.scorePosition; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        const position = service.scorePosition;
        assert.ok(position, 'a window with a usable contour publishes it');
        assert.equal(position.contour, 'stuvwxyzstuvwxyz');
        assert.ok(position.readAt >= before && position.readAt <= Date.now());
        assert.ok(Math.abs(position.windowSeconds - 1) < 0.01, `window length from the PCM (${position.windowSeconds})`);
        await service.stop();
        assert.equal(service.scorePosition, null, 'a paused session claims no position');
    });

    await test('a transcription in flight across Pause then Resume is discarded', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        const held = backend.__holdNext();

        // Very short window/step so the loop reaches its transcription quickly.
        await service.start(0.02, 0.02);
        for (let i = 0; i < 50 && backend.__calls.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        assert.equal(backend.__calls.length, 1, 'the loop is waiting on a transcription');

        await service.pause();
        const detectionsAtPause = service.detections.length;
        // Resume BEFORE the held transcription resolves. This is the reported
        // sequence: isRunning is true again, so the old loop's own isRunning
        // check waves its stale result through, appends it, and carries on
        // looping alongside the new one. Only the generation token separates
        // them.
        mic.__setPcm(0);
        await service.start(0.02, 0.02);
        const callsAfterResume = backend.__calls.length;

        held.release({
            results: [{ setting: { tune_id: 7, dataset: 'thesession' }, setting_id: 70, score: 0.9, display_name: 'Ghost tune' }],
        });
        await new Promise(r => setTimeout(r, 60));

        assert.equal(service.detections.length, detectionsAtPause,
            'a result from a run that has ended must not reach the session');
        // The new loop is entitled to keep calling; the OLD one is not, so the
        // count must not have jumped by the two loops both running.
        assert.ok(backend.__calls.length - callsAfterResume <= 1,
            'the old loop must not still be cycling beside the new one');
        await service.stop();
    });

    await test('a transcription pending across Finish cannot reach the next session', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        const held = backend.__holdNext();

        await service.start(0.02, 0.02);
        for (let i = 0; i < 50 && backend.__calls.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.finish();

        mic.__setPcm(0); // the new session hears nothing, so nothing else can add rows
        await service.start(0.02, 0.02);
        const newSessionId = service.sessionId;

        held.release({
            results: [{ setting: { tune_id: 7, dataset: 'thesession' }, setting_id: 70, score: 0.9, display_name: 'Ghost tune' }],
        });
        await new Promise(r => setTimeout(r, 60));

        assert.equal(service.sessionId, newSessionId);
        assert.deepEqual(service.detections, [],
            'last session\'s audio must not appear in this one');
        await service.stop();
    });

    await test('pause and finish each invalidate the run they end', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        const before = service.detections.length;

        // The generation is what the loop checks after every await. Pausing
        // ends the run, so an in-flight transcription resolving afterwards
        // belongs to nobody.
        const staleGeneration = service._generation;
        await service.pause();
        assert.notEqual(service._generation, staleGeneration,
            'pausing invalidates the run the old loop belongs to');

        await service.start(10, 5);
        assert.notEqual(service._generation, staleGeneration,
            'and resuming does not hand the old loop its run back');
        assert.equal(service.detections.length, before);
        await service.stop();
    });

    await test('finishing and starting again invalidates the old run', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const staleGeneration = service._generation;

        await service.finish();
        assert.notEqual(service._generation, staleGeneration);

        await service.start(10, 5);
        assert.notEqual(service._generation, staleGeneration,
            'a previous session\'s result must not reach a newly started one');
        assert.deepEqual(service.detections, [], 'and the new session starts empty');
        await service.stop();
    });

    // ---- the live view listens on its own --------------------------------
    //
    // The listener (microphone + loop) runs while the live view OR a capture
    // wants it. The live view never creates, resumes or saves a session, and
    // pausing a capture leaves the live view following the music.

    const GOOD = { contour: 'a'.repeat(40), results: [{ setting: { tune_id: 7, dataset: 'thesession' }, setting_id: 70, score: 0.9, display_name: 'Heard tune' }] };
    const until = async (cond, ms = 2000) => {
        for (let i = 0; i < ms / 10 && !cond(); i++) await new Promise(r => setTimeout(r, 10));
        return cond();
    };
    const micStops = (mic) => {
        const counter = { n: 0 };
        const original = mic.default.stopContinuous;
        mic.default.stopContinuous = async () => { counter.n++; };
        counter.restore = () => { mic.default.stopContinuous = original; };
        return counter;
    };

    await test('the live view listens with no session: nothing is created or saved', async () => {
        const { service, store, mic, backend } = await loadService();
        mic.__setPcm(4096);
        backend.__respondWith(GOOD);
        await service.setLiveViewActive(true, { windowSeconds: 0.02, stepSeconds: 0.02 });
        assert.equal(service.isListening, true);
        assert.ok(await until(() => service.liveDetections.length > 0), 'the live view hears the tune');
        assert.equal(service.sessionId, null, 'no session was started');
        assert.equal(service.isRunning, false);
        assert.deepEqual(service.detections, []);
        assert.equal(store.__upsertCalls, 0, 'nothing reached Past Sessions');
        await service.setLiveViewActive(false);
        assert.equal(service.isListening, false, 'closing it releases the microphone');
    });

    await test('pausing a capture keeps the live view listening, and its windows stay out of the session', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        backend.__respondWith(GOOD);
        await service.start(0.02, 0.02);
        await service.setLiveViewActive(true);
        assert.ok(await until(() => service.detections.length > 0), 'the capture logs while running');

        const stops = micStops(mic);
        await service.pause();
        const loggedAtPause = service._windowMatches.length;
        const liveAtPause = service._liveMatches.length;
        assert.equal(stops.n, 0, 'the microphone stays open for the live view');
        assert.equal(service.isListening, true);
        assert.equal(service.isRunning, false);

        assert.ok(await until(() => service._liveMatches.length > liveAtPause + 1), 'the live view keeps hearing');
        assert.equal(service._windowMatches.length, loggedAtPause, 'the paused session does not');

        await service.setLiveViewActive(false);
        assert.equal(stops.n, 1, 'released once nothing wants it');
        stops.restore();
    });

    await test('closing the live view during a capture keeps the capture listening', async () => {
        const { service, mic } = await loadService();
        mic.__setPcm(0);
        await service.start(10, 5);
        await service.setLiveViewActive(true);
        const stops = micStops(mic);
        await service.setLiveViewActive(false);
        assert.equal(stops.n, 0);
        assert.equal(service.isListening, true);
        assert.equal(service.isRunning, true);
        stops.restore();
        await service.stop();
        assert.equal(service.isListening, false, 'and Pause then releases it');
    });

    await test('a capture started while the live view listens begins from now', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        backend.__respondWith(GOOD);
        await service.setLiveViewActive(true, { windowSeconds: 0.02, stepSeconds: 0.02 });
        assert.ok(await until(() => service._liveMatches.length > 0));
        const starts = mic.__startCalls;

        backend.__respondWith({ results: [] });
        await service.start(0.02, 0.02);
        assert.equal(mic.__startCalls, starts, 'the open microphone is shared, not reopened');
        assert.deepEqual(service._windowMatches, [], 'what the live view heard before is not in the session');
        assert.ok(service._liveMatches.length > 0, 'and the live view keeps its list');
        await service.setLiveViewActive(false);
        await service.stop();
    });

    await test('a window read while capturing that lands after Pause stays out of the session', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        await service.start(0.02, 0.02);
        await service.setLiveViewActive(true);
        const held = backend.__holdNext();
        void held;
        assert.ok(await until(() => backend.__pending === null), 'a transcription is in flight');
        await service.pause();
        backend.__respondWith({ results: [] });
        held.release(GOOD);
        assert.ok(await until(() => service._liveMatches.length > 0), 'the live view still takes it');
        assert.deepEqual(service._windowMatches, [], 'the paused session does not');
        await service.setLiveViewActive(false);
    });

    await test('a window read before Pause cannot reach the session after a quick Resume', async () => {
        // With the live view open the loop never stops, so the loop generation
        // cannot tell the two captures apart — only the capture generation can.
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        await service.start(0.02, 0.02);
        await service.setLiveViewActive(true);
        const held = backend.__holdNext();
        assert.ok(await until(() => backend.__pending === null), 'a transcription is in flight');
        await service.pause();
        backend.__respondWith({ results: [] });
        await service.start(0.02, 0.02);
        held.release(GOOD);
        assert.ok(await until(() => service._liveMatches.length > 0), 'the live view takes it');
        assert.deepEqual(service._windowMatches, [], 'the resumed capture does not');
        await service.setLiveViewActive(false);
        await service.stop();
    });

    await test('a paused capture is not recorded while the live view keeps the microphone open', async () => {
        const { service, store, mic, recorder } = await loadService();
        store.userSettings.recordSessionAudio = true;
        mic.__setPcm(4096);
        await service.start(0.02, 0.02);
        await service.setLiveViewActive(true);
        await service.pause();
        recorder.__calls.length = 0;
        // The loop keeps cycling for the live view, and the session page's
        // switch can be flipped while paused: neither may start recording.
        await new Promise(r => setTimeout(r, 80));
        await service.syncAudioRecording();
        assert.ok(!recorder.__calls.includes('resume') && !recorder.__calls.includes('ensureRecording'),
            `recorder calls: ${recorder.__calls.join(', ')}`);
        assert.equal(recorder.default.isRecording, false);
        store.userSettings.recordSessionAudio = false;
        await service.setLiveViewActive(false);
    });

    await test('a refused microphone leaves the live view closed and nothing listening', async () => {
        const { service, mic } = await loadService();
        const original = mic.default.startContinuous;
        mic.default.startContinuous = async () => { throw new Error('NotAllowedError'); };
        await assert.rejects(() => service.setLiveViewActive(true));
        mic.default.startContinuous = original;
        assert.equal(service.isListening, false);
        assert.equal(service._liveViewActive, false, 'so a later Pause is free to release the mic');
    });

    await test('pause releases the microphone before waiting on storage', async () => {
        const { service, store, mic } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();

        // Storage is slow. Pause is a direct response to a tap — often "stop
        // listening to me" — so the microphone must not be held open for it.
        store.__setDelays([200]);
        const order = [];
        const originalStop = mic.default.stopContinuous;
        mic.default.stopContinuous = async () => { order.push('mic released'); };
        const originalUpsert = store.default.upsertLiveSession;

        await service.pause();
        assert.deepEqual(order, ['mic released']);
        mic.default.stopContinuous = originalStop;
        void originalUpsert;
    });

    await test('each analysis job declares its own sample rate', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        mic.default.sampleRate = 44100;

        await service.start(0.02, 0.02);
        for (let i = 0; i < 50 && backend.__calls.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();

        // The rate is a single global on the WASM side and capture does not
        // share it with file decoding (44.1 kHz mic, 48 kHz decode). Setting it
        // outside the lock let a file analysis change how these samples were
        // interpreted — every pitch and duration out by the ratio, showing up
        // as detections quietly getting worse rather than as an error.
        assert.ok(backend.__calls.length >= 1);
        assert.equal(backend.__calls[0].sampleRate, 44100,
            'the microphone job carries the microphone rate');
    });

    await test('a microphone recovery onto a different rate is picked up', async () => {
        const { service, mic, backend } = await loadService();
        mic.__setPcm(4096);
        mic.default.sampleRate = 44100;
        await service.start(0.02, 0.02);
        for (let i = 0; i < 50 && backend.__calls.length === 0; i++) {
            await new Promise(r => setTimeout(r, 10));
        }

        // Recovery reopens the pipeline and can come back on another rate, so
        // the rate captured at start() is not good enough.
        mic.default.sampleRate = 48000;
        const before = backend.__calls.length;
        for (let i = 0; i < 50 && backend.__calls.length === before; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await service.stop();

        assert.equal(backend.__calls[backend.__calls.length - 1].sampleRate, 48000,
            'the rate is re-read each cycle, not captured once');
    });

    console.log('\nliveAnalysis.js — the one-tap Follow entry point');

    await test('Follow resumes a session paused a few minutes ago', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const sessionId = service.sessionId;
        await service.pause();

        const result = await service.startForFollow(10, 5);

        assert.equal(result.ok, true);
        assert.equal(service.sessionId, sessionId, 'the same session, continued');
        assert.equal(service.isRunning, true);
        assert.equal(service.detections.length, 1, 'with its tunes');
        await service.stop();
    });

    await test('Follow starts a separate session when the open one is from another day', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const tuesday = service.sessionId;
        await service.pause();

        // A session stays open until a new one is started, so the open session
        // on Wednesday is still Tuesday's. Continuing it would append
        // Wednesday's tunes to a record named and placed as Tuesday, which the
        // user can only unpick row by row.
        service._lastActiveAt = Date.now() - 30 * 60 * 60 * 1000;
        assert.equal(service.isRecentEnoughToResume(), false);

        const result = await service.startForFollow(10, 5);

        assert.equal(result.ok, true);
        assert.notEqual(service.sessionId, tuesday, 'a separate session is listening now');
        assert.deepEqual(service.detections, [], 'and it starts empty');
        const stored = store.__sessions.find(s => s.id === tuesday);
        assert.ok(stored.endedAt, 'the old one is closed, not abandoned');
        assert.equal(stored.tunes.length, 1, 'and keeps its tunes');
        await service.stop();
    });

    await test('Follow does not replace a stale session it could not save', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const tuesday = service.sessionId;
        await service.pause();
        service._lastActiveAt = Date.now() - 30 * 60 * 60 * 1000;

        store.__failNextUpserts(1);
        const result = await service.startForFollow(10, 5);

        // Starting a replacement on top of a session that failed to save is
        // the one way to actually lose it.
        assert.equal(result.ok, false);
        assert.equal(service.sessionId, tuesday, 'the unsaved session is still here');
        assert.equal(service.isRunning, false, 'and nothing replaced it');
    });

    await test('Follow on an already-running session changes nothing', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        const sessionId = service.sessionId;

        const result = await service.startForFollow(10, 5);

        assert.equal(result.ok, true);
        assert.equal(service.sessionId, sessionId);
        assert.equal(service.isRunning, true);
        await service.stop();
    });

    console.log('\nliveAnalysis.js — edits made on another device');

    await test('a tune removed on another device leaves the capturing device for good', async () => {
        // November 2026: tunes removed on the iPhone came back, because the
        // recording iPad rebuilt its list from its own matches on every save.
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        play(service, 2, 30, 3);
        await service._persistSession();
        const removed = service.detections.find(d => d.tuneId === 2);
        store.__sessions[0].removedTunes = [{ tuneId: 2, startSeconds: removed.startSeconds, endSeconds: removed.endSeconds }];

        await service._applyRemoteEdits();

        assert.deepEqual(service.detections.map(d => d.tuneId), [1]);
        service._recluster();
        assert.deepEqual(service.detections.map(d => d.tuneId), [1], 'its matches went too, so a re-cluster cannot bring it back');
        await service.stop();
    });

    await test('a removal does not take a later hearing of the same tune', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 2, 0, 3);
        play(service, 1, 15, 6);
        play(service, 2, 300, 6);
        await service._persistSession();
        const first = service.detections[0];
        store.__sessions[0].removedTunes = [{ tuneId: 2, startSeconds: first.startSeconds, endSeconds: first.endSeconds }];
        await service._applyRemoteEdits();
        assert.deepEqual(service.detections.map(d => d.tuneId), [1, 2]);
        await service.stop();
    });

    await test('a name given on another device is adopted, not overwritten by the next save', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        await service._persistSession();
        Object.assign(store.__sessions[0], { name: 'The Cobblestone, Tuesday', customName: true });
        await service._applyRemoteEdits();
        assert.equal(service.sessionName, 'The Cobblestone, Tuesday');
        await service._persistSession();
        assert.equal(store.__sessions[0].name, 'The Cobblestone, Tuesday');
        await service.stop();
    });

    await test('removals made while this device was closed are applied when it restores', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        play(service, 2, 30, 3);
        await service._persistSession();
        const removed = service.detections.find(d => d.tuneId === 2);
        await service.stop();
        store.__sessions[0].removedTunes = [{ tuneId: 2, startSeconds: removed.startSeconds, endSeconds: removed.endSeconds }];

        const fresh = await loadService({ keepStore: true });
        await fresh.service.restoreOpenSession();
        assert.deepEqual(fresh.service.detections.map(d => d.tuneId), [1]);
    });

    console.log('\nliveAnalysis.js — surviving a reload');

    await test('an unfinished session is restored without opening the microphone', async () => {
        const { service, store, mic } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const sessionId = service.sessionId;
        await service.stop();

        // A reload: a brand new service instance over the same storage.
        const fresh = await loadService({ keepStore: true });
        mic.__resetCalls();
        assert.equal(fresh.service.sessionId, null, 'nothing is open until it is restored');

        const restored = await fresh.service.restoreOpenSession();
        assert.equal(restored, true);
        assert.equal(fresh.service.sessionId, sessionId, 'the same session, not a new one');
        assert.equal(fresh.service.detections.length, 1, 'with its tune list');
        assert.equal(fresh.service.isRunning, false);
        assert.equal(mic.__startCalls, 0,
            'a page load must never open a microphone on its own');
        assert.equal(fresh.service.canResume(), true,
            'and it can carry on clustering, because the window matches were kept');
        assert.equal(store.__sessions.length, 1, 'still one session, not a second one');
    });

    // ---- app launch: restore, and resume a capture iOS discarded ---------

    // A capture that is RUNNING when the page dies: its last checkpoint says
    // so, and nothing else is written (no Pause ran).
    async function dieWhileCapturing() {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const sessionId = service.sessionId;
        // The page is gone: stop the old instance's loop WITHOUT a Pause.
        service.isRunning = false;
        await service._stopListening();
        return sessionId;
    }

    await test('a capture iOS discarded mid-session is resumed at launch', async () => {
        const sessionId = await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => true });
        assert.deepEqual(result, { restored: true, resumed: true });
        assert.equal(fresh.service.sessionId, sessionId, 'the same session carries on');
        assert.equal(fresh.service.isRunning, true);
        assert.equal(fresh.service.detections.length, 1, 'with its tune list');
        assert.ok(fresh.bus.__emits.some(e => e.name === 'liveAnalysisAutoResumed'), 'and it says so');
        await fresh.service.stop();
    });

    await test('a session the user paused is restored but stays paused', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        await service.pause();

        const fresh = await loadService({ keepStore: true });
        fresh.mic.__resetCalls();
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => true });
        assert.deepEqual(result, { restored: true, resumed: false });
        assert.equal(fresh.service.isRunning, false);
        assert.equal(fresh.mic.__startCalls, 0, 'a Pause is the user\'s answer, and it stands');
    });

    await test('a capture that died long ago is restored but not resumed', async () => {
        await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        fresh.store.__openSession.lastActiveAt = Date.now() - 31 * 60 * 1000;
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => true });
        assert.deepEqual(result, { restored: true, resumed: false });
        assert.equal(fresh.service.isRunning, false);
    });

    await test('resume state from an older build (no capturing flag) is never auto-resumed', async () => {
        await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        delete fresh.store.__openSession.capturing;
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => true });
        assert.equal(result.resumed, false);
    });

    await test('Finish passes the restored id even without a recorder', async () => {
        const id = await dieWhileCapturing();
        const { service, recorder } = await loadService({ keepStore: true });
        await service.restoreOpenSession();
        assert.ok((await service.finish()).ok);
        assert.equal(recorder.default.finishedId, id);
    });

    await test('an interrupted recording resumes without waiting for the index', async () => {
        await dieWhileCapturing();
        const { service, store, recorder } = await loadService({ keepStore: true });
        store.userSettings.recordSessionAudio = true;
        const result = await service.restoreOnLaunch({ indexReady: () => assert.fail('waited for index') });
        assert.ok(result.resumed);
        assert.ok(recorder.default.isRecording);
        await service.stop();
    });

    await test('no usable tune index: restored, left paused', async () => {
        await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => false });
        assert.deepEqual(result, { restored: true, resumed: false });
        assert.equal(fresh.service.isRunning, false);
    });

    await test('a microphone refused at launch leaves the session paused, with the reason', async () => {
        const sessionId = await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        const original = fresh.mic.default.startContinuous;
        fresh.mic.default.startContinuous = async () => { throw new Error('NotAllowedError'); };
        const result = await fresh.service.restoreOnLaunch({ indexReady: async () => true });
        fresh.mic.default.startContinuous = original;
        assert.equal(result.resumed, false);
        assert.match(result.error, /NotAllowed/);
        assert.equal(fresh.service.sessionId, sessionId, 'the session is kept');
        assert.equal(fresh.service.isRunning, false);
    });

    await test('App and Session Tools restoring at once cannot rewind a resumed capture', async () => {
        await dieWhileCapturing();
        const fresh = await loadService({ keepStore: true });
        // The second reader is slow, so without single-flight its restore lands
        // AFTER the first has already resumed — and rewinds it to paused.
        const strict = fresh.store.default.getLiveSessionsStrict;
        let reads = 0;
        fresh.store.default.getLiveSessionsStrict = async function () {
            reads++;
            if (reads === 2) await new Promise(r => setTimeout(r, 60));
            return strict.call(this);
        };
        // Both callers on the same tick, as on a launch straight into Session Tools.
        const [launch, view] = await Promise.all([
            fresh.service.restoreOnLaunch({ indexReady: async () => true }),
            fresh.service.restoreOpenSession(),
        ]);
        assert.equal(launch.resumed, true);
        assert.equal(view, true);
        await new Promise(r => setTimeout(r, 100));
        fresh.store.default.getLiveSessionsStrict = strict;
        assert.equal(fresh.service.isRunning, true, 'the second restore did not reset it to paused');
        await fresh.service.stop();
    });

    await test('resuming a restored session appends to it rather than starting a second', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        const sessionId = service.sessionId;
        await service.stop();

        const fresh = await loadService({ keepStore: true });
        await fresh.service.restoreOpenSession();
        await fresh.service.start(10, 5);

        assert.equal(fresh.service.sessionId, sessionId);
        assert.equal(fresh.service.detections.length, 1, 'the previous list is still there');
        play(fresh.service, 2, 60, 6);
        assert.deepEqual(fresh.service.detections.map(d => d.tuneId), [1, 2],
            'and the new tune joins it');
        await fresh.service.stop();
    });

    await test('a finished session leaves nothing to restore', async () => {
        const { service } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        await service.finish();

        const fresh = await loadService({ keepStore: true });
        assert.equal(await fresh.service.restoreOpenSession(), false);
    });

    await test('a deleted session is not restored, and cannot be resurrected', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        await service.stop();

        // The user deleted it from Past Sessions while it was paused.
        store.__sessions.length = 0;

        const fresh = await loadService({ keepStore: true });
        assert.equal(await fresh.service.restoreOpenSession(), false,
            'resume state pointing at a record that is gone is not a session');
        assert.equal(store.__sessions.length, 0, 'and nothing writes it back');
    });

    await test('abandon() drops an open session without saving it again', async () => {
        const { service, store } = await loadService();
        await service.start(10, 5);
        play(service, 1, 0, 6);
        await service._maybeSaveSessionSnapshot();
        store.__sessions.length = 0;
        const writesBefore = store.__upsertCalls;

        await service.abandon();

        assert.equal(service.sessionId, null);
        assert.equal(store.__upsertCalls, writesBefore,
            'a session the user deleted must not be written back by its own teardown');
        assert.equal(store.__sessions.length, 0);
    });

    console.log('\nliveAnalysis.js — history is unconditional, location is not');

    await test('history saves regardless of geoTagDetections, but location does not', async () => {
        const { service, store } = await loadService();
        store.userSettings.geoTagDetections = false;
        await service.start(10, 5);
        play(service, 1, 0, 6);
        service._recordSighting();
        await service._maybeSaveSessionSnapshot();

        assert.equal(store.__sessions.length, 1, 'history is recorded regardless of the geo setting');
        assert.equal(store.__sessions[0].lat, null);
        assert.equal(store.__sessions[0].lon, null);
        await service.stop();
    });

    await test('with geoTagDetections on, a location eventually lands on the record', async () => {
        const { service, store, geo } = await loadService();
        store.userSettings.geoTagDetections = true;
        geo.__setFix({ lat: 53.34, lon: -6.27, accuracy: 10 });

        await service.start(10, 5);
        play(service, 1, 0, 6);
        service._recordSighting(); // fire-and-forget; awaits the fake fix internally
        await new Promise(resolve => setTimeout(resolve, 0));
        await service._maybeSaveSessionSnapshot();

        // The first edge-triggered save can race the async fix — stop()'s
        // unconditional flush is the documented backstop that always picks it
        // up by the end of the session.
        await service.stop();
        assert.equal(store.__sessions[0].lat, 53.34);
        assert.equal(store.__sessions[0].lon, -6.27);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    console.log('\nsession audio follows the setting, in both directions');

    await test('an ordinary Pause and Resume recovers a recording stopped for space', async () => {
        // The reset lives in sessionRecorder.resume(), but the recorder still
        // OWNS the session after a Pause — so a guard of "is it active" reached
        // ensureRecording() directly and never called resume() at all. The
        // previous test called resume() by hand, which is not the path the app
        // takes, and so passed while the app stayed stuck.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = true;
        await service.start(10, 5);
        recorder.default.__stopForStorage();

        // The loop's periodic check must NOT clear it: the user has not had a
        // chance to free anything, and retrying costs a full segment each time.
        await service._syncRecorderToSetting();
        assert.equal(recorder.default.stoppedReason, 'storage');

        await service.pause();
        await service.start(10, 5);              // the real Resume
        assert.equal(recorder.default.stoppedReason, null, 'a Resume tries again');
        assert.ok(recorder.__calls.includes('resume'));
        await service.finish();
    });

    await test('turning recording OFF stops a recorder that is already going', async () => {
        // The bug: a paused recorder still holds its session, so isActive stays
        // true. Resuming with the setting off skipped resume(), but the analysis
        // loop restarted the recorder anyway — recording after an explicit
        // opt-out, which is the one thing this setting exists to prevent.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = true;
        await service.start(10, 5);
        await service._syncRecorderToSetting();
        assert.equal(recorder.default.isActive, true);

        store.userSettings.recordSessionAudio = false;
        await service._syncRecorderToSetting();
        assert.equal(recorder.default.isActive, false, 'ended, not merely skipped');
        assert.ok(recorder.__calls.includes('end'));
        await service.finish();
    });

    await test('turning recording ON mid-session starts it without a Pause', async () => {
        // Settings is a different route and the session keeps running while the
        // user is on it, so the toggle has to take effect on its own.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = false;
        await service.start(10, 5);
        await service._syncRecorderToSetting();
        assert.equal(recorder.default.isActive, false);

        store.userSettings.recordSessionAudio = true;
        await service._syncRecorderToSetting();
        assert.equal(recorder.default.isActive, true);
        await service.finish();
    });

    await test('a rapid ON then OFF does not finish with recording ON', async () => {
        // resume() awaits a manifest read. An OFF landing inside that window
        // saw isActive false — resume has not claimed the session yet — did
        // nothing and returned; the older ON then completed and called
        // ensureRecording(), so recording started AFTER an explicit opt-out and
        // ran until the analysis loop's next cycle noticed. Several seconds of
        // a conversation the user had just asked not to record.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = false;
        await service.start(10, 5);
        recorder.__setResumeDelay(20);

        store.userSettings.recordSessionAudio = true;
        const on = service._syncRecorderToSetting();
        store.userSettings.recordSessionAudio = false;
        const off = service._syncRecorderToSetting();
        await Promise.all([on, off]);

        assert.equal(recorder.default.isActive, false,
            'the last thing the user asked for is what holds');
        await service.finish();
    });

    await test('an opt-out DURING resume is honoured when resume lands', async () => {
        // The same window from the other side: the setting flips while resume()
        // is still reading, with no second reconcile call at all. The job that
        // started it has to re-read rather than act on what was true when it
        // began.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = false;
        await service.start(10, 5);
        recorder.__setResumeDelay(20);

        store.userSettings.recordSessionAudio = true;
        const pending = service._syncRecorderToSetting();
        // Let the job get PAST its own check and into resume(). Flipping the
        // setting before that is caught by reading late, which is a different
        // guard — this one is about the answer changing mid-flight.
        await new Promise(resolve => setTimeout(resolve, 5));
        store.userSettings.recordSessionAudio = false;
        await pending;

        assert.equal(recorder.default.isActive, false);
        await service.finish();
    });

    await test('reconciles cannot overlap', async () => {
        // The end state alone cannot show this: reading late and re-reading
        // after the await each cover the other. What serialisation uniquely
        // buys is that an ON never runs its resume() while an OFF is still
        // tearing the recorder down, which is how the two end up crossed.
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = true;
        await service.start(10, 5);
        recorder.__setResumeDelay(20);
        recorder.__resetConcurrency();

        store.userSettings.recordSessionAudio = false;
        const off = service._syncRecorderToSetting();
        // Let the OFF get into end(). isActive stays true until end() finishes,
        // exactly as the real recorder does, so an unserialised ON arriving now
        // takes the "already active" branch and calls ensureRecording() into a
        // recorder that is mid-teardown.
        await new Promise(resolve => setTimeout(resolve, 5));
        store.userSettings.recordSessionAudio = true;
        const on = service._syncRecorderToSetting();
        await Promise.all([off, on]);

        assert.equal(recorder.__maxConcurrent, 1, 'one at a time');
        await service.finish();
    });

    await test('an opted-out session never opens a recorder at all', async () => {
        const { service, store, recorder } = await loadService();
        store.userSettings.recordSessionAudio = false;
        await service.start(10, 5);
        await service._syncRecorderToSetting();
        assert.ok(!recorder.__calls.includes('resume'));
        assert.ok(!recorder.__calls.includes('begin'));
        await service.finish();
    });

    await rm(storeTmpDir, { recursive: true, force: true });
    await rm(serviceTmpDir, { recursive: true, force: true });
    await rm(sessionAnalysisTmpDir, { recursive: true, force: true });
    if (failed) process.exit(1);
}

run().catch(e => {
    console.error(e);
    process.exit(1);
});
