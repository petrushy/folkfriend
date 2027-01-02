<template>
    <div
        class="set-score-view"
        :class="{ 'set-score-view--full': fullscreen }"
    >
        <v-alert
            v-if="shownError"
            dense
            type="error"
        >
            {{ shownError }}
        </v-alert>
        <SetControls
            :recordings="recordings"
            :recording="recording"
            :playing="playing"
            :preparing="midiStatus === 'preparing'"
            :disabled="!set.entries.length || starting"
            :can-next="performanceActive && activeIndex < set.entries.length - 1"
            :loop="loop || ''"
            :following="running || (markLine && (playbackActive || !!recording))"
            :follow-starting="starting"
            :follow-title="followTitle"
            :speed="speed"
            :volumes="shownVolumes"
            :sound-adjusted="soundAdjusted"
            :status="status"
            :fullscreen="fullscreen"
            @source="chooseSource"
            @play="playButton"
            @restart="restart"
            @next="nextTune"
            @loop="setLoop"
            @follow="toggleFollow"
            @speed="setSpeed"
            @volume="setVolume"
            @sound-changed="soundChanged"
            @fullscreen="fullscreen = !fullscreen"
        >
            <template #status>
                <v-btn
                    v-if="held && performanceActive"
                    small
                    text
                    @click="resumeScroll"
                >
                    Resume scrolling
                </v-btn>
            </template>
            <template #sound>
                <v-switch
                    v-if="recording"
                    :input-value="recordingSound.normalize"
                    dense
                    hide-details
                    class="mt-1 mb-2"
                    label="Even out the loudness"
                    @change="setNormalize"
                />
                <router-link
                    v-if="recording"
                    :to="{ name: 'session-analysis', query: { session: recording.sessionId } }"
                >
                    Open the whole session
                </router-link>
                <template v-if="!recording">
                    <v-switch
                        v-if="parts.includes('metronome')"
                        :input-value="countIn"
                        dense
                        hide-details
                        class="mt-1"
                        label="Count-in: one bar before the start"
                        @change="setCountIn"
                    />
                    <v-switch
                        v-model="autoScroll"
                        dense
                        hide-details
                        class="mt-1"
                        label="Scroll to what is played"
                    />
                    <v-checkbox
                        v-model="captureEnabled"
                        :disabled="running"
                        label="Save my own playing for diagnosis when following"
                        dense
                        hide-details
                        class="mt-2 mb-2"
                    />
                </template>
            </template>
        </SetControls>
        <v-btn
            v-if="!running && captureSummary"
            small
            outlined
            class="mb-3"
            :loading="sharingCapture"
            @click="shareCapture"
        >
            Share diagnosis ({{ captureSummary }})
        </v-btn>
        <div
            v-for="(entry, i) in set.entries"
            :key="entry.id"
            :ref="'entry-' + entry.id"
            class="set-score mb-6"
            :class="{ 'set-score-active': performanceActive && activeIndex === i }"
        >
            <div class="d-flex flex-wrap align-center">
                <router-link
                    class="set-tune-title flex-grow-1"
                    :to="{ name: 'tune', query: { tuneID: String(entry.result.setting.tune_id), settingID: String(entry.result.settingID), displayName: entry.result.displayName } }"
                >
                    {{ i + 1 }}. {{ title(entry.result.displayName) }}
                </router-link>
                <v-btn
                    icon
                    :aria-label="'Play from tune ' + (i + 1)"
                    title="Play from here"
                    :disabled="starting"
                    @click="playFromEntry(i)"
                >
                    <v-icon>{{ playIcon }}</v-icon>
                </v-btn>
            </div>
            <p class="score-meta mb-2">
                {{ key(entry.result.setting.mode) }} · {{ type(entry.result.setting.dance) }} · {{ repetitions(entry) }}×
            </p>
            <AbcDisplay
                :ref="'score-' + entry.id"
                :abc="entry.result.setting.abc"
                :title="entry.result.displayName"
                :mode="entry.result.setting.mode"
                :meter="entry.result.setting.meter"
                :instrument-shift="instrumentShift"
                hide-score-title
                hide-controls
                :follow-line="performanceActive && activeIndex === i ? line : null"
                :follow-auto-scroll="scrolls && !held"
                @abcRendered="scoreDrawn"
            />
        </div>
    </div>
