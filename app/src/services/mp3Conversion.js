// Converts imported recordings to MP3 (js/mp3Convert.mjs has the why): a file
// as it is imported, or a recording already stored on this device.
import Vue from 'vue';
import eventBus from '@/eventBus.js';
import { convertBuffer, sameLength } from '@/js/mp3Convert.mjs';
import { decodeBlob, createMp3FileEncoder, ExportCancelled } from '@/services/sessionExport.js';
import {
    buildClip, readManifest, canConvertToMp3, replaceWithMp3, MAX_IMPORT_AUDIO_BYTES,
} from '@/services/sessionAudioStore.js';
import { syncDropbox } from '@/services/dropbox.js';

// Decoded again before anything is replaced: enough for several seconds.
const CHECK_BYTES = 256 * 1024;

export function mp3NameFor(name) {
    return `${String(name || '').replace(/\.[^./\\]+$/, '') || 'recording'}.mp3`;
}

// Resolves { file, seconds }. The whole recording is decoded at once, as the
// analysis at import did, so a file this device could import it can convert.
export async function convertToMp3(blob, { name, durationSeconds, onProgress, isCancelled } = {}) {
    const buffer = await decodeBlob(blob);
    const { result, seconds } = await convertBuffer(buffer, {
        createEncoder: createMp3FileEncoder,
        bitsPerSecond: blob.size * 8 / durationSeconds,
        maxBytes: MAX_IMPORT_AUDIO_BYTES,
        onProgress,
        isCancelled,
    });
    // A decoder that stops at a damaged frame reports a shorter recording.
    if (!sameLength(seconds, durationSeconds)) {
        throw new Error('only part of the recording could be read');
    }
    const check = await decodeBlob(result.slice(0, CHECK_BYTES));
    if (!(check.length > 0)) throw new Error('the MP3 could not be read back');
    return { file: new File([result], mp3NameFor(name), { type: 'audio/mpeg' }), seconds };
}

// Outlives the page that started it, like the player.
export const conversion = Vue.observable({ sessionId: null, done: 0, total: 0 });
let cancelled = false;

export function cancelConversion() { cancelled = true; }

// Resolves true, or false when cancelled. The stored recording is untouched
// until the finished MP3 has been checked and written beside it.
export async function convertRecording(sessionId) {
    if (conversion.sessionId) throw new Error('Another recording is being converted.');
    conversion.sessionId = sessionId;
    conversion.done = 0;
    conversion.total = 0;
    cancelled = false;
    try {
        const manifest = await readManifest(sessionId);
        if (!canConvertToMp3(manifest)) throw new Error('This recording cannot be converted on this device.');
        const clip = await buildClip(sessionId, 0, manifest.totalSeconds, manifest, { requireComplete: true });
        if (!clip) throw new Error('The recording could not be read.');
        const { file, seconds } = await convertToMp3(clip.blob, {
            name: manifest.sourceFileName,
            durationSeconds: manifest.totalSeconds,
            isCancelled: () => cancelled,
            onProgress: (done, total) => { conversion.done = done; conversion.total = total; },
        });
        await replaceWithMp3(sessionId, manifest, file, { durationSeconds: seconds });
    } catch (e) {
        if (e instanceof ExportCancelled) return false;
        throw e;
    } finally {
        conversion.sessionId = null;
    }
    eventBus.$emit('sessionAudioReplaced', { sessionId });
    try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
    return true;
}
