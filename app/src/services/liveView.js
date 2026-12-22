// The live view (the follow-score overlay) for the whole app.
//
// Mounted once, by LiveViewHost in App.vue, and opened from anywhere. It is
// independent of the session: opening it never creates, resumes or saves a
// session, and pausing a Session Capture leaves it running.
//
// It follows one of two sources:
//   'mic'       — listening: the microphone and the analysis loop (see the
//                 listener/capture split in services/liveAnalysis.js);
//   'recording' — the session recording being played, from the session's own
//                 tune list (js/recordingFollow.mjs). No microphone.
//
// Playback that stops never turns into listening by itself: people pause to
// read the notes, and a microphone must not open unasked. The view offers it
// (listenWithMicrophone). Playback that STARTS does take the view over.
import Vue from 'vue';
import liveAnalysisService from './liveAnalysis.js';
import ffBackend from './backend.js';
import { playerHost, sessionPlayer } from './sessionPlayerHost.js';
import { clearLastShown } from '@/js/liveScoreFollow.mjs';
import { openingSource } from '@/js/recordingFollow.mjs';

export const liveView = Vue.observable({
    open: false,
    source: 'mic',
    // While the microphone is being opened, for the button's spinner.
    starting: false,
    // Why the last open did not reach the score. The host shows it; the
    // overlay never opens over a microphone that did not open, since a
    // full-screen score would hide the reason.
    error: '',
});

// Opens the microphone for the view. True when it is listening; otherwise
// `error` says why not.
//
// Every dependency is reached at call time, never captured at module
// evaluation: this module is imported from views that sit inside the
// backend → router → view import cycle (see practiceFollow.js).
async function startListening() {
    liveView.error = '';
    liveView.starting = true;
    try {
        if (!(await ffBackend.indexReady())) {
            liveView.error = 'The tune database is not available yet, so nothing can be recognised.';
            return false;
        }
        // A fresh listening run starts with an empty list, and its first
        // detection can share a tuneId with whatever the overlay last showed —
        // which would read as "same tune, no reload" and could resurrect a
        // stale manual override. The same goes for a tune last shown from a
        // recording.
        if (!liveAnalysisService.isListening || liveView.source !== 'mic') clearLastShown();
        await liveAnalysisService.setLiveViewActive(true);
        return true;
    } catch (e) {
        console.warn('Live view could not start listening:', e && e.message);
        liveView.error = 'Could not access the microphone. Please check permissions.';
        return false;
    } finally {
        liveView.starting = false;
    }
}

function stopListening() {
    return liveAnalysisService.setLiveViewActive(false)
        .catch(e => console.warn('Could not stop listening:', e && e.message));
}

// One tap from anywhere to "show me what is playing".
export async function openLiveView() {
    if (liveView.open || liveView.starting) return;
    const source = openingSource({
        playing: playerHost.playback.playing,
        engaged: playerHost.engaged,
        capturing: liveAnalysisService.isRunning,
    });
    if (source === 'recording') {
        liveView.error = '';
        clearLastShown();
        liveView.source = 'recording';
        liveView.open = true;
        return;
    }
    if (!(await startListening())) return;
    // A recording started while the microphone was opening.
    if (playerHost.playback.playing) {
        clearLastShown();
        liveView.source = 'recording';
        liveView.open = true;
        await stopListening();
        return;
    }
    liveView.source = 'mic';
    liveView.open = true;
}

// The user's tap: from a recording that has stopped to the room.
export async function listenWithMicrophone() {
    if (!liveView.open || liveView.source === 'mic' || liveView.starting) return;
    const player = sessionPlayer();
    // The microphone would only hear the recording.
    if (player && playerHost.playback.playing) player.pause();
    if (!(await startListening())) return;
    // Closed, or playing again, while the microphone was opening.
    if (!liveView.open || playerHost.playback.playing) {
        await stopListening();
        return;
    }
    liveView.source = 'mic';
}

// A recording started playing (the lock screen's ▶, for instance) under a view
// that is listening. The microphone is released unless a Session Capture
// still uses it.
export function followRecording() {
    if (!liveView.open || liveView.source === 'recording') return Promise.resolve();
    clearLastShown();
    // First, so that the listener stopping does not close the view.
    liveView.source = 'recording';
    return stopListening();
}

// Releases the microphone unless a Session Capture is still using it. A
// recording carries on playing.
export function closeLiveView() {
    if (!liveView.open) return Promise.resolve();
    liveView.open = false;
    return liveView.source === 'mic' ? stopListening() : Promise.resolve();
}
