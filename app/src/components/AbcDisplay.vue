<template>
    <v-card elevation="0">
        <v-container
            v-if="showAbcText"
            class="ma-0 pa-0"
        >
            <span class="abcTextView mx-auto">{{ abcText }}</span>
        </v-container>
        <div
            ref="sheet"
            :class="{ FullScreenAbcDisplay: fullscreen }"
            class="abcSheetMusic"
        >
            <!-- The staff line being played, by the app or by the user
                 (practice follow). A span, so the full-screen rule for child divs (min-height) cannot reach it. -->
            <span
                v-if="followBand"
                class="followBand"
                :style="{ top: `${followBand.top}px`, height: `${followBand.height}px` }"
            />
            <!-- Where the band is GOING: scrolled to instead of the band,
                 which animates and would be asked mid-flight — after the tune
                 wrapped, that scrolled the page to the last line. -->
            <span
                v-if="followBand"
                ref="followAnchor"
                class="followAnchor"
                :style="{ top: `${followBand.top}px`, height: `${followBand.height}px` }"
            />
            <button
                v-if="fullscreen"
                class="exitFullScreenBtn"
                aria-label="Leave full screen"
                @click.stop="exitFullScreen"
            >
                ✕
            </button>
            <h2
                v-if="fullscreen && title"
                class="fullScreenTitle"
            >
                {{ title }}
            </h2>
            <!-- Render ABC sheet music here -->
            <div>
                <div class="scoreAndBars">
                    <div ref="abcTarget" />
                    <!-- While Loop is on, every bar can be tapped. -->
                    <template v-if="looping && !hideControls && !otherSource">
                        <button
                            v-for="box in barBoxes"
                            :key="box.key"
                            class="scoreBar"
                            :class="{ marked: isMarked(box.bar), first: isMarked(box.bar) && box.opens && box.bar === mark.from, last: isMarked(box.bar) && box.closes && box.bar === mark.to }"
                            :style="box.style"
                            :aria-label="`Bar ${box.bar + 1}${box.part ? `, part ${box.part}` : ''}`"
                            :aria-pressed="String(isMarked(box.bar))"
                            @click.stop="tapBar(box.bar)"
                        >
                            <b v-if="box.part">{{ box.part }}</b>
                        </button>
                    </template>
                </div>
            </div>
        </div>
        <!-- Controls bar — sibling of the full-screen div so fixed positioning works correctly.
             Stays at the bottom of the screen while the score is on it, or always when docked. -->
        <div
            v-if="!hideControls"
            ref="controls"
            class="playControls"
            :class="{ fullScreenControls: fullscreen, docked: docked && !fullscreen }"
            :style="docked && !fullscreen ? { left: `${$vuetify.application.left}px` } : null"
        >
            <slot name="sources" />
            <slot
                v-if="otherSource"
                name="recording"
                :following="markLine"
                :setFollowing="_setMarkLine"
                :timeline="followTimeline"
                :fullscreen="fullscreen"
                :toggleFullScreen="toggleFullScreen"
            />
            <template v-else>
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
                            :aria-pressed="String(!mark)"
                            @click.stop="setMark(null)"
                        >
                            Whole tune
                        </button>
                        <button
                            v-for="part in tuneParts"
                            :key="part.from"
                            :aria-pressed="String(!!mark && mark.from === part.from && mark.to === part.to)"
                            :aria-label="`Part ${part.name}`"
                            @click.stop="setMark({ from: part.from, to: part.to })"
                        >
                            {{ part.name }}{{ partsGuessed ? '?' : '' }}
                        </button>
                    </div>
                    <div class="loopAdjust">
                        <template v-if="mark">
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
                                    :disabled="!movedMark(end, by)"
                                    :aria-label="`${end === 'from' ? 'Start' : 'End'} one bar ${by < 0 ? 'earlier' : 'later'}`"
                                    @click.stop="setMark(movedMark(end, by))"
                                ><v-icon>{{ by < 0 ? icons.earlier : icons.later }}</v-icon></button>
                            </span>
                            <span
                                class="loopLength"
                                aria-live="polite"
                            >{{ markBars }} {{ markBars === 1 ? 'bar' : 'bars' }}</span>
                        </template>
                        <span v-else-if="partsGuessed">This source has no repeat signs, so the parts are a guess. Or tap a bar.</span>
                        <span v-else>{{ tuneParts.length ? 'Pick a part, or tap a bar in the score.' : 'Tap a bar in the score to loop only that.' }}</span>
                    </div>
                </div>
                <div
                    v-if="panel === 'speed'"
                    class="playPanel d-flex align-center"
                >
                    <v-slider
                        v-model="tempoPercent"
                        min="25"
                        max="200"
                        step="5"
                        label="Speed"
                        aria-label="Speed"
                        hide-details
                        @change="tempoChanged"
                    />
                    <v-btn
                        text
                        small
                        class="ml-2"
                        title="Metronome at this tune's beat and speed"
                        aria-label="Metronome at this tune's beat and speed"
                        @click.stop="openMetronome"
                    >
                        <v-icon
                            small
                            class="mr-1"
                        >
                            {{ icons.metronome }}
                        </v-icon>
                        Metronome
                    </v-btn>
                </div>
                <div
                    v-if="panel === 'sound'"
                    class="playPanel"
                >
                    <v-slider
                        v-for="part in parts"
                        :key="part"
                        :value="volumes[part]"
                        :label="partNames[part]"
                        :aria-label="`${partNames[part]} volume`"
                        min="0"
                        max="100"
                        step="5"
                        hide-details
                        class="partSlider"
                        @input="setVolume(part, $event)"
                        @change="_soundChanged"
                    >
                        <template #append>
                            <span class="partVolume">{{ volumes[part] ? `${volumes[part]}%` : 'Off' }}</span>
                        </template>
                    </v-slider>
                    <v-switch
                        v-if="canClick"
                        :input-value="countIn"
                        dense
                        hide-details
                        class="mt-1 mb-2"
                        label="Count-in: one bar before the start"
                        @change="setCountIn"
                    />
                    <slot name="sound" />
                </div>
                <div
                    v-if="listening && !appPlaying"
                    class="followReadout"
                    aria-live="polite"
                >
                    {{ followReadout || 'Listening…' }}
                </div>
                <div class="playButtons">
                    <button
                        class="abcControls"
                        @click.stop="playButton"
                    >
                        <v-icon>{{ paused ? icons.play : icons.pause }}</v-icon>
                        {{ paused ? 'Play' : 'Pause' }}
                    </button>
                    <button
                        class="abcControls"
                        title="Back to the start"
                        @click.stop="restart"
                    >
                        <v-icon>{{ icons.restart }}</v-icon>
                        Restart
                    </button>
                    <button
                        class="abcControls"
                        :aria-pressed="String(looping)"
                        :title="looping ? 'Loop on' : 'Loop off'"
                        @click.stop="toggleLoop"
                    >
                        <v-icon>{{ icons.repeat }}</v-icon>
                        Loop
                    </button>
                    <!-- One Follow, whoever plays: the app's own playback while there
                         is any, otherwise the user, through the microphone. -->
                    <button
                        class="abcControls"
                        :aria-pressed="String(followOn)"
                        :aria-busy="String(listenStarting)"
                        :title="followTitle"
                        @click.stop="toggleFollow"
                    >
                        <v-icon>{{ icons.follow }}</v-icon>
                        Follow
                    </button>
                    <button
                        class="abcControls"
                        :aria-expanded="String(panel === 'speed')"
                        @click.stop="togglePanel('speed')"
                    >
                        <b>{{ tempoPercent }}%</b>
                        Speed
                    </button>
                    <button
                        class="abcControls"
                        :class="{ changed: volumesChanged || countIn || soundAdjusted }"
                        :aria-expanded="String(panel === 'sound')"
                        title="Volumes and more"
                        @click.stop="togglePanel('sound')"
                    >
                        <v-icon>{{ icons.volumes }}</v-icon>
                        Sound
                    </button>
                    <button
                        class="abcControls"
                        :title="fullscreen ? 'Leave full screen' : 'Full screen'"
                        @click.stop="toggleFullScreen"
                    >
                        <v-icon>{{ fullscreen ? icons.fullscreenExit : icons.fullscreen }}</v-icon>
                        {{ fullscreen ? 'Exit' : 'Full' }}
                    </button>
                </div>
            </template>
        </div>
        <v-alert
            v-if="playError && !hideControls"
            dense
            text
            type="error"
            class="mx-2 my-2"
        >
            {{ playError }}
        </v-alert>
    </v-card>
