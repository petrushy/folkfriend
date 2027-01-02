// Promotes previousTuneId to results[0] when it's within delta of the current top.
// Returns a new array; never mutates input. No-op when previousTuneId is null,
// not in results, or trailing by more than delta.
export function biasResultsTowardPrevious(results, previousTuneId, delta) {
    if (!previousTuneId || !results || results.length === 0) return results;
    const top = results[0];
    if (top && top.setting && top.setting.tune_id === previousTuneId) return results;
    const idx = results.findIndex(r => r && r.setting && r.setting.tune_id === previousTuneId);
    if (idx <= 0) return results;
    if (results[idx].score < top.score - delta) return results;
    const promoted = results[idx];
    const rest = results.filter((_, i) => i !== idx);
    return [promoted, ...rest];
}

// "Preferred source" (Settings, userSettings.preferredDataset): a slight
// advantage, for when two databases hold the same tune and score almost alike.
//
// Less than CLOSE_RIVAL_GAP (0.08, sessionAnalysis.js), which is what "almost
// as good" was measured to mean, and far below the 0.15 that keeps the tune
// already being heard. Not itself measured on recordings.
export const SOURCE_BIAS = 0.05;

const isFrom = (result, dataset) => !!(result && result.setting && result.setting.dataset === dataset);

// Orders results as if those from `dataset` scored SOURCE_BIAS more. The scores
// themselves are left alone: thresholds and what is shown rest on them. A
// result below `minScore` is not helped, or it could take the first place from
// a match good enough to count and turn a found tune into none.
export function biasResultsTowardSource(results, dataset, minScore = 0) {
    if (!dataset || !results || !results.some(r => isFrom(r, dataset))) return results;
    const rank = r => ((r && r.score) || 0)
        + (isFrom(r, dataset) && r.score > 0 && r.score >= minScore ? SOURCE_BIAS : 0);
    return results
        .map((result, i) => ({ result, i, rank: rank(result) }))
        .sort((a, b) => b.rank - a.rank || a.i - b.i)
        .map(entry => entry.result);
}

// The same for a name search, whose results carry no score: among tunes of one
// name, those from `dataset` come first. A better name match is never passed.
export function preferSourceAmongSameNames(results, dataset) {
    if (!dataset || !results || !results.some(r => isFrom(r, dataset))) return results;
    const firstOfName = new Map();
    return results
        .map((result, i) => {
            const name = String((result && result.display_name) || '').trim().toLowerCase();
            if (!firstOfName.has(name)) firstOfName.set(name, i);
            const preferred = isFrom(result, dataset);
            return { result, i, preferred, place: preferred ? firstOfName.get(name) : i };
        })
        .sort((a, b) => a.place - b.place || b.preferred - a.preferred || a.i - b.i)
        .map(entry => entry.result);
}