</template>
<script>
import { mdiPlay } from '@mdi/js';
import AbcDisplay from '@/components/AbcDisplay';
import SetControls from '@/components/SetControls.vue';
import store from '@/services/store.js';
import recordingPosition from '@/services/recordingPosition.js';
import { liveView } from '@/services/liveView.js';
import { ScoreFollower } from '@/js/scoreFollower.mjs';
import { declarePlayback } from '@/js/tuneSynth.mjs';
import practiceFollow from '@/services/practiceFollow.js';
import { playerHost, sessionPlayer } from '@/services/sessionPlayerHost.js';
import eventBus from '@/eventBus';
import { FULL_VOLUMES, wouldBeSilent } from '@/js/playSound.mjs';
import { playSound, setPlaySound } from '@/services/playSound.js';
import { SetMidiPlayer, repetitionsFor } from '@/js/setMidiPlayer.mjs';
import { setPulse } from '@/js/setTempo.mjs';
import { SetScoreFollower, SET_SWITCH_SCORE, SET_SWITCH_MARGIN, SET_SWITCH_WINDOWS } from '@/js/setScoreFollower.mjs';
import { MIN_QUERY_LENGTH, RELOCK_MIN_SCORE, TRACK_MIN_SCORE } from '@/js/scorePosition.mjs';
import { keyLabel, typeLabel } from '@/js/favouriteFacets.mjs';
import utils from '@/js/utils.js';
import micService from '@/services/mic.js';
import ffConfig from '@/ffConfig.js';
import { FollowCapture, encodeWavInt16 } from '@/js/followCapture.mjs';
import { slugify } from '@/js/wav.mjs';

const CAPTURE_SETTING_KEY = 'setFollowCapture';
function readCaptureSetting() { try { return localStorage.getItem(CAPTURE_SETTING_KEY) === '1'; } catch (_) { return false; } }

