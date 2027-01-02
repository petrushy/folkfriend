// One tempo through a whole set, in quarter notes a minute for each of its tunes.
//
// A set is played as one long tune, so a score in it cannot bring a tempo of its
// own: the set goes at its first tune's. Tunes of one type also get one pulse,
// that of the first of them, however their meters are written. Only a change of
// type keeps the difference the app always makes (a 2/4 tune counts slower quarter
// notes than a reel; a jig and a 2/4 polka then have the same beat).
//
// tunes: [{ dance, usual, stated }] - `usual` is the app's own pulse for the meter,
// `stated` the one written in the score, or null.
export function setPulse(tunes, index) {
    const tune = tunes[index];
    const first = tunes[0];
    const type = String(tune.dance || '').trim().toLowerCase();
    const lead = (type && tunes.find(t => String(t.dance || '').trim().toLowerCase() === type)) || tune;
    return lead.usual * (first.stated ? first.stated / first.usual : 1);
}
