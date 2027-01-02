# Sessions

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

### Sessions: planning and leading from a plan (November 2026)

"Session Tools" is now **Sessions** (label only; the route is still
`/session-analysis`). A session is ONE record however it begins: the page's single **New session**
action asks for a name, then **Start capturing now** or **Plan first** (the
header is one action row: New session · Open a session · Import recording).
Under the actions, ONE strip names the session on screen, with a status chip
(Capturing / Paused / Planned / Past) and that session's own controls; below
it, **Plan | Played** tabs (kept mounted with `v-show`, so the recording
player's slot survives a switch). Live view is in the app bar and first in the
drawer, not on this page.
A session can be **planned ahead** (Plan first,
`store.createPlannedSession`): a `liveSessions` record with `planned: true`,
`tunes: []`, and only a NAME — its date, time and place are taken when capture
starts (`startedAt` holds when it was planned until then, for sorting and the
rules). It carries an ordered
`plan` of tunes and set blocks (`js/sessionPlan.mjs`), filled from Favourites
(tag → select all → *Add to session*), Sets, a tune's sets menu and search
results, all through the one `AddToSessionDialog` (`showAddToSession`).
"Start this session" captures INTO the planned record
(`liveAnalysisService.start(w, s, { plannedSession })`: same id and name,
`startedAt` = now, `planned: false`).

- **The plan is not the live service's.** `_persistSession` rebuilds the
  record from the fields it owns, and `upsertLiveSession` used to replace the
  stored record, so a plan would vanish at the first checkpoint, on every
  device. `upsertLiveSession` now keeps the stored `plan` when the incoming
  record has none (merged inside the write queue, and the MERGED record is
  what is pushed). Plan edits go through `store.updateSessionPlan(id, fn)`,
  applied to the stored plan. Verified by mutation in `recordSync.test.mjs`.
- **Crossed off is derived, never stored** (`planProgress`): from the
  session's own tune list on every render, so rejecting or correcting a
  detection un-crosses it. Only the user's tap (`done: true|false`) is stored.
  A tune counts once heard for `userSettings.planMinPlayedSeconds` (default
  45 s, Settings → Sessions), summed over its rows.
- **Same tune, not same id**: same tune id, or a normalised name match
  (`js/tuneNames.mjs`: case, accents, "The", apostrophes, a trailing tune
  type) against aliases captured when the item was added. Names that are only
  a tune type ("Polska") never match. Tune ids never match across datasets,
  so this is what crosses off a Norbeck copy of a planned thesession tune.
- **A closed session can be continued** ("Continue this session",
  `liveAnalysisService.continueSession`): same record, its tunes kept, its
  plan still crossed off. Its window matches went with Close (they are local
  resume state), so they are rebuilt from the stored list
  (`windowMatchesFromTunes`, sessionAnalysis.js; tested to reproduce the rows,
  their audio and wall-clock spans), and the listening clock carries on from
  where it stopped. Not offered for an imported recording.
- **Dates are YYYY-MM-DD HH:MM, 24-hour, everywhere** (`js/dateFormat.mjs`);
  date only where the time means nothing (favourites, places, dataset dates).
  store.js and utils.js inline the same format because test harnesses load
  them with fixed import lists.
- **The page has two states: no session open (the list) or one open.**
  Opening Sessions cold lists the ten most recent sessions, grouped Planned /
  Past; a tap opens one, and the strip's × closes it again — back to the list
  for a stored session, or a real Close (capture stops, after a confirm) for
  the one being captured. "Record audio" and the advanced analysis settings
  are not on the start page: they are in the New session dialog, and record
  audio also on an open (live or planned) session's strip.
- About credits Tom Wyllie as the original author and links both sources;
  Feedback is explicitly for this fork. The original app's "not the stable
  release" banner (it tested for folkfriend.app, so it fired everywhere in the
  fork) is gone. `assets/qr-code.svg` encodes
  `https://folkfriend-petrush-fork.web.app` (verified by decoding it with
  macOS CoreImage; the old one encoded http://folkfriend.app).
- **A favourite can carry the user's own name** (`FavouriteItem.customName`,
  `store.setFavouriteCustomName`), set on the Tune page from the pencil
  beside the title (also still "Your name for this tune…" in a starred
  setting's sets menu, which is where nobody found it). The pencil renames
  the setting whose name is shown, else a starred one, else the opened one,
  which saving a name stars, since the name lives on the favourite
  (`renameTarget` — a COMPUTED; as a method it handed the dialog a function,
  `tuneRename.test.mjs`). It becomes the title with the
  database name first among the aliases. It syncs per favourite like
  `tempo`; the database name stays in `result.displayName`, shown in
  Favourites as "(also …)" on the title line. Favourites sorts by and filters
  on both, and a tune sent to a plan carries both names, so a detection under
  the database name still crosses it off. Not yet shown in the live view or
  sets. The Favourites row's add button is one menu: a set or a session.
- The plan is a list to pick from, not a queue: there is no "next" — the
  evening decides the order.
- The plan card filters by name, type and tag (display only; reordering is
  hidden while filtered). Tags are the user's own from Favourites and Sets,
  read at display time and never stored on the plan. There is deliberately
  no add-by-name box on the card: choosing a tune needs its score or its star,
  so adding is from Favourites, Sets, a tune's page or search results.
- Items store key, meter and type (not the ABC); previews look the ABC up
  (favourites, then the index) and share `js/abcPreview.mjs` with Favourites.
- No Firestore rules change was needed (`isValidLiveSession` checks only id,
  startedAt and tunes).

Tests: `sessionPlan.test.mjs` (15), 2 in `recordSync.test.mjs`, 2 in
`liveSessions.test.mjs`. ⚠️ Not yet tried on a device.

### Making sets from a session's tune list (November 2026)

The Session Tools tune table (live, saved and imported alike) has a checkbox
per tune, a select-all and **Make set (n)**, and splits itself into the sets
it was played in: a header row per run of two or more tunes, "Set 2 · 3 tunes",
with its own checkbox and **Save as set**. Both open the shared
`AddToSetDialog`, in played order, with the name ("<session> · set 2") and
notes ("From the session …") prefilled. Rows show the sets that already hold
the tune. Remove is an × icon now, to make room. Pure rules in
`js/sessionSets.mjs`.

- **A set is drawn as one frame** (January 2027): each run is its own `<tbody>`,
  a card on a phone, a side bar with gaps around it on a wide screen. Before,
  nothing told whether a heading belonged to the tunes above or below it, or
  that a lone tune after a set was outside it.
- **The heading's ▶ plays the set in the recording** (`playSet`, see `docs/sets.md`)
  and stops after its last tune. A set with a saved name shows only that name; one
  without shows "Set 2 · 3 tunes" (Petrus, January 2027).
- **The tune type on a row is looked up, not stored** (`loadTuneTypes`, worker
  `dancesFromTuneIDs`): from the index, else from a starred setting. Without either
  the row shows only its length.
- **A row names a TUNE, not a setting.** Its setting is whichever scored best in
  that window — near arbitrary for a tune with dozens — so the dialog takes a
  `tunes` batch, resolves each via `settingsForSetTune`, picks **a starred
  setting first**, then the detected one (`pickSetting`), and gives every row a
  setting picker. A tune with no score anywhere (index not loaded, not starred)
  is left out and named; the table greys out rows that certainly cannot go in.
  Membership chips are by tune for the same reason (`indexSetsByTune`).
- **Ticks are keyed on the row's rounded start** (`selectionKey`), because a
  live row's id carries its position and changes on every re-cluster that drops
  or merges an earlier row; a correction changes the tune. Ticks on a row that
  has gone are dropped; switching session or mode clears them.
- **Runs split on a gap of 45 s (`SET_BREAK_SECONDS`), measured on the WALL
  clock as well as the listening one.** The listening clock stops while
  paused, and pausing through the break between sets is what people do — so
  each window match is stamped `atMs`, clusters carry `startedAtMs`/`endedAtMs`,
  and **both merge paths combine them with `minDefined`/`maxDefined`** (an
  unstamped earlier cluster, i.e. a session resumed from an older build, must
  not wipe a stamped one). They are persisted on each tune; `savedTunes()` in
  the view must list them or one edit stops the session splitting. The rules
  accept any tune list, so no rules deploy is needed.
- **An unrecognised tune mid-set leaves a gap like a break and splits the run.**
  Runs are a suggestion; ticking across runs is the way round it.
- **Two rules start a new set: a new tune type, or a long gap** (Petrus,
  January 2027; mixed sets are very unlikely). The new type counts only after a
  pause of 5 s (`TYPE_CHANGE_BREAK_SECONDS`): with the music running straight on
  it is a mixed set, or a tune listed or recognised as the wrong type. Types
  come from the worker (`dancesFromTuneIDs`), else from a favourite. `tuneTypes`
  brings the sources' names together, and counts barndance, hornpipe and
  strathspey as one type and jig and slide as one (also decided by Petrus). A tune
  whose type is not known never splits a run. A mixed
  set the user has saved stays together when played in full.

Tests: `sessionSets.test.mjs` (10), `addToSetDialog.test.mjs` (6), 7 cases in
`sessionAnalysisView.test.mjs`, wall-clock merges in `sessionAnalysis.test.mjs`,
`indexSetsByTune` in `setMembership.test.mjs`, and a real-browser step in
`e2e/session-workspace.mjs`. Verified by mutation: no favourite priority,
listening clock only, keying ticks by row id, `savedTunes` dropping the span,
either merge dropping it, no tick pruning, and adding a scoreless tune as a
stub each fail.

Measured January 2027 on the two tagged sessions (97 detected rows, 34 tagged
sets). "Right" is a tagged set that comes out with exactly its own tunes; joined
and cut count places:

| | right | joined | cut | longest run |
|---|---|---|---|---|
| 45 s gap alone (before) | 18 | 8 | 3 | 8 tunes |
| 15 s gap alone | 26 | 2 | 6 | 6 |
| new type, or a 45 s gap | 26 | 1 | 8 | 6 |
| new type after 5 s, or a 45 s gap | 29 | 1 | 4 | 6 |
| **the same, with close types as one** | 30 | 1 | 3 | 6 |

Where the type changed inside a set the gap was -6 to 2 s, apart from one of 10 s
and one where a tune was missed; between sets it was 6 s and up. 3 s and 5 s gave
the same result, 8 s joined one more. The order held with windows every 4 and 6 s
instead of 2. A limit of four tunes, splitting a longer run at its longest pause,
was tried and dropped: it cut in the wrong place on the one run it applied to.

⚠️ `e2e/session-workspace.mjs` (not in `test:e2e`) fails at its Dropbox step,
independently of this: its fixture caches audio as `blob`, which
`dropbox.js` has refused since September (only `data` bytes are trusted).

### Resumable sessions, Past Sessions, and syncing the play log (September 2026)

Two changes, in that order, both driven by the same complaint: "I was at a
session last week and I don't remember what was played."

#### Saving is not an action — one shared session workspace

**There is no Finish step required to make a session durable.** A session is a
record from the moment it starts, empty or not, and stays one until it is
explicitly deleted. "Finish" only ever meant "and now save it", which is a
promise the autosave was already keeping — so its real effect was to make users
believe an unfinished session had not been stored. What remains is **New
session** (save the current one, start a separate one) and, under Session
actions, **Clear tune list** (keep the session, empty its list) and **Delete
session**. The 300-session cap is gone with it: a log the user has not deleted
must not evict itself.

**Saved and live sessions are the same view.** Past Sessions is a searchable
picker over one shared tune table, so a stored session has the tune links,
favourite stars, alternative matches, per-row removal and export the live one
has, and editing one is the same gesture in both. Opening a stored session does
not stop background detection; "Current session" in the status bar returns to
the listening one. Names default to date plus the matching named place (no
reverse geocoding — the same coordinate/`matchPlace` route as sightings, so a
place named later still labels old sessions) and are user-editable, with
`customName` marking a name the app must stop regenerating.

`alternatives` are persisted per tune, which is what lets a stored session offer
the same dropdown; records written before that still show their chosen tune.
See `docs/session-workspace.md`, and `app/test/e2e/session-workspace.mjs` for
the browser test that seeds 240 sessions and drives the whole loop.

#### The lifecycle underneath it: Listen, Pause, New session

There were briefly two pause-shaped controls — one that released the microphone
and one that only stopped the analysis loop while capture kept running — plus a
"Clear" that both ended the session and sounded like it deleted it. That is not
a distinction a user in a pub can be asked to make, and the one that kept
recording was the surprising default. Now: **Pause** releases the microphone and
keeps the session, **Resume** is the same start path (it finds `sessionId` set
and continues appending), and **New session** files the current one away and
opens another. `clear()` is gone; `finish()`, `abandon()` and `deleteSession()`
replaced it, and every session transition is serialised so Resume cannot race a
New session or a delete.

**Listening is a background activity, not a mode.** The Session Analysis page
has three tabs, and switching between them is navigation: none of them stops the
microphone. A persistent session bar is rendered on ALL of them while a session
is open, carrying the state (Listening / Paused / Microphone unavailable),
elapsed listening time, tune count and the controls — otherwise the only way to
find out whether the app is still recording is to go looking for it. Live and
file analysis keep entirely separate results, progress and errors; they shared
one set of fields before, so starting one wiped the other's list and whichever
ran last decided what BOTH panels said. The shared backend already serialises
transcription behind `_withPCMBufferLock`, so running both at once is safe.

#### Stop is no longer a dead end

Live analysis had one lifecycle — Start, accumulate, Stop — and Stop was
terminal for the on-screen list. `stop()` never cleared `detections` itself, but
the only way back in was `start()`, which unconditionally reset everything, so
carrying on after a break meant losing the evening so far. That mattered most in
the case it was hit: **stopping to recover a microphone the OS had taken away**
is a normal thing to need on iOS, and it cost the user their list every time.

`liveAnalysisService.sessionId` is now the single source of truth for "is there
an open session". `start()` branches on it: null means a fresh session (reset
everything, mint an id), non-null means **resume** — `detections`,
`_windowMatches`, `elapsedSeconds` and the reject cooldowns are all left exactly
as `stop()` left them. Only the new `clear()` ends a session and nulls the id.

