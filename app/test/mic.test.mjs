// Unit tests for microphone capture health and recovery.
//
// Run with:  node app/test/mic.test.mjs
//
// The failure these cover is "switch to another app and back, and the app
// silently stops hearing anything". There are two independent causes with the
// same symptom — a suspended AudioContext, and a MediaStreamTrack that the OS
// ended or muted when it handed the microphone to another app — and only the
// first is fixed by resuming. mic.js is loaded from source with its imports
// rewritten to in-memory fakes, and the Web Audio / getUserMedia surface it
// touches is faked here, so no browser is required.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src', 'services');
const tmpDir = path.join(here, '.tmp-mic');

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

// --- fake modules ---------------------------------------------------------

const fakeBackendSource = `
export const calls = [];
export default {
    async setSampleRate(rate) { calls.push(['setSampleRate', rate]); },
    async feedSinglePCMWindow(w) { calls.push(['feedSinglePCMWindow', w.length, w[0]]); },
};
`;

const fakeEventBusSource = `
export const emitted = [];
export default { $emit(name, detail) { emitted.push([name, detail]); } };
`;

const fakeStoreSource = `
export const searchStates = { READY: 'ready', RECORDING: 'recording', WORKING: 'working', LISTENING: 'listening' };
const store = {
    searchStates,
    searchState: searchStates.READY,
    state: {},
    userSettings: { autoGainControl: false, recordingTimeLimitSecs: 10, sessionAudioStereo: false },
    setSearchState(s) { this.searchState = s; },
    isReady() { return this.searchState === searchStates.READY; },
    isRecording() { return this.searchState === searchStates.RECORDING; },
    isWorking() { return this.searchState === searchStates.WORKING; },
    isListening() { return this.searchState === searchStates.LISTENING; },
};
export default store;
`;

// --- fake browser audio surface -------------------------------------------

const env = {
    streams: [],
    contexts: [],
    // Set to an Error to make the next getUserMedia call reject.
    gumFailure: null,
    // Extra delay (ms) before getUserMedia resolves, for racing tests.
    gumDelayMs: 0,
    visibility: 'visible',
    visibilityListeners: [],
    // Every constraints object getUserMedia was called with.
    gumConstraints: [],
    // What the fake device reports back from track.getSettings().
    appliedSettings: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 },
    // What the fake device reports as track.label.
    trackLabel: '',
};

class FakeTrack {
    constructor(applied = {}) {
        this.readyState = 'live';
        this.muted = false;
        // What a mute button actually sets. A disabled audio track emits
        // silence by spec, which is what silences the recording branch while
        // the capture the analysis reads carries on.
        this.enabled = true;
        this._listeners = {};
        this._applied = applied;
        this.label = env.trackLabel;
        this.clones = [];
    }
    // A cloned track shares the microphone but carries its OWN enabled flag.
    // That independence is the entire mechanism behind muting the recording
    // without muting detection.
    clone() {
        const copy = new FakeTrack(this._applied);
        copy.origin = this;
        this.clones.push(copy);
        return copy;
    }
    getSettings() { return this._applied; }
    addEventListener(name, fn) {
        (this._listeners[name] = this._listeners[name] || []).push(fn);
    }
    stop() { this.readyState = 'ended'; }
    // Simulate the OS handing the microphone to another app.
    endFromOs() {
        this.readyState = 'ended';
        (this._listeners['ended'] || []).forEach(fn => fn());
    }
    muteFromOs() {
        this.muted = true;
        (this._listeners['mute'] || []).forEach(fn => fn());
    }
}

class FakeStream {
    constructor(tracks) {
        this.track = tracks && tracks.length ? tracks[0] : new FakeTrack(env.appliedSettings);
        this._tracks = tracks || [this.track];
    }
    getAudioTracks() { return this._tracks; }
    getTracks() { return this._tracks; }
}

class FakeAudioContext {
    constructor() {
        this.state = 'running';
        this.sampleRate = 48000;
        this.destination = {};
        this.processor = null;
        env.contexts.push(this);
    }
    createScriptProcessor(bufferSize) {
        this.processor = { bufferSize, onaudioprocess: null, connect() {}, disconnect() {} };
        return this.processor;
    }
    createMediaStreamSource(stream) {
        this.sourceTrack = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
        return { connect() {}, disconnect() {} };
    }
    async resume() { if (this.state !== 'closed') this.state = 'running'; }
    async close() { this.state = 'closed'; }

    // Test helper: push `count` buffers of audio through the graph.
    deliver(count = 1, value = 0.5) {
        if (!this.processor || !this.processor.onaudioprocess) return 0;
        if (this.state !== 'running') return 0;
        // A disabled MediaStreamTrack emits silence by spec. Modelling that is
        // load-bearing: without it a fake happily delivers real audio through a
        // muted capture track, and a test asserting "detection still hears
        // things" passes against code that silenced the wrong branch.
        const captureTrack = this.sourceTrack;
        const level = (captureTrack && captureTrack.enabled === false) ? 0 : value;
        for (let i = 0; i < count; i++) {
            // Real input never repeats bit-for-bit, and mic.js now treats a
            // repeat as a frozen capture — so a non-silent fake buffer varies
            // a hair from one chunk to the next, as a real noise floor does.
            this._jitter = (this._jitter || 0) + 1;
            const sample = level === 0 ? 0 : level + (this._jitter % 997) * 1e-7;
            const data = new Float32Array(this.processor.bufferSize).fill(sample);
            this.processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
        }
        return count;
    }
    // One stale buffer handed back again and again: the frozen-meter failure.
    deliverFrozen(count = 1, value = 0.05) {
        if (!this.processor || !this.processor.onaudioprocess) return 0;
        const data = new Float32Array(this.processor.bufferSize).fill(value);
        for (let i = 0; i < count; i++) {
            this.processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
        }
        return count;
    }

