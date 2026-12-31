// Recordings made by the iOS app's own recorder, brought into Past Sessions.
//
// The native recorder (ios/App/App/LiveCapture.swift) keeps a stereo CAF and a
// JSON history of what the search returned for each window. It decides nothing
// about the tune list: the history goes through the same bias, thresholds and
// clustering as a file analysed here, so the two cannot drift.
//
// The CAF is the lossless original; the app gets a stereo AAC copy. Importing
// never removes the original, only removeNativeTake() does.
import { Capacitor, registerPlugin } from '@capacitor/core';
import store from './store.js';
import { headroomBytes, importAudioFile, probeManifest, MAX_IMPORT_AUDIO_BYTES } from './sessionAudioStore.js';
import { syncDropbox } from './dropbox.js';
import { biasResultsTowardPrevious } from '@/js/biasResults.mjs';
import { buildSessionDetections, getAnalysisOptions, normaliseQueryResults } from '@/js/sessionAnalysis.js';
import { importedSessionRecord, importedTunes } from '@/js/sessionImport.mjs';

const NativeRecording = registerPlugin('NativeRecording');

// LiveCapture's cadence: ten-second windows, five seconds apart.
const OPTIONS = { ...getAnalysisOptions(0), windowSeconds: 10, stepSeconds: 5, mergeGapSeconds: 10 };
// The recorder searches this dataset only.
const DATASET = 'thesession';
// A held note can match a short contour perfectly.
const MIN_DISTINCT_PITCHES = 3;
// Read across the bridge this much at a time, not hundreds of megabytes.
const READ_BYTES = 8 * 1024 * 1024;

export function nativeRecordingsAvailable() {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeRecording');
}

// One id per take, so importing it again finds the session instead of adding
// a second one.
export function sessionIdForTake(id) {
    return `session-native-${String(id).toLowerCase()}`;
}

export function takeSeconds(history) {
    return history.finalFrame / history.sampleRate;
}

const asResult = c => ({
    setting_id: c.settingID,
    display_name: c.title,
    score: c.score,
    setting: { tune_id: c.tuneID, dataset: DATASET },
});

function windowResults(window) {
    if (Array.isArray(window.candidates)) {
        const contour = window.contour || '';
        const usable = contour.length >= OPTIONS.minContourLength && new Set(contour).size >= MIN_DISTINCT_PITCHES;
        return usable ? window.candidates.map(asResult) : [];
    }
    // The first takes kept only the match the test screen showed.
    return window.tuneID ? [asResult(window)] : [];
}

export function detectionsFromHistory(history) {
    const matches = [];
    const windows = [...(history.windows || [])].sort((a, b) => a.endFrame - b.endFrame);
    for (const window of windows) {
        const previous = matches.length ? matches[matches.length - 1].tuneId : null;
        const match = normaliseQueryResults(
            biasResultsTowardPrevious(windowResults(window), previous, OPTIONS.previousTuneBiasDelta), OPTIONS);
        if (!match) continue;
        matches.push({
            ...match,
            startSeconds: window.startFrame / history.sampleRate,
            // Where the window ENDS, the stamp a live window gets too.
            audioSeconds: window.endFrame / history.sampleRate,
        });
    }
    return buildSessionDetections(matches, OPTIONS, { final: true });
}

// { takes: [{ id, sessionId, startedAt, seconds, bytes, history, imported,
// hasAudio, copied }], unfinished: [{ id, startedAt, bytes }] }, newest first.
// `copied` is whether Past Sessions really has its audio. `unfinished` are takes
// that were never closed, without one being recorded now.
export async function listNativeTakes() {
    const [{ takes, unfinished }, sessions] = await Promise.all([
        NativeRecording.list(), store.getLiveSessionsStrict(),
    ]);
    const stored = new Set(sessions.map(s => s.id));
    const listed = await Promise.all(takes.map(async ({ id, history, bytes }) => {
        const sessionId = sessionIdForTake(id);
        const { state } = await probeManifest(sessionId);
        const imported = stored.has(sessionId);
        return {
            id,
            sessionId,
            history,
            bytes,
            startedAt: Date.parse(history.startedAt),
            seconds: takeSeconds(history),
            imported,
            hasAudio: state !== 'absent',
            copied: imported && state === 'ok',
        };
    }));
    const newestFirst = (a, b) => b.startedAt - a.startedAt;
    return { takes: listed.sort(newestFirst), unfinished: [...unfinished].sort(newestFirst) };
}

// What the user is asked before one is deleted.
export function deletionQuestion(take) {
    if (take.copied) {
        return 'Delete the original of this recording? Past Sessions keeps its tune list and a compressed copy of ' +
            'the audio. The uncompressed original cannot be brought back.';
    }
    const lost = !take.history ? 'It was never finished and cannot be added to Past Sessions.'
        : take.imported ? 'Its audio is NOT in Past Sessions, only its tune list.'
            : 'It has NOT been added to Past Sessions.';
    return `Delete this recording? ${lost} This is the only copy, and it cannot be brought back.`;
}

export async function removeNativeTake(take) {
    await NativeRecording.remove({ id: take.id });
}

async function readFileInPieces(url, size) {
    const parts = [];
    for (let from = 0; from < size; from += READ_BYTES) {
        const to = Math.min(size, from + READ_BYTES);
        const response = await fetch(url, { headers: { Range: `bytes=${from}-${to - 1}` } });
        const part = await response.blob();
        if (part.size !== to - from) throw new Error('The recording could not be read from the device.');
        parts.push(part);
    }
    return parts;
}

async function copyAudio(take) {
    const room = await headroomBytes();
    const maxBytes = Math.floor(room === null ? MAX_IMPORT_AUDIO_BYTES : Math.min(MAX_IMPORT_AUDIO_BYTES, room));
    if (maxBytes <= 0) throw new Error('Not enough free storage to keep this recording.');
    const { token, path, size } = await NativeRecording.prepare({ id: take.id, maxBytes });
    try {
        const parts = await readFileInPieces(Capacitor.convertFileSrc(path), size);
        const file = new File(parts, 'FolkFriend recording.aac', { type: 'audio/aac' });
        await importAudioFile(take.sessionId, file, { durationSeconds: take.seconds });
    } finally {
        NativeRecording.release({ token }).catch(() => {});
    }
}

// The tune list first, then the audio, as saveImportedSession() does. Importing
// again only adds audio that is missing: the stored list may have been edited.
// Resolves { sessionId, audioError }; throws when the list could not be saved.
export async function importNativeTake(take) {
    const sessions = await store.getLiveSessionsStrict();
    if (!sessions.some(s => s.id === take.sessionId)) {
        await store.upsertLiveSession(importedSessionRecord({
            id: take.sessionId,
            startedAt: take.startedAt,
            durationSeconds: take.seconds,
            tunes: importedTunes(detectionsFromHistory(take.history)),
        }));
    }
    let audioError = '';
    if ((await probeManifest(take.sessionId)).state === 'absent') {
        try {
            await copyAudio(take);
            Promise.resolve(syncDropbox()).catch(() => {});
        } catch (e) {
            audioError = (e && e.message) || String(e);
        }
    }
    return { sessionId: take.sessionId, audioError };
}
