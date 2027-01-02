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
            <div ref="abcTarget" />
        </div>
        <!-- Controls bar — sibling of the full-screen div so fixed positioning works correctly -->
        <div
            v-if="!hideControls"
            :class="fullscreen ? 'fullScreenControls' : 'inlineControls'"
        >
            <v-btn
                small
                class="mx-1 px-2 abcControls"
                @click="playButton"
            >
                <v-icon
                    v-if="paused"
                    small
                >
                    {{ icons.play }}
                </v-icon>
                <v-icon
                    v-else
                    small
                >
                    {{ icons.pause }}
                </v-icon>
            </v-btn>
            <v-btn
                small
                class="mx-1 px-2 abcControls"
                :color="looping ? 'primary' : ''"
                :title="looping ? 'Loop on' : 'Loop off'"
                @click="looping = !looping"
            >
                <v-icon small>
                    {{ icons.repeat }}
                </v-icon>
            </v-btn>
            <v-btn
                small
                class="mx-1 px-2 abcControls"
                @click="stopPlaying"
            >
                <v-icon small>
                    {{ icons.stop }}
                </v-icon>
            </v-btn>
            <v-btn
                small
                class="mx-1 px-2 abcControls"
                @click="fullscreen ? exitFullScreen() : goFullScreen()"
            >
                <v-icon small>
                    {{ fullscreen ? icons.fullscreenExit : icons.fullscreen }}
                </v-icon>
            </v-btn>
            <v-menu
                v-if="parts.length > 1"
                :close-on-content-click="false"
                offset-y
                top
            >
                <template #activator="{ on, attrs }">
                    <v-btn
                        small
                        class="mx-1 px-2 abcControls"
                        :color="volumesChanged ? 'primary' : ''"
                        title="Volume of each part"
                        aria-label="Volume of each part"
                        v-bind="attrs"
                        v-on="on"
                    >
                        <v-icon small>
                            {{ icons.volumes }}
                        </v-icon>
                    </v-btn>
                </template>
                <v-card class="partsMenu px-4 py-2">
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
                        class="my-2"
                        @input="volumes[part] = $event"
                        @change="_soundChanged"
                    >
                        <template #append>
                            <span class="partVolume">{{ volumes[part] ? `${volumes[part]}%` : 'Off' }}</span>
                        </template>
                    </v-slider>
                </v-card>
            </v-menu>
            <slot name="controls" />
            <!-- One Follow, whoever plays: the app's own playback while there
                 is any, otherwise the user, through the microphone. -->
            <v-btn
                small
                class="mx-1 px-2 abcControls"
                :color="followOn ? 'primary' : ''"
                :aria-pressed="String(followOn)"
                :title="followTitle"
                :loading="listenStarting"
                @click.stop="toggleFollow"
            >
                <v-icon
                    small
                    class="mr-1"
                >
                    {{ icons.follow }}
                </v-icon>
                <span class="followLabel">Follow</span>
            </v-btn>
            <span
                v-if="listening"
                class="followReadout"
                aria-live="polite"
            >{{ followReadout || 'Listening…' }}</span>
            <div class="ml-auto d-flex align-center tempoControl">
                <v-btn
                    icon
                    small
                    class="mr-1"
                    title="Metronome at this tune's beat and speed"
                    aria-label="Metronome at this tune's beat and speed"
                    @click.stop="openMetronome"
                >
                    <v-icon small>{{ icons.metronome }}</v-icon>
                </v-btn>
                <v-slider
                    v-model="tempoPercent"
                    min="25"
                    max="200"
                    step="5"
                    hide-details
                    dense
                    style="width: 100px; min-width: 80px;"
                    @change="tempoChanged"
                />
                <span class="ml-1 tempoLabel">{{ tempoPercent }}%</span>
            </div>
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
import { mdiArrowExpand, mdiArrowCollapse, mdiCrosshairsGps, mdiPause, mdiPlay, mdiStop, mdiMetronome, mdiRepeat, mdiTuneVertical } from '@mdi/js';
import store from '@/services/store.js';
import ABCJS from 'abcjs';
import eventBus from '@/eventBus';
import { layoutOptionsFor } from '@/js/abcLayout.mjs';
import { parseMeter } from '@/js/metronome.mjs';
import { tuneClicks } from '@/js/tuneClicks.mjs';
import { declarePlayback, prepareSynth, resumeContext, TuneLoop } from '@/js/tuneSynth.mjs';
import micService from '@/services/mic.js';
import practiceFollow from '@/services/practiceFollow.js';

