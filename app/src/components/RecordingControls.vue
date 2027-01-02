<template>
    <div>
        <div class="recordingTime">
            <div class="recordingTrack">
                <input
                    type="range"
                    min="0"
                    step="0.1"
                    aria-label="Position in the recording"
                    :max="length"
                    :value="position"
                    :disabled="!here"
                    :aria-valuetext="clock(position)"
                    @input="seek(+$event.target.value)"
                >
                <i
                    v-if="here && loop"
                    :style="loopStyle"
                />
            </div>
            <span>{{ clock(position) }} / {{ clock(length) }}</span>
        </div>
        <div
            v-if="here && player.error"
            class="recordingError"
            role="alert"
        >
            {{ player.error }}
        </div>
        <div
            v-if="looping && !panel"
            class="playPanel"
        >
            <div
                class="loopChoices"
                role="group"
                aria-label="What to loop"
            >
                <button
                    :aria-pressed="String(!marked)"
                    @click.stop="loopWhole"
                >
                    Whole tune
                </button>
                <button
                    :disabled="!here"
                    @click.stop="markHere('from')"
                >
                    Start here
                </button>
                <button
                    :disabled="!here"
                    @click.stop="markHere('to')"
                >
                    End here
                </button>
            </div>
            <div class="loopAdjust">
                <template v-if="marked">
                    <span
                        v-for="end in ['from', 'to']"
                        :key="end"
                        class="loopEnd"
                        :class="end"
                    >
                        {{ end === 'from' ? 'Start' : 'End' }}
                        <button
                            v-for="by in [-1, 1]"
                            :key="by"
                            :disabled="!moved(end, by)"
                            :aria-label="`${end === 'from' ? 'Start' : 'End'} half a second ${by < 0 ? 'earlier' : 'later'}`"
                            @click.stop="setMark(moved(end, by))"
                        ><v-icon>{{ by < 0 ? icons.earlier : icons.later }}</v-icon></button>
                    </span>
                    <span
                        class="loopLength"
                        aria-live="polite"
                    >{{ (loop.to - loop.from).toFixed(1) }} s</span>
                </template>
                <span v-else>{{ here ? 'Tap Start here and End here while it plays to loop less.' : 'Play it to choose what to loop.' }}</span>
            </div>
        </div>
        <div
            v-if="panel === 'speed'"
            class="playPanel"
        >
            <!-- Keyed: a speed the browser refuses puts the thumb back. -->
            <v-slider
                :key="player.speedSliderKey"
                :value="player.speedPercent"
                :min="player.PLAYBACK_RATE_MIN * 100"
                :max="player.PLAYBACK_RATE_MAX * 100"
                :step="player.PLAYBACK_RATE_STEP * 100"
                label="Speed"
                aria-label="Speed"
                hide-details
                @input="player.setPlaybackRate($event / 100)"
            />
        </div>
        <div
            v-if="panel === 'sound'"
            class="playPanel"
        >
            <v-slider
                :value="player.volumePercent"
                :min="player.VOLUME_MIN * 100"
                :max="player.VOLUME_MAX * 100"
                :step="player.VOLUME_STEP * 100"
                label="Volume"
                aria-label="Volume"
                hide-details
                @input="player.setVolume($event / 100)"
            >
                <template #append>
                    <span class="recordingVolume">{{ player.volumePercent }}%</span>
                </template>
            </v-slider>
            <v-switch
                :input-value="player.normalize"
                dense
                hide-details
                class="mt-1 mb-2"
                label="Even out the loudness"
                @change="player.setNormalize(!!$event)"
            />
            <router-link :to="{ name: 'session-analysis', query: { session: entry.sessionId } }">
                Open the whole session
            </router-link>
        </div>
        <div
            v-if="following && here && note"
            class="followReadout"
            aria-live="polite"
        >
            {{ note }}
        </div>
        <div class="playButtons">
            <button
                :aria-busy="String(starting)"
                @click.stop="playButton"
            >
                <v-icon>{{ playing ? icons.pause : icons.play }}</v-icon>
                {{ playing ? 'Pause' : 'Play' }}
            </button>
            <button
                title="Back to the start"
                :disabled="!here"
                @click.stop="restart"
            >
                <v-icon>{{ icons.restart }}</v-icon>
                Restart
            </button>
            <button
                :aria-pressed="String(looping)"
                :title="looping ? 'Loop on' : 'Loop off'"
                @click.stop="toggleLoop"
            >
                <v-icon>{{ icons.repeat }}</v-icon>
                Loop
            </button>
            <button
                :aria-pressed="String(following && !!contour)"
                :disabled="!contour"
                :title="following ? 'Stop following' : 'Mark the line being played and keep it in view'"
                @click.stop="setFollowing(!following)"
            >
                <v-icon>{{ icons.follow }}</v-icon>
                Follow
            </button>
            <button
                :aria-expanded="String(panel === 'speed')"
                @click.stop="togglePanel('speed')"
            >
                <b>{{ player ? player.speedPercent : 100 }}%</b>
                Speed
            </button>
            <button
                :class="{ changed: player && (player.volume !== 1 || player.normalize) }"
                :aria-expanded="String(panel === 'sound')"
                title="Volume and more"
                @click.stop="togglePanel('sound')"
            >
                <v-icon>{{ icons.volumes }}</v-icon>
                Sound
            </button>
            <button
                :title="fullscreen ? 'Leave full screen' : 'Full screen'"
                @click.stop="toggleFullScreen()"
            >
                <v-icon>{{ fullscreen ? icons.fullscreenExit : icons.fullscreen }}</v-icon>
                {{ fullscreen ? 'Exit' : 'Full' }}
            </button>
        </div>
    </div>
