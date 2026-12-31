// Silence in a recording: what can be removed, and the clock shown afterwards.
import assert from 'node:assert/strict';
import { firstSound, fromShown, removablePieces, removedSilence, toShown } from '../src/js/mutedAudio.mjs';

let failed = 0;
function test(name, fn) {
    try { fn(); console.log(`  ✓ ${name}`); } catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const piece = (index, startSeconds, durationSeconds = 60) => ({ index, startSeconds, durationSeconds });
// As recorded on 30 Dec 2026: the mute ends 0.055 s before its last piece does.
const evening = {
    finalizedAt: 1,
    mutedRanges: [{ from: 218.833, to: 8798.346 }],
    segments: [piece(3, 180), piece(4, 240), piece(5, 300, 16.245), piece(6, 316.246, 8482.155), piece(7, 8798.401, 39.36)],
};
const indices = m => removablePieces(m).map(p => p.index);

test('only pieces that are silent throughout can go', () => {
    assert.deepEqual(indices(evening), [4, 5, 6]);
});
test('nothing goes while recording, from a copy in the cloud, or when it would be everything', () => {
    assert.deepEqual(indices({ ...evening, finalizedAt: null }), []);
    assert.deepEqual(indices({ ...evening, cloudSchema: 1 }), []);
    assert.deepEqual(indices({ ...evening, mutedRanges: [{ from: 0, to: null }] }), []);
    assert.deepEqual(indices({ ...evening, mutedRanges: undefined }), []);
    assert.deepEqual(indices(null), []);
});
test('what was removed is one cut, and a break between tunes is not one', () => {
    const m = { ...evening, pruned: [...removablePieces(evening), piece(1, 60)] };
    const cuts = removedSilence(m);
    assert.equal(cuts.length, 1);
    assert.equal(cuts[0].from, 240);
    assert.ok(Math.abs(cuts[0].to - 8798.401) < 1e-6);
});
test('the shown clock closes up, and goes back to a moment with sound', () => {
    const cuts = [{ from: 100, to: 200 }, { from: 250, to: 300 }];
    assert.deepEqual([50, 100, 150, 200, 240, 270, 310].map(s => toShown(s, cuts)), [50, 100, 100, 100, 140, 150, 160]);
    assert.deepEqual([50, 100, 140, 150, 160].map(s => fromShown(s, cuts)), [50, 200, 240, 300, 310]);
    assert.equal(fromShown(7, []), 7);
});
test('the first sound of a tune', () => {
    const muted = [{ from: 100, to: 200 }];
    assert.equal(firstSound(50, 150, muted), 50);
    assert.equal(firstSound(120, 180, muted), null);
    assert.equal(firstSound(120, 260, muted), 200);
    assert.equal(firstSound(300, 300, muted), 300);
    assert.equal(firstSound(120, 260, [{ from: 100, to: null }]), null);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
