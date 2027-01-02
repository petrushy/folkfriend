// The metronome's rules: meters, tempo, and the sound file it plays.
//
// The metronome is a FILE, not a timer. Every click is written at its exact
// sample and the file is played like any recording, so nothing the page does
// (rendering, a tune search, a throttled background tab) can move a click.
//
// Pure: no audio element, no DOM. services/metronome.js plays the result.

import { wavHeader } from './wav.mjs';

export const BPM_MIN = 30;
export const BPM_MAX = 300;
export const RAMP_STEP_MAX = 50;
export const RAMP_BARS_MAX = 64;
export const DEFAULT_SETTINGS = {
    meter: '4/4',
    bpm: 60,
    // Speeding up: `step` faster after every `bars` bars, from bpm up to `max`.
    ramp: { on: false, step: 2, bars: 16, max: 100 },
};

// 8-bit samples at a low rate: clicks are below 2 kHz and silence is exact, and
// it makes an hour 40 MB.
export const SAMPLE_RATE = 11025;
const SILENCE = 128;

// The file is this long and then starts again, which on iOS leaves a gap of
// over a second (Chrome: about 10 ms). So it must happen very rarely.
export const FILE_SECONDS = 3600;

// The stretch that is rendered, then repeated to fill the file. Each repeat is
// up to half a sample off, so few repeats keep an hour within 3 ms.
const BLOCK_SECONDS = 60;

// Silence before the first click, so that the start of playback, or the loop,
// cannot clip it.
const LEAD_SECONDS = 0.05;

// The meters of the tune databases, leaving out the handful of one-off ones.
// A tune in another meter still works: the panel adds it to the list.
// 1/4 is the plain tick: every click the same.
export const METERS = ['1/4', '4/4', '2/2', '3/4', '2/4', '6/8', '9/8', '12/8', '3/2', '3/8',
    '5/4', '6/4', '5/8', '7/8', '2+2+3/16', '2+2+2+3/16', '2+2+3+2+2/16'];

const UNIT_NAMES = { 1: 'whole note', 2: 'half note', 4: 'quarter note', 8: 'eighth note', 16: 'sixteenth note' };

// { name, beats, beatUnits, unit }, or null for a meter with no regular bar
// ("none", or a tune that changes meter). `beats` are the lengths of the
// bar's beats in 1/unit notes; the tempo counts beats of `beatUnits`.
export function parseMeter(text) {
    let name = String(text || '').trim();
    if (name === 'C') name = '4/4';
    if (name === 'C|') name = '2/2';
    const match = /^(\d+(?:\+\d+)*)\/(1|2|4|8|16)$/.exec(name);
    if (!match) return null;
    const unit = Number(match[2]);
    const parts = match[1].split('+').map(Number);
    const total = parts.reduce((a, b) => a + b, 0);
    if (parts.some(p => p < 1) || total > 32) return null;
    let beats = parts;
    if (parts.length === 1) {
        // 6/8, 9/8 and 12/8 are felt in dotted quarters. Any other single
        // number clicks every note: how 7/8 divides is not ours to guess.
        const compound = unit === 8 && total > 3 && total % 3 === 0;
        beats = compound ? Array(total / 3).fill(3) : Array(total).fill(1);
    }
    return { name, beats, beatUnits: Math.min(...beats), unit };
}

// What the tempo counts, e.g. "dotted quarter note".
export function beatName(meter) {
    const { beatUnits, unit } = meter;
    if (beatUnits === 3) return `dotted ${UNIT_NAMES[unit / 2]}`;
    return UNIT_NAMES[unit / beatUnits] || 'beat';
}

export function clampBpm(value) {
    const n = Math.round(Number(value));
    if (value === null || value === '' || !Number.isFinite(n)) return null;
    return Math.min(BPM_MAX, Math.max(BPM_MIN, n));
}

// The tempo at which one bar lasts `msPerMeasure`, or null.
export function bpmForBar(meter, msPerMeasure) {
    if (!meter || !(msPerMeasure > 0)) return null;
    const beatsInBar = meter.beats.reduce((a, b) => a + b, 0) / meter.beatUnits;
    return clampBpm(beatsInBar * 60000 / msPerMeasure);
}

// Anything missing or unusable falls back, so a damaged saved value cannot
// leave the metronome without a tempo.
export function cleanSettings(saved, fallback = DEFAULT_SETTINGS) {
    const meter = parseMeter(saved && saved.meter);
    return {
        meter: meter ? meter.name : fallback.meter,
        bpm: clampBpm(saved && saved.bpm) || fallback.bpm,
        ramp: cleanRamp(saved && saved.ramp, fallback.ramp),
    };
}

function cleanRamp(ramp, fallback) {
    const { on, step, bars, max } = ramp || {};
    const whole = (value, top) => Math.min(top, Math.max(0, Math.round(Number(value)) || 0));
    return {
        on: typeof on === 'boolean' ? on : fallback.on,
        step: whole(step, RAMP_STEP_MAX) || fallback.step,
        bars: whole(bars, RAMP_BARS_MAX) || fallback.bars,
        max: clampBpm(max) || fallback.max,
    };
}

