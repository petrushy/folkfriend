<template>
    <div class="volume-meter-wrap">
        <span v-if="label" class="volume-meter-label caption text--secondary">Mic</span>
        <div class="volume-meter" role="img" :aria-label="ariaLabel">
            <div
                v-for="i in 8"
                :key="i"
                class="led"
                :class="ledClass(i)"
            />
        </div>
        <!-- Separate from the LEDs on purpose. The bar is an RMS average of
             the last second, which cannot show clipping at all: a signal
             hitting full scale on every peak sits well down on RMS and lights
             the same LEDs as a comfortable one. This reads the PEAK, which is
             the only thing that can say the input has run out of headroom. -->
        <span v-if="clipping" class="volume-meter-clip caption" role="status">CLIP</span>
    </div>
</template>

<script>
import micService from '@/services/mic.js';
import { meterReading, ledBand } from '@/js/volumeMeter.mjs';

// LED meter polled at ~1s. The RMS is mapped to LEDs on a dB scale; the scale,
// and why its floor is where it is, is in js/volumeMeter.mjs.

// Peak amplitude at which the input is at or within a hair of full scale.
// -0.1 dBFS: below this a sample is simply loud, at it the converter has
// nothing left and the waveform is being flattened.
const CLIP_PEAK = 0.988;
// How many polls a clip stays on screen. A clip is momentary and the meter
// only looks once a second, so without a hold it would flash and be gone
// before anyone glanced at the phone.
const CLIP_HOLD_TICKS = 4;

export default {
    name: 'VolumeMeter',
    props: {
        active: { type: Boolean, default: true },
        intervalMs: { type: Number, default: 800 },
        // Whether to say in words what this is a meter OF. It sits beside
        // transport buttons and a detection LED that mean entirely different
        // things, and an unlabelled bar of lights next to them reads as a
        // confidence or quality indicator, which it is not: it is the level
        // arriving from the microphone and it gates nothing.
        label: { type: Boolean, default: true },
    },
    data() {
        return { ledCount: 0, faint: false, clipHold: 0 };
    },
    watch: {
        active(val) {
            if (val) this._start();
            else this._stop();
        },
    },
    computed: {
        ariaLabel() {
            const level = this.faint ? 'very quiet' : `${this.ledCount} of 8`;
            return `Microphone input level, ${level}` +
                (this.clipping ? ', clipping' : '');
        },
        clipping() { return this.clipHold > 0; },
    },
    created() {
        if (this.active) this._start();
    },
    beforeDestroy() {
        this._stop();
    },
    methods: {
        _start() {
            if (this._timer) return;
            // Discard whatever was accumulated before the meter mounted so the
            // first reading reflects only audio captured while we were active.
            micService.getRmsLevel();
            if (micService.getPeakLevel) micService.getPeakLevel();
            this._timer = setInterval(() => this._tick(), this.intervalMs);
        },
        _stop() {
            if (this._timer) {
                clearInterval(this._timer);
                this._timer = null;
            }
            this.ledCount = 0;
            this.faint = false;
            this.clipHold = 0;
        },
        _tick() {
            const rms = micService.getRmsLevel();
            // Read unconditionally, so the accumulator is cleared even on a
            // tick with no audio at all — otherwise one clip would be held in
            // the peak for ever and reported again the moment sound returned.
            const peak = micService.getPeakLevel ? micService.getPeakLevel() : 0;
            if (peak >= CLIP_PEAK) this.clipHold = CLIP_HOLD_TICKS;
            else if (this.clipHold > 0) this.clipHold--;
            const { lit, faint } = meterReading(rms);
            this.ledCount = lit;
            this.faint = faint;
        },
        ledClass(i) {
            if (i <= this.ledCount) return `led--${ledBand(i)}`;
            // Something is arriving, just below the bottom of the scale: show
            // that, so "quiet" does not look the same as "dead".
            if (i === 1 && this.faint) return 'led--faint';
            return 'led--off';
        },
    },
};
</script>

<style scoped>
.volume-meter-wrap {
    display: inline-flex;
    gap: 6px;
    align-items: center;
}
.volume-meter-label {
    line-height: 1;
}
.volume-meter-clip {
    line-height: 1;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #f44336;
}
.volume-meter {
    display: inline-flex;
    gap: 3px;
    align-items: center;
    height: 14px;
}
.led {
    width: 8px;
    height: 14px;
    border-radius: 2px;
    background: var(--ff-border, #e0e0e0);
    transition: background 250ms ease-out;
}
.led--off { background: var(--ff-border, #e0e0e0); }
.led--low { background: #4caf50; }
.led--faint { background: rgba(76, 175, 80, 0.35); }
.led--mid { background: #ffc107; }
.led--high { background: #f44336; }
</style>
