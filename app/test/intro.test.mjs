// Who is shown the introduction by itself, and its steps (src/js/intro.mjs).
//
// Run with:  node app/test/intro.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INTRO_STEPS, introStatus } from '../src/js/intro.mjs';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ✓ ' + name); }

test('a device never used before gets it', () => {
    assert.equal(introStatus(null, false), 'due');
});

test('a device in use before the introduction existed does not', () => {
    assert.equal(introStatus(null, true), 'seen');
});

test('it stays due until finished, though the app has stored data since', () => {
    assert.equal(introStatus('due', true), 'due');
});

test('once seen, it does not come back, even if the data is gone', () => {
    assert.equal(introStatus('seen', false), 'seen');
});

test('every step has a text, and a drawing of its own', () => {
    const dialog = readFileSync(new URL('../src/components/IntroDialog.vue', import.meta.url), 'utf8');
    assert.equal(new Set(INTRO_STEPS.map(s => s.id)).size, INTRO_STEPS.length);
    for (const s of INTRO_STEPS) {
        assert.ok(s.title && s.text, s.id);
        // The last one is the v-else.
        if (s !== INTRO_STEPS[INTRO_STEPS.length - 1]) assert.ok(dialog.includes(`s.id === '${s.id}'`), s.id);
    }
});

console.log(`\n${passed} passed`);
