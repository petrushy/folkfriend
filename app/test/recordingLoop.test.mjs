// What of a recorded tune is looped. Run: node test/recordingLoop.test.mjs
import assert from 'node:assert/strict';
import { markAt, moveEnd, reachedEnd } from '../src/js/recordingLoop.mjs';

const stretch = { from: 100, to: 200 }, whole = { from: 115, to: 185 };

// Start here, End here, in either order.
assert.deepEqual(markAt(whole, 'from', 130, stretch), { from: 130, to: 185 });
assert.deepEqual(markAt({ from: 130, to: 185 }, 'to', 140, stretch), { from: 130, to: 140 });
assert.deepEqual(markAt(whole, 'to', 140, stretch), { from: 115, to: 140 });
// Past the other end: that one gives way.
assert.deepEqual(markAt({ from: 130, to: 140 }, 'from', 150, stretch), { from: 150, to: 200 });
assert.deepEqual(markAt({ from: 130, to: 140 }, 'to', 120, stretch), { from: 100, to: 120 });
// Never outside the stretch, nor nothing at all.
assert.deepEqual(markAt(whole, 'to', 250, stretch), { from: 115, to: 200 });
assert.equal(markAt(whole, 'from', 199.5, stretch), null);
assert.equal(markAt(whole, 'to', 100.2, stretch), null);

assert.deepEqual(moveEnd({ from: 130, to: 140 }, 'from', -1, stretch), { from: 129.5, to: 140 });
assert.deepEqual(moveEnd({ from: 130, to: 140 }, 'to', 1, stretch), { from: 130, to: 140.5 });
assert.equal(moveEnd({ from: 100, to: 140 }, 'from', -1, stretch), null);
assert.equal(moveEnd({ from: 130, to: 200 }, 'to', 1, stretch), null);
assert.equal(moveEnd({ from: 130, to: 131 }, 'to', -1, stretch), null);

assert.ok(reachedEnd(199.8, 200.05, 200));
assert.ok(!reachedEnd(150, 150.25, 200));
assert.ok(!reachedEnd(120, 200, 200), 'a seek to the end is not playing to it');

console.log('ok: recordingLoop');
