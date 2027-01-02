// The iOS app's own recorder behind a session.
//
// Run with:  node app/test/iosCapture.test.mjs
//
// The property that matters: whatever the phone heard and recorded while this
// page was suspended, reloaded or gone ends up in the session exactly once.
// So the fake below is a PHONE, which outlives the page: `load()` gives a new
// page (the real nativeCapture, liveAnalysis, sessionRecorder and audio store)
// attached to the same one, over the same database.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { loadSessionAnalysisModule, sessionAnalysisTmpDir } from './helpers/loadSessionAnalysis.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-ios-capture');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 6).join('\n      ') : e}`);
    } finally {
        if (page) page.close();
    }
}

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 1)); };

// ---- the phone -------------------------------------------------------------

class Phone {
    constructor() {
        Object.assign(this, {
            running: false, t: 0, seq: 0, pending: [], sessionId: null, base: 0, from: 0, problem: '',
            journals: {}, files: {}, writer: null, ended: null, muted: false, limit: null, listeners: {}, calls: [],
            wall: Date.now(),
        });
        for (const name of ['status', 'start', 'stop', 'retry', 'beginSession', 'endSession', 'startRecording',
            'stopRecording', 'setMuted', 'windows', 'journal', 'segments', 'releaseSegment', 'storedSessions',
            'forget', 'rejectTune', 'preferTunes']) {
            const fn = this[`_${name}`].bind(this);
            this[name] = async args => {
                await Promise.resolve();
                this.calls.push([name, args]);
                return JSON.parse(JSON.stringify(fn(args || {}) ?? null));
            };
        }
    }

    async addListener(name, fn) { this.listeners[name] = fn; }
    say(name, data) { if (this.awake !== false && this.listeners[name]) this.listeners[name](data); }

    get inSession() { return this.sessionId ? this.base + this.t - this.from : undefined; }
    get inAudio() { return this.writer ? this.writer.start + this.t - this.writer.from : undefined; }

    _status() {
        return {
            running: this.running, problem: this.problem, sessionId: this.sessionId || '', seconds: this.t,
            sessionSeconds: this.inSession, audioSeconds: this.inAudio, channels: 2, input: 'iPhone Microphone',
            ...(this.writer ? { recording: { trackIndex: this.writer.track, startSeconds: this.writer.start, channels: 2, muted: this.muted } } : {}),
            ...(this.ended ? { recordingEnded: this.ended } : {}),
        };
    }
    _start({ keep }) {
        if (!this.running) Object.assign(this, { running: true, t: 0, seq: 0, pending: [] });
        this.keep = keep;
        return this._status();
    }
    _stop() { this._endSession(); this.running = false; this.keep = false; this.pending = []; }
    _retry() { this.problem = ''; return this._status(); }
    _beginSession({ sessionId, seconds }) {
        if (this.sessionId !== sessionId) {
            this._endSession();
            Object.assign(this, { sessionId, base: seconds, from: this.t });
            this.journals[sessionId] = this.journals[sessionId] || [];
        }
        return this._status();
    }
    _endSession() { this._stopRecording(); this.sessionId = null; return this._status(); }
    _startRecording({ trackIndex, startSeconds, muted, limitSeconds }) {
        this.limit = limitSeconds || null;
        if (!this.writer) {
            this.ended = null;
            const waiting = this.files[this.sessionId] || [];
            this.muted = muted;
            this.writer = {
                track: Math.max(trackIndex, ...waiting.map(f => f.trackIndex + 1)),
                start: Math.max(startSeconds, ...waiting.map(f => f.startSeconds + f.durationSeconds)),
                from: this.t, written: 0,
            };
        }
        return this._status();
    }
    _stopRecording() {
        if (!this.writer) return {};
        const endSeconds = this.inAudio;
        this.cut();
        this.writer = null;
        return { endSeconds };
    }
    _setMuted({ muted }) { this.muted = muted; return this._status(); }
    _windows({ after }) {
        this.pending = this.pending.filter(w => w.seq > after);
        return { windows: this.pending, status: this._status() };
    }
    _journal({ sessionId, after }) {
        return { windows: (this.journals[sessionId] || []).filter(w => w.n > after), status: this._status() };
    }
    _segments({ sessionId }) { return { segments: this.files[sessionId] || [] }; }
    _releaseSegment({ sessionId, name }) {
        this.files[sessionId] = this.files[sessionId].filter(f => f.name !== name);
    }
    _storedSessions() { return { ids: [...new Set([...Object.keys(this.journals), ...Object.keys(this.files)])] }; }
    _forget({ sessionId, audio }) {
        delete this.journals[sessionId];
        if (audio || !(this.files[sessionId] || []).length) delete this.files[sessionId];
    }
    _rejectTune() {}
    _preferTunes() {}