    // One buffer sitting at `base` with a single sample at `peak`. What a
    // clipped transient actually looks like, and the shape a constant-valued
    // buffer cannot express: with every sample the same, peak and RMS are the
    // same number and a test cannot tell the two readings apart.
    deliverPeak(base, peak) {
        if (!this.processor || !this.processor.onaudioprocess) return 0;
        if (this.state !== 'running') return 0;
        const data = new Float32Array(this.processor.bufferSize).fill(base);
        data[0] = peak;
        this.processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
        return 1;
    }
}

function installGlobals() {
    globalThis.AudioContext = FakeAudioContext;
    globalThis.MediaStream = FakeStream;
    globalThis.alert = () => {};
    // Node exposes a getter-only `navigator`, so plain assignment throws.
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: {
            mediaDevices: {
                async getUserMedia(constraints) {
                    env.gumConstraints.push(constraints);
                    // A request that does not answer until the test says so.
                    if (env.gumHold) {
                        return new Promise(resolve => env.gumHeld.push(() => {
                            const stream = new FakeStream();
                            env.streams.push(stream);
                            resolve(stream);
                            return stream;
                        }));
                    }
                    if (env.gumDelayMs) await new Promise(r => setTimeout(r, env.gumDelayMs));
                    if (env.gumFailure) throw env.gumFailure;
                    const stream = new FakeStream();
                    env.streams.push(stream);
                    return stream;
                },
            },
        },
    });
    globalThis.document = {
        get visibilityState() { return env.visibility; },
        addEventListener(name, fn) {
            if (name === 'visibilitychange') env.visibilityListeners.push(fn);
        },
        removeEventListener() {},
    };
}

function resetEnv() {
    env.streams = [];
    env.contexts = [];
    env.gumFailure = null;
    env.gumDelayMs = 0;
    env.gumHold = false;
    env.gumHeld = [];
    env.visibility = 'visible';
    env.appliedSettings = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 };
    env.trackLabel = '';
    env.gumConstraints = [];
    env.visibilityListeners = [];
}

function setVisibility(state) {
    env.visibility = state;
    env.visibilityListeners.forEach(fn => fn());
}

// --- module loading -------------------------------------------------------

// Each load gets its own copy of every fake under a unique filename. A query
// string alone would not do: mic.js imports its dependencies by bare path, so
// they would be shared across loads and state would leak between tests.
let loadCounter = 0;

