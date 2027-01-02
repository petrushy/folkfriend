// Making tune sets out of a session's tune list. Pure: no Vue, no store.
//
// A session already falls into the sets it was played in — tunes back to back,
// separated by breaks — so the list is split into RUNS wherever the gap
// between one tune and the next is long enough to be a break, and wherever the
// tune type changes: a set is nearly always reels, or jigs, or polskor
// throughout. A run is only a suggestion: an unrecognised tune in the middle
// of a set leaves a gap just like a break does, and the user can always tick
// rows across runs instead.

// How long a gap between two tunes counts as a break between sets. Inside a
// set the next tune is recognised within a window or so of the last one ending
// (the gap measured below is about zero); a pub break is minutes. A tune the
// search does not know is also minutes, and will split a run — that is the
// cost of not guessing, and ticking across runs is the way round it.
export const SET_BREAK_SECONDS = 45;

// Some breaks are shorter than that, and two sets of reels then look like one
// long one. A run of more tunes than a set usually has is therefore split at
// its longest pause, provided there is one: gaps inside a set measured at most
// 14 s on the two tagged sessions, unless a tune was missed. With no such pause
// the music never stopped, and the run stays whole however long it is.
export const USUAL_SET_TUNES = 4;
export const SHORT_BREAK_SECONDS = 15;

// A row's identity for SELECTION, which has to survive a live re-cluster. The
// detection id carries the row's position in the list, so it changes whenever
// an earlier row is filtered or merged; the tune also changes on a
// correction. Where the row starts does neither: a merged row keeps its
// earliest start.
export function selectionKey(row) {
    return String(Math.round(Number(row.startSeconds) || 0));
}

// The gap, in seconds, between the end of `previous` and the start of `next`,
// counting time the session spent paused.
//
// startSeconds/endSeconds are the LISTENING clock, which stops while paused —
// and pausing through the break between sets is exactly what people do. The
// wall-clock stamps (startedAtMs/endedAtMs, the read time of the first and
// last matching window) see the pause. endSeconds is a window past the last
// read, so the wall-clock gap is measured read to read and the window taken
// off, which puts both on the same footing.
export function gapSeconds(previous, next, { windowSeconds = 10 } = {}) {
    const listening = Number(next.startSeconds) - Number(previous.endSeconds);
    if (typeof previous.endedAtMs === 'number' && typeof next.startedAtMs === 'number') {
        const wall = (next.startedAtMs - previous.endedAtMs) / 1000 - windowSeconds;
        return Math.max(listening, wall);
    }
    return listening;
}

// The tune types a source's own label can mean. The sources name the same type
// differently (waltz, vals, stilla vals), and folkwiki's field is free text that
// may hold two of them, so a label gives a LIST. One that names no type here
// ("visa", "låt", nothing at all) gives an empty list, which means "not known"
// and never splits a run.
//
// Polska, slängpolska, pols, springlek and polonäs count as one type: which of
// them a tune is filed under varies between sources, and even between
// transcriptions of one tune.
//
// In order: what one type matched is taken out before the next is tried, so
// that a slip jig is not also a jig. (No lookbehind: older iPhones refuse to
// load a file that has one.)
const TUNE_TYPES = [
    ['slip jig', /slip ?jig|hop jig/],
    ['jig', /jig|gigue/],
    ['reel', /\breel|\bril\b/],
    ['slide', /\bslide/],
    ['hornpipe', /hornpipe/],
    ['strathspey', /strathspey/],
    ['barndance', /barn ?dance/],
    ['three-two', /three-two/],
    ['set dance', /set dance/],
    ['highland', /highland|\bfling/],
    ['air', /\bair\b/],
    ['totakt-pols', /totakt-pols/],
    ['hambo', /hambo(?!polsk)/],
    ['polska', /polsk|pols\b|springlek|springar|polon[äe]/],
    ['polka', /polka|polkett/],
    ['waltz', /vals|waltz/],
    ['mazurka', /ma[sz]urka/],
    ['schottis', /sc?hottis|rh?ei?nl[äæe]n/],
    ['march', /mars[cj]|march/],
    ['gånglåt', /gånglåt/],
    ['skänklåt', /skänklåt/],
    ['engelska', /engelsk|anglais/],
    ['kadrilj', /kadrilj|quadrille/],
    ['långdans', /långdans/],
    ['menuett', /menuet/],
    ['halling', /halling/],
    ['snoa', /snoa/],
    ['svingedans', /svingedans/],
    ['galopp', /galop/],
];
export function tuneTypes(label) {
    let text = String(label || '').normalize('NFC').toLowerCase();
    const found = [];
    for (const [type, pattern] of TUNE_TYPES) {
        if (!pattern.test(text)) continue;
        found.push(type);
        text = text.replace(pattern, ' ');
    }
    return found;
}

