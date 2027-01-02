<template>
    <div>
        <!-- The ONE live view, mounted for the life of the app so it can be
             opened from any page and survives navigation underneath it.
             See services/liveView.js. -->
        <LiveScoreFollow
            v-if="liveView.open"
            :key="liveView.source"
            :detections="recording ? recordingDetections : detections"
            :recording="recording"
            :recording-seconds="recordingSeconds"
            :recording-speed="recordingSpeed"
            :mic-starting="liveView.starting"
            @close="close"
            @open-tune="openTune"
            @convert="reviewConversion"
            @transport="onTransport"
            @listen="listen"
        />
        <v-snackbar :value="!!liveView.error" :timeout="8000" bottom @input="onSnackbar">
            {{ liveView.error }}
        </v-snackbar>
    </div>
</template>

<script>
import eventBus from '@/eventBus.js';
import { navigation } from '@/router/index.js';
import liveAnalysisService from '@/services/liveAnalysis.js';
import LiveScoreFollow from '@/components/LiveScoreFollow.vue';
import {
    liveView, closeLiveView, followRecording, listenWithMicrophone,
} from '@/services/liveView.js';
import { playerHost, sessionPlayer } from '@/services/sessionPlayerHost.js';
import { recordingDetection } from '@/js/recordingFollow.mjs';
import { buildDetectionRow } from '@/js/sessionAnalysis.js';

export default {
    name: 'LiveViewHost',
    components: { LiveScoreFollow },
    data: () => ({
        liveView,
        playerHost,
        detections: [],
    }),
    computed: {
        // The recording being followed, or null while listening. The position
        // is separate: it changes several times a second.
        recording() {
            if (this.liveView.source !== 'recording') return null;
            const { playing, ended, inTune, loading } = this.playerHost.playback;
            const player = sessionPlayer();
            return {
                sessionName: this.playerHost.sessionName,
                playing, ended, inTune, loading,
                error: (player && player.error) || '',
                // The tune being looped, by name, or ''.
                loopTitle: (player && player.loop && player.loop.title) || '',
            };
        },
        // The player's own speed control, shown here too: one value, so a tune
        // slowed down in either place is slowed down in both.
        recordingSpeed() {
            const player = this.liveView.source === 'recording' ? sessionPlayer() : null;
            if (!player) return null;
            return {
                percent: player.speedPercent,
                min: player.PLAYBACK_RATE_MIN * 100,
                max: player.PLAYBACK_RATE_MAX * 100,
                step: player.PLAYBACK_RATE_STEP * 100,
                // Changes when the browser refuses a speed, to put the thumb back.
                key: player.speedSliderKey,
            };
        },
        recordingSeconds() {
            const player = this.liveView.source === 'recording' ? sessionPlayer() : null;
            return player ? Math.floor(player.currentSeconds) : 0;
        },
        // The one tune under the playhead; between tunes, the last one.
        recordingDetections() {
            const id = this.playerHost.playback.detectionId;
            const tune = id === null ? null : (this.playerHost.detections || []).find(d => d.id === id);
            const detection = recordingDetection(tune);
            return detection ? [buildDetectionRow(detection)] : [];
        },
    },
    watch: {
        // Opening reads the listener's list as it is NOW: updates that
        // arrived while the view was closed were not kept here.
        'liveView.open'(open) {
            if (open) this._refresh(liveAnalysisService.liveDetections);
        },
        'liveView.source'(source) {
            if (source === 'mic') this._refresh(liveAnalysisService.liveDetections);
        },
        'playerHost.playback.playing'(playing) {
            if (playing) followRecording();
        },
    },
    created() {
        // The live view's OWN list, fed whenever anything is listening —
        // never the session's, which a paused capture stops feeding.
        this._onUpdate = detections => this._refresh(detections);
        // The listener stopped under the view (the loop failed): a score with
        // no microphone behind it claims to follow something it cannot hear.
        // Following a recording it hears nothing anyway, and stays.
        this._onListeningStopped = () => { if (liveView.source === 'mic') liveView.open = false; };
        eventBus.$on('liveViewUpdate', this._onUpdate);
        eventBus.$on('liveListeningStopped', this._onListeningStopped);
        // The phone's or the browser's Back closes the view, rather than
        // changing the page hidden under it.
        this._removeGuard = this.$router.beforeEach((to, from, next) => {
            if (!liveView.open || !navigation.isPopping()) { next(); return; }
            closeLiveView();
            next(false);
        });
    },
    beforeDestroy() {
        eventBus.$off('liveViewUpdate', this._onUpdate);
        eventBus.$off('liveListeningStopped', this._onListeningStopped);
        this._removeGuard();
    },
    methods: {
        _refresh(detections) {
            this.detections = (detections || []).map(buildDetectionRow);
        },
        close() {
            return closeLiveView();
        },
        listen() {
            return listenWithMicrophone();
        },
        // Called straight from the tap: iOS starts audio only in a gesture.
        onTransport({ action, value }) {
            const player = sessionPlayer();
            if (!player) return;
            if (action === 'toggle') player.togglePlay();
            else if (action === 'seek') player.seekBy(value);
            else if (action === 'skip') player.skipTune(value);
            else if (action === 'loop') player.toggleLoop();
            else if (action === 'speed') player.setPlaybackRate(value / 100);
        },
        // The way on from the live view: the overlay covers every page, so it
        // closes first. That releases the microphone unless a Session Capture
        // is using it; the capture itself carries on.
        openTune({ tuneID, settingID, displayName }) {
            closeLiveView();
            this.$router.push({ name: 'tune', query: {
                tuneID: String(tuneID),
                // Exactly the version that was on screen.
                settingID: String(settingID || ''),
                displayName: displayName || '',
            } }).catch(() => {}); // already on that page
        },
        // Offered under the player, on the page of the session being played.
        reviewConversion() {
            const session = this.playerHost.sessionId;
            closeLiveView();
            this.$router.push({ name: 'session-analysis', query: { session } }).catch(() => {});
        },
        onSnackbar(visible) {
            if (!visible) liveView.error = '';
        },
    },
};
</script>
