// Making a recording smaller (services/shrinkRecording.js): what is sent to the
// phone's encoder, what is refused, and that nothing stored is touched before
// all of the new audio is there.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(here, '.tmp-shrink');
await mkdir(tmp, { recursive: true });

const piece = (index, trackIndex, startSeconds) => ({ index, trackIndex, startSeconds, durationSeconds: 60, bytes: 2400000 });
const f = globalThis.__shrink = {};
await writeFile(path.join(tmp, 'fakes.mjs'), `
const f = globalThis.__shrink;
export const conversion = {};
export const enter = (stage) => { if (conversion.cancelled) throw new Error('CANCEL'); conversion.stage = stage; };
export async function exclusively(sessionId, start, work) {
    Object.assign(conversion, { cancelled: false }, start, { sessionId });
    try { return await work(); } catch (e) { if (e.message === 'CANCEL') return null; throw e; }
    finally { conversion.sessionId = null; }
}
export const bus = { $emit: (...a) => f.log.push(a[0]) };
export const syncDropbox = async () => { f.log.push('sync'); };
export const decodeBlob = async blob => ({ duration: f.heard, size: blob.size });
export const IOS_BITRATE_CHOICES_KBPS = [64, 96, 128, 160, 192, 256, 320];
export const bytesPerHour = kbps => kbps * 450000;
export const canShrink = m => !!m && !m.no;
export const formatBytes = n => Math.round(n / 1e6) + ' MB';
export const headroomBytes = async () => f.room;
export const readManifest = async () => f.manifest;
export const readSegment = async (id, index) => (index === f.unreadable ? { blob: null } : { blob: { size: 2400000, arrayBuffer: async () => new Uint8Array([index]).buffer } });
export async function replaceWithSmaller(id, manifest, pieces, { bitsPerSecond, onPiece, beforeCommit }) {
    const read = [];
    for (const p of pieces) { onPiece(); read.push([p.index, new TextDecoder().decode(await p.read())]); }
    beforeCommit();
    f.log.push('replaced'); f.replaced = { id, bitsPerSecond, read };
}`);
const source = await readFile(path.join(here, '..', 'src', 'services', 'shrinkRecording.js'), 'utf8');
await writeFile(path.join(tmp, 'service.mjs'), source
    .replace("import eventBus from '@/eventBus.js';", "import { bus as eventBus } from './fakes.mjs';")
    .replace(/from '@\/[^']+'/g, "from './fakes.mjs'"));
const { useNativeShrinker, shrinkChoices, shrinkRecording } = await import(path.join(tmp, 'service.mjs'));
const { conversion } = await import(path.join(tmp, 'fakes.mjs'));

const plugin = {
    begin: async ({ bitsPerSecond }) => { f.log.push('begin'); f.rate = bitsPerSecond; f.paths = []; },
    append: async ({ data, endRun }) => {
        if (f.onAppend) f.onAppend();
        f.sent.push([atob(data).charCodeAt(0), endRun]);
        if (f.sent.length !== f.lose) f.paths.push(`new-${atob(data).charCodeAt(0)}`);
        return { paths: f.paths };
    },
    end: async () => { f.log.push('end'); },
};
function reset() {
    Object.assign(f, {
        log: [], sent: [], replaced: null, room: null, heard: 60, unreadable: -1, lose: 0, onAppend: null, capturing: false,
        // A break was cut out after piece 1, and track 1 starts later.
        manifest: { segments: [piece(0, 0, 0), piece(1, 0, 60), piece(3, 0, 180), piece(4, 1, 300)], bytes: 9600000 },
    });
    useNativeShrinker({ plugin, readFile: async p => new TextEncoder().encode(p).buffer, capturing: () => f.capturing });
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
    reset();
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`); }
}

await test('the choices are the rates that make it clearly smaller, and none outside the iOS app', () => {
    assert.deepEqual(shrinkChoices(f.manifest), [64, 96, 128, 160, 192, 256]);
    assert.deepEqual(shrinkChoices({ ...f.manifest, bytes: 3900000 }), [64, 96], 'at 130 kbps');
    assert.deepEqual(shrinkChoices({ ...f.manifest, no: true }), []);
    useNativeShrinker(null);
    assert.deepEqual(shrinkChoices(f.manifest), []);
});

await test('pieces that follow each other go through one encoder, and each takes its own place', async () => {
    assert.equal(await shrinkRecording('s1', 128), true);
    assert.equal(f.rate, 128000);
    assert.deepEqual(f.sent, [[0, false], [1, true], [3, true], [4, true]]);
    assert.deepEqual(f.replaced, {
        id: 's1', bitsPerSecond: 128000, read: [[0, 'new-0'], [1, 'new-1'], [3, 'new-3'], [4, 'new-4']],
    });
    assert.deepEqual(f.log, ['begin', 'replaced', 'end', 'sessionAudioReplaced', 'sync']);
});

const refusals = {
    'a session is listening': [() => { f.capturing = true; }, /stop listening/],
    'there is no room': [() => { f.room = 8e6; }, /8 MB of free storage/],
    'a stored piece cannot be read': [() => { f.unreadable = 3; }, /could not be read/],
    'the encoder returns a piece too few': [() => { f.lose = 2; }, /could not be converted/],
    'the new audio does not play': [() => { f.heard = 5; }, /read back/],
};
for (const [name, [arrange, message]] of Object.entries(refusals)) {
    await test(`nothing is replaced when ${name}`, async () => {
        arrange();
        await assert.rejects(shrinkRecording('s1', 128), message);
        assert.equal(f.replaced, null);
        assert.equal(f.log.includes('begin'), f.log.includes('end'), 'the phone\'s files are removed');
    });
}

await test('Cancel while encoding or saving leaves the recording alone', async () => {
    f.onAppend = () => { conversion.cancelled = true; };
    assert.equal(await shrinkRecording('s1', 128), false);
    assert.deepEqual([f.sent.length, f.replaced, f.log], [1, null, ['begin', 'end']]);
});

await rm(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
