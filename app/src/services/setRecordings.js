// The recordings of saved sets on this device, and playing one of them from the
// Sets page. Which they are is decided in js/setRecordings.mjs.
import store from '@/services/store.js';
import liveAnalysisService from '@/services/liveAnalysis.js';
import { listManifests } from '@/services/sessionAudioStore.js';
import { dropboxState } from '@/services/dropbox.js';
import { playSessionSet } from '@/services/sessionPlayerHost.js';
import { hasSoundIn } from '@/js/mutedAudio.mjs';
import { indexRecordingsBySet } from '@/js/setRecordings.mjs';
import { sessionDetections } from '@/js/tuneRecordings.mjs';

// { bySet, sessions }: playable here means as for a favourite's ▶, that this
// device holds the audio or Dropbox may.
export async function loadSetRecordings(sets) {
    const [sessions, manifests] = await Promise.all([store.getLiveSessions(), listManifests()]);
    const local = new Map(manifests.filter(m => m.segments && m.segments.length).map(m => [m.sessionId, m]));
    const cloud = dropboxState.enabled && dropboxState.connected;
    return {
        sessions: new Map(sessions.map(s => [s.id, s])),
        bySet: indexRecordingsBySet(sets, sessions, id => local.has(id) || cloud,
                                    (id, tune) => !local.has(id) || hasSoundIn(local.get(id), tune)),
    };
}

// Called straight from the tap: iOS starts sound only inside it. Resolves to an
// error message, or ''.
export async function playSetRecording(entry, session, how, onError) {
    // Session Tools then opens on the session being played, unless it holds an
    // unsaved edit to another one. The same guards as in Favourites.
    const workspace = store.state.sessionWorkspace;
    const sameSession = workspace && workspace.session && workspace.session.id === session.id;
    const playing = playSessionSet({
        sessionId: session.id,
        sessionName: entry.sessionName,
        detections: sessionDetections(session),
        detectionIds: entry.detectionIds,
        how,
    }, { onError });
    if (sameSession || !(workspace && workspace.pending)) {
        if (session.id === liveAnalysisService.sessionId) store.state.sessionWorkspace = null;
        else if (!sameSession) store.state.sessionWorkspace = { session: { ...session }, detections: null, pending: null };
    }
    const { ok, error } = await playing;
    return ok ? '' : error;
}
