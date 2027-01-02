// The pitch of one steady note, to a fraction of a cent, for the tuner.
//
// Not the tune detector's pitch tracker (rust/src/feature): that one sorts
// sound into thirds of a semitone, and a tuner needs a hundred times finer.
//
// Two steps:
//  1. WHICH note: McLeod & Wyvill's normalised autocorrelation ("A smarter way
//     to find pitch", 2005). It compares the sound with itself, shifted. A
//     shift of one period matches, whichever overtones are strong, so the weak
//     fundamental a phone hears of a low string does no harm.
//  2. HOW HIGH exactly: the same match is then found many periods away. Being
//     a tenth of a sample off matters 30 times less over 30 periods than over
//     one, which is what makes high strings exact.
//
// References: docs/notes/other-features.md, "Tuner". Pure: no audio, no DOM.

// A bass's low E is 41 Hz; the top is far above any open string.
const LOWEST_HZ = 38;
const HIGHEST_HZ = 2500;
// Long enough for seven periods of the lowest string, short enough to follow
// a peg being turned.
const WINDOW_SECONDS = 0.17;
// Below this there is nothing worth measuring (-70 dB).
const QUIET_RMS = 3e-4;
// The first match this close to the best one is the period. Lower takes an
// overtone for the note, higher takes two periods for one.
const FIRST_PEAK = 0.93;
// Further periods are used while they still match this well.
const KEEP_MATCHING = 0.85;
// See isDoubleStop: power, relative to the strongest overtone.
const ABSENT = 0.004;
const PRESENT = 0.03;

// In-place radix-2 FFT of a fixed size.
function makeFft(size) {
    const cos = new Float64Array(size / 2);
    const sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
        cos[i] = Math.cos(2 * Math.PI * i / size);
        sin[i] = -Math.sin(2 * Math.PI * i / size);
    }
    return (re, im) => {
        for (let i = 1, j = 0; i < size; i++) {
            let bit = size >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                let t = re[i]; re[i] = re[j]; re[j] = t;
                t = im[i]; im[i] = im[j]; im[j] = t;
            }
        }
        for (let half = 1; half < size; half *= 2) {
            const stride = size / (2 * half);
            for (let start = 0; start < size; start += 2 * half) {
                for (let k = 0; k < half; k++) {
                    const a = start + k;
                    const b = a + half;
                    const c = cos[k * stride];
                    const s = sin[k * stride];
                    const x = re[b] * c - im[b] * s;
                    const y = re[b] * s + im[b] * c;
                    re[b] = re[a] - x;
                    im[b] = im[a] - y;
                    re[a] += x;
                    im[a] += y;
                }
            }
        }
    };
}

export class PitchDetector {
    constructor(sampleRate) {
        this.sampleRate = sampleRate;
        // How many samples detect() wants.
        this.size = 2 ** Math.round(Math.log2(WINDOW_SECONDS * sampleRate));
        this._fft = makeFft(2 * this.size);
        this._re = new Float64Array(2 * this.size);
        this._im = new Float64Array(2 * this.size);
        this._x = new Float64Array(this.size);
        this._match = new Float64Array(this.size / 2 + 1);
    }

    // { frequency, clarity }, or null for silence, noise, or several notes at
    // once. `clarity` is how well the sound repeats itself, up to 1.
    detect(samples) {
        const x = this._x;
        const n = this.size;
        let mean = 0;
        for (let i = 0; i < n; i++) mean += samples[i];
        mean /= n;
        let energy = 0;
        for (let i = 0; i < n; i++) {
            x[i] = samples[i] - mean;
            energy += x[i] * x[i];
        }
        if (!(Math.sqrt(energy / n) > QUIET_RMS)) return null;

        this._computeMatch(energy);
        const first = this._firstPeriod();
        if (!first) return null;
        const frequency = this.sampleRate / this._refine(first.lag);
        if (frequency < LOWEST_HZ || frequency > HIGHEST_HZ || this._isDoubleStop(frequency)) return null;
        return { frequency, clarity: first.value };
    }

