# Tune detection

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

### Known issues

- **The WAV test fixtures were destroyed and have been removed** (July 2026);
  `rust/wavs/` now holds only a README. They were committed on 2026-04-17, when
  `.gitattributes` said `* text eol=lf` with no `*.wav binary` rule — that only
  arrived on 2026-05-31 (`b4a9e52`). Git's text filter converted every CRLF to
  LF *inside the audio* before storing it. The proof: zero `0D 0A` pairs across
  files with thousands of lone `0D` bytes, where chance would give 10–30.

  Measured, not assumed: with headers repaired the clips still parsed and the
  correct tune still ranked **6th, 16th, 23rd, 39th and 54th of ~62,000
  settings**, at roughly 40–65% of the recorded score baselines. So they were
  degraded rather than unusable — but well outside the thresholds the tests
  assert, and re-baselining against damaged audio would have locked in a corpus
  nobody could reason about. Retired instead, pending fresh recordings.

  `assert_audio_detects_one_of` skips when its WAV is absent, so the 15
  `audio_*` tests and `ml_app_path_matches_direct_path` report `ok` while
  printing `SKIP <label>` to stderr, and each returns to real coverage the
  moment its clip is restored. `scripts/run_benchmark.py` already skips missing
  files. **Until then there is no real-audio regression coverage**, and the v2.0
  ML-vs-DSP benchmark figures rest on that damaged corpus — treat them as
  unverified. (A clean 12-clip corpus has since replaced it, and the ML
  transcriber was removed in 1.6.0.)

  See `rust/wavs/README.md` for how to add recordings back, including the
  clone-and-compare check that would have caught this.

  **Lesson:** add a new binary type's `*.ext binary` rule to `.gitattributes`
  *in the same commit as the first file of that type, or earlier*. The blanket
  `* text eol=lf` will silently eat it, and `git status` will not tell you —
  while `text` is in effect git compares the *filtered* working copy against the
  blob, so a pristine local file looks identical to a mangled stored one.

  Audited 2026-07-26: only `.wav` was affected. The ML model then in
  `rust/models/` (removed in 1.6.0), the WASM, PNGs, SVGs, icons and archives
  are intact.

- `rust/wavs/soup_dragon.wav` (now removed) additionally had a non-standard
  78-byte header — a LIST/INFO chunk from Lavf60.16.100 between fmt and data —
  with wrong chunk sizes at offsets 0x04, 0x28, 0x4a. Worth remembering if a
  re-recorded clip comes out of ffmpeg: that header layout is legal but unusual,
  and some readers mis-handle it.

## Tune detection — architecture, gotchas & debugging

One transcriber (audio → contour) and one search, both in Rust:

- **Transcribe (DSP):** `feature/` enhanced autocorrelation per 1024-sample
  frame (top 5 pitches kept) → `decode/beam_search` lattice → `decode/contour`
  tempo quantiser (one letter per quaver) → `decode/octave` window-level octave
  fix. Level-robust (normalises per window), forgiving of noisy rooms.
- **Search:** `query/heuristic` 4-gram shortlist (2000) → `query/nw`
  alignment against each contour with its opening appended, best setting per
  tune.
- Measure changes on real recordings with `scripts/bench_tagged_sessions.sh`,
  or faster with `rust/examples/transcribe_windows.rs` + `requery.rs` (see
  "Search: a window may wrap across the repeat" under Recent changes).

### Gotchas that bit us (don't repeat)

1. **`app/src/wasm/` is gitignored** — it's the *compiled* Rust. Pulling source updates the JS + Rust source but NOT the WASM, so deploys silently shipped a stale engine. **Now automated:** `npm run build` runs a `prebuild` hook (`app/build-wasm.sh`) that rebuilds + copies the WASM. Never hand-deploy without it. After deploy, the **PWA service worker caches the WASM hard** — a clean reinstall (delete app + Settings→Safari→clear Website Data + re-add) is the reliable cache-buster.
2. **Verify the live build on-device:** `ff_config::VERSION` (e.g. `1.6.0`) shows on the **Help/About** page. **Bump it whenever you ship a behaviour change** so you can confirm which build is actually running (this is how we proved "stale WASM" vs "real bug"). Keep `ff_config.rs` VERSION and `Cargo.toml` version in sync. (Builds up to 1.5.0 carried a `-ml` suffix while the ML transcriber was in them.)
3. **Query must be deterministic — twice over.** *Membership* and *order*.

   *Order (fixed July 2026):* `sort_by` is stable, so tied entries keep their
   input order — which came from iterating a `HashMap`, whose hasher Rust seeds
   randomly per process. Identical audio therefore reordered its tied results
   run to run: two tunes sharing a title and an exact score swapped rank, and a
   tune with several equally-scoring settings reported a different one each
   time. Scores themselves were never affected. Both sorts (`query/mod.rs` NW
   pass, `query/heuristic.rs` shortlist) now break ties on `setting_id`, giving
   a total order. The name-query path had always done this (ties broken by
   alias length). **Any new sort over query results needs a tiebreak.**

   *Membership:* `query/heuristic.rs` shortlists the top `QUERY_REPASS_SIZE` candidates for the NW pass. It iterates a `HashMap` (random seed), so **never truncate mid-tie** — include the whole boundary tie group (capped at `QUERY_REPASS_MAX`). Splitting a tie made shortlist membership depend on HashMap order, so the same audio randomly found/missed a borderline tune (worst on weak, poor-audio contours). Any HashMap-order-dependent selection here is a bug.
