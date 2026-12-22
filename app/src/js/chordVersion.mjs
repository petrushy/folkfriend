// "Prefer versions with chords" (Settings, userSettings.preferChords): for an
// accompanist, show a version of the tune that has chord symbols in place of
// the matched one — but only when the two are very similar.
//
// Similar in ABSOLUTE pitch, on purpose. A version of the same tune in another
// key has perfectly good chords that are all wrong for the session, and the
// stored contours are absolute, so it simply does not match.
//
// Only versions (settings) of the SAME tune are considered. Which tune was
// recognised is never changed by this.
import { matchSpans } from './scorePosition.mjs';

// Chords are double-quoted in ABC: "Am", "Gmaj7", "C#dim", "G/B". Other quoted
// strings are annotations ("tr", "^slide") and do not match.
const QUOTED = /"[^"]*"/g;
const CHORD = /^"\s*[A-G][b#]?(?:min|maj|dim|aug|sus|add|m)?\d*(?:sus\d?|dim)?(?:\/[A-G][b#]?)?\s*"$/;

// Quoted strings are taken in pairs first: in `"tr"A "^slide"` the notes
// between two annotations would otherwise read as the chord `"A "`.
export function chordCount(abc) {
    return (String(abc || '').match(QUOTED) || []).filter(q => CHORD.test(q)).length;
}

export function hasChords(abc) {
    return chordCount(abc) > 0;
}

// Fewer than this is not something to accompany from: part labels ("A", "B")
// look exactly like chords. 95 % of thesession's chorded settings have 10+.
export const MIN_CHORDS = 4;

// Measured on 1500 thesession pairs: different tunes of one type never scored
// above ~0.31; the same tune in the same mode has a median of 0.78, and in
// another mode (mostly another key) 0.13.
export const MIN_SIMILARITY = 0.6;

const CHUNK = 32; // quavers: four bars of a reel
const MIN_CHUNK = 16;

// How alike two versions are, 0..1. Phrase by phrase rather than end to end,
// so one written AABB and one written AB still compare as the same tune.
export function versionSimilarity(contour, other) {
    if (!contour || !other) return 0;
    const looped = other + other.slice(0, CHUNK * 2);
    let total = 0;
    let length = 0;
    for (let i = 0; i < contour.length; i += CHUNK) {
        const phrase = contour.slice(i, i + CHUNK);
        if (i > 0 && phrase.length < MIN_CHUNK) break;
        const [span] = matchSpans(phrase, looped, 1, { graded: true });
        total += (span ? span.score : 0) * phrase.length;
        length += phrase.length;
    }
    return length ? total / length : 0;
}

// The version to show in place of `chosen`: itself when it already has chords,
// or when no version with chords is similar enough.
export function preferChordedVersion(settings, chosen) {
    if (!chosen || chordCount(chosen.abc) >= MIN_CHORDS) return chosen;
    let best = chosen;
    let bestSimilarity = 0;
    for (const setting of settings || []) {
        if (chordCount(setting.abc) < MIN_CHORDS) continue;
        const similarity = versionSimilarity(chosen.contour, setting.contour);
        if (similarity >= MIN_SIMILARITY && similarity > bestSimilarity) {
            best = setting;
            bestSimilarity = similarity;
        }
    }
    return best;
}
