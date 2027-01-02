// Unit tests for the session audio player's seeking rules.
//
// Run with:  node app/test/sessionAudioPlayer.test.mjs
//
// The player is where "which audio is where" turns into something the user
// presses, and both rules here exist because a recording is NOT necessarily a
// single continuous stretch: a segment that could not be stored leaves a real
// hole, and the clock steps past it so later audio does not overwrite what came
// before. Every seek has to be expressed in terms of the stretches that
// actually exist.
//
// Same harness as tuneBackgroundDialog.test.mjs and liveScoreFollowComponent:
// lift the SFC's <script> block, rewrite its imports to fakes, and drive
// data()/computed/methods against a plain object. No Vue runtime, no browser.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-session-audio-player');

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

const FAKE_EVENTBUS = `export default { $emit() {}, $on() {}, $off() {} };`;
const FAKE_MDI = `export const mdiPlay = 'play'; export const mdiPause = 'pause';
export const mdiRewind15 = 'rewind'; export const mdiFastForward15 = 'forward';
export const mdiRepeat = 'repeat'; export const mdiRepeatOff = 'repeat-off';`;
const FAKE_SESSION_ANALYSIS = `
export function formatSecondsAsDuration(s) { return String(Math.round(s)); }`;
let store;
let sessionExport;
const FAKE_AUDIO_STORE = `
export let __manifest = null;
export function __setManifest(m) { __manifest = m; }
export async function playbackReadManifest() { return __manifest; }
export let __clip = null;
export function __setClip(c) { __clip = c; }
// A clip whose arrival the test controls, for the seeks that race each other.
export let __clipFactory = null;
export function __setClipFactory(f) { __clipFactory = f; }
export const __clipCalls = [];
export async function buildClip(sessionId, from, to, manifest, options) {
    __clipCalls.push([sessionId, from, to]);
    return __clipFactory ? __clipFactory(sessionId, from, to, manifest, options) : __clip;
}
export let __tracks = [];
export function __setTracks(t) { __tracks = t; }
export function trackRanges() { return __tracks; }
// The parts are the tracks unless a test says otherwise: an ordinary recording
// has one exportable part per track.
export function recordingParts() {
    return __tracks.map((t, i) => ({ ...t, trackIndex: t.index, firstSegmentIndex: i, index: i, wholeTrack: true }));
}
export function formatBytes(n) { return String(n); }
export function fileExtensionFor() { return 'm4a'; }
export function playsWhole(track) {
    return !!(track && track.wholeFile) && !['audio/mpeg', 'audio/aac'].includes(String(track.mimeType || '').split(';')[0]);
}
export let __report = null;
export async function inspectRecording(sessionId, { onProgress } = {}) {
    if (onProgress) { onProgress(0, 2); onProgress(2, 2); }
    return __report;
}
export function __setReport(r) { __report = r; }`;
const FAKE_FFCONFIG = `export default { FRONTEND_VERSION: '9.9.9-test' };`;
// The whole-session export: what the player asks for, and an answer the test
// controls. Its pipeline has tests of its own (sessionExport.test.mjs).
const FAKE_SESSION_EXPORT = `
export class ExportCancelled extends Error { constructor() { super('Export cancelled'); this.name = 'ExportCancelled'; } }
export function canExportWholeSession(manifest, parts) {
    return !!(manifest && parts && parts.length && (manifest.tracks || []).some(t => !t.wholeFile));
}
export const __exports = [];
export let __exportImpl = null;
export function __setExportImpl(f) { __exportImpl = f; }
export async function exportWholeSessionMp3(sessionId, manifest, options) {
    __exports.push({ sessionId, manifest, options });
    return __exportImpl(sessionId, manifest, options);
}`;

async function loadPlayer() {
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
    await writeFile(path.join(tmpDir, 'fake-mdi.mjs'), FAKE_MDI);
    await writeFile(path.join(tmpDir, 'fake-session-analysis.mjs'), FAKE_SESSION_ANALYSIS);
    await writeFile(path.join(tmpDir, 'fake-audio-store.mjs'), FAKE_AUDIO_STORE);
    await writeFile(path.join(tmpDir, 'fake-ffconfig.mjs'), FAKE_FFCONFIG);
    await writeFile(path.join(tmpDir, 'fake-session-export.mjs'), FAKE_SESSION_EXPORT);
    // Real, not faked: it is pure, and it is what turns the report into words.
    await writeFile(path.join(tmpDir, 'recordingCheck.mjs'),
        await readFile(path.join(srcDir, 'js', 'recordingCheck.mjs'), 'utf8'));
    await writeFile(path.join(tmpDir, 'mediaSession.mjs'),
        await readFile(path.join(srcDir, 'js', 'mediaSession.mjs'), 'utf8'));
    await writeFile(path.join(tmpDir, 'playbackLevel.mjs'),
        await readFile(path.join(srcDir, 'js', 'playbackLevel.mjs'), 'utf8'));
    await writeFile(path.join(tmpDir, 'fake-remove-muted.mjs'),
        'export async function removeMuted(id) { if (id !== "s1") throw new Error("no"); }');
    await writeFile(path.join(tmpDir, 'mutedAudio.mjs'),
        await readFile(path.join(srcDir, 'js', 'mutedAudio.mjs'), 'utf8'));
    await writeFile(path.join(tmpDir, 'clipWindow.mjs'),
        await readFile(path.join(srcDir, 'js', 'clipWindow.mjs'), 'utf8'));

    const sfc = await readFile(path.join(srcDir, 'components', 'SessionAudioPlayer.vue'), 'utf8');
    const open = sfc.indexOf('<script>');
    const close = sfc.indexOf('</script>');
    assert.ok(open !== -1 && close > open, 'expected a <script> block in the SFC');
    let source = sfc.slice(open + '<script>'.length, close);

    for (const [from, to] of [
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from '@mdi/js'", "from './fake-mdi.mjs'"],
        ["from '@/js/sessionAnalysis.js'", "from './fake-session-analysis.mjs'"],
        ["from '@/services/sessionAudioStore.js'", "from './fake-audio-store.mjs'"],
        ["from '@/js/recordingCheck.mjs'", "from './recordingCheck.mjs'"],
        ["from '@/ffConfig.js'", "from './fake-ffconfig.mjs'"],
        ["from '@/services/sessionExport.js'", "from './fake-session-export.mjs'"],
        ["from '@/js/mediaSession.mjs'", "from './mediaSession.mjs'"],
        ["from '@/js/playbackLevel.mjs'", "from './playbackLevel.mjs'"],
        ["from '@/js/mutedAudio.mjs'", "from './mutedAudio.mjs'"],
        ["from '@/services/removeMuted.js'", "from './fake-remove-muted.mjs'"],
        ["from '@/js/clipWindow.mjs'", "from './clipWindow.mjs'"],
    ]) {
        assert.ok(source.includes(from), `expected ${JSON.stringify(from)} in the SFC`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, 'player.mjs'), source);

    const mod = await import(`${path.join(tmpDir, 'player.mjs')}?v=${Math.random()}`);
    store = await import(`${path.join(tmpDir, 'fake-audio-store.mjs')}`);
    sessionExport = await import(`${path.join(tmpDir, 'fake-session-export.mjs')}`);
    return mod.default;
}

// A player sitting on a given manifest, with playFrom() recorded rather than
// performed — what matters is the OFFSET it is asked for.
async function mountPlayer(manifest) {
    const component = await loadPlayer();
    // The fake store module is shared across mounts (no cache-buster), so a
    // factory one test installed would otherwise still be there in the next.
    store.__setClipFactory(null);
    const vm = { $refs: {}, sessionId: 's1', detections: [], listening: false };
    for (const [name, fn] of Object.entries(component.methods)) vm[name] = fn.bind(vm);
    Object.assign(vm, component.data.call(vm));
    for (const [name, fn] of Object.entries(component.computed || {})) {
        Object.defineProperty(vm, name, { get: fn.bind(vm), configurable: true });
    }
    vm.manifest = manifest;
    vm.playRequests = [];
    vm.__realPlayFrom = vm.playFrom;
    vm.playFrom = (seconds) => { vm.playRequests.push(seconds); return Promise.resolve(); };
    return vm;
}

// One saved stretch, then a hole where a segment could not be stored, then
// recording resumed.
// --- a fake Web Audio surface ---------------------------------------------
//
// Only what the channel probe and the playback repair touch: decoding a few
// seconds to PCM (which needs no user gesture, hence an OfflineAudioContext),
// and a gain node in front of the destination.

const audioEnv = {
    decoded: null,          // the AudioBuffer decodeAudioData resolves
    decodeError: null,      // or the error it rejects with
    contexts: [],
    sourceNodes: 0,
    contextState: 'running',
    resumeFails: false,
    // WebKit-style: remix the decoded buffer down to the decoding context's
    // own channel count.
    remixToContext: false,
};

function fakeBuffer(channels) {
    return {
        numberOfChannels: channels.length,
        getChannelData: (i) => channels[i],
    };
}

// A channel carrying music, and one that is exactly dead.
const LOUD = Float32Array.from({ length: 512 }, (_, i) => Math.sin(i / 4) * 0.4);
const DEAD = new Float32Array(512);
// Not silent, just recorded in a quiet room: still orders of magnitude above
// the threshold.
const QUIET = Float32Array.from({ length: 512 }, (_, i) => Math.sin(i / 4) * 0.002);

// Models the WebKit behaviour the probe must not depend on: decoded data
// remixed to the DECODING CONTEXT's channel count rather than kept at the
// file's. A fake that hands back whatever the test set, whatever the context
// was built with, cannot see a probe that decodes through a one-channel
// context — it echoes the answer the test wanted, exactly as the container
// fake once echoed back the requested mimeType.
class FakeOfflineAudioContext {
    constructor(channels) { this.channelCount = channels; }
    decodeAudioData(bytes, ok, fail) {
        setTimeout(() => {
            if (audioEnv.decodeError) { fail(audioEnv.decodeError); return; }
            const decoded = audioEnv.decoded;
            if (decoded && audioEnv.remixToContext &&
                decoded.numberOfChannels > this.channelCount) {
                const kept = [];
                for (let i = 0; i < this.channelCount; i++) kept.push(decoded.getChannelData(i));
                ok(fakeBuffer(kept));
                return;
            }
            ok(decoded);
        }, 0);
    }
}

class FakeGain {
    constructor() {
        this.channelCount = 2;
        this.channelCountMode = 'max';
        this.channelInterpretation = 'speakers';
        this.gain = { value: 1 };
        this.connectedTo = null;
    }
    connect(node) { this.connectedTo = node; }
}

// Follows single connections from a node to the context's destination, so a
// test can say "this reaches the speakers" without pinning every stage between.
function reachesDestination(node, ctx) {
    for (let i = 0; node && i < 10; i++) {
        if (node === ctx.destination) return true;
        node = node.connectedTo;
    }
    return false;
}

class FakeAnalyser {
    constructor() { this.fftSize = 2048; this.connectedTo = null; this.rms = 0; }
    connect(node) { this.connectedTo = node; }
    // A constant signal at the scripted RMS — which is exactly its RMS.
    getFloatTimeDomainData(buf) { buf.fill(this.rms); }
}

class FakeCompressor {
    constructor() {
        this.connectedTo = null;
        for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) this[k] = { value: 0 };
    }
    connect(node) { this.connectedTo = node; }
}

class FakeAudioContext {
    constructor() {
        this.state = audioEnv.contextState;
        this.resumeCalls = 0;
        this.destination = { id: 'destination' };
        this.gains = [];
        audioEnv.contexts.push(this);
    }
    createMediaElementSource() {
        audioEnv.sourceNodes++;
        return { connect: (node) => { this.sourceTarget = node; } };
    }
    createGain() { const g = new FakeGain(); this.gains.push(g); return g; }
    createAnalyser() {
        if (!audioEnv.withMeter) return undefined;
        this.analyser = new FakeAnalyser();
        return this.analyser;
    }
    createDynamicsCompressor() {
        if (!audioEnv.withMeter) return undefined;
        this.limiter = new FakeCompressor();
        return this.limiter;
    }
    resume() {
        this.resumeCalls++;
        // A browser that refuses to resume outside a gesture leaves the state
        // exactly as it was, which is the case worth reporting.
        if (audioEnv.resumeFails) return Promise.reject(new Error('not allowed'));
        this.state = 'running';
        return Promise.resolve();
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
}

globalThis.window = {
    OfflineAudioContext: FakeOfflineAudioContext,
    AudioContext: FakeAudioContext,
};

function resetAudioEnv() {
    audioEnv.decoded = null;
    audioEnv.decodeError = null;
    audioEnv.contexts = [];
    audioEnv.sourceNodes = 0;
    audioEnv.remixToContext = false;
    audioEnv.contextState = 'running';
    audioEnv.resumeFails = false;
    audioEnv.withMeter = false;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

// A player sitting on a recording whose decoded audio is `channels`.
async function mountProbed(channels, { manifestChannels = null, remixToContext = false } = {}) {
    resetAudioEnv();
    // AFTER the reset, which is what wipes it — setting it at the call site
    // before mountProbed() leaves the flag off and the test passes against
    // the bug it exists to catch.
    audioEnv.remixToContext = remixToContext;
    const vm = await mountPlayer({
        sessionId: 's1',
        totalSeconds: 180,
        mimeType: 'audio/mp4',
        channels: manifestChannels,
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 180 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180 }],
    });
    store.__setTracks([{ index: 0, startSeconds: 0, endSeconds: 180, durationSeconds: 180 }]);
    store.__setClip({ blob: new Blob(['audio']), mimeType: 'audio/mp4', startSeconds: 0, endSeconds: 4 });
    if (channels) audioEnv.decoded = fakeBuffer(channels);
    vm.$refs.audio = { play: () => Promise.resolve(), pause() {} };
    await vm._probeChannels();
    return vm;
}

const GAPPY = {
    sessionId: 's1',
    totalSeconds: 540,
    mimeType: 'audio/mp4',
    tracks: [{ index: 0, startSeconds: 0, durationSeconds: 540 }],
    segments: [
        { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180 },
        // 180–360 was lost.
        { index: 2, trackIndex: 0, startSeconds: 360, durationSeconds: 180 },
    ],
};

await rm(tmpDir, { recursive: true, force: true });

console.log('\nSessionAudioPlayer — seeking around holes in the recording');

await test('the recorded stretches are the segments, contiguous runs merged', async () => {
    const vm = await mountPlayer(GAPPY);
    assert.deepEqual(vm.recordedRanges, [{ from: 0, to: 180 }, { from: 360, to: 540 }]);
});

await test('the gap is drawn, not left looking like ordinary audio', async () => {
    const vm = await mountPlayer(GAPPY);
    assert.equal(vm.gapBlocks.length, 1);
    // 180–360 of 540 → a third of the way across, a third wide.
    assert.ok(vm.gapBlocks[0].left.startsWith('33.3'));
    assert.ok(vm.gapBlocks[0].width.startsWith('33.3'));
});

