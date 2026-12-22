export function indexSetsBySetting(sets) {
    const result = Object.create(null);
    for (const set of sets) {
        if (set.deleted) continue;
        const seen = new Set();
        for (const entry of set.entries) {
            const id = String(entry.result.settingID);
            if (seen.has(id)) continue;
            seen.add(id);
            if (!result[id]) result[id] = [];
            result[id].push({ id: set.id, name: set.name });
        }
    }
    return result;
}

// Membership by TUNE, for a session's tune list: the setting a detection
// carries is whichever scored best in that window, so exact-setting
// membership would almost never show for it. "This tune is already in a set"
// is the question there.
export function indexSetsByTune(sets) {
    const result = Object.create(null);
    for (const set of sets) {
        if (set.deleted) continue;
        const seen = new Set();
        for (const entry of set.entries) {
            const tuneID = entry.result && entry.result.setting && entry.result.setting.tune_id;
            if (tuneID == null) continue;
            const id = String(tuneID);
            if (seen.has(id)) continue;
            seen.add(id);
            if (!result[id]) result[id] = [];
            result[id].push({ id: set.id, name: set.name });
        }
    }
    return result;
}

// The saved sets a run of the session played IN FULL: every tune of the set
// is among the run's tunes. A set with fewer than two distinct tunes says
// nothing about a run and is never matched, nor is one with an entry whose
// tune cannot be told. `exact` marks a set whose tunes are exactly the run's,
// i.e. the run IS that set; otherwise the run holds the set and more.
export function setsPlayedInRun(sets, tuneIDs) {
    if (!tuneIDs || tuneIDs.length < 2 || tuneIDs.some(id => id == null)) return [];
    const run = new Set(tuneIDs.map(String));
    const result = [];
    for (const set of sets || []) {
        if (!set || set.deleted || !Array.isArray(set.entries)) continue;
        const tunes = new Set();
        let unknown = false;
        for (const entry of set.entries) {
            const tuneID = entry && entry.result && entry.result.setting && entry.result.setting.tune_id;
            if (tuneID == null) { unknown = true; break; }
            tunes.add(String(tuneID));
        }
        if (unknown || tunes.size < 2) continue;
        if (![...tunes].every(id => run.has(id))) continue;
        result.push({ id: set.id, name: set.name, exact: tunes.size === run.size });
    }
    return result;
}
