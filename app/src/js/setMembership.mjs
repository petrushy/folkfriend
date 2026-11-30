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

// The sets holding EVERY tune of a run (a set the session played), from an
// indexSetsByTune index, in the first tune's order. A run of one tune has no
// common sets: a single tune in a set says nothing about the run. The session
// table shows these once on the run's header instead of on every row.
export function setsCommonToTunes(byTune, tuneIDs) {
    if (!tuneIDs || tuneIDs.length < 2 || tuneIDs.some(id => id == null)) return [];
    const lists = tuneIDs.map(id => byTune[String(id)] || []);
    return lists[0].filter(set => lists.every(list => list.some(s => s.id === set.id)));
}