await test('a muted stretch is named, open-ended or not', async () => {
    const vm = await mountPlayer({ ...GAPPY, mutedRanges: [{ from: 60, to: 120 }, { from: 130, to: 130.2 }, { from: 400, to: null }] });
    assert.equal(vm.mutedLabel, 'from 60 to 120 and from 400 to 540');
});
await test('a tune plays from where it has sound, and not at all when muted throughout', async () => {
    const vm = await mountPlayer({ ...GAPPY, mutedRanges: [{ from: 20, to: 120 }, { from: 400, to: null }] });
    await vm.playTune({ audioStartSeconds: 105, audioAnchorSeconds: 100, audioEndSeconds: 160 });
    assert.deepEqual(vm.playRequests, [120], 'where the mute ended');
    await vm.playTune({ audioStartSeconds: 15, audioAnchorSeconds: 10, audioEndSeconds: 90 });
    assert.deepEqual(vm.playRequests, [120, 10], 'muted later on: from its start');
    await vm.playTune({ audioStartSeconds: 450, audioAnchorSeconds: 445, audioEndSeconds: 500 });
    assert.equal(vm.playRequests.length, 2);
    assert.match(vm.error, /muted/);
});
await test('once the silence is removed the player counts without it', async () => {
    const piece = (index, startSeconds) => ({ index, trackIndex: 0, startSeconds, durationSeconds: 60, bytes: 1 });
    const whole = {
        sessionId: 's1', finalizedAt: 1, totalSeconds: 600, mutedRanges: [{ from: 90, to: 539.95 }], tracks: [],
        segments: Array.from({ length: 10 }, (_, i) => piece(i, i * 60)),
    };
    let vm = await mountPlayer(whole);
    assert.equal(vm.shownTotal, 600);
    assert.equal(vm.removableSeconds, 420);
    const cut = s => s.startSeconds >= 120 && s.startSeconds < 540;
    vm = await mountPlayer({ ...whole, segments: whole.segments.filter(s => !cut(s)), pruned: whole.segments.filter(cut) });
    assert.equal(vm.removableSeconds, 0);
    assert.equal(vm.shownTotal, 180);
    assert.deepEqual(vm.gapBlocks, [], 'no hole to look at');
    assert.equal(vm.exportPartsNote.includes('breaks between sets'), false);
    assert.equal(vm.ticks[vm.ticks.length - 1].seconds, 180);
    vm.detections = [
        { id: 'a', tuneId: 1, audioAnchorSeconds: 5, audioStartSeconds: 10, audioEndSeconds: 60 },
        { id: 'b', tuneId: 2, audioAnchorSeconds: 200, audioStartSeconds: 205, audioEndSeconds: 300 },
        { id: 'c', tuneId: 3, audioAnchorSeconds: 550, audioStartSeconds: 555, audioEndSeconds: 590 },
    ];
    assert.deepEqual(vm.blocks.map(b => b.key), ['a', 'c'], 'a tune heard only in what is gone has no bar');
    assert.ok(Math.abs(parseFloat(vm.blocks[1].style.left) - 100 * 130 / 180) < 0.01);
    vm.currentSeconds = 115;
    await vm.seekBy(15);
    assert.deepEqual(vm.playRequests, [550], 'across the cut, on the clock the audio is stored by');
    await vm.playTune({ audioStartSeconds: 530, audioAnchorSeconds: 525, audioEndSeconds: 590 });
    assert.deepEqual(vm.playRequests, [550, 540], 'recognised while muted, played from the sound');
});
await test('a tune just after a hole is not sought INTO the hole', async () => {
    // Anchored at 360 exactly here; the point is that nothing before the
    // stretch's own start is ever requested.
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 365, audioAnchorSeconds: 360 });
    assert.deepEqual(vm.playRequests, [360], 'clamped to the start of its own stretch');
});

await test('playback starts at the tune\'s stored anchor', async () => {
    // The anchor is the analysed window's MIDPOINT, computed at detection time.
    // audioStartSeconds is where that window ended, so the audio behind the
    // match runs from a window earlier; the midpoint is the one place the tune
    // is certainly playing, where the window's start can still be the tune
    // before it.
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 450, audioAnchorSeconds: 445 });
    assert.deepEqual(vm.playRequests, [445]);
});

await test('the anchor scales with the window the session was analysed with', async () => {
    // Which is the whole reason it is stored rather than subtracted at
    // playback: a fixed offset is wrong the moment that setting changes, and
    // cannot be recovered for a session already saved.
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 450, audioAnchorSeconds: 435 });  // 30 s window
    assert.deepEqual(vm.playRequests, [435]);
});

await test('a session saved before anchors existed falls back to half a window', async () => {
    // Not the old 12 s: that landed ~2 s BEFORE the analysed window began,
    // which is what made it feel early. Those sessions were almost all
    // recorded at the 10 s default, so half of that is the right guess.
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 450 });
    assert.deepEqual(vm.playRequests, [445]);
});

await test('an anchor is still clamped into the tune\'s own stretch', async () => {
    // A long window puts the anchor before a hole that the tune sits just
    // after. The clamp is what stops it seeking into audio that is not there.
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 365, audioAnchorSeconds: 350 });
    assert.deepEqual(vm.playRequests, [360]);
});

await test('a tune at the very start of the recording is not sought below zero', async () => {
    const vm = await mountPlayer(GAPPY);
    await vm.playTune({ audioStartSeconds: 4, audioAnchorSeconds: 0 });
    assert.deepEqual(vm.playRequests, [0]);
    // And with no anchor at all, where the fallback would go negative.
    vm.playRequests.length = 0;
    await vm.playTune({ audioStartSeconds: 4 });
    assert.deepEqual(vm.playRequests, [0]);
});

await test('a tune inside the hole is not sought at all', async () => {
    // Its name claimed this and it only checked _rangeContaining, which is not
    // the same assertion: playTune() went on to seek anyway. A tune just inside
    // a hole is the dangerous case — start - 12 s lands in the PRECEDING
    // stretch, so it plays unrelated audio rather than failing.
    //
    // The view does not render a button here, but it decides from state that
    // can be a moment stale while a segment is being written, so the player has
    // to refuse on its own terms.
    const vm = await mountPlayer(GAPPY);
    assert.equal(vm._rangeContaining(250), null);

    await vm.playTune({ audioStartSeconds: 250 });
    assert.deepEqual(vm.playRequests, [], 'no seek was attempted');

    // Just inside the hole, where the preroll would reach back into real audio.
    await vm.playTune({ audioStartSeconds: 185 });
    assert.deepEqual(vm.playRequests, []);
    assert.match(vm.error, /not recorded/);
});

await test('a continuous recording has no gaps and no clamping', async () => {
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 360, mimeType: 'audio/mp4',
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 360 }],
        segments: [
            { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180 },
            { index: 1, trackIndex: 0, startSeconds: 180, durationSeconds: 180 },
        ],
    });
    assert.deepEqual(vm.recordedRanges, [{ from: 0, to: 360 }]);
    assert.deepEqual(vm.gapBlocks, []);
    await vm.playTune({ audioStartSeconds: 200, audioAnchorSeconds: 195 });
    assert.deepEqual(vm.playRequests, [195]);
});

await test('a growing checkpoint stays outside playback until the entire segment is sealed', async () => {
    const vm = await mountPlayer(GAPPY);
    const growing = { ...GAPPY, finalizedAt: null, totalSeconds: 546, bytes: 106,
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 546 }],
        segments: [...GAPPY.segments, { index: 3, trackIndex: 0, startSeconds: 540,
            durationSeconds: 6, bytes: 6, writer: 'active' }] };
    store.__setManifest(growing);
    await vm.reload();
    assert.equal(vm.totalSeconds, 540);
    assert.equal(vm.manifest.segments.length, 2);
    store.__setManifest({ ...growing, totalSeconds: 600, bytes: 160,
        segments: [...GAPPY.segments, { index: 3, trackIndex: 0, startSeconds: 540,
            durationSeconds: 60, bytes: 60 }] });
    await vm.refreshManifest();
    assert.equal(vm.totalSeconds, 600);
    assert.ok(vm.covers(580));
});

await test('a refresh only ever adds to what is known', async () => {
    // The read answers a failed IndexedDB lookup with null exactly as it
    // answers "there is no recording", so assigning that result took the whole
    // player off the screen mid-session on one transient hiccup. A refresh runs
    // on every segment write and on every Dropbox status change, which makes it
    // the most frequently executed read in the feature.
    const vm = await mountPlayer(GAPPY);
    store.__setManifest(GAPPY);
    assert.ok(vm.manifest);

    store.__setManifest(null);          // the read comes back empty
    await vm.refreshManifest();
    assert.ok(vm.manifest, 'the player is still there');
    assert.deepEqual(vm.recordedRanges, [{ from: 0, to: 180 }, { from: 360, to: 540 }]);

    // And a manifest that really has grown is still adopted.
    const grown = { ...GAPPY, totalSeconds: 720,
        segments: [...GAPPY.segments, { index: 3, trackIndex: 0, startSeconds: 540, durationSeconds: 180 }] };
    store.__setManifest(grown);
    await vm.refreshManifest();
    assert.equal(vm.manifest.totalSeconds, 720);
});

await test('a seek into a mid-track clip is measured from the TRACK\'s start', async () => {
    // A clip is a track's initialisation bytes followed by chunks carrying
    // that track's own timestamps, so a clip cut an hour into a track begins,
    // as far as the container is concerned, an hour in. Seeking as though it
    // began at zero is what made the timeline work near the start of a session
    // and not further in — and it cannot be measured out of `seekable`, which
    // Chromium reports as [0, Infinity] for exactly these clips.
    const vm = await mountPlayer(GAPPY);
    const seeks = [];
    vm.$refs.audio = {
        seekable: { length: 1, start: () => 0, end: () => Infinity },
        duration: Infinity,
        load() {},
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return seeks[seeks.length - 1] || 0; },
    };
    store.__setClip({
        blob: new Blob(['audio']), mimeType: 'audio/mp4',
        startSeconds: 360, endSeconds: 540, trackStartSeconds: 0,
    });
    await vm._loadSegment(GAPPY.segments[1], 400, false);
    vm.onLoadedMetadata();
    assert.equal(seeks[seeks.length - 1], 400,
        'the track starts at 0, so session time IS media time');

    // A track that itself began ten minutes into the session.
    store.__setClip({
        blob: new Blob(['audio']), mimeType: 'audio/mp4',
        startSeconds: 1200, endSeconds: 1380, trackStartSeconds: 600,
    });
    await vm._loadSegment({ index: 5, trackIndex: 1, startSeconds: 1200, durationSeconds: 180 },
        1260, false);
    vm.onLoadedMetadata();
    assert.equal(seeks[seeks.length - 1], 660, '1260 s into the session, 660 s into the track');

    // And the clock the user reads is the inverse of it.
    vm.$refs.audio.currentTime = 700;
    vm.onTimeUpdate();
    assert.equal(vm.currentSeconds, 1300);
});

await test('a refused mid-track clip is retried from the TRACK\'s start', async () => {
    // A mid-track clip is [the track's initialisation bytes, ...the wanted
    // chunks], and whether WebKit accepts that for its own fMP4 has never been
    // measurable anywhere but the device. A clip from the track's start needs
    // no assembly at all — it is a prefix of what MediaRecorder wrote, which is
    // what "Export part N" produces and is known to play.
    const vm = await mountPlayer(GAPPY);
    const src = [];
    vm.$refs.audio = {
        seekable: { length: 0 },
        duration: NaN,
        error: { code: 4 },                      // SRC_NOT_SUPPORTED
        getAttribute: () => 'blob:x',
        load() {},
        set currentTime(v) { /* ignored */ },
        get currentTime() { return 0; },
    };
    store.__setClip({
        blob: new Blob(['audio']), mimeType: 'audio/mp4',
        startSeconds: 360, endSeconds: 540, trackStartSeconds: 0,
    });
    await vm._loadSegment(GAPPY.segments[1], 400, false);
    const before = store.__clipCalls.length;

    vm.onAudioError();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(store.__clipCalls.length, before + 1, 'the clip is rebuilt');
    assert.equal(store.__clipCalls[before][1], 0, 'from the track\'s start');
    assert.ok(!vm.error, 'and no failure is reported while a retry is running');

    // Once. A second refusal is the real answer.
    vm.onAudioError();
    await Promise.resolve();
    assert.ok(vm.error, 'the second refusal is reported');
});

await test('a tap on a stretch that was never recorded says so', async () => {
    // Returning silently is indistinguishable from a timeline that does not
    // respond to taps at all, which is how this was reported.
    const vm = await mountPlayer(GAPPY);
    // The real playFrom, not mountPlayer()'s recording stub: what this test
    // is about is the answer it gives.
    vm.playFrom = vm.__realPlayFrom;
    vm.$refs.strip = { getBoundingClientRect: () => ({ left: 0, width: 540 }) };
    vm.onStripClick({ clientX: 270 });          // 270 s — inside the hole
    assert.ok(vm.error, 'the tap is answered');
});

await test('a seek is scaled to the audio\'s REAL length, not the manifest\'s', async () => {
    // The manifest's times come from the recorder's clock, sampled when chunks
    // arrive. If a clip decodes to a different length than the manifest claims
    // — an encoder that stalled, a muted track that yielded less data than the
    // wall clock expected — then a position two thirds through the manifest is
    // NOT two thirds through the audio, and every ▶ lands late by a growing
    // margin. The audio element is the authority on its own timeline.
    const vm = await mountPlayer(GAPPY);
    const seeks = [];
    vm.$refs.audio = {
        seekable: { length: 1, start: () => 0, end: () => 90 },   // really 90 s
        duration: 90,
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return seeks[seeks.length - 1] || 0; },
    };
    vm.segmentIndex = 0;
    vm.trackStartSeconds = 0;
    vm._clipMediaEndSeconds = 180;      // the manifest claims 180 s
    vm.pendingSeekSeconds = null;

    vm.onLoadedMetadata();
    assert.equal(vm.driftRatio, 0.5, 'measured against what the manifest promised');
    assert.equal(vm.driftSeconds, -90);

    vm._seekWithin(60);
    assert.equal(seeks[seeks.length - 1], 30, 'a third of the way in, on the real timeline');
});

await test('an implausible measurement is ignored rather than trusted', async () => {
    // Metadata that is not fully parsed, or a container reporting nonsense,
    // would otherwise scale every seek by a wild factor — far worse than not
    // scaling at all.
    const vm = await mountPlayer(GAPPY);
    const seeks = [];
    vm.$refs.audio = {
        seekable: { length: 1, start: () => 0, end: () => 2 },    // absurd for a 180 s clip
        duration: 2,
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return 0; },
    };
    vm.segmentIndex = 0;
    vm.trackStartSeconds = 0;
    vm._clipMediaEndSeconds = 180;
    vm.pendingSeekSeconds = null;

    vm.onLoadedMetadata();
    assert.equal(vm.driftRatio, 1, 'left alone');
    vm._seekWithin(60);
    assert.equal(seeks[seeks.length - 1], 60);
});

