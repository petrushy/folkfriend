// Recordings made by the iOS recorder, as Past Sessions.
//
// Run with:  node app/test/nativeRecordings.test.mjs
//
// The service is loaded with the plugin, the stores and Dropbox faked. The
// detection rules are the real ones, since using them is the point.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { loadSessionAnalysisModule, sessionAnalysisTmpDir } from './helpers/loadSessionAnalysis.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-native-recordings');

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try {
        reset();
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n      ') : e}`);
    }
}

const f = globalThis.__native = {};
function reset() {
    Object.assign(f, {
        sessions: [], manifests: {}, takes: [], prepared: [], released: [], ranges: [], stored: [], synced: 0,
        unfinished: [], removed: [], room: null, prepareError: null, storeError: null, upsertError: null, size: 20 * 1024 * 1024, truncate: false,
    });
}

await mkdir(tmpDir, { recursive: true });
await writeFile(path.join(tmpDir, 'capacitor.mjs'), `
const f = globalThis.__native;
export const Capacitor = {
    isNativePlatform: () => true, isPluginAvailable: () => true,
    convertFileSrc: p => 'capacitor://localhost/_capacitor_file_' + p,
};
export const registerPlugin = () => ({
    async list() { return { takes: f.takes, unfinished: f.unfinished }; },
    async remove({ id }) { f.removed.push(id); },
    async prepare(args) {
        f.prepared.push(args);
        if (f.prepareError) throw f.prepareError;
        return { token: 't', path: '/tmp/x.aac', size: f.size };
    },
    async release({ token }) { f.released.push(token); },
});`);
await writeFile(path.join(tmpDir, 'store.mjs'), `
const f = globalThis.__native;
export default {
    async getLiveSessionsStrict() { return f.sessions; },
    async upsertLiveSession(r) { if (f.upsertError) throw f.upsertError; f.sessions.push(r); return r; },
};`);
await writeFile(path.join(tmpDir, 'audio.mjs'), `
const f = globalThis.__native;
export const MAX_IMPORT_AUDIO_BYTES = 300 * 1024 * 1024;
export const headroomBytes = async () => f.room;
export const probeManifest = async id => ({ state: f.manifests[id] || 'absent' });
export async function importAudioFile(id, file, { durationSeconds }) {
    if (f.storeError) throw f.storeError;
    f.manifests[id] = 'ok';
    f.stored.push({ id, type: file.type, size: file.size, durationSeconds });
}`);
await writeFile(path.join(tmpDir, 'dropbox.mjs'),
    'export async function syncDropbox() { globalThis.__native.synced++; }');
globalThis.fetch = async (url, { headers }) => {
    const [from, to] = headers.Range.match(/\d+/g).map(Number);
    f.ranges.push([from, to]);
    return { blob: async () => new Blob([new Uint8Array(to - from + 1 - (f.truncate ? 1 : 0))]) };
};

await loadSessionAnalysisModule();
let source = await readFile(path.join(srcDir, 'services', 'nativeRecordings.js'), 'utf8');
for (const [from, to] of [
    ["'@capacitor/core'", "'./capacitor.mjs'"],
    ["'./store.js'", "'./store.mjs'"],
    ["'./sessionAudioStore.js'", "'./audio.mjs'"],
    ["'./dropbox.js'", "'./dropbox.mjs'"],
    ["'@/js/biasResults.mjs'", `'${path.join(srcDir, 'js', 'biasResults.mjs')}'`],
    ["'@/js/sessionAnalysis.js'", `'${path.join(sessionAnalysisTmpDir, 'sessionAnalysis.mjs')}'`],
    ["'@/js/sessionImport.mjs'", `'${path.join(srcDir, 'js', 'sessionImport.mjs')}'`],
]) {
    assert.ok(source.includes(from), `expected ${from} in nativeRecordings.js`);
    source = source.replace(from, to);
}
await writeFile(path.join(tmpDir, 'service.mjs'), source);
const service = await import(path.join(tmpDir, 'service.mjs'));