</template>

<script>
import { mdiArrowExpand, mdiArrowCollapse, mdiChevronLeft, mdiChevronRight, mdiCrosshairsGps, mdiPause, mdiPlay, mdiMetronome, mdiRepeat, mdiSkipPrevious, mdiTuneVertical } from '@mdi/js';
import store from '@/services/store.js';
import ABCJS from 'abcjs';
import eventBus from '@/eventBus';
import { layoutOptionsFor } from '@/js/abcLayout.mjs';
import { parseMeter } from '@/js/metronome.mjs';
import { BEFORE_START } from '@/js/setMidiPlayer.mjs';
import { tuneClicks } from '@/js/tuneClicks.mjs';
import { barsOf, countInLength, cutTimings, makePass, markLength, moveMark, partsOf, playedBars, samePlace, tapBar } from '@/js/tuneParts.mjs';
import { FULL_VOLUMES, wouldBeSilent } from '@/js/playSound.mjs';
import { declarePlayback, prepareSynth, resumeContext, startAfterCountIn, TuneLoop } from '@/js/tuneSynth.mjs';
import micService from '@/services/mic.js';
import { playSound, setPlaySound } from '@/services/playSound.js';
import practiceFollow from '@/services/practiceFollow.js';

// How far ahead of the audio (in ms) the score highlight is shown. A small
// lead makes the highlight feel like it anticipates the note rather than
// reacting to it, which is easier to follow when reading along.
const HIGHLIGHT_LEAD_MS = 100;

// How long a touch or scroll holds the auto-scroll of a playing score, as in the
// live view; the band keeps moving meanwhile.
const MANUAL_SCROLL_HOLD_MS = 8000;

