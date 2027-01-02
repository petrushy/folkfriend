# Other features

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

### User settings added

- `recordingTimeLimitSecs` (default: 10, range: 5–60) — max recording length before auto-stop. Note: the search algorithm is optimised for ~10s; longer recordings can reduce accuracy due to NW alignment scoring and quadratic query time.
- `aiSummariesEnabled` (default: false) — shows the (i) tune-background button. See "AI tune background notes" under Recent changes.
- `aiSummaryModel` (default: `claude-haiku-4-5`) — which model writes the note.

### Help/About page additions

- Tune dataset date derived from `store.state.tuneIndexVersion` (set in `backend.js` after `setupTuneIndex`). The version `v` is days since 2020-01-01; convert with `new Date((1577836800 + v * 86400) * 1000)`.

### Colour themes: Light, Dim, Dark (November 2026)

Settings → **Appearance**, saved as `userSettings.colorTheme`
(`'light'`, `'warm'`, `'dim'` or `'dark'`, default `'light'`):

- **Light** is the original look.
- **Warm** is cream paper with dark warm-brown text, so the score stays dark
  ink on paper. It is a LIGHT theme (Vuetify light mode, `isDarkTheme` false).
  Because Vuetify's light mode paints cards and the app background pure
  white, the `App.vue` override rules are written twice: once for
  `.theme--dark`, and once for `html[data-theme="warm"] .theme--light`.
  Light itself is left entirely to Vuetify.
- **Dim** is a soft charcoal ground with warm off-white text. It is
  deliberately lower contrast than Dark, and still AAA.
- **Dark** is a true black ground, which also saves battery on OLED screens.

How it fits together:

- `js/theme.mjs` holds the palettes and is pure. `services/theme.js` applies
  one. Dim and Dark both switch on Vuetify's dark mode with their own palette.
  Every theme sets all four palette keys, which is what restores Light's
  colours after Warm (a test pins it).
  The original #055581 blue is unreadable on black, so the dark themes use
  lighter primary colours.
- The theme also sets `--ff-*` CSS variables on `:root`. Hand-written component
  CSS must use them, not literal white or grey: `var(--ff-surface, #fff)`.
  A literal `white` background reads as a glaring box in a dark pub.
- Global rules in `App.vue` swap Vuetify's fixed dark greys for the theme's own
  grounds.
- **Scores need nothing.** abcjs draws in `currentColor`, so the notes follow
  the page's text colour. Do not pass `foregroundColor`.
- The theme is applied in `main.js` before the mount, and `index.html` paints
  the dark ground before any JS loads, so a dark theme does not flash white at
  launch. Those inline colours mirror `theme.mjs`.
- `applyTheme` accepts either the Vuetify instance from `main.js` (whose theme
  service lives on `.framework`) or a component's `this.$vuetify`. Setting
  `vuetify.theme.dark` on the instance silently does nothing.
- `theme.test.mjs` asserts WCAG contrast for every text colour on every ground
  in every theme. It caught Dim's muted text at 4.5:1 on its lighter panels.

⚠️ Not every hard-coded colour was converted. Fixed-colour indicators
(LEDs, session block colours, map markers) stay as they are on purpose. Some
`rgba(0, 0, 0, …)` borders remain and will look faint on dark grounds.

### Install page and drawer entry (November 2026)

The drawer shows **Install the app** at the bottom until the app runs installed,
and it opens `/install` (`views/Install.vue`). That page shows the steps for the
browser it detects, with every other platform under expandable panels so the
user can help a friend. `js/installPlatform.mjs` is the pure detection, tested
by `installPlatform.test.mjs`. An iPad that reports itself as a Mac is detected
by its touch points. In-app browsers (Instagram, Facebook, Gmail, an Android
WebView) get "open in a real browser", because they cannot install anything.
`services/installPrompt.js` catches `beforeinstallprompt` when it is imported,
which is before App mounts, because the event fires once and early. On Chromium
the page then offers a real **Install now** button. The service also listens for
`appinstalled` and for display-mode changes, so the drawer entry goes away
without a reload. ⚠️ The step wording for each browser comes from current
browser menus and has not been checked on each device.

### Played in sets with — set partners (November 2026)

A **"Played in sets with"** chip on the Tune view, and a playlist icon in the
`LiveScoreFollow` header, open one shared `SetPartnersDialog` (mounted in
`App.vue`, opened with `eventBus.$emit('showSetPartners', { tuneID, title })`)
listing the tunes most often played in a set with the one in focus — for
choosing what to play next in a session, and for building sets beforehand.
First step towards sets as a real abstraction.

