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
