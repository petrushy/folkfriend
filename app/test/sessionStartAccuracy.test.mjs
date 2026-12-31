import assert from 'node:assert/strict';
import { sessionStartAccuracy } from './bench/sessionStartAccuracy.mjs';

const tag = (start, ids) => ({ start, end: start + 10, tuneIds: new Set(ids) });
const row = (tuneId, audioStartSeconds, audioEndSeconds, audioAnchorSeconds) =>
    ({ tuneId, audioStartSeconds, audioEndSeconds, audioAnchorSeconds });

const result = sessionStartAccuracy([
    tag(0, []), tag(10, ['1', '2']), tag(20, ['2']), tag(30, ['3']), tag(40, ['4']),
], [
    row(2, 13, 26, 8), // A merged row can count only once, even across a repeat.
    row(3, 39, 45, 34),
    row(4, 50, 60, 45), // First evidence outside the annotated interval.
]);
assert.equal(result.total, 4);
assert.deepEqual(result.playback, {
    matched: 2, early: 1, late: 1, within2: 1, within5: 2, medianAbsolute: 3, p90Absolute: 4,
});
assert.equal(result.firstMatch.medianAbsolute, 6);
assert.equal(result.firstMatch.late, 2);
const missing = sessionStartAccuracy([tag(0, ['1'])], [row(1, 2, 6, null)]);
assert.equal(missing.playback.medianAbsolute, null);
assert.equal(missing.playback.p90Absolute, null);
assert.equal(missing.firstMatch.matched, 1);
