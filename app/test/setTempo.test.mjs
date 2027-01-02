import test from 'node:test';
import assert from 'node:assert/strict';
import { setPulse } from '../src/js/setTempo.mjs';

const pulses = tunes => tunes.map((_, i) => setPulse(tunes, i));
const reel = { dance: 'reel', usual: 180, stated: null };

test('a tempo written in a later tune does not change the tempo of the set', () => {
    assert.deepEqual(pulses([reel, { ...reel, stated: 240 }, reel]), [180, 180, 180]);
});
test('the whole set goes at the tempo its first tune states', () => {
    assert.deepEqual(pulses([{ ...reel, stated: 150 }, reel, { ...reel, stated: 240 }]), [150, 150, 150]);
});
test('tunes of one type keep one pulse however the meter is written', () => {
    assert.deepEqual(pulses([{ dance: 'gånglåt', usual: 120, stated: null }, { dance: 'Gånglåt', usual: 180, stated: null }]), [120, 120]);
});
test('another type keeps its usual pulse, scaled with the set', () => {
    const polka = { dance: 'polka', usual: 120, stated: null };
    assert.deepEqual(pulses([{ dance: 'jig', usual: 180, stated: null }, polka]), [180, 120]);
    assert.deepEqual(pulses([{ dance: 'jig', usual: 180, stated: 90 }, polka]), [90, 60]);
    assert.deepEqual(pulses([{ dance: '', usual: 180, stated: null }, { dance: '', usual: 120, stated: null }]), [180, 120]);
});
