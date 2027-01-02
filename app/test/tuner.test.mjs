// The tuner (src/js/pitchDetector.mjs, tuner.mjs, tunerListener.mjs): that it
// reads the right note to a fraction of a cent, that the display is calm, and
// that it shares the microphone.
//
// Run with:  node app/test/tuner.test.mjs
import assert from 'node:assert/strict';
import { PitchDetector } from '../src/js/pitchDetector.mjs';
import {
    PitchTracker, HOLD_SECONDS, INSTRUMENTS, TEMPERAMENTS, centsBetween, cleanTunerSettings, display, nearestTarget, offsetFromEqual,
    targets, toneOvertones,
} from '../src/js/tuner.mjs';
import { TunerListener } from '../src/js/tunerListener.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++;
        console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
}

// The same noise on every run.
function noise(seed) {
    let state = seed;
    const uniform = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 - 0.5; };
    return () => { let sum = 0; for (let i = 0; i < 12; i++) sum += uniform(); return sum; };
}

const FIDDLE = [0.6, 1, 0.7, 0.5, 0.45, 0.3, 0.25, 0.15, 0.1];
const PHONE_HEARS_LOW = [0.02, 0.2, 0.8, 1, 0.7, 0.5, 0.4, 0.2];

// `notes` is [{ hz, overtones }]; noise is `snr` dB below them. `hz` may be a
// function of time.
function sound(notes, { seconds, rate = 48000, snr = 40, seed = 7, level = 0.05 }) {
    const random = noise(seed);
    const out = new Float32Array(Math.round(seconds * rate));
    const power = notes.reduce((sum, n) => sum + n.overtones.reduce((a, b) => a + b * b / 2, 0), 0);
    const hiss = Math.sqrt(power) * 10 ** (-snr / 20);
    const phases = notes.map(() => 0);
    for (let i = 0; i < out.length; i++) {
        let v = hiss * random();
        notes.forEach((n, j) => {
            phases[j] += 2 * Math.PI * (typeof n.hz === 'function' ? n.hz(i / rate) : n.hz) / rate;
            n.overtones.forEach((a, k) => { v += a * Math.sin((k + 1) * phases[j] + k * k); });
        });
        out[i] = level * v;
    }
    return out;
}

function read(notes, options = {}) {
    const rate = options.rate || 48000;
    const detector = new PitchDetector(rate);
    return detector.detect(sound(notes, { ...options, seconds: detector.size / rate + 0.001 }));
}

// Every tracked reading of a sound, 25 a second.
function track(samples, rate = 48000, tracker = new PitchTracker(), from = 0) {
    const detector = new PitchDetector(rate);
    const out = [];
    for (let end = detector.size; end <= samples.length; end += 2048) {
        out.push({ at: end / rate, found: tracker.push(detector.detect(samples.subarray(end - detector.size, end)), from + end / rate) });
    }
    return out;
}

const fiddle = cleanTunerSettings({ instrument: 'violin' });
const near = (actual, expected, within, what = '') =>
    assert.ok(Math.abs(actual - expected) <= within, `${what} ${actual}, not ${expected} ± ${within}`);

await test('every string of every instrument is read to 0.2 cents, at each sample rate', () => {
    for (const { id } of INSTRUMENTS) for (const rate of [44100, 48000, 16000]) for (const overtones of [FIDDLE, PHONE_HEARS_LOW]) {
        for (const t of targets(cleanTunerSettings({ instrument: id }))) {
            const hz = t.frequency * 2 ** (-17.3 / 1200);
            const found = read([{ hz, overtones }], { rate });
            assert.ok(found, `${id} ${t.name}${t.octave} at ${rate} not heard`);
            near(centsBetween(found.frequency, t.frequency), -17.3, 0.2, `${id} ${t.name}${t.octave} at ${rate}:`);
        }
    }
});

await test('a noisy room costs about a cent, never an octave', () => {
    for (const hz of [196, 293.33, 440, 660]) for (let seed = 1; seed <= 20; seed++) {
        const found = read([{ hz, overtones: FIDDLE }], { snr: 8, seed });
        near(centsBetween(found.frequency, hz), 0, 1.5, `${hz} Hz:`);
    }
});

