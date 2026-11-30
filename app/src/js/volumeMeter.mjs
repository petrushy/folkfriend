// The microphone level meter's scale. Pure, so it can be tested without Vue.
//
// The meter is on a dB scale, and its job at the bottom end is to answer "is
// anything coming in at all". The first version spread -50..-5 dBFS over the
// LEDs and rounded, so the first LED needed about -47 dBFS. A phone at the far
// end of a table, or a quiet room, sits below that and showed nothing, which
// looked exactly like a dead microphone. So:
//
// - The floor is -65 dBFS: a working microphone's room noise lights LED 1.
// - Any level at or above the floor lights at least one LED. Rounding meant a
//   level had to be halfway up the first step before anything showed.
// - Below the floor but above digital silence, LED 1 is drawn FAINT. That is
//   the difference between "very quiet" and "nothing arriving", which an
//   unlit meter cannot show.
//
// Colours are chosen by LED so they stay close to where they were on the old
// scale: green to -27.5 dBFS, amber to -12.5, red above. None of it is about
// clipping, which the separate peak reading reports.

export const LED_COUNT = 8;
export const DB_FLOOR = -65;
export const DB_CEIL = -5;

// Below this the capture is delivering digital silence (exact or near-exact
// zeroes), not a quiet room. Same threshold as mic.js's SILENT_RMS.
export const SILENT_RMS = 1e-6;

const STEP_DB = (DB_CEIL - DB_FLOOR) / LED_COUNT;

// rms: linear amplitude, 0..1. Returns { lit, faint }: how many LEDs are lit,
// and whether LED 1 is shown faint (signal present but below the floor).
export function meterReading(rms) {
    if (!(rms > SILENT_RMS)) return { lit: 0, faint: false };
    const db = 20 * Math.log10(rms);
    if (db < DB_FLOOR) return { lit: 0, faint: true };
    const lit = 1 + Math.floor((db - DB_FLOOR) / STEP_DB);
    return { lit: Math.min(LED_COUNT, lit), faint: false };
}

// The colour band of LED i (1-based).
export function ledBand(i) {
    if (i <= 5) return 'low';
    if (i <= 7) return 'mid';
    return 'high';
}
