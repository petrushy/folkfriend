// The microphone level meter's scale (src/js/volumeMeter.mjs).
//
// What matters is the bottom end: a quiet but working microphone must light
// something, and "quiet" must look different from "nothing arriving".

import assert from 'node:assert/strict';

import {
    meterReading,
    ledBand,
    LED_COUNT,
    DB_FLOOR,
    DB_CEIL,
    SILENT_RMS,
} from '../src/js/volumeMeter.mjs';

const fromDb = db => Math.pow(10, db / 20);

let passed = 0;
function check(label, fn) {
    fn();
    passed++;
    void label;
}

check('the scale is pinned: -65 to -5 dBFS over 8 LEDs', () => {
    // A deliberate change to these should have to touch this test.
    assert.equal(DB_FLOOR, -65);
    assert.equal(DB_CEIL, -5);
    assert.equal(LED_COUNT, 8);
});

check('no signal and digital silence light nothing and are not faint', () => {
    assert.deepEqual(meterReading(0), { lit: 0, faint: false });
    assert.deepEqual(meterReading(SILENT_RMS), { lit: 0, faint: false });
    assert.deepEqual(meterReading(NaN), { lit: 0, faint: false });
});

check('a signal below the floor shows LED 1 faint, not nothing', () => {
    assert.deepEqual(meterReading(fromDb(-80)), { lit: 0, faint: true });
    assert.deepEqual(meterReading(fromDb(-65.5)), { lit: 0, faint: true });
});

check('anything at the floor lights LED 1 (no rounding up to it)', () => {
    assert.deepEqual(meterReading(fromDb(-65)), { lit: 1, faint: false });
    assert.deepEqual(meterReading(fromDb(-58)), { lit: 1, faint: false });
});

check('the old scale\'s blind spot (-50 dBFS showed nothing) now lights', () => {
    assert.ok(meterReading(fromDb(-50)).lit >= 2);
});

check('each LED is 7.5 dB', () => {
    assert.equal(meterReading(fromDb(-57.4)).lit, 2);
    assert.equal(meterReading(fromDb(-20)).lit, 7);
    assert.equal(meterReading(fromDb(-12.4)).lit, 8);
});

check('the meter saturates at 8, up to full scale', () => {
    assert.equal(meterReading(fromDb(-5)).lit, 8);
    assert.equal(meterReading(1).lit, 8);
});

check('the level never goes down as the signal goes up', () => {
    let prev = -1;
    for (let db = -90; db <= 0; db += 0.25) {
        const { lit, faint } = meterReading(fromDb(db));
        const score = lit + (faint ? 0.5 : 0);
        assert.ok(score >= prev, `at ${db} dB`);
        prev = score;
    }
});

check('colours: green to LED 5, amber 6-7, red 8', () => {
    assert.deepEqual(
        [1, 2, 3, 4, 5, 6, 7, 8].map(ledBand),
        ['low', 'low', 'low', 'low', 'low', 'mid', 'mid', 'high'],
    );
});

console.log(`volumeMeter: ${passed} tests passed`);