await test('audio that matches the manifest is not scaled at all', async () => {
    const vm = await mountPlayer(GAPPY);
    const seeks = [];
    vm.$refs.audio = {
        seekable: { length: 1, start: () => 0, end: () => 180 },
        duration: 180,
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return 0; },
    };
    vm.segmentIndex = 0;
    vm.trackStartSeconds = 0;
    vm._clipMediaEndSeconds = 180;
    vm.pendingSeekSeconds = null;

    vm.onLoadedMetadata();
    assert.equal(vm.driftRatio, 1);
    vm._seekWithin(60);
    assert.equal(seeks[seeks.length - 1], 60);
});

console.log('\nSessionAudioPlayer — a recording that plays out of one speaker');

await test('a dead second channel is measured, not taken from the manifest', async () => {
    // The manifest says two channels and is telling the truth; the file is
    // stereo by every label on it. What makes it play out of one speaker is
    // what the second channel CONTAINS, which only decoding can answer.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    assert.deepEqual(vm.channelProbe, { channels: 2, oneSided: true, inconclusive: false });
    assert.equal(vm.channelsLabel, 'one channel only');
});

await test('playback of a one-sided recording is downmixed to both speakers', async () => {
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    vm._play();

    assert.equal(audioEnv.sourceNodes, 1, 'the element was routed through the graph');
    const mix = audioEnv.contexts[0].gains[0];
    assert.equal(mix.channelCount, 1);
    assert.equal(mix.channelCountMode, 'explicit', 'this is what forces the downmix');
    // (L + R) / 2 with R silent would cost 6 dB; with R at zero this is exactly L.
    assert.equal(mix.gain.value, 2);
    assert.ok(reachesDestination(mix, audioEnv.contexts[0]), 'and on to the speakers');
    assert.equal(vm.channelRepair, true);
});

await test('a real stereo recording is never touched', async () => {
    // Once an element has a MediaElementAudioSourceNode its sound comes out of
    // the graph rather than the element, permanently — so the graph must never
    // be built speculatively.
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    assert.equal(vm.channelProbe.oneSided, false);
    assert.equal(vm.channelsLabel, 'stereo');
    vm._play();
    assert.equal(audioEnv.sourceNodes, 0, 'no graph was built');
    assert.equal(vm.channelRepair, false);
});

await test('a quietly recorded room is not mistaken for a dead channel', async () => {
    // Both channels below the threshold is a quiet recording, not a one-sided
    // one. "Correcting" it would be a claim about audio nobody has heard yet.
    const vm = await mountProbed([DEAD, DEAD], { manifestChannels: 2 });
    assert.equal(vm.channelProbe.oneSided, false);
    // And a genuinely quiet one really is stereo.
    const quiet = await mountProbed([QUIET, QUIET], { manifestChannels: 2 });
    assert.equal(quiet.channelProbe.oneSided, false);
    assert.equal(quiet.channelsLabel, 'stereo');
});

await test('a mono recording needs no correction at all', async () => {
    // Which is the whole point of recording mono: one channel is played
    // through both speakers by every player there is.
    const vm = await mountProbed([LOUD], { manifestChannels: 1 });
    assert.equal(vm.channelProbe.oneSided, false);
    assert.equal(vm.channelsLabel, 'mono');
    vm._play();
    assert.equal(audioEnv.sourceNodes, 0);
});

await test('a browser that cannot decode leaves playback exactly as it was', async () => {
    // Not knowing is a perfectly good answer: the probe only ever ADDS a
    // correction, so a failed one costs the correction and nothing else.
    const vm = await mountProbed(null, { manifestChannels: 2 });
    audioEnv.decodeError = new Error('unsupported');
    await vm._probeChannels();

    assert.equal(vm.channelProbe, null);
    assert.equal(vm.channelsLabel, 'stereo', 'the manifest still answers what it can');
    vm._play();
    assert.equal(audioEnv.sourceNodes, 0);
    assert.equal(vm.channelRepair, false);
});

await test('the probe runs once per session, not on every manifest refresh', async () => {
    // A live session re-reads its manifest every few seconds, and decoding
    // audio on each of those would be a real cost for an answer that cannot
    // change.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    const calls = store.__clipCalls.length;
    await vm._probeChannels();
    await vm._probeChannels();
    assert.equal(store.__clipCalls.length, calls, 'no further decoding');
});


await test('a one-sided recording is still found when decoding remixes to the context', async () => {
    // WebKit has a long history of remixing decoded data to the DECODING
    // context's channel count. Decoding through a one-channel context then
    // hands back one channel whatever the file holds — so the probe counts one
    // channel, concludes there is nothing to correct, and reports the very
    // recording it was asked to examine as healthy. The symptom is silent and
    // permanent: one speaker, no explanation, no correction.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2, remixToContext: true });
    assert.equal(vm.channelProbe.channels, 2, 'the FILE has two channels');
    assert.equal(vm.channelProbe.oneSided, true, 'and one of them is dead');
});

await test('the probe never builds the audio graph — only a user gesture does', async () => {
    // _probeChannels() runs from reload() and refreshManifest(), neither of
    // which is a gesture. On iOS an AudioContext built outside one starts
    // suspended and cannot be resumed without one — and an element that has
    // been given a MediaElementAudioSourceNode outputs through the graph
    // PERMANENTLY. So building it here does not merely fail to correct the
    // audio, it can take playback to silent for the whole session.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    assert.equal(vm.channelProbe.oneSided, true, 'the finding is recorded');
    assert.equal(audioEnv.sourceNodes, 0, 'but nothing was routed through a graph');
    assert.equal(audioEnv.contexts.length, 0, 'and no AudioContext was created');

    vm._play();
    assert.equal(audioEnv.sourceNodes, 1, 'the gesture is what applies it');
    assert.equal(vm.channelRepair, true);
});

await test('a probe that could not answer says so rather than going quiet', async () => {
    // "Nothing to correct" and "could not work out whether to correct" sound
    // completely different coming out of a phone, and console.debug is
    // unreadable on the device this feature is used on.
    const vm = await mountProbed(null, { manifestChannels: 2 });
    audioEnv.decodeError = new Error('unsupported');
    await vm._probeChannels();
    assert.equal(vm.channelProbeFailed, true);
    assert.equal(vm.channelRepair, false, 'and playback is left exactly as it was');

    // A probe that DID answer never shows it, whatever the answer was.
    const fine = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    assert.equal(fine.channelProbeFailed, false);
});

await test('a refused clip reports WHICH failure, not just "not supported"', async () => {
    // play() rejects with NotSupportedError for every reason the element could
    // not use the clip. That message alone sends anyone reading it to the
    // wrong half of the system; the element's own error code and the clip's
    // container are what decide it.
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    vm.clipMimeType = 'audio/mp4';
    vm.clipBytes = 2048;
    vm.$refs.audio = {
        error: { code: 4 },
        play: () => Promise.reject(new Error('The operation is not supported.')),
        pause() {},
    };
    vm._play();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(vm.error.includes('format not supported'), vm.error);
    assert.ok(vm.error.includes('audio/mp4'), vm.error);
    assert.ok(vm.error.includes('2 kB'), vm.error);
});


await test('two reports of one refusal start ONE retry', async () => {
    // A refused clip reaches BOTH the element's error event and the rejection
    // of the play() waiting on it, and neither arrives first reliably. Without
    // a guard each starts its own rebuild of the same clip — over Dropbox that
    // is a second download of the whole track — and the two race on the load
    // generation, so which one the element ends up holding is undefined.
    const vm = await mountPlayer(GAPPY);
    let release;
    store.__setClip(new Promise(resolve => { release = resolve; }));
    store.__clipCalls.length = 0;
    vm.$refs.audio = {
        seekable: { length: 0 },
        duration: NaN,
        error: { code: 4 },
        getAttribute: () => 'blob:x',
        load() {},
        play: () => Promise.reject(new Error('The operation is not supported.')),
        pause() {},
        set currentTime(v) { /* ignored */ },
        get currentTime() { return 0; },
    };
    vm._loadedSegment = GAPPY.segments[1];
    vm._loadedSeekSeconds = 400;
    vm._clipFromTrackStart = false;

    vm.onAudioError();                    // the element gives up first
    vm._play();                           // and the waiting play() rejects
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(store.__clipCalls.length, 1, 'one rebuild, not two');
    assert.ok(!vm.error, `stayed quiet while retrying, got: ${vm.error}`);

    // Once the retry has landed and been refused in its turn, it IS reported.
    release({
        blob: new Blob(['audio']), mimeType: 'audio/mp4',
        startSeconds: 0, endSeconds: 540, trackStartSeconds: 0,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    vm.onAudioError();
    assert.ok(vm.error, 'the second refusal is the real answer');
});

await test('a refusal of the FORMAT offers the export', async () => {
    // Export hands the user exactly the bytes MediaRecorder wrote for a whole
    // continuous stretch — a plain file rather than anything this code
    // assembled — so it is the one route left when the element refuses in
    // place, and the measurement that says which of the two is at fault.
    const vm = await mountPlayer(GAPPY);
    store.__setTracks([{ index: 0, startSeconds: 0, endSeconds: 540 }]);
    vm._loadedSegment = GAPPY.segments[0];
    vm.$refs.audio = { error: { code: 4 }, getAttribute: () => 'blob:x' };
    vm.onAudioError();
    assert.ok(/export/i.test(vm.error), vm.error);

    // A network or aborted failure has nothing to do with the container, and
    // sending someone to the export for it wastes their time.
    vm.error = '';
    vm.$refs.audio = { error: { code: 2 }, getAttribute: () => 'blob:x' };
    vm.onAudioError();
    assert.ok(!/export/i.test(vm.error), vm.error);
});

await test('the FIRST refusal carries the detail, not the second', async () => {
    // Reported from the field: the first tap said only "This browser could not
    // play the recorded audio", and the container and size appeared on the
    // second tap — which reaches a different path, the rejection of play() on
    // an element that had already failed to load. So the informative moment
    // was the one carrying nothing, and it took two attempts to learn
    // anything about a failure that had already happened once.
    const vm = await mountPlayer(GAPPY);
    vm.clipMimeType = 'audio/mp4';
    vm.clipBytes = 1471488;
    vm.clipShape = 'ftyp+moov';
    vm.clipHeaderBytes = 0;
    vm._clipFromTrackStart = false;
    // The track's own first segment: the retry declines, because the clip
    // already begins at the track's first chunk and nothing larger exists.
    vm._loadedSegment = GAPPY.segments[0];
    vm.$refs.audio = {
        error: { code: 4 },
        getAttribute: () => 'blob:x',
    };

    vm.onAudioError();
    assert.ok(vm.error.includes('format not supported'), vm.error);
    assert.ok(vm.error.includes('audio/mp4'), vm.error);
    assert.ok(vm.error.includes('ftyp+moov'), vm.error);
    assert.ok(vm.error.includes('hdr 0 B'), vm.error);
});

await test('a refusal says whether there was an init segment in the clip', async () => {
    // The one question worth answering on a device with no console: is there
    // an initialisation segment in this clip at all, and was this already the
    // track-start fallback. Those two facts decide which half of the system is
    // at fault, and neither is recoverable from "not supported".
    const vm = await mountPlayer(GAPPY);
    vm.clipMimeType = 'audio/mp4';
    vm.clipBytes = 2048;
    vm.clipShape = 'ftyp+moov';
    vm.clipHeaderBytes = 1180;
    vm._clipFromTrackStart = false;
    vm.$refs.audio = {
        error: { code: 4 },
        play: () => Promise.reject(new Error('The operation is not supported.')),
        pause() {},
    };
    vm._play();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(vm.error.includes('ftyp+moov'), vm.error);
    assert.ok(vm.error.includes('hdr 1180 B'), vm.error);

    vm._clipFromTrackStart = true;
    vm.error = '';
    vm._play();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(vm.error.includes('from track start'), vm.error);
});

await test('the correction is resumed on EVERY play, not only when it is built', async () => {
    // A browser suspends an AudioContext whose page is backgrounded, and an
    // element that has been given a MediaElementAudioSourceNode plays through
    // the graph permanently — so a context resumed once at construction and
    // never again means silence on every play after the first time the phone
    // was put down. Not a missing correction: no sound at all.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    vm._play();
    const ctx = audioEnv.contexts[0];
    assert.equal(vm.channelRepair, true);
    assert.equal(ctx.resumeCalls, 0, 'nothing to resume while it is running');

    ctx.state = 'suspended';              // backgrounded between two plays
    vm._play();
    await settle();
    assert.equal(ctx.resumeCalls, 1);
    assert.equal(ctx.state, 'running');
    assert.equal(vm.channelRepairStalled, false);
});

await test('a resume that does not take is said out loud', async () => {
    // "Uncorrected" and "silent" are completely different outcomes, and only
    // one of them is worth interrupting someone for. There is no console on
    // the device this matters on.
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    vm._play();
    const ctx = audioEnv.contexts[0];
    audioEnv.resumeFails = true;
    ctx.state = 'suspended';
    vm._play();
    await settle();
    assert.equal(vm.channelRepairStalled, true);

    // And it clears itself once a later play gets the context back.
    audioEnv.resumeFails = false;
    vm._play();
    await settle();
    assert.equal(vm.channelRepairStalled, false);
});

await test('a correction is per TRACK, not per session', async () => {
    // A track is one continuous MediaRecorder run: Pause, Resume and a
    // reacquired microphone each start a new one, and each can come back on a
    // different device. Applying the first track's finding to the rest meant a
    // later MONO track — which needs no correction at all — was played through
    // an explicit one-channel downmix at gain 2, i.e. twice as loud as it was
    // recorded.
    resetAudioEnv();
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 360, mimeType: 'audio/mp4',
        tracks: [{ index: 0 }, { index: 1 }],
        segments: [
            { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180 },
            { index: 1, trackIndex: 1, startSeconds: 180, durationSeconds: 180 },
        ],
    });
    store.__setTracks([
        { index: 0, startSeconds: 0, endSeconds: 180, durationSeconds: 180 },
        { index: 1, startSeconds: 180, endSeconds: 360, durationSeconds: 180 },
    ]);
    store.__setClip({ blob: new Blob(['audio']), mimeType: 'audio/mp4', startSeconds: 0, endSeconds: 4 });
    vm.$refs.audio = { play: () => Promise.resolve(), pause() {} };

    audioEnv.decoded = fakeBuffer([LOUD, DEAD]);
    await vm._probeChannels(0);
    vm._play();
    const mix = audioEnv.contexts[0].gains[0];
    assert.equal(mix.gain.value, 2, 'the first track really is one-sided');

    // The phone was plugged into a mono interface after the break.
    audioEnv.decoded = fakeBuffer([LOUD]);
    vm.currentTrackIndex = 1;
    await vm._probeChannels(1);
    vm._play();
    assert.equal(vm.channelRepair, false);
    assert.equal(mix.gain.value, 1, 'and is handed through untouched');
    assert.equal(mix.channelCountMode, 'max');

    // Going back to the first track corrects it again.
    vm.currentTrackIndex = 0;
    vm._play();
    assert.equal(vm.channelRepair, true);
    assert.equal(mix.gain.value, 2);
});

