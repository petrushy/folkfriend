// Where the metronome clicks fall in a tune played from its score.
//
// Counted from the score's own bars, not from the first note: a pickup would
// put every click off the beat.
import { clickSound, parseMeter } from './metronome.mjs';

// At full volume. Under the piano, which peaks at about 0.4, so that the two together do not
// clip.
const CLICK_GAIN = 0.6;
const SAME = 0.005; // seconds: abcjs rounds its times

// `barStarts`: when each bar begins, in seconds, as played (repeats written
// out). `end`: when the music ends. `wholeNoteSeconds`: the tempo.
// Returns [{ seconds, accent }], empty for a meter with no regular bar.
export function tuneClicks(meterText, barStarts, end, wholeNoteSeconds) {
    const meter = parseMeter(meterText);
    if (!meter || !(wholeNoteSeconds > 0) || !barStarts.length) return [];
    const unit = wholeNoteSeconds / meter.unit;
    const beats = [];
    let units = 0;
    meter.beats.forEach((length, i) => {
        beats.push({ offset: units * unit, accent: i === 0 && meter.beats.length > 1 });
        units += length;
    });
    const full = units * unit;
    const bars = barStarts.map((from, i) => ({ from, to: i + 1 < barStarts.length ? barStarts[i + 1] : end }));

    const clicks = [];
    // Whole bars counted from `origin`, as far as they fall between from and to.
    const count = (origin, from, to) => {
        for (let bar = 0; origin + bar * full < to - SAME; bar++) {
            for (const { offset, accent } of beats) {
                const seconds = origin + bar * full + offset;
                if (seconds > from - SAME && seconds < to - SAME) clicks.push({ seconds: Math.max(0, seconds), accent });
            }
        }
    };
    for (let i = 0; i < bars.length; i++) {
        const { from } = bars[i];
        if (bars[i].to - from > full - SAME) { count(from, from, bars[i].to); continue; }
        // Short bars in a row are one stretch: the end of a part and the pickup
        // of its repeat make a whole bar. Otherwise they lead into the next
        // full bar, as a pickup does, or, at the end, follow the last one.
        while (i + 1 < bars.length && bars[i + 1].to - bars[i + 1].from < full - SAME) i++;
        const { to } = bars[i];
        const over = (to - from) % full;
        const whole = over < SAME || full - over < SAME;
        count(whole || i === bars.length - 1 && from > SAME ? from : from + over - full, from, to);
    }
    return clicks;
}

// Adds the clicks to a tune's finished sound. Part of the same sound, they
// cannot drift from it, and a loop repeats them with it.
export function mixClicks(audioBuffer, clicks, gain = 1) {
    if (!gain || !clicks.length) return;
    const sounds = { true: clickSound(true, audioBuffer.sampleRate), false: clickSound(false, audioBuffer.sampleRate) };
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
        const data = audioBuffer.getChannelData(channel);
        for (const { seconds, accent } of clicks) {
            const at = Math.round(seconds * audioBuffer.sampleRate);
            const sound = sounds[accent];
            for (let i = 0; i < sound.length && at + i < data.length; i++) data[at + i] += sound[i] * CLICK_GAIN * gain;
        }
    }
}