    // Closes the file being written.
    cut() {
        const { track, start, written } = this.writer;
        const length = this.inAudio - start - written;
        if (length <= 0) return;
        (this.files[this.sessionId] = this.files[this.sessionId] || []).push({
            name: `t${track}-${written}`, path: `${this.sessionId}/${track}/${written}`, bytes: length * 10,
            trackIndex: track, trackStartSeconds: start, startSeconds: start + written, durationSeconds: length, channels: 2,
        });
        this.writer.written += length;
    }

    // Plays `tune` for `seconds`: a window every five, a file every sixty.
    play(tune, seconds, score = 0.8) {
        for (let i = 0; i < seconds; i += 5) {
            this.t += 5;
            this.wall += 5000;
            if (this.writer && this.inAudio - this.writer.start - this.writer.written >= 60) {
                this.cut();
                this.say('segment', { sessionId: this.sessionId });
            }
            const window = {
                seq: ++this.seq, seconds: this.t, atMs: this.wall, windowSeconds: 10, stepSeconds: 5,
                contour: 'abcdefghabcdefgh',
                results: tune ? [{ settingID: `${tune}1`, tuneID: String(tune), title: `Tune ${tune}`, score }] : [],
            };
            if (this.sessionId) {
                Object.assign(window, { sessionID: this.sessionId, sessionSeconds: this.inSession });
                if (this.writer) window.audioSeconds = this.inAudio;
                window.n = this.journals[this.sessionId].length + 1;
                this.journals[this.sessionId].push(window);
            }
            this.pending.push(window);
            this.say('windows', { seq: this.seq });
        }
    }

    // The app was killed: what is on disk remains.
    die() {
        if (this.writer) this.cut();
        Object.assign(this, { running: false, sessionId: null, writer: null, pending: [] });
    }
}

// ---- the page --------------------------------------------------------------

// A page that dies releases its locks. Here every page is the same process, so
// one that has been replaced would hold them for good.
Object.defineProperty(globalThis.navigator, 'locks', { value: undefined, configurable: true });

const world = globalThis.__ios = {};
let phone;
let page = null;

function reset() {
    Object.assign(world, {
        db: new Map(), sessions: [], open: null, matches: null, matchSaves: 0, sightings: [], failWrites: false, readsFail: false,
        settings: { recordSessionAudio: false, geoTagDetections: false, sessionAudioBitrateKbps: 64 },
    });
    phone = new Phone();
}