await test('silence and noise are no note', () => {
    const rate = 48000;
    assert.equal(new PitchDetector(rate).detect(new Float32Array(8192)), null);
    for (let seed = 1; seed <= 5; seed++) {
        const random = noise(seed);
        const hiss = Float32Array.from({ length: rate * 2 }, () => 0.05 * random());
        assert.ok(track(hiss).every(r => r.found === null));
    }
});

await test('two strings together are not taken for a note an octave below', () => {
    for (const low of [196, 440 * 2 / 3, 440]) {
        assert.equal(read([{ hz: low, overtones: FIDDLE }, { hz: low * 1.5, overtones: FIDDLE }]), null, `${low} Hz`);
    }
});

await test('pure fifths and equal temperament', () => {
    const hz = settings => targets(cleanTunerSettings(settings)).map(t => t.frequency);
    const close = (a, b) => a.forEach((v, i) => near(v, b[i], 0.01));
    close(hz({ instrument: 'violin' }), [195.56, 293.33, 440, 660]);
    close(hz({ instrument: 'violin', temperament: 'equal' }), [196.00, 293.66, 440, 659.26]);
    close(hz({ instrument: 'viola' }), [130.37, 195.56, 293.33, 440]);
    close(hz({ instrument: 'cello' }), [65.19, 97.78, 146.67, 220]);
    close(hz({ instrument: 'bass' }), [41.25, 55, 73.33, 97.78]);
    close(hz({ instrument: 'mandolin' }), [196.00, 293.66, 440, 659.26]); // frets
    close(hz({ instrument: 'violin', a4: 442 }), [196.44, 294.67, 442, 663]);
});

await test('every temperament keeps A, and has the intervals it promises', () => {
    for (const { id } of TEMPERAMENTS) for (let key = 0; key < 12; key++) {
        assert.equal(offsetFromEqual(69, { temperament: id, key }), 0, id);
    }
    const ratio = (low, high, temperament, key = 2) => {
        const hz = midi => 2 ** ((100 * midi + offsetFromEqual(midi, { temperament, key })) / 1200);
        return hz(high) / hz(low);
    };
    near(ratio(55, 62, 'pure'), 3 / 2, 1e-9); // G D
    near(ratio(63, 70, 'pure'), 3 / 2, 1e-9); // E♭ B♭: the break is at G♯ E♭
    near(ratio(62, 66, 'just', 2), 5 / 4, 1e-9); // D F♯ in D
    near(ratio(62, 69, 'just', 2), 3 / 2, 1e-9);
    near(ratio(67, 71, 'just', 7), 5 / 4, 1e-9); // G B in G
    near(ratio(60, 64, 'meantone'), 5 / 4, 1e-9); // C E
    near(ratio(60, 67, 'meantone'), 5 ** 0.25, 1e-9);
});

await test('"all notes" is judged by the temperament too', () => {
    // F♯ in just D is 16 cents below the piano's.
    const just = cleanTunerSettings({ temperament: 'just' });
    const piano = 440 * 2 ** (-3 / 12);
    near(display(just, { frequency: piano, sounding: true }).exactCents, 15.6, 0.1);
    near(display(cleanTunerSettings({}), { frequency: piano, sounding: true }).exactCents, 0, 0.001);
});

await test('each instrument starts in its usual temperament, and keeps a chosen one', () => {
    assert.equal(cleanTunerSettings({ instrument: 'violin' }).temperament, 'pure');
    assert.equal(cleanTunerSettings({ instrument: 'guitar' }).temperament, 'equal');
    assert.equal(cleanTunerSettings({ instrument: 'chromatic' }).temperament, 'equal');
    assert.equal(cleanTunerSettings({ instrument: 'violin', temperament: 'equal' }).temperament, 'equal');
});

await test('damaged settings fall back', () => {
    assert.deepEqual(cleanTunerSettings({ instrument: 'kazoo', temperament: 'odd', key: 12, a4: 'x' }), { instrument: 'chromatic', temperament: 'equal', key: 2, a4: 440 });
    assert.deepEqual(cleanTunerSettings(null), { instrument: 'chromatic', temperament: 'equal', key: 2, a4: 440 });
});