await test('a silent stretch is inconclusive, and a later one is looked at', async () => {
    // Silence cannot tell a dead channel from a muted opening, so reporting
    // "nothing to correct" from it is a claim the audio does not support — and
    // a session muted for its first minute is exactly the case that produced
    // it. Bounded, because a genuinely silent recording must not be decoded
    // again on every manifest refresh for the rest of the session.
    resetAudioEnv();
    audioEnv.decoded = fakeBuffer([DEAD, DEAD]);
    const vm = await mountProbed([DEAD, DEAD], { manifestChannels: 2 });
    assert.equal(vm.channelProbe.inconclusive, true);
    assert.equal(vm.channelProbe.oneSided, false, 'and it claims nothing');

    // A second look, further into the same track, where the music starts.
    const before = store.__clipCalls.length;
    audioEnv.decoded = fakeBuffer([LOUD, DEAD]);
    await vm._probeChannels(0);
    assert.equal(store.__clipCalls.length, before + 1, 'it looked again');
    assert.equal(store.__clipCalls[store.__clipCalls.length - 1][1], 30, 'and further in');
    assert.equal(vm.channelProbe.oneSided, true);
    assert.equal(vm.channelProbe.inconclusive, false);

    // Now that it has an answer, it stops.
    const settled = store.__clipCalls.length;
    await vm._probeChannels(0);
    assert.equal(store.__clipCalls.length, settled);
});

await test('an evening of silence is given up on rather than decoded for ever', async () => {
    resetAudioEnv();
    audioEnv.decoded = fakeBuffer([DEAD, DEAD]);
    const vm = await mountProbed([DEAD, DEAD], { manifestChannels: 2 });
    const after = store.__clipCalls.length;
    // Two more offsets to try, then nothing.
    await vm._probeChannels(0);
    await vm._probeChannels(0);
    await vm._probeChannels(0);
    await vm._probeChannels(0);
    assert.equal(store.__clipCalls.length, after + 2,
        'three attempts in total, then it stops');
});

console.log('\nSessionAudioPlayer — a newer seek wins');

await test('seeking back into the loaded segment cancels a slower pending load', async () => {
    // A load is a clip build, which over Dropbox is a download and a hash
    // verification. While one is in flight, segmentIndex still names the
    // segment IN the element — so a seek back into it took the "already
    // loaded" branch, and the older request then landed, replaced the source
    // and seeked to ITS target. The user's newer choice, silently overridden
    // by the one they had moved on from.
    const vm = await mountPlayer(GAPPY);
    vm.playFrom = vm.__realPlayFrom;
    const seeks = [];
    vm.$refs.audio = {
        seekable: { length: 1, start: () => 0, end: () => Infinity },
        duration: Infinity,
        load() {}, play: () => Promise.resolve(), pause() {},
        removeAttribute() {}, getAttribute: () => 'src',
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return seeks[seeks.length - 1] || 0; },
    };
    store.__setClip({ blob: new Blob(['first']), mimeType: 'audio/mp4',
        startSeconds: 0, endSeconds: 180, trackStartSeconds: 0 });
    await vm.playFrom(30, { autoplay: false });
    vm.onLoadedMetadata();
    assert.equal(vm.segmentIndex, 0);

    // A tap far into the evening, on a connection that takes its time.
    let release;
    store.__setClipFactory(() => new Promise(resolve => {
        release = () => resolve({ blob: new Blob(['second']), mimeType: 'audio/mp4',
            startSeconds: 360, endSeconds: 540, trackStartSeconds: 0 });
    }));
    const slow = vm.playFrom(400, { autoplay: false });
    await settle();

    // The user changes their mind and goes back to something already loaded.
    store.__setClipFactory(null);
    await vm.playFrom(30, { autoplay: false });
    assert.equal(seeks[seeks.length - 1], 30);

    release();
    await slow;
    assert.equal(vm.segmentIndex, 0, 'the abandoned load never replaced the source');
    assert.equal(seeks[seeks.length - 1], 30, 'nor moved the position');
});

console.log('\nSessionAudioPlayer — what the timeline claims');

await test('a tune block ends where its last matching window did', async () => {
    // audioSeconds is stamped when the analysed window is READ, i.e. at its
    // end — so a cluster's audio finishes at its last stamp. The block used to
    // be drawn a whole window past that, painting the tune over ten seconds of
    // recording the detector never looked at, and the "now playing" label
    // under it kept naming the tune for those ten seconds too.
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 200, mimeType: 'audio/mp4',
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 200 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 200 }],
    });
    vm.detections = [
        { id: 'a', tuneId: 1, title: 'The Kesh', audioStartSeconds: 30,
            audioAnchorSeconds: 25, audioEndSeconds: 60 },
    ];
    const [block] = vm.blocks;
    // 25 s → 60 s of 200 s.
    assert.equal(block.style.left, '12.5%');
    assert.equal(block.style.width, '17.5%');

    vm.currentSeconds = 59;
    assert.equal(vm.nowPlayingLabel, 'The Kesh');
    vm.currentSeconds = 61;
    assert.notEqual(vm.nowPlayingLabel, 'The Kesh');
    // And the block reaches back into the window the match came from, rather
    // than starting where that window ended.
    vm.currentSeconds = 26;
    assert.equal(vm.nowPlayingLabel, 'The Kesh');
});

await test('a row matched in a single window still has somewhere to tap', async () => {
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 200, mimeType: 'audio/mp4',
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 200 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 200 }],
    });
    vm.detections = [
        { id: 'a', tuneId: 1, title: 'A reel', audioStartSeconds: 40,
            audioAnchorSeconds: 35, audioEndSeconds: 40 },
    ];
    const [block] = vm.blocks;
    assert.equal(block.style.left, '17.5%');
    assert.equal(parseFloat(block.style.width) > 0, true);
    vm.currentSeconds = 38;
    assert.equal(vm.nowPlayingLabel, 'A reel');
});

await test('the timeline can be driven from the keyboard', async () => {
    // It was a click-only div: no keyboard seeking, nothing for a screen
    // reader, and no way to land on a given second of a three-hour evening
    // where one phone pixel is about twenty of them.
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 600, mimeType: 'audio/mp4',
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 600 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 600 }],
    });
    vm.currentSeconds = 300;
    const prevented = [];
    const press = (key, shiftKey = false) => vm.onStripKey({
        key, shiftKey, preventDefault: () => prevented.push(key),
    });

    press('ArrowRight');
    assert.deepEqual(vm.playRequests, [315]);
    vm.currentSeconds = 300;
    press('ArrowLeft');
    assert.deepEqual(vm.playRequests, [315, 285]);
    vm.currentSeconds = 300;
    press('ArrowRight', true);
    assert.deepEqual(vm.playRequests, [315, 285, 360], 'shift covers ground');
    vm.currentSeconds = 300;
    press('Home');
    press('End');
    assert.deepEqual(vm.playRequests, [315, 285, 360, 0, 600]);
    assert.equal(prevented.length, 5);

    // A key it does not act on is left entirely alone — swallowing everything
    // would take Tab off the control the user just focused.
    press('Tab');
    assert.equal(prevented.length, 5);
    assert.equal(vm.playRequests.length, 5);
});

await test('a seek never runs off either end of the recording', async () => {
    const vm = await mountPlayer({
        sessionId: 's1', totalSeconds: 600, mimeType: 'audio/mp4',
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: 600 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 600 }],
    });
    vm.currentSeconds = 5;
    vm.seekBy(-15);
    vm.currentSeconds = 595;
    vm.seekBy(15);
    assert.deepEqual(vm.playRequests, [0, 600]);
});

// What the tune list reads; the label is for the mini player and has its own case.
const transport = ({ playing, detectionId }) => ({ playing, detectionId });

await test('running out of recording is reported as ended; pausing and seeking are not', async () => {
    const vm = await mountPlayer({
        totalSeconds: 10, tracks: [{ index: 0, startSeconds: 0 }],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 10 }],
    });
    vm.segmentIndex = 0;
    vm._clipEndSeconds = 10;
    vm.playing = true;
    vm.onPause();
    assert.equal(vm.playbackState.ended, false);
    await vm.onEnded();
    assert.equal(vm.playbackState.ended, true);
    assert.equal(vm.playbackState.playing, false);
    await vm.__realPlayFrom(2, { autoplay: false });
    assert.equal(vm.playbackState.ended, false);
});

await test('playbackState names the tune under the playhead, follows it into the next, and never leaves playback unstoppable', async () => {
    // The tune list turns that row's ▶ into ⏸ from this. Playback carries on
    // past the end of a tune, so the state must move to the next row rather
    // than stay on the one that was tapped.
    const vm = await mountPlayer({ segments: [{ index: 0, startSeconds: 0, durationSeconds: 600 }] });
    vm.detections = [
        { id: 'a', title: 'A', audioStartSeconds: 20, audioAnchorSeconds: 15, audioEndSeconds: 100 },
        { id: 'b', title: 'B', audioStartSeconds: 130, audioAnchorSeconds: 125, audioEndSeconds: 200 },
    ];
    vm.playing = true;
    vm.currentSeconds = 50;
    assert.deepEqual(transport(vm.playbackState), { playing: true, detectionId: 'a' });
    assert.equal(vm.playbackState.label, 'A', 'the mini player on other pages names the tune');
    vm.currentSeconds = 150;
    assert.deepEqual(transport(vm.playbackState), { playing: true, detectionId: 'b' });
    // Between tunes the one that last started keeps the transport, or the
    // audio there could not be stopped from the list at all.
    vm.currentSeconds = 110;
    assert.deepEqual(transport(vm.playbackState), { playing: true, detectionId: 'a' });
    assert.equal(vm.nowPlayingLabel, 'Playing');   // but it is not claimed as playing
    // Before the first tune, the first tune's row is the one to stop from.
    vm.currentSeconds = 5;
    assert.deepEqual(transport(vm.playbackState), { playing: true, detectionId: 'a' });
    vm.currentSeconds = 300;   // after the last
    assert.deepEqual(transport(vm.playbackState), { playing: true, detectionId: 'b' });
    vm.playing = false;
    vm.currentSeconds = 150;
    assert.deepEqual(transport(vm.playbackState), { playing: false, detectionId: 'b' });
});

console.log('\nSessionAudioPlayer — playback speed');

// An element that behaves as the spec says on load(): playbackRate goes back
// to defaultPlaybackRate. A fake that simply keeps whatever was assigned would
// pass against a player that forgets the speed at every segment boundary.
function rateElement({ refuseRate = null } = {}) {
    let rate = 1;
    return {
        defaultPlaybackRate: 1,
        preservesPitch: false,
        get playbackRate() { return rate; },
        set playbackRate(value) {
            if (refuseRate !== null && value === refuseRate) {
                const e = new Error('The operation is not supported.');
                e.name = 'NotSupportedError';
                throw e;
            }
            rate = value;
        },
        load() { rate = this.defaultPlaybackRate; },
        play() { return Promise.resolve(); },
        seekable: { length: 0 },
        duration: 600,
        set currentTime(v) {},
        get currentTime() { return 0; },
    };
}

await test('a chosen speed is applied with pitch preserved', async () => {
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement();
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.6);
    assert.equal(vm.playbackRate, 0.6);
    assert.equal(audio.playbackRate, 0.6);
    assert.equal(audio.preservesPitch, true, 'a slower tune must not also be a lower one');
    assert.equal(vm.speedPercent, 60);
});

await test('the speed survives a segment change', async () => {
    // load() is what a segment change does, every three minutes.
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement();
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.5);
    audio.load();
    assert.equal(audio.playbackRate, 0.5, 'defaultPlaybackRate carries it across load()');
    vm.pendingSeekSeconds = null;
    vm.onLoadedMetadata();
    assert.equal(audio.playbackRate, 0.5);
});

await test('play re-applies the speed even if the element lost it', async () => {
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement();
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.75);
    audio.defaultPlaybackRate = 1;       // an engine that resets both
    audio.load();
    vm._play();
    assert.equal(audio.playbackRate, 0.75);
});

await test('the speed is clamped to the offered range and snapped to its steps', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.$refs.audio = rateElement();
    vm.setPlaybackRate(0.1);
    assert.equal(vm.playbackRate, 0.4);
    vm.setPlaybackRate(3);
    assert.equal(vm.playbackRate, 1.3);
    vm.setPlaybackRate(0.72);
    assert.equal(vm.playbackRate, 0.7, 'no 0.7000000000000001');
    vm.setPlaybackRate('nonsense');
    assert.equal(vm.playbackRate, 0.7, 'garbage leaves the speed alone');
});

await test('a speed the engine refuses resets to normal and says so', async () => {
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement({ refuseRate: 0.4 });
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.4);
    assert.equal(vm.playbackRate, 1, 'the slider must not claim a speed nothing is using');
    assert.equal(audio.playbackRate, 1);
    assert.match(vm.error, /cannot play at 40% speed/);
    // From 100% the bound value never changed, so only a remount moves the
    // thumb back. Checked in a real browser by e2e/playback-speed.mjs.
    assert.equal(vm.speedSliderKey, 1, 'the slider is remounted to show the real speed');
});

await test('a speed that works after a refused one takes the refusal message down', async () => {
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement({ refuseRate: 0.4 });
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.4);
    vm.setPlaybackRate(0.6);
    assert.equal(audio.playbackRate, 0.6);
    assert.equal(vm.error, '', 'a stale "cannot play at 40%" would contradict what is playing');
});

await test('a working speed never clears an unrelated playback error', async () => {
    const vm = await mountPlayer(GAPPY);
    const audio = rateElement({ refuseRate: 0.4 });
    vm.$refs.audio = audio;
    vm.setPlaybackRate(0.4);
    vm.error = 'Could not play: format not supported';   // arrived since
    vm.setPlaybackRate(0.6);
    assert.equal(vm.error, 'Could not play: format not supported');
    vm.setPlaybackRate(0.8);
    assert.equal(vm.error, 'Could not play: format not supported');
});

await test('choosing a speed before anything is loaded is kept for the first play', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.setPlaybackRate(0.55);            // no element yet
    const audio = rateElement();
    vm.$refs.audio = audio;
    vm._play();
    assert.equal(audio.playbackRate, 0.55);
});

await rm(tmpDir, { recursive: true, force: true });

await test('export requests complete audio and reports a read failure instead of sharing a prefix', async () => {
    const vm = await mountPlayer(GAPPY);
    let requestedComplete = false;
    store.__setClipFactory(async (id, from, to, manifest, options) => {
        requestedComplete = options?.requireComplete === true;
        throw new Error('Some audio is missing or unreadable');
    });
    await vm.exportTrack({ index: 0, startSeconds: 0, endSeconds: 180 });
    assert.equal(requestedComplete, true);
    assert.match(vm.error, /Could not export.*missing or unreadable/);
    assert.equal(vm.exportingIndex, null);
    store.__setClipFactory(null);
});

function withNavigator(nav, fn) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
    return Promise.resolve().then(fn).finally(() => {
        if (saved) Object.defineProperty(globalThis, 'navigator', saved);
        else delete globalThis.navigator;
    });
}

