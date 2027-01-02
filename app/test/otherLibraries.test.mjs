// Finding a tune in the other databases (src/js/otherLibraries.mjs), and the
// rule the button must keep: an answer to an older question is never shown.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { NameMatcher, combineMatches, describeMatch, MAX_MATCHES } from '../src/js/otherLibraries.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = path.join(here, '.tmp-other-libraries');

let failed = 0;
let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.log(`  ✗ ${name}\n      ${e.message}`);
    }
}

const similar = (tune_id, score, setting_id = `s${tune_id}`) => ({ tune_id, setting_id, score });

await test('a name is matched through its spelling and its tune type', () => {
    const matcher = new NameMatcher(["The Sailor's Hornpipe", 'Polska']);
    matcher.add(1, ['sailor’s, the']);
    matcher.add(2, ['something else', 'sailors']);
    matcher.add(3, ['polska']);
    assert.deepEqual(matcher.tuneIDs(), ['1', '2'], 'a bare tune type is not a name');
});

await test('a name that many tunes carry identifies none of them', () => {
    const matcher = new NameMatcher(['Gan Ainm', 'The Banshee']);
    for (let i = 0; i < 6; i++) matcher.add(i, ['gan ainm']);
    matcher.add(50, ['banshee, the']);
    assert.deepEqual(matcher.tuneIDs(), ['50']);
});

await test('melody comes before a shared name, and a shared name settles the rest', () => {
    const ids = combineMatches({
        melody: [similar('a', 0.95), similar('b', 0.8), similar('c', 0.65)],
        named: [similar('b', 0.8), similar('d', 0.2)],
        nameIDs: ['b', 'd', 'e'],
    }).map(m => m.tuneID);
    assert.deepEqual(ids, ['b', 'a', 'c', 'd', 'e']);
});

await test('a tune found both ways is listed once, with the setting that matched', () => {
    const [match, ...rest] = combineMatches({
        melody: [similar('b', 0.8, '12')], named: [similar('b', 0.8, '12')], nameIDs: ['b'],
    });
    assert.equal(rest.length, 0);
    assert.deepEqual(match, { tuneID: 'b', settingID: '12', score: 0.8, sameName: true });
});

await test('the list is bounded', () => {
    const melody = Array.from({ length: 30 }, (_, i) => similar(String(i), 0.9));
    assert.equal(combineMatches({ melody }).length, MAX_MATCHES);
});

await test('a name alone is not called the same tune', () => {
    assert.equal(describeMatch({ score: 0.2, sameName: true }), 'same name, melody differs');
    assert.equal(describeMatch({ score: 0.62, sameName: false }), 'similar melody');
    assert.equal(describeMatch({ score: 0.9, sameName: true }), 'same name, same melody');
});

// --- the component --------------------------------------------------------

await mkdir(tmpDir, { recursive: true });
const sfc = await readFile(path.join(here, '..', 'src', 'components', 'OtherLibrariesButton.vue'), 'utf8');
let source = sfc.slice(sfc.indexOf('<script>') + '<script>'.length, sfc.indexOf('</script>'));
await writeFile(path.join(tmpDir, 'fake-backend.mjs'), `
export const asked = [];
export default {
    otherLibraryMatches: tune => new Promise((resolve, reject) => asked.push({ tune, resolve, reject })),
    getDatasetInventory: async () => ({ datasets: { mine: { label: 'My own file' } } }),
};`);
for (const [from, to] of [
    ["from '@/services/backend.js'", "from './fake-backend.mjs'"],
    ["import utils from '@/js/utils.js'", 'const utils = { parseDisplayableName: s => s }'],
    ["from '@/js/chordVersion.mjs'", `from '${path.join(here, '../src/js/chordVersion.mjs')}'`],
    ["from '@/js/source.mjs'", `from '${path.join(here, '../src/js/source.mjs')}'`],
    ["from '@/js/otherLibraries.mjs'", `from '${path.join(here, '../src/js/otherLibraries.mjs')}'`],
    ["import { mdiBookSearchOutline } from '@mdi/js'", "const mdiBookSearchOutline = ''"],
]) {
    assert.ok(source.includes(from), `expected ${from}`);
    source = source.replace(from, to);
}
await writeFile(path.join(tmpDir, 'button.mjs'), source);
const { default: component } = await import(path.join(tmpDir, 'button.mjs'));
const { asked } = await import(path.join(tmpDir, 'fake-backend.mjs'));
function mount(props) {
    asked.length = 0;
    return Object.assign({ names: [], contour: '', dataset: '' }, component.data(), component.methods, props);
}

await test('an older answer never replaces a newer one', async () => {
    const vm = mount({ dataset: 'thesession', contour: 'abc' });
    const first = vm.show();
    vm.contour = 'def';
    const second = vm.show();
    asked[1].resolve({ searched: ['folkwiki'], matches: [{ tuneID: 'new', abc: '"Am"A "G"B' }] });
    await second;
    asked[0].resolve({ searched: ['folkwiki'], matches: [{ tuneID: 'old', abc: '' }] });
    await first;
    assert.deepEqual(vm.matches, [{ tuneID: 'new', hasChords: true }]);
    assert.equal(vm.loading, false);
});

await test('a failed search says so, and is not shown as "nothing found"', async () => {
    const vm = mount({});
    const shown = vm.show();
    asked[0].reject(new Error('worker'));
    await shown;
    assert.equal(vm.failed, true);
    assert.equal(vm.loading, false);
});

await test('the list says what was looked for where', async () => {
    const vm = mount({ dataset: 'thesession', tuneID: '7' });
    const text = () => component.computed.searchedText.call(vm);
    vm.show();
    assert.equal(asked[0].tune.tuneID, '7', 'the open tune is left out by its id');
    vm.searched = ['thesession'];
    assert.match(text(), /^In The Session, only/);
    vm.searched = ['folkwiki', 'thesession'];
    assert.match(text(), /^Searched Folkwiki by name.*In The Session, only/);
});

await test('an imported database goes by its own name', async () => {
    const vm = mount({});
    const shown = vm.show();
    asked[0].resolve({ searched: ['mine'], matches: [] });
    await shown;
    assert.equal(vm.datasetName('mine'), 'My own file');
});

await rm(tmpDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
