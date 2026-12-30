// Match each annotated occurrence to a distinct final row. A matching name
// elsewhere in the evening cannot rescue a miss. Use the observed match span
// for association, so changing the playback anchor cannot change the sample.
export function sessionStartAccuracy(tags, detections) {
    const unused = new Set(detections);
    const playback = [];
    const firstMatch = [];
    let total = 0;
    for (const tag of tags) {
        if (!tag.tuneIds.size) continue;
        total++;
        const row = detections.find(d => unused.has(d) && tag.tuneIds.has(String(d.tuneId)) &&
            Number.isFinite(d.audioStartSeconds) && Number.isFinite(d.audioEndSeconds) &&
            d.audioStartSeconds < tag.end && d.audioEndSeconds >= tag.start);
        if (!row) continue;
        unused.delete(row);
        firstMatch.push(row.audioStartSeconds - tag.start);
        if (Number.isFinite(row.audioAnchorSeconds)) playback.push(row.audioAnchorSeconds - tag.start);
    }
    return { total, playback: summarize(playback), firstMatch: summarize(firstMatch) };
}

function summarize(errors) {
    const absolute = errors.map(Math.abs).sort((a, b) => a - b);
    const n = errors.length;
    return {
        matched: n,
        early: errors.filter(x => x < 0).length,
        late: errors.filter(x => x > 0).length,
        within2: absolute.filter(x => x <= 2).length,
        within5: absolute.filter(x => x <= 5).length,
        medianAbsolute: n ? (absolute[Math.floor((n - 1) / 2)] + absolute[Math.floor(n / 2)]) / 2 : null,
        p90Absolute: n ? absolute[Math.ceil(n * 0.9) - 1] : null,
    };
}