</template>

<script>
// The row under a score, for the tune's recording in a saved session in place of
// the score. It owns no sound: everything is the app's one session player's.
import { mdiArrowCollapse, mdiArrowExpand, mdiChevronLeft, mdiChevronRight, mdiCrosshairsGps, mdiPause, mdiPlay, mdiRepeat, mdiSkipPrevious, mdiTuneVertical } from '@mdi/js';
import { playerHost, sessionPlayer } from '@/services/sessionPlayerHost.js';
import { liveView } from '@/services/liveView.js';
import recordingPosition from '@/services/recordingPosition.js';
import { ScoreFollower } from '@/js/scoreFollower.mjs';
import { formatSecondsAsDuration } from '@/js/sessionAnalysis.js';
import { markAt, moveEnd, reachedEnd } from '@/js/recordingLoop.mjs';

const FOLLOW_TICK_MS = 500;

export default {
    name: 'RecordingControls',
    props: {
        // { sessionId, sessionName, detectionId }: js/tuneRecordings.mjs.
        entry: { type: Object, required: true },
        // Loads and plays an entry, looped; resolves whether it plays.
        start: { type: Function, required: true },
        contour: { type: String, default: '' },
        // From AbcDisplay's slot.
        following: { type: Boolean, default: false },
        setFollowing: { type: Function, required: true },
        timeline: { type: Function, required: true },
        fullscreen: { type: Boolean, default: false },
        toggleFullScreen: { type: Function, required: true },
    },
    data: () => ({
        playerHost,
        liveView,
        starting: false,
        // What Loop is until the player has this recording.
        wantsLoop: true,
        panel: null,
        note: '',
        icons: {
            earlier: mdiChevronLeft, later: mdiChevronRight, follow: mdiCrosshairsGps,
            fullscreen: mdiArrowExpand, fullscreenExit: mdiArrowCollapse, pause: mdiPause, play: mdiPlay,
            repeat: mdiRepeat, restart: mdiSkipPrevious, volumes: mdiTuneVertical,
        },
    }),
    computed: {
        player() { return sessionPlayer(); },
        detection() {
            if (this.playerHost.sessionId !== this.entry.sessionId) return null;
            return (this.playerHost.detections || []).find(d => d.id === this.entry.detectionId) || null;
        },
        // The part of the recording this row is about: the tune and a margin.
        stretch() {
            return this.player && this.player.manifest && this.player.sessionId === this.entry.sessionId
                ? this.player.stretchAround(this.detection) : null;
        },
        // The player is at this tune. Elsewhere in the evening, or in another
        // one, nothing here is about what it plays.
        here() {
            const s = this.stretch, at = this.player && this.player.currentSeconds;
            return !!s && !this.starting && at >= s.from - 0.5 && at <= s.to + 0.5;
        },
        playing() { return this.starting || (this.here && this.player.playing); },
        loop() {
            const loop = this.here && this.player.loop;
            return loop && loop.detectionId === this.entry.detectionId ? loop : null;
        },
        looping() { return this.here ? !!this.loop : this.wantsLoop; },
        marked() { return !!this.loop && !!this.loop.marked; },
        length() { return this.stretch ? this.stretch.to - this.stretch.from : 0; },
        position() {
            return this.here ? Math.min(this.length, Math.max(0, this.player.currentSeconds - this.stretch.from)) : 0;
        },
        loopStyle() {
            const percent = at => (at - this.stretch.from) / this.length;
            // The thumb's middle does not reach the track's ends.
            const left = p => `calc(${p * 100}% + ${8 - p * 16}px)`;
            return { left: left(percent(this.loop.from)), width: `calc((100% - 16px) * ${(this.loop.to - this.loop.from) / this.length})` };
        },
        readsPosition() {
            return this.following && !!this.contour && this.playing && this.here && !this.liveView.open;
        },
    },
    watch: {
        'player.currentSeconds'(at, before) {
            if (this.here && this.player.playing && !this.player.loop && !this.player.set && reachedEnd(before, at, this.stretch.to)) this.player.pause();
        },
        here: { immediate: true, handler(here) { this._claimPlayer(here); } },
        // One from another page has no stretch to seek in yet.
        loop: { immediate: true, handler(loop) { if (loop && !loop.within) this.player.loopTune(this.entry.detectionId); } },
        entry() { this.panel = null; },
        readsPosition: { immediate: true, handler(on) { this._readPosition(on); } },
        following(on) { if (!on) this._showLine(null); },
    },
    beforeDestroy() {
        this._claimPlayer(false);
        this._readPosition(false);
    },
    methods: {
        // By id: opening another setting makes its row before this one is gone.
        _claimPlayer(on) {
            if (on) this.playerHost.onTune = this._uid;
            else if (this.playerHost.onTune === this._uid) this.playerHost.onTune = false;
        },
        clock(seconds) { return formatSecondsAsDuration(seconds); },
        togglePanel(name) { if (this.player) this.panel = this.panel === name ? null : name; },
        // Everything up to the player's own call is synchronous: iOS starts
        // sound only inside the tap.
        async playButton() {
            if (this.starting) return;
            if (this.here) {
                if (!this.player.playing && !this.loop && this.player.currentSeconds >= this.stretch.to - 0.5) this.restart(true);
                else this.player.togglePlay();
                return;
            }
            const entry = this.entry, looped = this.wantsLoop;
            this.starting = true;
            try {
                if (!await this.start(entry) || entry !== this.entry) return;
                if (looped) this.player.loopTune(entry.detectionId);
                else this.player.stopLooping();
            } finally {
                this.starting = false;
            }
        },
        restart(play) {
            const from = this.loop ? this.loop.from : Math.max(this.stretch.from, this.player.audioSpan(this.detection).from);
            this.player.playFrom(from, { autoplay: play === true || this.player.playing });
        },
        seek(position) {
            if (this.here) this.player.playFrom(this.stretch.from + position, { autoplay: this.player.playing });
        },
        toggleLoop() {
            // Behind another panel it is asked for, not switched off.
            if (this.looping && this.panel) { this.panel = null; return; }
            this.panel = null;
            this.wantsLoop = !this.looping;
            if (!this.here) return;
            if (this.wantsLoop) this.player.loopTune(this.entry.detectionId);
            else this.player.stopLooping();
        },
        loopWhole() { if (this.here) this.player.loopTune(this.entry.detectionId); },
        setMark(mark) { if (mark) this.player.loopTune(this.entry.detectionId, mark); },
        markHere(end) {
            const mark = markAt(this.loop, end, this.player.exactSeconds(), this.stretch);
            this.setMark(mark);
            // Heard at once, rather than after the rest of the tune.
            if (mark && end === 'to') this.player.playFrom(mark.from, { autoplay: this.player.playing });
        },
        moved(end, by) { return moveEnd(this.loop, end, by, this.stretch); },
        _readPosition(on) {
            clearInterval(this._timer);
            this._timer = null;
            if (on) {
                this._follower = new ScoreFollower();
                this._epoch = null;
                this._timer = setInterval(() => this._updateLine(), FOLLOW_TICK_MS);
                recordingPosition.start();
            } else if (!this.liveView.open) {
                // The live view reads the same recording, with the same reader.
                recordingPosition.stop();
            }
        },
        _updateLine() {
            recordingPosition.start(); // another setting's row may have stopped it
            if (recordingPosition.epoch !== this._epoch) {
                this._epoch = recordingPosition.epoch;
                this._follower.reset();
            }
            const { line } = this._follower.update({
                position: recordingPosition.position,
                storedContour: this.contour,
                timeline: this.timeline(),
                nowMs: recordingPosition.nowMs(),
                readAhead: true,
            });
            this.note = recordingPosition.note;
            this._showLine(line);
        },
        _showLine(line) { this.$emit('line', line); },
    },
};
</script>

<style scoped src="@/styles/playControls.css"></style>
<style scoped>
.recordingTime {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 560px;
    margin: 0 auto;
    padding: 0 12px;
    font-size: 14px;
    white-space: nowrap;
}

.recordingTrack {
    position: relative;
    flex: 1;
    display: flex;
}

.recordingTrack input {
    width: 100%;
    height: 40px;
    margin: 0;
    accent-color: #00796b;
}

/* What is looped, over the line; taps go through it. */
.recordingTrack i {
    position: absolute;
    top: 12px;
    height: 16px;
    border: solid #00897b;
    border-width: 0 3px;
    background: rgba(0, 150, 136, 0.25);
    pointer-events: none;
}

.recordingError {
    max-width: 560px;
    margin: 0 auto;
    padding: 0 12px 4px;
    font-size: 14px;
}

.recordingVolume { line-height: 32px; margin-top: -4px; }

.loopChoices button:disabled,
.playButtons button:disabled { opacity: 0.4; }
</style>