const FAKES = {
    idb: `
const w = globalThis.__ios;
const put = (k, v) => { if (w.failWrites && k.startsWith('sessionAudioSeg')) throw new Error('QuotaExceededError'); w.db.set(k, v); };
export const createStore = () => async (mode, run) => {
    const staged = [];
    const transaction = { abort() { this.onabort(); } };
    return run({ transaction, put: (v, k) => staged.push([k, v]), get(key) {
        const req = {};
        queueMicrotask(() => {
            req.result = w.db.get(key);
            req.onsuccess();
            try { staged.forEach(([k, v]) => put(k, v)); } catch (e) { transaction.error = e; return transaction.onabort(); }
            transaction.oncomplete();
        });
        return req;
    } });
};
export const get = async k => w.db.get(k);
export const set = async (k, v) => put(k, v);
export const del = async k => { w.db.delete(k); };
export const keys = async () => [...w.db.keys()];`,
    bus: `
const handlers = {};
export default { $on(n, f) { (handlers[n] = handlers[n] || []).push(f); }, $off() {}, $emit(n, p) { (handlers[n] || []).forEach(f => f(p)); } };`,
    mic: `
export default { recordingMuted: false, recordingMuteSupported: true, setRecordingMuted(m) { this.recordingMuted = !!m; return this.recordingMuted; } };`,
    backend: `
export default { indexReady: async () => true, attachTuneData: async results => results.map(r => ({ ...r, setting: { ...r.setting, dataset: 'thesession' } })) };`,
    geo: `
export default { beginSession() {}, async getFix() { return null; } };`,
    store: `
const w = globalThis.__ios;
export default {
    get userSettings() { return w.settings; }, state: { indexLoaded: true },
    async addSighting(s) { w.sightings.push(s); },
    async upsertLiveSession(s) { const i = w.sessions.findIndex(x => x.id === s.id); if (i < 0) w.sessions.push(s); else w.sessions[i] = s; return s; },
    async deleteLiveSession(id) { w.sessions = w.sessions.filter(s => s.id !== id); },
    async getLiveSessionsStrict() { if (w.readsFail) throw new Error('read failed'); return w.sessions; },
    async setOpenLiveSession(s) { w.open = structuredClone(s); }, async getOpenLiveSession() { return structuredClone(w.open); },
    async clearOpenLiveSession() { w.open = null; w.matches = null; },
    async setOpenLiveMatches(m) { w.matches = structuredClone(m); w.matchSaves++; }, async getOpenLiveMatches() { return structuredClone(w.matches); },
};`,
};

await mkdir(tmpDir, { recursive: true });
await loadSessionAnalysisModule();
let pages = 0;

async function load() {
    if (page) page.close();
    const dir = path.join(tmpDir, String(++pages));
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(FAKES)) await writeFile(path.join(dir, `fake-${name}.mjs`), text);
    const replacements = {
        'idb-keyval': './fake-idb.mjs', '@/eventBus.js': './fake-bus.mjs', './mic.js': './fake-mic.mjs',
        './backend.js': './fake-backend.mjs', './geo.js': './fake-geo.mjs', './store.js': './fake-store.mjs',
        './sessionRecorder.js': './sessionRecorder.mjs', './sessionAudioStore.js': './sessionAudioStore.mjs',
        '@/js/sessionAnalysis.js': path.join(sessionAnalysisTmpDir, 'sessionAnalysis.mjs'),
    };
    const loaded = {};
    for (const name of ['nativeCapture', 'sessionAudioStore', 'sessionRecorder', 'liveAnalysis']) {
        const source = (await readFile(path.join(srcDir, 'services', `${name}.js`), 'utf8'))
            .replace(/from '([^']+)'/g, (whole, from) => replacements[from] ? `from '${replacements[from]}'`
                : from.startsWith('@/') ? `from '${path.join(srcDir, from.slice(2))}'` : whole);
        await writeFile(path.join(dir, `${name}.mjs`), source);
    }
    for (const name of ['nativeCapture', 'sessionAudioStore', 'sessionRecorder', 'liveAnalysis']) {
        loaded[name] = await import(path.join(dir, `${name}.mjs`));
    }
    const mic = (await import(path.join(dir, 'fake-mic.mjs'))).default;
    const native = new loaded.nativeCapture.NativeCapture(phone, {
        readFile: async p => {
            const [id, track, from] = p.split('/');
            const file = (phone.files[id] || []).find(f => f.name === `t${track}-${from}`);
            return new Uint8Array(file.bytes).fill(255).buffer;
        },
    });
    phone.listeners = {};
    phone.awake = true;
    loaded.sessionRecorder.default.useNative(native);
    loaded.liveAnalysis.default.useNative(native);
    await native.connect();
    const live = loaded.liveAnalysis.default;
    page = {
        live, native, mic, recorder: loaded.sessionRecorder.default,
        manifest: id => loaded.sessionAudioStore.readManifest(id),
        close() { live._stopTimer(); live._cancelCheckpoint(); phone.listeners = {}; page = null; },
    };
    return page;
}