function fakeShareNavigator({ active, refuse }) {
    const shared = [];
    return {
        shared,
        userActivation: { get isActive() { return active(); } },
        canShare: () => true,
        share: async (data) => {
            if (refuse && refuse()) {
                const e = new Error("Must be handling a user gesture to perform a share request.");
                e.name = 'NotAllowedError';
                throw e;
            }
            shared.push(data);
        },
    };
}

const EXPORT_TRACK = { index: 0, startSeconds: 0, endSeconds: 180 };
const clipOf = () => async () => ({ blob: new Blob(['x']), mimeType: 'audio/mp4' });

await test('an export whose gesture lapsed while building is kept for a fresh tap, not failed', async () => {
    const vm = await mountPlayer(GAPPY);
    store.__setClipFactory(clipOf());
    let active = true;
    const nav = fakeShareNavigator({ active: () => active });
    await withNavigator(nav, async () => {
        const pending = vm.exportTrack(EXPORT_TRACK);
        active = false; // the clip took longer than the tap's activation
        await pending;
        assert.equal(vm.error, '');
        assert.equal(nav.shared.length, 0, 'must not call share() without activation');
        assert.ok(vm.readyExport, 'the built file is kept');
        active = true; // the user taps Share
        await vm.shareReadyExport();
        assert.equal(nav.shared.length, 1);
        assert.match(nav.shared[0].files[0].name, /\.m4a$|\.mp4$/);
        assert.equal(vm.readyExport, null);
    });
    store.__setClipFactory(null);
});

await test('a share refused for want of a gesture offers the file again rather than reporting an error', async () => {
    const vm = await mountPlayer(GAPPY);
    store.__setClipFactory(clipOf());
    // No userActivation API (older browsers): only the rejection tells us.
    const nav = fakeShareNavigator({ active: () => true, refuse: () => true });
    delete nav.userActivation;
    await withNavigator(nav, async () => {
        await vm.exportTrack(EXPORT_TRACK);
        assert.equal(vm.error, '');
        assert.ok(vm.readyExport);
        assert.equal(vm.exportingIndex, null);
    });
    store.__setClipFactory(null);
});


console.log('\nSessionAudioPlayer — whole-session export');

const SPLIT = {
    totalSeconds: 300, bitsPerSecond: 64000,
    segments: [
        { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 60, bytes: 10 },
        { index: 1, trackIndex: 1, startSeconds: 200, durationSeconds: 60, bytes: 10 },
    ],
    tracks: [
        { index: 0, startSeconds: 0, durationSeconds: 60 },
        { index: 1, startSeconds: 200, durationSeconds: 60 },
    ],
};

await test('a recording converted under the player carries on from where it was', async () => {
    const converted = { ...GAPPY, mimeType: 'audio/mpeg', segments: [{ index: 7, trackIndex: 0, startSeconds: 0, durationSeconds: 540 }] };
    for (const playing of [true, false]) {
        const vm = await mountPlayer(GAPPY);
        const asked = [];
        vm.playFrom = async (seconds, options) => { asked.push([seconds, options.autoplay, vm.manifest.segments[0].index]); };
        vm.currentSeconds = 100;
        vm.playing = playing;
        vm.loop = { detectionId: 'a' };
        store.__setManifest(converted);
        await vm.reloadInPlace();
        assert.deepEqual(asked, [[100, playing, 7]], 'with the new pieces');
        assert.deepEqual(vm.loop, { detectionId: 'a' });
    }
    // Never played: nothing to go back to.
    const vm = await mountPlayer(GAPPY);
    vm.playFrom = async () => { throw new Error('should not play'); };
    await vm.reloadInPlace();
});

await test('a seek that found the recording replaced goes where it was going', async () => {
    const vm = await mountPlayer(GAPPY);
    const asked = [];
    vm.currentSeconds = 10;
    vm.playFrom = async (seconds, options) => { asked.push([seconds, options.autoplay]); };
    vm._loadSegment = () => vm.reloadInPlace();
    await vm.__realPlayFrom(400);
    assert.deepEqual(asked, [[400, true]]);
    assert.equal(vm._loadingFor, null);
});

async function mountSplit() {
    const vm = await mountPlayer(SPLIT);
    store.__setTracks([
        { index: 0, startSeconds: 0, endSeconds: 60, durationSeconds: 60 },
        { index: 1, startSeconds: 200, endSeconds: 260, durationSeconds: 60 },
    ]);
    sessionExport.__exports.length = 0;
    return vm;
}

await test('a split recording offers one MP3 of the whole session, sized without the gaps', async () => {
    const vm = await mountSplit();
    assert.equal(vm.canExportWhole, true);
    assert.equal(vm.exportedSeconds, 120);
});

await test('an imported file keeps its native export only', async () => {
    const vm = await mountPlayer({ ...SPLIT, tracks: [{ index: 0, startSeconds: 0, durationSeconds: 60, wholeFile: true }] });
    store.__setTracks([{ index: 0, startSeconds: 0, endSeconds: 60, durationSeconds: 60, wholeFile: true }]);
    assert.equal(vm.canExportWhole, false);
});

await test('the finished MP3 waits on the ready card: no gesture survives minutes of encoding', async () => {
    const vm = await mountSplit();
    sessionExport.__setExportImpl(async (id, manifest, { onProgress }) => {
        onProgress(60, 120);
        assert.deepEqual(vm.wholeExport, { done: 60, total: 120 });
        assert.equal(vm.wholeExportPercent, 50);
        return { file: new File(['mp3'], 'folkfriend-session-s1.mp3', { type: 'audio/mpeg' }) };
    });
    await withNavigator({ canShare: () => true, share: async () => { throw new Error('must not share'); } }, async () => {
        await vm.exportWholeSession();
    });
    assert.equal(sessionExport.__exports[0].sessionId, 's1');
    assert.equal(sessionExport.__exports[0].manifest, SPLIT);
    assert.equal(vm.wholeExport, null);
    assert.equal(vm.error, '');
    assert.equal(vm.readyExport.name, 'folkfriend-session-s1.mp3');
    assert.equal(vm.readyExport.canShare, true);
});

await test('Cancel stops the export and a late result is not offered', async () => {
    const vm = await mountSplit();
    let release;
    sessionExport.__setExportImpl((id, manifest, { isCancelled }) => new Promise(resolve => {
        release = () => resolve({ cancelledSeen: isCancelled(), file: new File(['x'], 'late.mp3') });
    }));
    const run = vm.exportWholeSession();
    assert.ok(vm.wholeExport);
    vm.cancelWholeExport();
    assert.equal(vm.wholeExport, null);
    assert.equal(sessionExport.__exports[0].options.isCancelled(), true);
    release();
    await run;
    assert.equal(vm.readyExport, null);
    assert.equal(vm.error, '');
});

await test('a failed export says so and opens the separate parts as the way out', async () => {
    const vm = await mountSplit();
    sessionExport.__setExportImpl(async () => { throw new Error('part 2 could not be decoded: nope'); });
    await vm.exportWholeSession();
    assert.match(vm.error, /Could not export the session: part 2 could not be decoded/);
    assert.equal(vm.showPartExports, true);
    assert.equal(vm.wholeExport, null);
});

await test('a cancellation is not reported as an error', async () => {
    const vm = await mountSplit();
    sessionExport.__setExportImpl(async () => { throw new sessionExport.ExportCancelled(); });
    await vm.exportWholeSession();
    assert.equal(vm.error, '');
});

await test('switching session cancels an export in flight', async () => {
    const vm = await mountSplit();
    sessionExport.__setExportImpl(() => new Promise(() => {}));
    vm.exportWholeSession();
    vm.cancelWholeExport();   // what reload() and beforeDestroy() call
    assert.equal(sessionExport.__exports[0].options.isCancelled(), true);
});

console.log('\nSessionAudioPlayer — the recording check');

await test('Check recording opens the dialog with a verdict and a copyable report', async () => {
    const vm = await mountPlayer({ totalSeconds: 180, segments: [], tracks: [] });
    vm.$refs.audio = { canPlayType: t => (t === 'audio/mp4' ? 'maybe' : '') };
    store.__setReport({
        sessionId: 's1', checkedAt: 0,
        manifest: { state: 'ok', mimeType: 'audio/mp4', totalSeconds: 180, bytes: 1000 },
        tracks: [],
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180,
            expectedBytes: 1000, stored: 'blob', size: 1000, readableBytes: 0,
            error: 'NotReadableError', shape: '', inCloud: true }],
        cloud: { configured: true, state: 'ok', listed: 1 },
        storage: null,
    });
    await vm.runCheck();
    assert.equal(vm.checkOpen, true);
    assert.equal(vm.checking, false);
    assert.equal(vm.checkSummary.level, 'warning');
    assert.deepEqual(vm.checkProgress, { done: 2, total: 2 });
    assert.match(vm.checkText, /App 9\.9\.9-test/);
    assert.match(vm.checkText, /Can play: audio\/mp4 maybe, audio\/webm no/);
    assert.match(vm.checkText, /FAILS at 0 kB \(NotReadableError\)/);
});

await test('a check that throws says the CHECK failed, not the recording', async () => {
    const vm = await mountPlayer({ totalSeconds: 180, segments: [], tracks: [] });
    store.__setReport(null);
    await vm.runCheck();
    assert.equal(vm.checking, false);
    assert.ok(vm.checkError, 'an error is shown');
    assert.equal(vm.checkSummary, null);
});

console.log('\nSessionAudioPlayer — where the element puts a clip');

// Reported from an iPhone: tunes near a part's start play, later ones run the
// clock in silence. The data had downloaded and read perfectly. Seeking by the
// TRACK's timeline into a clip the browser has rebased to zero lands past the
// end of the audio, and that looks exactly like this.
function fakeElement({ duration, buffered = null }) {
    const seeks = [];
    return {
        seeks,
        seekable: { length: 1, start: () => 0, end: () => duration },
        buffered: buffered
            ? { length: 1, start: () => buffered[0], end: () => buffered[1] }
            : { length: 0 },
        duration,
        load() {},
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return seeks[seeks.length - 1] || 0; },
    };
}
const LATE_CLIP = {
    blob: new Blob(['audio']), mimeType: 'audio/mp4',
    startSeconds: 1800, endSeconds: 1980, trackStartSeconds: 600,
};
const LATE_SEGMENT = { index: 9, trackIndex: 1, startSeconds: 1800, durationSeconds: 180 };

await test('a clip the browser rebased to zero is sought within itself', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.$refs.audio = fakeElement({ duration: 180 });     // the clip's own length
    store.__setClip(LATE_CLIP);
    await vm._loadSegment(LATE_SEGMENT, 1850, false);
    vm.onLoadedMetadata();
    assert.equal(vm.timelineMode, 'clip');
    assert.equal(vm.$refs.audio.seeks.at(-1), 50, '50 s into the clip, not 1250 s into the part');
    vm.$refs.audio.currentTime = 60;
    vm.onTimeUpdate();
    assert.equal(vm.currentSeconds, 1860, 'and the clock reads session time');
});

await test('buffered data from zero does NOT mean rebased (measured in Chromium)', async () => {
    // A real MediaRecorder MP4 clip 6 s into a part, in Chromium: duration
    // 7.25 — the part's reach — and buffered [0, 7.25]. Reading "buffered
    // starts at zero" as rebased would have broken every Chrome seek.
    const vm = await mountPlayer(GAPPY);
    vm.$refs.audio = fakeElement({ duration: 1380, buffered: [0, 1380] });
    store.__setClip(LATE_CLIP);
    await vm._loadSegment(LATE_SEGMENT, 1850, false);
    vm.onLoadedMetadata();
    assert.equal(vm.timelineMode, 'track');
    assert.equal(vm.$refs.audio.seeks.at(-1), 1250);
});

await test('with no evidence either way the track timeline is kept, and says it was assumed', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.$refs.audio = fakeElement({ duration: Infinity });
    store.__setClip(LATE_CLIP);
    await vm._loadSegment(LATE_SEGMENT, 1850, false);
    vm.onLoadedMetadata();
    assert.equal(vm.timelineMode, 'track (assumed)');
    assert.equal(vm.$refs.audio.seeks.at(-1), 1250);
});

await test('a clip on the track\'s own timeline is still sought by the track (Chromium)', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.$refs.audio = fakeElement({ duration: 1380, buffered: [1200, 1380] });
    store.__setClip(LATE_CLIP);
    await vm._loadSegment(LATE_SEGMENT, 1850, false);
    vm.onLoadedMetadata();
    assert.equal(vm.timelineMode, 'track');
    assert.equal(vm.$refs.audio.seeks.at(-1), 1250);
});

await test('an interrupted audio graph (iOS) is resumed on play, not left silent', async () => {
    resetAudioEnv();
    const vm = await mountPlayer(GAPPY);
    const ctx = new FakeAudioContext();
    ctx.state = 'interrupted';
    vm._audioCtx = ctx;
    vm._mixNode = new FakeGain();
    vm._resumeGraph();
    await settle();
    assert.equal(ctx.resumeCalls, 1);
    assert.equal(ctx.state, 'running');
    assert.equal(vm.channelRepairStalled, false);
});

await test('the check report carries the player\'s state', async () => {
    const vm = await mountPlayer(GAPPY);
    assert.match(vm.playbackDiagnostics()[0], /No clip loaded/);
    vm.$refs.audio = fakeElement({ duration: 180 });
    store.__setClip(LATE_CLIP);
    await vm._loadSegment(LATE_SEGMENT, 1850, false);
    vm.onLoadedMetadata();
    const text = vm.playbackDiagnostics().join('\n');
    assert.match(text, /timeline: clip, origin 1800\.0 s/);
    assert.match(text, /last seek: to 1850\.0 s → element 50\.0 s, landed at 50\.0 s/);
    assert.match(text, /audio graph: none/);
});

await test('the correction declares a PLAYBACK audio session before building its graph (iOS silent switch)', async () => {
    // Web Audio defaults to the "ambient" session on iOS, which the ring/silent
    // switch mutes; the plain element it replaces is not muted. Without this
    // the correction is silence with a running clock on a phone set to silent.
    const session = { type: 'auto' };
    let typeWhenContextBuilt = null;
    await withNavigator({ audioSession: session }, async () => {
        const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
        const Real = globalThis.window.AudioContext;
        globalThis.window.AudioContext = class extends Real {
            constructor() { super(); typeWhenContextBuilt = session.type; }
        };
        try { vm._play(); } finally { globalThis.window.AudioContext = Real; }
        assert.equal(vm.channelRepair, true);
        assert.equal(typeWhenContextBuilt, 'playback');
        session.type = 'ambient';   // something else reset it
        vm._resumeGraph();
        assert.equal(session.type, 'playback', 'and again on every play');
        assert.match(vm.playbackDiagnostics().join('\n'), /audio session: playback/);
    });
});

