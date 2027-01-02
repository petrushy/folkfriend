// The metronome in a played tune must fall on the score's beats, pickups and
// repeats included.
import assert from 'node:assert/strict';
import { mixClicks, tuneClicks } from '../src/js/tuneClicks.mjs';

let failed = 0;
function test(name, fn) {
    try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n  ${e.message}`); }
}
// '>' marks the first beat of a bar. A whole note lasts 4 s here.
const clicks = (meter, starts, end, whole = 4) => tuneClicks(meter, starts, end, whole)
    .map(c => `${Number(c.seconds.toFixed(3))}${c.accent ? '>' : ''}`).join(' ');

test('full bars', () => {
    assert.equal(clicks('4/4', [0, 4], 8), '0> 1 2 3 4> 5 6 7');
    assert.equal(clicks('4/4', [0], 2, 2), '0> 0.5 1 1.5');
});
test('a jig counts dotted quarters, and an additive meter its groups', () => {
    assert.equal(clicks('6/8', [0, 3], 6), '0> 1.5 3> 4.5');
    assert.equal(clicks('2+2+3/16', [0], 1.75), '0> 0.5 1');
});
test('a pickup leads into the first bar', () => {
    assert.equal(clicks('4/4', [0, 0.5], 4.5), '0.5> 1.5 2.5 3.5');
    assert.equal(clicks('4/4', [0, 1], 5), '0 1> 2 3 4');
    assert.equal(clicks('4/4', [0, 1.5], 5.5), '0.5 1.5> 2.5 3.5 4.5');
});
test('a short last bar and the pickup of the repeat are one bar', () => {
    // |:D|EFGA B4|A4 F2D:| as abcjs plays it
    assert.equal(clicks('4/4', [0, 0.5, 4.5, 8, 8.5, 12.5], 16),
                 '0.5> 1.5 2.5 3.5 4.5> 5.5 6.5 7.5 8.5> 9.5 10.5 11.5 12.5> 13.5 14.5 15.5');
});
test('a pickup after a full bar belongs to the bar that follows', () => {
    assert.equal(clicks('4/4', [0, 4, 5], 9), '0> 1 2 3 4 5> 6 7 8');
});
test('bars timed a little off are still full bars', () => {
    assert.equal(clicks('4/4', [0, 3.9999, 8.0001], 12), '0> 1 2 3 4> 5 6 7 8> 9 10 11');
});
test('no regular bar, no clicks', () => {
    assert.equal(clicks('none', [0], 4), '');
    assert.equal(clicks('4/4', [], 0), '');
});
test('clicks are added to the sound, and stay inside it', () => {
    const data = new Float32Array(4000).fill(0.1);
    mixClicks({ sampleRate: 1000, numberOfChannels: 1, getChannelData: () => data }, [{ seconds: 1, accent: true }, { seconds: 3.999, accent: false }]);
    assert.ok(Math.abs(data[999] - 0.1) < 1e-6 && data.slice(1000, 1040).some(x => Math.abs(x - 0.1) > 0.05));
    assert.ok(data.every(Number.isFinite));
});
process.exit(failed ? 1 : 0);
