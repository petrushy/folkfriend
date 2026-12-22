// The line marking of a recording (js/recordingPosition.mjs), with the real
// follower on the far side: simulated audio whose samples ARE the session time,
// so the fake transcriber can answer with what was really being played there.
//
// Run with:  node app/test/recordingPosition.test.mjs
import assert from 'node:assert/strict';
import {
    RecordingPosition, nextWindow, isJump, AHEAD_SECONDS, WINDOW_SECONDS, STEP_SECONDS,
    MAX_WHOLE_SECONDS, NOTE_TOO_LONG, NOTE_FAILED, NOTE_FINDING,
} from '../src/js/recordingPosition.mjs';
import { ScoreFollower } from '../src/js/scoreFollower.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++; console.error(`  ✗ ${name}\n      ${e.stack.split('\n').slice(0, 4).join('\n      ')}`);
    }
}

// 160 quavers, non-repeating, on 4 lines; played at 5 quavers a second.
const PACE = 5;
const STORED = (() => {
    let x = 5, out = '';
    for (let i = 0; i < 160; i++) { x = (x * 1103515245 + 12345) % 2147483648; out += 'opqrstuvwxyz'[x % 12]; }
    return out;
})();
const TIMELINE = {
    totalMs: 32000, lineCount: 4,
    events: Array.from({ length: 160 }, (_, i) => ({ milliseconds: i * 200, line: Math.floor(i / 40) })),
};
const RATE = 100;

function harness({ total = 600, wholeFile = false, segments = null, transcribe = null, decode = null } = {}) {
    let wall = 0;
    const state = { sessionId: 's', seconds: 0, rate: 1, playing: true, manifest: {
        tracks: [{ index: 0, startSeconds: 0, durationSeconds: total, wholeFile }],
        segments: segments || Array.from({ length: Math.ceil(total / 60) }, (_, i) => ({
            index: i, trackIndex: 0, startSeconds: i * 60, durationSeconds: Math.min(60, total - i * 60) })),
    } };
    const calls = { clips: [], windows: [], emits: 0 };
    let hidden = false;
    let wake = null;
    const deps = {
        state: () => state,
        async buildClip(id, from, to) {
            calls.clips.push([from, to]);
            const [a, b] = wholeFile ? [0, total] : [Math.floor(from), Math.min(total, Math.ceil(to))];
            return { blob: [a, b], startSeconds: a, endSeconds: b, trackStartSeconds: 0 };
        },
        playsWhole: t => !!t.wholeFile,
        async decode([a, b]) {
            if (decode) decode([a, b]);
            const data = Float32Array.from({ length: Math.round((b - a) * RATE) }, (_, i) => a + i / RATE);
            return { sampleRate: RATE, numberOfChannels: 1, getChannelData: () => data };
        },
        async transcribe(pcm) {
            const from = pcm[0], to = pcm[pcm.length - 1];
            calls.windows.push([from, to]);
            if (transcribe) return transcribe(from, to);
            let contour = '';
            for (let q = Math.ceil(from * PACE); q < Math.floor(to * PACE); q++) contour += STORED[q % 160];
            return { error: null, contour };
        },
        emit: () => { calls.emits++; },
        now: () => wall,
        sleep: ms => new Promise(r => { wake = { r, at: wall + ms }; }),
        visible: () => !hidden,
    };
    const settle = () => new Promise(r => setImmediate(r));
    return {
        state, calls, deps, reader: new RecordingPosition(deps),
        hide(v) { hidden = v; },
        settle,
        async advance(seconds, each = null) {
            for (let i = 0; i < seconds * 4; i++) {
                wall += 250;
                if (state.playing) state.seconds += 0.25 * state.rate;
                if (wake && wake.at <= wall) { const w = wake; wake = null; w.r(); }
                await settle();
                if (each) each();
            }
        },
    };
}

// The view's half: a follower that starts over when the recording jumps.
function view(reader) {
    const follower = new ScoreFollower();
    let epoch = null;
    return () => {
        if (epoch !== reader.epoch) { epoch = reader.epoch; follower.reset(); }
        return follower.update({ position: reader.position, storedContour: STORED, timeline: TIMELINE, nowMs: reader.nowMs(), readAhead: true });
    };
}
const trueLine = s => Math.floor(((s * PACE) % 160) / 40);

// Share of quarter-seconds with the right line, and how many had none.
async function score(h, look, seconds) {
    let right = 0, none = 0, n = 0;
    await h.advance(seconds, () => {
        const { line } = look();
        n++;
        if (line === null) none++; else if (line === trueLine(h.state.seconds)) right++;
    });
    return { right: right / n, none };
}

console.log('\nline marking for a recording');

await test('the right line is marked, through the tune coming round again', async () => {
    const h = harness();
    h.reader.start();
    const { right, none } = await score(h, view(h.reader), 80);
    assert.ok(right > 0.93, `right ${right}`);
    assert.ok(none <= 2, `nothing marked for ${none} quarter-seconds`);
});

await test('slowed down and at double speed it is as right', async () => {
    for (const rate of [0.5, 2]) {
        const h = harness();
        h.state.rate = rate;
        h.reader.start();
        const { right } = await score(h, view(h.reader), 60);
        assert.ok(right > 0.93, `rate ${rate}: right ${right}`);
    }
});

