// Collecting microphone sound and measuring what is missing (js/captureHealth.mjs).
import assert from 'node:assert/strict';
import {
    WORKLET_SOURCE, CHUNK_SAMPLES, audioLoss, newCaptureStats, continueCaptureStats, describeCaptureStats,
} from '../src/js/captureHealth.mjs';

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n      ${e && e.message}`); }
}
console.log('captureHealth');

const RATE = 48000;
const MS = 1000 * CHUNK_SAMPLES / RATE;
const chunks = (n, keep = () => true) => Array.from({ length: n }, (_, i) => ({ samples: CHUNK_SAMPLES, at: 1e6 + i * MS, i }))
    .filter(c => keep(c.i));

test('the worklet passes every sample on, in order, in full chunks', () => {
    let Processor;
    const sent = [];
    class Base { constructor() { this.port = { postMessage: m => sent.push(m) }; } }
    new Function('AudioWorkletProcessor', 'registerProcessor', WORKLET_SOURCE)(Base, (_, P) => { Processor = P; });
    const node = new Processor();
    let n = 0;
    // 128 is the usual quantum; 300 does not divide a chunk.
    for (const size of [...Array(16).fill(128), ...Array(8).fill(300)]) {
        assert.equal(node.process([[Float32Array.from({ length: size }, () => n++)]]), true);
    }
    assert.equal(node.process([[]]), true, 'no input yet is not the end');
    const all = sent.flatMap(m => [...m.samples]);
    assert.equal(all.length, Math.floor(n / CHUNK_SAMPLES) * CHUNK_SAMPLES);
    assert.ok(all.every((v, i) => v === i));
    node.port.onmessage();
    assert.equal(node.process([[]]), false, 'stopped: the browser may release it');
});

test('complete sound has no loss, and lost chunks are their share', () => {
    assert.ok(audioLoss(chunks(470), RATE) < 1e-6);
    assert.ok(Math.abs(audioLoss(chunks(470, i => i % 5 !== 1), RATE) - 0.2) < 0.01);
    assert.ok(Math.abs(audioLoss(chunks(470, i => i < 100 || i > 288), RATE) - 0.4) < 0.01, 'one long hole');
});

test('a declared break is not loss, and too little audio is not judged', () => {
    const c = chunks(470, i => i < 200 || i > 300);
    c[200].afterBreak = true;
    assert.ok(audioLoss(c, RATE) < 1e-6);
    assert.equal(audioLoss(chunks(20), RATE), null);
    assert.equal(audioLoss([], RATE), null);
    assert.equal(audioLoss(chunks(470).map(x => ({ ...x, at: 5 })), RATE), null, 'delivered in one burst');
});

test('figures carry on through a pause and start over for another evening', () => {
    const s = { ...newCaptureStats(1000), windows: 4, lossSum: 0.4, worstLoss: 0.4, skipped: 1, analyses: 2, analysisMsSum: 5000, slowestMs: 3000 };
    assert.equal(continueCaptureStats(s, 60_000), s);
    assert.equal(continueCaptureStats(s, 1000 + 3600_000).windows, 0);
    const d = describeCaptureStats({ ...s, method: 'main', methodNote: 'blocked' });
    assert.equal(d.method, 'on the main thread (blocked)');
    assert.equal(d.loss, '10 % on average, 40 % at worst');
    assert.equal(d.analysis, '2.5 s on average, 3.0 s at worst');
    assert.equal(describeCaptureStats(newCaptureStats(0)), null);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