export default {
    name: 'AbcDisplay',
    props: {
        abc: {
            type: String,
            required: true,
        },
        mode: {
            type: String,
            required: false,
            default: null
        },
        meter: {
            type: String,
            required: false,
            default: null
        },
        title: {
            type: String,
            required: false,
            default: null
        },
        settingID: {
            type: [Number, String],
            required: false,
            default: null,
        },
        // Semitones to show AND play the score transposed (-12..12).
        transpose: {
            type: Number,
            required: false,
            default: 0,
        },
        // Semitones added to the WRITTEN score only, for transposing
        // instruments (a B-flat player reads a note a tone above what sounds).
        // The sound is unaffected.
        instrumentShift: {
            type: Number,
            required: false,
            default: 0,
        },
        // Render notation only. Used by the live-follow overlay, where synth
        // playback would feed straight back into the listening microphone.
        hideControls: {
            type: Boolean,
            required: false,
            default: false,
        },
        hideScoreTitle: { type: Boolean, default: false },
        // The page is about this one score: its controls belong to the screen.
        docked: { type: Boolean, default: false },
        // Something else than this score's own sound is played: the page's
        // `recording` slot takes the place of the controls.
        otherSource: { type: Boolean, default: false },
        // The staff line to mark as being played (0-based), or null. Set by
        // the Tune view's practice follow.
        followLine: {
            type: Number,
            required: false,
            default: null,
        },
        // Whether the page can follow the user's own playing (practice follow),
        // and how that is going. Follow then emits `listen` while the app is
        // not playing this score.
        canListen: { type: Boolean, default: false },
        listening: { type: Boolean, default: false },
        listenStarting: { type: Boolean, default: false },
        followReadout: { type: String, default: '' },
        // Something the page put under Sound is not as usual.
        soundAdjusted: { type: Boolean, default: false },
        // Scroll the marked line to the middle of the screen when it moves.
        // Off while the user is scrolling by hand.
        followAutoScroll: {
            type: Boolean,
            required: false,
            default: true,
        },
    },
    data: function () {
        return {
            abcVisual: null,
            midiBuffer: null,
            playbackTimer: null,
            playbackSyncFrame: null,
            audioContext: null,
            paused: true,
            // Between the tap on play and the first sound.
            preparing: false,
            playError: '',
            fullscreen: false,
            tempoPercent: 100,
            looping: false,
            // What Loop repeats, { from, to } in written bars. Null is the whole tune.
            mark: null,
            markAnchor: null,
            tuneParts: [],
            partsGuessed: false,
            barBoxes: [],
            // Open above the buttons, in place of what belongs to Loop: 'speed', 'sound'.
            panel: null,
            // Most tunes have no chord symbols, and some no regular meter.
            hasChords: false,
            canClick: false,
            // The melody's volume here while the setting would leave this tune silent.
            ownMelody: null,
            partNames: { melody: 'Melody', chords: 'Chords', metronome: 'Metronome' },
            highlightedNoteEls: [],
            followBand: null,
            // The line this score's own playback is on, and whether to mark it.
            playLine: null,
            markLine: !!(store.userSettings && store.userSettings.liveAutoCenter),
            playScrollHeld: false,

            icons: {
                fullscreen: mdiArrowExpand,
                fullscreenExit: mdiArrowCollapse,
                earlier: mdiChevronLeft,
                later: mdiChevronRight,
                restart: mdiSkipPrevious,
                follow: mdiCrosshairsGps,
                metronome: mdiMetronome,
                pause: mdiPause,
                play: mdiPlay,
                repeat: mdiRepeat,
                volumes: mdiTuneVertical,
            },
        };
    },
    computed: {
        abcText: function () {
            const abcLines = [];
            if (this.mode) {
                abcLines.push(`K:${this.mode}`);
            }
            if (this.meter) {
                abcLines.push(`M:${this.meter}`);
            }
            // Per ABC standard, L: (unit note length) defaults to 1/8 if absent.
            // Without it some renderers misinterpret note durations.
            if (!/^L:/m.test(this.abc)) {
                abcLines.push('L:1/8');
            }
            // NOTE: the playback pulse is deliberately NOT written in here as a
            // Q: line. It is applied to the synth instead — see _msPerMeasure().
            // A Q: would be drawn above the stave and would show up in the raw
            // ABC text view, presenting an editorial tempo the source never
            // stated as though it came from the tune.
            abcLines.push(this.hideScoreTitle ? this.abc.replace(/^T:[^\n]*(?:\n|$)/gm, '') : this.abc);
            return abcLines.join('\n');
        },
        showAbcText: function () {
            return store.userSettings.showAbcText;
        },
        // Playing or paused. Not read from midiBuffer, which is not reactive.
        appPlaying() {
            return !this.paused || this.playLine !== null;
        },
        followOn() {
            return this.canListen && !this.appPlaying ? this.listening : this.markLine;
        },
        followTitle() {
            if (this.followOn) return 'Stop following';
            return this.canListen && !this.appPlaying
                ? 'Follow me: listen while you play and keep the line you are on in view'
                : 'Mark the line the app is playing and keep it in view';
        },
        // The line to mark. One the page asks for comes first.
        markedLine() {
            if (this.followLine !== null && this.followLine !== undefined) return this.followLine;
            return this.markLine ? this.playLine : null;
        },
        // Paused, the page is the user's: they may be reading elsewhere on it.
        scrollsToLine() {
            if (!this.followAutoScroll) return false;
            if (this.followLine !== null && this.followLine !== undefined) return !this.playScrollHeld;
            return !this.paused && !this.playScrollHeld;
        },
        parts() {
            return ['melody', ...(this.hasChords ? ['chords'] : []), ...(this.canClick ? ['metronome'] : [])];
        },
        markBars() {
            return this.mark ? Math.max(1, Math.round(markLength(this._bars, this.mark, this._barLength))) : 0;
        },
        // Changes when something else is to be played.
        passKey() {
            if (!this.looping) return '';
            return this.mark ? `${this.mark.from}-${this.mark.to}` : '';
        },
        // Percent. The metronome is one in the tune's own sound, not the
        // app's metronome.
        volumes() {
            const { melody, chords, metronome } = playSound;
            return { melody: this.ownMelody === null ? melody : this.ownMelody, chords, metronome };
        },
        countIn() { return playSound.countIn; },
        volumesChanged() {
            return this.parts.some(part => this.volumes[part] !== FULL_VOLUMES[part]);
        },
        // Quarter notes per minute — an absolute note value, NOT musical beats.
        // A reel bar holds four quarters, so 180 here is 45 bars/min; a 6/8 jig
        // bar holds three, so it is 60 bars/min. 180 is chosen to reproduce
        // exactly what a 4/4 tune already did before playback stopped depending
        // on meter spelling, so every meter that sounded right is untouched.
        defaultQpm: function () {
            // Polkas are the one meter needing a slower pulse than that.
            const isPolka = this.meter === '2/4' || /^M:2\/4/m.test(this.abc);
            return isPolka ? 120 : 180;
        },
    },
    watch: {
        markedLine(line, previous) {
            this._placeFollowBand();
            if (line !== null && line !== previous) this._revealFollowBand();
        },
        scrollsToLine(on) {
            if (on) this._revealFollowBand();
        },
        fullscreen() {
            // The score moves to a different container.
            this.$nextTick(() => {
                this._placeFollowBand();
                this._revealFollowBand();
            });
        },
        looping(on) {
            if (!this.midiBuffer || this.paused) return;
            if (on) this._tuneLoop.queue();
            else this._tuneLoop.cancel();
        },
        passKey() {
            this._soundChanged();
        },
        // Changed under another score while this one was paused.
        volumes() {
            if (this.midiBuffer && this.paused) this._synthStale = true;
        },
        docked(on) {
            this._placeControls();
            if (on) this._keepAudible();
        },
        otherSource() {
            this.stopPlaying();
            this._releasePlayScroll();
        },
        instrumentShift() {
            // Notation only; playback is unchanged so keep it going.
            this.drawScore();
        },
        transpose() {
            // The synth holds the old notes, so stop rather than keep playing
            // the previous key under a score that has already changed.
            this.stopPlaying();
            this.drawScore();
        },
    },
    mounted: async function () {
        if (this.settingID != null) {
            const saved = await store.getFavouriteTempo(this.settingID);
            if (saved != null) this.tempoPercent = saved;
        }

        this._onKeyDown = (e) => {
            if (e.key === 'Escape' && this.fullscreen) {
                this.exitFullScreen();
            }
        };
        document.addEventListener('keydown', this._onKeyDown);

        this._placeControls();
        this.drawScore();
        this._keepAudible();
        this.$emit('abcRendered');

        this._onStopSynthPlayback = () => {
            this.stopPlaying();
            delete this.midiBuffer;
        };
        eventBus.$on('stopSynthPlayback', this._onStopSynthPlayback);
        eventBus.$on('markLineChanged', this._readMarkLine);
        // On the window: the page is as often scrolled from beside the score.
        window.addEventListener('touchstart', this._holdPlayScroll, { passive: true });
        window.addEventListener('wheel', this._holdPlayScroll, { passive: true });
    },
    beforeDestroy() {
        this._placeControls(false);
        this._clearFollowResize();
        clearTimeout(this._playHoldTimer);
        document.removeEventListener('keydown', this._onKeyDown);
        eventBus.$off('stopSynthPlayback', this._onStopSynthPlayback);
        eventBus.$off('markLineChanged', this._readMarkLine);
        window.removeEventListener('touchstart', this._holdPlayScroll);
        window.removeEventListener('wheel', this._holdPlayScroll);
        this.stopPlaying();
        this._clearHighlightedNotes();
        if (this.audioContext) {
            this.audioContext.close();
            this.audioContext = null;
        }
    },
    methods: {
        toggleLoop() {
            // Behind another panel it is asked for, not switched off.
            if (this.looping && this.panel) { this.panel = null; return; }
            this.looping = !this.looping;
            this.panel = null;
            this.setMark(null);
        },
        _keepAudible() {
            this.ownMelody = wouldBeSilent(playSound, [this]) ? FULL_VOLUMES.melody : null;
        },
        setVolume(part, percent) {
            // A slider also reports a value it was given.
            if (percent === this.volumes[part]) return;
            if (part === 'melody') this.ownMelody = null;
            setPlaySound({ [part]: percent });
        },
        setCountIn(on) { setPlaySound({ countIn: !!on }); },
        togglePanel(name) { this.panel = this.panel === name ? null : name; },
        setMark(mark) {
            this.markAnchor = null;
            this.mark = mark;
        },
        tapBar(bar) {
            const { anchor, mark } = tapBar(this.markAnchor, bar);
            this.markAnchor = anchor;
            this.mark = mark;
        },
        movedMark(end, by) { return moveMark(this.mark, end, by, this._bars.length); },
        isMarked(bar) { return !!this.mark && bar >= this.mark.from && bar <= this.mark.to; },
        // Reads the bars and parts out of the drawn score, and where the bars are.
        _readBars() {
            this._barLength = this.abcVisual.getBarLength();
            this._bars = barsOf(this.abcVisual);
            const { parts, guessed } = partsOf(this._bars, this._barLength);
            this.tuneParts = parts;
            this.partsGuessed = guessed;
            const wholePerMs = this.abcVisual.getBeatLength() / 1000; // at 60 beats a minute
            const timings = this._bars.length ? new ABCJS.TimingCallbacks(this.abcVisual, { qpm: 60 }).noteTimings || [] : [];
            this._played = playedBars(timings, this._bars, wholePerMs);
            // The bars of another tune or key may not be these.
            if (this.mark && this.mark.to >= this._bars.length) this.setMark(null);
            this._placeBars();
        },
        _placeBars() {
            this.barBoxes = [];
            const svg = this.$refs.abcTarget.querySelector('svg');
            const timeline = this.followTimeline();
            const page = svg && svg.viewBox && svg.viewBox.baseVal;
            if (!timeline || !page || !page.width || !page.height) return;
            const percent = (value, of) => `${value / of * 100}%`;
            this.barBoxes = this._bars.flatMap((bar, i) => bar.pieces.map((piece, j) => {
                const line = timeline.lines[piece.line];
                if (!line) return null;
                const { left, right, first, last } = piece;
                const from = left ? left.abselem.x + left.abselem.w / 2 : first.abselem.x - 8;
                const to = right ? right.abselem.x + right.abselem.w / 2 : last.abselem.x + last.abselem.w + 8;
                const part = j ? null : this.tuneParts.find(p => p.from === i);
                return {
                    key: `${i}-${j}`, bar: i, part: part ? part.name : '', opens: !j, closes: j === bar.pieces.length - 1,
                    style: { left: percent(from, page.width), width: percent(to - from, page.width),
                             top: percent(line.top - 4, page.height), height: percent(line.height + 8, page.height) },
                };
            })).filter(Boolean);
        },
        // What is played now: the whole tune, or what Loop repeats.
        _currentPass() {
            return makePass(this._played, this._barLength, this.looping ? this.mark : null);
        },
        // Everything prepareSynth() needs, at the tempo and for the pass given.
        _soundOf(millisecondsPerMeasure, pass) {
            const cut = this.passKey ? pass : null;
            return {
                visualObj: this.abcVisual,
                audioContext: this.audioContext,
                millisecondsPerMeasure,
                pass: cut,
                clicks: this._clicks(millisecondsPerMeasure, cut),
                volumes: this.volumes,
                hasChords: this.hasChords,
                // onEnded must be nested under options.options: ABCJS reads it as
                // params = options.options and then params.onEnded. soundFontUrl
                // points to the locally bundled FluidR3_GM subset, and
                // soundFontVolumeMultiplier must be set because ABCJS only applies
                // 3.0 by itself for the known remote CDN URL.
                options: this._synthOptions(() => this._handlePlaybackEnded()),
            };
        },
        // What is counted in before the start of a pass, or null.
        _startCountIn(millisecondsPerMeasure, pass) {
            if (!this.countIn || !this.canClick || !pass.bars.length) return null;
            const second = millisecondsPerMeasure / 1000 / this._barLength; // a whole note
            const seconds = countInLength(pass.bars[0].length, this._barLength) * second;
            return { seconds, clicks: tuneClicks(this._clickMeter(), [0], this._barLength * second, second)
                .filter(click => click.seconds < seconds - 0.005) };
        },
        _readMarkLine() {
            this.markLine = !!(store.userSettings && store.userSettings.liveAutoCenter);
        },
        toggleFollow() {
            if (this.canListen && !this.appPlaying) this.$emit('listen');
            else this._setMarkLine(!this.markLine);
        },
        // The live view's crosshairs are the same setting.
        _setMarkLine(on) {
            store.userSettings.liveAutoCenter = on;
            store.updateUserSettings(store.userSettings);
            // Turning it on is the moment to be taken there.
            this._releasePlayScroll();
            eventBus.$emit('markLineChanged');
        },
        _holdPlayScroll() {
            if (this.otherSource ? this.followLine === null : this.playLine === null || this.paused) return;
            this.playScrollHeld = true;
            clearTimeout(this._playHoldTimer);
            this._playHoldTimer = setTimeout(() => this._releasePlayScroll(), MANUAL_SCROLL_HOLD_MS);
        },
        _releasePlayScroll() {
            clearTimeout(this._playHoldTimer);
            this.playScrollHeld = false;
        },
        // Positions the band over `markedLine`, relative to the sheet, which is
        // also the scroller in full screen (hence its scrollTop).
        _placeFollowBand() {
            const line = this.markedLine;
            const sheet = this.$refs.sheet;
            const rect = line === null ? null : this.lineClientRect(line);
            if (!rect || !sheet) {
                this.followBand = null;
                this._syncFollowResize();
                return;
            }
            const sheetRect = sheet.getBoundingClientRect();
            this.followBand = {
                top: rect.top - sheetRect.top + (sheet.scrollTop || 0),
                height: Math.max(0, rect.bottom - rect.top),
            };
            this._syncFollowResize();
        },
        _revealFollowBand() {
            if (!this.scrollsToLine) return;
            this.$nextTick(() => {
                const anchor = this.$refs.followAnchor;
                if (anchor && typeof anchor.scrollIntoView === 'function') {
                    anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
                }
            });
        },
        // `responsive: 'resize'` rescales the score with the window, which
        // moves every line.
        _clearFollowResize() {
            if (this._onFollowResize) window.removeEventListener('resize', this._onFollowResize);
            if (this._followResizeObserver) this._followResizeObserver.disconnect();
            if (this._followResizeFrame) cancelAnimationFrame(this._followResizeFrame);
            this._onFollowResize = null;
            this._followResizeObserver = null;
            this._followResizeFrame = null;
        },
        _syncFollowResize() {
            const want = this.markedLine !== null;
            if (want && !this._onFollowResize) {
                this._onFollowResize = () => {
                    if (this._followResizeFrame) cancelAnimationFrame(this._followResizeFrame);
                    this._followResizeFrame = requestAnimationFrame(() => {
                        this._followResizeFrame = null;
                        this._placeFollowBand();
                        this._revealFollowBand();
                    });
                };
                window.addEventListener('resize', this._onFollowResize);
                // Sidebar/layout changes can resize the SVG after the window
                // resize event. Measure the actual sheet, including fullscreen.
                if (typeof ResizeObserver !== 'undefined' && this.$refs.sheet) {
                    this._followResizeObserver = new ResizeObserver(this._onFollowResize);
                    this._followResizeObserver.observe(this.$refs.sheet);
                }
            } else if (!want) this._clearFollowResize();
        },
        drawScore() {
            const target = this.$refs.abcTarget;
            if (!target) return;
            this._clearHighlightedNotes();
            this._followTimeline = null;
            // visualTranspose changes what is drawn; the synth is told
            // separately (see _synthOptions) because abcjs deliberately
            // subtracts the visual transpose out of the sound. The instrument
            // shift is added here but NOT to the synth: written pitch only.
            this.abcVisual = ABCJS.renderAbc(target, this.abcText, {
                responsive: 'resize',
                visualTranspose: (this.transpose || 0) + (this.instrumentShift || 0),
                // Re-flows a tune written as one long line; keeps the
                // source's own line breaks otherwise. See abcLayout.mjs.
                ...layoutOptionsFor(this.abcText),
            })[0];
            this.hasChords = this._scoreHasChords();
            this.canClick = !!parseMeter(this._clickMeter());
            this._readBars();
            // A redraw (transposing, the instrument) moves every line.
            if (this.markedLine !== null) {
                this.$nextTick(() => this._placeFollowBand());
            }
        },
        _clickMeter() {
            if (this.meter) return this.meter;
            const { num, den } = this.abcVisual.getMeterFraction();
            return `${num}/${den}`;
        },
        _clicks(millisecondsPerMeasure, pass = null) {
            if (!this.volumes.metronome) return [];
            const timings = this._createPlaybackTimer(millisecondsPerMeasure, pass).noteTimings || [];
            const starts = timings.filter(t => t.measureStart).map(t => t.milliseconds / 1000);
            const end = timings.length ? timings[timings.length - 1].milliseconds / 1000 : 0;
            return tuneClicks(this._clickMeter(), starts, end,
                              millisecondsPerMeasure / 1000 / this.abcVisual.getBarLength());
        },
        // abcjs plays the chords as one track more. Asked of abcjs, because
        // quoted text in a tune is as often a fingering or "Fine".
        _scoreHasChords() {
            try {
                const tracks = options => this.abcVisual.setUpAudio(options).tracks.length;
                return tracks({}) > tracks({ chordsOff: true });
            } catch (e) {
                return false;
            }
        },
        // The score's played-out timeline, for the live view's auto-centre
        // (js/scorePosition.mjs): every note event in PLAYBACK order — repeats
        // and endings expanded, exactly as abc2midi expanded them when the
        // stored contour was built — with the staff line it is drawn on.
        // Positions are fractions of the whole, so the tempo it is built at
        // does not matter; it is built once per render and never started.
        followTimeline() {
            if (!this.abcVisual) return null;
            if (this._followTimeline) return this._followTimeline;
            let timings;
            try {
                timings = new ABCJS.TimingCallbacks(this.abcVisual, { qpm: 120 }).noteTimings || [];
            } catch (e) {
                return null;
            }
            const events = timings.filter(t => t.type === 'event' && typeof t.line === 'number');
            if (events.length === 0) return null;
            const last = timings[timings.length - 1];
            const totalMs = Math.max(
                last ? last.milliseconds : 0,
                events[events.length - 1].milliseconds,
            );
            // First event of each line carries its geometry (top/height in the
            // SVG's own units, the whole staff system).
            const lines = [];
            for (const event of events) {
                if (!lines[event.line]) lines[event.line] = { top: event.top, height: event.height };
            }
            this._followTimeline = { events, totalMs, lines, lineCount: lines.length };
            return this._followTimeline;
        },
        // Where staff line `line` is on screen, as {top, bottom} client
        // pixels, or null. `responsive: 'resize'` scales the SVG, so its own
        // units are converted through the viewBox.
        lineClientRect(line) {
            const timeline = this.followTimeline();
            const geometry = timeline && timeline.lines[line];
            const target = this.$refs.abcTarget;
            const svg = target && target.querySelector('svg');
            if (!geometry || !svg) return null;
            const rect = svg.getBoundingClientRect();
            const viewBox = svg.viewBox && svg.viewBox.baseVal;
            const scale = viewBox && viewBox.height ? rect.height / viewBox.height : 1;
            const top = rect.top + (geometry.top || 0) * scale;
            return { top, bottom: top + (geometry.height || 0) * scale };
        },
        _synthOptions(onEnded) {
            return {
                onEnded,
                soundFontUrl: '/soundfont/',
                soundFontVolumeMultiplier: 3.0,
                // Net sounding pitch = written pitch + midiTranspose, so
                // passing the same value as visualTranspose plays what is shown.
                midiTranspose: this.transpose || 0,
            };
        },
        // PIN THE PULSE TO THE QUARTER NOTE.
        //
        // ABCJS's default tempo is counted in the METER'S OWN beat unit, so
        // identical notes play at different speeds depending only on how the
        // meter is written. Cut time is the case that bites: C| counts half
        // notes, so a reel written M:C| plays at exactly double the speed of
        // the same reel written M:4/4 — 667 ms/bar against 1333.
        //
        // thesession writes reels as 4/4 and Norbeck writes 1,487 of them as
        // C|, which is why Norbeck tunes sounded frantic while the same tune
        // from thesession sounded right.
        //
        // getBarLength() is in whole notes and is meter-spelling independent
        // (4/4, C, C| and 2/2 all report 1), so deriving the duration from it
        // takes the meter out of playback entirely.
        //
        // Applied here rather than as a Q: line in the ABC so that no tempo
        // marking is drawn on a score whose source never stated one.
        _msPerMeasure() {
            if (!this.abcVisual) return null;
            // A tune that states its own tempo keeps it — that is the
            // composer's or transcriber's instruction, not our default.
            const stated = /^Q:/m.test(this.abc);
            const base = stated
                ? this.abcVisual.millisecondsPerMeasure()
                : this.abcVisual.getBarLength() * 4 / this.defaultQpm * 60000;
            return base * (100 / this.tempoPercent);
        },
        _msPerMeasureToQpm(millisecondsPerMeasure) {
            if (!this.abcVisual || !millisecondsPerMeasure) return null;
            return this.abcVisual.getBeatsPerMeasure() / millisecondsPerMeasure * 60000;
        },
        _clearHighlightedNotes() {
            this.highlightedNoteEls.forEach(el => el.classList.remove('abcjs-current-note'));
            this.highlightedNoteEls = [];
        },
        _highlightTimingEvent(event) {
            this._clearHighlightedNotes();
            if (!event || !event.elements || !event.midiPitches || event.midiPitches.length === 0) return;

            const noteEls = event.elements
                .flat()
                .filter(el => el && el.classList);

            noteEls.forEach(el => el.classList.add('abcjs-current-note'));
            this.highlightedNoteEls = noteEls;
        },
        _createPlaybackTimer(millisecondsPerMeasure, pass = null) {
            const qpm = this._msPerMeasureToQpm(millisecondsPerMeasure);
            // eventCallback intentionally omitted: ABCJS's setProgress() path
            // fires it with the NEXT upcoming event rather than the current
            // one, which causes the highlight to lead the audio by ~one note.
            // We drive the highlight ourselves from _syncPlaybackTimerToAudio.
            //
            // ABCJS cuts qpm down to a whole number, and then its times run
            // slower than the sound, more so the longer the tune. So: ask at a
            // whole number, and scale.
            const timer = new ABCJS.TimingCallbacks(this.abcVisual, { qpm: 60 });
            for (const event of timer.noteTimings) event.milliseconds *= 60 / qpm;
            if (pass) timer.noteTimings = cutTimings(timer.noteTimings, pass, this._barLength / millisecondsPerMeasure);
            return timer;
        },
        _findActiveNoteEvent(currentTimeMs) {
            const timings = this.playbackTimer && this.playbackTimer.noteTimings;
            if (!timings || timings.length === 0) return null;
            let active = null;
            for (let i = 0; i < timings.length; i++) {
                if (timings[i].milliseconds > currentTimeMs) break;
                if (timings[i].type === 'event') active = timings[i];
            }
            return active;
        },
        _audioElapsedSeconds() {
            if (
                !this.audioContext ||
                !this.midiBuffer ||
                typeof this.midiBuffer.startTimeSec !== 'number'
            ) {
                return null;
            }
            // outputLatency: seconds between scheduling a sample and it
            // reaching the speakers. Subtracting it makes the highlight
            // track what is HEARD rather than what is SCHEDULED. baseLatency
            // is the fallback for browsers where outputLatency reports 0.
            const latency = this.audioContext.outputLatency
                || this.audioContext.baseLatency
                || 0;
            return this._tuneLoop.elapsed(latency);
        },
        _syncPlaybackTimerToAudio() {
            if (!this.playbackTimer || !this.midiBuffer || this.paused || !this.audioContext) {
                this.playbackSyncFrame = null;
                return;
            }

            const elapsedSec = this._audioElapsedSeconds();
            if (elapsedSec !== null) {
                const activeEvent = this._findActiveNoteEvent(elapsedSec * 1000 + HIGHLIGHT_LEAD_MS);
                if (activeEvent !== this._activeHighlightEvent) {
                    this._activeHighlightEvent = activeEvent;
                    this._highlightTimingEvent(activeEvent);
                    // Changes once a line, so it may be reactive.
                    if (activeEvent && typeof activeEvent.line === 'number') this.playLine = activeEvent.line;
                }
            }

            this.playbackSyncFrame = window.requestAnimationFrame(() => this._syncPlaybackTimerToAudio());
        },
        _startPlaybackSyncLoop() {
            if (this.playbackSyncFrame !== null) {
                window.cancelAnimationFrame(this.playbackSyncFrame);
            }
            this.playbackSyncFrame = window.requestAnimationFrame(() => this._syncPlaybackTimerToAudio());
        },
        _stopPlaybackSyncLoop() {
            if (this.playbackSyncFrame !== null) {
                window.cancelAnimationFrame(this.playbackSyncFrame);
                this.playbackSyncFrame = null;
            }
        },
        _startPlaybackTimer(millisecondsPerMeasure, pass) {
            this._stopPlaybackSyncLoop();
            if (this.playbackTimer) {
                this.playbackTimer.stop();
            }
            this.playbackTimer = this._createPlaybackTimer(millisecondsPerMeasure, pass);
            this._activeHighlightEvent = null;
            this._startPlaybackSyncLoop();
        },
        _pausePlaybackTimer() {
            this._stopPlaybackSyncLoop();
        },
        _resumePlaybackTimer() {
            this._startPlaybackSyncLoop();
        },
        _stopPlaybackTimer() {
            this._stopPlaybackSyncLoop();
            if (this.playbackTimer) {
                this.playbackTimer.stop();
                this.playbackTimer = null;
            }
            this._activeHighlightEvent = null;
            this._clearHighlightedNotes();
            this.playLine = null;
            this._releasePlayScroll();
        },
        // The tempo this tune has on its own, in quarter notes a minute.
        ownPulse() {
            const stated = this.abcVisual && /^Q:/m.test(this.abc);
            return {
                usual: this.defaultQpm,
                stated: stated ? this.abcVisual.getBarLength() * 4 / this.abcVisual.millisecondsPerMeasure() * 60000 : null,
            };
        },
        // A playlist owns capture/playback coordination and one AudioContext.
        // This handle does not use the individual score's loop or tempo state.
        // `pulse` is in quarter notes a minute: one tempo for the set, js/setTempo.mjs.
        async prepareSetPlayback(audioContext, { pulse, tempoPercent }, volumes = this.volumes) {
            if (!this.abcVisual) throw new Error('The score is not ready to play.');
            const millisecondsPerMeasure = this.abcVisual.getBarLength() * 4 / (pulse * tempoPercent / 100) * 60000;
            declarePlayback(micService.inUse);
            const synth = await prepareSynth({
                visualObj: this.abcVisual, audioContext, millisecondsPerMeasure,
                options: { ...this._synthOptions(() => {}), fadeLength: 0 },
                clicks: this._clicks(millisecondsPerMeasure),
                volumes: { ...volumes },
                hasChords: this.hasChords,
            });
            const timer = this._createPlaybackTimer(millisecondsPerMeasure);
            const start = fromTop => {
                const countIn = fromTop && this._startCountIn(millisecondsPerMeasure, makePass(this._played, this._barLength));
                if (countIn) startAfterCountIn(synth, audioContext, countIn);
                else synth.start();
            };
            let disposed = false;
            let lastEvent = null;
            let ownsHighlight = false;
            const silenceEnd = () => { synth.onEnded = () => {}; (synth.directSource || []).forEach(source => { source.onended = null; }); };
            const bindEnd = onEnded => { synth.onEnded = () => { synth.finished(); onEnded(); }; };
            return {
                // `place` is how far into the tune, 0 to 1, or BEFORE_START.
                start: (onEnded, place = 0) => {
                    if (disposed) return;
                    bindEnd(onEnded); lastEvent = null;
                    if (place > 0) synth.seek(Math.min(place, 0.999) * synth.duration, 'seconds');
                    start(place < 0);
                },
                place: () => {
                    const seconds = synth.isRunning ? audioContext.currentTime - synth.startTimeSec : synth.pausedTimeSec || 0;
                    return seconds < 0 ? BEFORE_START : Math.min(1, seconds / synth.duration);
                },
                pause: () => { silenceEnd(); synth.pause(); },
                resume: onEnded => {
                    bindEnd(onEnded);
                    const fromTop = synth.pausedTimeSec < 0;
                    if (fromTop) synth.pausedTimeSec = 0;
                    start(fromTop);
                },
                progress: () => {
                    if (disposed || typeof synth.startTimeSec !== 'number') return null;
                    const latency = audioContext.outputLatency || audioContext.baseLatency || 0;
                    const elapsed = Math.max(0, audioContext.currentTime - synth.startTimeSec - latency);
                    const events = timer.noteTimings || [];
                    let event = null;
                    for (const candidate of events) {
                        if (candidate.milliseconds > elapsed * 1000 + HIGHLIGHT_LEAD_MS) break;
                        if (candidate.type === 'event') event = candidate;
                    }
                    if (event !== lastEvent) { lastEvent = event; ownsHighlight = true; this._highlightTimingEvent(event); }
                    return { line: event && typeof event.line === 'number' ? event.line : null, elapsed };
                },
                dispose: () => {
                    if (disposed) return; disposed = true;
                    silenceEnd(); synth.stop(); synth.audioBuffers = [];
                    timer.stop(); if (ownsHighlight) this._clearHighlightedNotes();
                },
            };
        },
        // Starts or resumes `synth`, and queues its repeat. `fromTop`: the user starts
        // the music, which is when it is counted in.
        _startSynth(synth, { millisecondsPerMeasure, pass, fromTop }) {
            if (this.midiBuffer !== synth || !this._tuneLoop) {
                this.midiBuffer = synth;
                this._tuneLoop = new TuneLoop(synth, this.audioContext);
            }
            const countIn = fromTop && this._startCountIn(millisecondsPerMeasure, pass);
            if (countIn) startAfterCountIn(synth, this.audioContext, countIn);
            else synth.start();
            if (this.looping) this._tuneLoop.queue();
        },
        _handlePlaybackEnded() {
            // The next time round is already sounding.
            if (this._tuneLoop && this._tuneLoop.advance()) {
                if (this.looping) this._tuneLoop.queue();
                return;
            }
            this._tuneLoop = null;
            this.midiBuffer = null;
            this._stopPlaybackTimer();
            if (this.looping) {
                this.startPlaying({ again: true });
                return;
            }
            this.paused = true;
            this.$forceUpdate();
        },
        playButton: function() {
            if (this.preparing) {
                this.stopPlaying();
            } else if (!this.midiBuffer) {
                this.startPlaying();
            } else if(this.paused) {
                this.paused = false;
                // The speed or a volume changed during the pause.
                if (this._synthStale) {
                    this._replaceSynth();
                    return;
                }
                // Restore onEnded that pause cleared so natural-end loop restart works.
                this.midiBuffer.onEnded = () => this._handlePlaybackEnded();
                this._resumePlaybackTimer();
                // Paused while it was counted in: counted in again.
                const fromTop = this.midiBuffer.pausedTimeSec < 0;
                if (fromTop) this.midiBuffer.pausedTimeSec = 0;
                this._startSynth(this.midiBuffer, { millisecondsPerMeasure: this._msPerMeasure(), pass: this._soundPass, fromTop });
            } else {
                this.paused = true;
                // ABCJS fires the source end-callback when pause() stops audio,
                // and it calls onEnded() unconditionally — use a no-op (not null,
                // which would throw) so loop mode doesn't restart on a pause.
                this.midiBuffer.onEnded = () => {};
                if (this.midiBuffer.isRunning) this._tuneLoop.pause();
                this._pausePlaybackTimer();
            }
        },
        startPlaying: async function ({ again = false } = {}) {
            // Also ends a start of our own that is still being prepared.
            eventBus.$emit('stopSynthPlayback');
            const request = this._playRequest;
            this.playError = '';

            // BEFORE the context exists, so it is created in the right session.
            declarePlayback(micService.inUse);
            if (!ABCJS.synth.supportsAudio()) {
                this.playError = 'This browser does not support audio playback.';
                return;
            }
            this.paused = false;
            this.preparing = true;

            // Reuse the AudioContext across plays — iOS does not allow multiple contexts
            if (!this.audioContext) {
                this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            }
            const audioContext = this.audioContext;

            try {
                // Called before any wait: iOS wants it inside the tap.
                const resumed = resumeContext(audioContext);
                resumed.catch(() => {}); // reported below
                if (practiceFollow.active) {
                    // Follow goes over from the user to the app, which the
                    // microphone must not hear. Nothing opens it again.
                    this._setMarkLine(true);
                    await practiceFollow.stop();
                    if (request !== this._playRequest) return;
                    declarePlayback(micService.inUse);
                }
                await resumed;
                if (request !== this._playRequest) return;
                const millisecondsPerMeasure = this._msPerMeasure();
                const pass = this._currentPass();
                const synth = await prepareSynth(this._soundOf(millisecondsPerMeasure, pass));
                if (request !== this._playRequest) return;
                await resumeContext(audioContext);
                if (request !== this._playRequest) return;
                this.preparing = false;
                this._soundPass = pass;
                this._startSynth(synth, { millisecondsPerMeasure, pass, fromTop: !again });
                this._startPlaybackTimer(millisecondsPerMeasure, this.passKey ? pass : null);
            } catch (error) {
                if (request !== this._playRequest) return;
                console.error('Could not play the tune', error);
                this.stopPlaying();
                // A context that will not run is not worth keeping: the next
                // tap builds a new one.
                if (audioContext.state !== 'running' && this.audioContext === audioContext) {
                    this.audioContext = null;
                    audioContext.close().catch(() => {});
                }
                this.playError = error.message;
            }
        },
        // The panel is in the app bar (MetronomeButton.vue).
        openMetronome() {
            eventBus.$emit('showMetronome', { meter: this.meter, msPerMeasure: this._msPerMeasure() });
        },
        tempoChanged: function () {
            if (this.settingID != null) {
                store.setFavouriteTempo(this.settingID, this.tempoPercent);
            }
            this._soundChanged();
        },
        // The speed or a volume changed: what was prepared is out of date.
        _soundChanged() {
            if (this.preparing) {
                this.startPlaying();
            } else if (this.midiBuffer) {
                this._synthStale = true;
                if (!this.paused) this._replaceSynth();
            }
        },
        // Prepares a new synth while the current one keeps playing, then goes
        // on with it from the same place in the music.
        async _replaceSynth() {
            const playRequest = this._playRequest;
            const replaceRequest = this._replaceRequest = (this._replaceRequest || 0) + 1;
            const current = () => playRequest === this._playRequest && replaceRequest === this._replaceRequest;
            const msPerMeasure = this._msPerMeasure();
            this.playError = '';
            try {
                const pass = this._currentPass();
                const sound = this._soundOf(msPerMeasure, pass);
                const newBuffer = await prepareSynth(sound);
                // Stopped, paused or changed again meanwhile. After a pause the
                // next tap on play comes back here. The end of the tune leaves
                // nothing to replace.
                if (!current() || this.paused || !this.midiBuffer) return;
                // No-op rather than null: stopping fires the old synth's
                // end-callback, which calls onEnded() unconditionally.
                const old = this.midiBuffer;
                old.onEnded = () => {};
                const seconds = (old.isRunning ? this._tuneLoop.pause() : old.pausedTimeSec) || 0;
                // By the place in the music, not by seconds: the speed may be
                // another one, and so may what is played. From the top when the
                // place is not in it.
                const place = Math.max(0, seconds) * 1000 / old.millisecondsPerMeasure * this._barLength;
                const there = samePlace(this._soundPass, place, pass);
                if (there) newBuffer.seek(there / this._barLength * msPerMeasure / 1000, 'seconds');
                this._soundPass = pass;
                this._synthStale = false;
                this._tuneLoop = null;
                this._startSynth(newBuffer, { millisecondsPerMeasure: msPerMeasure, pass, fromTop: seconds < 0 });
                this._startPlaybackTimer(msPerMeasure, sound.pass);
            } catch (error) {
                if (!current()) return;
                console.error('Could not change the sound', error);
                this.playError = error.message;
                if (this.midiBuffer && !this.midiBuffer.isRunning) this.paused = true;
            }
        },
        restart() {
            const playing = !this.paused;
            this.stopPlaying();
            if (playing) this.startPlaying();
        },
        stopPlaying: function () {
            this._playRequest = (this._playRequest || 0) + 1;
            this.preparing = false;
            this._synthStale = false;
            this.paused = true;
            this._stopPlaybackTimer();
            if (this.midiBuffer) {
                // ABCJS stop() fires the source end-callback, which calls
                // onEnded() unconditionally — use a no-op (not null, which would
                // throw) so loop mode doesn't restart, and null midiBuffer
                // manually since the handler would normally do it.
                this.midiBuffer.onEnded = () => {};
                this.midiBuffer.stop();
                this.midiBuffer = null;
                this._tuneLoop = null;
            }
        },
        goFullScreen: function () {
            this.$emit('abcGoFullScreen');
            this.fullscreen = true;
        },
        // Docked, they are moved out of the list of settings to the top of the
        // app: `position: fixed` inside it was not shown in every browser.
        _placeControls(docked = this.docked) {
            const controls = this.$refs.controls;
            const app = docked && document.querySelector('[data-app]');
            if (!controls || (app ? controls.parentNode === app : controls.parentNode === this.$el)) return;
            if (app) app.appendChild(controls);
            else this.$el.appendChild(controls);
        },
        toggleFullScreen() {
            if (this.fullscreen) this.exitFullScreen();
            else this.goFullScreen();
        },
        exitFullScreen: function () {
            this.$emit('abcExitFullScreen');
            this.fullscreen = false;
        },
    },
};
</script>