await test('a jump back or forward finds the new place at once', async () => {
    const h = harness();
    h.reader.start();
    const look = view(h.reader);
    await h.advance(20, look);
    for (const target of [300, 10]) {
        h.state.seconds = target;
        const { right, none } = await score(h, look, 10);
        assert.ok(right > 0.9 && none <= 3, `to ${target}: right ${right}, none ${none}`);
    }
});

await test('a window read before a jump is not used after it', async () => {
    let release;
    const h = harness({ transcribe: () => new Promise(r => { release = () => r({ error: null, contour: STORED.slice(0, 40) }); }) });
    h.reader.start();
    await h.settle();
    h.state.seconds = 200;
    release();
    await h.settle();
    assert.equal(h.reader.position, null);
    assert.equal(h.reader.epoch, 1);
});

await test('paused, it finds the place once and then does nothing', async () => {
    const h = harness();
    h.state.playing = false;
    h.state.seconds = 100;
    h.reader.start();
    await h.advance(20);
    assert.equal(h.calls.windows.length, 1);
    assert.equal(view(h.reader)().line, trueLine(100));
    await h.advance(60);
    assert.equal(h.calls.windows.length, 1, 'a long pause is not a jump');
    assert.equal(view(h.reader)().line, trueLine(100), 'and the line does not run on');
});

await test('the audio is decoded in blocks, not once per window', async () => {
    const h = harness();
    h.reader.start();
    await h.advance(60);
    assert.ok(h.calls.windows.length >= 15, `${h.calls.windows.length} windows`);
    assert.ok(h.calls.clips.length <= 5, `${h.calls.clips.length} reads`);
    for (const [from, to] of h.calls.clips) assert.ok(to - from <= 31);
});

await test('a hidden page reads nothing; stopping drops everything', async () => {
    const h = harness();
    h.hide(true);
    h.reader.start();
    await h.advance(10);
    assert.equal(h.calls.windows.length, 0);
    h.hide(false);
    await h.advance(5);
    assert.ok(h.calls.windows.length > 0);
    const n = h.calls.windows.length;
    h.reader.stop();
    await h.advance(20);
    assert.equal(h.calls.windows.length, n);
    assert.equal(h.reader._block, null);
    assert.equal(h.reader.position, null);
});

await test('a window never reaches across a hole in the recording', async () => {
    const h = harness({ segments: [
        { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 60 },
        { index: 3, trackIndex: 0, startSeconds: 180, durationSeconds: 60 }] });
    h.state.seconds = 50;
    h.reader.start();
    await h.advance(9);
    h.state.seconds = 181;
    await h.advance(5);
    for (const [from, to] of h.calls.windows) assert.ok(to <= 60.01 || from >= 180, `${from}–${to}`);
    assert.ok(h.reader.position && h.reader.position.readAt > 180000);
});

await test('an imported file that must be decoded whole is, once, when short', async () => {
    const h = harness({ total: 120, wholeFile: true });
    h.reader.start();
    const { right } = await score(h, view(h.reader), 60);
    assert.ok(right > 0.93, `right ${right}`);
    assert.equal(h.calls.clips.length, 1);
});

await test('and is refused, with a reason, when it would not fit in memory', async () => {
    const h = harness({ total: MAX_WHOLE_SECONDS + 60, wholeFile: true });
    const warn = console.warn;
    console.warn = () => {};
    h.reader.start();
    await h.advance(10);
    console.warn = warn;
    assert.equal(h.calls.clips.length, 0, 'never read');
    assert.equal(h.reader.note, NOTE_TOO_LONG);
});

await test('a browser refusing a piece from mid-track gets the part from its start', async () => {
    const h = harness({ decode: ([a]) => { if (a > 0) throw new Error('unsupported'); } });
    h.state.seconds = 100;
    h.reader.start();
    const { right } = await score(h, view(h.reader), 40);
    assert.ok(right > 0.9, `right ${right}`);
    assert.equal(h.calls.clips.length, 2);
});

await test('audio that cannot be read gives up and says so, until the next jump', async () => {
    let broken = true;
    const h = harness({ decode: () => { if (broken) throw new Error('unreadable'); } });
    const warn = console.warn;
    console.warn = () => {};
    h.reader.start();
    assert.equal(h.reader.note, NOTE_FINDING);
    await h.advance(30);
    console.warn = warn;
    const reads = h.calls.clips.length;
    assert.ok(reads <= 6, `${reads} reads`);
    assert.equal(h.reader.note, NOTE_FAILED);
    broken = false;
    h.state.seconds = 200;
    await h.advance(3);
    assert.equal(h.reader.note, '');
    assert.ok(h.reader.position);
});

await test('windows and jumps, by the numbers', () => {
    const part = { startSeconds: 0, endSeconds: 100 };
    assert.deepEqual(nextWindow(50, part, null), { from: 45 + AHEAD_SECONDS - WINDOW_SECONDS + 5, to: 55 });
    assert.equal(nextWindow(50, part, 55), null);
    assert.equal(nextWindow(53, part, 55).to, 55 + STEP_SECONDS);
    assert.equal(nextWindow(80, part, 55).to, 85, 'behind: straight to the newest');
    assert.equal(nextWindow(99, part, null).to, 100);
    assert.equal(nextWindow(1, { startSeconds: 0, endSeconds: 3 }, null), null, 'too short');
    assert.ok(isJump(10, 5, 250));
    assert.ok(isJump(10, 25, 250));
    assert.ok(!isJump(10, 10.5, 250, 2));
    assert.ok(!isJump(10, 10, 60000));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
