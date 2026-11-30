// The pencil beside the Tune view's title: which setting it renames, and that
// a name saved for a setting that is not starred stars it first (the name is
// stored on the favourite). The rename used to be reachable only from the
// bottom of a starred setting's sets menu, where nobody found it.
//
// Tune.vue imports half the app, so rather than load it, the two functions
// under test are lifted out of the SFC source and run against a fake `this`.
//
// Run with:  node app/test/tuneRename.test.mjs

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = await readFile(path.join(here, '..', 'src', 'views', 'Tune.vue'), 'utf8');

// The text of `name(...) { ... }` at the indentation Options-API members use.
function member(name) {
    const start = source.search(new RegExp(`\\n        (async )?${name}\\(`));
    assert.ok(start >= 0, `${name} not found in Tune.vue`);
    const end = source.indexOf('\n        },', start);
    return source.slice(start, end) + '\n        }';
}

function lift(name, scope = {}) {
    const names = Object.keys(scope);
    return new Function(...names, `return ({ ${member(name)} }).${name};`)(...Object.values(scope));
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++; console.error(`  ✗ ${name}\n      ${e.message}`);
    }
}

const renameTarget = lift('renameTarget');
const settings = [
    { setting_id: 10, dance: 'Reel', mode: 'Dmajor' },
    { setting_id: 20, dance: 'Reel', mode: 'Gmajor' },
    { setting_id: 30, dance: 'Reel', mode: 'Amajor' },
];
const view = (extra = {}) => ({ settings, customNames: {}, favouritedSettings: {}, settingID: null, ...extra });
const target = vm => { const t = renameTarget.call(vm); return t && t.setting_id; };

console.log('\nthe title pencil — which setting it renames');

await test('renameTarget is COMPUTED, so the template gets a setting rather than a function', async () => {
    // It was first written among the methods: the pencil then always showed
    // and handed the dialog a function, and the tests below — which call it
    // directly — could not tell.
    const computedAt = source.indexOf('\n    computed: {');
    const methodsAt = source.indexOf('\n    methods: {');
    const at = source.search(/\n        renameTarget\(\) \{/);
    assert.ok(computedAt >= 0 && methodsAt > computedAt, 'computed/methods blocks found');
    assert.ok(at > computedAt && at < methodsAt, 'renameTarget sits in computed');
});

await test('the setting whose name is on the title', async () => {
    assert.equal(target(view({ customNames: { 30: 'Mine' }, favouritedSettings: { 20: true, 30: true } })), 30);
});

await test('the opened setting\'s own name wins over another setting\'s', async () => {
    assert.equal(target(view({ settingID: 20, customNames: { 20: 'A', 30: 'B' } })), 20);
});

await test('no name yet: the opened setting if it is starred', async () => {
    assert.equal(target(view({ settingID: 30, favouritedSettings: { 20: true, 30: true } })), 30);
});

await test('else any starred setting, rather than one that would need starring', async () => {
    assert.equal(target(view({ settingID: 10, favouritedSettings: { 20: true } })), 20);
});

await test('nothing starred: the opened setting, else the first', async () => {
    assert.equal(target(view({ settingID: 30 })), 30);
    assert.equal(target(view()), 10);
});

await test('no settings yet: no pencil', async () => {
    assert.equal(renameTarget.call(view({ settings: [] })), null);
});

console.log('\nsaving the name');

function saveHarness({ starred = false, value = 'My name' } = {}) {
    const calls = [];
    const store = { async setFavouriteCustomName(id, v) { calls.push(['name', id, v]); } };
    const saveRename = lift('saveRename', { store });
    const vm = {
        favouritedSettings: starred ? { 20: true } : {},
        renameDialog: { open: true, saving: false, settingID: 20, value, setting: settings[1] },
        async _star(setting) { calls.push(['star', setting.setting_id]); this.favouritedSettings[setting.setting_id] = true; },
        async loadCustomNames() { calls.push(['reload']); },
    };
    return { vm, calls, save: () => saveRename.call(vm) };
}

await test('a setting that is not starred is starred BEFORE the name is written', async () => {
    const { vm, calls, save } = saveHarness();
    await save();
    assert.deepEqual(calls.slice(0, 2), [['star', 20], ['name', 20, 'My name']]);
    assert.equal(vm.renameDialog.open, false);
});

await test('a starred setting is not starred again', async () => {
    const { calls, save } = saveHarness({ starred: true });
    await save();
    assert.deepEqual(calls[0], ['name', 20, 'My name']);
    assert.ok(!calls.some(c => c[0] === 'star'));
});

await test('an empty name on a setting that is not starred stars nothing', async () => {
    const { vm, calls, save } = saveHarness({ value: '   ' });
    await save();
    assert.deepEqual(calls, []);
    assert.equal(vm.renameDialog.open, false);
});

await test('an empty name on a starred setting clears the name', async () => {
    const { calls, save } = saveHarness({ starred: true, value: '' });
    await save();
    assert.deepEqual(calls[0], ['name', 20, '']);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