await test('turning the correction off replaces the element and never rebuilds the graph', async () => {
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    vm.$refs.audio.removeAttribute = () => {};
    vm._play();
    const ctx = audioEnv.contexts[0];
    assert.equal(audioEnv.sourceNodes, 1);
    vm.currentSeconds = 42;
    vm.playing = true;
    const key = vm.audioKey;
    await vm.setChannelRepairOff(true);
    assert.equal(ctx.state, 'closed');
    assert.equal(vm.audioKey, key + 1, 'a fresh <audio>: the old one is bound to the graph for good');
    assert.equal(vm.channelRepair, false);
    assert.deepEqual(vm.playRequests, [42], 'and playback carries on where it was');
    vm._play();
    assert.equal(audioEnv.sourceNodes, 1, 'no second graph');
    assert.equal(vm.channelRepair, false);

    await vm.setChannelRepairOff(false);
    vm._play();
    assert.equal(audioEnv.sourceNodes, 2, 'back on: the next play builds it again');
    assert.equal(vm.channelRepair, true);
});

console.log('\nSessionAudioPlayer — the lock screen\'s Now Playing card');

const CONTINUOUS = {
    sessionId: 's1', totalSeconds: 540, mimeType: 'audio/mp4',
    tracks: [{ index: 0, startSeconds: 0, durationSeconds: 540 }],
    segments: [
        { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 180 },
        { index: 1, trackIndex: 0, startSeconds: 180, durationSeconds: 180 },
        { index: 2, trackIndex: 0, startSeconds: 360, durationSeconds: 180 },
    ],
};
const SET = [
    { id: 'a', title: 'The Kesh', audioStartSeconds: 25, audioAnchorSeconds: 20, audioEndSeconds: 120 },
    { id: 'b', title: 'Morning Dew', audioStartSeconds: 145, audioAnchorSeconds: 140, audioEndSeconds: 260 },
    { id: 'c', title: 'Silver Spear', audioStartSeconds: 305, audioAnchorSeconds: 300, audioEndSeconds: 400 },
];

function fakeNavigator() {
    const handlers = {};
    const positions = [];
    return {
        handlers, positions,
        mediaSession: {
            metadata: null, playbackState: 'none',
            setActionHandler(action, fn) { handlers[action] = fn; },
            setPositionState(state) { positions.push(state); },
        },
    };
}

async function withMediaSession(fn) {
    const nav = fakeNavigator();
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
    globalThis.MediaMetadata = class { constructor(init) { Object.assign(this, init); } };
    try { await fn(nav); } finally {
        if (saved) Object.defineProperty(globalThis, 'navigator', saved);
        else delete globalThis.navigator;
        delete globalThis.MediaMetadata;
    }
}

await test('the card is titled with the tune under the playhead, on the session timeline', async () => {
    await withMediaSession(async (nav) => {
        const vm = await mountPlayer(CONTINUOUS);
        vm.detections = SET;
        vm.sessionName = 'Thu 24 Sep · The Cobblestone';
        vm.currentSeconds = 150;
        vm.playing = true;
        vm._mediaSessionActive = true;
        vm._syncMediaSession();
        assert.equal(nav.mediaSession.metadata.title, 'Morning Dew');
        assert.equal(nav.mediaSession.metadata.album, 'Thu 24 Sep · The Cobblestone');
        assert.equal(nav.mediaSession.playbackState, 'playing');
        assert.deepEqual(nav.positions.at(-1), { duration: 540, position: 150, playbackRate: 1 },
            'the whole evening, not the loaded three-minute clip');
    });
});

await test('next and previous move between recognised tunes', async () => {
    await withMediaSession(async (nav) => {
        const vm = await mountPlayer(CONTINUOUS);
        vm.detections = SET;
        vm.currentSeconds = 150;  // 10 s into Morning Dew
        vm._syncMediaSession();
        await nav.handlers.nexttrack();
        await nav.handlers.previoustrack();
        vm.currentSeconds = 142;  // just started Morning Dew
        await nav.handlers.previoustrack();
        assert.deepEqual(vm.playRequests, [300, 140, 20],
            'next → Silver Spear; previous well into a tune restarts it; near its start goes back one');
    });
});

await test('no next tune after the last one', async () => {
    await withMediaSession(async (nav) => {
        const vm = await mountPlayer(CONTINUOUS);
        vm.detections = SET;
        vm.currentSeconds = 350;
        vm._syncMediaSession();
        await nav.handlers.nexttrack();
        assert.deepEqual(vm.playRequests, []);
    });
});


// trackRanges() is faked, so a test that needs the player to see a manifest's
// tracks says so.
function __setTracksFor(manifest) {
    store.__setTracks(manifest.tracks.map(t => ({
        index: t.index, startSeconds: t.startSeconds, endSeconds: t.startSeconds + t.durationSeconds,
        durationSeconds: t.durationSeconds, wholeFile: !!t.wholeFile,
    })));
}

console.log('\nimported recordings play whole');

// An imported file: one whole-file track stored as three pieces, which is how
// sessionAudioStore.importAudioFile() lays it out. buildClip() hands back the
// entire file for a moment in any of them.
const IMPORTED = {
    sessionId: 's1', mimeType: 'audio/mp4', totalSeconds: 600,
    tracks: [{ index: 0, startSeconds: 0, durationSeconds: 600, wholeFile: true, mimeType: 'audio/mp4' }],
    segments: [
        { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 200, bytes: 4 },
        { index: 1, trackIndex: 0, startSeconds: 200, durationSeconds: 200, bytes: 4 },
        { index: 2, trackIndex: 0, startSeconds: 400, durationSeconds: 200, bytes: 4 },
    ],
};

function wholeFileElement(seeks) {
    return {
        seekable: { length: 1, start: () => 0, end: () => 600 },
        duration: 600,
        load() {},
        play: () => Promise.resolve(),
        pause() {},
        set currentTime(v) { seeks.push(v); },
        get currentTime() { return seeks[seeks.length - 1] || 0; },
    };
}

await test('a seek into another piece of a loaded whole file does not load it again', async () => {
    // Each piece names the same clip, so reloading on a piece change re-reads
    // the entire file — hundreds of megabytes — for every tap on the timeline.
    const vm = await mountPlayer(IMPORTED);
    __setTracksFor(IMPORTED);
    vm.playFrom = vm.__realPlayFrom;
    const seeks = [];
    vm.$refs.audio = wholeFileElement(seeks);
    store.__clipCalls.length = 0;
    store.__setClip({ blob: new Blob(['ID3!']), mimeType: 'audio/mpeg', startSeconds: 0, endSeconds: 600,
        trackIndex: 0, trackStartSeconds: 0 });

    await vm.playFrom(30, { autoplay: false });
    vm.onLoadedMetadata();
    assert.equal(store.__clipCalls.length, 1);
    assert.equal(seeks[seeks.length - 1], 30);

    await vm.playFrom(500, { autoplay: false });
    assert.equal(store.__clipCalls.length, 1, 'still the one clip');
    assert.equal(seeks[seeks.length - 1], 500, 'sought inside it, on the file\'s own timeline');
});

await test('the end of a whole file is the end, not a cue to replay its next piece', async () => {
    const vm = await mountPlayer(IMPORTED);
    __setTracksFor(IMPORTED);
    vm.playFrom = vm.__realPlayFrom;
    vm.$refs.audio = wholeFileElement([]);
    store.__setClip({ blob: new Blob(['ID3!']), mimeType: 'audio/mpeg', startSeconds: 0, endSeconds: 600,
        trackIndex: 0, trackStartSeconds: 0 });
    await vm.playFrom(10, { autoplay: false });
    store.__clipCalls.length = 0;
    vm.playing = true;

    await vm.onEnded();
    assert.equal(store.__clipCalls.length, 0, 'nothing reloaded');
    assert.equal(vm.playing, false);
});

await test('an imported MP3 loads the piece a tune is in, and seeks inside that piece', async () => {
    // Each piece is its own playable clip, so moving to another piece loads
    // it — 4 MB, rather than the whole recording — and the seek is measured
    // from the piece's start, because that is where the element's zero is.
    const MP3 = {
        ...IMPORTED, mimeType: 'audio/mpeg',
        tracks: [{ ...IMPORTED.tracks[0], mimeType: 'audio/mpeg' }],
    };
    const vm = await mountPlayer(MP3);
    __setTracksFor(MP3);
    vm.playFrom = vm.__realPlayFrom;
    const seeks = [];
    vm.$refs.audio = wholeFileElement(seeks);
    vm.$refs.audio.duration = 200;
    vm.$refs.audio.seekable = { length: 1, start: () => 0, end: () => 200 };
    store.__clipCalls.length = 0;
    store.__setClipFactory((id, from, to) => ({
        blob: new Blob(['frames']), mimeType: 'audio/mpeg',
        startSeconds: from, endSeconds: to, trackIndex: 0, trackStartSeconds: from,
    }));

    await vm.playFrom(30, { autoplay: false });
    vm.onLoadedMetadata();
    assert.equal(seeks[seeks.length - 1], 30);

    await vm.playFrom(450, { autoplay: false });
    assert.equal(store.__clipCalls.length, 2, 'the third piece is loaded on its own');
    assert.deepEqual(store.__clipCalls[1].slice(1), [400, 600]);
    vm.onLoadedMetadata();
    assert.equal(seeks[seeks.length - 1], 50, '450 s is 50 s into the piece that starts at 400');
});

await test('an imported file is never decoded whole for the channel probe', async () => {
    const vm = await mountPlayer(IMPORTED);
    __setTracksFor(IMPORTED);
    store.__clipCalls.length = 0;
    await vm._probeChannels(0);
    assert.equal(store.__clipCalls.length, 0);
});

console.log('\nlooping a tune');

// A playing element at a given session second, as onTimeUpdate reads it.
function atSecond(vm, seconds) {
    vm.$refs.audio = { currentTime: seconds, pause() { vm.playing = false; } };
    vm.segmentIndex = 0;
    vm.clipOriginSeconds = 0;
    vm.driftRatio = 1;
    vm.onTimeUpdate();
}

await test('loop goes back to the tune\'s start when playback reaches its end', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.playing = true;
    vm.currentSeconds = 150;   // in Morning Dew
    vm.toggleLoop();
    assert.equal(vm.loop.detectionId, 'b');
    assert.deepEqual([vm.loop.from, vm.loop.to], [140, 260], 'anchor to last window, as the strip draws it');
    assert.deepEqual(vm.playRequests, [], 'switching it on inside the tune does not move the playhead');
    atSecond(vm, 200);
    assert.deepEqual(vm.playRequests, []);
    atSecond(vm, 260.2);
    atSecond(vm, 260.4);   // the old clip is still playing while the jump lands
    assert.deepEqual(vm.playRequests, [140], 'one jump, not one per timeupdate');
    await Promise.resolve(); await Promise.resolve();
    atSecond(vm, 261);
    assert.deepEqual(vm.playRequests, [140, 140], 'and round again next time');
});

await test('a paused player is never pulled back by the loop', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.currentSeconds = 150;
    vm.toggleLoop();
    vm.playing = false;
    atSecond(vm, 265);
    assert.deepEqual(vm.playRequests, []);
});

await test('between tunes the loop is the one that last started, and starts from it', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.currentSeconds = 130;   // after The Kesh, before Morning Dew
    vm.toggleLoop();
    assert.equal(vm.loop.detectionId, 'a');
    assert.deepEqual(vm.playRequests, [20]);
});

await test('switching the loop off stops it', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.playing = true;
    vm.currentSeconds = 150;
    vm.toggleLoop();
    vm.toggleLoop();
    assert.equal(vm.loop, null);
    atSecond(vm, 265);
    assert.deepEqual(vm.playRequests, []);
});

await test('a ▶ on another tune moves the loop to it', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.currentSeconds = 150;
    vm.toggleLoop();
    await vm.playTune(SET[2]);
    assert.equal(vm.loop.detectionId, 'c');
    assert.deepEqual(vm.playRequests, [300]);
});

await test('a seek out of the loop follows to the tune there, or ends the loop between tunes', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.currentSeconds = 150;
    vm.toggleLoop();
    await vm.__realPlayFrom(200, { autoplay: false });
    assert.equal(vm.loop.detectionId, 'b', 'a seek inside the tune keeps its loop');
    await vm.__realPlayFrom(350, { autoplay: false });
    assert.equal(vm.loop.detectionId, 'c');
    await vm.__realPlayFrom(450, { autoplay: false });
    assert.equal(vm.loop, null, 'no tune there, nothing to loop');
});

await test('a loop never runs into a hole, and goes round at the end of what was recorded', async () => {
    const vm = await mountPlayer(GAPPY);
    // Heard up to 200 s, but everything after 180 s was lost.
    vm.detections = [{ id: 'x', title: 'X', audioStartSeconds: 100, audioAnchorSeconds: 95, audioEndSeconds: 200 }];
    vm.currentSeconds = 120;
    vm.toggleLoop();
    assert.deepEqual([vm.loop.from, vm.loop.to], [95, 180]);
    // The segment ends before any timeupdate reaches 180 s.
    vm.segmentIndex = 0;
    vm._clipEndSeconds = 180;
    await vm.onEnded();
    assert.deepEqual(vm.playRequests, [95], 'back to the start, not on into the next stretch');
});

await test('a few marked bars loop, and a seek around them keeps them', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm.playing = true;
    vm.currentSeconds = 150;
    assert.ok(vm.loopTune('b', { from: 160, to: 164 }));
    atSecond(vm, 164.1);
    assert.deepEqual(vm.playRequests, [160]);
    await Promise.resolve(); await Promise.resolve();
    // Listening on past the end, to mark a later one: no jump until the stretch ends.
    await vm.__realPlayFrom(200, { autoplay: false });
    assert.equal(vm.loop.to, 164);
    atSecond(vm, 210);
    assert.deepEqual(vm.playRequests, [160]);
    atSecond(vm, vm.loop.within.to + 0.1);
    assert.deepEqual(vm.playRequests, [160, 160]);
    await Promise.resolve(); await Promise.resolve();
    // Out of the tune altogether is somewhere else, as for any loop.
    await vm.__realPlayFrom(vm.loop.within.to + 30, { autoplay: false });
    assert.ok(!vm.loop || vm.loop.detectionId !== 'b');
    assert.equal(vm.loopTune('b', { from: 160, to: 160.4 }), false, 'too short to hear');
});

await test('the stretch around a tune never reaches into a hole', async () => {
    const vm = await mountPlayer(GAPPY);
    vm.detections = [{ id: 'x', title: 'X', audioStartSeconds: 100, audioAnchorSeconds: 95, audioEndSeconds: 200 }];
    const range = vm.recordedRanges.find(r => r.to === 180);
    assert.deepEqual(vm.stretchAround(vm.detections[0]), { from: Math.max(range.from, 80), to: 180 });
});

console.log('\nSessionAudioPlayer — volume and normalize');

// A player with a clip loaded and nothing wrong with its channels.
async function mountLevel({ withMeter = true } = {}) {
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    // AFTER mountProbed, which resets the environment — the same trap as
    // remixToContext above.
    audioEnv.withMeter = withMeter;
    return vm;
}