4. **The app and the CLI feed audio differently, and DSP does not care.** The
   app feeds 1024-sample windows and drops the trailing partial one; the CLI and
   `scripts/run_benchmark.py` feed the whole signal. DSP gives identical
   contours either way (measured across trims of the corpus), so the benchmark
   measures what ships. Any new transcriber has to be checked for this — the ML
   one was not immune (below).

### The ML transcriber — removed in 1.6.0 (November 2026)

From v2.0 (May 2026) there was a second, opt-in transcriber: Spotify's
**basic-pitch** ONNX model (`rust/models/nmp.onnx`) run by **tract**, with a
Rust port of its note creation and a monophonic melody pick
(`decode/ml.rs`, `decode/note_events.rs`; Settings → "Experimental: ML
transcription", `userSettings.useMlTranscriber`). It was removed because it
was much worse where the app is used, and it was nearly all of the download.

**Measured on the two tagged real sessions** (3.3 h, 93 tunes; one good
recorder, one iPhone), both transcribers through the same 1.5.0 search, every
2 s:

| | DSP | ML |
|---|---|---|
| right tune first, per window | 95.5 % | 66.6 % |
| right tune in top 5 | 98.0 % | 74.7 % |
| live: right tune on screen (S1 / S2) | 93 / 89 % | 73 / 63 % |
| live: unplayed tune during breaks | 4 / 5 % | 55 / 44 % |
| tunes found (S1 / S2) | 37/37, 55/56 | 32/37, 40/56 |

No threshold could rescue it: break chatter scored HIGH under ML (only 14 % of
right-ranked ML windows above the 95th percentile of break windows, against
91 % for DSP). ML also wrote a run of ≥ 8 identical quavers in 12.9 % of
windows (DSP 5.0 %). Likely cause, inferred: basic-pitch is polyphonic and the
melody pick latched onto drones and accompaniment. On the 12 clean solo clips
the two were equal (11/12 top-1 each), which is why it looked viable — **clean
clips do not predict a pub**. Its contour was also unstable to input length (a
128-sample trim could flip the tempo winner and rewrite the whole contour),
unlike DSP.

**Size:** tract was ~96 % of the WASM. 11.25 MB raw / 2.35 MB gzip with ML,
0.44 MB / 0.16 MB without — ~2.2 MB less per app update, ~11 MB less in each
device's service-worker cache (the same origin quota the offline tune index
lives in), and far less for iOS to compile at every launch.

Removed with it: the `tract-onnx` dependency and its `getrandom` wasm
workaround, the model, `FolkFriend::set_use_ml` / the WASM export,
`FF_TRANSCRIBER=ml` in the CLI, the two `ml_app_path_*` tests,
`scripts/compare_transcribers.py`, the `spikes/` feasibility crate, the
Settings switch and `backend`/`worker` `setUseMlTranscriber`. A saved
`useMlTranscriber` is dropped from settings on load and from restored backups
(`RETIRED_USER_SETTINGS`, store.js). The code is in git history (tag
`last-with-ml`); its design log is `docs/v2-detection/PROGRESS.md`. Anyone
reviving it should start from the melody selection and measure on the tagged
sessions, not on the clean clips.

### Debugging playbook (app vs CLI)

- **Benchmark the clean corpus:** `python3 scripts/run_benchmark.py`. Cases in `rust/bench/tunes.json`, WAVs in `rust/wavs/`.
- **Capture field data:** the Results page has a **"Save clip"** button (manual recordings) → WAV via the iOS Share sheet. Add the clip to `rust/wavs/` + a `tunes.json` entry to make a failure measurable.
- **Reproduce the exact WASM path in Node:** `cd rust && wasm-pack build --target nodejs --out-dir pkg-node` then `node rust/test_wasm_path.js <wav> <tune id>`. Drives the app's exact WASM calls (`feed_single_pcm_window` → `transcribe_pcm_buffer` → `run_transcription_query`). If this matches the CLI but the app fails, it's stale WASM/cache; if it differs from the CLI, it's a real wasm-vs-native bug.
- The Results page shows a small debug line with the contour string — compare against the CLI's `transcribe` output for the same clip.

