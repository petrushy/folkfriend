// The preferred source (Settings): a slight advantage, never more than that.
//
// Run with:  node app/test/biasResults.test.mjs
import assert from 'node:assert/strict';
import { biasResultsTowardSource, preferSourceAmongSameNames, SOURCE_BIAS } from '../src/js/biasResults.mjs';

const r = (id, score, dataset, name = `tune-${id}`) =>
    ({ setting_id: id, display_name: name, score, setting: { tune_id: id, dataset } });
const ids = results => results.map(x => x.setting_id);

// A near tie goes to the preferred source, with the real scores kept.
{
    const input = [r(1, 0.70, 'thesession'), r(2, 0.67, 'folkwiki'), r(3, 0.66, 'thesession')];
    const out = biasResultsTowardSource(input, 'folkwiki');
    assert.deepEqual(ids(out), [2, 1, 3]);
    assert.equal(out[0].score, 0.67);
    assert.deepEqual(ids(input), [1, 2, 3], 'input not mutated');
}

// A clearly better match still wins.
assert.deepEqual(ids(biasResultsTowardSource(
    [r(1, 0.70, 'thesession'), r(2, 0.70 - SOURCE_BIAS - 0.01, 'folkwiki')], 'folkwiki')), [1, 2]);

// No preference, or nothing from that source: the same array back.
{
    const input = [r(1, 0.7, 'thesession'), r(2, 0.69, 'folkwiki')];
    assert.equal(biasResultsTowardSource(input, ''), input);
    assert.equal(biasResultsTowardSource(input, undefined), input);
    assert.equal(biasResultsTowardSource(input, 'norbeck'), input);
    assert.equal(biasResultsTowardSource(null, 'norbeck'), null);
}

// A result too weak to count must not displace one that does count.
assert.deepEqual(ids(biasResultsTowardSource(
    [r(1, 0.41, 'thesession'), r(2, 0.39, 'folkwiki')], 'folkwiki', 0.40)), [1, 2]);

// Equal ranks keep the search's own order.
assert.deepEqual(ids(biasResultsTowardSource(
    [r(1, 0.6, 'folkwiki'), r(2, 0.6, 'folkwiki'), r(3, 0.6, 'thesession')], 'folkwiki')), [1, 2, 3]);

// Name search: only among the same name, never past a better name match.
{
    const n = (id, name, dataset) => r(id, undefined, dataset, name);
    const input = [n(1, 'Polska', 'thesession'), n(2, 'Polska från Orsa', 'thesession'),
        n(3, 'polska', 'folkwiki'), n(4, 'Polska från Orsa', 'folkwiki')];
    assert.deepEqual(ids(preferSourceAmongSameNames(input, 'folkwiki')), [3, 1, 4, 2]);
    assert.equal(preferSourceAmongSameNames(input, ''), input);
    assert.deepEqual(preferSourceAmongSameNames([], 'folkwiki'), []);
}

console.log('biasResults: all passed');