const tuneIDOf = row => String(row.selectedTuneId || row.tuneId);

// The rows that must stay with the row before them, because the two were played
// as part of a set the user has saved. Sets of mixed types and very long ones
// are unlikely, not wrong, and one the user has made is not to be taken apart.
function joinedBySavedSets(rows, savedSets) {
    const joined = new Set();
    for (const tunes of savedSets) {
        for (let start = 0; start < rows.length; start++) {
            const seen = new Set();
            let end = start;
            while (end < rows.length && tunes.has(tuneIDOf(rows[end]))) seen.add(tuneIDOf(rows[end++]));
            if (seen.size === tunes.size) for (let i = start + 1; i < end; i++) joined.add(i);
            if (end > start) start = end;
        }
    }
    return joined;
}

// Splits rows (in played order) into runs: [{ start, end }] with `end`
// inclusive, covering every row exactly once.
//
//   typeOf(row)  the source's label of the row's tune type, '' if not known
//   savedSets    the user's sets, each as a Set of tune ids (setTuneIDs)
export function groupIntoRuns(rows, {
    breakSeconds = SET_BREAK_SECONDS, windowSeconds = 10, typeOf = () => '', savedSets = [],
} = {}) {
    const gaps = rows.map((row, i) => (i ? gapSeconds(rows[i - 1], row, { windowSeconds }) : Infinity));
    const joined = joinedBySavedSets(rows, savedSets);

    const runs = [];
    let types = [];   // what the current run can still be; empty: not known yet
    rows.forEach((row, index) => {
        const own = tuneTypes(typeOf(row));
        const shared = types.filter(type => own.includes(type));
        const sameType = !types.length || !own.length || shared.length > 0;
        if (gaps[index] < breakSeconds && (sameType || joined.has(index))) {
            runs[runs.length - 1].end = index;
            if (own.length) types = shared.length ? shared : own;
        } else {
            runs.push({ start: index, end: index });
            types = own;
        }
    });

    const splitLong = ({ start, end }) => {
        if (end - start + 1 <= USUAL_SET_TUNES) return [{ start, end }];
        let at = -1;
        for (let i = start + 1; i <= end; i++) {
            if (!joined.has(i) && gaps[i] >= SHORT_BREAK_SECONDS && (at < 0 || gaps[i] > gaps[at])) at = i;
        }
        if (at < 0) return [{ start, end }];
        return [...splitLong({ start, end: at - 1 }), ...splitLong({ start: at, end })];
    };
    return runs.flatMap(splitLong);
}

// Which setting of a tune goes into a set. `candidates` is what
// settingsForSetTune returns: favourites flagged `favourite`. The setting a
// detection carries is whichever one scored best in that window — for a tune
// with dozens of settings close to arbitrary — so a starred setting, which is
// the one the user actually plays, wins over it. Among several starred
// settings the detected one is preferred if it is one of them.
export function pickSetting(candidates, detectedSettingID) {
    if (!candidates || !candidates.length) return null;
    const detected = detectedSettingID == null ? null : String(detectedSettingID);
    const isDetected = c => detected !== null && String(c.setting_id) === detected;
    const favourites = candidates.filter(c => c.favourite);
    if (favourites.length) return favourites.find(isDetected) || favourites[0];
    return candidates.find(isDetected) || candidates[0];
}

// The default name of a set made from a session: the session's own label,
// plus which set of the evening it was when it came from a run.
export function setNameFromSession(sessionLabel, runNumber = null) {
    const label = String(sessionLabel || '').trim() || 'Session';
    const name = runNumber ? `${label} · set ${runNumber}` : label;
    return name.slice(0, 200);
}