const titles = live => live.detections.map(d => d.tuneId);

// ---- tests -----------------------------------------------------------------

console.log('iOS capture');

await test('tunes heard while the page slept are all listed, at their own times', async () => {
    reset();
    const { live } = await load();
    await live.start(10, 5);
    phone.play(1, 60);
    await settle();
    phone.awake = false;
    phone.play(2, 120);
    phone.play(null, 600);
    phone.play(3, 120);
    phone.awake = true;
    phone.play(3, 5);
    await settle();
    assert.deepEqual(titles(live), ['1', '2', '3']);
    const [, two, three] = live.detections;
    assert.ok(Math.abs(two.startSeconds - 65) <= 5, `second tune at ${two.startSeconds}`);
    assert.ok(Math.abs(three.startSeconds - 785) <= 5, `third tune at ${three.startSeconds}`);
    assert.ok(three.startedAtMs - two.endedAtMs > 500_000);
    assert.equal(live.elapsedSeconds, 905);
});

await test('one clear window from the engine shows the new tune at once, a close one waits', async () => {
    reset();
    const { live } = await load();
    await live.start(10, 5);
    phone.play(1, 60);
    await settle();
    const hear = async (tune, rival) => {
        phone.play(tune, 5);
        const window = phone.pending[phone.pending.length - 1];
        // As fast as a phone steps, or the clock alone would confirm it.
        window.stepSeconds = 2;
        window.contour = 'abcdefghijklmnopqrstuvwx';
        window.results[0].score = 0.52;
        window.results.splice(1, Infinity, { ...window.results[0], tuneID: '9', title: '9', score: rival });
        await settle();
    };
    await hear(2, 0.45);
    assert.deepEqual(titles(live), ['1']);
    await hear(3, 0.30);
    assert.deepEqual(titles(live), ['1', '3']);
    assert.deepEqual(live.liveDetections.map(d => d.title), ['Tune 1', 'Tune 3']);
});

await test('a page killed mid-session is replaced by one that has the whole evening once', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    let { live } = await load();
    await live.start(10, 5);
    const id = live.sessionId;
    phone.play(1, 60);
    await settle();
    await live._persistSession();
    phone.awake = false;
    phone.play(2, 120);
    phone.play(3, 65);

    const next = await load();
    live = next.live;
    const result = await live.restoreOnLaunch({ indexReady: async () => true });
    assert.equal(result.resumed, true);
    assert.equal(live.sessionId, id);
    phone.play(3, 60);
    await settle();
    assert.deepEqual(titles(live), ['1', '2', '3']);
    const hits = live._windowMatches.length;
    assert.equal(hits, 61, 'every window counted once');

    await live.finish();
    const manifest = await next.manifest(id);
    assert.equal(manifest.segments.reduce((n, s) => n + s.durationSeconds, 0), 305);
    assert.equal(manifest.tracks.length, 1, 'the recording never stopped');
    assert.ok(manifest.finalizedAt);
    assert.equal(phone.files[id], undefined);
    assert.equal(phone.journals[id], undefined);
    assert.equal(phone.running, false);
});

