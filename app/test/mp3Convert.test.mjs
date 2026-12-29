// Converting imported recordings to MP3 (js/mp3Convert.mjs), with real lamejs.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src', 'js');
const { channelsToKeep, convertKbps, sameLength, convertBuffer } = await import(path.join(src, 'mp3Convert.mjs'));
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

await test('the bitrate is not below the original until the top one, and fits the limit', () => {
    assert.equal(convertKbps(64000, 1), 96);
    assert.equal(convertKbps(114000, 1), 128);
    assert.equal(convertKbps(140000, 2), 160);
    assert.equal(convertKbps(1411000, 2), 192);
    assert.equal(convertKbps(NaN, 1), 128);
    // Four hours: 192 kbps would be 346 MB.
    assert.equal(convertKbps(1411000, 2, 4 * 3600, 300e6), 160);
});

await test('a length is accepted only when it is the whole recording', () => {
    assert.equal(sameLength(3601, 3600), true);
    assert.equal(sameLength(3000, 3600), false);
    assert.equal(sameLength(0, 1), false);
});

await test('every sample is encoded once, in order, on both channels', async () => {
    const left = tone(25, 440);
    const right = tone(25, 660);
    const { log, createEncoder } = fakeEncoder();
    const progress = [];
    const out = await convertBuffer(buffer(left, right), { createEncoder, bitsPerSecond: 128000, onProgress: d => progress.push(d) });
    assert.deepEqual(log.options, { sampleRate: RATE, channels: 2, kbps: 128 });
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
        createEncoder, bitsPerSecond: 64000, isCancelled: () => log.blocks.length >= 1,
    }), ExportCancelled);
    assert.deepEqual([log.blocks.length, log.finished, log.closed], [1, 0, 1]);
});

await test('stereo through lamejs is a stereo MP3 of the same length', async () => {
    let parts;
    await convertBuffer(buffer(tone(12, 440), tone(12, 660)), {
        bitsPerSecond: 128000,
        createEncoder: async (options) => {
            const e = createMp3Encoder(Mp3Encoder, options);
            return { encode: (...s) => e.encode(...s), finish: () => { parts = e.finish(); } };
        },
    });
    const bytes = Buffer.concat(parts.map(p => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
    // MPEG-1 layer III, 44.1 kHz: walk the frame headers.
    const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    let at = 0;
    let frames = 0;
    while (at + 4 <= bytes.length) {
        assert.equal(bytes[at], 0xff, `frame sync at ${at}`);
        assert.notEqual(bytes[at + 3] >> 6, 3, 'not a mono frame');
        at += Math.floor(144 * KBPS[bytes[at + 2] >> 4] * 1000 / RATE) + ((bytes[at + 2] >> 1) & 1);
        frames++;
    }
    assert.ok(Math.abs(frames * 1152 / RATE - 12) < 0.1, `${frames} frames`);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