Three details that are easy to get wrong:

- **`stop()` queues its own flush, and does not wait for it** (changed November
  2026). `_maybeSaveSessionSnapshot` only writes on a tune *change*, so the tail
  tune's `endSeconds` is stale by however long it kept playing; `stop()`
  re-serialises the current detections. It must be *queued* before `stop()`
  resolves, because `finish()` calls `stop()` and then makes its own finalizing
  write to the same record; `_saveChain` keeps them in call order. It used to be
  *awaited* as well, which made Pause spin on the recording iPad late in a long
  session (every stored session plus several MB of resume state, behind any
  checkpoint in flight). The result shows through `saveState`.
- **Resume/Finish are offered on `sessionId`, not on `detections.length`.** The
  service resumes an empty session exactly as it resumes a populated one, so
  gating the button on having caught a tune made it lie: stopping before
  anything was recognised (including a denied microphone) showed "Listen &
  Follow" while the next tap would in fact resume. Found in the field, not by a
  test.
- **"Follow session" always ends on the score.** It is reachable from Search in
  every state, and it never lands the user on a screen needing another tap:
  nothing open starts a session, an already-listening one just shows the score,
  and a paused one is RESUMED on the way there. It is deliberately never
  disabled — monitoring or recording is exactly the state someone is in when
  they decide they want the dots.

  The one judgement in it is `RESUME_WINDOW_MS` (6 h). A session stays open
  until a new one is started, so the open session on Wednesday is still
  Tuesday's, and continuing it would append Wednesday's tunes to a record named
  and placed as Tuesday — which the user can only unpick row by row. Inside the
  window Follow continues the session; outside it, `startForFollow()` FINISHES
  the old one and starts a separate one. It refuses to start the replacement if
  that save failed, since a new session on top of an unsaved one is the one way
  to actually lose it. Recency is wall-clock `lastActiveAt`, not
  `elapsedSeconds`, which is listening time and stops while paused.

  `micService.startContinuous` tears down a one-shot recording pipeline first,
  so the button being always-enabled cannot leave two AudioContexts on one
  microphone.

