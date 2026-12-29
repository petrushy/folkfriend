// Saves an analysed recording file as a Past Session, with its audio.
//
// Session Tools analyses an imported file in fileSessionAnalysis.js; this is
// the step after it. The result is indistinguishable, to everything else in the
// app, from a session recorded live: a record in 'liveSessions' (so it is in
// Past Sessions and syncs through Firebase) and, when the audio is kept, a
// recording in sessionAudioStore (so it plays, seeks from the tune list, and is
// picked up by the Dropbox backup on its next pass).
//
// ORDER: the record first, then the audio. The tune list is the part the user
// cannot get back without re-running the analysis; the audio is a copy of a
// file they already have. So a failure to keep the audio — no room, a file too
// large to hold — leaves a saved session without a recording and says why,
// rather than saving nothing. The reverse order would leave audio no record
// points at, which is the largest orphan this app can produce.

import store from './store.js';
import { holdBackup, importAudioFile, importedMimeType, isSliceable, releaseBackup } from './sessionAudioStore.js';
import { convertFile, convertRecording } from './mp3Conversion.js';
import { syncDropbox } from './dropbox.js';
import { parseClockTime } from '@/js/sessionAnalysis.js';
import {
    importedSessionRecord,
    importedTunes,
    newImportedSessionId,
    shouldImportAsMp3,
} from '@/js/sessionImport.mjs';

// With `format` 'mp3', a long file that cannot be read in pieces is converted
// (see js/mp3Convert.mjs) AFTER it has been stored as it is, so nothing that
// goes wrong with that costs the audio. Only a file that cannot be stored as it
// is gets converted first.
//
// Returns { session, audio: { kept, converted, conversionError, error, code } }.
// Throws only when the
// session record itself could not be saved, in which case nothing was stored.
export async function saveImportedSession({
    file, rows, durationSeconds, startedAt, name = '', keepAudio = true,
    format = 'original',
}) {
    if (!file) throw new Error('No recording is selected.');
    if (!(durationSeconds > 0)) throw new Error('Analyse the recording before saving it.');
    if (!Number.isFinite(startedAt)) throw new Error('Enter when the session was recorded.');

    const id = newImportedSessionId();
    const record = importedSessionRecord({
        id,
        name,
        startedAt,
        durationSeconds,
        fileName: file.name,
        tunes: importedTunes(rows, parseClockTime),
    });
    const session = await store.upsertLiveSession(record);

    const audio = { kept: false, converted: false, conversionError: '', error: '', code: '' };
    if (keepAudio) {
        const asMp3 = format === 'mp3' && shouldImportAsMp3(isSliceable(importedMimeType(file)), durationSeconds);
        // Before it is stored, or the backup may start on the original.
        if (asMp3) holdBackup(id);
        try {
            await keepAudioOf(id, file, durationSeconds, asMp3, audio);
        } catch (e) {
            audio.error = (e && e.message) || String(e);
            audio.code = (e && e.code) || '';
        } finally {
            releaseBackup(id);
        }
    }
    // Not awaited and never fatal: the backup is its own loop, runs whatever
    // happens here, and is a no-op unless the user has connected Dropbox.
    if (audio.kept) {
        try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
    }
    return { session: session || record, audio };
}

async function keepAudioOf(id, file, durationSeconds, asMp3, audio) {
    try {
        await importAudioFile(id, file, { durationSeconds });
        audio.kept = true;
    } catch (e) {
        if (!asMp3 || !['too-large', 'storage'].includes(e && e.code)) throw e;
        const made = await convertFile(id, file, durationSeconds).catch((failure) => {
            audio.conversionError = (failure && failure.message) || String(failure);
        });
        if (!made) throw e;   // cancelled or failed: why the original was refused
        await importAudioFile(id, made.file, { durationSeconds: made.seconds });
        audio.kept = audio.converted = true;
        return;
    }
    if (!asMp3) return;
    try {
        audio.converted = await convertRecording(id, { source: file });
    } catch (e) {
        audio.conversionError = (e && e.message) || String(e);
    }
}