const RATE = 48000;
const CONTOUR = 'abcabcabcabcabc';
const candidate = (tuneID, score) => ({ tuneID, settingID: `${tuneID}0`, title: `Tune ${tuneID}`, score });
// The window ending at `end` seconds, as LiveCapture writes it.
const heard = (end, candidates, contour = CONTOUR) => ({
    startFrame: Math.max(0, end - 10) * RATE, endFrame: end * RATE, completedAt: '2026-12-30T10:00:05Z', contour, candidates,
});
const history = (windows, seconds = 120) => ({
    version: 1, startedAt: '2026-12-30T10:00:00Z', sampleRate: RATE, windows, finalFrame: seconds * RATE,
});
const range = (from, to, make) => {
    const out = [];
    for (let end = from; end <= to; end += 5) out.push(make(end));
    return out;
};
const ID = 'ABCDEF01-2345-6789-ABCD-EF0123456789';
async function listed(h = history(range(5, 60, end => heard(end, [candidate('1', 0.8)])))) {
    f.takes = [{ id: ID, history: h }];
    return (await service.listNativeTakes()).takes[0];
}

console.log('\nnativeRecordings — the tune list');

await test('windows become tunes placed on the recording\'s own clock', () => {
    const tunes = service.detectionsFromHistory(history([
        ...range(5, 60, end => heard(end, [candidate('1', 0.8), candidate('3', 0.7)])),
        ...range(65, 120, end => heard(end, [candidate('2', 0.7)])),
    ]));
    assert.deepEqual(tunes.map(t => [t.tuneId, t.startSeconds, t.endSeconds]), [['1', 0, 60], ['2', 55, 120]]);
    assert.deepEqual([tunes[1].audioStartSeconds, tunes[1].audioAnchorSeconds, tunes[1].audioEndSeconds], [65, 60, 120]);
    assert.equal(tunes[0].dataset, 'thesession');
    assert.ok(tunes[0].alternatives.some(a => a.tuneId === '3'), 'the other candidates can be chosen');
});

await test('the app\'s rules decide, not the test screen\'s 0.6', () => {
    const tunes = service.detectionsFromHistory(history(range(5, 60, end => heard(end, [candidate('1', 0.5)]))));
    assert.deepEqual(tunes.map(t => t.tuneId), ['1']);
    assert.deepEqual(service.detectionsFromHistory(history(range(5, 60, end => heard(end, [candidate('1', 0.35)])))), []);
});

await test('a close call goes to the tune already playing', () => {
    const tunes = service.detectionsFromHistory(history(range(5, 60, end => heard(end,
        end === 30 ? [candidate('2', 0.7), candidate('1', 0.6)] : [candidate('1', 0.8)]))));
    assert.deepEqual(tunes.map(t => [t.tuneId, t.hits]), [['1', 12]]);
});

await test('a held note or a near-empty contour is not a tune', () => {
    for (const contour of ['aaaaaaaaaaaaaaaaaa', 'abababababababab', 'abc']) {
        assert.deepEqual(service.detectionsFromHistory(
            history(range(5, 60, end => heard(end, [candidate('1', 1)], contour)))), [], contour);
    }
});

await test('takes made before candidates were kept still give a tune list', () => {
    const tunes = service.detectionsFromHistory(history(range(5, 60, end => {
        const { contour, candidates, ...rest } = heard(end);
        return end % 20 ? { ...rest, ...candidate('1', 0.8) } : rest;
    })));
    assert.deepEqual(tunes.map(t => t.tuneId), ['1']);
});

console.log('\nnativeRecordings — importing');

await test('the session has the take\'s time and length, and the audio follows in pieces', async () => {
    const take = await listed();
    assert.deepEqual([take.imported, take.hasAudio, take.seconds], [false, false, 120]);
    const result = await service.importNativeTake(take);
    assert.equal(result.audioError, '');
    const [session] = f.sessions;
    assert.equal(session.startedAt, Date.UTC(2026, 11, 30, 10));
    assert.equal(session.endedAt - session.startedAt, 120000);
    assert.equal(session.tunes.length, 1);
    assert.match(session.id, /^[a-zA-Z0-9_-]{1,200}$/, 'the form the Dropbox layer accepts');
    assert.deepEqual(f.stored, [{ id: session.id, type: 'audio/aac', size: f.size, durationSeconds: 120 }]);
    const MB = 1024 * 1024;
    assert.deepEqual(f.ranges, [[0, 8 * MB - 1], [8 * MB, 16 * MB - 1], [16 * MB, 20 * MB - 1]]);
    assert.deepEqual([f.released, f.synced], [['t'], 1]);
});

