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
    const { setsPlayedInRun } = await import('../src/js/setMembership.mjs');
    const e = id => ({ result: { settingID: 's' + id, setting: { tune_id: id } } });
    const sets = [
        { id: 'r10', name: 'Reels 10', entries: [e(1), e(2)] },
        { id: 'big', name: 'Big', entries: [e(2), e(1), e(3)] },
        { id: 'one', name: 'One', entries: [e(1), e(1)] },
        { id: 'gone', name: 'Gone', deleted: true, entries: [e(1), e(2)] },
        { id: 'odd', name: 'Odd', entries: [e(1), { result: { settingID: 'x' } }] },
    ];
    assert.deepEqual(setsPlayedInRun(sets, [2, 1]), [{ id: 'r10', name: 'Reels 10', exact: true }],
        'a run that is exactly the set, in any order');
    assert.deepEqual(setsPlayedInRun(sets, [1, 2, 3, 4]).map(s => [s.id, s.exact]), [['r10', false], ['big', false]],
        'a run holding whole sets and more');
    assert.deepEqual(setsPlayedInRun(sets, [1, 4]), [],
        'a run with only some of a set\'s tunes does not name it');
    assert.deepEqual(setsPlayedInRun(sets, [1]), [], 'a run of one tune names no set');
    assert.deepEqual(setsPlayedInRun(sets, [1, null]), []);
    console.log('A run names a set only when it played every tune of it.');
}
