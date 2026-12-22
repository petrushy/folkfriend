// "Prefer versions with chords" (js/chordVersion.mjs), and the Tune page's use
// of it.   Run with:  node app/test/chordVersion.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chordCount, hasChords, versionSimilarity, preferChordedVersion } from '../src/js/chordVersion.mjs';
import { transposeContour } from '../src/js/scorePosition.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++; console.error(`  ✗ ${name}\n      ${e && e.stack}`);
    }
}

const A = 'mnopqrstuvwxmortqvsxuwtvsuqspromn'.slice(0, 32);
const B = 'xwvutsrqponmxutrwsvqutspronqmpon'.slice(0, 32);
const CHORDS = '"G"GABc "Am"dedB "D7/F#"dedB "Gmaj7"G4';
const setting = (id, contour, abc = 'GABc') => ({ setting_id: id, contour, abc });

await test('chords are recognised and annotations are not', () => {
    assert.equal(chordCount(CHORDS), 4);
    assert.equal(chordCount('"Em "A "Bb"B "C#dim"c "F#m7"d "Dsus4"e'), 5);
    assert.equal(hasChords('"tr"A "^slide"B "1"c "D.S."d'), false);
    assert.equal(hasChords(undefined), false);
});

await test('repeats written out or not are the same tune', () => {
    assert.ok(versionSimilarity(A + A + B + B, A + B) > 0.95);
    assert.ok(versionSimilarity(A + B, A + A + B + B) > 0.95);
});

await test('a similar version with chords replaces the matched one', () => {
    const chosen = setting(1, A + B);
    const varied = setting(2, A + B.slice(0, 20) + 'rr' + B.slice(22), CHORDS);
    assert.equal(preferChordedVersion([chosen, varied], chosen), varied);
});

await test('the most similar one wins', () => {
    const chosen = setting(1, A + B);
    const loose = setting(2, A + B.slice(0, 20) + 'mmmmmm' + B.slice(26), CHORDS);
    const close = setting(3, A + B, CHORDS);
    assert.equal(preferChordedVersion([loose, close], chosen), close);
});

await test('chords in another key, or for another tune, are no use', () => {
    const chosen = setting(1, A + B);
    assert.equal(preferChordedVersion([setting(2, transposeContour(A + B, 5), CHORDS)], chosen), chosen);
    assert.equal(preferChordedVersion([setting(3, 'zzzzyyyyDDDDCCCC'.repeat(4), CHORDS)], chosen), chosen);
});

await test('a version that has chords already stays, and part labels are not chords', () => {
    const chorded = setting(1, A + B, CHORDS);
    assert.equal(preferChordedVersion([setting(2, A + B, CHORDS), chorded], chorded), chorded);
    const chosen = setting(1, A + B);
    assert.equal(preferChordedVersion([setting(2, A + B, '"A"GABc|"B"dedB')], chosen), chosen);
});

console.log('\nthe Tune page');

const source = await readFile(new URL('../src/views/Tune.vue', import.meta.url), 'utf8');
const body = source.match(/\n        _preferChords\(\) \{\n([\s\S]*?)\n        \},/);
assert.ok(body, '_preferChords found in Tune.vue');
function openTune({ preferChords = true, fromSearch = true, settingID = '1', starred = {} }) {
    const vm = {
        settings: [setting(1, A + B), setting(2, A + B, CHORDS)],
        expandedIndex: [0], favouritedSettings: starred, settingID, fromSearch, chordSettingID: '',
    };
    new Function('store', 'preferChordedVersion', body[1])
        .call(vm, { userSettings: { preferChords } }, preferChordedVersion);
    return vm.expandedIndex[0];
}

await test('a search result opens the version with chords', () => {
    assert.equal(openTune({}), 1);
    assert.equal(openTune({ settingID: '' }), 1, 'a name search too');
});

await test('not when the setting is off, or the version was chosen by the user', () => {
    assert.equal(openTune({ preferChords: false }), 0);
    assert.equal(openTune({ fromSearch: false }), 0, 'favourites and sets name their version');
    assert.equal(openTune({ settingID: '', starred: { 1: true } }), 0, 'a starred version');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