await test('the whole evening is not written again every minute, and is still all there afterwards', async () => {
    reset();
    world.settings.geoTagDetections = true;
    const { live } = await load();
    await live.start(10, 5);
    for (const tune of [1, 2, 3, 4]) {
        phone.play(tune, 60);
        await settle();
        await live._persistSession();
    }
    assert.equal(world.matchSaves, 1);
    assert.equal(world.open.windowMatches, undefined);

    const next = await load();
    await next.live.restoreOnLaunch({});
    phone.play(5, 60);
    await settle();
    assert.deepEqual(titles(next.live), ['1', '2', '3', '4', '5']);
    assert.equal(next.live._windowMatches.length, 60, 'every window once');
    assert.deepEqual(world.sightings.map(s => s.tuneID), ['1', '2', '3', '4', '5']);
});

await test('a session that is only going on is saved every five minutes, an edit within seconds', async () => {
    reset();
    const { live } = await load();
    await live.start(10, 5);
    phone.play(1, 60);
    await settle();
    const savedAt = () => world.sessions[0].lastActiveAt;
    const ago = async ms => {
        live._cancelCheckpoint();
        world.sessions[0].lastActiveAt = 0;
        live._lastCheckpointAt = Date.now() - ms;
        phone.play(world.next = (world.next || 1) + 1, 60);
        await settle();
    };
    await ago(4 * 60_000);
    assert.equal(savedAt(), 0, 'not at a change of tune, nor after a minute');
    assert.ok(live._checkpointTimer, 'but one is waiting');
    live.removeDetection(live.detections[0].id);
    await settle();
    assert.ok(savedAt() > 0, 'an edit is saved at once when the last save is a while ago');

    live.removeDetection(live.detections[0].id);
    const edit = live._checkpointTimer;
    assert.ok(edit, 'and shortly after when it is not');
    phone.play(9, 30);
    await settle();
    assert.equal(live._checkpointTimer, edit, 'which more music does not put off');
    live._matchesEditedAt = -Infinity;
    await ago(5 * 60_000 + 1000);
    assert.ok(savedAt() > 0);
    live._cancelCheckpoint();
});

await test('the matches are saved once more when a rejection has run out', async () => {
    reset();
    const { live } = await load();
    await live.start(10, 5);
    phone.play(1, 60);
    await settle();
    await live._persistSession();
    const now = Date.now();
    live._nowMs = () => now;
    live._matchesEditedAt = now;
    await live._persistSession();
    const saves = world.matchSaves;
    live._nowMs = () => now + 5 * 60_000;
    await live._persistSession();
    assert.equal(world.matchSaves, saves + 1, 'five minutes later, with what the rejection changed');
    await live._persistSession();
    assert.equal(world.matchSaves, saves + 1, 'and then no more');
    live._cancelCheckpoint();
});

await test('a correction and a removal survive a page that dies after the next save', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.wall = Date.now() - 400_000;
    for (const tune of [1, 2, 3]) phone.play(tune, 60);
    await settle();
    await p.live._persistSession();
    p.live.removeDetection(p.live.detections[1].id);
    await p.live._persistSession();
    const next = await load();
    await next.live.restoreOnLaunch({});
    await settle();
    assert.deepEqual(titles(next.live), ['1', '3']);
});

await test('an app that was killed keeps its audio and tunes, and new audio follows the old', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    let { live } = await load();
    await live.start(10, 5);
    const id = live.sessionId;
    await live._persistSession();
    phone.awake = false;
    phone.play(1, 90);
    phone.die();

    const next = await load();
    live = next.live;
    await live.restoreOnLaunch({ indexReady: async () => true });
    if (!live.isRunning) await live.start(10, 5);
    phone.play(2, 60);
    await settle();
    await live.finish();
    const manifest = await next.manifest(id);
    const spans = manifest.segments.map(s => [s.trackIndex, s.startSeconds, s.startSeconds + s.durationSeconds]);
    assert.deepEqual(spans, [[0, 0, 60], [0, 60, 90], [1, 90, 150]]);
    assert.equal(new Set(manifest.segments.map(s => s.index)).size, 3);
    const tunes = world.sessions[0].tunes;
    assert.deepEqual(tunes.map(t => t.tuneId), ['1', '2']);
    assert.ok(tunes[1].audioStartSeconds >= 90 && tunes[1].startSeconds >= 90);
});