### Search: a window may wrap across the repeat, and gaps cost more (November 2026 — 1.5.0)

Two changes to the second pass (`rust/src/query/nw.rs`), chosen by measuring
~25 variants of the search and the DSP transcriber against the two hand-tagged
real sessions (3.3 h, 93 tunes):

- **The stored contour is aligned with its own opening appended**
  (`with_repeat_opening`: + 1.5 × query length, at most the whole contour).
  A 10 s window that runs from the end of one time through into the start of
  the next could only half-match before. This was the most consistent single
  change: better on both sessions in ranking AND in separating tunes from
  break chatter.
- **Gap −1.5 on the old +2/−2 scale** (now +4/−4/−3, to stay in integers).
  Cheap gaps let chance alignments skip their way to matches. −1 / −1.5 / −2 /
  −2.5 gave 94.2 / 95.2 / 94.6 / 93.5 % right-tune-first.

Per window, pooled: right tune first 94.3 → 95.5 %, top-5 97.8 → 98.0 %,
median lead over the best other tune 0.22 → 0.26. Clean 12-clip corpus: 12/12
at rank 1 (was 11; The Kid on the Mountain was 3rd). No measurable speed cost —
the n-gram shortlist dominates.

**Scores moved down, most for weak matches** (quantile map of top results:
0.7 → 0.69, 0.6 → 0.58, 0.45 → 0.425, 0.3 → 0.25, 0.2 → 0.155), so every
threshold that reads a search score was revisited:

- `minTopScore` 0.45 → **0.40**, measured through the live rules
  (`scoreTaggedSession.mjs`). Session 1: right tune on screen 91 → 93 %,
  wrong 1 → 0 %, breaks 5 → 4 %, spurious saved tunes 2 → 0. Session 2
  (iPhone): right 88 → 89 %, wrong 4 → 2 %, tunes found 52 → 55 of 56. Doing
  the same on the OLD search raises break false positives 5 → 12 %, so the gain
  is the scoring's, not the threshold's. ⚠️ 0.40 was picked on the same two
  sessions; the quantile map alone would give 0.425 (also better than before).
- `CONFIRM_RELEASE_SCORE` stays 0.6 (0.55 and 0.58 measured no better);
  `STRONG_SINGLE_DETECTION_SCORE` 0.7 and `CLOSE_RIVAL_GAP` unchanged.
- Remapped to the same share of windows, unmeasured beyond that:
  `MUSIC_EVIDENCE_MIN_SCORE` 0.3 → 0.25 (so no more audio is deleted),
  `GOOD_SCORE` 0.55 → 0.53, Results labels 0.65 / 0.5 / 0.2 → 0.63 / 0.47 / 0.15.
- **Position tracking (`scorePosition.mjs`) keeps the old gap −1 on purpose**:
  its floors were tuned against that scoring by the replay benches, and moving
  it is a separate change to measure there. Its comments no longer claim exact
  parity with the search.
- The 12 audio integration floors were re-baselined at 90 % of the new scores.

