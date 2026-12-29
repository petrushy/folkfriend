// Converts imported recordings to MP3 (js/mp3Convert.mjs has the why).
//
// The original is always stored first and converted where it is, so a refusal,
// a cancel, a full disk or a phone that kills the page mid-way leaves the
// recording as it was. The one exception is a file too large to store as it is.
import Vue from 'vue';
import eventBus from '@/eventBus.js';
import { convertBuffer, sameLength, smallestMp3Bytes, verifyMp3 } from '@/js/mp3Convert.mjs';
import { decodeBlob, createMp3FileEncoder, ExportCancelled } from '@/services/sessionExport.js';
import {
    buildClip, readManifest, canConvertToMp3, replaceWithMp3, headroomBytes, holdBackup, releaseBackup,
    MAX_IMPORT_AUDIO_BYTES,
} from '@/services/sessionAudioStore.js';
import { syncDropbox } from '@/services/dropbox.js';

// Outlives the page that started it, like the player. One at a time: each holds
// a whole decoded recording. `stage` is '', 'preparing', 'encoding',
// 'verifying', 'saving', then 'finishing', from which there is no way back.
export const conversion = Vue.observable({ sessionId: null, stage: '', done: 0, total: 0 });
let cancelled = false;

export function cancelConversion() { cancelled = true; }

function enter(stage) {
    if (cancelled) throw new ExportCancelled();
    conversion.stage = stage;
}

async function convert(blob, name, durationSeconds) {
    const room = await headroomBytes();
    const maxBytes = room === null ? MAX_IMPORT_AUDIO_BYTES : Math.min(MAX_IMPORT_AUDIO_BYTES, room);
    if (smallestMp3Bytes(durationSeconds) > maxBytes) {
        throw new Error('there is not enough free storage for the MP3');
    }
    let buffer = await decodeBlob(blob);
    // A decoder that stops at a damaged frame gives a shorter recording.
    if (!sameLength(buffer.duration, durationSeconds)) {
        throw new Error('only part of the recording could be read');
    }
    enter('encoding');
    const { result, seconds } = await convertBuffer(buffer, {
        createEncoder: createMp3FileEncoder,
        maxBytes,
        onProgress: (done, total) => { conversion.done = done; conversion.total = total; },
        isCancelled: () => cancelled,
    });
    buffer = null;   // hundreds of megabytes, and the check decodes too
    enter('verifying');
    await verifyMp3(result, seconds, decodeBlob);
    enter('saving');
    const stem = String(name || '').replace(/\.[^./\\]+$/, '') || 'recording';
    return { file: new File([result], `${stem}.mp3`, { type: 'audio/mpeg' }), seconds };
}

// Resolves what `work` does, or null when cancelled.
async function exclusively(sessionId, work) {
    if (conversion.sessionId) throw new Error('another recording is being converted');
    Object.assign(conversion, { sessionId, stage: 'preparing', done: 0, total: 0 });
    cancelled = false;
    // Or the backup uploads an original that is about to be replaced.
    holdBackup(sessionId);
    try {
        return await work();
    } catch (e) {
        if (e instanceof ExportCancelled) return null;
        throw e;
    } finally {
        releaseBackup(sessionId);
        Object.assign(conversion, { sessionId: null, stage: '' });
    }
}

// For a file that cannot be stored as it is. Resolves { file, seconds }, or
// null when cancelled.
export function convertFile(sessionId, file, durationSeconds) {
    return exclusively(sessionId, () => convert(file, file.name, durationSeconds));
}

// Converts a stored recording in place. Resolves true, or false when cancelled.
// `source` is the file it was stored from, if at hand: that spares reading the
// recording back.
export async function convertRecording(sessionId, { source = null } = {}) {
    const converted = await exclusively(sessionId, async () => {
        const manifest = await readManifest(sessionId);
        if (!canConvertToMp3(manifest)) throw new Error('it cannot be converted on this device');
        const original = source ||
            (await buildClip(sessionId, 0, manifest.totalSeconds, manifest, { requireComplete: true }) || {}).blob;
        if (!original) throw new Error('it could not be read');
        const { file, seconds } = await convert(original, manifest.sourceFileName, manifest.totalSeconds);
        await replaceWithMp3(sessionId, manifest, file, {
            durationSeconds: seconds,
            beforeCommit: () => enter('finishing'),
        });
        return true;
    });
    if (!converted) return false;
    eventBus.$emit('sessionAudioReplaced', { sessionId });
    try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
    return true;
}
