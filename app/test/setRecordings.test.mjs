// Which saved sessions hold a recording of a whole set (src/js/setRecordings.mjs).
import assert from 'node:assert/strict';
import { indexRecordingsBySet } from '../src/js/setRecordings.mjs';

const set = (id, ...tunes) => ({ id, name: id, entries: tunes.map(t => ({ result: { setting: { tune_id: t } } })) });
// Played back to back, a minute each. '|' is a break.
function session(id, tunes, startedAt = 1) {
    let at = 0; const rows = [];
    for (const t of tunes) {
        if (t === '|') { at += 300; continue; }
        rows.push({ tuneId: t, startSeconds: at, endSeconds: at + 60, audioStartSeconds: at, audioEndSeconds: at + 60 });
        at += 60;
    }
    return { id, name: id, startedAt, tunes: rows };
}
const ids = (s, sessions, ...rest) => (indexRecordingsBySet([s], sessions, ...rest).get(s.id) || []).map(e => `${e.sessionId}:${e.detectionIds.map(x => x.slice(6))}`);

assert.deepEqual(ids(set('a', 1, 2), [session('s', ['9', '1', '2', '8'])]), ['s:1,2'], 'only the set, ids as text or number');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['2', '1'])]), ['s:0,1'], 'in the order it was played');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '|', '2'])]), [], 'not across a break');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1'])]), [], 'not half a set');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '7', '2'])]), ['s:0,1,2'], 'one tune recognised wrongly in the middle');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '7', '8', '2'])]), []);
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '7', '2', '|', '1', '2', '1'])]), ['s:0,1,2'], 'one entry per session');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '2', '1'])]), ['s:0,1,2'], 'back to the first tune at the end');
assert.deepEqual(ids(set('a', 1, 2), [session('old', ['1', '2'], 1), session('new', ['1', '2'], 2)]), ['new:0,1', 'old:0,1']);
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '2'])], () => false), [], 'audio that is not here');
assert.deepEqual(ids(set('a', 1, 2), [session('s', ['1', '2'])], () => true, (_, t) => t.tuneId !== '2'), [], 'a tune that was muted');
const silent = session('s', ['1', '2']); delete silent.tunes[1].audioStartSeconds;
assert.deepEqual(ids(set('a', 1, 2), [silent]), [], 'recorded only in part');
assert.deepEqual(ids(set('a', 1), [session('s', ['1'])]), [], 'one tune is not a set');
const [entry] = indexRecordingsBySet([set('a', 1, 2)], [session('s', ['9', '1', '2', '1'])]).get('a');
assert.deepEqual(entry.firstOf, { 1: 'saved-1', 2: 'saved-2' });
console.log('Recordings of a set are found by its tunes, in one go, with sound.');
