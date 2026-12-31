// Converts imported recordings to MP3 (js/mp3Convert.mjs has the why).
//
// The original is always stored first and converted where it is, so a refusal,
// a cancel, a full disk or a phone that kills the page mid-way leaves the
// recording as it was. The one exception is a file too large to store as it is.
import Vue from 'vue';
import eventBus from '@/eventBus.js';
import { convertBuffer, isHeavyToConvert, sameLength, smallestMp3Bytes, verifyMp3 } from '@/js/mp3Convert.mjs';
import { detectInstallPlatform, platformGroup } from '@/js/installPlatform.mjs';
import { decodeBlob, createMp3FileEncoder, ExportCancelled } from '@/services/sessionExport.js';
import {
    buildClip, readManifest, canConvertToMp3, replaceWithMp3, headroomBytes, holdBackup, releaseBackup,
    hasAudioLocks, importAudioFile, MAX_IMPORT_AUDIO_BYTES,
} from '@/services/sessionAudioStore.js';
import { syncDropbox } from '@/services/dropbox.js';

// Outlives the page that started it, like the player. One at a time: each holds
// a whole decoded recording. `stage` is '', 'storing' (an import's original),
// 'preparing', 'encoding', 'verifying', 'saving', then 'finishing', from which
// there is no way back.
//
// `cancelled` is reset only when an operation starts, and an import is ONE
// operation: a Stop pressed while its original is being stored still counts
// when the converting would begin. `kept`, for an import: whether the original
// is stored (null until that is known). `shrinking`: it is shrinkRecording.js's.
const IDLE = { sessionId: null, stage: '', done: 0, total: 0, cancelled: false, importing: false, kept: null, shrinking: false };
export const conversion = Vue.observable({ ...IDLE });

export function cancelConversion() { conversion.cancelled = true; }

// Whether converting this much audio may be more than this device can hold.
export function isHeavyHere(seconds) {
    const { userAgent, maxTouchPoints } = typeof navigator === 'undefined' ? {} : navigator;
    return isHeavyToConvert(seconds, platformGroup(detectInstallPlatform({ userAgent, maxTouchPoints })) !== 'desktop');
}

// Also where a Cancel takes effect.
export function enter(stage) {
    if (conversion.cancelled) throw new ExportCancelled();
    conversion.stage = stage;
}

async function convert(blob, name, durationSeconds) {
    enter('preparing');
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
        isCancelled: () => conversion.cancelled,
    });
    buffer = null;   // hundreds of megabytes, and the check decodes too
    enter('verifying');
    await verifyMp3(result, seconds, decodeBlob);
    enter('saving');
    const stem = String(name || '').replace(/\.[^./\\]+$/, '') || 'recording';
    return { file: new File([result], `${stem}.mp3`, { type: 'audio/mpeg' }), seconds };
}

const BUSY = 'another recording is being converted';

// Resolves what `work` does, or null when cancelled.
export async function exclusively(sessionId, start, work) {
    if (conversion.sessionId) throw new Error(BUSY);
    Object.assign(conversion, IDLE, { sessionId }, start);
    // Or the backup uploads an original that is about to be replaced.
    holdBackup(sessionId);
    try {
        return await work();
    } catch (e) {
        if (e instanceof ExportCancelled) return null;
        throw e;
    } finally {
        releaseBackup(sessionId);
        Object.assign(conversion, IDLE);
    }
}

// `source` is the file the recording was stored from, if at hand: that spares
// reading it back.
async function convertStored(sessionId, source) {
    enter('preparing');
    // Refused by replaceWithMp3() too, but only after minutes of work.
    if (!hasAudioLocks()) throw new Error('this browser is too old to do it safely');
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
    eventBus.$emit('sessionAudioReplaced', { sessionId });
    return true;
}

// Converts a stored recording in place. Resolves true, or false when cancelled.
export async function convertRecording(sessionId) {
    if (!await exclusively(sessionId, { stage: 'preparing' }, () => convertStored(sessionId, null))) return false;
    try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
    return true;
}

// Stores an imported file, then converts it where it is. Only a file that
// cannot be stored as it is gets converted first. Never throws; resolves
// { kept, converted, conversionError, error, code }, `error` being why there is
// no audio at all.
export async function importAsMp3(sessionId, file, durationSeconds) {
    const audio = { kept: false, converted: false, conversionError: '', error: '', code: '' };
    let refusal = null;
    const storeOriginal = async () => {
        try {
            await importAudioFile(sessionId, file, { durationSeconds });
            audio.kept = true;
        } catch (e) { refusal = e || new Error('The recording could not be stored.'); }
        return audio.kept || ['too-large', 'storage'].includes(refusal.code);
    };
    try {
        if (conversion.sessionId) {
            if (await storeOriginal()) throw new Error(BUSY);
        } else {
            await exclusively(sessionId, { stage: 'storing', importing: true }, async () => {
                const worthConverting = await storeOriginal();
                conversion.kept = audio.kept;
                if (!worthConverting) return;
                if (audio.kept) {
                    audio.converted = await convertStored(sessionId, file);
                    return;
                }
                const made = await convert(file, file.name, durationSeconds);
                await importAudioFile(sessionId, made.file, {
                    durationSeconds: made.seconds,
                    beforeCommit: () => enter('finishing'),
                });
                audio.kept = audio.converted = true;
            });
        }
    } catch (e) {
        audio.conversionError = ((e && e.message) || String(e)).replace(/\.$/, '');
    }
    if (!audio.kept) {
        audio.error = refusal.message || String(refusal);
        audio.code = refusal.code || '';
    }
    return audio;
}
