// Converting imported recordings to MP3 (js/mp3Convert.mjs), with real lamejs.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src', 'js');
const {
    channelsToKeep, convertKbps, sameLength, convertBuffer, measureMp3, verifyMp3, largestMp3Bytes, smallestMp3Bytes,
} = await import(path.join(src, 'mp3Convert.mjs'));
const { ExportCancelled } = await import(path.join(src, 'sessionExport.mjs'));
const { createMp3Encoder } = await import(path.join(src, 'mp3Encoder.mjs'));
const { Mp3Encoder } = await import(path.join(here, '..', 'node_modules', '@breezystack', 'lamejs', 'dist', 'lamejs.js'));

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`); }
}

const RATE = 44100;
const tone = (seconds, hz, level = 0.5) =>
    Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => level * Math.sin(2 * Math.PI * hz * i / RATE));
const buffer = (...channels) => ({ sampleRate: RATE, numberOfChannels: channels.length, getChannelData: i => channels[i] });

function fakeEncoder() {
    const log = { options: null, blocks: [], finished: 0, closed: 0 };
    return { log, createEncoder: async (options) => {
        log.options = options;
        return { encode: (...s) => { log.blocks.push(s); }, finish: () => { log.finished++; return 'mp3'; }, close: () => { log.closed++; } };
    } };
}

await test('real stereo is kept; a dead or duplicate channel is not', () => {
    const a = tone(1, 440);
    const b = tone(1, 660);
    const dead = new Float32Array(a.length);
    assert.deepEqual(channelsToKeep([a]), [0]);
    assert.deepEqual(channelsToKeep([a, b]), [0, 1]);
    assert.deepEqual(channelsToKeep([a, dead]), [0]);
    assert.deepEqual(channelsToKeep([dead, b]), [1]);
    assert.deepEqual(channelsToKeep([a, a.slice()]), [0]);
    assert.equal(channelsToKeep([a, b, a]), null);
});

await test('the bitrate is a fixed one per channel count, less only where it would not fit', () => {
    assert.equal(convertKbps(1, 3600), 128);
    assert.equal(convertKbps(2, 3600), 192);
    // Four hours: 192 kbps would be 346 MB.
    assert.equal(convertKbps(2, 4 * 3600, 300e6), 160);
    assert.equal(convertKbps(1, 3 * 3600, 150e6), 96);
    assert.equal(largestMp3Bytes(3600), 86400000);
    assert.equal(smallestMp3Bytes(3600), 43200000);
});

await test('a length is accepted only when it is the whole recording, however long it is', () => {
    assert.equal(sameLength(3 * 3600 + 0.5, 3 * 3600), true);
    assert.equal(sameLength(3 * 3600 - 100, 3 * 3600), false, '1 % of an evening is not a rounding error');
    assert.equal(sameLength(0, 1), false);
});

await test('every sample is encoded once, in order, on both channels', async () => {
    const left = tone(25, 440);
    const right = tone(25, 660);
    const { log, createEncoder } = fakeEncoder();
    const progress = [];
    const out = await convertBuffer(buffer(left, right), { createEncoder, onProgress: d => progress.push(d) });
    assert.deepEqual(log.options, { sampleRate: RATE, channels: 2, kbps: 192 });
    for (const [c, source] of [left, right].entries()) {
        const joined = log.blocks.flatMap(b => Array.from(b[c]));
        assert.equal(joined.length, source.length);
        assert.ok(joined.every((v, i) => v === source[i]));
    }
    assert.ok(left.length > 0, 'a block handed to a worker is a copy: the source is intact');
    assert.deepEqual(progress, [10, 20, 25]);
    assert.deepEqual([out.result, out.seconds, log.closed], ['mp3', 25, 1]);
});

await test('cancelling stops at the next block, finishes nothing and closes the encoder', async () => {
    const { log, createEncoder } = fakeEncoder();
    await assert.rejects(convertBuffer(buffer(tone(25, 440)), {
        createEncoder, isCancelled: () => log.blocks.length >= 1,
    }), ExportCancelled);
    assert.deepEqual([log.blocks.length, log.finished, log.closed], [1, 0, 1]);
});

async function realMp3(...channels) {
    let parts;
    await convertBuffer(buffer(...channels), {
        createEncoder: async (options) => {
            const e = createMp3Encoder(Mp3Encoder, options);
            return { encode: (...s) => e.encode(...s), finish: () => { parts = e.finish(); } };
        },
    });
    return new Blob(parts, { type: 'audio/mpeg' });
}
const stereo = await realMp3(tone(60, 440), tone(60, 660));
// Hears whatever whole frames it is given, as a browser does.
const heard = [];
const decode = async (blob) => {
    const { seconds } = await measureMp3(blob);
    heard.push(seconds);
    return { duration: seconds };
};

await test('stereo through lamejs is a stereo MP3 of the same length', async () => {
    const { seconds, offsets, complete } = await measureMp3(stereo);
    const bytes = new Uint8Array(await stereo.arrayBuffer());
    assert.equal(complete, true);
    assert.ok(Math.abs(seconds - 60) < 0.1, `${seconds} s`);
    assert.ok(offsets.every(at => bytes[at] === 0xff && bytes[at + 3] >> 6 !== 3), 'no mono frames');
    assert.ok(stereo.size > 1024 * 1024, 'longer than one read, so frames cross the boundary');
});

await test('a whole MP3 passes, and is decoded at its start, middle and end', async () => {
    heard.length = 0;
    await verifyMp3(stereo, 60, decode);
    assert.equal(heard.length, 3);
    await verifyMp3(await realMp3(tone(2, 440)), 2, decode);
});

await test('a truncated, damaged, short or undecodable MP3 is refused, however good its beginning', async () => {
    const { offsets } = await measureMp3(stereo);
    const cuts = {
        'cut inside a frame': stereo.slice(0, stereo.size - 100),
        'cut between frames': stereo.slice(0, offsets[offsets.length - 40]),
        'a hole in the middle': new Blob([stereo.slice(0, offsets[900]), stereo.slice(offsets[950])]),
        'zeroes in the middle': new Blob([stereo.slice(0, 700000), new Uint8Array(5000), stereo.slice(705000)]),
        'nothing': new Blob([]),
    };
    for (const [name, blob] of Object.entries(cuts)) {
        await assert.rejects(verifyMp3(blob, 60, decode), /not complete/, name);
    }
    let n = 0;
    await assert.rejects(verifyMp3(stereo, 60, async () => ({ duration: ++n < 3 ? 5.2 : 0.1 })), /read back/,
        'the end does not decode');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
