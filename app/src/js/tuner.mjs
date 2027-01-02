// The tuner's rules: instruments, what each string should be, and turning a
// stream of pitch readings into a steady display. js/pitchDetector.mjs does the
// measuring. Pure: no audio, no DOM.

export const A4_DEFAULT = 440;
export const A4_MIN = 415;
export const A4_MAX = 466;

// Strings as MIDI notes, low to high. `bowed` ones can be tuned in pure fifths
// (the bass: pure fourths), as players do by ear; frets are equal tempered.
export const INSTRUMENTS = [
    { id: 'chromatic', name: 'Any instrument (all notes)', strings: [] },
    { id: 'violin', name: 'Violin / fiddle', strings: [55, 62, 69, 76], bowed: true },
    { id: 'viola', name: 'Viola', strings: [48, 55, 62, 69], bowed: true },
    { id: 'cello', name: 'Cello', strings: [36, 43, 50, 57], bowed: true },
    { id: 'bass', name: 'Double bass', strings: [28, 33, 38, 43], bowed: true },
    { id: 'nyckelharpa', name: 'Nyckelharpa (C G C A)', strings: [48, 55, 60, 69], bowed: true },
    { id: 'mandolin', name: 'Mandolin', strings: [55, 62, 69, 76] },
    { id: 'bouzouki', name: 'Bouzouki (G D A D)', strings: [43, 50, 57, 62] },
    { id: 'banjo', name: 'Tenor banjo (G D A E)', strings: [43, 50, 57, 64] },
    { id: 'guitar', name: 'Guitar', strings: [40, 45, 50, 55, 59, 64] },
    { id: 'dadgad', name: 'Guitar (D A D G A D)', strings: [38, 45, 50, 55, 57, 62] },
];

// The tones offered when there are no strings: the octave from middle C.
const CHROMATIC_TONES = Array.from({ length: 12 }, (_, i) => 60 + i);

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];

export function noteName(midi) {
    return { name: NAMES[((midi % 12) + 12) % 12], octave: Math.floor(midi / 12) - 1 };
}

export const instrumentById = id => INSTRUMENTS.find(i => i.id === id) || INSTRUMENTS[0];

export function cleanTunerSettings(saved) {
    const { instrument, pure, a4 } = saved || {};
    const hz = Math.round(Number(a4));
    return {
        instrument: instrumentById(instrument).id,
        pure: pure !== false,
        a4: hz >= A4_MIN && hz <= A4_MAX ? hz : A4_DEFAULT,
    };
}

// Equal temperament, from A.
export const equalFrequency = (midi, a4) => a4 * 2 ** ((midi - 69) / 12);

// The note reached from A in pure fifths (3:2) and octaves. Going down gives
// every string of the violin family, and its high E is one fifth up.
export function pureFrequency(midi, a4) {
    for (const fifths of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
        const octaves = (midi - 69 - 7 * fifths) / 12;
        if (Number.isInteger(octaves)) return a4 * 1.5 ** fifths * 2 ** octaves;
    }
    return equalFrequency(midi, a4);
}

// [{ midi, name, octave, frequency }]: the strings, or the tones of a
// chromatic octave.
export function targets({ instrument, pure, a4 }) {
    const { strings, bowed } = instrumentById(instrument);
    const tune = bowed && pure ? pureFrequency : equalFrequency;
    return (strings.length ? strings : CHROMATIC_TONES)
        .map(midi => ({ midi, ...noteName(midi), frequency: tune(midi, a4) }));
}

export const centsBetween = (frequency, reference) => 1200 * Math.log2(frequency / reference);

// A target is only left for one that is this much nearer, so a note halfway
// between two does not flicker.
const TARGET_HOLD_CENTS = 15;

// What the player is tuning to: the nearest string, or without strings the
// nearest note. `previous` is the last answer.
export function nearestTarget(settings, frequency, previous = null) {
    const { strings } = instrumentById(settings.instrument);
    let choices;
    if (strings.length) {
        choices = targets(settings);
    } else {
        const midi = Math.round(69 + centsBetween(frequency, settings.a4) / 100);
        choices = [midi, previous && previous.midi].filter(Number.isInteger)
            .map(m => ({ midi: m, ...noteName(m), frequency: equalFrequency(m, settings.a4) }));
    }
    const off = target => Math.abs(centsBetween(frequency, target.frequency));
    const best = choices.reduce((a, b) => (off(b) < off(a) ? b : a));
    const held = previous && choices.find(c => c.midi === previous.midi);
    return held && off(held) < off(best) + TARGET_HOLD_CENTS ? held : best;
}

// ---- a steady reading ------------------------------------------------------

