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
        log: [], events: [], held: new Set(), synced: 0, room: null, decoded: 60, at: {}, locks: true, refuse: null, imports: [],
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
export const isHeavyToConvert = (seconds, handheld) => handheld && seconds > 3600;
export const hasAudioLocks = () => f.locks;
// A file is stored unless f.refuse names why not; an MP3 always fits.
export async function importAudioFile(id, file, { durationSeconds, beforeCommit }) {
    const mp3 = file.name.endsWith('.mp3');
    await step(mp3 ? 'store mp3' : 'store original');
    if (f.refuse && !mp3) throw Object.assign(new Error('refused: ' + f.refuse), { code: f.refuse });
    if (beforeCommit) beforeCommit();
    f.imports.push([file.name, durationSeconds]);
}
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
    .replace("from '@/js/installPlatform.mjs'", `from '${path.join(src, 'js', 'installPlatform.mjs')}'`)
    .replace(/from '@\/[^']+'/g, "from './fakes.mjs'");
await writeFile(path.join(tmp, 'service.mjs'), source);
const { conversion, cancelConversion, convertRecording, importAsMp3, isHeavyHere } = await import(path.join(tmp, 'service.mjs'));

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

await test('without Web Locks a conversion is refused before any work', async () => {
    f.locks = false;
    await assert.rejects(convertRecording('s1'), /too old/);
    assert.deepEqual(f.log, []);
});

console.log('\nimporting as MP3');

const m4a = Object.assign(new Blob(['m4a']), { name: 'Tuesday.m4a' });
const doImport = () => importAsMp3('s1', m4a, 60);
// What the user is told at each step: [stage, kept].
const watch = (seen, ...steps) => { for (const s of steps) f.at[s] = () => { seen.push([s, conversion.stage, conversion.kept, f.held.has('s1')]); }; };

await test('the original is stored first and converted where it is', async () => {
    const seen = [];
    watch(seen, 'store original', 'decode', 'commit');
    const audio = await doImport();
    assert.deepEqual(audio, { kept: true, converted: true, conversionError: '', error: '', code: '' });
    assert.deepEqual(seen, [['store original', 'storing', null, true], ['decode', 'preparing', true, true],
        ['commit', 'finishing', true, true]]);
    assert.ok(!f.log.includes('read back'), 'the file is at hand');
    assert.deepEqual([f.imports, f.held.size, conversion.importing], [[['Tuesday.m4a', 60]], 0, false]);
});

for (const step of ['store original', 'decode', 'encode', 'verify', 'write']) {
    await test(`Stop during "${step}" keeps the original and converts nothing`, async () => {
        f.at[step] = cancelConversion;
        const audio = await doImport();
        assert.deepEqual(audio, { kept: true, converted: false, conversionError: '', error: '', code: '' });
        assert.ok(!f.log.includes('commit'));
        if (step === 'store original') assert.deepEqual(f.log, ['store original'], 'not even begun');
        assert.deepEqual([f.held.size, conversion.sessionId], [0, null]);
    });
}

await test('what cannot be stored as it is gets converted first, and Stop then means no audio', async () => {
    for (const code of ['too-large', 'storage']) {
        reset(); f.refuse = code;
        const seen = [];
        watch(seen, 'decode', 'store mp3');
        assert.deepEqual(await doImport(), { kept: true, converted: true, conversionError: '', error: '', code: '' });
        assert.deepEqual(f.imports, [['Tuesday.mp3', 60]]);
        assert.deepEqual(seen.map(x => x[2]), [false, false], 'nothing is kept yet, and the button must not say so');
    }
    for (const step of ['store original', 'decode', 'encode', 'verify', 'store mp3']) {
        reset(); f.refuse = 'storage'; f.at[step] = cancelConversion;
        const audio = await doImport();
        assert.deepEqual([audio.kept, audio.converted, audio.code, f.imports], [false, false, 'storage', []], step);
    }
    reset(); f.refuse = 'exists';
    assert.deepEqual([(await doImport()).code, f.log], ['exists', ['store original']], 'converting would not help');
});

await test('the Stop button says what stopping now would leave', async () => {
    const sfc = await readFile(path.join(src, 'components', 'ConversionProgress.vue'), 'utf8');
    await writeFile(path.join(tmp, 'progress.mjs'), sfc.slice(sfc.indexOf('<script>') + 8, sfc.lastIndexOf('</script>'))
        .replace("from '@/services/mp3Conversion.js'", "from './service.mjs'"));
    const { default: progress } = await import(path.join(tmp, 'progress.mjs'));
    const label = () => progress.computed.cancelLabel.call(progress.data());
    const seen = [];
    f.at['store original'] = f.at.decode = () => { seen.push(label()); };
    await doImport();
    f.refuse = 'storage';
    await doImport();
    f.at['store original'] = null;
    await convertRecording('s1');
    assert.deepEqual(seen, ['Skip the conversion', 'Stop, keep the original',
        'Skip the conversion', 'Stop, save without audio', 'Cancel']);
});

await test('a conversion that fails says why, and the original is kept', async () => {
    f.at.encode = () => { throw new Error('out of memory.'); };
    assert.deepEqual(await doImport(), { kept: true, converted: false, conversionError: 'out of memory', error: '', code: '' });
});

await test('only one runs at a time, and an import meanwhile is still stored', async () => {
    let second;
    f.at.encode = async () => { f.at.encode = null; second = await importAsMp3('s2', m4a, 60); };
    await convertRecording('s1');
    assert.deepEqual([second.kept, second.converted], [true, false]);
    assert.match(second.conversionError, /another recording/);
    assert.equal(f.replaced.id, 's1', 'and the first is not disturbed');
});

await test('a long recording is heavy on a phone or tablet, not on a computer', () => {
    const on = (userAgent, maxTouchPoints, seconds) => {
        Object.defineProperty(globalThis, 'navigator', { value: { userAgent, maxTouchPoints }, configurable: true });
        return isHeavyHere(seconds);
    };
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605';
    assert.deepEqual([on('Mozilla/5.0 (iPhone)', 5, 7200), on(mac, 5, 7200), on('Mozilla/5.0 (Linux; Android 14) Chrome/1', 5, 7200),
        on('Mozilla/5.0 (iPhone)', 5, 1800), on(mac, 0, 7200)], [true, true, true, false, false]);
});

await rm(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
