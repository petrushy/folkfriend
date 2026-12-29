// The live view following a session RECORDING instead of the microphone.
//
// While a recording plays, the tune on screen comes from the session's own
// tune list and the player's position in it, not from listening: the list
// holds the user's corrections, changes tune at the right moment, follows a
// seek at once and needs no microphone. Pure, so it can be tested directly.

// A session's tune as the detection the live view shows.
//
// On the Sessions page a row can carry a tune picked from its dropdown
// (`selected*`); elsewhere the stored tune is already the picked one. What the
// row was before the pick stays available as an alternative.
export function recordingDetection(tune) {
    if (!tune) return null;
    const original = {
        tuneId: tune.tuneId,
        settingId: tune.settingId,
        sourceUrl: tune.sourceUrl || '',
        dataset: tune.dataset || '',
        title: tune.title || '',
        score: tune.bestScore || 0,
    };
    const tuneId = tune.selectedTuneId || tune.tuneId;
    if (!tuneId) return null;
    const settingId = tune.selectedSettingId || tune.settingId;
    const picked = String(tuneId) !== String(tune.tuneId) ||
        String(settingId || '') !== String(tune.settingId || '');
    const alternatives = (tune.alternatives || []).map(a => ({ ...a, score: a.score || 0 }));
    const option = picked && alternatives.find(a => String(a.tuneId) === String(tuneId) &&
        String(a.settingId || '') === String(settingId || ''));
    return {
        ...tune,
        tuneId,
        settingId,
        title: tune.selectedTitle || tune.title || '',
        sourceUrl: tune.selectedSourceUrl || tune.sourceUrl || '',
        dataset: option ? option.dataset || '' : tune.dataset || '',
        bestScore: option ? option.score : tune.bestScore || 0,
        alternatives: picked && tune.tuneId ? [original, ...alternatives] : alternatives,
    };
}

// What the live view says about the playback, in place of the detection LED.
export function recordingStatus({ playing, ended, inTune, loading } = {}) {
    if (ended && !playing) return 'Recording ended';
    if (!playing) return 'Paused';
    if (loading) return 'Loading…';
    return inTune ? 'Playing' : 'Between tunes';
}

// Which source the live view opens on. A paused recording still counts while
// its player is open, except when a Session Capture is running: the music in
// the room is what the user is there for.
export function openingSource({ playing, engaged, capturing } = {}) {
    if (playing) return 'recording';
    return engaged && !capturing ? 'recording' : 'mic';
}