await test('at 100% with normalize off nothing is routed through Web Audio', async () => {
    const vm = await mountLevel();
    vm._play();
    assert.equal(audioEnv.contexts.length, 0, 'the element plays straight, as before');
    assert.equal(vm.audioGraphBuilt, false);
});

await test('a volume above 100% is a gain stage behind the correction, reaching the speakers through a limiter', async () => {
    const vm = await mountLevel();
    vm.setVolume(1.8);
    const ctx = audioEnv.contexts[0];
    assert.ok(ctx, 'the slider is a gesture, so it builds the graph');
    const [mix, level] = ctx.gains;
    assert.equal(mix.gain.value, 1, 'no correction on a healthy recording');
    assert.equal(level.gain.value, 1.8);
    assert.equal(mix.connectedTo, ctx.analyser, 'measured after the correction');
    assert.equal(ctx.analyser.connectedTo, level, 'and before the level stage');
    assert.equal(level.connectedTo, ctx.limiter);
    assert.equal(ctx.limiter.connectedTo, ctx.destination);
    assert.equal(vm.audioGraphBuilt, true);
});

await test('volume is not audio.volume, which iOS ignores and which stops at 1', async () => {
    const vm = await mountLevel();
    vm.$refs.audio.volume = 1;
    vm.setVolume(0.3);
    assert.equal(vm.$refs.audio.volume, 1);
    assert.equal(audioEnv.contexts[0].gains[1].gain.value, 0.3);
});

await test('volume is clamped to 0–200% and snapped to its steps', async () => {
    const vm = await mountLevel();
    vm.setVolume(5);
    assert.equal(vm.volume, 2);
    vm.setVolume(-1);
    assert.equal(vm.volume, 0);
    vm.setVolume(1.23);
    assert.equal(vm.volume, 1.25);
    vm.setVolume('loud');
    assert.equal(vm.volume, 1.25, 'garbage leaves it alone');
    assert.equal(vm.volumePercent, 125);
});

await test('the volume and the one-channel correction do not overwrite each other', async () => {
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    audioEnv.withMeter = true;
    vm.setVolume(1.5);
    const [mix, level] = audioEnv.contexts[0].gains;
    assert.equal(mix.gain.value, 2, 'the downmix keeps its own gain');
    assert.equal(level.gain.value, 1.5);
    vm.setVolume(1);
    assert.equal(mix.gain.value, 2);
    assert.equal(level.gain.value, 1);
});

await test('normalize lifts a quiet recording toward the target, and volume multiplies it', async () => {
    const vm = await mountLevel();
    vm.setNormalize(true);
    const ctx = audioEnv.contexts[0];
    const level = ctx.gains[1];
    assert.equal(level.gain.value, 1, 'nothing measured yet, so no guess');
    ctx.analyser.rms = 0.025;          // −32 dBFS: a phone at the far end of the table
    vm._sampleLevel(0.1);
    assert.ok(Math.abs(level.gain.value - 4) < 1e-6, `×4 to reach −20 dBFS, got ${level.gain.value}`);
    vm.setVolume(1.5);
    assert.ok(Math.abs(level.gain.value - 6) < 1e-6);
    vm.setNormalize(false);
    assert.equal(level.gain.value, 1.5, 'off leaves only the volume');
});

await test('silence never winds the normalize gain up', async () => {
    const vm = await mountLevel();
    vm.setNormalize(true);
    const ctx = audioEnv.contexts[0];
    ctx.analyser.rms = 0.05;
    vm._sampleLevel(0.1);
    const before = ctx.gains[1].gain.value;
    ctx.analyser.rms = 0;              // a muted stretch
    for (let i = 0; i < 600; i++) vm._sampleLevel(0.1);
    assert.equal(ctx.gains[1].gain.value, before);
});

await test('the measured level is kept per track and forgotten with the recording', async () => {
    const vm = await mountLevel();
    vm.setNormalize(true);
    const ctx = audioEnv.contexts[0];
    ctx.analyser.rms = 0.02;
    vm._sampleLevel(0.1);
    assert.ok(Math.abs(vm._levelFor(0) - 0.02) < 1e-6);
    vm.currentTrackIndex = 1;
    assert.equal(vm._levelFor(1), null, 'a later part is measured afresh');
    vm.currentTrackIndex = 0;
    vm.$refs.audio.removeAttribute = () => {};
    await vm.reload();
    assert.equal(vm._levelFor(0), null);
});

await test('normalize still works where the browser has no analyser: it is simply plain gain', async () => {
    const vm = await mountLevel({ withMeter: false });
    vm.setNormalize(true);
    vm.setVolume(1.2);
    const ctx = audioEnv.contexts[0];
    assert.ok(reachesDestination(ctx.gains[0], ctx));
    assert.equal(ctx.gains[1].gain.value, 1.2);
    vm._sampleLevel(0.1);               // nothing to read — must not throw
});

await test('"No sound?" resets volume and normalize and swaps the element out of the graph', async () => {
    const vm = await mountLevel();
    vm.$refs.audio.removeAttribute = () => {};
    vm.setVolume(1.5);
    vm.setNormalize(true);
    const ctx = audioEnv.contexts[0];
    const key = vm.audioKey;
    await vm.playWithoutProcessing();
    assert.equal(vm.volume, 1);
    assert.equal(vm.normalize, false);
    assert.equal(vm.audioKey, key + 1, 'a new element');
    assert.equal(vm.audioGraphBuilt, false);
    assert.equal(ctx.state, 'closed');
    vm._play();
    assert.equal(audioEnv.contexts.length, 1, 'and nothing rebuilds a graph for it');
});

await test('the check report says what the level stage is doing', async () => {
    const vm = await mountLevel();
    vm.setNormalize(true);
    audioEnv.contexts[0].analyser.rms = 0.01;
    vm._sampleLevel(0.1);
    vm.segmentIndex = 0;
    const text = vm.playbackDiagnostics().join('\n');
    assert.match(text, /level: volume 100%, normalize on, level gain ×8\.00, measured -40\.0 dBFS/);
});

console.log('\nSessionAudioPlayer — crossing segment boundaries');

// Three segments of one track, with the sizes clipWindow() budgets by.
const BOUNDARIES = {
    ...CONTINUOUS,
    segments: CONTINUOUS.segments.map(s => ({ ...s, bytes: 2 * 1024 * 1024 })),
};

// An element that records what it is given and never fires anything itself.
function handoverElement() {
    const element = {
        src: '', ended: false, loads: 0, _t: 0,
        seekable: { length: 0 }, duration: NaN,
        load() { element.loads++; },
        play: () => Promise.resolve(),
        pause() {},
        getAttribute: () => element.src,
        set currentTime(v) { element._t = v; },
        get currentTime() { return element._t; },
    };
    return element;
}

// A clip covering exactly what was asked for, on the track's timeline.
function exactClips(sessionId, from, to) {
    return { blob: new Blob(['x']), mimeType: 'audio/mp4', startSeconds: from, endSeconds: to,
        trackIndex: 0, trackStartSeconds: 0 };
}

// Playing, some way into the first segment's clip.
async function playingFirstClip() {
    const vm = await mountPlayer(BOUNDARIES);
    vm.playFrom = vm.__realPlayFrom;
    vm.$refs.audio = handoverElement();
    store.__setClipFactory(exactClips);
    store.__clipCalls.length = 0;
    await vm.playFrom(10, { autoplay: false });
    vm.onLoadedMetadata();
    vm.playing = true;
    return vm;
}

await test('the button stays on pause through a handover, and only there', async () => {
    // The element pauses itself at the end of every clip, just before
    // 'ended'. Letting that through showed ▶ at every segment boundary.
    const vm = await playingFirstClip();
    vm.$refs.audio.ended = true;
    vm.onPause();
    assert.equal(vm.playing, true, 'more recording follows: a handover');

    vm._clipEndSeconds = 540;          // the clip reaches the end of the recording
    vm.onPause();
    assert.equal(vm.playing, false, 'nothing follows: really stopped');

    vm.playing = true;
    vm._clipEndSeconds = 180;
    vm.$refs.audio.ended = false;      // the user's own pause, mid-clip
    vm.onPause();
    assert.equal(vm.playing, false);
});

// Playback clips only; the channel probe reads a few seconds on its own.
const clipLoads = () => store.__clipCalls.filter(([, from, to]) => to - from > 10);

await test('the first tap loads one segment; what follows is prefetched as a window', async () => {
    const vm = await playingFirstClip();
    assert.deepEqual(clipLoads(), [['s1', 0, 180]], 'one segment: the quickest start');

    vm.$refs.audio.currentTime = 11;   // as soon as it plays, not near the end
    vm.onTimeUpdate();
    vm.onTimeUpdate();
    await settle();
    assert.deepEqual(clipLoads().slice(1), [['s1', 180, 540]],
        'built once, and spanning every segment the budget allows');
});

await test('the handover uses the prefetched clip and builds nothing more', async () => {
    const vm = await playingFirstClip();
    vm.$refs.audio.currentTime = 150;
    vm.onTimeUpdate();
    await settle();
    const calls = clipLoads().length;
    const loads = vm.$refs.audio.loads;

    await vm.onEnded();
    assert.equal(clipLoads().length, calls, 'nothing assembled at the boundary');
    assert.equal(vm.$refs.audio.loads, loads + 1);
    assert.equal(vm.segmentIndex, 1);
    assert.deepEqual([vm._clipStartSeconds, vm._clipEndSeconds], [180, 540]);
    assert.equal(vm._autoplayAfterLoad, true, 'and it carries on playing');
});

await test('a seek anywhere inside a multi-segment clip does not reload it', async () => {
    const vm = await playingFirstClip();
    vm.$refs.audio.currentTime = 150;
    vm.onTimeUpdate();
    await settle();
    await vm.onEnded();
    vm.onLoadedMetadata();
    const calls = clipLoads().length;
    const loads = vm.$refs.audio.loads;

    await vm.playFrom(470, { autoplay: false });    // in segment 2, inside the clip
    assert.equal(clipLoads().length, calls);
    assert.equal(vm.$refs.audio.loads, loads);
    assert.equal(vm.$refs.audio.currentTime, 470, 'sought on the track\'s timeline');
});

await test('a tap while the prefetch is still finishing is not overridden by it', async () => {
    const vm = await playingFirstClip();
    let release;
    store.__setClipFactory((sid, from, to) => from === 180
        ? new Promise(resolve => { release = () => resolve(exactClips(sid, from, to)); })
        : exactClips(sid, from, to));
    vm.$refs.audio.currentTime = 150;
    vm.onTimeUpdate();
    await settle();

    const ending = vm.onEnded();
    await vm.playFrom(20, { autoplay: false });     // the user's newer choice
    release();
    await ending;
    assert.equal(vm.segmentIndex, 0, 'still where the user asked to be');
    assert.equal(vm.$refs.audio.currentTime, 20);
});

await test('with nothing prefetched, the handover loads just the next segment', async () => {
    // A very short clip can end before a prefetch starts; building a whole
    // window at the boundary would be a long silence over Dropbox.
    const vm = await playingFirstClip();
    store.__clipCalls.length = 0;
    await vm.onEnded();
    assert.deepEqual(clipLoads(), [['s1', 180, 360]]);
});

// At the end of the first clip, with the next one still on its way.
async function waitingForNextClip() {
    const vm = await playingFirstClip();
    const wait = { vm, plays: 0 };
    vm.$refs.audio.play = () => { wait.plays++; return Promise.resolve(); };
    store.__setClipFactory((sid, from, to, manifest, options) => {
        wait.cutoff = options && options.cutoff;
        return new Promise(resolve => { wait.arrive = (end = to) => resolve(exactClips(sid, from, end)); });
    });
    vm.$refs.audio.currentTime = 150;
    vm.onTimeUpdate();
    await settle();
    vm.$refs.audio.ended = true;
    vm.onPause();
    wait.ending = vm.onEnded();
    await settle();
    wait.land = async (end) => {
        wait.arrive(end);
        await wait.ending;
        vm.$refs.audio.ended = false;
        vm.onLoadedMetadata();
    };
    return wait;
}

await test('at the end of a clip the player settles for what has arrived', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    assert.equal(wait.cutoff.requested, true, 'the prefetch is told to stop at what it has');
    assert.equal(vm.waitingForAudio, true);
    await wait.land(360);              // one segment of the two
    assert.equal(vm.waitingForAudio, false);
    assert.equal(wait.plays, 1);
    assert.equal(vm._clipEndSeconds, 360);
    assert.equal(vm._loadedToSeconds, 360);

    store.__clipCalls.length = 0;
    vm.$refs.audio.currentTime = 181;
    vm.onTimeUpdate();
    await settle();
    assert.deepEqual(clipLoads(), [['s1', 360, 540]], 'the rest follows, with nothing skipped');
});

await test('pausing while the next clip loads keeps it paused when it lands', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    await vm.togglePlay();
    assert.equal(vm.playing, false, 'the button answers at once');
    await wait.land();
    assert.equal(wait.plays, 0);
    assert.equal(vm.playing, false);
    await vm.togglePlay();
    assert.equal(wait.plays, 1, 'and ▶ carries on with the new clip');
    assert.equal(vm.segmentIndex, 1);
});

await test('pausing after the source is set, before its metadata, also holds', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    wait.arrive();
    await wait.ending;
    vm.pause();
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 0);
    assert.equal(vm.playing, false);
});

await test('a seek into the incoming clip, then a pause, both hold when its metadata arrives', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    wait.arrive();
    await wait.ending;                 // source set, metadata still to come
    const loads = vm.$refs.audio.loads;
    await vm.playFrom(240);
    assert.equal(vm.waitingForAudio, true, 'still waiting: nothing can play yet');
    vm.pause();
    vm.$refs.audio.ended = false;
    vm.onLoadedMetadata();
    assert.equal(vm.$refs.audio.loads, loads, 'the clip is not loaded again');
    assert.equal(vm.$refs.audio.currentTime, 240, 'not back at the clip\'s start');
    assert.equal(vm.currentSeconds, 240);
    assert.equal(wait.plays, 0);
    assert.equal(vm.playing, false);
});

await test('a seek into the incoming clip plays from there, once', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    wait.arrive();
    await wait.ending;
    await vm.playFrom(240);
    vm.$refs.audio.ended = false;
    vm.onLoadedMetadata();
    assert.equal(vm.$refs.audio.currentTime, 240);
    assert.equal(wait.plays, 1);
});

await test('a jump to another clip obeys a seek and a pause made before its metadata', async () => {
    // No handover here: the user tapped somewhere else while playing.
    const vm = await playingFirstClip();
    let plays = 0;
    vm.$refs.audio.play = () => { plays++; return Promise.resolve(); };
    await vm.playFrom(400);
    await vm.playFrom(450);
    vm.pause();
    vm.onLoadedMetadata();
    assert.equal(vm.$refs.audio.currentTime, 450);
    assert.equal(plays, 0);
});

