// Tune-type, key, source and chord filters for the Favourites list.
//
// All come straight off the stored setting (`dance`, `mode`, `dataset`,
// `abc`), so a favourite
// carries them even when the tune index is not loaded. Pure, so the rules can
// be tested without a Vue runtime.
//
// The combination rule differs from tags on purpose. Tags are AND, because a
// favourite can carry several and "has both" is the useful question. A setting
// has exactly ONE type and ONE key, so AND within either would filter to
// nothing the moment a second chip is chosen — "Reel" + "Jig" means "reels or
// jigs". Across the two it is AND again: "Jig" + "D major" is D major jigs.

import { datasetDisplayName, datasetForTuneID } from './source.mjs';
import { hasChords } from './chordVersion.mjs';

const TONIC_ORDER = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const MODE_ORDER = ['major', 'minor', 'dorian', 'mixolydian', 'lydian', 'phrygian', 'locrian', 'aeolian', 'ionian'];

export function tuneTypeOf(item) {
    const setting = item && item.result && item.result.setting;
    const dance = setting && typeof setting.dance === 'string' ? setting.dance.trim() : '';
    return dance || null;
}

export function tuneKeyOf(item) {
    const setting = item && item.result && item.result.setting;
    const mode = setting && typeof setting.mode === 'string' ? setting.mode.trim() : '';
    return mode || null;
}

// The dataset the tune came from. Favourites saved before tunes were labelled
// are placed by their tune id; one with neither has no source to filter on.
export function tuneSourceOf(item) {
    const setting = item && item.result && item.result.setting;
    if (!setting || (!setting.dataset && !setting.tune_id)) return null;
    return datasetForTuneID(setting.tune_id, setting.dataset);
}

// The same test as the chord symbol on the Tune page.
export function tuneHasChords(item) {
    const setting = item && item.result && item.result.setting;
    return hasChords(setting && setting.abc);
}

// 'Dmajor' -> { tonic: 'D', mode: 'major' }; 'F#minor' -> { tonic: 'F#', ... }.
// Anything unrecognised is kept whole as the tonic, so it still gets a chip.
export function parseKey(key) {
    const m = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(key || '');
    if (!m) return { tonic: key || '', mode: '' };
    const accidental = m[2] === '♯' ? '#' : m[2] === '♭' ? 'b' : m[2];
    return { tonic: m[1].toUpperCase() + accidental, mode: m[3].trim().toLowerCase() };
}

export function keyLabel(key) {
    const { tonic, mode } = parseKey(key);
    const shown = tonic.replace('#', '♯').replace(/^([A-G])b$/, '$1♭');
    return mode ? `${shown} ${mode}` : shown;
}

export function typeLabel(type) {
    return type ? type.charAt(0).toUpperCase() + type.slice(1) : '';
}

// Musical order rather than alphabetical: C, C♯, D♭... then by mode, major first.
export function compareKeys(a, b) {
    const pa = parseKey(a);
    const pb = parseKey(b);
    const letter = t => TONIC_ORDER.indexOf(t.charAt(0));
    const shift = t => (t.endsWith('b') ? -1 : t.endsWith('#') ? 1 : 0);
    const byLetter = letter(pa.tonic) - letter(pb.tonic);
    if (byLetter) return byLetter;
    const byShift = shift(pa.tonic) - shift(pb.tonic);
    if (byShift) return byShift;
    const mi = m => { const i = MODE_ORDER.indexOf(m); return i < 0 ? MODE_ORDER.length : i; };
    return (mi(pa.mode) - mi(pb.mode)) || pa.mode.localeCompare(pb.mode);
}

// [{ value, label, count }] for every value present, so no chip ever filters
// to nothing. Types are ordered by how many favourites they cover; keys in
// musical order, since a list of keys is scanned by name, not by size.
export function facetOptions(items, getValue, { label, compare } = {}) {
    const counts = new Map();
    for (const item of items) {
        const value = getValue(item);
        if (!value) continue;
        counts.set(value, (counts.get(value) || 0) + 1);
    }
    const options = [...counts.entries()].map(([value, count]) => ({
        value,
        label: label ? label(value) : value,
        count,
    }));
    options.sort(compare
        ? (a, b) => compare(a.value, b.value)
        : (a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return options;
}

export function typeOptions(items) {
    return facetOptions(items, tuneTypeOf, { label: typeLabel });
}

export function keyOptions(items) {
    return facetOptions(items, tuneKeyOf, { label: keyLabel, compare: compareKeys });
}

export function sourceOptions(items) {
    return facetOptions(items, tuneSourceOf, { label: id => datasetDisplayName(id) });
}

// OR within a facet, AND across facets; an empty selection does not filter.
export function matchesFacets(item, activeTypes, activeKeys, activeSources, chordsOnly = false) {
    if (activeTypes && activeTypes.length > 0 && !activeTypes.includes(tuneTypeOf(item))) return false;
    if (activeKeys && activeKeys.length > 0 && !activeKeys.includes(tuneKeyOf(item))) return false;
    if (activeSources && activeSources.length > 0 && !activeSources.includes(tuneSourceOf(item))) return false;
    if (chordsOnly && !tuneHasChords(item)) return false;
    return true;
}

// Options for a facet counted over the CURRENT view: `items` is what the other
// filters leave (everything but this facet's own selection, so ticking Jigs
// does not zero out Reels and make OR-ing impossible). Values with no match
// are dropped, except a selected one, which stays so it can be unticked.
export function scopedOptions(items, optionsFor, active, allItems) {
    const options = optionsFor(items);
    const have = new Set(options.map(o => o.value));
    for (const o of optionsFor(allItems)) {
        if ((active || []).includes(o.value) && !have.has(o.value)) options.push({ ...o, count: 0 });
    }
    return options;
}

// Stable pseudo-random key for an item under a seed, so a shuffle holds still
// while the list re-renders (typing in the name filter) and changes only when
// the seed does. mulberry32 over a string hash of id + seed.
export function shuffleKey(id, seed) {
    let h = 2166136261 ^ seed;
    for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    h = Math.imul(h ^ (h >>> 15), h | 1);
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
}