- **A reload no longer loses the session.** `openLiveSession` (local-only, never
  synced) holds the raw window matches and the analysis options, which is what
  clustering needs to keep producing the SAME list rather than starting a second
  one beside it. `restoreOpenSession()` brings it back on load and offers Resume
  and Finish — it never opens the microphone, because listening again is always
  a deliberate act. A session stored by an older build has no options, so it can
  be read and finished but not extended, and says so.

#### Past Sessions

Every live session is auto-saved to IndexedDB (`'liveSessions'`, capped at 300)
as it happens — edge-triggered on the tail tune changing, the same rule
`_recordSighting` uses, because the loop runs every few seconds for hours and
saving per cycle would rewrite the record dozens of times an hour. A third mode
on the Session Analysis page lists them.

**The list the user sees is the list that is saved.** Three separate gaps had to
close for that to be true:

- **Corrections reach the service, not just the view.** Choosing a different
  tune for a row rewrites the underlying WINDOW MATCHES rather than the
  detection object — detections are rebuilt from those matches every cycle and
  their ids are not stable across a re-cluster, so anything recorded against a
  detection was gone within seconds and never reached Past Sessions.
- **Saving is not only edge-triggered.** The tail-tune-change edge misses a tune
  played for twenty minutes and misses every edit, because a removal or a
  correction changes the list without changing the tail. A debounced checkpoint
  covers both.
