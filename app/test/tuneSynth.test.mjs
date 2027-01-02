// A note that fails to load once must not silence its tunes for ever. Runs the
// real abcjs synth against a fake browser, so it also fails if abcjs moves the
// cache that tuneSynth.mjs clears.
import assert from 'node:assert/strict';
import ABCJS from 'abcjs';

const failing = new Map(); // note name -> how many more times it fails
const requested = [];
let okStatus = 200, emptyBody = false;
class FakeBuffer {
    constructor(channels, length, rate) { this.length = length; this.duration = length / rate; this.data = [new Float32Array(length), new Float32Array(length)]; }
    getChannelData(i) { return this.data[i]; }
}
const node = () => ({ connect() {}, start() {}, stop() {}, gain: { linearRampToValueAtTime() {} }, playbackRate: {} });
class FakeContext {
    constructor() { this.state = 'running'; this.sampleRate = 8000; this.currentTime = 0; }
    resume() { return Promise.resolve(); }
    createBuffer(...args) { return new FakeBuffer(...args); }
    createBufferSource() { return node(); }
    createGain() { return node(); }
    decodeAudioData(bytes, done) { done(new FakeBuffer(2, 10, 8000)); }
}
class FakeOffline extends FakeContext {
    constructor(channels, length, rate) { super(); this.args = [channels, length, rate]; }
    startRendering() {
        const renderedBuffer = new FakeBuffer(...this.args);
        renderedBuffer.data.forEach(d => d.fill(0.1));
        setTimeout(() => this.oncomplete({ renderedBuffer }));
    }
}
globalThis.window = { Promise, AudioContext: FakeContext, OfflineAudioContext: FakeOffline };
globalThis.XMLHttpRequest = class {
    open(method, url) { this.note = url.match(/([^/]+)\.mp3$/)[1]; }
    send() {
        requested.push(this.note);
        const left = failing.get(this.note) || 0;
        if (left) failing.set(this.note, left - 1);
        this.status = left ? 404 : okStatus;
        this.response = new ArrayBuffer(okStatus === 0 && emptyBody ? 0 : 8);
        setTimeout(() => this.onload());
    }
};
const { declarePlayback, prepareSynth, resumeContext, TuneLoop } = await import('../src/js/tuneSynth.mjs');

const prepare = abc => prepareSynth({
    visualObj: ABCJS.parseOnly(`X:1\nM:4/4\nL:1/8\nK:C\n${abc}|\n`)[0],
    audioContext: new FakeContext(), millisecondsPerMeasure: 100,
    options: { soundFontUrl: '/soundfont/', fadeLength: 0 },
});
const audible = synth => synth.getAudioBuffer().getChannelData(0).some(x => x !== 0);

let failed = 0;
async function test(name, fn) {
    const log = console.error;
    console.error = () => {};
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n  ${e.stack}`); } finally { console.error = log; }
}

await test('one failed load is tried again, and only that note', async () => {
    failing.set('E4', 1);
    assert.ok(audible(await prepare('CDEF')));
    assert.deepEqual(requested, ['C4', 'D4', 'E4', 'F4', 'E4']);
});

await test('a tune that could not be loaded plays on a later tap', async () => {
    failing.set('B4', 2);
    await assert.rejects(prepare('GAB'), /Could not load the sounds/);
    assert.ok(audible(await prepare('GAB')));
});

// Capacitor's file handler answers .mp3 without an HTTP status.
await test('notes that arrive with status 0, as in the iPhone app, play', async () => {
    okStatus = 0;
    assert.ok(audible(await prepare('cdef')));
    emptyBody = true;
    await assert.rejects(prepare('gab'), /Could not load the sounds/);
    okStatus = 200; emptyBody = false;
});

await test('a score without notes says so', () => assert.rejects(prepare(''), /no playable notes/));

await test('a context that never resumes is reported, not waited for', async () => {
    await assert.rejects(resumeContext({ state: 'interrupted', resume: () => new Promise(() => {}) }, 10), /could not start/);
    await resumeContext(new FakeContext(), 10);
});

await test('playback is declared, but never while the microphone is in use', () => {
    const audioSession = { type: 'auto' };
    Object.defineProperty(globalThis, 'navigator', { value: { audioSession }, configurable: true });
    declarePlayback(true);
    assert.equal(audioSession.type, 'auto');
    declarePlayback(false);
    assert.equal(audioSession.type, 'playback');
});

// A synth playing from t=10, its sources recorded.
function playing() {
    const sources = [];
    const context = {
        currentTime: 10, destination: {},
        createBufferSource: () => {
            const s = { connect() {}, start(at) { s.at = at; }, stop() { s.stopped = true; } };
            sources.push(s);
            return s;
        },
    };
    const first = { stop() { this.stopped = true; } };
    const synth = {
        duration: 4.2, fadeLength: 200, startTimeSec: 10, audioBuffers: [{}], directSource: [first], ended: 0,
        onEnded() { this.ended++; },
        pause() { this.directSource.forEach(s => s.stop()); return context.currentTime - this.startTimeSec; },
    };
    return { context, synth, first, sources, loop: new TuneLoop(synth, context) };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

await test('each repeat starts exactly where the music ends, not after the fade', () => {
    const { context, synth, sources, loop } = playing();
    for (const [i, at] of [14, 18, 22].entries()) {
        loop.queue();
        near(sources[i].at, at);
        context.currentTime = at + 0.25; // the end is heard of late
        near(loop.elapsed(), 0.25);
        assert.ok(loop.advance());
        near(synth.startTimeSec, at);
        near(loop.elapsed(), 0.25);
    }
});

await test('turning the loop off lets the current time round finish', () => {
    const { context, synth, sources, loop } = playing();
    loop.queue();
    loop.cancel();
    assert.ok(sources[0].stopped);
    assert.equal(synth.directSource.length, 1);
    assert.equal(loop.advance(), false);
    loop.queue();
    context.currentTime = 14.1; // the repeat has begun
    loop.cancel();
    assert.ok(!sources[1].stopped);
});

await test('a pause just after the repeat began keeps its position and stops all sound', () => {
    const { context, first, sources, loop } = playing();
    first.onended = () => {};
    loop.queue();
    context.currentTime = 14.1;
    near(loop.pause(), 0.1);
    assert.ok(first.stopped && sources[0].stopped);
    assert.equal(first.onended, null);
});

process.exit(failed ? 1 : 0);
