import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { DropboxClient, DropboxError, contentHash } from '../src/services/dropboxClient.mjs';
import { backupSession, backupWholeRecordings, recordingFileName, downloadSegment, validateManifest, validateSession, playableManifest, sessionPath } from '../src/services/dropboxBackup.mjs';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`  ✓ ${name}`); }
const blob = new Blob(['header-payload'], { type: 'audio/mp4' });
const session = { id: 'session-1', startedAt: 123, name: 'An evening', tunes: [{ tuneId: 4, audioStartSeconds: 1 }] };
const local = { schema: 1, sessionId: session.id, updatedAt: 1, totalSeconds: 3, bytes: blob.size, mimeType: 'audio/mp4',
    tracks: [{ index: 0, init: new Blob(['header']), mimeType: 'audio/mp4', startSeconds: 0, durationSeconds: 3 }],
    segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 3, bytes: blob.size }], mutedRanges: [{ from: 1, to: 2 }] };
const segment = { ...local.segments[0], blob, chunks: [{ bytes: 6, startSeconds: 0, init: true }, { bytes: 8, startSeconds: 1 }] };
const extension = () => 'm4a';
class FakeDropbox {
    files = new Map(); writes = []; failPath = ''; readFailure = false; rev = 0;
    async json(path) { if (this.readFailure) throw new DropboxError('read failed', 'network'); const f = this.files.get(path); return f ? { value: JSON.parse(await f.blob.text()), rev: f.rev } : null; }
    async metadata(path) { return this.files.get(path) || null; }
    async upload(path, blob, previous) {
        if (path === this.failPath) throw new DropboxError('upload interrupted', 'network');
        const old = this.files.get(path);
        if ((old?.rev || null) !== (previous?.rev || null)) throw new DropboxError('conflict', 'conflict');
        const value = { blob, size: blob.size, content_hash: await contentHash(blob), rev: String(++this.rev) };
        this.files.set(path, value); this.writes.push(path); return value;
    }
    async immutable(path, blob) {
        const old = await this.metadata(path);
        if (old) { assert.equal(old.content_hash, await contentHash(blob)); return old; }
        return this.upload(path, blob);
    }
    deletes = [];
    async request(endpoint, { path }) {
        if (endpoint === 'files/delete_v2') { this.deletes.push(path); this.files.delete(path); return {}; }
        return { blob: this.files.get(path).blob };
    }
}
const root = sessionPath(session.id);
await test('audio and full session precede manifest; headers, chunk offsets and mute ranges survive JSON', async () => {
    const c = new FakeDropbox();
    const manifest = await backupSession(c, session, local, async () => segment, extension);
    assert.deepEqual(c.writes, [`${root}/segments/000000.m4a`, `${root}/session.json`, `${root}/audio-manifest.json`]);
    validateManifest(manifest, session.id);
    assert.equal(await playableManifest(manifest).tracks[0].init.text(), 'header');
    assert.deepEqual(manifest.segments[0].chunks, segment.chunks);
    assert.deepEqual(manifest.mutedRanges, local.mutedRanges);
    assert.deepEqual(validateSession((await c.json(`${root}/session.json`)).value, session.id), session);
    assert.equal(await (await downloadSegment(c, manifest, 0)).blob.text(), await blob.text());
});
await test('interrupted segment upload never publishes a manifest; retry completes', async () => {
    const c = new FakeDropbox(); c.failPath = `${root}/segments/000000.m4a`;
    await assert.rejects(backupSession(c, session, local, async () => segment, extension));
    assert.equal(c.files.has(`${root}/audio-manifest.json`), false);
    c.failPath = ''; await backupSession(c, session, local, async () => segment, extension);
    assert.equal(c.files.has(`${root}/audio-manifest.json`), true);
});
await test('interrupted manifest upload reuses immutable audio on retry', async () => {
    const c = new FakeDropbox(); c.failPath = `${root}/audio-manifest.json`;
    await assert.rejects(backupSession(c, session, local, async () => segment, extension));
    c.failPath = ''; await backupSession(c, session, local, async () => segment, extension);
    assert.equal(c.writes.filter(p => p.includes('/segments/')).length, 1);
});
await test('failed cloud read causes zero uploads', async () => {
    const c = new FakeDropbox(); c.readFailure = true;
    await assert.rejects(backupSession(c, session, local, async () => segment, extension)); assert.equal(c.writes.length, 0);
});
await test('unfamiliar cloud manifest causes zero uploads and retains remote data', async () => {
    const c = new FakeDropbox(); await c.upload(`${root}/audio-manifest.json`, new Blob(['{"schema":99}'])); c.writes = [];
    await assert.rejects(backupSession(c, session, local, async () => segment, extension), e => e.code === 'unsupported');
    assert.equal(c.writes.length, 0); assert.equal((await c.json(`${root}/audio-manifest.json`)).value.schema, 99);
});
await test('a stale local snapshot cannot truncate a cloud recording', async () => {
    const c = new FakeDropbox(); await backupSession(c, session, local, async () => segment, extension); c.writes = [];
    await assert.rejects(backupSession(c, session, { ...local, segments: [] }, async () => segment, extension), e => e.code === 'conflict');
    assert.equal(c.writes.length, 0);
});
await test('a segment pruned as a break is not a conflict, and leaves Dropbox after the manifest', async () => {
    const c = new FakeDropbox(); await backupSession(c, session, local, async () => segment, extension); c.writes = [];
    const pruned = { ...local, segments: [], bytes: 0, pruned: [{ ...local.segments[0] }] };
    const manifest = await backupSession(c, session, pruned, async () => segment, extension);
    assert.deepEqual(manifest.segments, []);
    assert.ok(c.writes.includes(`${root}/audio-manifest.json`));
    assert.deepEqual(c.deletes, [`${root}/segments/000000.m4a`], 'deleted only once nothing names it');
    // A pruned record that does not match what Dropbox holds is not an
    // explanation: that is still audio this device lost.
    const c2 = new FakeDropbox(); await backupSession(c2, session, local, async () => segment, extension);
    const mismatched = { ...pruned, pruned: [{ ...local.segments[0], bytes: 1 }] };
    await assert.rejects(backupSession(c2, session, mismatched, async () => segment, extension), e => e.code === 'conflict');
});
await test('a recording converted to MP3 replaces its original pieces in Dropbox', async () => {
    const c = new FakeDropbox(); await backupSession(c, session, local, async () => segment, extension); c.writes = [];
    const meta = { ...local.segments[0], index: 1 };
    const converted = { ...local, mimeType: 'audio/mpeg', replaced: [{ ...local.segments[0] }], segments: [meta],
        tracks: [{ index: 0, init: null, mimeType: 'audio/mpeg', startSeconds: 0, durationSeconds: 3, wholeFile: true }] };
    const ext = mime => (mime === 'audio/mpeg' ? 'mp3' : 'm4a');
    c.failPath = `${root}/audio-manifest.json`;
    await assert.rejects(backupSession(c, session, converted, async () => segment, ext));
    assert.deepEqual(c.deletes, [], 'the original stays until the new manifest is up');
    c.failPath = '';
    const manifest = await backupSession(c, session, converted, async () => segment, ext);
    assert.deepEqual(manifest.segments.map(s => s.file), ['segments/000001.mp3']);
    assert.deepEqual(c.deletes, [`${root}/segments/000000.m4a`]);
    validateManifest((await c.json(`${root}/audio-manifest.json`)).value, session.id);
    await backupSession(c, session, converted, async () => segment, ext);   // and again, later
});
await test('a concurrent session edit between preflight and upload is rejected', async () => {
    const c = new FakeDropbox(); await backupSession(c, session, local, async () => segment, extension); c.writes = [];
    await assert.rejects(backupSession(c, session, local, async () => segment, extension, 'old-revision'), e => e.code === 'conflict');
    assert.equal(c.writes.length, 0);
});
await test('missing local audio never publishes session metadata or manifest', async () => {
    const c = new FakeDropbox(); await assert.rejects(backupSession(c, session, local, async () => null, extension)); assert.equal(c.writes.length, 0);
});
await test('download corruption is detected before playback/cache', async () => {
    const c = new FakeDropbox(); const manifest = await backupSession(c, session, local, async () => segment, extension);
    c.files.get(`${root}/segments/000000.m4a`).blob = new Blob(['wrong-payload!']);
    await assert.rejects(downloadSegment(c, manifest, 0), e => e.code === 'integrity');
});
await test('path traversal and unsupported schemas are rejected', async () => {
    assert.throws(() => sessionPath('../other')); assert.throws(() => sessionPath('a/b'));
    assert.throws(() => validateSession({ schema: 2, session }, session.id));
    const c = new FakeDropbox(); const m = await backupSession(c, session, local, async () => segment, extension);
    m.segments[0].file = '../elsewhere'; assert.throws(() => validateManifest(m, session.id));
});
await test('expired tokens do not make network calls', async () => {
    const c = new DropboxClient({ token: () => ({ accessToken: 'expired', expiresAt: 0 }), fetcher: () => { throw new Error('must not fetch'); } });
    await assert.rejects(c.metadata('/x'), e => e.code === 'auth');
});
await test('authorization, quota and rate errors are distinguished from absent files', async () => {
    for (const [status, detail, code] of [[401, '', 'auth'], [409, 'insufficient_space', 'full'], [429, '', 'rate'], [409, 'path/not_found', 'missing'], [409, 'path/conflict', 'conflict']]) {
        const c = new DropboxClient({ token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }), fetcher: async () => new Response(detail, { status }) });
        await assert.rejects(c.request('files/get_metadata', { path: '/x' }), e => e.code === code);
    }
});
await test('transport verifies Dropbox hashes and uses add without autorename', async () => {
    let args;
    const c = new DropboxClient({ token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }), fetcher: async (_, options) => {
        args = JSON.parse(options.headers['Dropbox-API-Arg']);
        return Response.json({ size: blob.size, content_hash: 'wrong', rev: '1' });
    } });
    await assert.rejects(c.upload('/test', blob), e => e.code === 'integrity');
    assert.equal(args.mode, 'add'); assert.equal(args.autorename, false); assert.equal(args.strict_conflict, true);
});
await test('immutable content mismatch cannot overwrite remote audio', async () => {
    let uploads = 0;
    const c = new DropboxClient({ token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }) });
    c.metadata = async () => ({ size: blob.size, content_hash: 'wrong' }); c.upload = async () => uploads++;
    await assert.rejects(c.immutable('/test', blob), e => e.code === 'conflict'); assert.equal(uploads, 0);
});
await test('Dropbox content hash uses 4 MiB blocks, including empty files', async () => {
    assert.equal(await contentHash(new Blob([])), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    const bytes = new Uint8Array(4194305).fill(65);
    const first = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice(0, 4194304)));
    const second = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice(4194304)));
    const expected = Buffer.from(await crypto.subtle.digest('SHA-256', new Uint8Array([...first, ...second]))).toString('hex');
    assert.equal(await contentHash(new Blob([bytes])), expected);
});
await test('a large upload is sent as bounded chunks, not one request', async () => {
    // files/upload is a single shot Dropbox caps at 150 MB, behind a 60 s
    // deadline — so a three-hour recording is rejected outright above about
    // 96 kbps, and even at 64 kbps needs ~11.5 Mbit/s sustained to land inside
    // the timeout. An upload session sends pieces, each its own request with
    // its own deadline, and a failure costs one piece rather than the file.
    const calls = [];
    const bytes = new Uint8Array(20 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;
    const blob = new Blob([bytes]);
    const hash = await contentHash(blob);

    const c = new DropboxClient({
        token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }),
        fetcher: async (url, options) => {
            const endpoint = url.split('/2/')[1];
            const arg = JSON.parse(options.headers['Dropbox-API-Arg']);
            calls.push({ endpoint, arg, bytes: options.body.size });
            if (endpoint === 'files/upload_session/start') return new Response(JSON.stringify({ session_id: 'S' }));
            if (endpoint === 'files/upload_session/append_v2') return new Response('');
            return new Response(JSON.stringify({ size: blob.size, content_hash: hash, rev: '1' }));
        },
    });

    const result = await c.uploadLarge('/recordings/x.m4a', blob);
    assert.equal(result.size, blob.size);
    assert.deepEqual(calls.map(c2 => c2.endpoint), [
        'files/upload_session/start',
        'files/upload_session/append_v2',
        'files/upload_session/finish',
    ]);
    // Every piece is bounded, and together they are the whole file exactly once.
    assert.ok(calls.every(c2 => c2.bytes <= 8 * 1024 * 1024));
    assert.equal(calls.reduce((n, c2) => n + c2.bytes, 0), blob.size);
    // The offsets have to be right or Dropbox assembles a corrupt file.
    assert.equal(calls[1].arg.cursor.offset, 8 * 1024 * 1024);
    assert.equal(calls[2].arg.cursor.offset, 16 * 1024 * 1024);
    assert.equal(calls[2].arg.commit.path, '/recordings/x.m4a');
});

