// Where a stretch of a recording first has sound, or null when the recording
// was muted throughout (or left only a moment of it). `to: null` is a mute
// that is still on.
const MIN_SOUND_SECONDS = 2;

export function firstSound(from, to, mutedRanges) {
    let at = from;
    for (const range of [...(mutedRanges || [])].sort((a, b) => a.from - b.from)) {
        const end = range.to == null ? Infinity : range.to;
        if (end <= at) continue;
        if (range.from - at >= MIN_SOUND_SECONDS || range.from >= to) break;
        at = end;
    }
    return at === from || to - at >= MIN_SOUND_SECONDS ? at : null;
}

// Whether a tune of a session has sound to play: `ranges` ({ from, to }) is what
// is stored. The one rule for every ▶, on the session page and in Favourites.
export function hasSound(tune, ranges, mutedRanges) {
    const start = tune.audioStartSeconds;
    if (typeof start !== 'number') return false;
    const end = Math.max(start, tune.audioEndSeconds || 0);
    const stored = at => ranges.some(range => at >= range.from && at < range.to);
    const sound = firstSound(start, end, mutedRanges);
    return (stored(start) || (sound !== null && stored(sound + 0.5))) &&
        firstSound(tune.audioAnchorSeconds ?? start, end, mutedRanges) !== null;
}

// The same for a session's manifest. A piece ends within a hair of the next.
export function hasSoundIn(manifest, tune) {
    return hasSound(tune, manifest.segments.map(s => ({
        from: s.startSeconds, to: s.startSeconds + s.durationSeconds + 0.25,
    })), manifest.mutedRanges);
}

// ---- removing the silence ---------------------------------------------------
//
// A muted stretch can be deleted from a finished recording, whole stored pieces
// at a time. The recording's own clock is left alone, since the tune list, the
// Dropbox copy and other devices all count on it: what is deleted becomes a
// hole. Only what the player SHOWS is closed up, by the functions below.

// A mute is stamped by the page and ends a hair before the piece does.
const SLACK_SECONDS = 0.5;

const endOf = piece => piece.startSeconds + piece.durationSeconds;

function isMuted(piece, mutedRanges) {
    const muted = (mutedRanges || []).reduce((sum, range) => sum + Math.max(0,
        Math.min(endOf(piece), range.to == null ? Infinity : range.to) - Math.max(piece.startSeconds, range.from)), 0);
    return piece.durationSeconds - muted <= SLACK_SECONDS;
}

// The pieces that can go. None while recording, from another device's copy, or
// when nothing would be left.
export function removablePieces(manifest) {
    if (!manifest || manifest.cloudSchema || !manifest.finalizedAt) return [];
    const pieces = manifest.segments.filter(s => isMuted(s, manifest.mutedRanges));
    return pieces.length < manifest.segments.length ? pieces : [];
}

// The deleted silence, contiguous pieces as one.
export function removedSilence(manifest) {
    const cuts = [];
    const pieces = ((manifest && manifest.pruned) || []).filter(p => isMuted(p, manifest.mutedRanges));
    for (const piece of pieces.sort((a, b) => a.startSeconds - b.startSeconds)) {
        const last = cuts[cuts.length - 1];
        if (last && piece.startSeconds - last.to <= 0.25) last.to = Math.max(last.to, endOf(piece));
        else cuts.push({ from: piece.startSeconds, to: endOf(piece) });
    }
    return cuts;
}

// A moment of the recording as shown, and back. At a cut, back is after it.
export function toShown(seconds, cuts) {
    return seconds - cuts.reduce((sum, c) => sum + Math.max(0, Math.min(seconds, c.to) - c.from), 0);
}

export function fromShown(shown, cuts) {
    let seconds = shown;
    for (const cut of cuts) if (seconds >= cut.from) seconds += cut.to - cut.from;
    return seconds;
}
