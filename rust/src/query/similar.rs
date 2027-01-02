/// The same melody under another name: given one setting's contour, find the
/// tunes that carry it in OTHER datasets.
///
/// Not the recogniser in `mod.rs`, and not a replacement for it. That one asks
/// what ten seconds of audio is, in absolute pitch. This one compares two
/// written tunes, and collections disagree about things audio cannot: the key
/// (a tune in G here is in D there), the rhythm (dotted here, even there) and
/// how much is written out. So:
///
/// - **Any key.** Shared note patterns are found by their intervals, and each
///   votes for the transposition it implies. The winning transposition is the
///   one the tunes are then compared in.
/// - **No rhythm.** Both sides are run-length deduplicated, which also hides a
///   dot or a long note. That would inflate the recogniser's scores (see
///   nw.rs); here it is the point, and the threshold was measured with it.
/// - **Phrase by phrase**, so AABB and AB, or another order of parts, compare
///   as the same tune.
use super::nw;
use crate::ff_config::CONTOUR_TO_QUERY_CHAR;
use crate::index::schema::*;
use fnv::{FnvHashMap, FnvHashSet};
use serde::Serialize;

/// Notes in one interval pattern.
const PATTERN: usize = 5;
/// How many candidates are aligned after the pattern count.
const SHORTLIST: usize = 150;
/// Notes in one aligned phrase: about four bars once repeated notes are merged.
const PHRASE: usize = 24;
/// A shorter last phrase than this says too little on its own.
const MIN_PHRASE: usize = 12;
/// Fewer notes than this is an incipit or a fragment, which matches anything.
pub const MIN_NOTES: usize = 24;
/// A tune must have this many to count as found inside a longer one: half a
/// short tune is easily somewhere in a long one by chance.
const MIN_NOTES_INSIDE: usize = 2 * PHRASE;
/// Transpositions are at most this many semitones either way.
const MAX_SHIFT: i32 = 24;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SimilarTune {
    pub tune_id: TuneID,
    /// The tune's best-matching setting.
    pub setting_id: SettingID,
    /// 0..1, the mean alignment score over the phrases.
    pub score: f32,
    /// Semitones the match lies above the tune asked about.
    pub shift: i32,
}

fn pitches(contour: &str) -> Vec<i32> {
    // The alphabet is a-z then A-V (ff_config::CONTOUR_TO_QUERY_CHAR).
    contour
        .bytes()
        .filter_map(|c| match c {
            b'a'..=b'z' => Some((c - b'a') as i32),
            b'A'..=b'V' => Some((c - b'A') as i32 + 26),
            _ => None,
        })
        .collect()
}

/// The pattern's intervals packed into one number. Intervals lie in -47..=47.
fn pattern_key(window: &[i32]) -> u32 {
    window
        .windows(2)
        .fold(0, |key, w| (key << 7) | (w[1] - w[0] + 64) as u32)
}

/// `pitches` moved by `shift`, as a contour-like string for the aligner. Notes
/// moved off the alphabet fold back by an octave, as the data builder does.
fn to_contour(pitches: &[i32], shift: i32) -> String {
    let top = CONTOUR_TO_QUERY_CHAR.len() as i32;
    pitches
        .iter()
        .map(|p| {
            let mut q = p + shift;
            while q < 0 {
                q += 12;
            }
            while q >= top {
                q -= 12;
            }
            CONTOUR_TO_QUERY_CHAR[q as usize]
        })
        .collect()
}

/// How much of `tune` is found in `other`, phrase by phrase.
fn coverage(tune: &str, other: &str) -> f32 {
    let looped = nw::with_repeat_opening(other, PHRASE);
    let mut total = 0.0;
    let mut length = 0;
    let mut start = 0;
    while start < tune.len() {
        let end = (start + PHRASE).min(tune.len());
        if start > 0 && end - start < MIN_PHRASE {
            break;
        }
        let phrase = tune[start..end].to_string();
        total += nw::needleman_wunsch(&phrase, &looped).max(0.0) * phrase.len() as f32;
        length += phrase.len();
        start = end;
    }
    if length == 0 {
        0.0
    } else {
        total / length as f32
    }
}