- **An empty list is a real edit once the session has a record.** `_persistSession`
  used to no-op on an empty list, so removing the last row left it in storage.
  Before the first successful write an empty list still means "nothing
  recognised yet" and is not worth a record — hence `_hasPersisted`.

**Failures are recoverable rather than silent.** `_persistSession` reports
`{ ok, error }` and drives a `saveState`, every write goes through one chain so
a checkpoint and a finish cannot land out of order, and — the important one —
**`finish()` does not close a session whose final save failed**. The in-memory
copy is the only copy at that point, so honouring the button press would be the
one unrecoverable thing this code can do. The bar shows the error and offers a
retry.

**Deleting the open session is refused rather than half-done.** The next
autosave would write it straight back, so the delete would look like it silently
failed; Past Sessions disables it and says to finish the session first.
`abandon()` exists for the other direction — tearing down a session the user HAS
deleted — and passes `flush: false` to `stop()`, because stop's normal flush
would write the deleted record back. *That was caught by its own test, not by
reasoning.*

**A dead microphone stops analysis instead of repeating stale audio.** The loop
ignored `ensureMicHealthy()`'s result, so a capture that could not be reacquired
left the ring buffer frozen and the loop kept confidently re-detecting audio
from minutes ago — worse than no detection, because the list then claims tunes
that were not played. The loop now skips the cycle, `micLost`/`micRecovered`
reach the session bar, and there is an explicit retry that reacquires capture
without touching the session.