await test('a small upload still goes in one request', async () => {
    let endpoint = '';
    const blob = new Blob(['short']);
    const c = new DropboxClient({
        token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }),
        fetcher: async (url) => {
            endpoint = url.split('/2/')[1];
            return new Response(JSON.stringify({ size: blob.size, content_hash: await contentHash(blob), rev: '1' }));
        },
    });
    await c.uploadLarge('/recordings/x.m4a', blob);
    assert.equal(endpoint, 'files/upload');
});

await test('a chunked upload is verified against the assembled file', async () => {
    // A piece that arrived wrong has to be caught here rather than discovered
    // on playback months later.
    const bytes = new Uint8Array(20 * 1024 * 1024);
    const blob = new Blob([bytes]);
    const c = new DropboxClient({
        token: () => ({ accessToken: 'ok', expiresAt: Date.now() + 100000 }),
        fetcher: async (url) => url.includes('start')
            ? new Response(JSON.stringify({ session_id: 'S' }))
            : url.includes('append')
                ? new Response('')
                : new Response(JSON.stringify({ size: blob.size, content_hash: 'wrong', rev: '1' })),
    });
    await assert.rejects(() => c.uploadLarge('/recordings/x.m4a', blob), /verification failed/);
});

console.log(`\n${passed} Dropbox tests passed`);

