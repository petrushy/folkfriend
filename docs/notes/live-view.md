# Live view and following the score

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

### The live view follows a recording that is playing (December 2026)

The live view has two sources (`liveView.source`, `services/liveView.js`):
`'mic'`, and `'recording'` while a session recording plays. For a recording the
tune comes from the **session's own tune list** and the player's position, not
from detection: the list holds the user's corrections, changes at the right
moment, follows a seek at once and needs no microphone. Pure rules in
`js/recordingFollow.mjs`; `LiveViewHost` builds the one-tune list.

- **Playback stopping never opens the microphone.** The score stays, marked
  Paused / Recording ended / Between tunes, with a *Listen with microphone*
  button. Playback starting (the lock screen's ▶) takes the view back and
  releases the microphone unless a Session Capture uses it.
- Opened while paused, it shows the recording only if that recording has been
  played and its player not closed (`playerHost.engaged`), and never while a
  Session Capture is running.
- Its speed and loop controls are the player's own state, not a second copy.
- The overlay is remounted when the source changes (`:key`), and everything
  about the microphone (LED, reject, record this tune, position) is off for a
  recording, even with a capture listening underneath.
- **A recording brings no stream of detections**, so nothing retries a failed
  score load: `loadScore` waits for `indexReady()` and retries on `indexLoaded`.
- `mic.js` sets `navigator.audioSession.type` back from `'playback'` to
  `'auto'` before `getUserMedia`: the player leaves it on `'playback'`, which
  Safari does not allow capture in. ⚠️ Reasoned, not checked on an iPhone.
- **The line being played is marked** (the crosshairs button, same setting as
  for the microphone, `liveAutoCenter`). See below.

Tests: `liveView.test.mjs`, `liveScoreFollowComponent.test.mjs`, and
`npm run test:live-view-recording` (the built app, real playback, fake
microphone; not in `test:e2e`).

#### Marking the line of a recording (December 2026)

`js/recordingPosition.mjs` (pure, injected) and `services/recordingPosition.js`.
The tune is known from the list; the PLACE is read from the recording's own
audio around the playhead: decoded, transcribed (no search, no microphone) and
given to the same `ScoreFollower` as the room's. Runs only while the live view
follows a recording with marking on and the page is visible.

- **Positions are on the recording's clock**, never the wall clock, so pause
  and playback speed need no handling. The original audio is read, so a
  slowed-down tune is matched at its real speed.
- **It reads 5 s ahead** (`AHEAD_SECONDS`): the follower projects BACK from a
  window's end (`readAhead`, opt-in; the microphone path is unchanged), not
  past the top of the tune.
- **`epoch` counts jumps** (seek, loop going round, another part). The view
  resets the follower on it, and a window read before a jump is dropped.
- Audio is decoded in 30 s blocks and kept, so ~7 windows share one read. If a
  browser refuses a piece from mid-track, the part is decoded from its start, up
  to 10 min.
- **Imported M4A/WAV/FLAC over 10 minutes is refused, with a note** saying to
  convert it to MP3 (see "Imported recordings are stored as MP3"): those must
  be decoded whole. MP3/AAC imports work, one stored piece at a time.
- Three failed reads give up until the next jump, and say so.

Tests: `recordingPosition.test.mjs`, and `npm run test:recording-line` (built
app, a synthesised tune recorded by Chrome's MediaRecorder, the marked line
against the truth; not in `test:e2e`). First run: right 30 of 36 half-seconds, the
rest within a second of a line change. ⚠️ Synthesised audio only; not tried on
an iPhone, where decoding a piece from mid-recording is the open question.

### The app's own playback marks the line too (January 2027)

When `AbcDisplay` plays its score, it marks the line as well as the note: the same
band and the same setting (`liveAutoCenter`) as the live view's crosshairs. It was
possible only from a recording or the microphone, which looked like two features.

- The line comes from the note event already being highlighted (`playLine`), so it
  needs no follower and is exact. `followLine` (practice follow, a set) wins over it.
- **One Follow button under a score, whoever plays** (Petrus: nobody uses both at
  once). While the app plays or is paused it turns the marking on or off; otherwise
  it listens to the user (practice follow, `listen` event to `Tune.vue`). Where a
  page cannot listen, it is only the setting. `markLineChanged` tells every score,
  since `userSettings` is not reactive.
- **▶ takes Follow over from the microphone**, which is closed first, or the app
  would hear itself and iOS could not get its `playback` audio session. The context
  is still built and resumed inside the tap. The end of playback never opens the
  microphone again. `PracticeFollow.stop()` waits for one that is still opening.
- The page scrolls to the line only while playing, not when paused and not for 8 s
  after a touch or wheel (`scrollsToLine`).
- **A set played whole always marks its line**, as before, whatever the setting.

Tests: `abcPlayLine.test.mjs`, and `npm run test:play-line` on the built app
(the marked note inside the marked line throughout a tune; not in `test:e2e`).

### Prefer versions with chords, and a link out of the live view (December 2026)

Settings → *Prefer versions with chords* (`userSettings.preferChords`, off by
default), for accompanists. When the matched version (setting) of a tune has no
chords, the live view and a tapped search result show a very similar version
that does (`js/chordVersion.mjs`).

- **Versions of the same tune only.** Which tune was recognised, the session
  list and the search ranking are untouched.
- **Similarity is in absolute pitch** (≥ 0.6, phrase by phrase), so chords in
  another key are never offered. Measured on 1500 thesession pairs: different
  tunes ≤ 0.31, same tune and mode median 0.78. For about 60 % of chordless
  versions of a tune that has chords somewhere, a chorded one passes.
- At least 4 chord symbols: part labels (`"A"`, `"B"`) look like chords.
- **A version the user chose is never swapped**: favourites, sets and the live
  view's own link name theirs exactly. Only `ResultRow` links carry
  `fromSearch=1`, which is what lets `Tune.vue` swap.
- In the live view the star and the tune link are about the version ON SCREEN
  (`_shownSettingId`), not the matched one.

The live view header also has an open-in-new icon to the tune's page. It closes
the overlay, which releases the microphone unless a
Session Capture is running. Tests: `chordVersion.test.mjs`, and cases in
`liveScoreFollowComponent` and `liveView`.

### Live view and Session Capture are independent (November 2026)

**Two layers share one microphone and one analysis loop**
(`services/liveAnalysis.js`, comment above the class):

- **Listening** (`isListening`) — microphone open, every window transcribed
  and searched. Wanted by the live view and/or a capture; runs while EITHER
  wants it (`_ensureListening` / `_maybeStopListening`). Feeds the live view's
  own short list (`liveDetections`, from `_liveMatches`, last 30 min, on the
  listener's clock `listenSeconds`, event `liveViewUpdate`, tick
  `liveListenTick`).
- **Session Capture** (`isRunning`, name kept because the session bar, the
  recorder and Session Tools read it) — the open session logs: windows also
  go to `_windowMatches`, saved, geo-tagged, recorded if the switch is on.
  `start()` / `pause()` / `finish()` are capture operations; Pause releases
  the microphone only if the live view is closed.

Rules each pinned by a test (verified by mutation):

- **The live view never creates, resumes or saves a session**
  (`setLiveViewActive`, `services/liveView.js` `openLiveView`). Search's
  "Live view", Session Tools' "Live view" and `?follow=1` all just open it.
  `startForFollow` and its 6-hour rule are no longer called from the UI.
- **A capture starts from now**: windows the live view heard earlier are not
  added.
- **A window belongs to the session only if it was READ while capturing and
  the capture is the same one when its result lands** (`_captureGeneration`).
  The loop generation cannot decide this any more — with the live view open
  the loop never stops, so a transcription in flight across Pause → Resume
  would otherwise reach the resumed capture.
- **Nothing records behind a paused capture**: `_reconcileRecorder` refuses to
  start the recorder unless `isRunning`, and the loop only reconciles while
  capturing (the second is redundant with the first, deliberately).
- **The reject cooldown is on the wall clock** (`_nowMs`) and the **detection
  LED reads the listener** (its list and clock): both must work during
  live-only listening, when no session clock runs. Rejecting in the live view
  edits the session's list only while capturing.
- **`liveAnalysisStarted`** is emitted on every capture start: the session
  bar's Resume and the card's are on screen at once, and the card's chip went
  stale without it (found by the browser check).

**After iOS discards the app** (a phone left asleep mid-session reloads as a
fresh page), `App.vue` calls `restoreOnLaunch()` at startup — not only Session
Tools — so the session bar shows the session on whatever page opens. It is
**resumed automatically only if the page died while CAPTURING and was active
within 30 min** (`AUTO_RESUME_WINDOW_MS`), after `indexReady()`. The resume
state carries `capturing: this.isRunning`; a Pause writes false, so a session
the user paused never comes back on its own, and resume state from an older
build (no flag) never auto-resumes. A refused microphone (iOS may want a tap)
leaves it paused and a snackbar says to tap Resume; a successful auto-resume
is announced too (`liveAnalysisAutoResumed`). `restoreOpenSession()` is
single-flight, because App and Session Tools both call it on the same launch
and a second restore landing after the first had resumed rewound it to paused
(caught only once the test made the second read slow). A lock-and-unlock
without a discard needs none of this: the capture never stopped, and
`mic.js`'s visibility handler reopens the microphone.

**Session Tools → Session Capture card** is the one place a session is
started, paused, resumed and closed ("Close session" = `finish()`, which
replaced the "New session" link), with the record-audio switch beside it and a
status chip (Not capturing / Capturing / Paused / Mic unavailable). A restored
session comes back paused unless the rule above resumes it. The "Record this tune"
button in the live view is unavailable without a running capture.

The live view overlay is mounted once in `App.vue` (`LiveViewHost`) and
survives navigation. Tests: `liveView.test.mjs` (13), 9 listener/capture cases
in `liveSessions.test.mjs`, Session Capture cases in
`sessionAnalysisView.test.mjs`. ⚠️ Not yet tried on an iPhone.

### Live view: follow the position in the tune (November 2026)

A toggle in the `LiveScoreFollow` header (crosshairs, right of the pin; off by
default, remembered as `userSettings.liveAutoCenter`) keeps the staff LINE
being played centred and marks it with a teal band. A readout beside the match
score says what it thinks (`line 3/8 · 41%`, `· realigned`, `· keeping time`,
`which part?`, `position unclear (0.52)`, `lost the place`) — the only way to judge it on a device.

- **Each window's contour is aligned against the setting ON SCREEN**, in JS
  (`matchSpans`, `js/scorePosition.mjs`), with the Rust second pass's exact
  scoring and boundaries (a test checks its best score against a port of
  `needleman_wunsch` over 300 pairs). ~60 × 600 cells, well under a
  millisecond, once per window (cached for the per-second re-projection).

  **The first version took the position from the query's results, and on a
  device it said "position n/a" almost all the time.** Results are one per
  tune, carrying that window's BEST-SCORING setting; Drowsy Maggie has dozens,
  so the one on screen was almost never it. Do not go back to reading spans
  off the results. The Rust `match_spans` that did this was reverted, so the
  WASM is unchanged.
- **The position is TRACKED, not re-decided per window** (November 2026,
  after field testing called the first version flaky). `trackPosition` keeps
  a main hypothesis (a place in the played-out tune, unwrapped, plus a tempo)
  and up to 4 alternatives, projected forward between windows; `followPoint`
  reads where it puts the music now. Rules, each pinned in
  `scorePosition.test.mjs` and verified by breaking it:
  - **Expected places need less evidence**: a candidate within tolerance of
    the projection (6 quavers + 15 % of the distance projected since the last
    match) is believed from 0.3; finding the place again once LOST needs
    0.4; starting an ALTERNATIVE while the place is held needs 0.6 (see
    "Measured on transcriber output" below — these were 0.4 / 0.6 / 0.6).
    Among agreeing
    candidates the prior wins, which is what settles a phrase shared by an A
    and a B part.
  - **Re-aligning when it is wrong** (improvisation, skipped repeats): a
    strong place nothing explains becomes an alternative; the next window
    agreeing with it makes it the main one (`realigned`, two windows, never
    one). An alternative that keeps agreeing better by 0.08 takes over too —
    that is what corrects "followed the wrong one of two repeats". After 2
    unmatched windows the place counts as lost and one clear window anywhere
    re-locks.
  - **Through improvisation it keeps time** for up to 20 s (`coasting`, "keeping
    time"), since improvising usually follows the tune's structure; past that
    it holds ("lost the place").
  - **The tune wraps.** Candidates are found against the contour looped once,
    so a window across the end of one time through and the start of the next
    is placed. The first version could not place those, said "which part?" and
    sat on the last line for ~8 s at every time through — the biggest single
    cause of the flakiness. A wrap or a re-alignment moves the line back at
    once (`nextFollowLine` `force`); only small backward corrections of the
    projection wait for a second window.
  - **The alignment ends on the window's last note** (`matchSpans` `fit`), and
    trailing notes it treats as extra still count as played, so a few wrong
    last notes do not put the position behind the music. The Rust-equivalent
    best-cell score is still the default for anything else.
  - A fresh lock on a tie whose places share a written line (the two A parts
    of AABB) is taken at once, as before; a tie across lines is `ambiguous`
    until the next window.

  `test/bench/replayScorePosition.mjs` replays simulated performances of real
  thesession settings (drifting tempo, wrong/missing/extra notes, optional
  improvisation and a jump; repeated blocks share a written line) through both
  rules. 300 sessions, normal / hard damage, share of seconds with the right
  line shown: old 61.0 / 38.2 %, new 90.9 / 83.4 %; within one line 80.6 /
  63.1 % → 96.1 / 89.5 %. On clean performances old 68 %, new 96 %. Moves to a
  line more than one away rose from 0.16 to 0.38 a minute (normal) — the old
  rule moved less because it was more often stuck. Synthetic: it compares the
  rules, nothing absolute about a pub, and no transcription is involved.
- **Holds while Frozen** (the freeze is total) and for 8 s after the user
  touches or scrolls the score; the band keeps following meanwhile.
- `liveAnalysis.scorePosition` / `liveScorePosition` event carry the window's
  contour, `readAt` and length. Display-only, never persisted, cleared on
  Pause.

Tests: `scorePosition.test.mjs` (27), 8 cases in
`liveScoreFollowComponent.test.mjs`, 1 in `liveSessions.test.mjs`.
Detection is untouched: no Rust change, and the loop only reads the window's
contour after its result is taken. The alignment costs ~0.7 ms per window on
desktop, on the main thread, only with the toggle on.
⚠️ **Unmeasured on real audio** (the WAV corpus is gone): the floors, the
tolerance and the 20 s coast are tuned on synthetic replays only.

#### Measured on transcriber output, and an octave fix (November 2026)

`replayScorePosition.mjs` damages contours directly; it never involved the
transcriber. `rust/examples/detect_sim.rs` now records the contour index
sounding each second, and `app/test/bench/replaySetFollow.mjs` scores the line
set Follow shows against it (a repeat of the same written line counts as
right). On that, the right tune's windows score only ~0.44 at the median, and
the line was right under half the time whenever the stored setting differed
from what was played. Three changes, all in `positionCandidates` /
`trackPosition`, so the live view, the Tune view and set Follow all get them:

- **Semitone-tolerant position scoring** (`matchSpans` `graded`): a note one
  semitone off — the commonest transcription error, ~9 % of notes, against
  ~1 % octave/tempo — costs little instead of counting as a wrong tune's note.
  The Rust-equivalent lattice is untouched (the parity test still holds).
- **Floors lowered to what the right tune scores** (track 0.3, relock 0.4),
  with ALTERNATIVE seeding kept at 0.6: at 0.4 weak chance matches seeded
  alternatives everywhere and one stray window "confirmed" one of them (caught
  by the existing stray-window test).
- **Octave-invariant matching.** `rust/src/decode/octave.rs` drops a window an
  octave only when 85 % of its notes are ≥ E5. A tin whistle sounds an octave
  above written pitch with its low notes right on that line, so some windows
  come out at written pitch and others an octave up — and an octave-up window
  scored 0 against every stored contour. Each window is now matched as heard
  and ±12. ⚠️ The MAIN SEARCH (Rust query) still has this weakness for
  whistle; not changed here.

Set replay, right tune AND right line (normal / noisy room): stored setting
differs 44 / 37 % → 57 / 54 %, exact 73 / 65 % → 80 / 79 %; simulated whistle
(`DETECT_SIM_WHISTLE=1`) 72 % → 79 % exact. `replayScorePosition`: normal
90.8 → 90.5 %, hard 83.4 → 90.7 %, wrong moves/min 0.23 → 0.11. No switch to
an unplayed tune in any variant.

**Real audio is the missing measurement.** Set Follow has **Save the run for
diagnosis** (`js/followCapture.mjs`): the microphone at ~16–22 kHz (≤ 40 MB,
then audio stops and the log continues) plus every window, what was shown,
Next-tune taps and manual scrolls, on one audio clock, shared as WAV + JSON.
`test/bench/replayFollowCapture.mjs` replays it through the current rules
(`--truth` scores it against hand-written tune start times), and
`detect_sim --wav file.wav` re-transcribes the WAV for transcriber changes
(`--windows`). The capture lives only until the view is left, so share it
first.

### Practice follow in the Tune view (November 2026)

A **Follow** button on each setting's score in the Tune view (the page a
favourite opens) listens while the user plays and marks the staff line they
are on, scrolling it into view — for practising, with no session.

- **The same follower as the live view.** `js/scoreFollower.mjs` wraps the
  tracker, the line hysteresis and the readout; `LiveScoreFollow` and
  `Tune.vue` both drive one, so they cannot drift apart.
- **Transcription only** (`backend.transcribePCMSignal`): the setting is
  known, so the search over the index — the expensive half of a live cycle —
  is skipped, and it works with no index loaded. No session record, history,
  sightings or recording.
- **`js/practiceFollow.mjs`** is the loop (dependencies injected, tested in
  node); `services/practiceFollow.js` wires the real ones. First window at
  4 s, then every 4 s, sooner on a fast device (`liveCadence`).
- **It shares the microphone with a live session.** While a session is
  LISTENING it takes that session's windows and transcribes nothing; a
  session started while practising finds the microphone open and uses it,
  and practice then leaves it open; a paused session has released it, so
  practice reopens it — and closes what it opened when it stops. A microphone
  practice did not open is never practice's to close.
- **A transposed setting is listened for in its new key**
  (`transposeContour`: one contour letter per semitone from MIDI 48, the
  table in `ff_config.rs`, which a test reads to keep the two in step). The
  instrument shift is written-pitch only and is ignored, as for the synth.
- **The band lives in `AbcDisplay`** (`followLine` prop), so it works inline
  and in full screen. Auto-scroll targets an invisible, un-animated anchor:
  scrolling to the band itself, which animates `top`, read its position
  mid-flight, and after the tune wrapped scrolled the page to the LAST line.
  Held for 8 s after a touch or wheel.
- Starting stops the synth (the microphone would hear it); leaving the page
  stops practice.

**Two bugs only a real browser found** (a one-off Playwright check: the app
built, a synthesized Drowsy Maggie fed in as the microphone with Chrome's
fake audio capture, the favourite seeded in IndexedDB):

1. **An import cycle captured `undefined`.** backend.js → router → Tune.vue →
   services/practiceFollow.js → backend.js: while the service module is
   evaluated, backend.js may still be half-loaded, so passing `ffBackend` as a
   value handed every window "cannot read transcribePCMSignal of undefined".
   Every dependency there is reached through a function or getter now.
2. **A phrase repeating at a short period lost the true place.** That setting
   has the same 59 notes at two places 35 quavers apart, so a window matches
   perfectly at both — and the two matches OVERLAP, which `matchSpans`'s
   no-overlap rule resolved by discarding the later one, i.e. where the music
   was. The follower jumped back and stayed there for ~6 s, every time
   through. `positionCandidates` now keeps candidates whose starts AND ends
   are each ≥ 5 quavers apart (`distinctEnds`): ends alone let through
   "ghosts" — the best match with its end pushed on by skipping notes, which
   costs little and passes for a tie. The synthetic benchmark never showed
   this because its random contours do not repeat; real tunes do.

After both fixes, 90 s of the browser check: the marked line on screen every
second, the right line 78 of 86 s and the misses all within a second of a
line change; full screen 43 of 47.

Tests: `practiceFollow.test.mjs` (10), 3 cases in `scorePosition.test.mjs`
(the repeat, transposition, the alphabet). Verified by mutation: closing the
microphone whatever a session is doing, ignoring the session's windows,
claiming a microphone someone else opened, and dropping the generation check
after a transcription each fail 1. ⚠️ Not yet tried on a device, and only
with synthesized audio: an iPhone's microphone and a real whistle are the
test that matters.

### Record this tune (November 2026)

A record button in the `LiveScoreFollow` header (between the pin and the
thumbs-down) records **one tune** and turns itself off when that tune is over —
for the evening that is not worth recording except for that one great tune.
The rule is pure, in `js/tuneCapture.mjs`; `liveAnalysisService.tuneCapture`
holds the running capture and is simply a second reason in
`_reconcileRecorder`'s `wanted()`, so every start and stop still goes through
the one serialised reconcile.

- **Only clickable when audio is not already being recorded.**
  `tuneCaptureAvailability()` reads the RECORDER (`sessionRecorder.isActive`)
  as well as `recordSessionAudio`, like the session page's switch: disabled
  while recording, hidden while not listening.
- **It binds to the tune on screen only if that tune is current** (matched
  within the LED's green limit). Pressed in the first bars of a new tune, while
  the screen still shows the last one, it stays unbound and adopts the first
  tune heard after the tap — otherwise it would stop the moment the wanted
  tune was recognised.
- **It ends on** another tune confirming itself (a tail detection spanning ≥
  15 s, the same bar as the short-detection filter, so one stray window does
  not cut it), on the LED's red limit with no match for the captured tune, or
  at 20 min as a safety net. Errs towards keeping audio.
- **Pause ends it**; Resume never records again on a tap made before the break.
  **Rejecting** the captured tune unbinds it (the name was wrong, the music has
  not stopped); **correcting** it renames it. The session page's switch
  supersedes it both ways.
- Audio from before the tap is not captured (the ring buffer is PCM, not the
  recorder's container).

Tests: `tuneCapture.test.mjs` (9), 8 cases in `liveAnalysisReject.test.mjs`, 3
in `liveScoreFollowComponent.test.mjs`. Verified by mutation: dropping the 15 s
confirmation fails 2, not ending on Pause fails 1. ⚠️ Not yet tried on a device.

### The detection LED — is what is on screen still true? (September 2026)

Reported from a session: "Listening" and a tune count look *exactly the same*
during a set and during twenty minutes of conversation, so the app is equally
confident either way and there is no way to tell whether the tune on screen is
being played now or was recognised five minutes ago.

`app/src/js/detectionFreshness.mjs` is the whole rule, and it is pure — no Vue,
no service, no clock of its own. `liveAnalysisService.detectionFreshness()`
feeds it and the LED is rendered in the two places the user is actually looking:
the **session bar** (so it follows them onto every route) and the
**follow-score header**.

Four things decide whether this is useful or noise:

1. **Age decides the level; the score may only hold it back from green.** That
   asymmetry is the design. "Time since the last good detection" is the
   parameter the user asked for and the one that answers "has the tune ended",
   whereas a low score says the match is uncertain, not that the music has
   stopped — and the score scale moves whenever detection is retuned (it moved
   when the ML transcriber existed, and again in 1.5.0). So a weak
   recent match is amber and labelled *Weak match*; it is never red, however
   bad. Verified by mutation: letting the score reach red fails 2 tests.

2. **Red is a claim about the ROOM, so only the room may make it.** A paused
   session shows the light **off**, not red — it has no business saying the
   tune ended. A dead microphone *is* red (`No audio`): the app certainly is
   not following anything, and saying so is the whole point. A session that has
   just started and recognised nothing yet is idle — it has not failed at
   anything. Reinstating a red for a paused session fails 1 test.

3. **It is driven by the CLOCK, not by detections.** An update-driven light
   stays green for ever the moment the room stops playing, which is exactly the
   twenty minutes it exists to report — so both views recompute it on
   `liveAnalysisTimerTick` as well as on `liveAnalysisUpdate`. Dropping the tick
   refresh fails 1 test; dropping the update refresh fails 1.

4. **The thresholds follow the analysis window** rather than being constants:
   green up to `windowSeconds + 2 * stepSeconds`, amber to
   `windowSeconds + 6 * stepSeconds` (20 s and 40 s at the live defaults). One
   missed cycle is ordinary — a bar of unison, someone ordering a drink over
   the melody — and a light that flickers through a set that is going fine is
   one nobody reads. A fixed 20 s would mean something quite different at a
   30 s window.

   40 s to red, not 50: judged against a real session. The red says the tune
   has probably ended, and by three quarters of a minute of nothing that is
   already the likelier reading — a light that is late saying so is no more
   use than one that never does. **The relative form of the tests hides a
   change to these multipliers**, since every other case is written against
   `freshnessLimits()`; one case pins the concrete 20 / 40 so a future tweak
   has to be deliberate.

**It is derived from `_windowMatches`, never tracked in a field.** A field
written by the analysis loop survives a rejection, so the light would stay
green for a tune the user has just told the app was wrong; deriving it means a
rejection and a restored session both move it for free.

**In the follow-score overlay the LED keeps moving while FROZEN**, which is a
deliberate exception to "the freeze is total". Everything else in that header
is a readout *about the pinned tune*, and freezing exists so those can be read
without moving. This one is about the room, and a frozen view whose light has
gone red is precisely the state the user needs to be able to see.

`followingFlag`'s static green ● is gone. It was always green — it meant
"auto-switching is on", not "this is right" — and read as a confidence light
that never changed. Two dots side by side, one permanently green, would be
worse than none.

Tests: `app/test/detectionFreshness.test.mjs` (14, the rule itself), four cases
in `liveAnalysisReject.test.mjs` for the service getter, three in
`sessionStatusBar.test.mjs` and one in `liveScoreFollowComponent.test.mjs` for
the wiring the pure tests cannot reach.

### Freeze in the follow score view (August 2026)

A pin button in the `LiveScoreFollow` header, to the right of the (i), holds the
current tune on screen. It lasts until unfrozen or until the overlay is closed —
it is not carried across a reopen via `setLastShown`, because a view silently
pinned to a tune that stopped being played some time ago has nothing on screen to
explain itself.

**The freeze is total, not just "don't switch tune".** `resolveFollowTarget` takes
a `frozen` flag and, when set, returns the previous target untouched: the match
score does not tick, and the override dropdown does not re-populate from what is
being played now. The point of freezing is to stop the view moving while you read
the dots off it, and those readouts move for the same reason the score does. It
also means a frozen tune survives the detections list clearing — the tune you
pinned does not vanish because the room went quiet.

**Unfreezing has to re-resolve explicitly.** The `detections` watcher only fires
when the array changes, and while frozen every one of those ticks was discarded,
so on unfreeze the component calls `_resolveFromDetections()` itself — otherwise
the view sits on the frozen tune until the next tune change and unfreeze looks
broken. That method is the watcher's body, extracted so both callers share it.

**The frozen state is announced in both footer layouts.** The footer has two
branches — the override dropdown plus a bare clock when the tune has
alternatives, a hint line otherwise — and the first one carries the only footer
text in that layout, so it needs the `Frozen · ` prefix too. Putting it only in
the hint line announced the freeze everywhere except the one layout where the
override dropdown is on screen.

Six cases in `liveScoreFollow.test.mjs` for the resolver (removing the `frozen`
early-return fails 5 of them; the sixth deliberately pins the *old* following
behaviour when the flag is omitted), and six in
`liveScoreFollowComponent.test.mjs` for the wiring the resolver tests cannot
reach: that `frozen` is passed on every tick, and that `toggleFrozen` re-resolves
on the way out. The latter follows `tuneBackgroundDialog.test.mjs` — lift the
SFC's `<script>` block, rewrite its imports to fakes, drive `data()`/`methods`
against a fake `this` with no Vue runtime — but keeps `liveScoreFollow.mjs`
real, since it is the far side of the wiring under test. Verified by mutation:
dropping the `this.frozen` argument fails 3, and making unfreeze skip the
re-resolve fails 2.