/// The best `limit` tunes among `candidates` (setting, its tune, its
/// deduplicated contour), best first and one entry per tune. `contour` must be
/// deduplicated as well.
pub fn similar_tunes<'a>(
    contour: &str,
    candidates: impl Iterator<Item = (&'a SettingID, &'a TuneID, &'a String)>,
    min_score: f32,
    limit: usize,
) -> Vec<SimilarTune> {
    let query = pitches(contour);
    if query.len() < MIN_NOTES {
        return Vec::new();
    }

    // Each distinct pattern at each pitch it is played at, numbered.
    let mut patterns: FnvHashMap<u32, Vec<(i32, u32)>> = FnvHashMap::default();
    let mut pattern_count: u32 = 0;
    for window in query.windows(PATTERN) {
        let places = patterns.entry(pattern_key(window)).or_default();
        if !places.iter().any(|(pitch, _)| *pitch == window[0]) {
            places.push((window[0], pattern_count));
            pattern_count += 1;
        }
    }

    // First pass: how many of them each candidate has, in its best key.
    let mut ranked: Vec<(u32, i32, &SettingID, &TuneID, Vec<i32>)> = Vec::new();
    let mut seen: FnvHashSet<(i32, u32)> = FnvHashSet::default();
    for (setting_id, tune_id, other) in candidates {
        let notes = pitches(other);
        if notes.len() < MIN_NOTES {
            continue;
        }
        seen.clear();
        let mut votes = [0u32; (2 * MAX_SHIFT + 1) as usize];
        for window in notes.windows(PATTERN) {
            if let Some(places) = patterns.get(&pattern_key(window)) {
                for (pitch, number) in places {
                    let shift = window[0] - pitch;
                    if shift.abs() <= MAX_SHIFT && seen.insert((shift, *number)) {
                        votes[(shift + MAX_SHIFT) as usize] += 1;
                    }
                }
            }
        }
        // Ties go to the smaller transposition, then the lower.
        let (count, shift) = votes
            .iter()
            .enumerate()
            .map(|(i, count)| (*count, i as i32 - MAX_SHIFT))
            .max_by_key(|(count, shift)| (*count, -shift.abs(), -shift))
            .unwrap_or((0, 0));
        if count > 0 {
            ranked.push((count, shift, setting_id, tune_id, notes));
        }
    }
    // Every sort ends on the id: candidates arrive in HashMap order.
    ranked.sort_by(|x, y| y.0.cmp(&x.0).then_with(|| x.2.cmp(y.2)));
    ranked.truncate(SHORTLIST);

    // Second pass: align, in that key. Either tune may be the one with an
    // extra part written down, so the better covered of the two decides.
    let query_contour = to_contour(&query, 0);
    let mut results: Vec<SimilarTune> = ranked
        .into_iter()
        .map(|(_, shift, setting_id, tune_id, notes)| {
            let other = to_contour(&notes, -shift);
            let mut score = coverage(&query_contour, &other);
            if notes.len() >= MIN_NOTES_INSIDE {
                score = score.max(coverage(&other, &query_contour));
            }
            SimilarTune {
                tune_id: tune_id.clone(),
                setting_id: setting_id.clone(),
                score,
                shift,
            }
        })
        .filter(|result| result.score >= min_score)
        .collect();
    results.sort_by(|x, y| {
        y.score
            .total_cmp(&x.score)
            .then_with(|| x.setting_id.cmp(&y.setting_id))
    });
    let mut tunes: FnvHashSet<TuneID> = FnvHashSet::default();
    results.retain(|result| tunes.insert(result.tune_id.clone()));
    results.truncate(limit);
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    // Two unrelated 32-note melodies with no repeated notes.
    const TUNE: &str = "tvxyxvtqtvxAyxvtCAyxyvtqotvxvtsq";
    const OTHER: &str = "FEDEFAFDyzyxwxyAuvuCtCuAsrstuwup";

    fn find(query: &str, index: &[(&str, &str, &str)]) -> Vec<SimilarTune> {
        let owned: Vec<(String, String, String)> = index
            .iter()
            .map(|(s, t, c)| (s.to_string(), t.to_string(), c.to_string()))
            .collect();
        similar_tunes(query, owned.iter().map(|(s, t, c)| (s, t, c)), 0.6, 10)
    }

    fn moved(contour: &str, shift: i32) -> String {
        to_contour(&pitches(contour), shift)
    }

    #[test]
    fn the_same_melody_is_found_in_another_key() {
        let up = moved(TUNE, 5);
        let found = find(TUNE, &[("1", "10", OTHER), ("2", "20", &up)]);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].tune_id, "20");
        assert_eq!(found[0].shift, 5);
        assert!(found[0].score > 0.99, "{}", found[0].score);
    }

    #[test]
    fn a_tune_with_an_extra_part_is_still_the_same_tune() {
        let two_parts = format!("{}{}", TUNE, OTHER);
        let long = format!("{}{}", two_parts, moved(OTHER, -7));
        assert_eq!(find(&two_parts, &[("1", "10", &long)]).len(), 1);
        assert_eq!(find(&long, &[("1", "10", &two_parts)]).len(), 1);
    }

    #[test]
    fn a_fragment_matches_nothing() {
        let fragment = &TUNE[..MIN_NOTES - 1];
        assert!(find(TUNE, &[("1", "10", fragment)]).is_empty());
        assert!(find(fragment, &[("1", "10", TUNE)]).is_empty());
    }

    #[test]
    fn one_entry_per_tune_and_ties_go_by_setting_id() {
        let index = [("3", "30", TUNE), ("2", "20", TUNE), ("1", "30", TUNE)];
        let mut reversed = index;
        reversed.reverse();
        let found = find(TUNE, &index);
        let ids: Vec<&str> = found.iter().map(|r| r.setting_id.as_str()).collect();
        assert_eq!(ids, ["1", "2"]);
        assert_eq!(found, find(TUNE, &reversed));
    }

    #[test]
    fn the_pitch_table_is_the_contour_alphabet() {
        let alphabet: String = CONTOUR_TO_QUERY_CHAR.iter().collect();
        let all: Vec<i32> = (0..CONTOUR_TO_QUERY_CHAR.len() as i32).collect();
        assert_eq!(pitches(&alphabet), all);
    }
}