const MANUAL_HOLD_MS = 8000;
const RECORDING_TICK_MS = 500;
const PART_NAMES = Object.freeze({ melody: 'Melody', chords: 'Chords', metronome: 'Metronome' });
function readMarkLine() { return !!(store.userSettings && store.userSettings.liveAutoCenter); }
export default {
    name: 'SetScoreView',
    components: { AbcDisplay, SetControls },
    props: {
        set: { type: Object, required: true },
        instrumentShift: { type: Number, default: 0 },
        // Saved sessions with a recording of the set: js/setRecordings.mjs.
        recordings: { type: Array, default: () => [] },
        // Loads and plays one of them; resolves whether it plays.
        startRecording: { type: Function, required: true },
    },
    data: () => ({ host: playerHost, liveView, chosen: null, loopWanted: null, ownMelody: null, soundTouched: false, parts: ['melody'], markLine: readMarkLine(), recordingNote: '', fullscreen: false, playIcon: mdiPlay, captureEnabled: readCaptureSetting(), captureSummary: '', sharingCapture: false, midiStatus: 'idle', midiIndex: 0, midiRepetition: 1, midiTempo: 100, running: false, starting: false, activeIndex: 0, line: null, readout: '', autoScroll: true, held: false, error: '' }),
    computed: {
        midiActive() { return ['preparing', 'playing', 'paused'].includes(this.midiStatus); },
        // A recording of this set, started here or on its session's page. The
        // app's one session player plays it, also after this page is left.
        recordingActive() { return !!this.host.playback.set && this.host.playback.set.id === this.set.id; },
        recordingPlaying() { return this.recordingActive && this.host.playback.playing; },
        recordedTuneID() {
            const row = this.recordingActive && (this.host.detections || []).find(d => d.id === this.host.playback.detectionId);
            return row ? String(row.selectedTuneId || row.tuneId) : '';
        },
        // What Play plays: a recording, or null for the score. One that is
        // playing already, started on its session's page, comes first.
        recording() {
            const { sessionId, sessionName, playback } = this.host;
            const entry = this.recordingActive ? { sessionId, sessionName, detectionIds: playback.set.detectionIds } : this.chosen;
            // The list may have been read after it was chosen.
            return entry && (this.recordings.find(r => r.sessionId === entry.sessionId) || entry);
        },
        // The app's session player. Looked up again whenever it reports
        // something: on the first page opened it is not there yet.
        player() { return this.host.playback && this.recording ? sessionPlayer() : null; },
        ownsPlayer() { return !!this.recording && this.recording.sessionId === this.host.sessionId; },
        playbackActive() { return this.midiActive || this.recordingActive; },
        playing() { return this.recordingPlaying || ['preparing', 'playing'].includes(this.midiStatus); },
        loop() {
            if (!this.recordingActive || !this.player) return this.loopWanted;
            return this.player.loop ? 'tune' : this.host.playback.set.loop ? 'set' : null;
        },
        speed() {
            const player = this.player;
            if (!player) return { percent: this.midiTempo, min: 25, max: 200, key: 'score' };
            return { percent: player.speedPercent, min: player.PLAYBACK_RATE_MIN * 100, max: player.PLAYBACK_RATE_MAX * 100, key: 'recording-' + player.speedSliderKey };
        },
        recordingSound() { return { normalize: !!this.player && this.player.normalize }; },
        // The same setting as under a single tune, with the same exception.
        volumes() {
            const { melody, chords, metronome } = playSound;
            return { melody: this.ownMelody === null ? melody : this.ownMelody, chords, metronome };
        },
        countIn() { return playSound.countIn; },
        shownVolumes() {
            const player = this.player;
            if (!this.recording) return this.parts.map(id => ({ id, name: PART_NAMES[id], percent: this.volumes[id] }));
            return player ? [{ id: 'recording', name: 'Volume', percent: player.volumePercent, min: player.VOLUME_MIN * 100, max: player.VOLUME_MAX * 100 }] : [];
        },
        soundAdjusted() {
            if (this.recording) return !!this.player && (this.player.volume !== 1 || this.player.normalize);
            return this.countIn || this.parts.some(part => this.volumes[part] !== FULL_VOLUMES[part]);
        },
        shownError() { return this.error || (this.recordingActive && this.player && this.player.error) || ''; },
        followTitle() {
            if (this.running) return 'Stop following';
            return this.playbackActive || this.recording ? 'Mark the line being played and keep it in view'
                : 'Follow me: listen while you play and keep the line you are on in view';
        },
        status() {
            const entry = this.set.entries[this.activeIndex];
            if (!entry || !this.performanceActive) return '';
            const where = `${this.activeIndex + 1}/${this.set.entries.length} · ${this.title(entry.result.displayName)}`;
            if (this.recordingActive) {
                const note = this.host.playback.loading ? 'Loading…' : this.markLine && this.recordingPlaying ? this.recordingNote : '';
                return where + (note ? ` · ${note}` : '');
            }
            if (this.midiStatus === 'preparing') return `${where} · Preparing…`;
            if (this.midiActive) return `${where} · ${this.loop === 'tune' ? 'looped' : `${this.midiRepetition}/${repetitionsFor(entry)}`}`;
            return `${where} · ${this.held ? 'Scrolling paused' : this.readout || 'Listening…'}`;
        },
        // Playing in a recording: where, is read from its sound.
        readsPosition() {
            return this.recordingPlaying && this.markLine && !this.liveView.open && this.followable(this.set.entries[this.activeIndex]);
        },
        // Paused, the page is the user's.
        scrolls() { return this.autoScroll && (this.running || this.playing); },
        performanceActive() { return this.running || this.playbackActive; },
        scoreSignature() { return JSON.stringify([this.set.id, this.set.entries]); },
    },
    watch: {
        scoreSignature() { this.chosen = null; this.stopSetPlayback(); this.stopFollow(); this.activeIndex = 0; },
        recordingActive: { immediate: true, handler(on) {
            // Kept as the source once it has played to its end.
            if (on) this.chosen = this.recording;
            else if (!this.midiActive && !this.running) this.releaseManualScroll();
        } },
        ownsPlayer: { immediate: true, handler(on) { this._showRecording(on); } },
        // Two things sounding at once, or the microphone hearing the speaker.
        recordingPlaying: { immediate: true, handler(on) {
            if (!on) return;
            eventBus.$emit('stopSynthPlayback');
            this.stopSetPlayback();
            this.stopFollow();
            this._listenForScroll();
        } },
        readsPosition: { immediate: true, handler(on) { this._readPosition(on); } },
        activeIndex() { if (this._follower) { this._follower.reset(); this.line = null; } },
        recordedTuneID: { immediate: true, handler() { this._showRecordedTune(); } },
        autoScroll(on) { if (on) this.resumeScroll(); },
        captureEnabled(on) { try { localStorage.setItem(CAPTURE_SETTING_KEY, on ? '1' : '0'); } catch (_) { /* per-device convenience only */ } },
    },
    created() {
        this._position = () => this.updateFollow();
        this._state = state => {
            if (this.running && !this.starting && (!state.active || state.settingId !== this._owner)) this.clearLocal();
        };
        this._stopSynth = () => this.stopSetPlayback();
        eventBus.$on('stopSynthPlayback', this._stopSynth);
        eventBus.$on('practiceFollowPosition', this._position);
        eventBus.$on('practiceFollowState', this._state);
        this._markLine = () => { this.markLine = readMarkLine(); if (!this.markLine && !this.running) this.line = null; };
        eventBus.$on('markLineChanged', this._markLine);
        this._key = e => { if (e.key === 'Escape') this.fullscreen = false; };
        document.addEventListener('keydown', this._key);
    },
    beforeDestroy() {
        this._destroyed = true;
        this._showRecording(false);
        this._readPosition(false);
        eventBus.$off('markLineChanged', this._markLine);
        document.removeEventListener('keydown', this._key);
        this.stopSetPlayback();
        eventBus.$off('stopSynthPlayback', this._stopSynth);
        if (this._midiContext) this._midiContext.close().catch(() => {});
        this.stopFollow();
        eventBus.$off('practiceFollowPosition', this._position);
        eventBus.$off('practiceFollowState', this._state);
    },
    methods: {
        repetitions: repetitionsFor,
        _score(index) {
            const ref = this.$refs['score-' + this.set.entries[index].id];
            return Array.isArray(ref) ? ref[0] : ref;
        },
        _pulse(index) {
            return setPulse(this.set.entries.map((entry, i) => ({ dance: entry.result.setting.dance, ...this._score(i).ownPulse() })), index);
        },
        // `context` is one the tap has already started, from the list of sets.
        async playSet({ context = null, index = 0 } = {}) {
            if (context && !this._midiContext) this._midiContext = context;
            this.chosen = null;
            if (this.midiActive) return;
            this._leaveRecording();
            this.error = '';
            if (!Number.isFinite(this.midiTempo) || this.midiTempo < 25 || this.midiTempo > 200) { this.error = 'Playback speed must be between 25% and 200%.'; return; }
            try { this.set.entries.forEach(repetitionsFor); }
            catch (e) { this.error = e.message; return; }
            // Create/resume in the button gesture, before any asynchronous work.
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) { this.error = 'This browser does not support audio playback.'; return; }
            this.stopSetPlayback();
            eventBus.$emit('stopSynthPlayback');
            const request = (this._midiRequest || 0) + 1;
            this._midiRequest = request; this._midiStarting = true;
            this.midiStatus = 'preparing'; this.midiIndex = this.activeIndex = index; this.midiRepetition = 1;
            try {
                // BEFORE the context exists, so it is created in the right session.
                declarePlayback(micService.inUse);
                if (!this._midiContext || this._midiContext.state === 'closed') this._midiContext = new AudioContextClass();
                const resumed = this._midiContext.resume();
                await this.stopFollow();
                await resumed;
                if (this._destroyed || request !== this._midiRequest) return;
                const context = this._midiContext;
                this._midiPlayer = new SetMidiPlayer({ entries: this.set.entries,
                                                       prepare: async index => {
                                                           const display = this._score(index);
                                                           if (!display) throw new Error('The score is not ready to play.');
                                                           return display.prepareSetPlayback(context, { pulse: this._pulse(index), tempoPercent: this.midiTempo }, this.volumes);
                                                       },
                                                       onState: state => {
                                                           this.midiStatus = state.status; this.midiIndex = state.index; this.midiRepetition = state.repetition;
                                                           this.line = null;
                                                           if (state.error) this.error = state.error;
                                                           if (state.index < this.set.entries.length) this.activeIndex = state.index;
                                                           if (state.status === 'playing') {
                                                               this.revealEntry();
                                                               // Drives note highlighting and the line band from the audio clock.
                                                               if (!this._midiFrame) this._midiFrame = requestAnimationFrame(() => this.midiTick());
                                                           }
                                                           if (!['preparing', 'playing', 'paused'].includes(state.status)) {
                                                               this.clearMidiFrame();
                                                               // Finished or failed on its own: nothing left to hold scrolling for.
                                                               this.releaseManualScroll();
                                                           }
                                                       },
                });
                this._midiPlayer.setLoop(this.loopWanted);
                await this._midiPlayer.start(index);
                if (request !== this._midiRequest || this._destroyed || !this.midiActive) return;
                this._listenForScroll();
            } catch (e) { if (request === this._midiRequest) { this.stopSetPlayback(); if (!this._destroyed) this.error = `Could not play the set: ${e.message || 'audio playback failed'}`; } }
            finally { if (request === this._midiRequest) this._midiStarting = false; }
        },
        midiTick() {
            this._midiFrame = null;
            if (this.midiStatus !== 'playing') return;
            const progress = this._midiPlayer?.progress();
            if (progress) this.line = this.markLine ? progress.line : null;
            this._midiFrame = requestAnimationFrame(() => this.midiTick());
        },
        clearMidiFrame() {
            if (this._midiFrame) cancelAnimationFrame(this._midiFrame);
            this._midiFrame = null;
        },
        _listenForScroll() {
            if (this._manual) return;
            this._manual = () => this.onManualScroll();
            window.addEventListener('wheel', this._manual, { passive: true });
            window.addEventListener('touchstart', this._manual, { passive: true });
        },
        // ---- a recording of the set ----
        // While it is this set's, the row of controls is its, so the small
        // player at the bottom stays away.
        _showRecording(on) {
            if (on) this.host.onTune = this._uid;
            else if (this.host.onTune === this._uid) this.host.onTune = false;
        },
        _showRecordedTune() {
            if (!this.recordedTuneID) return;
            const holds = entry => String(entry.result.setting.tune_id) === this.recordedTuneID;
            // A tune that is in the set twice: the next one on, then any.
            const ahead = this.set.entries.findIndex((entry, i) => i >= this.activeIndex && holds(entry));
            const index = ahead >= 0 ? ahead : this.set.entries.findIndex(holds);
            if (index < 0) return;
            this.activeIndex = index; this.line = null;
            this.revealEntry();
        },
        // Something else is to be heard, or listened for.
        _leaveRecording() {
            const player = sessionPlayer();
            if (!player) return;
            if (player.playing) player.pause();
            if (this.recordingActive) player.leaveSet();
        },
        // Called straight from the tap. `index` is the tune to begin with.
        async playRecording(entry, index = null) {
            this.error = '';
            this.chosen = entry;
            const tuneID = index === null ? '' : String(this.set.entries[index].result.setting.tune_id);
            await this.startRecording(entry, { loop: this.loopWanted, first: (entry.firstOf || {})[tuneID] || null });
        },
        _playRecorded(index) {
            const tuneID = String(this.set.entries[index].result.setting.tune_id);
            const ids = this.host.playback.set.detectionIds;
            const row = (this.host.detections || []).find(d => ids.includes(d.id) && String(d.selectedTuneId || d.tuneId) === tuneID);
            // A loop of one tune moves with it.
            if (row) sessionPlayer().playTune(row);
        },
        _loopRecording(loop) {
            const player = sessionPlayer();
            player.loopSet(loop === 'set');
            if (loop !== 'tune') player.stopLooping();
            else if (!player.loop) player.toggleLoop();
        },
        // ---- the controls ----
        chooseSource(entry) {
            if (!entry) { this._leaveRecording(); this.chosen = null; return; }
            this.stopSetPlayback();
            this.stopFollow();
            if (this.recordingActive) this._leaveRecording();
            this.chosen = entry;
        },
        playButton() {
            if (this.recordingActive) sessionPlayer().togglePlay();
            else if (this.recording) this.playRecording(this.recording);
            else if (this.midiStatus === 'preparing') this.stopSetPlayback();
            else if (this.midiActive) this.toggleMidiPause();
            else this.playSet();
        },
        playFromEntry(index) {
            if (this.recordingActive) this._playRecorded(index);
            else if (this.recording) this.playRecording(this.recording, index);
            else if (this.midiActive && this._midiPlayer) this._jump(index);
            else this.playSet({ index });
        },
        _jump(index) {
            this.line = null;
            this._midiPlayer.jump(index);
        },
        nextTune() {
            if (this.running) this.selectEntry(this.activeIndex + 1);
            else this.playFromEntry(this.activeIndex + 1);
        },
        // Back to what is played: the set, or the one tune when it is looped.
        restart() {
            const index = this.loop === 'tune' ? this.activeIndex : 0;
            if (this.recordingActive) {
                const player = sessionPlayer();
                player.playFrom(player.loop ? player.loop.from : this.host.playback.set.from, { autoplay: player.playing });
            } else if (this.midiStatus === 'playing') this._jump(index);
            else {
                this.stopSetPlayback();
                if (this.running) this.selectEntry(index);
                else this.activeIndex = index;
            }
        },
        setLoop(loop) {
            this.loopWanted = loop || null;
            if (this._midiPlayer) this._midiPlayer.setLoop(this.loopWanted);
            if (this.recordingActive) this._loopRecording(this.loopWanted);
        },
        // One Follow, whoever plays, as for a tune: the line the app is on, or
        // the user through the microphone.
        toggleFollow() {
            if (this.running) this.stopFollow();
            else if (this.playbackActive || this.recording) {
                store.userSettings.liveAutoCenter = !this.markLine;
                store.updateUserSettings(store.userSettings);
                eventBus.$emit('markLineChanged');
                this.resumeScroll();
            } else this.startFollow(this.activeIndex);
        },
        setSpeed(percent) {
            if (this.recording) { if (this.player) this.player.setPlaybackRate(percent / 100); } else this.midiTempo = percent;
        },
        setVolume(part, percent) {
            if (this.recording) { if (this.player) this.player.setVolume(percent / 100); return; }
            // A slider also reports a value it was given.
            if (percent === this.volumes[part]) return;
            this.soundTouched = true;
            if (part === 'melody') this.ownMelody = null;
            setPlaySound({ [part]: percent });
        },
        setCountIn(on) { setPlaySound({ countIn: !!on }); },
        setNormalize(on) { if (this.player) this.player.setNormalize(!!on); },
        // The slider was let go: what is prepared is out of date.
        soundChanged() { if (!this.recording && this._midiPlayer) this._midiPlayer.refresh(); },
        scoreDrawn() {
            const displays = this.set.entries.map(entry => this.$refs['score-' + entry.id]).flat().filter(Boolean);
            this.parts = ['melody', ...(displays.some(d => d.hasChords) ? ['chords'] : []), ...(displays.some(d => d.canClick) ? ['metronome'] : [])];
            if (!this.soundTouched) this.ownMelody = wouldBeSilent(playSound, displays) ? FULL_VOLUMES.melody : null;
            this.updateFollow();
        },
        // ---- the line a recording is on, as on a tune's page ----
        _readPosition(on) {
            clearInterval(this._positionTimer);
            if (on) {
                this._follower = new ScoreFollower();
                this._epoch = null;
                this._positionTimer = setInterval(() => this._updateRecordedLine(), RECORDING_TICK_MS);
                recordingPosition.start();
            } else if (this._follower) {
                this._follower = null;
                // The live view reads the same recording, with the same reader.
                if (!this.liveView.open) recordingPosition.stop();
            }
        },
        _updateRecordedLine() {
            if (recordingPosition.epoch !== this._epoch) {
                this._epoch = recordingPosition.epoch;
                this._follower.reset();
            }
            const entry = this.set.entries[this.activeIndex];
            const ref = this.$refs['score-' + entry.id];
            const display = Array.isArray(ref) ? ref[0] : ref;
            this.line = this._follower.update({
                position: recordingPosition.position,
                storedContour: entry.result.setting.contour,
                timeline: display ? display.followTimeline() : null,
                nowMs: recordingPosition.nowMs(),
                readAhead: true,
            }).line;
            this.recordingNote = recordingPosition.note;
        },
        toggleMidiPause() {
            if (!this._midiPlayer) return;
            if (this.midiStatus === 'paused') this._midiPlayer.resume(); else this._midiPlayer.pause();
        },
        stopSetPlayback() {
            this._midiRequest = (this._midiRequest || 0) + 1;
            this._midiPlayer?.stop(); this._midiPlayer = null;
            this.clearMidiFrame(); this.midiStatus = 'idle'; this.line = null;
            this.releaseManualScroll();
        },
        releaseManualScroll() {
            clearTimeout(this._holdTimer); this.held = false;
            if (!this.running && this._manual) { window.removeEventListener('wheel', this._manual); window.removeEventListener('touchstart', this._manual); this._manual = null; }
        },
        title: value => utils.parseDisplayableName(value || ''),
        key: value => value ? keyLabel(value) : 'Key unknown',
        type: value => value ? typeLabel(value) : 'Type unknown',
        followable(entry) { return typeof entry?.result?.setting?.contour === 'string' && entry.result.setting.contour.length >= MIN_QUERY_LENGTH; },
        async startFollow(index) {
            if (this.starting) return;
            if (!this.followable(this.set.entries[index])) index = this.set.entries.findIndex(entry => this.followable(entry));
            if (index < 0) { this.error = 'No listening contours are saved in this set. Add the tune settings again to enable Follow.'; return; }
            this.stopSetPlayback();
            this._leaveRecording();
            await this.stopFollow();
            if (this._destroyed) return;
            eventBus.$emit('stopSynthPlayback');
            this.error = ''; this.running = true; this.starting = true;
            const owner = 'set:' + globalThis.crypto.randomUUID();
            this._owner = owner;
            this._engine = new SetScoreFollower(this.set.entries.map(e => ({ id: e.id, contour: e.result.setting.contour })));
            this._engine.select(index);
            this.activeIndex = index;
            this._beginCapture(index);
            try {
                this._startTask = practiceFollow.start(owner);
                await this._startTask;
                if (!this.running || this._destroyed || practiceFollow.settingId !== owner) { this.clearLocal(); return; }
                this._timer = setInterval(() => this.updateFollow(), 1000);
                this._manual = () => this.onManualScroll();
                window.addEventListener('wheel', this._manual, { passive: true });
                window.addEventListener('touchstart', this._manual, { passive: true });
                this.revealEntry();
            } catch (e) {
                if (!this._destroyed) this.error = `Could not listen: ${e.message || 'the microphone could not be opened'}`;
                this.clearLocal();
            } finally {
                this.starting = false;
                if ((!this.running || this._destroyed) && practiceFollow.settingId === owner) await practiceFollow.stop();
            }
        },
        clearLocal() {
            this._endCapture();
            clearInterval(this._timer); clearTimeout(this._holdTimer);
            if (this._manual) { window.removeEventListener('wheel', this._manual); window.removeEventListener('touchstart', this._manual); }
            this._manual = null; this._engine = null; this.running = false; this.line = null; this.readout = ''; this.held = false;
        },
        async stopFollow() {
            const owner = this._owner;
            const task = this._startTask;
            this.clearLocal();
            if (task) { try { await task; } catch (_) { /* reported by start */ } }
            if (owner && practiceFollow.settingId === owner) await practiceFollow.stop();
        },
        selectEntry(index) {
            if (!this._engine || !this._engine.select(index, practiceFollow.position?.readAt)) return;
            // A tap is a sign the follower did not manage on its own.
            this._capture?.event('cue', { index });
            this.activeIndex = index; this.line = null; this.readout = ''; this.resumeScroll();
        },
        updateFollow(position = practiceFollow.position, nowMs = Date.now()) {
            if (!this.running || !this._engine) return;
            const result = this._engine.update({ position, nowMs, timeline: index => {
                const ref = this.$refs['score-' + this.set.entries[index].id];
                const display = Array.isArray(ref) ? ref[0] : ref;
                return display?.followTimeline() || null;
            } });
            this.activeIndex = result.index; this.line = result.line; this.readout = result.readout;
            if (result.changed) this.revealEntry();
            this._logFollow(position, nowMs, result);
        },
        // ---- diagnostic capture (Save the run for diagnosis) ----
        _beginCapture(index) {
            this._capture = null; this.captureSummary = '';
            if (!this.captureEnabled) return;
            this._capture = new FollowCapture({ meta: {
                kind: 'set-follow',
                appVersion: ffConfig.FRONTEND_VERSION || '',
                userAgent: navigator.userAgent,
                rules: { SET_SWITCH_SCORE, SET_SWITCH_MARGIN, SET_SWITCH_WINDOWS, RELOCK_MIN_SCORE, TRACK_MIN_SCORE },
                set: { id: this.set.id, name: this.set.name, entries: this.set.entries.map(e => ({
                    id: e.id, settingID: e.result.settingID, tuneID: e.result.setting.tune_id,
                    name: e.result.displayName, contour: e.result.setting.contour || '',
                })) },
            } });
            this._capture.event('start', { index });
            this._untap = micService.addContinuousTap((chunk, rate) => this._capture && this._capture.addAudio(chunk, rate));
            this._loggedWindow = null; this._loggedShown = null;
        },
        _logFollow(position, nowMs, result) {
            const capture = this._capture;
            if (!capture) return;
            if (position && position.readAt !== this._loggedWindow) {
                this._loggedWindow = position.readAt;
                // The window ENDED when it was read, a transcription earlier
                // than now: that is the moment in the audio it describes.
                const windowEndAudioSeconds = Math.max(0, capture.audioSeconds - (nowMs - position.readAt) / 1000);
                const { readAt, windowSeconds, contour } = position;
                capture.event('window', { readAt, windowSeconds, contour, windowEndAudioSeconds });
            }
            const shown = `${result.index}:${result.line}`;
            if (shown !== this._loggedShown) {
                this._loggedShown = shown;
                capture.event('shown', { index: result.index, line: result.line, readout: result.readout, changed: !!result.changed });
            }
        },
        _endCapture() {
            if (this._untap) { this._untap(); this._untap = null; }
            const capture = this._capture;
            if (!capture) return;
            capture.event('stop');
            this._finishedCapture = capture; this._capture = null;
            const minutes = Math.floor(capture.audioSeconds / 60), seconds = Math.round(capture.audioSeconds % 60);
            this.captureSummary = `${minutes}:${String(seconds).padStart(2, '0')}`;
        },
        async shareCapture() {
            const capture = this._finishedCapture;
            if (!capture || this.sharingCapture) return;
            this.sharingCapture = true;
            try {
                const stamp = new Date(capture.startedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
                const base = `follow_${slugify(this.set.name)}_${stamp}`;
                const files = [
                    new File([JSON.stringify(capture.log(), null, 1)], base + '.json', { type: 'application/json' }),
                    ...(capture.rate ? [new File([encodeWavInt16(capture.pcm(), capture.rate)], base + '.wav', { type: 'audio/wav' })] : []),
                ];
                if (navigator.canShare && navigator.canShare({ files })) {
                    try { await navigator.share({ files, title: base }); return; }
                    catch (e) { if (e && e.name === 'AbortError') return; }
                }
                for (const file of files) {
                    const url = URL.createObjectURL(file);
                    const a = document.createElement('a'); a.href = url; a.download = file.name;
                    document.body.appendChild(a); a.click(); a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                }
            } catch (e) { this.error = `Could not share the diagnosis: ${e.message || e}`; }
            finally { this.sharingCapture = false; }
        },
        onManualScroll() {
            if (!this.held) this._capture?.event('hold');
            this.held = true; clearTimeout(this._holdTimer);
            this._holdTimer = setTimeout(() => this.resumeScroll(), MANUAL_HOLD_MS);
        },
        resumeScroll() {
            clearTimeout(this._holdTimer); this.held = false;
            this.$nextTick(() => { if (this.line === null) this.revealEntry(); });
        },
        revealEntry() {
            if (!this.scrolls || this.held) return;
            this.$nextTick(() => {
                if (!this.scrolls || this.held) return;
                const ref = this.$refs['entry-' + this.set.entries[this.activeIndex].id];
                const element = Array.isArray(ref) ? ref[0] : ref;
                element?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            });
        },
    },
};
</script>
<style scoped>
/* Room for the controls at the bottom of the screen. */
.set-score-view { padding-bottom: calc(240px + var(--ff-mini-player, 0px)); }
.set-score-view--full { position: fixed; inset: 0; z-index: 10; overflow-y: auto; padding: max(16px, env(safe-area-inset-top, 16px)) 16px 240px; background: var(--ff-bg, white); }
.set-score { scroll-margin-top: 80px; padding-top: 16px; border-top: 1px solid var(--ff-border, #eceff1); }
.score-meta { font-size: .875rem; line-height: 1.5; color: #616161; }
.set-tune-title { font-size: 1.125rem; font-weight: 600; line-height: 1.4; color: inherit; text-decoration: none; }
.set-tune-title:hover { color: #055581; text-decoration: underline; }
.set-score-view ::v-deep .abcSheetMusic svg text { font-family: Roboto, Arial, sans-serif; }
.set-score-active .set-tune-title { color: #055581; }
</style>