// Every tempo played, in order; the last one is kept. One tempo when not
// speeding up, or when the top is not above the start.
export function tempos({ bpm, ramp }) {
    const list = [bpm];
    while (ramp.on && list[list.length - 1] < ramp.max) {
        list.push(Math.min(ramp.max, list[list.length - 1] + ramp.step));
    }
    return list;
}

// Where each click of `bars` bars falls, in samples. Each is rounded from its
// exact time, never added to the one before, so rounding cannot accumulate.
export function clickTimes(meter, bpm, bars, sampleRate = SAMPLE_RATE) {
    const samplesPerUnit = sampleRate * 60 / bpm / meter.beatUnits;
    const clicks = [];
    let units = 0;
    for (let bar = 0; bar < bars; bar++) {
        meter.beats.forEach((length, i) => {
            clicks.push({ sample: Math.round(units * samplesPerUnit), accent: i === 0 && meter.beats.length > 1 });
            units += length;
        });
    }
    return { clicks, totalSamples: Math.round(units * samplesPerUnit) };
}

// A short, woody tick: a fast onset to play to, gone within 40 ms.
export function clickSound(accent, sampleRate) {
    const out = new Float64Array(Math.round(0.04 * sampleRate));
    const frequency = accent ? 1600 : 1100;
    const peak = accent ? 0.75 : 0.45;
    for (let i = 0; i < out.length; i++) {
        const t = i / sampleRate;
        const onset = Math.min(1, t / 0.0005);
        const tail = Math.min(1, (out.length - 1 - i) / (0.005 * sampleRate));
        out[i] = peak * onset * tail * Math.exp(-t / 0.008) * Math.sin(2 * Math.PI * frequency * t);
    }
    return out;
}

function renderClick(accent, sampleRate) {
    return Uint8Array.from(clickSound(accent, sampleRate), wave => SILENCE + Math.round(wave * 127));
}

// Whole bars, ready to be followed by more: at every tempo the last click, its
// lead included, is over before the block ends.
export function renderBars(meter, bpm, bars, sampleRate = SAMPLE_RATE) {
    const { clicks, totalSamples } = clickTimes(meter, bpm, bars, sampleRate);
    const lead = Math.round(LEAD_SECONDS * sampleRate);
    const sounds = { true: renderClick(true, sampleRate), false: renderClick(false, sampleRate) };
    const block = new Uint8Array(totalSamples).fill(SILENCE);
    for (const { sample, accent } of clicks) {
        block.set(sounds[accent], sample + lead);
    }
    return block;
}

// At least `seconds` at one tempo: a block, and how often to repeat it.
function steady(meter, bpm, seconds) {
    const oneBar = clickTimes(meter, bpm, 1).totalSamples;
    const block = renderBars(meter, bpm, Math.ceil(Math.min(seconds, BLOCK_SECONDS) * SAMPLE_RATE / oneBar));
    return Array(Math.ceil(seconds * SAMPLE_RATE / block.length)).fill(block);
}

// The sound file to play, starting at tempo number `index` of tempos().
//
//   wav       the file
//   sections  [{ at, bpm }], the second each tempo starts at
//   next      the index of the file to play when this one ends, or null for
//             one to loop: the last tempo, which goes on until stopped
//
// Speeding up slowly can take hours, far too much for one file. So a file
// holds about FILE_SECONDS and ends where the tempo changes anyway. The one
// that reaches the last tempo goes on with it, so that arriving is seamless.
export function metronomeFile(settings, index = 0) {
    const meter = parseMeter(settings.meter);
    const list = tempos(settings);
    const last = list.length - 1;
    const sections = [];
    let blocks = [];
    let samples = 0;
    let next = null;
    for (let i = Math.min(index, last); i <= last; i++) {
        const seconds = samples / SAMPLE_RATE;
        if (sections.length && seconds >= FILE_SECONDS) { next = i; break; }
        sections.push({ at: seconds, bpm: list[i] });
        const added = i === last
            ? steady(meter, list[i], FILE_SECONDS - seconds)
            : [renderBars(meter, list[i], settings.ramp.bars)];
        blocks = blocks.concat(added);
        samples += added.reduce((n, block) => n + block.length, 0);
        if (i === last && sections.length > 1) next = last;
    }
    const wav = new Blob([wavHeader(samples, SAMPLE_RATE, 1), ...blocks], { type: 'audio/wav' });
    return { wav, sections, next };
}

export function bpmAt(sections, seconds) {
    return sections.filter(s => s.at <= Math.max(0, seconds)).pop().bpm;
}

// The click last heard at `seconds` into a file: { ago, accent }, `ago` in
// seconds, or null before the first one.
export function lastClick(meter, sections, seconds) {
    const time = seconds - LEAD_SECONDS;
    if (time < 0) return null;
    const { at, bpm } = sections.filter(s => s.at <= time).pop();
    const unit = 60 / bpm / meter.beatUnits;
    let ago = (time - at) % (meter.beats.reduce((a, b) => a + b, 0) * unit);
    let beat = 0;
    while (beat < meter.beats.length - 1 && ago >= meter.beats[beat] * unit) ago -= meter.beats[beat++] * unit;
    return { ago, accent: beat === 0 && meter.beats.length > 1 };
}