<style scoped src="@/styles/playControls.css"></style>
<style scoped>
.abcTextView {
    font-family: Courier, serif;
    white-space: pre-wrap;
    display: inline-block;
}

.FullScreenAbcDisplay {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: var(--ff-bg, white);
    color: var(--ff-text);
    overflow-y: scroll;
    /* Room to scroll the last line clear of the controls. */
    padding-bottom: 200px;

    /* TODO z index flicker here isn't great */
    z-index: 10;
}

/* The band's containing block. Not in full screen, which is position: fixed
   and already one; this rule comes later and would override it. */
.abcSheetMusic:not(.FullScreenAbcDisplay) {
    position: relative;
}

.followBand {
    display: block;
    position: absolute;
    left: 0;
    right: 0;
    background: rgba(0, 150, 136, 0.10);
    border-left: 4px solid rgba(0, 137, 123, 0.7);
    pointer-events: none;
    z-index: 1;
    transition: top 0.4s ease, height 0.4s ease;
}

.followAnchor {
    display: block;
    position: absolute;
    left: 0;
    width: 1px;
    visibility: hidden;
    pointer-events: none;
}

.FullScreenAbcDisplay > div {
    min-height: 100%;
}

.fullScreenTitle {
    padding: max(16px, env(safe-area-inset-top, 16px)) 64px 4px 20px;
    font-size: 1.25rem;
    font-weight: 500;
    color: var(--ff-text, #1a1a1a);
}

.scoreAndBars {
    position: relative;
    line-height: 0;
}

.scoreBar {
    position: absolute;
    z-index: 2;
    padding: 0;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
}

/* A bar is a low target on a phone: it reaches halfway to the next line. */
.scoreBar::after {
    content: "";
    position: absolute;
    inset: -6px 0;
}

.scoreBar b {
    position: absolute;
    left: 0;
    bottom: 100%;
    font-size: 14px;
    line-height: 1;
    color: #00897b;
}

.scoreBar.marked {
    background: rgba(0, 150, 136, 0.2);
}

.scoreBar.first { border-left: 3px solid #00897b; }
.scoreBar.last { border-right: 3px solid #00897b; }

@media (hover: hover) {
    .scoreBar:not(.marked):hover { background: rgba(128, 128, 128, 0.15); }
}

.playControls {
    position: sticky;
    /* Above the small player of a session recording, when that is there. */
    bottom: var(--ff-mini-player, 0px);
    z-index: 4;
    margin: 8px 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    background: var(--ff-surface, #fff);
    border-top: 1px solid var(--ff-border, rgba(0, 0, 0, 0.12));
}

/* Always there, so that what opens above the buttons does not move them. */
.playControls.docked {
    position: fixed;
    right: 0;
    left: 0;
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
}

/* A phone's whole width, for buttons that fit a finger. */
@media (max-width: 600px) {
    .playControls:not(.fullScreenControls):not(.docked) {
        width: 100vw;
        margin-left: calc(50% - 50vw);
    }
}

.fullScreenControls {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 11;
    padding: 0 max(12px, env(safe-area-inset-right, 12px)) env(safe-area-inset-bottom, 0px) max(12px, env(safe-area-inset-left, 12px));
    background: var(--ff-overlay, rgba(255, 255, 255, 0.92));
    backdrop-filter: blur(6px);
}

.followLabel {
    text-transform: none;
    letter-spacing: normal;
}

.exitFullScreenBtn {
    position: fixed;
    top: max(12px, env(safe-area-inset-top, 12px));
    right: max(12px, env(safe-area-inset-right, 12px));
    z-index: 11;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: none;
    background: rgba(0, 0, 0, 0.55);
    color: white;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
}

:deep(.abcjs-current-note .abcjs-notehead) {
    fill: #d32f2f;
    stroke: #d32f2f;
}

.partSlider ::v-deep .v-label {
    min-width: 5.5em;
}

.partVolume {
    display: inline-block;
    min-width: 3em;
    text-align: right;
    font-size: 0.85em;
    line-height: 32px;
    margin-top: -4px;
}

</style>