await test('audio stored but not yet released is not stored twice', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    const p = await load();
    const id = await (async () => { await p.live.start(10, 5); return p.live.sessionId; })();
    phone.play(1, 60);
    const file = { ...phone.files[id][0] };
    await settle();
    phone.files[id] = [file];
    phone.play(1, 60);
    await settle();
    await p.live.finish();
    assert.equal((await p.manifest(id)).segments.length, 2);
});

await test('no room here: the recording stops, the tunes go on, the phone keeps the audio', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    const p = await load();
    await p.live.start(10, 5);
    const id = p.live.sessionId;
    world.failWrites = true;
    phone.play(1, 60);
    await settle();
    await p.recorder._writeChain;
    phone.play(2, 60);
    await settle();
    await p.live.finish();
    assert.deepEqual(world.sessions[0].tunes.map(t => t.tuneId), ['1', '2']);
    assert.equal(phone.files[id].length >= 1, true);

    world.failWrites = false;
    const next = await load();
    await next.live.restoreOnLaunch({});
    assert.ok((await next.manifest(id)).segments.length >= 1);
    assert.equal(phone.files[id], undefined);
});

await test('pausing with the live view open keeps listening and records nothing', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    const p = await load();
    await p.live.start(10, 5);
    await p.live.setLiveViewActive(true);
    phone.play(1, 30);
    await settle();
    await p.live.pause();
    assert.equal(phone.running, true);
    assert.equal(phone.writer, null);
    phone.play(2, 30);
    await settle();
    assert.deepEqual(titles(p.live), ['1']);
    assert.equal(p.live.liveDetections.at(-1).tuneId, '2');
    await p.live.setLiveViewActive(false);
    assert.equal(phone.running, false);
});

await test('a muted session comes back muted, from its first sample', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    const p = await load();
    await p.live.start(10, 5);
    p.mic.setRecordingMuted(true);
    await p.live.pause();
    await p.live.start(10, 5);
    const starts = phone.calls.filter(([name]) => name === 'startRecording');
    assert.equal(starts.at(-1)[1].muted, true);
    // The rate chosen in Settings is the whole recording's, not each channel's.
    assert.equal(starts.at(-1)[1].bitsPerSecond, 64000);
});

await test('a one-tune recording has a limit, and loses it when the session is recorded instead', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.play(1, 30);
    await settle();
    assert.equal((await p.live.captureTune()).ok, true);
    assert.equal(phone.limit, 1200);
    world.settings.recordSessionAudio = true;
    await p.live.syncAudioRecording();
    await settle();
    assert.equal(phone.limit, null);
    assert.ok(phone.writer);
});

await test('a one-tune recording left running by a dead page is stopped', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.play(1, 30);
    await settle();
    await p.live.captureTune();
    await p.live._persistSession();
    const next = await load();
    await next.live.restoreOnLaunch({});
    await settle();
    assert.equal(next.live.isRunning, true);
    assert.equal(phone.writer, null);
});

await test('clearing the list also clears what had not been read yet, even after a reload', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.wall = Date.now() - 100_000;
    phone.awake = false;
    phone.play(1, 60);
    await p.live.clearTunes();
    const next = await load();
    await next.live.restoreOnLaunch({});
    await settle();
    assert.deepEqual(titles(next.live), []);
});

await test('a rejected tune stays out of windows heard before the rejection', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.wall = Date.now() - 60_000;
    phone.play(1, 20);
    await settle();
    phone.awake = false;
    phone.play(1, 10);
    p.live.rejectTune('1');
    phone.awake = true;
    phone.play(1, 5);
    await settle();
    assert.deepEqual(titles(p.live), []);
});