Tried and rejected on the same data (do not retry without new evidence):
semitone-tolerant substitution (real audio has ~1 % semitone slips — the
synthetic `detect_sim` assumes far more, which is why it looked good there);
cheaper gaps for duration errors; querying ±12 as well (3× cost, no gain);
normalising by query length; per-window contrast scores (top minus the
window's background separated breaks WORSE than the raw score); and every DSP
constant tried — pitch-model weight, `MIN_NOTE_DURATION` 4,
`RETAINED_FEATURES_PER_FRAME` 3/8, no feature octave fix, a 1-BPM tempo grid,
`MIN_NOTE_POWER` 0.05/0.2. The original tuning holds up.

**Not yet done, and the most promising next step:** `beam_search.rs` does not
backtrace — it takes each frame's best cumulative state, which is not the
Viterbi path. A real backtrace on top of this change found 56/56 tunes on
session 2 and cut breaks to 1 % on session 1, but its per-window effect went
opposite ways on the two sessions, so it waits for more tagged sessions.

**Tools:** `rust/examples/transcribe_windows.rs` transcribes a WAV's windows in
parallel (~8 s per session) and
`rust/examples/requery.rs` re-runs the search over cached contours with
`RQ_*` scoring knobs (~1 min per session). `requery` with no knobs reproduces
the library bit-for-bit (`RQ_LIB=1` runs the library itself; 0 of 3,468
windows differ), so a scoring idea can be scored in minutes instead of a
20-minute `bench_tagged_sessions.sh` run.

### A window of short blips no longer panics the decoder (November 2026 — 1.4.2)

`correct_contour_octave` indexed `pitches[0]` without checking for an empty
contour, and the tempo quantiser could hand it one: when every surviving note
is only 3–4 frames long, the slowest tempo gives them all zero quavers, and a
zero-length note scores as the *most* likely length, so that tempo wins with
an empty contour. (The ML transcriber, since removed, shared the quantiser and reached it too.) In
WASM a panic inside a `&mut self` method can leave wasm-bindgen's borrow flag
held, i.e. every later transcription and search failing until a reload.

`contour_from_notes_fps` now returns `DecoderError` (the existing "Could not
detect any notes") for an empty contour, and the octave step tolerates one
anyway. Two tests in `decode/mod.rs`; both panicked before. Re-transcribing
both tagged sessions gives identical contours on all 6,936 windows.

Not changed, and worth knowing: the zero-quaver note scoring best is itself a
quirk of `score_quantised_notes` (`3.0 - 0.5 * 0`), and `notes_from_lattice_path`
never pushes the last note of a window.

### Live detection: an early first query and an adaptive step (November 2026)

Reported as "it takes too long until a tune is detected". At 10 s window / 5 s
step the first tune could not show before ~12–14 s (the loop slept a whole
window before its first query), and a tune change took ~13–18 s. Two changes,
both in `js/liveCadence.mjs` (pure) and wired in `liveAnalysis._runLoop`:

- **The first query of a run is at 5 s, not after a full window**, on what
  the ring buffer holds; the window grows to full length over the next cycles.
  A **partial** window's result counts only if its contour has
  `minContourLength` (12) notes, the bar file analysis already applies. Full
  windows are judged exactly as before. Applies to every run: start, Resume,
  Clear tune list.
- **The step adapts to the device**: `2 × smoothed analysis time`, floored at
  2 s, and **never longer than the configured step**. Factor 2 keeps the worker
  idle at least half the time on a phone running for hours. `options.stepSeconds`
  still holds the CONFIGURED step, and the freshness LED limits, the cluster
  continuity rule and the sparse-scan exception keep reading it — a shorter
  real step only brings windows closer than they assume, the safe direction.
  Side effect: up to ~2.5× more window matches in `openLiveSession`.

- **A faster step needs a new tune CONFIRMED by time, not by window count**
  (added the same day, after measuring). Windows 2 s apart share 8 of their
  10 s of audio, so one misleading passage yields two or three matching
  windows for the same wrong tune, and "matched twice" stopped meaning what it
  did at a 5 s step: on synthetic sessions the time spent showing a tune
  nobody played rose from 4.8 % to 6.6 %. `buildSessionDetections` now takes
  `confirmSpanSeconds` and holds a NEW tail tune back (the previous one stays
  current) until its windows span that long, unless one scored ≥
  `CONFIRM_RELEASE_SCORE` (0.6; it was 0.7, briefly 0.55 — see "Measured on
  a real session" below).
  `confirmSpanSeconds(configured, actual)` (`liveCadence.mjs`) is the
  configured step minus the measured one, and at least 1 s (it was 0 on a slow
  device until December 2026), 3 s at a 2 s step. `_liveStepSeconds` is null until the
  first analysis has been timed, i.e. nothing is held back before then. Not
  applied when `final`.

Tests: `liveCadence.test.mjs` (9) and two loop cases in `liveSessions.test.mjs`;
reinstating the full-window wait, the fixed step or the ungated partial window
each fails 1. The confirmation: cases in `sessionAnalysis.test.mjs` and
`liveAnalysisReject.test.mjs`; dropping the hold fails 2 files, never recording
the measured step fails 1. ⚠️ Not yet timed on a device.

#### Measuring live detection without recordings

With the WAV corpus gone, `rust/examples/detect_sim.rs` is the only measurement
of detection quality. It synthesises sessions of three real thesession tunes
back to back (harmonic tone with vibrato, per-quaver onsets, 5 % wrong notes,
tempo drift, room noise at 6–14 dB SNR; `DETECT_SIM_HARD=1` for 12 % and
0–6 dB), runs the real DSP transcriber and query on the 10 s window ending at
every second, and `app/test/bench/replayLiveCadence.mjs` replays those results
through the live loop's decision functions under each cadence. Needs the
thesession dataset in `app/public/res/` (`download_tune_data.sh`); 60 sessions
take ~10 minutes on 4 cores.

November 2026, 60 sessions × 3 tunes, normal / hard:

| | shown after (median) | right tune | WRONG tune | saved list: found, spurious |
|---|---|---|---|---|
| before #110 (10 s first, 5 s step) | 9.3 / 10.0 s | 82.9 / 81.9 % | 4.8 / 5.0 % | 179, 8 / 176, 9 |
| #110, fast device, no confirmation | 5.8 / 6.3 s | 86.5 / 85.7 % | 6.6 / 6.4 % | 179, 7 / 177, 7 |
| current, fast device (2 s step) | 8.4 / 9.2 s | 87.1 / 85.7 % | 0.8 / 1.4 % | 179, 2 / 178, 5 |
| current, slow device (5 s step) | 6.8 / 7.4 s | 85.9 / 84.9 % | 4.9 / 5.1 % | 179, 8 / 176, 9 |

The one cost against the old cadence: on the hard set the 90th-percentile time
to show a new tune is ~0.5 s longer on a fast device (11.1 vs 10.6 s).
⚠️ Synthetic audio is cleaner and more regular than a pub; it compares
cadences fairly but says nothing absolute about accuracy.

#### Measured on a real session, and what it changed (November 2026)

The first measurement on a real recording: a 90-minute pub session (autumn
2025, a good recorder rather than an iPhone) tagged by hand in
Transcribe! — 37 tunes plus the breaks between sets. **The recording and its
tags are private and never enter the repo** (see "Private recordings" below);
only the numbers do.

**To benchmark recordings: `scripts/bench_tagged_sessions.sh <folder>`.** The
folder holds each recording beside its Transcribe! `.xsc` (or a
`<name>.tags.json`); the script converts, transcribes, searches and scores
every session in it, caching the slow part in `<folder>/bench/`, so re-scoring
after a rule change takes seconds. Extra arguments go to the scorer
(`-- --quiet`, `-- --bias-screen --hold-strong 0.7` for the old rules), and a
second argument sets the window length. Underneath:
`detect_sim --wav session.wav 2 thesession.json [window]` transcribes and
searches the trailing window every 2 s, and
`app/test/bench/scoreTaggedSession.mjs` scores that against the tags on two
layers: the search alone, window by window, and the live view's own rules
replayed over it (the real `buildLiveDetections`, bias and normalisation).
It reads a Transcribe! `.xsc` directly; a marker named `break` is a stretch
with no tune, scored separately (a NEW unplayed tune appearing there is the
failure; the last tune staying up is fine).

Findings, at a fast device's 2 s step:

- **The search was already good: right tune first in 93 % of windows, top 5 in
  97 %.** The live view showed the right tune only 88 % of the time — the loss
  was in the rules deciding what to show, not in the search.
- **The confirmation hold cost ~4 s on almost every tune** (released only at
  0.7, which real windows of the right tune often do not reach), and **it fed
  the previous-tune bias**: while a new tune was held back the old one was
  still the tail of `detections`, the next window was biased back to it, the
  new tune's run was broken, and it was never released. The Glen Cottage was
  not shown for its whole 100 s. Fixed by biasing toward the tune HEARD
  (`buildLiveDetections` → `heardTuneId`, `liveAnalysis._biasTargetTuneId`).
- **The hold still earns its place in breaks**: without it an unplayed tune is
  on screen for 19 % of break time instead of 5 %.

| | right | previous tune still up | wrong | breaks: unplayed tune | median to show |
|---|---|---|---|---|---|
| before (screen bias, release 0.7) | 88 % | 9 % | 3 % | 5 % | 10 s |
| heard bias, release 0.55 (#117) | 92 % | 8 % | 1 % | 5 % | 8 s |
| **now (heard bias, release 0.6)** | 91 % | 8 % | 1 % | 5 % | 9 s |
| no hold at all | 94 % | 5 % | 1 % | 19 % | 7 s |

Release thresholds tried: 0.6 → 91 %, 0.5 → breaks 12 %, 0.45 → breaks 19 %.
Both halves of the session improve (89 / 88 % → 90 / 93 %).

**The synthetic sessions disagree on one point.** Same change, fast device:
right 87.1 → 88.0 % (hard 85.3 → 86.2 %), median to show 8.4 → 6.6 s, but an
unplayed tune 0.8 → 2.4 % (hard 1.7 → 3.4 %) — synthetic wrong matches are
similar tunes scoring 0.55–0.7 on clean audio, which the real room did not
produce. The real recording was taken as the better evidence (the synthetic
set is also what justified the 0.7 hold that the recording showed costing
4 s a tune). `replayLiveCadence.mjs` and `scoreTaggedSession.mjs` both keep
the old rules behind switches (`--bias-screen --hold-strong 0.7`).

**The second session moved the release to 0.6.** A 2 h 20 min session
recorded by the app itself on an iPhone (session audio, exported as MP3),
tagged the same way, 56 tunes. The search is as good on iPhone audio as on
the good recorder: right tune first in 95 % of windows, top 5 in 98 %. But it
has long breaks (34 minutes in all), and at 0.55 one chance match in the
talking (≥ 0.55 in a single window) got through and stayed on screen until
the next tune — an unplayed tune for 11 % of break time instead of 5 %:

| release | session 1: right / breaks / to show | session 2 (iPhone): right / breaks / to show |
|---|---|---|
| 0.7, screen bias (before #117) | 88 % / 5 % / 10 s | 87 % / 5 % / 11 s |
| 0.55 (#117) | 92 % / 5 % / 8 s | 88 % / 11 % / 8 s |
| **0.6** | 91 % / 5 % / 9 s | 88 % / 5 % / 10 s |
| 0.65 | 91 % / 5 % / 10 s | 87 % / 5 % / 10 s |

Requiring two agreeing windows before an early release was tried and changed
nothing at 0.6 (windows 2 s apart share most of their audio, so a chance
match repeats). **Re-measure `CONFIRM_RELEASE_SCORE` on every new tagged
session** — `scripts/bench_tagged_sessions.sh <folder>` scores them all.

The second session's remaining wrong-tune time (4 %, the same under every
rule) is near-twin tunes, not the release: *The Clogger's Quilt* on screen
through most of *Lad O'Beirne's* (the search preferred Lad O'Beirne's 61 / 29 %,
but once the Quilt was up the previous-tune bias kept it), and *The Green
Fields of America* through *Jimmy O'Brien's* / *The Maid in the Meadow*.
That is the next thing to look at.

**Near-twins are offered, not guessed: "or: …"** (November 2026). Some
tunes are close enough that the person tagging could not always tell them
apart by ear either, so choosing harder between them would chase noise in the
tags. Instead each detection carries a `closeRival` (`closeRivalOf` in
`sessionAnalysis.js`): another tune, with a different NAME, within
`CLOSE_RIVAL_GAP` (0.08) of the top in at least `CLOSE_RIVAL_SHARE` (25 %) of
its windows, from at least 3 windows; merged rows add their tallies. The
follow view shows it as an "or: …" button beside the match score — one tap is
a manual pick, exactly as from the dropdown — and the session tune list as a
small "or: …" under the row's dropdown. It is not persisted (saved sessions
and the Firestore rules are unchanged).

Measured on the two tagged sessions (`--review` lists them): 8 of 93 tunes get
one, all near-twins (The Glen Cottage / Dalaigh's, Out on the Ocean /
O'Sullivan's March, Will You Come Home With Me? / I Buried My Wife and Danced
on Her Grave, …), and in every case where the app SHOWED the wrong twin, the
offer is the right one: Clogger's Quilt → or: Lad O'Beirne's, The Green Fields
of America → or: Jimmy O'Brien's, a wrong Hillside Cottage → or: Off to
California. At a 0.1 gap ordinary tunes start to be flagged. A rival with the
same name (thesession has two tunes called The Glen Cottage) is not offered.

**Tagging conventions** the scorer understands: a marker per tune start;
`break` where the music stops; `UNKNOWN` for a tune nobody could name (scored
neither way; `--review` says what the search heard there); `ignore` for a
stretch to leave out entirely (singing, someone trying an instrument). Names
are matched against thesession's aliases, with or without a trailing tune
type ("Cooley's Reel"). `--review` checks the TAGS rather than the app: per
tag, what the search heard, short tags, names not found, and which unplayed
tunes the live view showed in breaks and during tunes.

**Window length** (`detect_sim --wav … 2 index.json <seconds>`), same rules:
6 s 93 % right but an unplayed tune in 37 % of break time; 8 s 93 % / 17 %;
**10 s 92 % / 5 %**; 12 s 89 %; 15 s 87 %. Longer windows search better
(top-1 86 → 96 %) but switch later, and search time grows with the window
(0.11 / 0.17 / 0.25 s per search at 6 / 10 / 15 s on an M-series Mac). 10 s
stays. Unmeasured idea: a short window only to notice a change, the 10 s one
to decide what to show — double the search work.

**Downsampling to "iPhone quality" does not model the phone**: live detection
never sees the recorded file, it reads the microphone's PCM. What differs on
a phone is the microphone, its placement and the platform's audio processing.
The useful iPhone measurement is the same evening recorded by the app on the
phone (session recording on) beside a good recorder.

#### Private recordings

Session recordings record a room and are not ours to publish (this repo is
public). They are kept outside git — locally in a folder excluded through
`.git/info/exclude`, never `.gitignore`d by name in a committed file — and
only benchmark numbers are committed. The clips in `rust/wavs/` are the
maintainer playing alone and are fine to keep. If CI ever runs private
audio, it must come from private storage via a read-only secret, and skip
on fork PRs, which get no secrets.

#### Single-tune clips: Swedish folk music (November 2026)

There are no tagged Swedish sessions, so the first measurement of Swedish
music is a folder of 50 single-tune recordings: course "melodi" clips and
older learning recordings, mostly solo fiddle, named after the tune and kept
private like the sessions.

**To benchmark clips: `scripts/bench_tune_clips.sh <folder> [dataset ...]`.**
The folder holds the recordings plus a `tunes.json` naming each one's tune ids
(format in `app/test/bench/scoreTuneClips.mjs`). Each id says how it was
established: `name`, `other-name` (the search's pick, identified as the same
tune by composer, origin or contour), or `absent`/`harmony`, which measure
false positives. Every clip is a fresh session scored by the live rules
(`scoreTaggedSession.mjs --json`). The datasets default to all four the data
repo builds, so a run can be repeated with only the ones the app offers. One
minute the first time, 20 s after that.

**Use the saved list, not "shown most", for single clips.** Once anything is on
screen it stays there, and a fresh session has no previous tune to fall back
on. One strong early window can therefore "show" a tune for a whole clip that
never matches again: Gås-Anders reads 96 % right on screen with an empty
saved list. In a session that stickiness is the point; here it inflates.

| datasets searched | clips whose tune is in them | in the saved list |
|---|---|---|
| thesession (a fresh install's default) | 5 | 4 |
| + folkwiki (everything published) | 23 | 19 |
| + spillefolk | 27 | 23 |
| + norbeck (all four) | 29 | 24 |

With all four: right tune first in 72 % of windows, top 5 in 79 %. The right
tune is on screen 81 % of the time and the median time to show it is 12 s.
The scores are lower than on Irish sessions: the right tune's median is 0.59,
with p10 at 0.37, just under `minTopScore`.

- **Key is not the problem.** The search compares absolute pitch, so the
  obvious suspect for a miss was a tune played in another key than written.
  Every window was searched again transposed ±1…±6 semitones: no clip is found
  in any other key, and every hit is at the pitch played. A key-invariant
  search would cost 13× and gain nothing on this corpus.
- **The misses are name collisions.** Annell, Rörospols, Gås-Anders vals and
  Schottis från Skillingmark match tunes of the right name that are evidently
  other tunes (Annell's notebook has several pollonesser; there are six
  rörospolsar). No window matches any of them. Ears are needed to say whether
  the recorded tune is in a dataset at all.
- **"Other name" is common, and the search is right about it.** Frigglåten is
  Tuolpagorni (Ankarblom), and the halling by Magnus Samuelsson is "Bussen".
  Griv Juga's polska is also spillefolk's "Orsa polska" and folkwiki's
  "Enkelreprisen" (their contours align at 0.8–0.9). Four more were accepted
  on origin and window share alone and are marked *probable* in `tunes.json`.
- **False positives.** Of 21 clips whose tune is in no dataset, 29 % of
  windows score ≥ 0.40, and 6 clips leave a wrong tune in the saved list (7 in
  all). The best wrong score has a median of 0.33 and a p90 of 0.51.
  Harmony parts (andra-/tredje-/fjärdestämma) claim 29–70 % of windows but
  save nothing, since their matches scatter.

⚠️ The ground truth is partly inferred: identity by name, composer and
contour, not by listening. And the corpus is solo, clean audio, so it says
nothing about a Swedish *session*.

### Folkwiki audio detection fix (April 2026) — three-layer fix

This was a multi-cause failure: folkwiki tunes were not detectable from real audio at all. Three independent bugs were found and fixed.

#### 1. Heuristic scoring: distinct n-gram counts (`rust/src/query/heuristic.rs`)

**Root cause:** `ac.find_overlapping_iter(...).count()` counted raw overlapping occurrences. Long/repetitive tunes scored disproportionately high, causing an exact self-match to rank #94. Real-audio queries were worse, pushing correct matches below the 2000-result NW cutoff.

**Fix:** Two changes:

1. Deduplicate query n-grams before building the Aho-Corasick automaton.
2. Count **distinct** query patterns matched per candidate via `HashSet<usize>` over `m.pattern()`.

#### 2. Stored contour length mismatch: `dedup_runs` (`rust/src/query/heuristic.rs`)

**Root cause:** Folkwiki ABC files use `L:1/16` (sixteenth notes); thesession uses `L:1/8` (eighth notes). abc2midi quantises to `L:1/8` quavers in both cases, so a folkwiki dotted note like `A>B` stored 4 chars (`vvvt`) while audio transcription always produces 1 char per note (`vt`). The heuristic n-gram match rate was near zero.

**Fix:** Added `dedup_runs()` (collapses consecutive identical chars: `vvvt` → `vt`). Applied to both query and stored contour **in the heuristic only** before n-gram matching. Not applied in the NW second pass (see point 4 below).

#### 3. Contour data quality: two bugs fixed in `folkfriend-app-data`

**Chord symbol contamination** (`build/src/build_folkwiki_data.py` and `build/src/build_non_user_data.py`): Folkwiki (and some thesession) ABC has inline chord annotations (`"D"`, `"Am"`). abc2midi plays these as real MIDI notes on a second channel. Fix: `re.sub(r'"[^"]*"', '', abc_body)` before passing to abc2midi. Applied in both pipelines.

**Passing note dropout** (`build/src/midi.py`): `to_midi_contour`'s sync logic skipped short notes (e.g. B in `A>B`) when the preceding dotted note was rounded up, pushing `output_time` past the short note's end. Audio transcription always retains passing notes. Fix: instead of `continue`, always include the note as 1 quaver:

```python
if music_time <= output_time:
    output_time += quaver_duration
    midi_contour.append(note.rel_pitch())
    continue
```

After these fixes the data was rebuilt (60k settings) and copied to `app/public/res/`.

#### 4. NW score inflation fix (`rust/src/query/mod.rs`)

**Root cause:** After adding `dedup_runs` to the heuristic, it was also applied to both sides of the NW second pass. Shorter dedup'd strings reach the NW score ceiling more easily, inflating scores across the board — too many unrelated tunes showed "Very Close" in the web app.

**Fix:** Removed `dedup_runs` from the NW step entirely. The NW pass now uses raw contours. The rebuilt stored contours already include passing notes and are chord-stripped, so density matches audio-transcribed contours well enough for NW to work correctly without deduplication.

**Rule:** `dedup_runs` is used **only in the heuristic** (for discovery), never in NW (for scoring).

#### Integration tests (`rust/tests/integration_tests.rs`)

- `heuristic_self_match_ranks_first` — folkwiki settings 974588901 and 1402836401 must rank #1 or #2
- `thesession_self_match_ranks_first` — Kesh, Morning Dew, Silver Spear, Butterfly must rank top 3
- `audio_gumboda_schottis_detected` — real WAV recording (`rust/wavs/gumboda_schottis.wav`) must rank 974588901 in top 10
- Test WAV: `rust/wavs/gumboda_schottis.wav` — user-provided recording, converted from MP3 via ffmpeg at 48kHz mono

### Grace note stripping in contour pipeline (April 2026)

ABC grace notes (`{g}e2{f}e2…`) were being included in stored contours as extra characters, causing NW alignment mismatches against real-audio queries (which have no ornaments).

**Root cause:** Grace notes produce ~59 ms MIDI events. In `to_midi_contour`, `rel_duration ≈ 0.25 < 1.0` hit the "sub-quaver → emit as 1 quaver" path, inserting extra chars between melody notes. 18.7% of folkwiki ABCs contain `{...}` and 8.5% of their notes were sub-quaver ornaments.

**Fix — two-layer:**

1. **Strip `{...}` before abc2midi** (`build_folkwiki_data.py` and `build_non_user_data.py`):

   ```python
   abc_body = re.sub(r'\{[^}]*\}', '', abc_body)  # strip grace notes
   ```

   Applied after the existing chord-symbol and bracket-chord strips.

2. **Sub-quaver skip threshold in `midi.py`** (`to_midi_contour`): notes with `rel_duration < 0.35` are silently skipped instead of emitted as 1 quaver. Grace notes ≈ 0.25 quavers; semiquavers ≥ 0.5 — the threshold cleanly separates them.

Both pipelines rebuilt; 18 integration tests pass at ≥99% baseline thresholds.

### CLI: settingID in query output (`rust/src/bin.rs`)

The `query` command outputs 4 tab-separated columns: `tune_id`, `setting_id`, `display_name`, `score`.