await test('the nearest string or note, and no flicker half way', () => {
    assert.equal(nearestTarget(fiddle, 300).name, 'D');
    assert.equal(nearestTarget(fiddle, 150).name, 'G');
    const all = cleanTunerSettings({});
    assert.equal(nearestTarget(all, 185).name, 'F♯');
    const a = nearestTarget(all, 440);
    assert.equal(nearestTarget(all, 440 * 2 ** (55 / 1200), a).name, 'A');
    assert.equal(nearestTarget(all, 440 * 2 ** (60 / 1200), a).name, 'B♭');
});

await test('a steady bowed note: shown within half a second, and the number stands still', () => {
    // The bow makes the pitch wander by 3 cents, several times a second.
    const hz = t => 440 * 2 ** ((8 + 3 * Math.sin(2 * Math.PI * 5 * t)) / 1200);
    const results = track(sound([{ hz, overtones: FIDDLE }], { seconds: 6, snr: 15 }));
    near(results.find(r => r.found).at, 0.3, 0.2, 'first shown at');
    let shown = null;
    const numbers = [];
    for (const { at, found } of results) {
        shown = display(fiddle, found, shown);
        if (at > 1.5) numbers.push(shown.cents);
    }
    assert.ok(numbers.every(n => Math.abs(n - 8) <= 1), String(numbers));
    const changes = numbers.filter((n, i) => i && n !== numbers[i - 1]).length;
    assert.ok(changes <= 4, `${changes} changes in 4.5 s: ${numbers}`);
});

await test('turning a peg is followed closely', () => {
    // 60 cents in two seconds, then rest.
    const at = t => 440 * 2 ** ((-60 + 30 * Math.min(2, Math.max(0, t - 1))) / 1200);
    const results = track(sound([{ hz: at, overtones: FIDDLE }], { seconds: 5 }));
    for (const r of results.filter(x => x.at > 1.5)) {
        near(centsBetween(r.found.frequency, at(r.at)), 0, r.at > 3.7 ? 1 : 12, `at ${r.at.toFixed(2)} s:`);
    }
});

await test('a stray octave or a knock never shows; a real new note does', () => {
    const tracker = new PitchTracker();
    let at = 0;
    const push = (frequency, clarity = 0.97) => tracker.push(frequency && { frequency, clarity }, at += 0.04);
    for (let i = 0; i < 10; i++) push(440);
    for (const stray of [220, 880, 220, 1234]) {
        near(push(stray).frequency, 440, 0.01);
        near(push(440).frequency, 440, 0.01);
    }
    push(293.33); push(293.33);
    near(push(293.33).frequency, 293.33, 0.01);
});

await test('a note that stops stays, marked, and then goes', () => {
    const tracker = new PitchTracker();
    for (let i = 1; i <= 5; i++) tracker.push({ frequency: 440, clarity: 0.97 }, i * 0.04);
    assert.equal(tracker.push(null, 0.3).sounding, true, 'the bow turning');
    const held = tracker.push(null, 1);
    near(held.frequency, 440, 0.01);
    assert.equal(held.sounding, false);
    assert.equal(tracker.push(null, 0.3 + HOLD_SECONDS), null);
});

await test('"in tune" does not blink at its edge', () => {
    const at = (cents, previous) => display(fiddle, { frequency: 440 * 2 ** (cents / 1200), sounding: true }, previous);
    assert.equal(at(4).inTune, false);
    const inTune = at(2);
    assert.equal(inTune.inTune, true);
    assert.equal(at(4, inTune).inTune, true);
    assert.equal(at(5.5, inTune).inTune, false);
});

await test('the reference tone is heard by the tuner as its own note', () => {
    for (const { id } of INSTRUMENTS) for (const t of targets(cleanTunerSettings({ instrument: id }))) {
        const overtones = toneOvertones(t.frequency);
        // Only what a phone's speaker gives.
        const played = overtones.map((a, i) => ((i + 1) * t.frequency > 300 ? a : a / 30));
        assert.ok(played.some(a => a > 0.05), `${t.name}${t.octave} would not be heard`);
        near(centsBetween(read([{ hz: t.frequency, overtones }]).frequency, t.frequency), 0, 0.1);
    }
});

// ---- sharing the microphone -------------------------------------------------

