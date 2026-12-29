// The conversion service (services/mp3Conversion.js): when it may still be
// stopped, what it refuses, and that a refusal never reaches the stored audio.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src');
const tmp = path.join(here, '.tmp-mp3-conversion');
await mkdir(tmp, { recursive: true });

const f = globalThis.__conv = {};
function reset() {
    Object.assign(f, {
        log: [], events: [], held: new Set(), synced: 0, room: null, decoded: 60, at: {},
        manifest: { sessionId: 's1', totalSeconds: 60, sourceFileName: 'Tuesday.m4a' },
    });
}
reset();
// f.at[name] runs when that step does, which is how a test presses Cancel there.
await writeFile(path.join(tmp, 'fakes.mjs'), `
const f = globalThis.__conv;
const step = async (name) => { f.log.push(name); if (f.at[name]) await f.at[name](); };
export class ExportCancelled extends Error {}
export const Vue = { observable: x => x };
export const bus = { $emit: (...a) => f.events.push(a) };
export const syncDropbox = async () => { f.synced++; };
export const sameLength = (a, b) => Math.abs(a - b) <= 1;
export const smallestMp3Bytes = s => s * 12000;
export const verifyMp3 = async () => { await step('verify'); };
export async function convertBuffer(buffer, { onProgress, isCancelled, maxBytes }) {
    f.maxBytes = maxBytes;
    await step('encode'); onProgress(30, 60);
    if (isCancelled()) throw new ExportCancelled();
    return { result: new Blob(['mp3']), seconds: buffer.duration };
}
export const createMp3FileEncoder = null;
export async function decodeBlob() { await step('decode'); return { duration: f.decoded }; }
export const MAX_IMPORT_AUDIO_BYTES = 300 * 1024 * 1024;
export const headroomBytes = async () => f.room;
export const holdBackup = id => f.held.add(id);
export const releaseBackup = id => f.held.delete(id);
export const readManifest = async () => f.manifest;
export const canConvertToMp3 = m => !!m;
export async function buildClip() { await step('read back'); return { blob: new Blob(['m4a']) }; }
export async function replaceWithMp3(id, manifest, file, { durationSeconds, beforeCommit }) {
    await step('write'); beforeCommit(); await step('commit');
    f.replaced = { id, name: file.name, durationSeconds };
}`);
let source = await readFile(path.join(src, 'services', 'mp3Conversion.js'), 'utf8');
source = source.replace("import Vue from 'vue';", "import { Vue } from './fakes.mjs';")
    .replace("import eventBus from '@/eventBus.js';", "import { bus as eventBus } from './fakes.mjs';")
    .replace(/from '@\/[^']+'/g, "from './fakes.mjs'");
await writeFile(path.join(tmp, 'service.mjs'), source);
const { conversion, cancelConversion, convertFile, convertRecording } = await import(path.join(tmp, 'service.mjs'));

let passed = 0;
let failed = 0;
async function test(name, fn) {
    reset();
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`); }
}

await test('a conversion goes through its stages, then tells the player and the backup', async () => {
    const stages = [];
    for (const s of ['decode', 'encode', 'verify', 'write', 'commit']) f.at[s] = () => { stages.push(conversion.stage); };
    let heldWhile;
    f.at.verify = () => { stages.push(conversion.stage); heldWhile = f.held.has('s1'); };
    assert.equal(await convertRecording('s1'), true);
    assert.deepEqual(stages, ['preparing', 'encoding', 'verifying', 'saving', 'finishing']);
    assert.deepEqual(f.replaced, { id: 's1', name: 'Tuesday.mp3', durationSeconds: 60 });
    assert.deepEqual(f.events, [['sessionAudioReplaced', { sessionId: 's1' }]]);
    assert.deepEqual([heldWhile, f.held.size, f.synced, conversion.sessionId], [true, 0, 1, null]);
});

for (const step of ['read back', 'decode', 'encode', 'verify', 'write']) {
    await test(`Cancel during "${step}" leaves the original alone`, async () => {
        f.at[step] = cancelConversion;
        assert.equal(await convertRecording('s1'), false);
        assert.ok(!f.log.includes('commit'), f.log.join());
        assert.deepEqual([f.events.length, f.held.size, conversion.sessionId, conversion.stage], [0, 0, null, '']);
    });
}

await test('a Cancel left over from one conversion does not stop the next', async () => {
    cancelConversion();
    assert.equal(await convertRecording('s1'), true);
});

await test('too little room is refused before anything is decoded; tight room lowers the size', async () => {
    f.room = 60 * 12000 - 1;
    await assert.rejects(convertRecording('s1'), /free storage/);
    assert.ok(!f.log.includes('decode'));
    f.room = 1e6;
    await convertRecording('s1');
    assert.equal(f.maxBytes, 1e6);
});

await test('a recording that decodes short is refused before it is encoded', async () => {
    f.decoded = 50;
    await assert.rejects(convertRecording('s1'), /only part/);
    assert.ok(!f.log.includes('encode'));
});

await test('the imported file spares reading the recording back, and only one runs at a time', async () => {
    let second;
    f.at.encode = async () => { second = await convertFile('s2', { name: 'x.wav' }, 60).catch(e => e.message); };
    await convertRecording('s1', { source: new Blob(['m4a']) });
    assert.ok(!f.log.includes('read back'));
    assert.match(second, /another recording/);
    const { file, seconds } = await convertFile('s2', { name: 'evening.wav' }, 60);
    assert.deepEqual([file.name, file.type, seconds], ['evening.mp3', 'audio/mpeg', 60]);
});

await rm(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