await test('whole recordings use unique identities and reject same-size corruption', async () => {
    const c = new FakeDropbox(); c.uploadLarge = c.upload.bind(c);
    const finished = { ...session, endedAt: 100 };
    const other = { ...finished, id: 'session-2' };
    const clip = async () => ({ blob: new Blob(['FIRST']), mimeType: 'audio/mp4' });
    const [path] = await backupWholeRecordings(c, finished, local, clip, extension);
    const [otherPath] = await backupWholeRecordings(c, other, local, async () => ({ blob: new Blob(['OTHER']) }), extension);
    assert.notEqual(path, otherPath);
    assert.equal(await c.files.get(path).blob.text(), 'FIRST');
    await assert.rejects(backupWholeRecordings(c, finished, local, async () => ({ blob: new Blob(['OTHER']) }), extension), e => e.code === 'conflict');
    assert.equal(await c.files.get(path).blob.text(), 'FIRST');
    assert.notEqual(recordingFileName(finished, 0, 1, 'm4a'), recordingFileName(finished, 1, 1, 'm4a'));
});

await test('a track split by a pruned break backs up as one whole file per side', async () => {
    const c = new FakeDropbox(); c.uploadLarge = c.upload.bind(c);
    const finished = { ...session, endedAt: 100 };
    const split = { ...local, totalSeconds: 9,
        segments: [{ index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: 3, bytes: 5 },
            { index: 2, trackIndex: 0, startSeconds: 6, durationSeconds: 3, bytes: 5 }],
        pruned: [{ index: 1, trackIndex: 0, startSeconds: 3, durationSeconds: 3, bytes: 5 }] };
    const asked = [];
    const paths = await backupWholeRecordings(c, finished, split, async (id, from, to) => {
        asked.push([from, to]); return { blob: new Blob([`${from}-${to}`]), mimeType: 'audio/mp4' };
    }, extension);
    assert.deepEqual(asked, [[0, 3], [6, 9]], 'no file spans the hole');
    assert.equal(paths.length, 2);
    assert.notEqual(paths[0], paths[1]);
    assert.ok(paths.every(p => / \(part [12]\) /.test(p)));
    // An unsplit recording keeps the identity it always had.
    assert.ok(recordingFileName(finished, 0, 1, 'm4a').endsWith(`[${session.id}-track-0].m4a`));
});

