<template>
    <v-container class="viewContainerWrapper tuner">
        <h1 class="my-2">Tuner</h1>
        <v-select
            :value="settings.instrument"
            :items="instruments"
            label="Instrument"
            dense
            outlined
            hide-details
            class="tunerChoice"
            @change="changeInstrument"
        />
        <div class="tunerTemperament">
            <v-select
                :value="settings.temperament"
                :items="temperaments"
                label="Temperament"
                dense
                outlined
                hide-details
                class="tunerChoice"
                @change="change({ temperament: $event })"
            />
            <v-select
                v-if="temperament.keyed"
                :value="settings.key"
                :items="keys"
                label="Key"
                dense
                outlined
                hide-details
                class="tunerChoice tunerKey"
                @change="change({ key: $event })"
            />
        </div>
        <p class="tunerAbout">{{ temperament.about }}</p>

        <div
            class="tunerDial"
            :class="{ 'tunerDial--inTune': lit && shown.inTune, 'tunerDial--faded': shown && !shown.sounding && !playing }"
        >
            <div class="tunerNote">
                <template v-if="playing">{{ playing.name }}<sub>{{ playing.octave }}</sub></template>
                <template v-else-if="shown">{{ shown.target.name }}<sub>{{ shown.target.octave }}</sub></template>
                <template v-else>–</template>
            </div>
            <div class="tunerScale" aria-hidden="true">
                <span class="tunerZone" />
                <span
                    v-for="mark in marks"
                    :key="mark"
                    class="tunerMark"
                    :class="{ 'tunerMark--centre': mark === 0 }"
                    :style="{ left: `${50 + mark}%` }"
                />
                <span v-show="shown && !playing" ref="needle" class="tunerNeedle" />
            </div>
            <div class="tunerEnds" aria-hidden="true"><span>♭ 50</span><span>50 ♯</span></div>
            <div class="tunerAdvice" role="status">{{ advice }}</div>
            <div class="tunerDetail">{{ detail }}</div>
        </div>

        <v-btn v-if="status === 'failed'" color="primary" class="mb-4" @click="listen">Try the microphone again</v-btn>
        <MicSilenceNotice />

        <div class="tunerTonesTitle">{{ isChromatic ? 'Play a note' : 'Play a string' }}</div>
        <div class="tunerTones" :class="{ 'tunerTones--chromatic': isChromatic }">
            <v-btn
                v-for="tone in tones"
                :key="tone.midi"
                depressed
                class="tunerTone"
                :color="playing && playing.midi === tone.midi ? 'primary' : undefined"
                :aria-pressed="playing && playing.midi === tone.midi ? 'true' : 'false'"
                :aria-label="`Play ${tone.name}${tone.octave}`"
                @click="toggleTone(tone)"
            >
                <span>{{ tone.name }}<sub>{{ tone.octave }}</sub></span>
                <span v-if="!isEqual" class="tunerOffset">{{ signed(Math.round(tone.offset)) }}</span>
            </v-btn>
        </div>
        <p v-if="!isEqual" class="tunerAbout mt-1">Small numbers: cents from equal temperament</p>
        <div v-if="toneError" class="error--text caption" role="alert">{{ toneError }}</div>

        <div class="tunerSettings">
            <span class="tunerA4">
                <v-btn icon small aria-label="Lower A" :disabled="settings.a4 <= a4Min" @click="change({ a4: settings.a4 - 1 })">
                    <v-icon small>{{ icons.minus }}</v-icon>
                </v-btn>
                A = {{ settings.a4 }} Hz
                <v-btn icon small aria-label="Higher A" :disabled="settings.a4 >= a4Max" @click="change({ a4: settings.a4 + 1 })">
                    <v-icon small>{{ icons.plus }}</v-icon>
                </v-btn>
            </span>
        </div>
    </v-container>
</template>

<script>
import { mdiMinus, mdiPlus } from '@mdi/js';
import eventBus from '@/eventBus.js';
import MicSilenceNotice from '@/components/MicSilenceNotice.vue';
import {
    A4_MAX, A4_MIN, INSTRUMENTS, KEYS, TEMPERAMENTS, cleanTunerSettings, display, instrumentById, targets, temperamentById,
    usualTemperament,
} from '@/js/tuner.mjs';
import { createTunerListener, loadTunerSettings, saveTunerSettings, startTone, stopTone } from '@/services/tuner.js';