**History is recorded unconditionally, NOT gated by `geoTagDetections`.** That
setting is about location, and it was gating whether any record was kept at all,
which is why an evening could vanish entirely. It now controls only whether
`lat`/`lon` are attached — hence `_lastSavedTuneId` as a **separate** edge
tracker from `_lastSightingTuneId`, since `_recordSighting` returns early when
the setting is off and the session save must not.

#### Second review pass — the failures that were still invisible

Seven follow-up findings, each a case where the code looked right and did
nothing:

1. **`_dbSet` swallowed write errors, so the whole save-error path was dead
   code.** The tests missed it by faking a rejecting `upsertLiveSession()` — a
   layer that cannot fail in production. Session persistence now uses
   `_dbSetStrict`, and the failure tests inject at the **IndexedDB boundary**,
   which is where quota actually bites. `_withRecords` no longer substitutes
   `[]` for a failed READ either: writing a mutation on top of that turns one
   unreadable read into a wiped history.
2. **The checkpoint was never wired into normal listening**, only into edits —
   so a tune played for twenty minutes still stored nothing after its first
   cycle. It now runs on every update, with `CHECKPOINT_MAX_WAIT_MS` so a
   steady stream of updates cannot postpone it for ever (a pure debounce is
   reset by every update, and the loop produces one every few seconds — it
   would never have fired during exactly the long session it exists for).
3. **The sample rate is a single WASM global that capture and file decoding do
   not share** (44.1 kHz microphone, 48 kHz decode), and both set it OUTSIDE
   the PCM lock. Each job now declares its own rate and applies it inside the
   lock. The live loop re-reads it every cycle, because a recovery reopens the
   pipeline and can come back on a different one.
4. **Reload recovery was bypassed by the shortcut people actually use.**
   `?live=1`/`?follow=1` returned before the restore check, so the one-tap
   entry point started a second session beside last night's unfinished one.
   Restore now runs first on every route in, a finalized record (`endedAt` set)
   is rejected rather than reopened, and the restore is guarded against
   navigation and a concurrently started session.
5. **A quick Pause → Resume revived the old analysis loop.** `stop()` does not
   await an in-flight transcription, so it resolved into a loop that checked
   `isRunning` — true again after the Resume — accepted its stale result and
   carried on running beside the new one. A `_generation` token, bumped by
   every lifecycle transition and re-checked after every await, is what
   separates them. *Pinned by holding a transcription open across Pause→Resume
   and across Finish→new session.*
