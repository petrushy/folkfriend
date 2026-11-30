import assert from 'node:assert/strict';
import { indexSetsBySetting } from '../src/js/setMembership.mjs';
const entry = (tuneID, settingID) => ({ id: settingID, result: { settingID, setting: { tune_id: tuneID } } });
const sets = [
    { id: 'a', name: 'A', entries: [entry('1', '10'), entry('1', '11'), entry('1', '10')] },
    { id: 'b', name: 'B', entries: [entry('2', '20')] },
    { id: 'c', name: 'C', entries: [entry('1', '12')] },
    { id: 'd', name: 'D', entries: [entry('1', 10)] },
    { id: 'deleted', deleted: true },
];
const index = indexSetsBySetting(sets);
assert.deepEqual(index['10'], [{ id: 'a', name: 'A' }, { id: 'd', name: 'D' }]);
assert.deepEqual(index['11'], [{ id: 'a', name: 'A' }]);
assert.deepEqual(index['12'], [{ id: 'c', name: 'C' }]);
assert.equal(index['unknown'], undefined);
assert.equal(index['10'].some(s => s.id === 'c'), false, 'another setting of the same tune is not membership');
console.log('Set membership is exact to settingID, deduplicated and contains names only.');

{
    const { indexSetsByTune } = await import('../src/js/setMembership.mjs');
    const byTune = indexSetsByTune(sets);
    assert.deepEqual(byTune['1'], [{ id: 'a', name: 'A' }, { id: 'c', name: 'C' }, { id: 'd', name: 'D' }],
        'any setting of the tune counts, each set listed once');
    assert.deepEqual(byTune['2'], [{ id: 'b', name: 'B' }]);
    assert.equal(byTune['3'], undefined);
    assert.deepEqual(Object.keys(indexSetsByTune([{ id: 'x', name: 'X', entries: [{ result: { settingID: '1' } }] }])), [],
        'an entry with no tune id is skipped, not indexed under "undefined"');
    console.log('Set membership by tune covers every setting of the tune.');
}

{
    const { indexSetsByTune, setsCommonToTunes } = await import('../src/js/setMembership.mjs');
    const e = id => ({ result: { settingID: 's' + id, setting: { tune_id: id } } });
    const byTune = indexSetsByTune([
        { id: 'r10', name: 'Reels 10', entries: [e(1), e(2)] },
        { id: 'big', name: 'Big', entries: [e(2), e(1), e(3)] },
        { id: 'one', name: 'One', entries: [e(1)] },
    ]);
    assert.deepEqual(setsCommonToTunes(byTune, [1, 2]).map(s => s.id), ['r10', 'big'], 'every set holding all of the run');
    assert.deepEqual(setsCommonToTunes(byTune, [1, 2, 4]), [], 'a tune in no set means no common set');
    assert.deepEqual(setsCommonToTunes(byTune, [1]), [], 'a run of one has nothing to share');
    assert.deepEqual(setsCommonToTunes(byTune, [1, null]), []);
    console.log('Sets common to a run hold every one of its tunes.');
}