await test('every tune heard while asleep is logged as a sighting, once', async () => {
    reset();
    world.settings.geoTagDetections = true;
    const p = await load();
    await p.live.start(10, 5);
    phone.play(1, 30);
    await settle();
    phone.awake = false;
    phone.play(2, 60);
    phone.play(3, 60);
    phone.awake = true;
    phone.play(3, 5);
    await settle();
    assert.deepEqual(world.sightings.map(s => s.tuneID), ['1', '2', '3']);
    assert.ok(world.sightings[2].timestamp > world.sightings[1].timestamp);
});

await test('deleting a session deletes what the phone holds of it', async () => {
    reset();
    world.settings.recordSessionAudio = true;
    const p = await load();
    await p.live.start(10, 5);
    phone.play(1, 90);
    await p.live.deleteSession();
    assert.deepEqual(phone._storedSessions().ids, []);
    assert.equal(world.sessions.length, 0);
});

await test('at launch, only what is known to be deleted is deleted', async () => {
    reset();
    phone.files = { gone: [{ name: 'x' }] };
    world.readsFail = true;
    let p = await load();
    await p.live.restoreOnLaunch({});
    assert.ok(phone.files.gone, 'an unreadable list says nothing about what exists');
    world.readsFail = false;
    p = await load();
    await p.live.restoreOnLaunch({});
    assert.equal(phone.files.gone, undefined);
});

await test('a microphone taken by a call is shown, and shown to be back', async () => {
    reset();
    const p = await load();
    await p.live.start(10, 5);
    phone.problem = 'Another app is using the microphone.';
    phone.say('state', phone._status());
    assert.equal(p.live.micHealthy, false);
    assert.equal(await p.live.retryMicrophone(), true);
    assert.equal(p.live.micHealthy, true);
});

await test('the live view alone is kept for the Lock Screen, and hands over to and from a session', async () => {
    reset();
    const p = await load();
    await p.live.setLiveViewActive(true);
    assert.equal(phone.running && phone.keep, true);
    assert.equal(phone.sessionId, null);
    phone.awake = false;
    phone.play(4, 60);
    phone.awake = true;
    phone.play(4, 5);
    await settle();
    assert.deepEqual(p.live.liveDetections.map(d => d.tuneId), ['4'], 'heard while locked');
    await p.live.start(10, 5);
    await p.live.stop();
    assert.equal(phone.running && phone.keep, true, 'the live view still listens');
    await p.live.setLiveViewActive(false);
    assert.equal(phone.running, false);
});

await test('practising and the live view share the microphone until the last one leaves', async () => {
    reset();
    const { live, native } = await load();
    await native.start({ windowSeconds: 10, stepSeconds: 5 }, 'monitor');
    assert.equal(phone.running, true);
    assert.equal(phone.keep, false, 'nothing for the Lock Screen');
    await live.setLiveViewActive(true);
    assert.equal(phone.keep, true);
    await live.setLiveViewActive(false);
    assert.equal(phone.running, true);
    assert.equal(phone.keep, false);
    // Leaving and coming back at once ends with it open.
    const left = native.stop('monitor');
    await native.start({ windowSeconds: 10, stepSeconds: 5 }, 'monitor');
    await left;
    assert.equal(phone.running, true);
    await native.stop('monitor');
    assert.equal(phone.running, false);
});

await test('the preferred source reaches the phone, again after a reload, and only when it changed', async () => {
    reset();
    const source = { tuneIDsOf: async dataset => ({ folkwiki: '7,8', thesession: '1,2' }[dataset] || '') };
    const sent = () => phone.calls.filter(c => c[0] === 'preferTunes').map(c => c[1].ids);
    let { native } = await load();
    await native.syncPreferred(source, 'folkwiki');
    await native.syncPreferred(source, 'folkwiki');
    assert.deepEqual(sent(), ['7,8']);
    // The phone remembers it while the page is reloaded.
    ({ native } = await load());
    await native.syncPreferred(source, '');
    assert.deepEqual(sent(), ['7,8', '']);
});

await rm(tmpDir, { recursive: true, force: true });
await rm(sessionAnalysisTmpDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
