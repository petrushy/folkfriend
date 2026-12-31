// Deletes the muted stretches of a finished recording. See js/mutedAudio.mjs.
import eventBus from '@/eventBus.js';
import { removablePieces } from '@/js/mutedAudio.mjs';
import { readManifest, pruneSegments, holdBackup, releaseBackup } from '@/services/sessionAudioStore.js';
import { conversion } from '@/services/mp3Conversion.js';
import { syncDropbox } from '@/services/dropbox.js';

export async function removeMuted(sessionId) {
    if (conversion.sessionId) throw new Error('A recording is being converted. Try again when it is done.');
    // Or the backup reads pieces that are being deleted.
    holdBackup(sessionId);
    try {
        const pieces = removablePieces(await readManifest(sessionId));
        if (!pieces.length) throw new Error('There is no silent part to remove.');
        if (!await pruneSegments(sessionId, pieces.map(p => p.index))) {
            throw new Error('The recording could not be read.');
        }
    } finally {
        releaseBackup(sessionId);
    }
    eventBus.$emit('sessionAudioReplaced', { sessionId });
    try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
}
