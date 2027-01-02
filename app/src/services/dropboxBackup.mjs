import { DropboxError, contentHash } from './dropboxClient.mjs';
import { recordingParts } from '../js/clipWindow.mjs';
export const sessionPath = id => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new DropboxError('Unsupported session identifier.', 'unsupported');
    return `/sessions/${id}`;
};
const jsonBlob = value => new Blob([JSON.stringify(value)], { type: 'application/json' });

// A deletion is a SHARED fact, so it is recorded in Dropbox rather than only in
// the deleting device's IndexedDB.
//
// "Delete Dropbox copy" removed the cloud files and wrote a local exclusion —
// and any other device still holding that session's local audio uploaded it
// all again on its next verification pass, because nothing had told it. The
// marker outlives the folder it describes, which is why it lives beside
// /sessions rather than inside it.
export const DELETED_FOLDER = '/deleted';
export const deletionPath = id => `${DELETED_FOLDER}/${sessionPath(id).slice('/sessions/'.length)}.json`;
export const deletionRecord = id => ({ schema: 1, sessionId: id, deletedAt: Date.now() });

// What a person needs in front of them to choose between two copies of a
// session. Deliberately small: the point is to answer "which of these is the
// one I want", not to diff tune lists on a phone.
export function sessionSummary(session) {
    if (!session) return null;
    return {
        id: session.id,
        name: session.name || '',
        tunes: Array.isArray(session.tunes) ? session.tunes.length : 0,
        startedAt: session.startedAt || 0,
        endedAt: session.endedAt || null,
        updatedAt: validNumber(session.updatedAt) ? session.updatedAt : 0,
    };
}

// Whole recordings live in a FLAT folder with readable names, because their
// whole purpose is to be opened by something that is not FolkFriend: a player
// app, the Files app, a phone plugged into a laptop. Nobody wants to dig
// through /sessions/<random id>/ to find one.
//
// The cost is that a recording now exists in two places, so deleteDropboxCopy()
// has to clear both — the manifest records these paths for exactly that reason.
export const RECORDINGS_FOLDER = '/recordings';

