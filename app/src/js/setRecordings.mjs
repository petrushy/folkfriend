// Which saved sessions hold a recording of a whole saved set: the ▶ on a set.
// By TUNE, like tuneRecordings.mjs, and in whatever order it was played.
// Pure, tested by test/setRecordings.test.mjs.
import { groupIntoRuns } from './sessionSets.mjs';
import { setTuneIDs } from './setMembership.mjs';
import { sessionLabel } from './tuneRecordings.mjs';

// Tunes that are not in the set but may be listed among its tunes: one can be
// recognised wrongly for a moment. With more it was another set.
const MAX_OTHERS = 1;

const idOf = tune => String(tune.tuneId);

// The shortest stretch of `rows` within start..end holding every tune of the
// set, with its repeats at either side; null when there is none.
function stretchOf(wanted, rows, { start, end }) {
    let best = null;
    for (let from = start; from <= end; from++) {
        if (!wanted.has(idOf(rows[from]))) continue;
        const seen = new Set();
        let others = 0, to = from;
        for (; to <= end; to++) {
            if (wanted.has(idOf(rows[to]))) seen.add(idOf(rows[to]));
            else if (++others > MAX_OTHERS) break;
            if (seen.size === wanted.size) break;
        }
        if (seen.size === wanted.size && (!best || to - from < best.to - best.from)) best = { from, to };
    }
    if (!best) return null;
    while (best.from > start && wanted.has(idOf(rows[best.from - 1]))) best.from--;
    while (best.to < end && wanted.has(idOf(rows[best.to + 1]))) best.to++;
    return best;
}

// set id → [{ sessionId, sessionName, startedAt, detectionIds, firstOf }], newest session
// first, one entry per session. `playable` and `hasSound` as in
// indexRecordingsByTune; every tune of the set must have sound.
export function indexRecordingsBySet(sets, sessions, playable = () => true, hasSound = () => true) {
    const evenings = (sessions || [])
        .filter(s => s && s.id && Array.isArray(s.tunes) && playable(s.id))
        .map(session => ({ session, rows: session.tunes, runs: groupIntoRuns(session.tunes), heard: new Set(session.tunes.map(idOf)) }))
        .sort((a, b) => (b.session.startedAt || 0) - (a.session.startedAt || 0));
    const index = new Map();
    for (const set of sets || []) {
        const wanted = setTuneIDs(set);
        if (!wanted) continue;
        const entries = [];
        for (const { session, rows, runs, heard } of evenings) {
            if (![...wanted].every(id => heard.has(id))) continue;
            for (const run of runs) {
                const stretch = stretchOf(wanted, rows, run);
                if (!stretch) continue;
                const played = rows.slice(stretch.from, stretch.to + 1);
                if (!played.every(t => !wanted.has(idOf(t)) || (typeof t.audioStartSeconds === 'number' && hasSound(session.id, t)))) continue;
                entries.push({
                    sessionId: session.id,
                    sessionName: sessionLabel(session),
                    startedAt: session.startedAt || 0,
                    // The ids sessionDetections() gives them.
                    detectionIds: played.map((_, i) => `saved-${stretch.from + i}`),
                    // tune id → the first of them that is that tune.
                    firstOf: Object.fromEntries(played.map((t, i) => [idOf(t), `saved-${stretch.from + i}`]).reverse()),
                });
                break;
            }
        }
        if (entries.length) index.set(set.id, entries);
    }
    return index;
}
