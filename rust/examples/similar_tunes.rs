//! How well the melody lookup across datasets (query/similar.rs) separates the
//! same tune from different ones. Needs app/public/res (download_tune_data.sh).
//!
//!   cargo run --release --example similar_tunes            the measurement
//!   cargo run --release --example similar_tunes 12345      one setting id
//!   cargo run --release --example similar_tunes own        inside one dataset
use folkfriend::query::similar::similar_tunes;
use folkfriend::FolkFriend;
use rayon::prelude::*;
use std::collections::BTreeMap;
use std::time::Instant;

fn main() {
    let res = "../app/public/res";
    let mut settings = serde_json::Map::new();
    let mut aliases = serde_json::Map::new();
    let mut tunes: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for id in ["thesession", "folkwiki"] {
        let text = std::fs::read_to_string(format!("{}/{}.json", res, id)).unwrap();
        let mut json: serde_json::Value = serde_json::from_str(&text).unwrap();
        let own = json["aliases"].as_object_mut().unwrap();
        tunes.insert(id, own.keys().cloned().collect());
        aliases.append(own);
        settings.append(json["settings"].as_object_mut().unwrap());
    }
    let name = |tune: &str| aliases[tune][0].as_str().unwrap_or("").to_string();
    let tune_of = |setting: &str| settings[setting]["tune_id"].as_str().unwrap().to_string();
    let mut ff = FolkFriend::new();
    ff.load_index_from_json_string(
        serde_json::json!({ "settings": settings, "aliases": aliases }).to_string(),
    );

    let argument = std::env::args().nth(1);
    if let Some(setting) = argument.clone().filter(|a| a != "own") {
        let from = if tune_of(&setting).len() < 7 { "folkwiki" } else { "thesession" };
        for r in ff.similar_tunes(settings[&setting]["contour"].as_str().unwrap(), &tunes[from], 0.0, 10).unwrap() {
            println!("{:.3} {:+} {} ({})", r.score, r.shift, name(&r.tune_id), r.tune_id);
        }
        return;
    }

    // Folkwiki to thesession: the real use, read by eye. And each tune played
    // BACKWARDS, which nobody has written down: every match is a chance one.
    let mut ids: Vec<&String> = settings.keys().collect();
    ids.sort();
    let contour = |id: &str| folkfriend::query::dedup(settings[id]["contour"].as_str().unwrap());

    // Other tunes of the same dataset with the same melody, and by chance.
    if argument.is_some() {
        for (dataset, tune_ids) in &tunes {
            let tune_ids: std::collections::HashSet<&String> = tune_ids.iter().collect();
            let own: Vec<(&String, String, String)> = ids
                .iter()
                .filter(|id| tune_ids.contains(&tune_of(id)))
                .map(|id| (*id, tune_of(id), contour(id)))
                .collect();
            let best: Vec<[(f32, String); 2]> = own
                .par_iter()
                .step_by(own.len() / 400)
                .map(|(_, tune, contour)| {
                    let backwards: String = contour.chars().rev().collect();
                    [contour, &backwards].map(|query| {
                        let others = own.iter().filter(|o| o.1 != *tune);
                        similar_tunes(query, others.map(|(s, t, c)| (*s, t, c)), 0.6, 1)
                            .pop()
                            .map_or((0.0, String::new()), |r| {
                                (r.score, format!("{} = {}", name(tune), name(&r.tune_id)))
                            })
                    })
                })
                .collect();
            println!("\n{}, {} tunes: score, has another tune like it, by chance", dataset, best.len());
            for t in [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9] {
                let share = |i: usize| {
                    100.0 * best.iter().filter(|b| b[i].0 >= t).count() as f32 / best.len() as f32
                };
                println!("{:.2} {:5.1} % {:5.1} %", t, share(0), share(1));
            }
            for (score, pair) in best.iter().map(|b| &b[0]).filter(|b| b.0 >= 0.7).take(25) {
                println!("  {:.2} {}", score, pair);
            }
        }
        return;
    }

    let pool: Vec<(&String, String, String)> = ids
        .iter()
        .filter(|id| tune_of(id).len() < 7)
        .map(|id| (*id, tune_of(id), contour(id)))
        .collect();
    let best = |query: &str| {
        similar_tunes(query, pool.iter().map(|(s, t, c)| (*s, t, c)), 0.0, 1).pop()
    };
    let asked: Vec<&&String> = ids.iter().filter(|id| tune_of(id).len() >= 7).step_by(12).collect();
    let start = Instant::now();
    best(&contour(asked[0]));
    println!("{} ms for one lookup", start.elapsed().as_millis());
    let mut found: Vec<(f32, i32, String, String)> = asked
        .par_iter()
        .filter_map(|id| {
            let r = best(&contour(id))?;
            Some((r.score, r.shift, name(&tune_of(id)), name(&r.tune_id)))
        })
        .collect();
    let chance: Vec<f32> = asked
        .par_iter()
        .map(|id| best(&contour(id).chars().rev().collect::<String>()).map_or(0.0, |r| r.score))
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (score, shift, a, b) in found.iter().filter(|f| f.0 >= 0.55) {
        println!("{:.3} {:+} {}  =  {}", score, shift, a, b);
    }

    // Two settings of one thesession tune, in any keys: should score high.
    let mut same = Vec::new();
    let mut by_tune: BTreeMap<String, Vec<&String>> = BTreeMap::new();
    for id in ids.iter().filter(|id| tune_of(id).len() < 7) {
        by_tune.entry(tune_of(id)).or_default().push(id);
    }
    let sample: Vec<String> = by_tune.keys().step_by(20).cloned().collect();
    for tune in sample.iter().filter(|t| by_tune[*t].len() > 1) {
        let (a, b) = (contour(by_tune[tune][0]), contour(by_tune[tune][1]));
        let b_id = by_tune[tune][1].clone();
        let r = similar_tunes(
            &a, std::iter::once((&b_id, tune, &b)), 0.0, 1);
        same.push(r.first().map_or(0.0, |r| r.score));
    }
    same.sort_by(f32::total_cmp);
    let share = |v: &[f32], t: f32| 100.0 * v.iter().filter(|s| **s >= t).count() as f32 / v.len() as f32;
    let best: Vec<f32> = found.iter().map(|f| f.0).collect();
    println!("threshold: same tune kept | folkwiki tunes with a thesession match | played backwards");
    for t in [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75] {
        println!("{:.2}: {:5.1} % | {:5.1} % | {:5.1} %", t, share(&same, t), share(&best, t), share(&chance, t));
    }
}