async function loadMic() {
    resetEnv();
    installGlobals();

    const n = ++loadCounter;
    const names = {
        backend: `fake-backend-${n}.mjs`,
        bus: `fake-eventbus-${n}.mjs`,
        store: `fake-store-${n}.mjs`,
    };
    await writeFile(path.join(tmpDir, names.backend), fakeBackendSource);
    await writeFile(path.join(tmpDir, names.bus), fakeEventBusSource);
    await writeFile(path.join(tmpDir, names.store), fakeStoreSource);

    let source = await readFile(path.join(srcDir, 'mic.js'), 'utf8');
    const replacements = [
        ["from '@/services/backend.js'", `from './${names.backend}'`],
        ["from '@/eventBus.js'", `from './${names.bus}'`],
        ["from './store'", `from './${names.store}'`],
        ["from '@/js/captureHealth.mjs'", `from '${path.join(srcDir, '..', 'js', 'captureHealth.mjs')}'`],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in mic.js`);
        source = source.split(from).join(to);
    }
    const out = path.join(tmpDir, `mic-${n}.mjs`);
    await writeFile(out, source);

    const mod = await import(out);
    const backend = await import(path.join(tmpDir, names.backend));
    const bus = await import(path.join(tmpDir, names.bus));
    const store = await import(path.join(tmpDir, names.store));
    return { mic: mod.default, backend, bus, store: store.default };
}

const openContexts = () => env.contexts.filter(c => c.state !== 'closed');
const liveStreams = () => env.streams.filter(s => s.track.readyState === 'live');
const emittedNames = (bus) => bus.emitted.map(e => e[0]);

console.log('\nmicService capture health');

await rm(tmpDir, { recursive: true, force: true });
await mkdir(tmpDir, { recursive: true });

// Keep the expected console noise out of the test output.
console.debug = () => {};
const realWarn = console.warn;
console.warn = () => {};

await test('a healthy capture is left completely alone', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(3);

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1, 'must not re-acquire a working microphone');
    assert.equal(env.contexts.length, 1);

    await mic.stopContinuous();
});

await test('a continuous tap sees every chunk until removed, and a failing tap breaks nothing', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const seen = [];
    mic.addContinuousTap(() => { throw new Error('broken listener'); });
    const remove = mic.addContinuousTap((chunk, rate) => seen.push([chunk.length, rate]));
    env.contexts[0].deliver(3);
    assert.equal(seen.length, 3);
    assert.ok(seen.every(([n, rate]) => n > 0 && rate > 0));
    assert.equal(mic.getContinuousAudio().length, seen.reduce((n, [len]) => n + len, 0), 'the ring buffer still fills');
    remove();
    env.contexts[0].deliver(2);
    assert.equal(seen.length, 3);
    mic._continuousTaps.clear();
    await mic.stopContinuous();
});

await test('no capture open: health check is a no-op and never opens the mic', async () => {
    const { mic } = await loadMic();
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 0);
});

await test('a track ended by another app is re-acquired', async () => {
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    const first = env.streams[0];
    env.contexts[0].deliver(2);

    // iOS ends our track when it gives the microphone to another app.
    first.track.readyState = 'ended';

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2, 'expected a fresh getUserMedia');
    assert.equal(liveStreams().length, 1);
    assert.equal(openContexts().length, 1, 'the dead AudioContext must be closed');
    assert.ok(emittedNames(bus).includes('micRecovered'));

    // ...and the rebuilt pipeline actually delivers audio again.
    const before = mic.getContinuousAudio().length;
    openContexts()[0].deliver(2);
    assert.ok(mic.getContinuousAudio().length > before, 'new audio must flow after recovery');

    await mic.stopContinuous();
});

await test('a track muted by another app is re-acquired', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2);

    // Coming back from a call, iOS often leaves the track live but muted —
    // onaudioprocess keeps firing and delivers silence forever.
    env.streams[0].track.muted = true;

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2);
    assert.equal(env.streams[1].track.muted, false);

    await mic.stopContinuous();
});

await test('speech processing is asked to be off, as an ideal not a requirement', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);

    const asked = env.gumConstraints[0].audio;
    assert.equal(asked.echoCancellation, false);
    assert.equal(asked.noiseSuppression, false,
        'noise suppression is a speech-band gate and this app is feeding music to a pitch tracker');
    // Bare values are IDEAL per the spec. Sending them as `exact` would make
    // getUserMedia reject outright on a browser that cannot honour them, which
    // would trade damaged audio for no microphone at all.
    assert.equal(typeof asked.noiseSuppression, 'boolean', 'not an {exact: …} requirement');

    await mic.stopContinuous();
});

await test('what the device actually applied is recorded, not what was asked', async () => {
    // Asking and getting are different things, and iOS decides much of this
    // from its own audio session. Safari also reports a narrower set than
    // Chrome, so an absent key must read as "not reported", never as "off".
    const { mic } = await loadMic();
    // After loadMic, which resets the environment.
    env.appliedSettings = { echoCancellation: false, autoGainControl: true, sampleRate: 44100 };
    await mic.startContinuous(10);

    assert.equal(mic.appliedAudioSettings.autoGainControl, true,
        'the device overrode what was asked, and the app knows');
    assert.equal(mic.appliedAudioSettings.noiseSuppression, undefined,
        'a browser that will not say must not be shown as "off"');
    assert.equal(mic.appliedAudioSettings.sampleRate, 44100);

    await mic.stopContinuous();
});

await test('the input device\'s name is recorded, so a Bluetooth takeover can be shown', async () => {
    const { mic } = await loadMic();
    env.trackLabel = 'AirPods Pro';
    await mic.startContinuous(10);
    assert.equal(mic.appliedAudioSettings.label, 'AirPods Pro');
    await mic.stopContinuous();
});

await test('one channel is asked for explicitly, not left to the device', async () => {
    // The default is the load-bearing half. Left unconstrained, a device that
    // reports two input channels hands both to the encoder — and when only the
    // first carries sound (the normal shape of a phone's "stereo" input) the
    // recording plays out of one speaker while every meter looks healthy.
    const { mic } = await loadMic();
    await mic.startContinuous(10);

    assert.equal(env.gumConstraints[0].audio.channelCount, 1);
    assert.equal(typeof env.gumConstraints[0].audio.channelCount, 'number',
        'an ideal constraint, not an {exact: …} requirement that could fail the open');

    await mic.stopContinuous();
});

await test('stereo is asked for when the user turns it on', async () => {
    const { mic, store } = await loadMic();
    store.userSettings.sessionAudioStereo = true;
    try {
        await mic.startContinuous(10);
        assert.equal(env.gumConstraints[0].audio.channelCount, 2);
        await mic.stopContinuous();
    } finally {
        store.userSettings.sessionAudioStereo = false;
    }
});

await test('the channel count is read from the track, never from the setting', async () => {
    // Asking for two channels on a device that captures one produces a mono
    // file, and the manifest is written from this — so a recording must never
    // be described as stereo on the strength of a request.
    const { mic, store } = await loadMic();
    store.userSettings.sessionAudioStereo = true;
    env.appliedSettings = { ...env.appliedSettings, channelCount: 1 };
    try {
        await mic.startContinuous(10);
        assert.equal(mic.appliedAudioSettings.channelCount, 1);
        assert.equal(mic.recordingChannelCount, 1, 'what the device did, not what was asked');
        await mic.stopContinuous();
    } finally {
        store.userSettings.sessionAudioStereo = false;
    }
});

await test('a browser that will not report its channel count says so', async () => {
    const { mic } = await loadMic();
    // No channelCount key at all — which is "not reported", not "one".
    await mic.startContinuous(10);
    assert.equal(mic.recordingChannelCount, null);
    assert.equal(mic.appliedAudioSettings.channelCount, undefined);
    await mic.stopContinuous();
});

await test('a capture delivering nothing but silence is re-acquired', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2, 0.5);

    // The failure every other check misses. Another app takes the microphone
    // and the OS hands back a track that is still live, still UNMUTED, on a
    // running context, delivering digital silence for ever. Chunks keep
    // arriving on schedule, so the stall test is happy; track.muted is the flag
    // browsers set least reliably, so the fault test is happy too.
    env.contexts[0].deliver(20, 0);
    assert.equal(env.streams[0].track.muted, false, 'nothing declares itself broken');
    assert.equal(env.streams[0].track.readyState, 'live');

    // Not condemned straight away — a silent moment is not a dead microphone.
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1, 'a short silence is left alone');

    // Sustained past the window, it is.
    mic._lastSoundAt = Date.now() - 11_000;
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2, 'the capture is rebuilt');

    await mic.stopContinuous();
});

await test('clipping shows in the peak while the average still reads comfortable', async () => {
    // The meter is an RMS average of the last second, and an average hides
    // clipping completely: a signal hitting full scale on every peak can sit
    // twelve dB down on RMS and light exactly the same LEDs as a healthy one.
    // So a recording nobody can use gets made while the display says it is
    // fine. Only the peak can answer that question.
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliverPeak(0.1, 1);

    const rms = mic.getRmsLevel();
    const peak = mic.getPeakLevel();
    assert.ok(rms < 0.2, `an average of ${rms} reads as comfortable`);
    assert.equal(peak, 1, 'while the input was at full scale');

    // Both readings reset, so one clip is never reported over and over — and
    // in particular not again on the next tick that carries no audio at all.
    assert.equal(mic.getPeakLevel(), 0);
    await mic.stopContinuous();
});

await test('a capture replaying one stale buffer is rebuilt, though it is not silent', async () => {
    // From the field: the meter frozen at two or three bars, nothing
    // recognised, nothing on screen, a restart the only fix. Chunks arrive and
    // are not silent, so every older check passes.
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(3, 0.05);

    env.contexts[0].deliverFrozen(200, 0.05);
    assert.ok(mic.currentLevel > 0, 'the meter still shows a level — that is the trap');
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1, 'not condemned straight away');

    mic._lastSoundAt = Date.now() - 11_000;
    env.contexts[0].deliverFrozen(5, 0.05);
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2, 'the frozen capture is rebuilt');

    // A rebuild that brings the same thing back is reported, naming it.
    openContexts()[0].deliverFrozen(5, 0.05);
    mic._lastSoundAt = Date.now() - 31_000;
    openContexts()[0].deliverFrozen(5, 0.05);
    await mic.ensureMicHealthy();
    const lost = bus.emitted.filter(e => e[0] === 'micLost').pop();
    assert.ok(lost && /repeating/.test(lost[1].reason), 'the user is told, and told what');

    await mic.stopContinuous();
});

await test('real audio keeps a quiet capture alive', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);

    mic._lastSoundAt = Date.now() - 11_000;
    env.contexts[0].deliver(1, 0.5);   // one chunk with something in it

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1,
        'a working microphone must never be torn down for being briefly quiet');

    await mic.stopContinuous();
});

await test('a freshly opened capture is given time before it is judged', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);

    // No buffer has been delivered yet at all. Judging the pipeline now would
    // condemn every capture at the moment it opens.
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1);

    await mic.stopContinuous();
});

await test('a rebuild that does not restore sound waits longer before the next', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2, 0.5);

    mic._lastSoundAt = Date.now() - 11_000;
    await mic.ensureMicHealthy();
    assert.equal(env.streams.length, 2);

    // Still silent after the rebuild. A fixed window would reacquire the
    // microphone every ten seconds for ever — a genuinely silent input (a
    // muted interface, a noise gate in a quiet room) would never settle.
    mic._lastSoundAt = Date.now() - 11_000;
    await mic.ensureMicHealthy();
    assert.equal(env.streams.length, 2, 'the window has escalated past ten seconds');

    mic._lastSoundAt = Date.now() - 31_000;
    await mic.ensureMicHealthy();
    assert.equal(env.streams.length, 3, 'and it does try again, later');

    await mic.stopContinuous();
});

await test('a microphone that stays silent through a rebuild is reported', async () => {
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2, 0.5);

    // First detection: rebuild quietly, the user need not know.
    mic._lastSoundAt = Date.now() - 11_000;
    await mic.ensureMicHealthy();
    assert.ok(!bus.emitted.some(([name]) => name === 'micLost'), 'a self-healing blip stays quiet');

    // Still nothing after the rebuild. It is not going to fix itself, and an
    // app claiming to listen while it hears nothing is the whole problem.
    mic._lastSoundAt = Date.now() - 31_000;
    await mic.ensureMicHealthy();
    const lost = bus.emitted.find(([name]) => name === 'micLost');
    assert.ok(lost, 'the user is told the microphone is delivering nothing');
    assert.match(lost[1].reason, /no signal/);

    // And told when it comes back.
    env.contexts[env.contexts.length - 1].deliver(1, 0.5);
    assert.ok(bus.emitted.some(([name]) => name === 'micRecovered'));

    await mic.stopContinuous();
});

// 48 kHz / 1024-sample buffers.
const buffersFor = seconds => Math.ceil(seconds * 48000 / 1024);
const silences = bus => bus.emitted.filter(([name]) => name === 'micSilence').map(([, value]) => value);

await test('a silent microphone is named within a 10 s recording, and after it', async () => {
    const { mic, bus } = await loadMic();
    env.trackLabel = 'BlackHole 2ch';
    await mic.startRecording();
    env.contexts[0].deliver(buffersFor(2), 0);
    assert.equal(mic.silentInput, null, 'a device waking up is not condemned');
    env.contexts[0].deliver(buffersFor(1.1), 0);
    assert.equal(mic.silentInput.label, 'BlackHole 2ch');
    assert.equal(silences(bus).length, 1);

    await mic.stopRecording();
    assert.ok(mic.silentInput, 'still there when the search fails because of it');
    await mic.startContinuous(10);
    assert.equal(mic.silentInput, null, 'a new attempt starts clean');
    await mic.stopContinuous();
});

await test('a quiet room is not a silent microphone, and one sound clears the notice', async () => {
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(buffersFor(10), 1e-4);
    assert.equal(mic.silentInput, null);

    env.contexts[0].deliver(buffersFor(4), 0);
    assert.ok(mic.silentInput);
    env.contexts[0].deliver(1, 0.05);
    assert.equal(mic.silentInput, null);
    assert.equal(silences(bus).pop(), null, 'and the screens are told');

    // Silence has to be unbroken: the count starts again.
    env.contexts[0].deliver(buffersFor(2), 0);
    assert.equal(mic.silentInput, null);
    await mic.stopContinuous();
});

await test('a rebuild that brings back silence keeps the notice up', async () => {
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(buffersFor(4), 0);
    mic._lastSoundAt = Date.now() - 11_000;
    await mic.ensureMicHealthy();
    assert.equal(env.streams.length, 2, 'rebuilt');
    assert.ok(mic.silentInput);
    assert.equal(silences(bus).length, 1, 'without blinking off and on');

    await mic.stopContinuous();
    assert.equal(mic.silentInput, null, 'nothing is listening, so nothing is silent');
});

await test('silence is ignored while the tab is in the background', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2, 0.5);

    setVisibility('hidden');
    mic._lastSoundAt = Date.now() - 61_000;

    // A hidden tab legitimately delivers nothing, and re-acquiring there would
    // either fail or take the microphone from whatever the user switched to.
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1);

    setVisibility('visible');
    await mic.stopContinuous();
});

await test('the track "ended" event triggers recovery on its own', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.streams[0].track.endFromOs();

    // The listener kicks off an async recovery; give it a turn to finish.
    await mic.ensureMicHealthy();
    assert.equal(liveStreams().length, 1);

    await mic.stopContinuous();
});

await test('a merely suspended context is resumed, not re-acquired', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const ctx = env.contexts[0];
    ctx.deliver(2);

    // Backgrounding suspends the context; the track is still perfectly good.
    ctx.state = 'suspended';
    // Pretend enough time passed with no buffers for the stall check to trip.
    mic._lastChunkAt = Date.now() - 60_000;
    // Audio starts flowing again shortly after the resume, as it should.
    setTimeout(() => ctx.deliver(1), 40);

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(ctx.state, 'running');
    assert.equal(env.streams.length, 1, 'resuming was enough — must not re-acquire');

    await mic.stopContinuous();
});

await test('a resume that never answers does not freeze the health check', async () => {
    const { mic } = await loadMic();
    mic._resumeDeadlineMs = 20;
    await mic.startContinuous(10);
    const ctx = env.contexts[0];
    ctx.deliver(2);

    // iOS can leave a resume asked for outside a gesture pending for ever.
    ctx.state = 'suspended';
    ctx.resume = () => new Promise(() => {});

    const answer = await Promise.race([
        mic.ensureMicHealthy().then(() => 'answered'),
        new Promise(r => setTimeout(() => r('hung'), 2000)),
    ]);
    assert.equal(answer, 'answered', 'every live cycle awaits this; it must settle');
    await mic.stopContinuous();
});

await test('an interrupted context is resumed like a suspended one', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const ctx = env.contexts[0];
    ctx.deliver(2);
    ctx.state = 'interrupted';
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(ctx.state, 'running');
    assert.equal(env.streams.length, 1, 'resuming was enough');
    await mic.stopContinuous();
});

await test('a reacquire that hangs gives up, backs off, and says so', async () => {
    const { mic, bus } = await loadMic();
    mic._reacquireDeadlineMs = 30;
    await mic.startContinuous(10);
    env.contexts[0].deliver(2);
    env.streams[0].track.readyState = 'ended';
    env.gumHold = true;

    const answer = await Promise.race([
        mic.ensureMicHealthy(),
        new Promise(r => setTimeout(() => r('hung'), 2000)),
    ]);
    assert.equal(answer, false, 'a hung getUserMedia must count as a failed recovery');
    assert.ok(emittedNames(bus).includes('micLost'));
    assert.ok(mic._nextRecoveryAt > Date.now(), 'and back off like any other failure');

    // The OS answers after all. Nobody wants that stream any more.
    const late = env.gumHeld.shift()();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(late.track.readyState, 'ended', 'a late microphone must be released, not left open');
    await mic.stopContinuous();
});

await test('the first open has no deadline — a permission prompt may be on screen', async () => {
    const { mic } = await loadMic();
    mic._reacquireDeadlineMs = 10;
    env.gumDelayMs = 60;
    await mic.startContinuous(10);
    assert.equal(liveStreams().length, 1, 'a slow first answer is the user reading the prompt');
    await mic.stopContinuous();
});

await test('a live-but-silent capture is re-acquired after the grace period', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2);

    // Everything *claims* to be fine — this is the case resumeIfSuspended
    // alone could never detect.
    assert.equal(env.contexts[0].state, 'running');
    assert.equal(env.streams[0].track.readyState, 'live');
    assert.equal(env.streams[0].track.muted, false);
    mic._lastChunkAt = Date.now() - 60_000;

    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2, 'silent capture must be rebuilt');

    await mic.stopContinuous();
});

await test('audio captured before the loss is preserved across recovery', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(5);
    const before = mic.getContinuousAudio().length;
    assert.equal(before, 5 * 1024);

    env.streams[0].track.readyState = 'ended';
    await mic.ensureMicHealthy();

    assert.equal(mic.getContinuousAudio().length, before,
        'the ring buffer is the analysis window — recovery must not empty it');

    await mic.stopContinuous();
});

await test('recovery failure emits micLost once and keeps retrying', async () => {
    const { mic, bus } = await loadMic();
    await mic.startContinuous(10);
    env.streams[0].track.readyState = 'ended';

    env.gumFailure = new Error('NotAllowedError');
    assert.equal(await mic.ensureMicHealthy(), false);
    assert.equal(emittedNames(bus).filter(n => n === 'micLost').length, 1);
    assert.equal(liveStreams().length, 0, 'a failed attempt must not leak a stream');

    // Backoff: an immediate retry must not hammer getUserMedia.
    assert.ok(mic._nextRecoveryAt > Date.now(), 'a failed attempt must back off');
    const attempts = env.streams.length;
    assert.equal(await mic.ensureMicHealthy(), false);
    assert.equal(env.streams.length, attempts, 'backoff must suppress the retry');

    // Once the backoff elapses we try again — and must not spam the user with
    // a second snackbar for the same outage.
    mic._nextRecoveryAt = 0;
    assert.equal(await mic.ensureMicHealthy(), false);
    assert.equal(emittedNames(bus).filter(n => n === 'micLost').length, 1);

    // The capture is still "wanted", so once the other app lets go we recover.
    env.gumFailure = null;
    mic._nextRecoveryAt = 0;
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.ok(emittedNames(bus).includes('micRecovered'));
    assert.equal(mic._nextRecoveryAt, 0, 'backoff must reset on success');

    await mic.stopContinuous();
});

await test('recovery is not attempted while the tab is in the background', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);

    setVisibility('hidden');
    env.streams[0].track.endFromOs();   // happens *because* we were backgrounded

    // The watchdog must not grab the microphone back from whatever the user
    // switched to. Nothing here should re-acquire.
    await new Promise(r => setTimeout(r, 50));
    assert.equal(env.streams.length, 1);

    await mic.stopContinuous();
});

await test('returning to the foreground repairs the capture', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(2);

    // Background: context suspends and the OS takes the track away.
    setVisibility('hidden');
    env.contexts[0].state = 'suspended';
    env.streams[0].track.readyState = 'ended';
    await new Promise(r => setTimeout(r, 20));
    assert.equal(env.streams.length, 1, 'nothing happens while hidden');

    // Foreground again: this is the moment the user says "it stopped working".
    setVisibility('visible');
    await mic.ensureMicHealthy();

    assert.equal(env.streams.length, 2);
    assert.equal(liveStreams().length, 1);
    assert.equal(openContexts().length, 1);
    assert.equal(openContexts()[0].state, 'running');

    await mic.stopContinuous();
});

await test('manual recording recovers and keeps feeding the backend', async () => {
    const { mic, backend } = await loadMic();
    await mic.startRecording();
    env.contexts[0].deliver(3);
    assert.equal(backend.calls.filter(c => c[0] === 'feedSinglePCMWindow').length, 3);

    env.streams[0].track.readyState = 'ended';
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 2, 'expected a fresh getUserMedia');
    assert.equal(openContexts().length, 1);

    openContexts()[0].deliver(2);
    assert.equal(backend.calls.filter(c => c[0] === 'feedSinglePCMWindow').length, 5,
        'the rebuilt pipeline must keep feeding the same recording buffer');

    await mic.stopRecording();
    assert.equal(mic._mode, null);
});

await test('stopping mid-recovery leaves no microphone open', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    env.streams[0].track.readyState = 'ended';

    // Recovery is in flight (getUserMedia is slow) when the user stops.
    env.gumDelayMs = 60;
    const recovery = mic.ensureMicHealthy();
    await new Promise(r => setTimeout(r, 10));
    await mic.stopContinuous();
    await recovery;

    assert.equal(mic._mode, null);
    assert.equal(liveStreams().length, 0, 'no orphaned microphone may survive a stop');
    assert.equal(openContexts().length, 0);
});

await test('stopping clears state so the next session starts clean', async () => {
    const { mic, store } = await loadMic();
    await mic.startContinuous(10);
    env.contexts[0].deliver(4);
    await mic.stopContinuous();

    assert.equal(mic._mode, null);
    assert.equal(mic.getContinuousAudio().length, 0);
    assert.equal(store.searchState, store.searchStates.READY);
    assert.equal(openContexts().length, 0);
    assert.equal(liveStreams().length, 0);

    // And a health check after stopping stays a no-op.
    assert.equal(await mic.ensureMicHealthy(), true);
    assert.equal(env.streams.length, 1);
});

console.warn = realWarn;
// --- muting the recording without muting detection ---------------------------
//
// The whole point of the mute button is that it is NOT a pause: the microphone
// stays open, the analysis loop keeps getting audio, and tunes keep being
// recognised — only what reaches the recorder is silenced. Every test here
// exists to hold that line, because the obvious implementations (stopping the
// track, disabling the capture track itself) all break detection silently.

console.log('\nmic.js — the muteable recording branch');

await test('the recorder gets a CLONE, not the capture stream itself', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    assert.notEqual(mic.recordingStream, mic.micStream);
    assert.equal(mic.recordingMuteSupported, true);
    await mic.stopContinuous();
});

await test('muting silences the recording branch ONLY', async () => {
    // The failure this forbids: disabling the capture track, which silences
    // the ScriptProcessor too and stops tune detection dead — while the UI
    // still says "Listening".
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const captureTrack = mic.micStream.getAudioTracks()[0];
    const recordTrack = mic.recordingStream.getAudioTracks()[0];

    mic.setRecordingMuted(true);
    assert.equal(recordTrack.enabled, false, 'the recording branch is silenced');
    assert.equal(captureTrack.enabled, true, 'capture is untouched, so detection continues');
    await mic.stopContinuous();
});

await test('detection keeps receiving audio while muted', async () => {
    // Directly: the analysis path is fed by the AudioContext, and muting must
    // not interrupt a single buffer of it.
    const { mic, backend } = await loadMic();
    await mic.startRecording();
    const before = backend.calls.filter(c => c[0] === 'feedSinglePCMWindow').length;
    mic.setRecordingMuted(true);
    env.contexts[env.contexts.length - 1].deliver(4);
    const fed = backend.calls.filter(c => c[0] === 'feedSinglePCMWindow');
    assert.equal(fed.length - before, 4, 'every buffer still reached the backend');
    // And carrying real audio, not silence — the sample value is what
    // distinguishes "detection continued" from "detection was silenced too".
    assert.ok(fed.slice(before).every(c => c[2] !== 0),
        'the analysis path is still hearing the room');
    await mic.stopRecording();
});

await test('unmuting restores the recording branch', async () => {
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const recordTrack = mic.recordingStream.getAudioTracks()[0];
    mic.setRecordingMuted(true);
    mic.setRecordingMuted(false);
    assert.equal(recordTrack.enabled, true);
    assert.equal(mic.recordingMuted, false);
    await mic.stopContinuous();
});

await test('a microphone reacquired while muted comes back MUTED', async () => {
    // The one failure here that cannot be undone. If a recovery silently
    // un-mutes, the app records a conversation the user believes is private,
    // and they have no way to know it happened.
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    mic.setRecordingMuted(true);

    env.streams[env.streams.length - 1].track.endFromOs();
    await mic.ensureMicHealthy();

    assert.equal(mic.recordingMuted, true, 'the mute survived the rebuild');
    assert.equal(mic.recordingStream.getAudioTracks()[0].enabled, false);
    await mic.stopContinuous();
});

await test('the clone is stopped on teardown', async () => {
    // The clone holds its own reference to the microphone, so leaving it
    // running keeps the OS recording indicator lit after the session stops.
    const { mic } = await loadMic();
    await mic.startContinuous(10);
    const recordTrack = mic.recordingStream.getAudioTracks()[0];
    await mic.stopContinuous();
    assert.equal(recordTrack.readyState, 'ended');
});

await test('a browser that cannot clone loses the CONTROL, not the recording', async () => {
    const { mic } = await loadMic();
    const saved = FakeTrack.prototype.clone;
    delete FakeTrack.prototype.clone;
    try {
        await mic.startContinuous(10);
        assert.equal(mic.recordingMuteSupported, false);
        assert.equal(mic.setRecordingMuted(true), false, 'never claims to have muted');
        assert.ok(mic.recordingStream, 'recording still has a stream to use');
        assert.equal(mic.recordingStream, mic.micStream);
    } finally {
        FakeTrack.prototype.clone = saved;
        await mic.stopContinuous();
    }
});

await test('currentLevel can be read alongside the volume meter, and goes to 0 when audio stops', async () => {
    const { mic } = await loadMic();
    mic._accumulateRms(new Float32Array(1024).fill(0.1));
    assert.ok(Math.abs(mic.currentLevel - 0.1) < 1e-6);
    assert.ok(Math.abs(mic.currentLevel - 0.1) < 1e-6, 'reading it does not reset it');
    assert.ok(mic.getRmsLevel() > 0, 'and it does not steal the meter\'s reading');
    mic._lastLevelAt = Date.now() - 1500;
    assert.equal(mic.currentLevel, 0, 'a capture that has stopped delivering must not show its last level');
});

await test('a page left in playback audio mode by the recording player can still open the microphone', async () => {
    const { mic } = await loadMic();
    const gum = navigator.mediaDevices.getUserMedia;
    navigator.audioSession = { type: 'playback' };
    let during = null;
    navigator.mediaDevices.getUserMedia = (c) => { during = navigator.audioSession.type; return gum(c); };
    try {
        await mic.startContinuous(10);
        assert.equal(during, 'auto', 'handed back before asking, not after');
    } finally {
        navigator.mediaDevices.getUserMedia = gum;
        delete navigator.audioSession;
        await mic.stopContinuous();
    }
});

// --- the iOS app's own recorder ---------------------------------------------

async function loadNative() {
    const loaded = await loadMic();
    const { NativeCapture } = await import(path.join(srcDir, 'nativeCapture.js'));
    const heard = {};
    const plugin = {
        running: false, streaming: false, refuse: false, left: null,
        async addListener(name, fn) { heard[name] = fn; },
        async status() { return { running: this.running, problem: '' }; },
        async start() {
            if (this.refuse) throw new Error('denied');
            this.running = true;
            return this.status();
        },
        async stop() { this.running = false; },
        async retry() { return this.status(); },
        async stream({ on }) {
            if (!on && this.left) { this.say(this.left); this.left = null; }
            this.streaming = on;
        },
        say(samples) {
            heard.audio({ pcm: Buffer.from(Int16Array.from(samples, s => s * 32767).buffer).toString('base64') });
        },
        async recentAudio() { return { pcm: '', sampleRate: 48000 }; },
    };
    const native = new NativeCapture(plugin, { beforeStart: () => loaded.mic.releaseForNative() });
    loaded.mic.useNative(native);
    await native.connect();
    return { ...loaded, native, plugin };
}

await test('iOS: a search recording comes whole from the native microphone, never the web view\'s', async () => {
    const { mic, store, plugin } = await loadNative();
    await mic.startRecording();
    assert.equal(env.streams.length, 0, 'getUserMedia is not used');
    assert.ok(store.isRecording());
    assert.equal(plugin.streaming, true);
    plugin.say(new Float32Array(1500).fill(0.25));
    plugin.say(new Float32Array(500).fill(0.5));
    // What the phone had not sent yet when it was told to stop.
    plugin.left = new Float32Array(1096).fill(0.5);
    await mic.stopRecording();
    const pcm = store.state.lastRecordedPcm;
    assert.equal(pcm.length, 3072);
    assert.ok(Math.abs(pcm[1499] - 0.25) < 1e-3 && Math.abs(pcm[1500] - 0.5) < 1e-3, 'in order');
    assert.equal(mic.sampleRate, 48000);
    assert.equal(plugin.running, false);
    assert.equal(plugin.streaming, false);
});

await test('iOS: a refused microphone leaves the search ready to try again', async () => {
    const { mic, store, plugin, native } = await loadNative();
    plugin.refuse = true;
    await assert.rejects(mic.startRecording(), /denied/);
    assert.ok(store.isReady());
    assert.equal(native.held('record'), false);
    plugin.refuse = false;
    await mic.startRecording();
    assert.ok(store.isRecording());
    await mic.stopRecording();
});

await test('iOS: the live view takes over from a search recording, and monitoring outlives it', async () => {
    const { mic, native, plugin } = await loadNative();
    await mic.startRecording();
    await native.start({ windowSeconds: 10, stepSeconds: 5 });
    assert.equal(native.held('record'), false);
    assert.equal(plugin.running, true);
    await assert.rejects(mic.startRecording(), /in use/);
    await native.stop();
    assert.equal(plugin.running, false);
    await mic.startContinuous(10);
    assert.equal(env.streams.length, 0);
    await native.start({ windowSeconds: 10, stepSeconds: 5 });
    await native.stop();
    assert.equal(plugin.running, true);
    await mic.stopContinuous();
    assert.equal(plugin.running, false);
});

// --- collecting sound on the audio thread ------------------------------------

// A browser with AudioWorklet. `nodes` are the capture nodes it made.
function withWorklet({ addModule = async () => {} } = {}) {
    const nodes = [];
    const originalAddModule = FakeAudioContext.prototype.audioWorklet;
    FakeAudioContext.prototype.audioWorklet = { addModule };
    globalThis.AudioWorkletNode = class {
        constructor() {
            this.port = { onmessage: null, sent: [], postMessage(m) { this.sent.push(m); } };
            nodes.push(this);
        }
        connect() {}
        disconnect() {}
        chunk(at, value = 0.1) {
            this.port.onmessage({ data: { samples: new Float32Array(1024).fill(value + (at % 997) * 1e-7), at } });
        }
    };
    return { nodes, restore() { FakeAudioContext.prototype.audioWorklet = originalAddModule; delete globalThis.AudioWorkletNode; } };
}
const CHUNK_MS = 1024 / 48;

await test('sound is collected on the audio thread where the browser can', async () => {
    const { mic } = await loadMic();
    const w = withWorklet();
    try {
        await mic.startContinuous(10);
        assert.equal(w.nodes.length, 1);
        assert.equal(env.contexts[0].processor, null, 'no main-thread processor beside it');
        w.nodes[0].chunk(1000);
        assert.equal(mic.getContinuousAudio().length, 1024);
        const { port } = w.nodes[0];
        await mic.stopContinuous();
        assert.deepEqual([port.onmessage, port.sent], [null, ['stop']]);
    } finally { w.restore(); }
});

await test('a worklet that will not load falls back to the main thread, and says why', async () => {
    const { mic } = await loadMic();
    const w = withWorklet({ addModule: async () => { throw new Error('blocked'); } });
    try {
        await mic.startContinuous(10);
        env.contexts[0].deliver(2);
        assert.equal(mic.getContinuousAudio().length, 2048);
        assert.deepEqual([mic._captureMethod, mic._captureMethodNote], ['main', 'blocked']);
        await mic.stopContinuous();
    } finally { w.restore(); }
});

await test('a worklet that never delivers anything is not used again', async () => {
    const { mic } = await loadMic();
    const w = withWorklet();
    try {
        await mic.startContinuous(10);
        mic._lastChunkAt = Date.now() - 5000;
        assert.equal(await mic.ensureMicHealthy(), true);
        assert.equal(mic._captureMethod, 'main');
        await mic.stopContinuous();
    } finally { w.restore(); }
});

await test('missing sound is measured, announced, and cleared when it is complete again', async () => {
    const { mic, bus } = await loadMic();
    const w = withWorklet();
    try {
        await mic.startContinuous(10);
        let at = 1e6;
        const run = (count, keepEvery) => { for (let i = 0; i < count; i++) { at += CHUNK_MS; if (i % keepEvery === 0) w.nodes[0].chunk(at); } };
        run(480, 1);
        assert.equal(mic.checkSoundLost(), false);
        run(960, 2);   // every other buffer never arrives
        assert.equal(mic.checkSoundLost(), true);
        run(480, 1);
        assert.equal(mic.checkSoundLost(), false);
        assert.deepEqual(bus.emitted.filter(e => e[0] === 'micSoundLost').map(e => e[1]), [true, false]);
        const s = mic.captureStats;
        assert.deepEqual([s.method, s.windows, s.skipped], ['worklet', 3, 1]);
        assert.ok(Math.abs(s.worstLoss - 0.5) < 0.02, `worst ${s.worstLoss}`);
        await mic.stopContinuous();
    } finally { w.restore(); }
});

await test('buffers handed over again with old contents count as missing', async () => {
    const { mic } = await loadMic();
    const w = withWorklet();
    try {
        await mic.startContinuous(10);
        let at = 1e6;
        const send = value => w.nodes[0].port.onmessage({ data: { samples: new Float32Array(1024).fill(value), at: at += CHUNK_MS } });
        for (let i = 0; i < 60; i++) for (let j = 0; j < 8; j++) send(0.1 + (i * 10 + j % 2) * 1e-4);
        assert.equal(mic.checkSoundLost(), true);
        assert.ok(mic.captureStats.worstLoss > 0.7);
        await mic.stopContinuous();
    } finally { w.restore(); }
});

await test('time spent in the background is not counted as missing sound', async () => {
    const { mic } = await loadMic();
    const w = withWorklet();
    try {
        await mic.startContinuous(10);
        let at = 1e6;
        for (let i = 0; i < 240; i++) w.nodes[0].chunk(at += CHUNK_MS);
        setVisibility('hidden');
        setVisibility('visible');
        at += 60_000;
        for (let i = 0; i < 240; i++) w.nodes[0].chunk(at += CHUNK_MS);
        assert.equal(mic.checkSoundLost(), false);
        await mic.stopContinuous();
    } finally { w.restore(); }
});

await rm(tmpDir, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