6. **"Retry microphone" honoured the automatic backoff**, so tapping it during
   a backoff window did nothing at all. `ensureMicHealthy({ force: true })`
   clears the backoff and refuses to join an in-flight passive check. `stop()`
   also releases the microphone BEFORE persisting — Pause is usually "stop
   listening to me", and it must not wait on slow storage.
7. **The session bar only existed on the Session Analysis page.**
   `SessionStatusBar` is rendered by `App.vue`, so status and Pause/Resume/
   Finish follow the user everywhere; it subscribes to the service directly
   rather than taking props. Search's "Stop monitoring" routed straight to
   `micService.stopContinuous()`, which closed the session's capture while the
   session still believed it was listening — it now goes through the session
   lifecycle. `micHealthy` lives on the service alone, which adopts mic.js's
   events and republishes them, so the bar and the session cannot disagree.

⚠️ **Microphone interruption recovery is still only tested against a fake.**
Everything above is driven by a scriptable `micService` stand-in; the real
paths — iOS handing the microphone to a call, a track that comes back live but
permanently muted — have not been exercised on a device for this change.

### Session Analysis: live by default, short blips dropped, wrong tunes rejectable (August 2026 — v3.12.0)

Three changes to the Session Analysis view and the live pipeline behind it.

**Live microphone is the default mode.** The view opened on the file-import
panel, which is the rarer case — the common one is pointing the phone at a
session that is happening now, and that took a tap every time. `liveMode`
defaults to `true`.

Saved file results still win: `created()` switches back to file mode when
`store.state.sessionAnalysis` holds an audio file or detections, because landing
on an empty microphone panel having just analysed a recording reads as the
results having been lost. That restore has to run in `$nextTick` — setting
`liveMode` queues the watcher that calls `resetResults()`, so a synchronous
restore would be wiped by it. `?live=1` still forces live regardless.

**A tune only ever heard for a few seconds leaves the list.**
`filterShortPastDetections` (`sessionAnalysis.js`, `MIN_PAST_DETECTION_SECONDS`
= 15) drops detections shorter than the threshold. Two properties matter and
both are pinned by tests:

- **The last entry is exempt, always.** It is the tune being played right now
  and every tune necessarily starts short — and the follow overlay reads exactly
  that entry to decide what to display, so filtering it would blank the score
  for the first fifteen seconds of every tune.
- **It runs BEFORE `collapseConsecutiveSameTune`, not after.** A dropped blip in
  the middle of a tune then lets the two halves either side of it merge into one
  row; filtering afterwards leaves the same tune listed twice with a gap where
  the blip used to be. `_recluster()` exists so the three steps cannot drift
  apart across the two call sites (the analysis loop and `removeDetection`).

It is display-only — the window matches are untouched, so a detection dropped
here reappears on its own once it has accumulated enough span.

**Live and file analysis share ONE detection pipeline** (September 2026).
The filter originally ran only in live mode; file analysis never called it.
`buildSessionDetections` (`sessionAnalysis.js`) is now the single path for both
— cluster → filter → `mergeConsecutiveSameTune` — and `SESSION_ANALYSIS_DEFAULTS`
the single set of options (`minTopScore` 0.45 — 0.40 since 1.5.0, previous-tune bias 0.15, no
silence gate). Rules, as decided by the user:

- **A merged row keeps its EARLIEST start**, and consecutive same-tune rows
  merge however long the gap — the gap is assumed to be the same tune. (Live
  used to advance the start to the latest cluster.)
- **`final: true` filters the last entry too**: a file fully scanned, or a live
  session at `finish()`. Until then the last entry is the tune playing now.
- **A single window at ≥ `STRONG_SINGLE_DETECTION_SCORE` (0.7) survives** the
  15 s rule, but only when `stepSeconds >= windowSeconds` — with overlapping
  windows a real tune always hits two.
- **File corrections are post-analysis only**: the tune and time fields are
  disabled while scanning, and a removal after the scan does not re-emit,
  because an emit rebuilds every row and discards the user's edits. 15 s is chosen
against the live defaults (10 s window, 5 s step): one spurious match spans 10 s
and two consecutive ones span exactly 15 s, so the threshold separates a
one-window fluke from something that was actually played.