// How far ahead of the audio (in ms) the score highlight is shown. A small
// lead makes the highlight feel like it anticipates the note rather than
// reacting to it, which is easier to follow when reading along.
const HIGHLIGHT_LEAD_MS = 100;

// How long a touch or scroll holds the auto-scroll of a playing score, as in the
// live view; the band keeps moving meanwhile.
const MANUAL_SCROLL_HOLD_MS = 8000;

const FULL_VOLUMES = Object.freeze({ melody: 100, chords: 100, metronome: 0 });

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
            // Most tunes have no chord symbols, and some no regular meter.
            hasChords: false,
            canClick: false,
            // Percent. The metronome is one in the tune's own sound, not the
            // app's metronome.
            volumes: { ...FULL_VOLUMES },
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
                follow: mdiCrosshairsGps,
                metronome: mdiMetronome,
                pause: mdiPause,
                play: mdiPlay,
                stop: mdiStop,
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
            if (this.followLine !== null && this.followLine !== undefined) return true;
            return !this.paused && !this.playScrollHeld;
        },
        parts() {
            return ['melody', ...(this.hasChords ? ['chords'] : []), ...(this.canClick ? ['metronome'] : [])];
        },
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

        this.drawScore();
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
            if (this.playLine === null || this.paused) return;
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
        _clicks(millisecondsPerMeasure) {
            if (!this.volumes.metronome) return [];
            const timings = this._createPlaybackTimer(millisecondsPerMeasure).noteTimings || [];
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
        _createPlaybackTimer(millisecondsPerMeasure) {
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
        _startPlaybackTimer(millisecondsPerMeasure, offset, units) {
            this._stopPlaybackSyncLoop();
            if (this.playbackTimer) {
                this.playbackTimer.stop();
            }
            this.playbackTimer = this._createPlaybackTimer(millisecondsPerMeasure);
            if (offset !== undefined) {
                this.playbackTimer.setProgress(offset, units);
            } else {
                this.playbackTimer.setProgress(0, 'seconds');
            }
            this._activeHighlightEvent = null;
            this._startPlaybackSyncLoop();
        },
        _pausePlaybackTimer() {
            this._stopPlaybackSyncLoop();
            if (this.playbackTimer) {
                const elapsedSec = this._audioElapsedSeconds();
                if (elapsedSec !== null) {
                    this.playbackTimer.setProgress(elapsedSec, 'seconds');
                }
            }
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
        // A playlist owns capture/playback coordination and one AudioContext.
        // This handle does not use the individual score's loop or tempo state.
        async prepareSetPlayback(audioContext, tempoPercent) {
            if (!this.abcVisual) throw new Error('The score is not ready to play.');
            const millisecondsPerMeasure = this._msPerMeasure() * this.tempoPercent / tempoPercent;
            declarePlayback(micService.inUse);
            const synth = await prepareSynth({
                visualObj: this.abcVisual, audioContext, millisecondsPerMeasure,
                options: { ...this._synthOptions(() => {}), fadeLength: 0 },
                clicks: this._clicks(millisecondsPerMeasure),
                volumes: this.volumes,
                hasChords: this.hasChords,
            });
            const timer = this._createPlaybackTimer(millisecondsPerMeasure);
            let disposed = false;
            let lastEvent = null;
            let ownsHighlight = false;
            const silenceEnd = () => { synth.onEnded = () => {}; (synth.directSource || []).forEach(source => { source.onended = null; }); };
            const bindEnd = onEnded => { synth.onEnded = () => { synth.finished(); onEnded(); }; };
            return {
                start: onEnded => { if (disposed) return; bindEnd(onEnded); lastEvent = null; synth.start(); },
                pause: () => { silenceEnd(); synth.pause(); },
                resume: onEnded => { bindEnd(onEnded); synth.resume(); },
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
        // Starts or resumes `synth`, and queues its repeat.
        _startSynth(synth) {
            if (this.midiBuffer !== synth || !this._tuneLoop) {
                this.midiBuffer = synth;
                this._tuneLoop = new TuneLoop(synth, this.audioContext);
            }
            synth.start();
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
                this.startPlaying();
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
                this._startSynth(this.midiBuffer);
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
        startPlaying: async function () {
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
                const synth = await prepareSynth({
                    visualObj: this.abcVisual,
                    audioContext,
                    millisecondsPerMeasure,
                    clicks: this._clicks(millisecondsPerMeasure),
                    volumes: this.volumes,
                    hasChords: this.hasChords,
                    // onEnded must be nested under options.options — ABCJS reads it as
                    // params = options.options and then params.onEnded.
                    // soundFontUrl points to the locally bundled FluidR3_GM subset;
                    // soundFontVolumeMultiplier must be set explicitly because ABCJS
                    // only auto-applies 3.0 for the known remote CDN URL.
                    options: this._synthOptions(() => this._handlePlaybackEnded()),
                });
                if (request !== this._playRequest) return;
                await resumeContext(audioContext);
                if (request !== this._playRequest) return;
                this.preparing = false;
                this._startSynth(synth);
                this._startPlaybackTimer(millisecondsPerMeasure);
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
                const newBuffer = await prepareSynth({
                    visualObj: this.abcVisual,
                    audioContext: this.audioContext,
                    millisecondsPerMeasure: msPerMeasure,
                    clicks: this._clicks(msPerMeasure),
                    volumes: this.volumes,
                    hasChords: this.hasChords,
                    options: this._synthOptions(() => this._handlePlaybackEnded()),
                });
                // Stopped, paused or changed again meanwhile. After a pause the
                // next tap on play comes back here. The end of the tune leaves
                // nothing to replace.
                if (!current() || this.paused || !this.midiBuffer) return;
                // No-op rather than null: stopping fires the old synth's
                // end-callback, which calls onEnded() unconditionally.
                const old = this.midiBuffer;
                old.onEnded = () => {};
                const seconds = (old.isRunning ? this._tuneLoop.pause() : old.pausedTimeSec) || 0;
                // By beats, not seconds: the speed may be another one.
                const beats = seconds * 1000 * old.beatsPerMeasure / old.millisecondsPerMeasure;
                if (beats) newBuffer.seek(beats, 'beats');
                this._synthStale = false;
                this._tuneLoop = null;
                this._startSynth(newBuffer);
                this._startPlaybackTimer(msPerMeasure, beats, 'beats');
            } catch (error) {
                if (!current()) return;
                console.error('Could not change the sound', error);
                this.playError = error.message;
                if (this.midiBuffer && !this.midiBuffer.isRunning) this.paused = true;
            }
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
        exitFullScreen: function () {
            this.$emit('abcExitFullScreen');
            this.fullscreen = false;
        },
    },
};
</script>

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

.inlineControls {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    padding: 8px;
}

.fullScreenControls {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    padding: 8px max(12px, env(safe-area-inset-right, 12px)) max(8px, env(safe-area-inset-bottom, 8px)) max(12px, env(safe-area-inset-left, 12px));
    background: var(--ff-overlay, rgba(255, 255, 255, 0.92));
    backdrop-filter: blur(6px);
    z-index: 11;
    border-top: 1px solid var(--ff-border, rgba(0, 0, 0, 0.08));
}

.followReadout {
    font-size: 0.75rem;
    color: var(--ff-text);
    opacity: 0.7;
    margin: 0 4px;
    white-space: nowrap;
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

.abcControls {
    min-width: 0 !important;
}

.partsMenu {
    width: 320px;
    max-width: 92vw;
}

.partsMenu ::v-deep .v-label {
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


.tempoLabel {
    min-width: 3em;
    text-align: right;
    font-size: 0.85em;
}
</style>
