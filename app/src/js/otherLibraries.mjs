// "Similar tunes": the tune on screen, as the other tune databases have it, and
// under another name in its own.
//
// Two ways to know it again, because neither is enough alone. Names hardly
// meet: folkwiki and thesession share 123 of 7,235 folkwiki names, and many of
// those are two tunes with one name. Melodies do meet, under other names and in
// other keys (rust/src/query/similar.rs), but a version can differ a lot.
import { matchableNames } from './tuneNames.mjs';

// Melody scores, measured with rust/examples/similar_tunes.rs. Two thesession
// settings of one tune reach SIMILAR_MELODY 77 % of the time. Searching 23,000
// tunes for a melody that is in none of them gives a chance match at
// SIMILAR_MELODY 3 % of the time, and at SAME_MELODY 0.7 %.
export const SAME_MELODY = 0.7;
export const SIMILAR_MELODY = 0.6;

// In the tune's own database only a very similar melody is listed: its other
// settings are on the page already, so this is for the same tune entered twice
// under two names. Chance reaches it 0.5 % of the time there. Names are not
// used, since one database giving two melodies one name means two tunes.
export const OWN_LIBRARY_MELODY = 0.75;

export const MAX_MATCHES = 12;

// A name that more tunes than this carry in the other libraries ("gan ainm",
// "polska från uppland") does not say which tune it is.
const MAX_TUNES_PER_NAME = 5;

// Collects the tunes that share a name with `names`.
export class NameMatcher {
    constructor(names) {
        this._tunes = new Map(matchableNames(names).map(name => [name, []]));
    }

    get empty() { return this._tunes.size === 0; }

    add(tuneID, aliases) {
        for (const name of matchableNames(aliases)) {
            const tunes = this._tunes.get(name);
            if (tunes) tunes.push(String(tuneID));
        }
    }

    tuneIDs() {
        const found = new Set();
        for (const tunes of this._tunes.values()) {
            if (tunes.length <= MAX_TUNES_PER_NAME) tunes.forEach(id => found.add(id));
        }
        return [...found];
    }
}

// One list from the two lookups, best first. `melody` and `named` are results
// of similar_tunes: [{ tune_id, setting_id, score }]. `named` holds the tunes
// that share a name, whatever their melody scored; `nameIDs` is all of them,
// since a tune too short to compare has no score at all.
export function combineMatches({ melody = [], named = [], nameIDs = [] }) {
    const byTune = new Map();
    for (const id of nameIDs) {
        byTune.set(String(id), { tuneID: String(id), settingID: '', score: 0, sameName: true });
    }
    for (const match of [...named, ...melody]) {
        const tuneID = String(match.tune_id);
        const known = byTune.get(tuneID);
        if (known && known.score >= match.score) continue;
        byTune.set(tuneID, {
            tuneID,
            settingID: String(match.setting_id),
            score: match.score,
            sameName: !!(known && known.sameName),
        });
    }
    // A melody match first, and a shared name decides between equal kinds.
    return [...byTune.values()].sort((a, b) =>
        melodyRank(b.score) - melodyRank(a.score)
        || Number(b.sameName) - Number(a.sameName)
        || b.score - a.score
        || (a.tuneID < b.tuneID ? -1 : 1)).slice(0, MAX_MATCHES);
}

function melodyRank(score) {
    if (score >= SAME_MELODY) return 2;
    return score >= SIMILAR_MELODY ? 1 : 0;
}

// What the list says about a match. Never "the same tune": that is for the
// player to hear.
export function describeMatch({ score, sameName }) {
    const melody = ['', 'similar melody', 'same melody'][melodyRank(score)];
    if (melody) return sameName ? `same name, ${melody}` : melody;
    return 'same name, melody differs';
}