    // _match[lag]: 1 where the sound shifted by `lag` is the same, 0 where it
    // is unrelated, -1 where it is upside down.
    _computeMatch(energy) {
        const { _re: re, _im: im, _x: x, _match: match, size: n } = this;
        re.fill(0);
        im.fill(0);
        re.set(x);
        this._fft(re, im);
        for (let i = 0; i < 2 * n; i++) {
            re[i] = re[i] * re[i] + im[i] * im[i];
            im[i] = 0;
        }
        // The spectrum is even, so forward and inverse differ only in scale.
        this._fft(re, im);
        let both = 2 * energy;
        for (let lag = 0; lag < match.length; lag++) {
            match[lag] = both > 0 ? 2 * (re[lag] / (2 * n)) / both : 0;
            both -= x[lag] * x[lag] + x[n - 1 - lag] * x[n - 1 - lag];
        }
    }

    // The top of the curve near a whole-number lag.
    _peak(lag) {
        const m = this._match;
        const before = m[lag - 1];
        const after = m[lag + 1];
        const bend = before - 2 * m[lag] + after;
        const shift = bend < 0 ? Math.max(-0.5, Math.min(0.5, (before - after) / (2 * bend))) : 0;
        return { lag: lag + shift, value: m[lag] - (before - after) * shift / 4 };
    }

    _firstPeriod() {
        const m = this._match;
        const end = Math.min(m.length - 2, Math.ceil(this.sampleRate / LOWEST_HZ) + 1);
        let lag = 1;
        while (lag <= end && m[lag] > 0) lag++;
        // The highest point of each stretch above zero.
        const peaks = [];
        let top = 0;
        for (; lag <= end; lag++) {
            if (m[lag] <= 0) {
                if (top) peaks.push(this._peak(top));
                top = 0;
            } else if (m[lag] > m[lag - 1] && m[lag] >= m[lag + 1] && (!top || m[lag] > m[top])) {
                top = lag;
            }
        }
        if (top) peaks.push(this._peak(top));
        const best = Math.max(0, ...peaks.map(p => p.value));
        return peaks.find(p => p.value >= FIRST_PEAK * best) || null;
    }

    // Doubles the distance for as long as the sound still matches there. Each
    // step is found from the one before, so it cannot land on a neighbour.
    _refine(period) {
        const m = this._match;
        let periods = 1;
        let lag = period;
        const needed = KEEP_MATCHING * m[Math.round(period)];
        while (2 * lag < m.length - 2) {
            const guess = 2 * lag;
            const reach = Math.max(2, Math.round(0.1 * period));
            let top = Math.round(guess);
            const to = Math.min(m.length - 2, Math.round(guess) + reach);
            for (let i = Math.round(guess) - reach; i <= to; i++) if (m[i] > m[top]) top = i;
            if (m[top] < needed) break;
            lag = this._peak(top).lag;
            periods *= 2;
        }
        return lag / periods;
    }

    // Two strings a fifth apart, as fiddlers tune, repeat together at a note an
    // octave below the lower one: D and A give a clean D that nobody plays.
    // Overtones 2, 4, 6 and 3, 6, 9 of that note are there and 1, 5, 7 are not.
    _isDoubleStop(frequency) {
        const power = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(k => this._power(k * frequency));
        const loudest = Math.max(...power);
        const has = k => power[k - 1] > PRESENT * loudest;
        const lacks = k => power[k - 1] < ABSENT * loudest;
        return lacks(1) && lacks(5) && lacks(7) && (has(2) || has(4) || has(8)) && (has(3) || has(9));
    }

    // The power at one frequency, through a Hann window.
    _power(frequency) {
        if (frequency >= this.sampleRate / 2) return 0;
        const { _x: x, size: n } = this;
        const step = 2 * Math.PI * frequency / this.sampleRate;
        const hann = 2 * Math.PI / n;
        // Rotating by a fixed angle costs no sine per sample.
        const [cs, sn, ch, sh] = [Math.cos(step), Math.sin(step), Math.cos(hann), Math.sin(hann)];
        let [c, s, wc, ws, re, im] = [1, 0, 1, 0, 0, 0];
        for (let i = 0; i < n; i++) {
            const v = x[i] * (1 - wc);
            re += v * c;
            im += v * s;
            let t = c * cs - s * sn; s = s * cs + c * sn; c = t;
            t = wc * ch - ws * sh; ws = ws * ch + wc * sh; wc = t;
        }
        return re * re + im * im;
    }
}