// A note must sound clean to be taken up, and may be rougher once it is.
const CLEAR_TO_START = 0.85;
const CLEAR_TO_CONTINUE = 0.75;
// Another note is believed after this many readings in a row that agree. One
// stray reading, an octave off or from a knock, never reaches the display.
const AGREEING = 3;
const SAME_NOTE_CENTS = 80;
const AGREE_CENTS = 40;
const MEDIAN_OF = 5;
// A pause this short is the bow turning; longer, and the note starts afresh.
const GAP_SECONDS = 0.25;
// How long the last note stays on show, dimmed, after it stopped.
export const HOLD_SECONDS = 4;

const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];

// The 1 euro filter (Casiez, Roussel & Vogel, CHI 2012, doi 10.1145/2207676.2208639): heavy damping while the
// pitch rests, light while it moves, so the needle is calm without lagging
// behind a peg being turned. Works in cents.
const REST_CUTOFF_HZ = 0.6;
const CUTOFF_PER_SPEED = 0.04; // Hz, for each cent per second
const SPEED_CUTOFF_HZ = 1;

class OneEuro {
    constructor(value) { this.value = value; this.raw = value; this.speed = 0; }
    next(raw, seconds) {
        const share = hz => 1 / (1 + 1 / (2 * Math.PI * hz * seconds));
        this.speed += share(SPEED_CUTOFF_HZ) * ((raw - this.raw) / seconds - this.speed);
        this.raw = raw;
        this.value += share(REST_CUTOFF_HZ + CUTOFF_PER_SPEED * Math.abs(this.speed)) * (raw - this.value);
        return this.value;
    }
}

// Cents are counted from a fixed 440 Hz here; what they mean for a string is
// nearestTarget's business.
const REFERENCE = 440;

export class PitchTracker {
    constructor() { this.reset(); }

    reset() {
        this._filter = null;
        this._recent = [];
        this._candidate = [];
        this._heardAt = -Infinity;
        this._at = null;
    }

    // `found` is what PitchDetector.detect() returned, `at` the time in the
    // sound, in seconds. Returns { frequency, sounding }, or null for nothing.
    push(found, at) {
        const following = this._filter !== null && at - this._heardAt <= GAP_SECONDS;
        const cents = found && found.clarity >= (following ? CLEAR_TO_CONTINUE : CLEAR_TO_START)
            ? centsBetween(found.frequency, REFERENCE) : null;
        if (cents === null) {
            this._candidate = [];
        } else if (following && Math.abs(cents - this._recent[this._recent.length - 1]) < SAME_NOTE_CENTS) {
            this._candidate = [];
            this._recent = [...this._recent, cents].slice(-MEDIAN_OF);
            this._filter.next(median(this._recent), Math.max(0.001, at - this._at));
            this._heardAt = this._at = at;
        } else {
            const last = this._candidate[this._candidate.length - 1];
            if (last !== undefined && Math.abs(cents - last) > AGREE_CENTS) this._candidate = [];
            this._candidate.push(cents);
            if (this._candidate.length >= AGREEING) {
                this._recent = this._candidate;
                this._candidate = [];
                this._filter = new OneEuro(median(this._recent));
                this._heardAt = this._at = at;
            }
        }
        if (this._filter && at - this._heardAt > HOLD_SECONDS) this.reset();
        if (!this._filter) return null;
        return {
            frequency: REFERENCE * 2 ** (this._filter.value / 1200),
            sounding: at - this._heardAt <= GAP_SECONDS,
        };
    }
}

// In tune within 3 cents, and until it is 5 off: at the edge the mark must not
// blink. Between two notes a difference of 3 is hardly heard.
const IN_TUNE_CENTS = 3;
const OUT_OF_TUNE_CENTS = 5;
// A shown number changes only when the pitch is this far from it.
const NUMBER_HOLD_CENTS = 0.7;

// What the page shows for a tracked pitch. `previous` is the last result;
// it is returned again when nothing visible changed, except `exactCents`,
// which the needle takes.
export function display(settings, tracked, previous = null) {
    if (!tracked) return null;
    const target = nearestTarget(settings, tracked.frequency, previous && previous.target);
    const exactCents = centsBetween(tracked.frequency, target.frequency);
    const same = previous && previous.target.midi === target.midi ? previous : null;
    const cents = same && Math.abs(exactCents - same.cents) < NUMBER_HOLD_CENTS ? same.cents : Math.round(exactCents);
    const inTune = Math.abs(exactCents) <= (same && same.inTune ? OUT_OF_TUNE_CENTS : IN_TUNE_CENTS);
    return { target, exactCents, cents, inTune, sounding: tracked.sounding, heard: noteName(Math.round(69 + centsBetween(tracked.frequency, settings.a4) / 100)) };
}

// ---- the reference tone ----------------------------------------------------

// Strengths of the overtones, the first being the note itself. A phone's
// speaker gives nothing below about 300 Hz, so a low string is heard through
// its overtones, and it gets more of them.
export function toneOvertones(frequency) {
    const count = Math.max(4, Math.min(24, Math.floor(2000 / frequency)));
    return Array.from({ length: count }, (_, i) => 1 / (i + 1));
}