// How quickly the needle glides to a new reading. Only looks: the damping that
// keeps it calm is in PitchTracker.
const GLIDE_MS = 60;
const STALE_MS = 1000;

export default {
    name: 'TunerView',
    components: { MicSilenceNotice },
    data: () => ({
        settings: loadTunerSettings(),
        // What js/tuner.mjs display() gave, replaced only when it reads
        // differently. The needle does not go through here.
        shown: null,
        status: 'opening',
        error: '',
        playing: null,
        toneError: '',
        instruments: INSTRUMENTS.map(({ id, name }) => ({ value: id, text: name })),
        temperaments: TEMPERAMENTS.map(({ id, name }) => ({ value: id, text: name })),
        keys: KEYS.map(({ value, name }) => ({ value, text: name })),
        marks: [-40, -30, -20, -10, 0, 10, 20, 30, 40],
        a4Min: A4_MIN,
        a4Max: A4_MAX,
        icons: { minus: mdiMinus, plus: mdiPlus },
    }),
    computed: {
        isChromatic() { return !instrumentById(this.settings.instrument).strings.length; },
        temperament() { return temperamentById(this.settings.temperament); },
        isEqual() { return this.settings.temperament === 'equal'; },
        tones() { return targets(this.settings); },
        lit() { return !!this.shown && !this.playing; },
        advice() {
            if (this.playing) return 'Playing. Tap the note again to stop.';
            if (!this.shown) {
                if (this.status === 'failed') return 'The microphone could not be opened.';
                if (this.status === 'waiting') return 'Waiting for the search to finish with the microphone…';
                return this.status === 'opening' ? 'Opening the microphone…' : 'Play one string at a time';
            }
            if (this.shown.inTune) return 'In tune';
            return this.shown.cents < 0 ? 'Too low: tune up' : 'Too high: tune down';
        },
        detail() {
            if (this.playing) return `${this.playing.frequency.toFixed(1)} Hz`;
            if (!this.shown) return this.status === 'failed' ? this.error : '\u00a0';
            const { cents, heard } = this.shown;
            if (Math.abs(cents) > 50) return `Hearing ${heard.name}${heard.octave}`;
            return `${this.signed(cents)} cents`;
        },
    },
    created() {
        eventBus.$emit('parentViewActivated');
        this._listener = createTunerListener({
            onPitch: tracked => this.onPitch(tracked),
            onStatus: (status, error) => {
                this.status = status;
                this.error = (error && error.message) || '';
            },
        });
        document.addEventListener('visibilitychange', this.keepAwake);
    },
    mounted() {
        this.keepAwake();
        this.listen();
    },
    beforeDestroy() {
        this._gone = true;
        document.removeEventListener('visibilitychange', this.keepAwake);
        cancelAnimationFrame(this._frame);
        clearTimeout(this._stale);
        stopTone();
        this._listener.stop().catch(e => console.warn('Closing the tuner:', e && e.message));
        if (this._wakeLock) this._wakeLock.release().catch(() => {});
    },
    methods: {
        signed(cents) { return `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${Math.abs(cents)}`; },
        listen() { return this._listener.start(); },
        onPitch(tracked) {
            // A microphone that stops delivering must not leave a note on show.
            clearTimeout(this._stale);
            this._stale = setTimeout(() => this.clear(), STALE_MS);
            const next = display(this.settings, tracked, this._last);
            this._last = next;
            const key = next && [next.target.midi, next.cents, next.inTune, next.sounding, next.heard.name].join();
            if (key !== this._key) {
                this._key = key;
                this.shown = next && Object.freeze(next);
            }
            if (next) this.moveNeedle();
        },
        // Straight to the style, past Vue: this runs on every frame.
        moveNeedle() {
            if (this._frame) return;
            let before = performance.now();
            const step = now => {
                this._frame = null;
                const needle = this.$refs.needle;
                if (!needle || !this._last) { this._needleAt = null; return; }
                const goal = Math.max(-50, Math.min(50, this._last.exactCents));
                // A new note: no sweep across the dial.
                if (this._needleAt == null || this._needleMidi !== this._last.target.midi) this._needleAt = goal;
                this._needleMidi = this._last.target.midi;
                this._needleAt += (goal - this._needleAt) * (1 - Math.exp(-Math.max(0, now - before) / GLIDE_MS));
                before = now;
                needle.style.left = `${(50 + this._needleAt).toFixed(2)}%`;
                if (Math.abs(goal - this._needleAt) > 0.05) this._frame = requestAnimationFrame(step);
            };
            this._frame = requestAnimationFrame(step);
        },
        clear() {
            this._last = this._key = null;
            this.shown = null;
        },
        // Each instrument starts in the temperament it is usually tuned in.
        changeInstrument(instrument) { this.change({ instrument, temperament: usualTemperament(instrument) }); },
        change(part) {
            this.settings = cleanTunerSettings({ ...this.settings, ...part });
            saveTunerSettings(this.settings);
            this.clear();
            if (!this.playing) return;
            // The string that sounds may have a new pitch, or be gone.
            const same = this.tones.find(t => t.midi === this.playing.midi);
            if (same) this.play(same);
            else this.silence();
        },
        toggleTone(tone) {
            if (this.playing && this.playing.midi === tone.midi) this.silence();
            else this.play(tone);
        },
        async play(tone) {
            this.toneError = '';
            this.playing = tone;
            this.clear();
            this._listener.setDeaf(true);
            try {
                await startTone(tone.frequency);
            } catch (e) {
                this.silence();
                this.toneError = e.message;
            }
        },
        silence() {
            stopTone();
            this.playing = null;
            this._listener.setDeaf(false);
        },
        // Both hands are on the instrument: the screen must stay on. The
        // system takes the lock back whenever the page is hidden.
        async keepAwake() {
            if (document.hidden || !navigator.wakeLock) return;
            try {
                const lock = await navigator.wakeLock.request('screen');
                if (this._gone) lock.release();
                else this._wakeLock = lock;
            } catch (e) { /* refused, e.g. to save battery */ }
        },
    },
};
</script>