await test('a recording made smaller gets a file of its own beside the old whole one', async () => {
    const c = new FakeDropbox(); c.uploadLarge = c.upload.bind(c);
    const finished = { ...session, endedAt: 100 };
    const clip = text => async () => ({ blob: new Blob([text]), mimeType: 'audio/mp4' });
    const before = await backupWholeRecordings(c, finished, local, clip('BIG'), extension);
    const smaller = { ...local, resampledAt: 5, segments: local.segments.map(s => ({ ...s, index: s.index + 10 })) };
    const after = await backupWholeRecordings(c, finished, smaller, clip('SMALL'), extension, before);
    assert.notEqual(after[0], before[0]);
    assert.equal(await c.files.get(after[0]).blob.text(), 'SMALL');
});

await test('whole-recording backup refuses an incomplete export before publishing inventory or bytes', async () => {
    const c = new FakeDropbox(); c.uploadLarge = c.upload.bind(c);
    let requestedComplete = false;
    await assert.rejects(backupWholeRecordings(c, { ...session, endedAt: 100 }, local,
        async (id, from, to, manifest, options) => {
            requestedComplete = options?.requireComplete === true;
            throw new Error('missing audio');
        }, extension), /missing audio/);
    assert.equal(requestedComplete, true);
    assert.equal(c.files.size, 0);
});