await test('importing again neither duplicates the session nor undoes edits', async () => {
    await service.importNativeTake(await listed());
    f.sessions[0].tunes = [];
    const again = await listed();
    assert.deepEqual([again.imported, again.hasAudio], [true, true]);
    await service.importNativeTake(again);
    assert.equal(f.sessions.length, 1);
    assert.deepEqual(f.sessions[0].tunes, []);
    assert.equal(f.prepared.length, 1);
});

await test('without its audio the list is still saved, and the audio can be added later', async () => {
    f.prepareError = new Error('too long');
    const result = await service.importNativeTake(await listed());
    assert.equal(result.audioError, 'too long');
    assert.equal(f.sessions.length, 1);
    f.prepareError = null;
    const take = await listed();
    assert.deepEqual([take.imported, take.hasAudio], [true, false]);
    assert.equal((await service.importNativeTake(take)).audioError, '');
    assert.deepEqual([f.sessions.length, f.stored.length], [1, 1]);
});

await test('a short read is refused, and the temporary copy is always released', async () => {
    f.truncate = true;
    assert.match((await service.importNativeTake(await listed())).audioError, /could not be read/);
    assert.deepEqual([f.stored, f.released], [[], ['t']]);
    f.truncate = false;
    f.storeError = new Error('full');
    assert.equal((await service.importNativeTake(await listed())).audioError, 'full');
    assert.deepEqual(f.released, ['t', 't']);
});

await test('the copy is made to fit the room there is, and not made without any', async () => {
    f.room = 50e6;
    await service.importNativeTake(await listed());
    assert.equal(f.prepared[0].maxBytes, 50e6);
    reset();
    f.room = -1;
    assert.match((await service.importNativeTake(await listed())).audioError, /free storage/);
    assert.equal(f.prepared.length, 0);
});

await test('deleting an original says whether it is the only copy', async () => {
    assert.match(service.deletionQuestion(await listed()), /NOT been added.*only copy/);
    f.prepareError = new Error('too long');
    await service.importNativeTake(await listed());
    assert.match(service.deletionQuestion(await listed()), /audio is NOT in Past Sessions.*only copy/);
    f.prepareError = null;
    await service.importNativeTake(await listed());
    const take = await listed();
    assert.match(service.deletionQuestion(take), /Past Sessions keeps/);
    // Audio that is there but cannot be read is no copy; nor is it without its session.
    f.manifests[take.sessionId] = 'unreadable';
    assert.match(service.deletionQuestion(await listed()), /only copy/);
    f.manifests[take.sessionId] = 'ok';
    f.sessions = [];
    assert.match(service.deletionQuestion(await listed()), /only copy/);
    assert.deepEqual(f.removed, [], 'importing removes nothing');
    await service.removeNativeTake(take);
    assert.deepEqual(f.removed, [ID]);
});

await test('unfinished takes are listed, newest first, and said to be the only copy', async () => {
    f.unfinished = [{ id: 'a', startedAt: 1, bytes: 5 }, { id: 'b', startedAt: 2, bytes: 6 }];
    const { unfinished } = await service.listNativeTakes();
    assert.deepEqual(unfinished.map(t => t.id), ['b', 'a']);
    assert.match(service.deletionQuestion(unfinished[0]), /never finished.*only copy/);
});

await test('a session that could not be saved gets no audio', async () => {
    f.upsertError = new Error('disk full');
    await assert.rejects(service.importNativeTake(await listed()), /disk full/);
    assert.deepEqual([f.prepared, f.stored], [[], []]);
});

await rm(sessionAnalysisTmpDir, { recursive: true, force: true });
await rm(tmpDir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