<style scoped>
.tuner {
    max-width: min(480px, 90vw);
    text-align: center;
}
.tunerChoice {
    text-align: left;
}
.tunerTemperament {
    display: flex;
    gap: 8px;
    margin-top: 14px;
}
.tunerKey {
    flex: 0 0 88px;
}
.tunerAbout {
    margin: 6px 0 0;
    font-size: 0.85rem;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
.tunerOffset {
    display: block;
    font-size: 0.75rem;
    font-weight: normal;
    opacity: 0.8;
}
.tunerDial {
    --tunerGreen: #2e7d32;
    margin: 16px 0;
    padding: 12px 16px 16px;
    border-radius: 12px;
    background: var(--ff-surface2, #f5f7fa);
}
.theme--dark .tunerDial {
    --tunerGreen: #81c784;
}
.tunerDial--faded .tunerNote,
.tunerDial--faded .tunerNeedle {
    opacity: 0.45;
}
.tunerNote {
    font-size: 5.5rem;
    line-height: 1.15;
}
.tunerNote sub {
    font-size: 1.6rem;
    bottom: 0;
}
.tunerDial--inTune .tunerNote,
.tunerDial--inTune .tunerAdvice {
    color: var(--tunerGreen);
}
/* 1 % of the width is one cent. */
.tunerScale {
    position: relative;
    height: 56px;
    border-bottom: 2px solid var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
.tunerScale > span {
    position: absolute;
    bottom: 0;
    transform: translateX(-50%);
}
.tunerZone {
    left: 50%;
    width: 6%;
    height: 100%;
    background: var(--tunerGreen);
    opacity: 0.2;
}
.tunerMark {
    width: 2px;
    height: 14px;
    background: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
.tunerMark--centre {
    height: 24px;
}
.tunerNeedle {
    left: 50%;
    width: 4px;
    height: 100%;
    border-radius: 2px;
    background: var(--v-secondary-base);
}
.tunerDial--inTune .tunerNeedle {
    background: var(--tunerGreen);
}
.tunerEnds {
    display: flex;
    justify-content: space-between;
    font-size: 0.8rem;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
.tunerAdvice {
    min-height: 1.6em;
    font-size: 1.2rem;
}
.tunerDetail {
    min-height: 1.5em;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
    font-variant-numeric: tabular-nums;
}
.tunerTonesTitle {
    margin-bottom: 8px;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
.tunerTones {
    display: flex;
    gap: 8px;
}
.tunerTones--chromatic {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
}
.tunerTone.v-btn {
    flex: 1;
    min-width: 0;
    height: 48px;
    padding: 0;
    font-size: 1.1rem;
    text-transform: none;
}
.tunerTone >>> .v-btn__content {
    flex-direction: column;
    line-height: 1.2;
}
.tunerSettings {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px 16px;
    margin-top: 20px;
}
.tunerA4 {
    white-space: nowrap;
}
</style>