// Dropbox rejects / \ : ? * < > " | and trailing dots or spaces.
function safeName(text) {
    return String(text || '')
        .replace(/[/\\:?*<>"|]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '')
        .slice(0, 80) || 'session';
}

// `2026-09-10 2108 The Cobblestone.m4a`, plus ` (part 2)` when a session was
// paused or the microphone had to be reacquired — each continuous stretch is
// its own container and they cannot be joined into one file.
//
// The time is in the name to keep two sessions on one day from colliding: an
// overwrite here would destroy a recording rather than merely confuse a list.
// Identities for parts of a split track start here — far above any real track
// index, so the two can never collide. See backupWholeRecordings().
export const SPLIT_PART_ID_BASE = 1000000;

// `trackIndex` is the part's POSITION, which is what the "(part N)" label
// shows; `identity` is the number in brackets that ties the file to its audio,
// and is the track index unless told otherwise.
export function recordingFileName(session, trackIndex, trackCount, extension, identity = trackIndex) {
    sessionPath(session.id); // Validate before including the identifier in a path.
    const at = new Date(session.startedAt || 0);
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
        `${pad(at.getHours())}${pad(at.getMinutes())}`;
    const part = trackCount > 1 ? ` (part ${trackIndex + 1})` : '';
    return `${RECORDINGS_FOLDER}/${safeName(`${stamp} ${session.name || ''}`)}${part} [${session.id}-track-${identity}].${extension}`;
}
// Every extension fileExtensionFor() can produce. The last four only ever come
// from an imported recording, which is stored as the file it arrived as.
const AUDIO_EXTENSIONS = 'm4a|webm|ogg|mp3|wav|flac|aac|bin';
// A remote inventory is published before creating/moving whole recordings.
// Keep old paths too: interrupted renames and retries remain discoverable.
export function validateWholeRecordings(value, id) {
    sessionPath(id);
    if (!value || value.schema !== 1 || value.sessionId !== id || !Array.isArray(value.paths) ||
        value.paths.some(path => typeof path !== 'string' || !path.startsWith('/recordings/') ||
            path.slice('/recordings/'.length).includes('/') ||
            !new RegExp('\\[' + id + '-track-[0-9]+\\]\\.(' + AUDIO_EXTENSIONS + ')$').test(path))) {
        throw new DropboxError('Unfamiliar Dropbox recording inventory. No files were changed.', 'unsupported');
    }
    return value.paths;
}
const validNumber = n => Number.isFinite(n) && n >= 0;
export function validateManifest(m, id) {
    if (!m || m.cloudSchema !== 1 || m.schema !== 1 || m.sessionId !== id || !Array.isArray(m.tracks) || !Array.isArray(m.segments) ||
        !validNumber(m.totalSeconds) || !validNumber(m.bytes)) throw new DropboxError('Unfamiliar Dropbox manifest. No files were changed.', 'unsupported');
    const indices = new Set();
    for (const t of m.tracks) {
        if (!Number.isInteger(t.index) || t.index < 0 || typeof t.initBase64 !== 'string' || t.initBase64.length > 4000000) throw new DropboxError('Unfamiliar Dropbox track.', 'unsupported');
    }
    for (const s of m.segments) {
        if (!Number.isInteger(s.index) || s.index < 0 || indices.has(s.index) || !m.tracks.some(t => t.index === s.trackIndex) ||
            !validNumber(s.startSeconds) || !validNumber(s.durationSeconds) || !validNumber(s.bytes) ||
            !Array.isArray(s.chunks) || s.chunks.some(c => !validNumber(c.bytes) || !validNumber(c.startSeconds)) ||
            s.chunks.reduce((n, c) => n + c.bytes, 0) !== s.bytes ||
            !/^[0-9a-f]{64}$/.test(s.contentHash) || !new RegExp('^segments/\\d+\\.(' + AUDIO_EXTENSIONS + ')$').test(s.file)) {
            throw new DropboxError('Unfamiliar Dropbox segment.', 'unsupported');
        }
        indices.add(s.index);
    }
    return m;
}
// Whether this device's copy of a session may replace the one in Dropbox.
//
// The guard this replaces compared the two with JSON.stringify and called ANY
// difference a conflict. Two devices sharing a session through Firestore hold
// copies that differ as a matter of course: `lastActiveAt` is stamped on every
// save, the name and place label are re-derived per device from that device's
// own list of places, and a Firestore round trip hands the fields back in its
// own order. So on the device that did not write the cloud copy — the one
// looking at a session it received over Firebase — "different" is the ordinary
// state rather than a conflict, and the backup was refused for ever, behind a
// Retry button that could never succeed.
//
// Difference is not staleness, and the old guard had no way to tell which copy
// was newer. `updatedAt` is that signal: stamped by every session write
// (store.upsertLiveSession / updateLiveSession), monotone per record, and it
// rides the Firestore document to every device. Only a STRICTLY newer cloud
// copy is a conflict now.
//
// A cloud copy written before that field existed reads as 0 and is therefore
// replaceable. That is deliberate — it is what unsticks an install already in
// this state — and it costs nothing, because the refresh stamps it.
//
// A genuine conflict still resolves itself rather than sitting there: the
// device holding the newer copy pushes it to Firestore, every device adopts
// it, and the next pass has the newer stamp locally.
export function mayReplaceRemoteSession(remote, session, receipt) {
    if (!remote) return true;
    const cloud = json(remote);
    // Identical content is never a conflict whatever the stamps say, and a copy
    // this device wrote — or was interrupted while writing — is its own.
    if (cloud === json(session) || cloud === receipt?.session || cloud === receipt?.pendingSession) return true;
    return sessionStamp(session) >= sessionStamp(remote);
}
const json = value => JSON.stringify(value);
const sessionStamp = s => (validNumber(s?.updatedAt) ? s.updatedAt : 0);

export function validateSession(value, id) {
    if (!value || value.schema !== 1 || !value.session || value.session.id !== id || !Array.isArray(value.session.tunes) ||
        !validNumber(value.session.startedAt)) throw new DropboxError('Unfamiliar Dropbox session. No files were changed.', 'unsupported');
    return value.session;
}
async function encodeBlob(blob) {
    if (!blob) return '';
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
}
export function playableManifest(m) {
    return { ...m, tracks: m.tracks.map(t => ({ ...t, init: new Blob([Uint8Array.from(atob(t.initBase64), c => c.charCodeAt(0))], { type: t.mimeType }) })) };
}
// All mutations are serialized by the integration layer. Reads must succeed and
// schemas must be understood before any upload, overwrite or delete is attempted.
export async function backupSession(client, session, local, readSegment, extension, expectedSessionRev,
    { trustRemote = false, progress = () => {} } = {}) {
    const root = sessionPath(session.id);
    const remote = await client.json(`${root}/audio-manifest.json`);
    const previousSession = await client.json(`${root}/session.json`);
    if (expectedSessionRev !== undefined && (previousSession?.rev || null) !== expectedSessionRev) throw new DropboxError('Dropbox session changed during backup. Retry after reviewing it.', 'conflict');
    if (remote) validateManifest(remote.value, session.id);
    if (previousSession) validateSession(previousSession.value, session.id);
    const same = (a, b) => a.index === b.index && a.bytes === b.bytes && a.startSeconds === b.startSeconds && a.durationSeconds === b.durationSeconds && a.trackIndex === b.trackIndex;
    // A segment this device deleted ON PURPOSE — a break between sets, in a
    // "tunes only" recording — is absent here and still in Dropbox, and is not
    // a conflict. It must match the pruned record exactly: anything else
    // absent is audio this device has lost, which is what the guard is for.
    // Likewise the original pieces of a recording since converted to MP3.
    const pruned = [local.pruned, local.replaced].flatMap(list => (Array.isArray(list) ? list : []));
    const prunedRemote = remote ? remote.value.segments.filter(old => pruned.some(p => same(p, old))) : [];
    if (remote && remote.value.segments.some(old => !local.segments.some(s => same(s, old)) && !prunedRemote.includes(old))) {
        throw new DropboxError('Dropbox contains audio absent from this device. No files were overwritten.', 'conflict');
    }
    const manifest = { ...local, cloudSchema: 1, tracks: [], segments: [] };
    for (const track of local.tracks) {
        const { init, ...metadata } = track;
        manifest.tracks.push({ ...metadata, initBase64: await encodeBlob(init) });
    }
    // `trustRemote`: take a piece the list in Dropbox already names as it is,
    // instead of reading, hashing and looking it up again.
    const total = local.segments.reduce((n, s) => n + s.bytes, 0);
    let done = 0;
    for (const meta of local.segments) {
        progress(done, total);
        done += meta.bytes;
        const known = trustRemote && remote && remote.value.segments.find(old => same(meta, old));
        if (known) {
            manifest.segments.push({ ...meta, chunks: known.chunks, file: known.file, contentHash: known.contentHash });
            continue;
        }
        const segment = await readSegment(session.id, meta.index);
        if (!segment || !segment.blob || segment.blob.size !== meta.bytes) throw new DropboxError('Local audio could not be read. Backup is incomplete.', 'local');
        const track = local.tracks.find(t => t.index === meta.trackIndex);
        const file = `segments/${String(meta.index).padStart(6, '0')}.${extension(track.mimeType || local.mimeType)}`;
        const uploaded = await client.immutable(`${root}/${file}`, segment.blob);
        manifest.segments.push({ ...meta, chunks: segment.chunks, file, contentHash: uploaded.content_hash });
    }
    // The complete session is recoverable without Firebase. CAS also protects
    // simultaneous updates by another tab/device between the read and write.
    await client.upload(`${root}/session.json`, jsonBlob({ schema: 1, session }), previousSession);
    await client.upload(`${root}/audio-manifest.json`, jsonBlob(manifest), remote);
    // Only now, once the manifest no longer names them: the same
    // commit-marker-first order as every delete here. Best effort — a file
    // left behind is unreferenced, and costs the user space, not audio.
    for (const old of prunedRemote) {
        try { await client.request('files/delete_v2', { path: `${root}/${old.file}` }); }
        catch (e) { if (e && e.code !== 'missing') console.warn('Could not delete a pruned segment from Dropbox:', e && e.message); }
    }
    return manifest;
}
// Uploads one playable file per continuous recording stretch, for anything that
// is not FolkFriend to open.
//
// Only for a FINISHED session. A live one's last track is still growing, so
// every new segment would mean re-uploading the entire file — hundreds of
// megabytes an hour, on what is usually mobile data.
//
// `buildClip` produces exactly the bytes MediaRecorder would have written had
// it been asked for that stretch, which is the same thing the local "Export
// audio" button hands you. Skipped when the local segments are gone: rebuilding
// a whole file would pull every segment back DOWN from Dropbox only to push the
// same bytes up again.
export async function backupWholeRecordings(client, session, manifest, buildClip, extension, existing = [], progress = () => {}) {
    if (!session.endedAt || manifest.finalizedAt === null) return existing;

    const inventoryPath = `${sessionPath(session.id)}/whole-recordings.json`;
    let inventory = await client.json(inventoryPath);
    let known = inventory ? validateWholeRecordings(inventory.value, session.id) : [];
    // One file per continuous stretch: per track, and split again where a
    // "tunes only" recording deleted a break from the middle of one.
    const parts = recordingParts(manifest);
    const uploaded = [];
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        progress(i, parts.length);
        // The identity in the file name. A whole track keeps its track index,
        // so every recording made before parts existed keeps its name; a part
        // of a split track is named by its first segment, offset clear of any
        // track index, so it stays the same however many breaks follow it.
        // (A number either way, which older builds' inventory check requires.)
        // So is a recording made smaller since: the name must not be the old file's.
        const trackIndex = part.wholeTrack && !manifest.resampledAt ? part.trackIndex : SPLIT_PART_ID_BASE + part.firstSegmentIndex;
        const from = part.startSeconds;
        const to = part.endSeconds;

        const clip = await buildClip(session.id, from, to, null, { requireComplete: true });
        if (!clip || !clip.blob.size) throw new DropboxError('The complete recording could not be read.', 'local');

        // The "(part N)" label: by track, as it always was, unless breaks were
        // removed — then tracks no longer say which file is which.
        const label = Array.isArray(manifest.pruned) && manifest.pruned.length ? i : part.trackIndex;
        const path = recordingFileName(session, label, parts.length, extension(clip.mimeType), trackIndex);
        const previous = existing[i];
        const ownedPrevious = previous && previous.includes(`[${session.id}-track-${trackIndex}]`) ? previous : null;
        const paths = [...new Set([...known, ...(ownedPrevious ? [ownedPrevious] : []), path])];
        validateWholeRecordings({ schema: 1, sessionId: session.id, paths }, session.id);
        if (JSON.stringify(paths) !== JSON.stringify(known)) {
            inventory = await client.upload(inventoryPath, jsonBlob({ schema: 1, sessionId: session.id, paths }), inventory);
            known = paths;
        }


        // Never reuse or overwrite a different recording, even at an owned path.
        const hash = await contentHash(clip.blob);
        const meta = await client.metadata(path);
        if (meta) {
            if (meta.size !== clip.blob.size || meta.content_hash !== hash) {
                throw new DropboxError('Dropbox recording differs from local audio. No files were overwritten.', 'conflict');
            }
            uploaded.push(path); continue;
        }
        const before = existing[i];
        // Legacy names have no ownership identifier and may be shared by two
        // sessions. Only move files whose identity and contents we can verify.
        if (before && before.includes(`[${session.id}-track-${trackIndex}]`)) {
            const old = await client.metadata(before);
            if (old?.size === clip.blob.size && old.content_hash === hash && await client.move(before, path)) {
                uploaded.push(path); continue;
            }
        }
        await client.uploadLarge(path, clip.blob, null);
        uploaded.push(path);
    }
    return uploaded.length ? uploaded : existing;
}

export async function downloadSegment(client, manifest, index) {
    validateManifest(manifest, manifest.sessionId);
    const meta = manifest.segments.find(s => s.index === index);
    if (!meta) return null;
    const { blob } = await client.request('files/download', { path: `${sessionPath(manifest.sessionId)}/${meta.file}` });
    if (blob.size !== meta.bytes || await contentHash(blob) !== meta.contentHash) throw new DropboxError('Dropbox audio verification failed.', 'integrity');
    return { ...meta, sessionId: manifest.sessionId, blob };
}