await test('an imported MP3 backs up under its own extension, and the cloud copy validates', async () => {
    // The validators used to allow only what MediaRecorder writes, so an
    // imported session's backup was refused as "Unfamiliar Dropbox segment" on
    // the very next read — by this device and by every other one.
    const c = new FakeDropbox(); c.uploadLarge = c.upload.bind(c);
    const finished = { ...session, endedAt: 100 };
    const mp3 = { ...local, mimeType: 'audio/mpeg',
        tracks: [{ index: 0, init: null, mimeType: 'audio/mpeg', startSeconds: 0, durationSeconds: 3, wholeFile: true }] };
    const mp3Segment = { ...segment, chunks: [{ bytes: blob.size, startSeconds: 0, init: true }] };
    const manifest = await backupSession(c, finished, mp3, async () => mp3Segment, () => 'mp3');
    assert.equal(manifest.segments[0].file, 'segments/000000.mp3');
    assert.equal(manifest.tracks[0].wholeFile, true, 'another device must know to play it whole');
    validateManifest(JSON.parse(await c.files.get(`${root}/audio-manifest.json`).blob.text()), session.id);
    const [path] = await backupWholeRecordings(c, finished, manifest,
        async () => ({ blob: new Blob(['ID3']), mimeType: 'audio/mpeg' }), () => 'mp3');
    assert.match(path, /\.mp3$/);
    // A second pass re-reads the inventory it wrote, which must validate too.
    await backupWholeRecordings(c, finished, manifest,
        async () => ({ blob: new Blob(['ID3']), mimeType: 'audio/mpeg' }), () => 'mp3', [path]);
});
