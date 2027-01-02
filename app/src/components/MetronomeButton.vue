<template>
    <!-- One icon in the app bar, coloured while it ticks; everything else is in
         the panel. Above the full-screen score (z-index 11), which opens it too. -->
    <!-- The div takes the spacing App.vue gives it; v-menu itself would drop it. -->
    <div>
        <v-menu v-model="open" :close-on-content-click="false" offset-y left z-index="13">
            <template #activator="{ on, attrs }">
                <v-icon
                    color="primary"
                    class="metronomeButton"
                    :class="{ 'metronomeButton--on': metronome.playing }"
                    :title="metronome.playing ? 'Metronome (on)' : 'Metronome'"
                    :aria-label="metronome.playing ? 'Metronome, on' : 'Metronome'"
                    v-bind="attrs"
                    v-on="on"
                >
                    {{ icons.metronome }}
                </v-icon>
            </template>
            <v-card class="metronomePanel pa-3" width="280">
                <div class="metronomeRow">
                    <v-btn
                        fab
                        small
                        depressed
                        color="primary"
                        :aria-label="metronome.playing ? 'Stop metronome' : 'Start metronome'"
                        @click="toggle"
                    >
                        <v-icon>{{ metronome.playing ? icons.stop : icons.play }}</v-icon>
                    </v-btn>
                    <v-btn icon small aria-label="Slower" :disabled="metronome.bpm <= min" @click="setBpm(metronome.bpm - 1)">
                        <v-icon small>{{ icons.minus }}</v-icon>
                    </v-btn>
                    <span class="metronomeBpm" aria-live="polite">{{ metronome.bpm }}</span>
                    <v-btn icon small aria-label="Faster" :disabled="metronome.bpm >= max" @click="setBpm(metronome.bpm + 1)">
                        <v-icon small>{{ icons.plus }}</v-icon>
                    </v-btn>
                    <v-select
                        class="metronomeMeter"
                        :value="metronome.meter"
                        :items="meters"
                        :menu-props="{ zIndex: 14 }"
                        aria-label="Meter"
                        dense
                        hide-details
                        @change="setMeter"
                    />
                </div>
                <v-slider
                    :value="metronome.bpm"
                    :min="min"
                    :max="max"
                    aria-label="Tempo"
                    dense
                    hide-details
                    class="mt-2"
                    @input="setBpm"
                />
                <div class="metronomeHint" aria-live="polite">{{ hint }}</div>
                <v-switch
                    :input-value="metronome.ramp.on"
                    label="Speed up"
                    dense
                    hide-details
                    class="mt-2"
                    @change="setRampOn"
                />
                <template v-if="metronome.ramp.on">
                    <div class="metronomeRow mt-2">
                        <v-text-field
                            v-for="field in rampFields"
                            :key="field.name + redraw"
                            :value="metronome.ramp[field.name]"
                            :label="field.label"
                            type="number"
                            inputmode="numeric"
                            :min="field.min"
                            :max="field.max"
                            dense
                            hide-details
                            @change="setRamp(field.name, $event)"
                            @focus="$event.target.select()"
                        />
                    </div>
                    <div class="metronomeHint mt-1">{{ rampHint }}</div>
                </template>
                <div v-if="metronome.error" class="error--text caption" role="alert">{{ metronome.error }}</div>
            </v-card>
        </v-menu>
    </div>
</template>

<script>
import { mdiMetronome, mdiMinus, mdiPlay, mdiPlus, mdiStop } from '@mdi/js';
import eventBus from '@/eventBus.js';
import { BPM_MAX, BPM_MIN, METERS, RAMP_BARS_MAX, RAMP_STEP_MAX, beatName, parseMeter } from '@/js/metronome.mjs';
import {
    beatLight, metronome, releaseMetronomeCard, setMetronome, setMetronomeForTune, toggleMetronome,
} from '@/services/metronome.js';

