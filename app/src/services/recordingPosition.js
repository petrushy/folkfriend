// The app's one js/recordingPosition.mjs, wired to the session player, the
// audio store and the transcriber. Dependencies are reached through functions,
// never captured: see the import-cycle note in services/practiceFollow.js.
import { RecordingPosition } from '@/js/recordingPosition.mjs';
import { sessionPlayer } from '@/services/sessionPlayerHost.js';
import { buildClip, playsWhole } from '@/services/sessionAudioStore.js';
import { decodeBlob } from '@/services/sessionExport.js';
import ffBackend from '@/services/backend.js';
import eventBus from '@/eventBus.js';

export default new RecordingPosition({
    state() {
        const player = sessionPlayer();
        if (!player || !player.sessionId || !player.manifest) return null;
        return {
            sessionId: player.sessionId,
            manifest: player.manifest,
            seconds: player.currentSeconds,
            rate: player.playbackRate,
        };
    },
    buildClip: (...args) => buildClip(...args),
    playsWhole: track => playsWhole(track),
    decode: blob => decodeBlob(blob),
    transcribe: (pcm, rate) => ffBackend.transcribePCMSignal(pcm, rate),
    emit: () => eventBus.$emit('recordingScorePosition'),
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    visible: () => document.visibilityState !== 'hidden',
});