function room({ state = 'ready', session = false, fails = false } = {}) {
    const r = { state, session, starts: 0, stops: 0, statuses: [], pitches: [], tap: null, gate: null };
    const mic = {
        async startContinuous() {
            r.starts++;
            r.set('listening');
            if (r.gate) await r.gate;
            if (fails) { r.set('ready'); throw new Error('not allowed'); }
        },
        async stopContinuous() { r.stops++; r.set('ready'); },
        addContinuousTap(tap) { r.tap = tap; return () => { r.tap = null; }; },
        isListening: () => r.state === 'listening',
        isReady: () => r.state === 'ready',
    };
    r.listener = new TunerListener({
        mic, sessionListening: () => r.session,
        onPitch: p => r.pitches.push(p), onStatus: s => r.statuses.push(s),
    });
    // As the store does: every change is announced.
    // A closing microphone forgets its readers, as the iPhone app's does.
    r.set = next => { if (next === 'ready') r.tap = null; r.state = next; r.listener.stateChanged(); };
    r.play = (hz, seconds = 1, piece = 1024) => {
        const samples = sound([{ hz, overtones: FIDDLE }], { seconds });
        for (let i = 0; i + piece <= samples.length; i += piece) r.tap(samples.subarray(i, i + piece), 48000);
    };
    return r;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

await test('it opens the microphone, reads, and closes it', async () => {
    const r = room();
    await r.listener.start();
    r.play(440);
    near(r.pitches[r.pitches.length - 1].frequency, 440, 0.05);
    assert.ok(r.pitches.length > 12 && r.pitches.length < 26, `${r.pitches.length} readings a second`);
    await r.listener.stop();
    assert.deepEqual([r.starts, r.stops, r.tap], [1, 1, null]);
});

await test('a session keeps its microphone', async () => {
    const r = room({ state: 'listening', session: true });
    await r.listener.start();
    r.play(440);
    assert.ok(r.pitches.some(Boolean));
    await r.listener.stop();
    assert.deepEqual([r.starts, r.stops], [0, 0]);
});

await test('a session started on the tuner\'s microphone keeps it too', async () => {
    const r = room();
    await r.listener.start();
    r.session = true;
    await r.listener.stop();
    assert.equal(r.stops, 0);
});

await test('when the session pauses, the tuner opens its own', async () => {
    const r = room({ state: 'listening', session: true });
    await r.listener.start();
    r.session = false;
    r.set('ready');
    await settle();
    assert.deepEqual([r.starts, r.state], [1, 'listening']);
    r.play(440);
    assert.ok(r.pitches.some(Boolean), 'and hears through it');
    await r.listener.stop();
    assert.equal(r.stops, 1);
});

await test('a search recording is waited for, not cut off', async () => {
    const r = room({ state: 'recording' });
    await r.listener.start();
    assert.equal(r.starts, 0);
    assert.equal(r.statuses.pop(), 'waiting');
    r.set('working');
    assert.equal(r.starts, 0);
    r.set('ready');
    await settle();
    assert.equal(r.starts, 1);
});

await test('leaving while the microphone opens closes it', async () => {
    const r = room();
    let open;
    r.gate = new Promise(resolve => { open = resolve; });
    const started = r.listener.start();
    await r.listener.stop();
    open();
    await started;
    assert.deepEqual([r.starts, r.stops, r.state], [1, 1, 'ready']);
});

await test('a refused microphone is said once, not asked for again and again', async () => {
    const r = room({ fails: true });
    await r.listener.start();
    await settle();
    assert.equal(r.starts, 1);
    assert.equal(r.statuses.pop(), 'failed');
});

await test('the quarter-second pieces of the iPhone app read the same', async () => {
    const r = room();
    await r.listener.start();
    r.play(440, 1, 12288);
    assert.ok(r.pitches.length > 12, `${r.pitches.length} readings`);
    near(r.pitches[r.pitches.length - 1].frequency, 440, 0.05);
});

await test('it does not listen to its own reference tone', async () => {
    const r = room();
    await r.listener.start();
    r.listener.setDeaf(true);
    r.play(440);
    assert.equal(r.pitches.length, 0);
    r.listener.setDeaf(false);
    r.play(440, 0.3);
    assert.equal(r.pitches.length, 0, 'nor to its echo');
    r.play(293.33);
    assert.ok(r.pitches.some(Boolean));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