- **The data is thesession's**: member tune sets plus recording tracks,
  counted by the data repo's `thesession_sets.py` and embedded in
  `thesession.json` as a top-level `sets` map (`tune_id → [[partner, in_sets,
  on_recordings, followed_by, preceded_by], ...]`, top 12). Only thesession
  tunes have it.
- **It never reaches WASM.** `splitIndexPayload` strips it into a
  `setPartners` sideband (with a `danceByTune` one for the tune type), so it
  rides the offline copy, the install path and every invariant above for free.
  `mergeIndexParts` takes a dataset's sets **only for its own tunes**, so an
  import cannot rewrite thesession's suggestions. Rebuilt wholesale on every
  merge, like `datasetByTune`.
- `worker.setPartnersFromTuneID` resolves each partner against the LOADED
  index and drops what is not there.
- **Both directions come from the PAIR's own entry, never from the
  partner's list.** That list is cut to the partner's own top 12 and often
  lacks this tune, and reading "absent" as zero invented a direction for
  ~2,700 pairs (The Cock and the Hen → The Kid on the Mountain read "usually
  played after it" on 6 transitions each way). An entry without the fifth
  field gives `precededBy: null` — unknown — and `partnerDirection` claims
  nothing from one side alone.
- **Ownership applies to the one-dataset merge too.** `mergeIndexParts`'s
  fast path for a single part returned its whole partner map, so an import
  selected alone could supply suggestions for a thesession tune opened from a
  saved favourite. Both branches go through `ownSetPartners`.
- **The button re-asks when the index settles** (`indexStatusChanged` →
  `ready`/`unavailable`), not only on `indexLoaded`, which fires once on the
  first usable edge. Otherwise a Tune view opened on a cached copy without set
  data stays buttonless after the background update that brings it. Every
  check supersedes earlier ones, same tune included; the counter initialises
  inside the method because the immediate watcher runs before `created()`.
- **Ordering is `js/setPartners.mjs`**: starred tunes first, but only when
  *commonly* played with this one (≥ 15 % of the strongest partner, floor 3);
  then by `in_sets + on_recordings`, ties by tune id. "Usually played
  after/before it" is shown only when one direction is ≥ 2× the other and seen
  ≥ 3 times.
- The button hides itself for a tune with no partners (every folkwiki tune),
  rather than opening an empty list.
- **`<router-view>` is keyed by `fullPath` for the Tune route only**: Tune.vue
  loads in `created()`, so jumping from one tune to a partner reused the
  component and left the previous tune on screen.

Tests: `setPartners.test.mjs` (11), `setPartnersDialog.test.mjs` (4, the
stale-answer race), `setPartnersButton.test.mjs` (5), 6 cases in
`tune-index-install.test.mjs`. Verified by mutation: dropping the own-tunes
guard (either branch), leaving `sets` in the WASM payload, dropping the
dialog's stale-answer check, reading the reverse as zero, not guarding an
unknown reverse, no re-check on a status change, an uninitialised counter and
no generation guard each fail. The direction and ownership bugs were found by
an outside review (Codex), not by the original tests.

⚠️ Needs the data repo's thesession v2505+ deployed to show anything.

### Favourites view took seconds to populate (August 2026)

On an older iPad the Favourites view sat blank for several seconds before
anything appeared. Nothing was slow about *loading* the data — `getFavourites`
is a single `idb-keyval` read of one array — it was all rendering, in one
synchronous pass, before the first paint.

**The dominant cost was engraving every ABC preview.** `FavouriteRow.abcSvg` is
a computed that calls `ABCJS.renderAbc` and hands the result to `v-html`, so it
ran inside the render that was supposed to put the view on screen. Measured in
headless Chromium on a desktop-class machine, one preview is ~3.8 ms and
produces several hundred SVG nodes; an older iPad is several times slower again,
so a few hundred favourites is seconds of blocked main thread before a single
row is visible — for scores that are almost all below the fold.

Two fixes, and they compose: the first cuts what each row costs, the second cuts
how many rows there are.

1. **A row only engraves once it is near the viewport.** `FavouriteRow` observes
   itself with an `IntersectionObserver` (400 px of lookahead) and
   `showAbcPreview` now requires `inView`. The gate is one-way — a row that has
   been engraved keeps its score rather than re-rendering every time it scrolls
   past.

   The gate has to be on `showAbcPreview`, which is what the `v-if` reads,
   *because* the engraving is a computed: a computed costs nothing until
   something reads it, and `v-if` short-circuits the `v-html`. Anything that
   reads `abcSvg` from outside that `v-if` puts the whole cost straight back,
   which is why `favouriteRow.test.mjs` counts calls into a faked ABCJS rather
   than asserting on the shape of `showAbcPreview`.

2. **The list renders a budget of rows and grows it on scroll**
   (`app/src/js/rowWindow.mjs`, `INITIAL_ROW_BUDGET` 24, `ROW_BUDGET_STEP` 24).
   Even with no preview a row is a `v-checkbox`, a `v-menu`, two `v-btn`s and a
   `TuneBackgroundButton`; a few hundred of those is its own delay.

   A sentinel element below the last row grows the budget when it scrolls into
   view. **The observer alone is not enough**: it only fires on a threshold
   crossing, and a sentinel that is already on screen and stays there never
   crosses anything, so growth would stall with the viewport half empty. Hence
   `_fillViewport()` in `updated()`, which re-checks the sentinel's position and
   grows again — one step per animation frame, so what is already rendered gets
   painted before the next batch is built. Growing in a tight loop would just
   reproduce the freeze.

Rules the tests pin, each verified by reinstating the bug:

- **Windowing never loses a row.** Growing the budget far enough must reproduce
  the unwindowed list exactly, and `hasMore` is true for exactly as long as
  something is held back. A window that silently dropped the last group would
  look identical on screen to a short list.
- **A collapsed group costs no budget.** It renders nothing, so charging it
  would leave every group below it stuck empty — collapse the top group and the
  rest of the list disappears. Its rows are still carried through, because the
  header shows their count and the group checkbox selects them. Removing the
  exemption fails 1 test.
- **Only *rendering* is windowed.** Selection, select-all, the tag/place chip
  counts, sharing and export all still run off `allRows` / `filteredItems`, so a
  row that has not been rendered yet is never an excluded one. This is the
  property that makes the whole thing safe to do.
- **Changing the filter, grouping or sort resets the budget**, since it changes
  what is at the top; otherwise a user who had scrolled to row 200 and then
  typed a name filter keeps paying to render 200 rows of a three-row list.
- **No `IntersectionObserver` means the old behaviour, not a broken list.** The
  row starts `inView` and `rowBudget` goes to `Infinity`. Slow, but never a list
  the user cannot scroll to the end of.

Also removed a wasted render pass: `FavouriteRow` measured its own width in
`$nextTick` + `requestAnimationFrame`, so every row rendered once knowing
nothing about its width and again a frame later. It is measured synchronously in
`mounted()` now (the element is already in the DOM), with the deferred read kept
as a safety net for a row that is not laid out yet.

**Not done: virtualising the list** (rendering only the visible window and
recycling rows). It would cap the cost rather than defer it, but it fights the
four grouping modes, the collapsible headers and the variable row height, and
progressive rendering plus the visibility gate already moves the expensive work
off the critical path. Worth revisiting if someone reports slowness while
*scrolling* rather than while opening the view.

Tests: `app/test/rowWindow.test.mjs` (13 cases, the pure budget arithmetic) and
`app/test/favouriteRow.test.mjs` (6 cases, the visibility gate — same
lift-the-SFC harness as `tuneBackgroundDialog.test.mjs`, with ABCJS faked so
engraving calls can be counted).

### ABC thumbnails in search results (April 2026)

**`app/src/components/ResultRow.vue`** — Search result rows now show an ABC score preview thumbnail, matching the `FavouriteRow` pattern.

- `loadedAbc` reactive data property: pre-populated from `result.setting.abc` when the worker pre-attaches it (transcription results), otherwise lazily fetched via `ffBackend.settingsFromTuneID`.
- `ResizeObserver` tracks row width; thumbnail shown only when row ≥ 480 px (constant `ABC_PREVIEW_MIN_ROW_WIDTH`).
- `abcSvg` computed: strips chords/tempo, filters to voice 1, clips to 4 bars, renders via ABCJS at scale 0.65.
- **`app/src/views/Results.vue`** — fixed striping CSS selector from `.resultsTable > a:nth-child(odd)` to `.resultsTable > div:nth-child(odd)` (ResultRow root is a `div`).
- **`app/src/services/worker.js`** — `runTranscriptionQuery` and `runNameQuery` now re-attach ABC strings from `abcStringBySetting` to results that have a `setting_id`.

### Web app: per-setting source links (`app/src/views/Tune.vue`)

Each expansion panel in the Tune view has a "Source" chip in the header, linking to:
`https://thesession.org/tunes/{tuneID}#setting{settingID}`
The chip is only visible when that panel is expanded.

### Web app: Favourites feature

Users can star individual settings to save them to a persistent Favourites list.

**New files:**

- `app/src/views/Favourites.vue` — list view, navigates to Tune on row click
- `app/src/components/FavouriteRow.vue` — row with amber star button to un-star

**Modified files:**

- `app/src/js/schema.js` — added `FavouriteItem` class (same shape as `HistoryItem`)
- `app/src/services/store.js` — added `getFavourites`, `addFavourite`, `removeFavourite`, `isFavourite`; favourited setting IDs are cached in a `_favouriteIDs` Set to avoid per-row IndexedDB reads
- `app/src/components/ResultRow.vue` — star button alongside each result row (outside the router-link so it doesn't trigger navigation)
- `app/src/views/Tune.vue` — star icon in each expansion panel header, left of the chord icon and Source chip; only visible when the panel is expanded
- `app/src/router/index.js` — added `/favourites` route
- `app/src/App.vue` — added Favourites nav entry

**Data model:** Favourites are stored in IndexedDB under the key `'favouriteItems'` as an array of `FavouriteItem` objects: `{ result: { settingID, setting, displayName }, timestamp }`.

**Type convention:** `setting_id` / `settingID` is consistently an integer throughout. Prop types in `ResultRow`, `FavouriteRow`, and `Tune.vue` are all `Number`.

### Favourites: Source and Has chords (January 2027)

Two more filters beside Type and Key (`js/favouriteFacets.mjs`). Source is OR
within itself and AND with the rest, and is offered only when the favourites
come from more than one source. An old favourite with no `dataset` label is
placed by its tune id (`datasetForTuneID`).

"Has chords" and the chord symbol on a row both use `hasChords` from
`js/chordVersion.mjs`, as the Tune page does, so the three never disagree. It
looks at the starred setting only, not at other versions of the tune.

Each filter menu is wrapped in its own `<div>`. Vuetify puts a `v-menu`'s
activator beside the menu rather than inside it, so chips added and removed in
the same flex row left the bar in a shuffled order.

### Metronome (January 2027)

The metronome icon in the app bar (`MetronomeButton.vue`) opens a small panel:
start/stop, tempo, meter and **Speed up**. It ticks on across pages until stopped. The metronome
icon beside a score's speed slider opens the same panel, set to that tune's meter
and the speed the score plays at.

- **It plays a file, not a timer.** `js/metronome.mjs` writes an hour of
  clicks at their exact samples and `services/metronome.js` loops it in an
  `<audio>` element. Page load, a search or a throttled tab cannot move a
  click. Do not replace it with `setInterval`, or with Web Audio, which iOS
  stops when the screen locks.
- Click times are rounded from the exact time, never added up.
- Where the file starts again there is a gap: 11 ms in Chrome, 1.4 s in the
  iOS 18.5 simulator. Hence an hour, in 8-bit samples at 11 kHz (40 MB).
- A new tempo or meter makes a new file, which starts on beat one.
- **Speed up** starts at the main tempo, goes `step` faster after every `bars`
  bars, and stays at the top. The rise is written into the file too. A slow
  rise can last hours, so it is split into files of about an hour that
  end where the tempo changes, each started by the `ended` event of the one
  before. Stopping and starting, or changing a setting, begins it again.
- The icon flashes on the beat, more on the first of the bar. Every frame it
  reads the sound's own position (`beatLight`) and writes a CSS variable, past Vue.
- 1/4 is the plain tick, with no accent; there **Speed up** counts ticks.
- 6/8, 9/8 and 12/8 count dotted quarters. Additive meters (`2+2+3/16`) click
  each group, and the tempo counts the short one. Other odd meters click every
  note, because the data does not say how they divide.
- The lock-screen card is left to a session recording that is playing. The
  recording player sets its title and buttons again on every play, since the
  metronome may have taken them.
- Do not test in the iOS 26.3 simulator (seen on macOS 27.3): its web process
  crashes at random, even on a plain page with none of our code. 18.5 and 27.3
  are fine.
- The settings are this device's own (`localStorage` `'metronome'`).

Tests: `metronome.test.mjs`, and `npm run test:metronome` on the built app,
which records what Chrome really plays and measures the clicks.

### Tuner (January 2027)

A page in the menu (`views/Tuner.vue`): a dial that listens, and a button per
string that plays its note. Chromatic, the violin family, and some fretted
folk instruments (`INSTRUMENTS` in `js/tuner.mjs`).

- **Measuring** (`js/pitchDetector.mjs`): McLeod's normalised autocorrelation
  finds the period, then the same match is looked up as many periods away as
  still agree, which divides the error. Synthetic notes with overtones: under
  0.1 cent off at 20 dB signal to noise from a cello's C up, about 1 cent on a
  bass's low E. ⚠️ Not measured with a real instrument.
- **Not the Rust pitch tracker**: its bins are a third of a semitone. And not in
  Rust at all: a reading takes 1.2 ms in JavaScript (desktop), while the WASM
  worker can be busy with a search for seconds, which would freeze the needle.
- **Calm** (`PitchTracker`): another note must be read three times running, then
  a median of five and the 1 euro filter, which damps a resting pitch heavily
  and a moving one lightly. The number, the string and "In tune" each have their
  own hysteresis. Change these only with the wandering-bow and turning-peg tests.
- **Two strings bowed together** repeat at a note an octave below the lower one.
  `_isDoubleStop` recognises that by its missing overtones and shows nothing.
- **The temperament is always named**, with a line saying what it does, and
  every string shows its cents from equal. It was first shown for bowed
  instruments only, and nobody could tell what "Any instrument" used.
- **Temperaments** (`TEMPERAMENTS`): equal, pure fifths, just intonation in a
  key, quarter-comma meantone. Textbook ratios; the just scale's less settled
  notes are 45/32 (tritone) and 9/5 (minor seventh). Choosing an instrument sets
  its usual one: pure fifths if bowed, else equal.
- **A never moves**: the set pitch is A's in every temperament and key, and the
  other notes are placed around it. Chains of fifths run from E♭ to G♯.
- **The microphone is shared** (`js/tunerListener.mjs`): one that is open is read
  along with and left open, so it works in the middle of a session. If its owner
  closes it, the tuner opens its own. A search recording is waited for.
- While a tone plays, the tuner does not listen: it would hear only that.
- The iPhone engine used to send its audio four times a second, too slow for a
  needle; it now sends every buffer (`SessionCapture.swift`). It also forgets its
  listeners when it closes, so the tuner attaches again at every opening.
  ⚠️ Compiled, not yet tried on a device.
- The settings are this device's own (`localStorage` `'tuner'`).

Tests: `tuner.test.mjs`, and `npm run test:tuner` on the built app.

**References** (what each part rests on):

- Finding the note: Philip McLeod and Geoff Wyvill, "A Smarter Way to Find
  Pitch", Proc. International Computer Music Conference, Barcelona 2005,
  pp. 138-141. Listed with its PDF at
  <https://www.cs.otago.ac.nz/graphics/Geoff/tartini/papers.html>. We use its
  normalised autocorrelation and its "first peak close enough to the highest"
  rule. Our threshold is 0.93 of the highest peak.
- Background on the same method: Philip McLeod's PhD thesis, University of
  Otago, 2008,
  <https://www.cs.otago.ac.nz/graphics/Geoff/tartini/papers/Philip_McLeod_PhD.pdf>.
- Calming the needle: Géry Casiez, Nicolas Roussel and Daniel Vogel, "1€ Filter:
  A Simple Speed-based Low-pass Filter for Noisy Input in Interactive Systems",
  CHI 2012, pp. 2527-2530, <https://doi.org/10.1145/2207676.2208639>; explained at
  <https://cristal.univ-lille.fr/~casiez/1euro>.
- Looked at, not used: YIN, the other well-known method
  (<https://github.com/sevagh/pitch-detection> compares the two and finds them
  close), and a strobe display from phase differences
  (<https://github.com/dsego/strobe-tuner>).
- **Ours, with no paper behind them**: measuring the period many periods away,
  the double-stop test, the three-in-a-row rule, and every threshold. They were
  set on synthetic notes, so the tests are what supports them.

No code was copied from any of these.

### Tune playback without sound (January 2027)

On an iPad no tune made a sound, though ▶ changed to ⏸, while recordings and the
metronome played. Those two use an `<audio>` element; tunes use Web Audio.

- **The cause: in the iPhone app no note could load.** Capacitor's
  `WebViewAssetHandler` answers media files (`.mp3`, `.wav`, `.m4a`…) with a
  plain `URLResponse`, which a page sees as status 0, and abcjs accepts only
  200. `js/tuneSynth.mjs` loads the notes itself, accepts 0 when there are
  bytes, and puts them in abcjs's cache. The web app was never affected, and a
  test over HTTP cannot show it. **Any media file the app fetches from its own
  bundle has this.**
- **The audio session was never declared** either, so iOS would play tunes as
  "ambient" sound, which silent mode mutes (see "the iPhone's silent switch" in
  `session-audio.md`). `declarePlayback` does it now, for a score and for a set,
  but not while `micService.inUse`: `playback` does not allow capture.
- **abcjs remembers failed notes.** Its cache holds promises, rejected ones
  too, so one note that did not load once silenced every tune with that note
  until a restart. Reproduced in WebKit. `prepareSynth` forgets failed notes
  and tries once more. The cache is not exported, so it is imported from
  `abcjs/src/synth/sounds-cache.js`; `tuneSynth.test.mjs` fails if it moves.
- A failure was only logged, and the button still said ⏸. It is now shown under
  the score, and the button goes back to ▶. A tap while a tune is being
  prepared cancels it.

**Looping** (`TuneLoop` in `js/tuneSynth.mjs`): the repeat used to start when the
sound had ended, so after the last note's 0.2 s fade and after preparing the whole
tune again. Now the same buffer is queued on the audio clock for the moment the
last bar ends, always one time ahead. Do not go back to starting it from `onEnded`.

**The volume of each part** (the button with the sliders under a score opens a
popup): melody, chords and a metronome, from off to full. Full is abcjs's own level,
and the scale is squared, or the upper half would sound alike. The chords' slider is
there only when abcjs has a chord track for the tune: about 6,000 of 63,000 settings.
They and the count-in are one setting for every tune and set (Petrus, January 2027;
`js/playSound.mjs`, `services/playSound.js`), kept per device. Speed is not: it belongs
to the tune, is kept on a favourite, and starts at 100 % for other tunes and for sets.
One exception: when the saved setting would leave a tune silent (the melody off, and
no chords in this tune), the melody opens at full there, without changing the setting.
In a set that goes for the whole set. A change takes effect in the middle of the tune (`_replaceSynth`, which
the speed slider uses too), or on the next ▶ after a pause.
- The level is set in abcjs's `sequenceCallback`, and a part at zero is left out.
  abcjs cuts a note's volume down to a whole number, which would silence the lowest
  steps, hence `FINE` in `js/tuneSynth.mjs`.

**A metronome in the tune** (the third slider, off at first). Separate from the app's
metronome, but with its meters and its click. `js/tuneClicks.mjs` places the clicks
and mixes them into the tune's finished sound, so they cannot drift and a loop
repeats them. They are counted from the score's bars (`measureStart` in abcjs's
timings), because a pickup would put all of them off the beat. Short bars in a row
count as one bar when they add up to one; otherwise they lead into the next full
bar. A meter without a regular bar has no clicks, and no slider.

**abcjs's `TimingCallbacks` takes only whole tempos** (`parseInt`), so at any other
its times drift from the sound: the highlighted note lagged by the end of a tune.
`_createPlaybackTimer` asks for 60 and scales the times.

### Looping a part or a few bars, and the row of controls (January 2027)

Loop repeats the whole tune until something is marked: a part (A, B, ...) or the bars
between two taps in the score. Petrus tried it as a mockup on an iPhone first.

**Bars and parts** (`js/tuneParts.mjs`, pure):

- Parts come from repeat signs, double bars and `P:` lines: 94 % of thesession and
  97 % of folkwiki settings have them. Norbeck was not measured.
- Without them, eight-bar parts are guessed and shown as "A?". Where a tune has both
  the signs and a whole number of eights, its parts change on an eight in 97 %.
- Less than a bar between two signs is the pickup of what follows; a second ending
  belongs to the first.
- **A part is played with its repeat and both endings, a few bars only once**
  (`stretches`): bars 7-8 with two endings are played one way, then the other.
- **The beat goes on evenly from one time round to the next**: a mark that ends on a
  short bar is filled with a rest, and a pickup that no short bar makes up for is
  left out. Without that, every time round starts off the beat.

**The sound is made from the marked notes only** (`pass` in `prepareSynth`), not cut
out of the whole tune's, which would begin and end in the middle of ringing notes.
So `TuneLoop`, the metronome and the highlight work as before. It sets
`synth.flattened.totalDuration`, which is internal to abcjs: `tuneSynth.test.mjs`
fails if that moves. A change of mark while playing goes through `_replaceSynth`, as
a change of speed does, and goes on from the same note when it is inside.

**The count-in** comes before the start only. At first it came before each time round of a
loop, for no recorded reason; Petrus did not see the need. It is not part of the tune's
sound: `startAfterCountIn` plays the clicks as a sound of their own, a bar less the pickup, and has the audio clock start the tune after them, so neither a loop nor a
repeat in a set plays them again. Meanwhile the synth's position is negative; a pause
or a change of sound then counts in again. Going on after any other pause does not. In
a set, Play, Restart and Next count in, and the change to the next tune does not.

**The controls** are one row of seven buttons, with one panel above it at a time.

- On a tune's page (`docked`) they are fixed to the bottom of the screen, so that a
  panel opening does not move the buttons under the finger. In a set, with several
  scores, they stick to the bottom while their score is there.
- Docked, the element is **moved to the top of the app** (`_placeControls`). Petrus
  saw no bar on a tune with many settings until a second was opened, while Chromium
  and WebKitGTK showed it: fixed inside the expansion panels is not to be relied on.
  A closed setting keeps its (hidden) row.
- **One setting is open at a time**, or nothing says which one the row plays (Petrus
  asked for it). Opening another closes the first and stops its sound and its
  Follow; a recording is the tune's and plays on.
- They keep clear of the mini player through `--ff-mini-player` (App.vue).
- Restart took over from Stop; while paused it does what Stop did.
- With Speed or Sound open over a loop, Loop goes back to the loop's settings; the next
  tap switches it off.
- Bars can be tapped only while Loop is on, so a tap is never a surprise.

**A recording of the tune** (`RecordingControls.vue`, `js/recordingLoop.mjs`) takes
the row over when the user picks Recording, which is there only when a saved session
has one. Choosing it plays nothing; going back to Score stops it. It has no sound of
its own: it drives the app's one session player (`sessionPlayerHost.js`).

- A recording has no bars, so the loop is marked by ear: Start here, End here, and
  arrows of half a second. The mark is read from the audio element, not from
  `currentSeconds`, which can be a quarter of a second old.
- The time line covers the tune and 15 s on either side (`stretchAround`), because
  the detector can be late at both ends, but never reaches into a hole.
- **A loop set here has `within`**, and a seek inside that keeps it: past its end the
  recording plays on, so that a later End here can be tapped. Loops set on the
  session page have none and work as before.
- With Loop off it pauses at the end of the stretch. On other pages it plays on.
- Follow is `services/recordingPosition.js`, as in the live view, and leaves the
  reader alone while the live view is open.
- `playerHost.onTune` hides the small player while this row stands for it.

Tests: `tuneParts.test.mjs`, `recordingLoop.test.mjs`, and on the built app
`npm run test:play-loop` and `npm run test:recording-line -- row`.

### Similar tunes: a tune in the other databases, and in its own (January 2027)

A **"Similar tunes"** chip (first called "Other libraries") on the Tune view (`OtherLibrariesButton.vue`) lists
the same tune as the OTHER loaded datasets have it: another setting, one with
chords, or what it is called there. It also lists other tunes of its OWN dataset
with a very similar melody. Looked up only when tapped.

- **Names are not enough.** Of 7,235 folkwiki names, 123 also occur in
  thesession, and some of those are two tunes with one name. So it goes by
  melody too: Brännvinsdans is The Bristol, Näckens vals is Näcken Valsen.
- **The recogniser is not used for it.** `query/similar.rs` is a separate
  comparison, because written collections differ in what audio does not: it
  ignores the key and the rhythm, and compares phrase by phrase so parts may be
  repeated or ordered differently. It changes nothing in detection, so `VERSION`
  was not bumped.
- **The dataset filter is the caller's.** Rust does not know which dataset a tune
  is from; `worker.otherLibraryMatches` passes the candidate tune ids.
- **The thresholds are measured** (`cargo run --release --example
  similar_tunes`, about a minute). The chance column searches thesession for
  608 folkwiki tunes played backwards, which nobody has written down:

  | score | two settings of one tune | folkwiki tune has a match | chance |
  |---|---|---|---|
  | 0.55 | 82 % | 14.4 % | 8.1 % |
  | 0.60 "similar melody" | 77 % | 7.5 % | 3.0 % |
  | 0.70 "same melody" | 64 % | 3.1 % | 0.7 % |

  So "similar melody" is a suggestion to listen to, and a true match with very
  different ornaments can be missed.
- **Its own dataset is held to a stricter rule** (`OWN_LIBRARY_MELODY` 0.75, by
  melody only, never the open tune). It is for one tune entered twice under two
  names: Muile Nam Mòr-bheann is also there as Mull of the Woods. Measured on about 400 tunes
  of each dataset (`--example similar_tunes -- own`); chance is the same tunes
  played backwards:

  | score | thesession | chance | folkwiki | chance |
  |---|---|---|---|---|
  | 0.60 | 24.1 % | 7.0 % | 31.6 % | 2.2 % |
  | 0.70 | 11.4 % | 1.5 % | 23.2 % | 0.2 % |
  | 0.75 | 6.7 % | 0.5 % | 21.2 % | 0.2 % |
  | 0.80 | 4.2 % | 0.2 % | 19.0 % | 0.0 % |

- A name carried by more than five tunes there ("gan ainm") is not used.
- Only datasets in use are searched. The list says which ones, so an empty answer
  is not read as "nobody has it".
- It compares the setting that is open, so another setting can find more.
- **Search results name each tune's database** (`ResultRow.vue`), after its type
  and key. A name search returns no setting id, so the worker must label those
  results by tune id, or an imported database would be shown as Folkwiki.

### Introduction on the first launch (January 2027)

`components/IntroDialog.vue`: nine steps (find a tune, live view, playback,
favourites, tags, sessions, recordings, sync, tune
databases), shown once on a new device and again from Settings →
Introduction. The texts are in `js/intro.mjs`.

- **Only a device never used before gets it unasked.** `checkIntro`
  (`services/intro.js`) runs in App's `created`, before this launch stores
  anything, and looks for saved settings, a seen News post or any IndexedDB key.
  If that cannot be read, nothing is shown.
- `localStorage.intro` is `due` until it is finished or skipped, then `seen`. So
  closing the app halfway shows it again next time.
- It opens by itself only on the Search page. A shared link to a tune shows the
  tune first.
- The pictures are drawn with the app's icons, not screenshots, so a redesigned
  page does not make them wrong. The texts name buttons: check them when one of
  those moves.
- A browser test with a fresh profile and no seeded data has the introduction on
  screen. Seed `userSettings`, or set `intro` to `seen`.

- Recording one tune from the live view needs a running session
  (`captureTune`), so that step starts from a session.

Tests: `intro.test.mjs`, and `npm run test:intro` on the built app.

### News page (January 2027)

`/news` (`views/News.vue`) lists dated posts, newest first. Petrus wanted users to
hear about new features without having to look in About, so an unseen post shows in
three places: a dot on the menu button, a **New** chip on the menu's News entry, and
one line on the Search page that can be closed. Opening News or closing the line
clears all three.

- The posts are in `js/news.mjs`, part of the build. They work offline, and a post
  arrives together with its feature, in the web app and in the iPhone app alike.
- "Seen" is the highest post `id` shown, kept per device (`services/news.js`).
  Ids only go up. Dates would not do: two posts can share a day.
- A device that has never opened the page gets only the newest post as new.
- The posts before January 2027 were written afterwards from the merged pull
  requests, dated by when the last feature in them went live.

Tests: `news.test.mjs`.

### Back, the menu and scrolling (January 2027)

One rule for every page, in `js/navigation.mjs` (made in `router/index.js`):

- **The menu is on every page.** On a phone it used to be replaced by the arrow
  on a tune, so the menu could not be reached from there.
- **The arrow shows when there is a page of the app to go back to**, or when the
  page has a parent (`parentOf`). With nothing behind it, as for a tune from a
  shared link, it goes to the parent. It never leaves the app. It used to be a
  plain `router.back()`, which did nothing in a new tab and went to the other
  web site when the visit started there.
- **A page opened from the menu, or Search from the magnifier, is a new start**:
  no arrow.

Each history entry carries `ffDepth` and `ffPrev` in `history.state`, so this
survives a reload. Pages no longer say which kind they are: the old
`childViewActivated` / `parentViewActivated` events were missing from Sets,
Results, Notes and Install, which then showed whatever the last page had left.

- Use `navigation.goUpTo(location)` for a button such as "All sets". Pushing the
  list instead makes Back bounce between the list and the set.
- Back from the browser or phone closes an open live view (`LiveViewHost`) and
  keeps the page under it. Dialogs do not do this.
- `scrollBehavior`: a page that is opened starts at its top; one returned to gets
  its scroll back. Without it a tune opened from far down Favourites kept that
  scroll. Lists build rows as they are scrolled, so restoring works its way down.
- **A tune holds the version asked for at the top** for two seconds while names,
  places and scores above it load (`_revealOpened` in `Tune.vue`), until the
  page is touched. Before, only the fourth version and later were scrolled to,
  and opening any other version scrolled back to the first one.

Not covered: in Sessions, opening a session from the list and "Import recording"
do not change the address, so Back leaves Sessions instead of closing them.

Tests: `test/navigation.test.mjs`, `test/e2e/navigation.mjs`.