await test('a skip just after ▶ does not cancel the play', async () => {
    // `playing` is still false until the element starts, so a skip passes
    // autoplay: false without anyone having asked for a pause.
    const vm = await playingFirstClip();
    vm.playing = false;
    let plays = 0;
    vm.$refs.audio.play = () => { plays++; return Promise.resolve(); };
    await vm.playFrom(400);
    await vm.playFrom(415, { autoplay: false });
    vm.onLoadedMetadata();
    assert.equal(vm.$refs.audio.currentTime, 415);
    assert.equal(plays, 1);
});

// The next clip is in the element without its metadata, and the user has asked
// for 400 s, whose clip is still being fetched.
async function supersededClip() {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    wait.arrive(360);
    await wait.ending;
    store.__setClipFactory((sid, from, to) =>
        new Promise(resolve => { wait.landLater = () => resolve(exactClips(sid, from, to)); }));
    wait.jump = vm.playFrom(400);
    await settle();
    vm.$refs.audio.ended = false;
    return wait;
}

await test('a superseded clip neither plays nor ends the wait, and a pause outlives it', async () => {
    const wait = await supersededClip();
    const { vm } = wait;
    vm.onLoadedMetadata();             // the 180 s clip, no longer wanted
    assert.equal(wait.plays, 0);
    assert.equal(vm.waitingForAudio, true);
    vm.pause();
    assert.equal(vm.playing, false);
    wait.landLater();
    await wait.jump;
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 0, 'still paused');
    assert.equal(vm.playing, false);
    assert.equal(vm.$refs.audio.currentTime, 400);
    await vm.togglePlay();
    assert.equal(wait.plays, 1);
});

await test('without a pause, only the clip asked for last plays', async () => {
    const wait = await supersededClip();
    const { vm } = wait;
    vm.onLoadedMetadata();
    wait.landLater();
    await wait.jump;
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 1);
    assert.equal(vm.$refs.audio.currentTime, 400);
});

await test('seeking back into a superseded clip plays it, and the later one never lands', async () => {
    const wait = await supersededClip();
    const { vm } = wait;
    vm.onLoadedMetadata();
    await vm.playFrom(200);
    assert.equal(wait.plays, 1);
    assert.equal(vm.$refs.audio.currentTime, 200);
    const loads = vm.$refs.audio.loads;
    wait.landLater();
    await wait.jump;
    assert.equal(vm.$refs.audio.loads, loads);
});

await test('a superseded clip that is refused does not disturb the one being fetched', async () => {
    const wait = await supersededClip();
    const { vm } = wait;
    vm.$refs.audio.error = { code: 4 };
    vm.onAudioError();
    assert.equal(vm.error, '');
    assert.equal(vm.playing, true);
    vm.$refs.audio.error = null;
    wait.landLater();
    await wait.jump;
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 1);
    assert.equal(vm.$refs.audio.currentTime, 400);
});

// Playing the first clip while a jump to 400 s is fetched. No handover.
async function jumpInFlight() {
    const vm = await playingFirstClip();
    const wait = { vm, plays: 0 };
    vm.$refs.audio.play = () => { wait.plays++; return Promise.resolve(); };
    store.__setClipFactory((sid, from, to) =>
        new Promise(resolve => { wait.land = (clip = exactClips(sid, from, to)) => resolve(clip); }));
    wait.jump = vm.playFrom(400);
    await settle();
    return wait;
}

await test('a pause while a jump is being fetched holds when it lands', async () => {
    const wait = await jumpInFlight();
    const { vm } = wait;
    vm.pause();
    wait.land();
    await wait.jump;
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 0);
    assert.equal(vm.$refs.audio.currentTime, 400);
});

await test('pause then ▶ while a jump is being fetched plays the jump, not the old clip', async () => {
    const wait = await jumpInFlight();
    const { vm } = wait;
    vm.pause();
    await vm.togglePlay();
    assert.equal(wait.plays, 0);
    assert.equal(vm.playing, true);
    wait.land();
    await wait.jump;
    vm.onLoadedMetadata();
    assert.equal(wait.plays, 1);
    assert.equal(vm.$refs.audio.currentTime, 400);
});

await test('the old clip running out does not replace the jump being fetched', async () => {
    const wait = await jumpInFlight();
    const { vm } = wait;
    vm.$refs.audio.ended = true;
    vm.onPause();
    const land = wait.land;
    await Promise.race([vm.onEnded(), settle()]);
    assert.equal(vm.waitingForAudio, true);
    land();
    await wait.jump;
    vm.$refs.audio.ended = false;
    vm.onLoadedMetadata();
    assert.equal(vm.$refs.audio.currentTime, 400);
    assert.equal(wait.plays, 1);
});

await test('a jump that fails after replacing the audio shows the player stopped', async () => {
    const vm = await playingFirstClip();
    await vm.playFrom(200);            // source set: the element is no longer playing
    vm.$refs.audio.paused = true;
    store.__setClipFactory(() => null);
    await vm.playFrom(400);
    assert.match(vm.error, /missing/);
    assert.equal(vm.playing, false);
    let plays = 0;
    vm.$refs.audio.play = () => { plays++; return Promise.resolve(); };
    vm.onLoadedMetadata();
    assert.equal(plays, 0);
});

await test('a clip the browser refused does not leave later seeks waiting for it', async () => {
    const vm = await playingFirstClip();
    await vm.playFrom(400);
    vm.$refs.audio.error = { code: 3 };
    vm.onAudioError();
    let plays = 0;
    vm.$refs.audio.play = () => { plays++; return Promise.resolve(); };
    await vm.playFrom(450);
    assert.equal(plays, 1, 'tried at once, so a failure is reported');
});

await test('pause then play while waiting plays the next clip, not the finished one', async () => {
    const wait = await waitingForNextClip();
    const { vm } = wait;
    await vm.togglePlay();
    await vm.togglePlay();
    assert.equal(vm.playing, true);
    assert.equal(wait.plays, 0, 'the finished clip is not started over');
    await wait.land();
    assert.equal(wait.plays, 1);
});

await test('"Loading…" shows only while playing and waiting for a while', async () => {
    const { vm } = await waitingForNextClip();
    assert.equal(vm.playbackState.loading, false, 'not for an ordinary handover');
    vm.waitIsLong = true;
    assert.equal(vm.playbackState.loading, true);
    vm.pause();
    assert.equal(vm.playbackState.loading, false);
});

await test('after a failed handover, ▶ tries the next clip again', async () => {
    const vm = await playingFirstClip();
    store.__setClipFactory(() => null);
    vm.$refs.audio.ended = true;
    vm.onPause();
    await vm.onEnded();
    assert.equal(vm.playing, false);
    assert.equal(vm.waitingForAudio, false);
    store.__setClipFactory(exactClips);
    await vm.togglePlay();
    assert.equal(vm.segmentIndex, 1);
});

await test('a jump elsewhere stops the prefetch it made useless', async () => {
    const vm = await playingFirstClip();
    let cutoff;
    store.__setClipFactory((sid, from, to, m, options) => {
        if (options && options.cutoff) cutoff = options.cutoff;
        return exactClips(sid, from, to);
    });
    vm.$refs.audio.currentTime = 20;
    vm.onTimeUpdate();
    await settle();
    assert.equal(cutoff.requested, false);
    await vm.playFrom(400);
    assert.equal(cutoff.requested, true);
});

await test('a loop inside the clip prefetches nothing', async () => {
    const vm = await playingFirstClip();
    store.__clipCalls.length = 0;
    vm.loop = { from: 5, to: 60, title: 'x' };
    vm.$refs.audio.currentTime = 20;
    vm.onTimeUpdate();
    await settle();
    assert.deepEqual(clipLoads(), []);
});

await test('a handover that fails shows the player stopped', async () => {
    const vm = await playingFirstClip();
    store.__setClipFactory(() => null);
    vm.$refs.audio.ended = true;
    vm.onPause();
    assert.equal(vm.playing, true);
    await vm.onEnded();
    assert.match(vm.error, /missing/);
    assert.equal(vm.playing, false);
});

console.log('\nSessionAudioPlayer — an interrupted start, and a processing graph that goes silent');

// A one-sided recording whose correction graph has been built and is "playing".
async function mountGraphPlaying({ peak }) {
    const vm = await mountProbed([LOUD, DEAD], { manifestChannels: 2 });
    audioEnv.withMeter = true;
    const element = { paused: false, currentTime: 10, play: () => Promise.resolve(), pause() {}, removeAttribute() {} };
    vm.$refs.audio = element;
    vm._play();
    assert.ok(vm._analyserNode, 'the graph carries an analyser');
    vm._analyserNode.rms = peak;
    vm.playing = true;
    vm.currentSeconds = 10;
    return { vm, element };
}

await test('an interrupted play() is retried once, not reported (iOS "The operation was aborted.")', async () => {
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    let calls = 0;
    vm.$refs.audio = {
        play() {
            calls++;
            if (calls === 1) {
                const e = new Error('The operation was aborted.');
                e.name = 'AbortError';
                return Promise.reject(e);
            }
            return Promise.resolve();
        },
        pause() {},
    };
    vm._play();
    await settle(); await settle(); await settle();
    assert.equal(calls, 2, 'tried again');
    assert.equal(vm.error, '', 'and nothing red on screen');
});

await test('a play() the user paused before it started is not an error', async () => {
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    let calls = 0;
    let reject;
    vm.$refs.audio = {
        play() { calls++; return new Promise((_, r) => { reject = r; }); },
        pause() { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); },
    };
    vm._play();
    vm.playing = true;
    vm.togglePlay();
    await settle(); await settle();
    assert.equal(calls, 1, 'no retry against the user\'s pause');
    assert.equal(vm.error, '');
});

await test('an abort that repeats is reported, not retried for ever', async () => {
    const vm = await mountProbed([LOUD, LOUD], { manifestChannels: 2 });
    let calls = 0;
    vm.$refs.audio = {
        play() { calls++; const e = new Error('The operation was aborted.'); e.name = 'AbortError'; return Promise.reject(e); },
        pause() {},
    };
    vm._play();
    await settle(); await settle(); await settle();
    assert.equal(calls, 2);
    assert.match(vm.error, /Could not play/);
});

await test('a graph delivering silence while the media advances falls back to plain playback', async () => {
    const { vm, element } = await mountGraphPlaying({ peak: 0 });
    vm.$nextTick = undefined;
    const key = vm.audioKey;
    vm._checkGraphSilence();                // starts the clock
    element.currentTime = 11.5;
    vm._checkGraphSilence();
    assert.equal(vm.processingFellBack, false, 'not on a moment of silence');
    element.currentTime = 13;
    vm._checkGraphSilence();
    await settle();
    assert.equal(vm.processingFellBack, true);
    assert.equal(vm.channelRepairOff, true, 'remembered on this device');
    assert.equal(vm.audioKey, key + 1, 'a fresh element: the old one is bound to the dead graph');
    assert.deepEqual(vm.playRequests, [10], 'and it carries on from the same place');
    vm._stopGraphSilenceWatch();
});

await test('a graph carrying sound is left alone', async () => {
    const { vm, element } = await mountGraphPlaying({ peak: 0.01 });
    vm._checkGraphSilence();
    element.currentTime = 20;
    vm._checkGraphSilence();
    assert.equal(vm.processingFellBack, false);
    assert.equal(vm.channelRepairOff, false);
});

await test('silence inside a stretch the user muted is not a dead graph', async () => {
    const { vm, element } = await mountGraphPlaying({ peak: 0 });
    vm.manifest = { ...vm.manifest, mutedRanges: [{ from: 5, to: 60 }] };
    vm._checkGraphSilence();
    element.currentTime = 20;
    vm._checkGraphSilence();
    assert.equal(vm.processingFellBack, false);
});

await test('silence while the element is stalled (media time not moving) is not judged', async () => {
    const { vm } = await mountGraphPlaying({ peak: 0 });
    for (let i = 0; i < 20; i++) vm._checkGraphSilence();
    assert.equal(vm.processingFellBack, false);
});

// ---- a whole set (the ▶ on a set's heading) ----

const SET_IDS = ['a', 'b'];
async function mountSet(options) {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = SET;
    vm._building = false;
    assert.equal(await vm.playSet(SET_IDS, options), true);
    vm.playing = true;
    return vm;
}

await test('a set plays from its first tune through to its last, and stops there', async () => {
    const vm = await mountSet({ setID: 'saved' });
    assert.deepEqual(vm.playRequests, [20]);
    assert.equal(vm.playbackState.set.id, 'saved');
    atSecond(vm, 125);                         // past the first tune
    atSecond(vm, 200);
    assert.equal(vm.playing, true);
    const { to } = vm.set;
    assert.ok(to >= 260 && to <= 275, `a little after the last tune, not ${to}`);
    atSecond(vm, to + 0.1);
    assert.equal(vm.playing, false);
    assert.equal(vm.set, null);
    assert.deepEqual(vm.playRequests, [20]);
});

await test('a set never runs on into the tune after it', async () => {
    const vm = await mountPlayer(CONTINUOUS);
    vm.detections = [...SET.slice(0, 2), { ...SET[2], audioAnchorSeconds: 262, audioStartSeconds: 266 }];
    await vm.playSet(SET_IDS);
    assert.equal(vm.set.to, 262);
});

await test('what played before a set was tapped cannot end it', async () => {
    const vm = await mountSet();
    vm._building = true;                       // the set's clip is on its way
    atSecond(vm, 400);
    assert.ok(vm.set);
});

await test('a looped set goes round', async () => {
    const vm = await mountSet({ loop: 'set' });
    atSecond(vm, vm.set.to + 0.1);
    assert.deepEqual(vm.playRequests, [20, 20]);
    assert.ok(vm.set);
});

await test('looping one tune of a set holds that tune, and the set goes on after', async () => {
    const vm = await mountSet({ loop: 'tune', first: 'b' });
    assert.deepEqual(vm.playRequests, [140]);
    atSecond(vm, 261);
    assert.deepEqual(vm.playRequests, [140, 140]);
    vm.toggleLoop();
    await Promise.resolve(); await Promise.resolve();
    atSecond(vm, vm.set.to + 0.1);
    assert.equal(vm.set, null);
});

await test('a seek out of the set lets go of it, one inside does not', async () => {
    const vm = await mountSet();
    vm._segmentFor = () => null;               // as far as this test goes
    await vm.__realPlayFrom(150);
    assert.ok(vm.set);
    await vm.__realPlayFrom(310);
    assert.equal(vm.set, null);
});

await test('the end of a clip ends the set when the next clip is past it', async () => {
    const vm = await mountSet();
    vm.manifest = { ...CONTINUOUS, segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 262 },
        { index: 1, trackIndex: 0, startSeconds: 400, durationSeconds: 100 }] };
    vm.segmentIndex = 0; vm._clipEndSeconds = 262;
    await vm.onEnded();
    assert.equal(vm.playing, false);
    assert.equal(vm.set, null);
});

await test('a set that was muted throughout says so', async () => {
    const vm = await mountPlayer({ ...CONTINUOUS, mutedRanges: [{ from: 0, to: 280 }] });
    vm.detections = SET;
    assert.equal(await vm.playSet(SET_IDS), false);
    assert.match(vm.error, /no sound/);
    assert.deepEqual(vm.playRequests, []);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