**A wrong tune can be rejected from the follow view.** A thumbs-down button in
the `LiveScoreFollow` header calls `liveAnalysisService.rejectTune(tuneId)`,
which drops the detection (so it leaves the session's tune list too) and reverts
the display to the previous detection.

Four things this needs that are not obvious:

1. **A cooldown, or the button does nothing.** The same seconds of audio are
   still in the ring buffer and still match, so without suppression the rejected
   tune is back on the next cycle. `REJECT_COOLDOWN_SECONDS` is 120, applied by
   `_withoutRejectedTunes` at the *results* level so the next-best candidate is
   promoted rather than the whole window being discarded. Deliberately not
   permanent (a tune genuinely played later must still be findable) and
   deliberately not refreshed on each suppressed match, so the rule stays "two
   minutes" — something a user can predict.
2. **Rejection loops over the trailing clusters of that tune, not just one.**
   Two clusters of the same tune too far apart to merge are shown by
   `collapseConsecutiveSameTune` as *one* row spanning only the later one, so
   `removeDetection` drops only the later cluster's matches and the earlier one
   becomes the new tail — leaving the overlay on the same wrong tune, looking as
   though the button did nothing. Anything with a different tune after it is a
   separate hearing and stays.
3. **It rejects `detectedTuneId`, not `tuneId`.** After a manual override those
   differ, and what the user is disagreeing with is what the *analysis* said.
4. **It unfreezes and re-resolves from the service's own list.** The resolver
   discards everything while frozen, and the `detections` prop only catches up
   on the next render — so a rejection made while frozen, or resolved from the
   stale prop, would not move the view.

**One tap from the home screen to "what is being played".** Starting a session
and getting the score on screen took three taps (Follow session → Start Live
Analysis → Follow Score), which is two too many when the tune has already
started. The Search screen's button now links to
`{ live: '1', follow: '1' }`, and `?follow=1` makes the view start listening and
open the score itself. The same action is on the view as the primary
**Listen & Follow** button, with "Listen without score" kept beside it.

Four things the auto-start needs:

- **It is retried from `indexLoaded`, not dropped.** Arriving from a cold start
  the tune index is usually still loading, so `canAnalyze` is false and a
  fire-once auto-start would silently do nothing — the single worst outcome for
  a one-tap entry point. `_autoFollowPending` holds the request.
- **It is deferred one `$nextTick`** so the view is painted before the
  microphone is opened; a permission refusal has to land on a rendered page.
  `beforeDestroy` clears the pending flag, because the eventBus unsubscribe does
  not cover a callback already queued on that tick.
- **The score only opens on success.** A full-screen overlay over a microphone
  that never opened hides the error explaining why.
- **An already-running session just opens the score**, having nothing to start.

⚠️ Auto-starting `getUserMedia` after a route change is not a user gesture. Once
permission has been granted it resolves without a prompt, which is the normal
case for an installed PWA, but a first-ever run on iOS may be refused — it
degrades to the error alert plus the manual button, i.e. the previous behaviour.

Tests: `filterShortPastDetections` in `sessionAnalysis.test.mjs` (loaded via
`test/helpers/loadSessionAnalysis.mjs`, which rewrites the module's two aliased
imports so node can load it), `liveAnalysisReject.test.mjs` (10 cases driving
the real service with its browser imports faked), and four cases in
`liveScoreFollowComponent.test.mjs` for the button wiring, and
`sessionAnalysisView.test.mjs` (14 cases) for the view's whole startup path —
default mode, the saved-file restore surviving the `liveMode` watcher, and every
branch of the `?follow=1` auto-start. Verified by reinstating each bug: removing
the filter fails 2, removing the cooldown fails 3, rejecting only the latest
cluster fails 1, dropping the unfreeze / re-resolve fails 2, defaulting to file
mode fails 8, dropping the `indexLoaded` retry fails 2, restoring synchronously
fails 1, opening the score on a refused microphone fails 2, and leaving the
pending flag set on destroy fails 1.

The folkwiki default change above is covered in `aiSummaryStore.test.mjs`
(the file that already owns the `userSettings` load path): reverting the
default fails 1 and dropping the legacy preservation (`_datasetsFor`) fails 2.
The `resolveDatasetSelection` cases went with the migration (November 2026).