export default {
    name: 'MetronomeButton',
    data: () => ({
        metronome,
        open: false,
        min: BPM_MIN,
        max: BPM_MAX,
        // Counts up to redraw the fields, so one that was typed out of range
        // shows the value that is really used.
        redraw: 0,
        icons: { metronome: mdiMetronome, minus: mdiMinus, play: mdiPlay, plus: mdiPlus, stop: mdiStop },
    }),
    computed: {
        meters() {
            const { meter } = this.metronome;
            return METERS.includes(meter) ? METERS : [meter, ...METERS];
        },
        hint() {
            const { playing, bpm, nowBpm, meter } = this.metronome;
            const notes = `${beatName(parseMeter(meter))}s a minute`;
            return playing && nowBpm !== bpm ? `Now ${nowBpm} ${notes}` : notes;
        },
        rampFields() {
            const bars = parseMeter(this.metronome.meter).beats.length > 1 ? 'bars' : 'ticks';
            return [
                { name: 'step', label: 'Faster by', min: 1, max: RAMP_STEP_MAX },
                { name: 'bars', label: `Every (${bars})`, min: 1, max: RAMP_BARS_MAX },
                { name: 'max', label: 'Up to', min: BPM_MIN, max: BPM_MAX },
            ];
        },
        rampHint() {
            const { bpm, ramp } = this.metronome;
            return ramp.max > bpm ? `Starts at ${bpm}, stays at ${ramp.max}` : `“Up to” must be above ${bpm}`;
        },
    },
    watch: {
        open(open) { if (!open) releaseMetronomeCard(); },
        'metronome.playing'() { this.flash(); },
    },
    created() { eventBus.$on('showMetronome', this.showForTune); },
    beforeDestroy() {
        eventBus.$off('showMetronome', this.showForTune);
        cancelAnimationFrame(this._frame);
    },
    methods: {
        // Straight to the style, past Vue: this runs on every frame.
        flash() {
            cancelAnimationFrame(this._frame);
            this.$el.style.setProperty('--beat', beatLight().toFixed(2));
            if (this.metronome.playing) this._frame = requestAnimationFrame(() => this.flash());
        },
        toggle() { return toggleMetronome(); },
        setBpm(bpm) { setMetronome({ bpm }); },
        setMeter(meter) { setMetronome({ meter }); },
        setRampOn(on) {
            const { bpm, ramp } = this.metronome;
            // Switched on, it always has somewhere to go.
            setMetronome({ ramp: { on: !!on, max: ramp.max > bpm ? ramp.max : bpm + 40 } });
        },
        setRamp(name, value) {
            setMetronome({ ramp: { [name]: value } });
            this.redraw++;
        },
        showForTune(tune) {
            setMetronomeForTune(tune);
            // After this click has finished, or the menu takes it for a click
            // outside itself and closes again.
            setTimeout(() => { this.open = true; });
        },
    },
};
</script>

<style scoped>
/* Drawn outside the icon, so that nothing moves when it starts. */
.metronomeButton--on {
    position: relative;
    border-radius: 50%;
    background: var(--ff-surface2, #e3eef4);
    box-shadow: 0 0 0 6px var(--ff-surface2, #e3eef4);
}
/* The beat: a soft disc behind the icon. --beat is set by flash(). */
.metronomeButton--on::before {
    content: '';
    position: absolute;
    inset: -6px;
    border-radius: 50%;
    background: currentColor;
    opacity: calc(var(--beat, 0) * 0.35);
    pointer-events: none;
}
.metronomeRow {
    display: flex;
    align-items: center;
    gap: 4px;
}
.metronomeBpm {
    min-width: 2.2em;
    text-align: center;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
}
.metronomeMeter {
    min-width: 0;
    margin-left: 8px;
    padding-top: 0;
}
.metronomeHint {
    text-align: center;
    font-size: 0.8rem;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}
</style>
