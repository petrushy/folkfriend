// The Sound setting shared by every score: js/playSound.mjs, and that what is
// stored by services/playSound.js is there at the next start.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanPlaySound, wouldBeSilent } from '../src/js/playSound.mjs';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const usual = { melody: 100, chords: 100, metronome: 0, countIn: false };

assert.deepEqual(cleanPlaySound(null), usual);
assert.deepEqual(cleanPlaySound({ melody: 0, chords: 999, metronome: '5', countIn: 1, other: 2 }), { ...usual, melody: 0 });
console.log('  ✓ what cannot be read is as usual, and off stays off');

const plain = { hasChords: false, canClick: true }, chords = { hasChords: true, canClick: true }, free = { hasChords: false, canClick: false };
const off = { ...usual, melody: 0 };
assert.equal(wouldBeSilent(usual, [free]), false);
assert.equal(wouldBeSilent(off, [chords]), false);
assert.equal(wouldBeSilent(off, [plain]), true);
assert.equal(wouldBeSilent({ ...off, metronome: 50 }, [plain]), false);
assert.equal(wouldBeSilent({ ...off, metronome: 50 }, [free]), true);
assert.equal(wouldBeSilent({ ...off, chords: 0 }, [chords]), true);
assert.equal(wouldBeSilent(off, [chords, plain]), true, 'one tune of a set is enough');
console.log('  ✓ a tune nothing would sound in is found');

const dir = await mkdtemp(path.join(tmpdir(), 'ff-play-sound-'));
const source = (await readFile(path.join(src, 'services', 'playSound.js'), 'utf8'))
    .replace("import Vue from 'vue';", 'const Vue = { observable: o => o };')
    .replace("'@/js/playSound.mjs'", JSON.stringify(path.join(src, 'js', 'playSound.mjs')));
await writeFile(path.join(dir, 'service.mjs'), source);
const start = n => import(path.join(dir, `service.mjs?${n}`));
const stored = new Map();
globalThis.localStorage = { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
const first = await start(1);
assert.deepEqual({ ...first.playSound }, usual);
first.setPlaySound({ melody: 0 });
first.setPlaySound({ metronome: 40, countIn: true });
assert.deepEqual({ ...(await start(2)).playSound }, { melody: 0, chords: 100, metronome: 40, countIn: true });
globalThis.localStorage.setItem = () => { throw new Error('full'); };
first.setPlaySound({ chords: 30 });
assert.equal(first.playSound.chords, 30, 'a full storage only loses the memory of it');
stored.set('playSound', '{broken');
assert.deepEqual({ ...(await start(3)).playSound }, usual);
await rm(dir, { recursive: true, force: true });
console.log('  ✓ the setting is there at the next start');
