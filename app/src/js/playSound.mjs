// What Sound under a score is set to: how loud melody, chords and metronome are
// (percent), and whether a bar is counted in before the start. One setting for every
// tune and set. Pure; stored by services/playSound.js.

export const FULL_VOLUMES = Object.freeze({ melody: 100, chords: 100, metronome: 0 });

const percent = (value, usual) => {
    const number = typeof value === 'number' ? Math.round(value) : NaN;
    return number >= 0 && number <= 100 ? number : usual;
};

export function cleanPlaySound(saved) {
    const from = saved && typeof saved === 'object' ? saved : {};
    const clean = { countIn: from.countIn === true };
    for (const part of Object.keys(FULL_VOLUMES)) clean[part] = percent(from[part], FULL_VOLUMES[part]);
    return clean;
}

// The melody turned off to play over the chords would leave a tune without
// chords silent, with nothing on the page to say why. `scores` are what is about
// to be played, { hasChords, canClick } each: one tune, or those of a set.
export function wouldBeSilent(sound, scores) {
    return !sound.melody && scores.some(score => !(score.hasChords && sound.chords) && !(score.canClick && sound.metronome));
}
