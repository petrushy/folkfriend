# Working offline

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

## Offline architecture (rewritten July 2026 — v3.6.0)

The app is an offline-first PWA. If it has been opened once with a connection,
everything must work on a plane. This section is the contract; the code that
implements it is `app/src/services/tuneIndexStore.js`, `tuneIndexNetwork.js` and
the index state machine in `worker.js`.

### The three rules

1. **One durable copy of the tune index, in IndexedDB.** Not two.
2. **The offline copy always wins the race.** Load from disk, declare the app
   usable, *then* touch the network. The network never gates readiness.
3. **Index availability is a state machine that always settles.** No caller ever
   waits on something that might never resolve.

### What went wrong before (the plane incident)

The user opened the app before boarding and still had no tunes in the air, with
every favourite taking 15 s to open. Four independent causes:

- **The index was stored twice** — once in IndexedDB and once in the service
  worker's `folkfriend-tune-data` StaleWhileRevalidate cache. ~84 MB of origin
  quota for one 42 MB dataset, roughly doubling the chance the browser evicts
  the copy that actually makes the app work.
- **No fetch had a timeout.** Offline, `fetch` rejects fast; behind a captive
  portal (plane/hotel Wi-Fi) it hangs for the platform default. `setupTuneIndex`
  awaited it, so the app sat in "loading" indefinitely.
- **`loadedIndex` was a promise that never settled on failure** — by design.
  Every `settingsFromTuneID` / `runNameQuery` call awaited it and hung forever.
  `Tune.vue` worked around this with a 15 s race; that timeout *was* the 15 s
  per favourite. `ResultRow.vue` and `Search.vue` had no workaround at all.
- **A failed IndexedDB write was invisible.** The index loaded fine that session
  and there was simply no offline copy next launch.

### Reliability rules for the offline copy (learned July 2026, the hard way)

The offline copy is the entire reason the app works without a connection. It
must be treated as sacred:

1. **Never delete anything on a failure path.** An update that fails must leave
   the previous copy exactly as it was. `writeIndex` originally deleted the
   manifest *first* and deleted the payload on error, so an interrupted or
   quota-failed update destroyed a working copy — which the user only
   discovered the next time they were offline, i.e. when they could not
   possibly recover it.
2. **Payload first, manifest second.** IndexedDB `set()` is a single
   transaction: it commits or aborts, so a payload can never be half-written.
   The worst case with this ordering is a manifest naming the previous version
   while the payload is the new one — both complete and valid, costing one
   redundant update. The old ordering had a window with a payload and no
   manifest, which `readIndex` treated as "no copy" and then garbage-collected.
3. **A payload that parses is usable, full stop.** Never discard one because its
   bookkeeping looks wrong. A missing or mismatched manifest means "version
   unknown" (report `v: 0` so an update is attempted when online), not "throw
   the user's only copy away". The only state worth clearing is a payload that
   genuinely fails to parse.
4. **Usability is not pipeline status.** `indexUsable` is tracked separately
   from `indexStatus`. During a background update the status is `downloading`
   while the loaded index still answers queries perfectly — conflating the two
   made every query return empty for the duration of an update, which on a poor
   connection is minutes, on every launch.
5. **Test the invariant, not the implementation.** The bug that stranded a user
   in a pub passed every existing test, because those tests asserted what
   `writeIndex` did rather than what must remain true. `npm test` now walks a
   simulated interruption across *every* storage operation in an update and
   asserts directly: **if a usable offline copy existed before, one exists
   after, wherever the update died.** Verified by reinstating the old
   destructive ordering — 3 tests fail; with the fix, 21 pass. Any future
   rewrite of the persistence layer is held to the same property.
6. Automatic update checking can be turned off entirely (Settings → *Check for
   new tune data automatically*, `userSettings.autoUpdateTuneData`). With it
   off, the saved copy is only ever replaced by an explicit tap.
7. **A known-good copy is immutable until a replacement has proved itself**
   (August 2026). Rules 1–5 all cover an update that *fails*. They said nothing
   about an update that *succeeds at storing the wrong thing*, and
   `_downloadAndInstall` did `download → writeIndex → JSON.parse → load into
   WASM` — committing 42 MB to `ffIndexRaw` before anything established it was a
   usable index. Any 200 response that was valid JSON replaced the working copy:
   an error document, a captive portal's API reply, `nud-meta.json` from the
   wrong path, a truncated body that still closed its braces, a half-built
   dataset. The order is now:

   ```text
   download → JSON.parse → indexPayloadProblem → load into WASM → writeIndex
   ```

   **This was invisible for a whole session, which is what makes it the worst of
   the failures here.** During a background update the old index stays loaded in
   WASM and `_checkForUpdateInBackground` restores `READY`, so the app behaves
   perfectly until the next cold start — offline, when nothing can be done.

   `indexPayloadProblem()` (in `tuneIndexStore.js`) is the structural gate:
   settings and aliases objects, at least `MIN_PLAUSIBLE_SETTINGS` (100, against
   ~62k real) entries, and one sampled setting carrying string `tune_id` and
   `contour`. It samples rather than walks — the point is to reject documents
   that are not the tune index, not to validate 62k records. The floor is
   deliberately low: **a false rejection means the user can never update again**,
   which is worse than accepting an odd-but-small payload.

   The cost is holding the raw 42 MB string alive across the WASM load rather
   than releasing it just before, so peak memory during an install is higher.
   That trade is right: an OOM now fails *before* the write and leaves the
   previous copy untouched.

   `readIndex` applies the same check, so a bad payload written by a pre-fix
   build is cleared rather than kept forever. This narrows rule 3 — "a payload
   that parses is usable, full stop" — to "parses *and is shaped like a tune
   index*". Bookkeeping is still never grounds for discarding data; being a
   different document entirely is.

   **That read-side delete is gated on provenance**, because otherwise it
   reintroduces the very reasoning rule 8 forbids. It fires only when
   `manifest.schema === SCHEMA_VERSION` — i.e. *this* build's format, which is
   exactly the pre-validation-release case worth cleaning up. A manifest naming
   another schema, or no manifest at all, may be a **newer** format a later
   release wrote and this older client cannot recognise; that is not used, but
   it is not deleted either. Retaining it is free: `writeIndex` targets the same
   key, so the next validated download overwrites it regardless.
10. **Only one install runs at a time** (`_indexUpdateInFlight`). `_setupInFlight`
   could not cover this: setup fires the background update check *without*
   awaiting it (deliberately — readiness must never wait on the network) and
   then clears `_setupInFlight`, so tapping "Update offline copy" while the
   startup update was still downloading started a second install. Post-rule-7
   neither could store junk, but their writes interleave, and `ffIndexRaw` and
   `ffIndexManifest` are separate transactions — so the pair could end up
   crossed, a manifest from one install describing the payload of the other.
   `readIndex`'s byte-length check catches that only when the two payloads
   differ in length.

   A second caller **joins** the running install rather than queueing another:
   both want the same thing, and queueing means a second 42 MB transfer on what
   is usually mobile data. Which is also why `_snapshotIndexState` reads
   `_loadedIndexInfo` rather than `indexDetail` — a joiner takes its snapshot
   while the pipeline reads `downloading`, which carries no version, so
   restoring from `indexDetail` would report `v: undefined` on failure and blank
   the version display.
8. **Failing to consume the data is not proof the data is bad.** A cached copy
   that threw on `loadTuneIndex` used to be deleted on the spot, on the
   assumption that unloadable meant corrupt. On iOS the likelier causes are
   memory pressure, a worker killed mid-load, or a bug in that one build — all
   survivable at the next launch. It is now kept, the failure is recorded in
   `indexDetail.loadError`, and the app falls through to a download. A genuinely
   incompatible payload is not stuck forever: the next successful download
   replaces it, and rule 7's read-side check clears anything that stopped being
   a tune index at all.
9. **Status must never contradict usability.** `refreshTuneIndex`'s failure path
   asked `this.indexStatus === READY` *after* `_downloadAndInstall` had already
   set `DOWNLOADING`, so it always answered no: every failed manual refresh
   reported `UNAVAILABLE` while the old index sat in WASM answering queries,
   giving `status='unavailable'` with `usable=true`. Which of the two a given
   view happened to read decided whether the user saw tunes or an error, so the
   app looked randomly broken. Both update callers now take
   `_snapshotIndexState()` *before* starting and restore through
   `_restoreAfterFailedInstall()`, which reports `READY` + the old version +
   `updateError` when an index was loaded, and `UNAVAILABLE` only when one was
   not. `backend.indexReady()` is the client half of the same distinction: it
   resolves on `store.state.indexLoaded`, not on the status reading `'ready'`,
   so callers no longer block on a background download that has no bearing on
   whether their query works.

### How the index is stored

`app/src/services/tuneIndexStore.js`, IndexedDB via idb-keyval:

- `ffIndexRaw` — the index as **raw JSON text, exactly as downloaded**. Storing
  text rather than a parsed object graph matters: structured-cloning 62 k
  setting objects is the operation most likely to be slow or to fail outright on
  iOS; cloning one big string is effectively a memcpy. The split into
  `{indexData, abcStrings, sourceUrls}` is re-derived on read by
  `splitIndexPayload()`, the same function the download path uses, so the two
  can never disagree.
- `ffIndexManifest` — `{schema, v, date, savedAt, bytes}`. This is the **commit
  marker**: deleted first, written last. There is no state where a manifest
  points at a half-written payload, so an interrupted or quota-failed write
  reads as "no offline copy" rather than as corruption. An orphaned payload with
  no manifest is garbage-collected on the next read.
- Reads never throw. Every failure resolves to `null`.
- **Legacy (`tuneIndex` / `tuneIndexMetadata`)** — the pre-3.6 single-object
  layout. No longer read (November 2026); swept by `deleteRetiredIndexCopies`.

### Network policy

`app/src/services/tuneIndexNetwork.js` — every request is bounded:

- `navigator.onLine === false` is authoritative for *don't even try*. It is
  never authoritative for the reverse: a captive portal is "online".
- Metadata (`nud-meta.json`, ~50 bytes): 8 s hard deadline. It doubles as a
  **reachability probe**, and its failure is deliberately fatal — if 50 bytes
  won't come off that host, a 42 MB download won't either, and failing at 8 s is
  what lets the app say "unavailable" quickly instead of grinding on a stalled
  transfer.
- Index download: streamed via `response.body.getReader()` with a **20 s stall
  timeout** (abort if no bytes arrive) plus a 10 min overall cap. Streaming also
  gives real download progress on the Search and Settings screens.

### Index state machine

`worker.js` owns `'loading' | 'downloading' | 'ready' | 'unavailable'`, pushed to
`store.state.indexStatus` by `backend._onIndexStatus` and broadcast as
`eventBus.$emit('indexStatusChanged')`. It always reaches a terminal state.

- `ffBackend.indexReady()` resolves `true`/`false` — never hangs. Use it instead
  of racing the one-shot `indexLoaded` event against your component's mount. It
  answers on **usability**, not on the status string, so a background update
  does not make it wait (see reliability rule 9).
- Index-dependent worker calls (`settingsFromTuneID`, `aliasesFromTuneID`,
  `runNameQuery`, `runTranscriptionQuery`) **fail fast with `[]`** when the index
  is unavailable, so callers fall back immediately.
- `subscribeIndexStatus` fires once with the current state on subscribe, so a
  late subscriber cannot miss a transition.
- Coming back online auto-retries an index that failed to install (`'online'`
  listener in `backend.js`).
- `Tune.vue` falls back to the self-contained copy in the user's favourites and
  upgrades itself in place if the index later becomes available.

### Service worker (`app/vue.config.js`)

- **Precache:** all webpack-emitted assets — JS, CSS, WASM, fonts, icons,
  soundfonts. This is the app shell and it must be complete for offline start.
- **`maximumFileSizeToCacheInBytes: 20 * 1024 * 1024` — without it the app does
  not work offline at all** (found August 2026). Workbox precaches nothing over
  **2 MiB** by default, and the WASM module was then ~14 MB (tract, the ONNX
  runtime behind the ML transcriber, was nearly all of it; since 1.6.0 removed
  ML it is ~0.45 MB, and the limit is kept as headroom). So the one executable the entire app
  runs on was being dropped from the precache manifest, announced only by a
  build-log line:

  ```text
  /<hash>.module.wasm is 13.9 MB, and won't be precached.
  ```

  Everything still worked — *including the offline e2e tests* — because
  **Chrome's ordinary HTTP cache was serving it.** That cache is evictable and
  has nothing to do with the service worker, so the real behaviour was: open the
  app on a plane once the HTTP cache has turned over, and there is no query
  engine, no transcription, and a perfectly intact 42 MB tune index in
  IndexedDB that nothing can read. The failure the whole offline effort exists
  to prevent, hiding one layer below where anyone was looking.

  Note this sits above the ~14 MB WASM but well below the 42 MB dataset, so it
  doubles as the guard keeping the index out of the service worker — a local
  build does leave `folkfriend-non-user-data.json` in `public/res/`.

  Guarded now at both levels: CI asserts the emitted `.wasm` appears in
  `dist/service-worker.js` (and that the tune index does not), and
  `offline-index.mjs` asserts a `.wasm` is in CacheStorage and then **clears
  Chrome's HTTP cache before going offline**, so nothing below that point can
  quietly borrow it. Third instance of the same rule as the soundfont and
  `nud-meta.json` cases: **a required asset needs a post-build assertion, not a
  config option assumed to have worked.**
- **`runtimeCaching` holds exactly one entry, for map tiles** (August 2026).
  It was empty before that, and the reason it was empty still stands for
  everything else: the tune index must never be cached here (rule 1), because a
  second 42 MB copy of what is already in IndexedDB roughly doubles the chance
  the browser evicts the copy that makes the app work.

  Map tiles clear that bar and nothing else has: they are small, bounded by
  `maxEntries: 400` (~8 MB worst case), and are **not** a duplicate of anything
  in IndexedDB — without the cache they simply cannot be shown offline at all.
  `CacheFirst`, not StaleWhileRevalidate: a tile for a fixed coordinate does not
  change in any way a user of this app cares about, and revalidating would spend
  mobile data re-fetching identical PNGs on every visit to Places.
  `cacheableResponse.statuses` must include **0** — these are opaque
  cross-origin responses, and without it the cache silently stores nothing.

  **Anything else added here needs the same argument made explicitly.**

  (`public/sw-cleanup.js`, which deleted the obsolete `folkfriend-tune-data`
  cache on activate, was removed in November 2026 once every device had run it.)
- ABCJS soundfonts are served from `public/soundfont/` and precached, so
  playback works offline without a runtime cache — **but only if the files are
  actually there at build time.** `public/soundfont/` is gitignored
  (`app/.gitignore`), so a fresh clone has none, and until August 2026 CI never
  fetched them: every deployed build shipped a `dist/` with no `soundfont/`
  directory while every local build worked, because the developer had run
  `download_soundfont.sh` once by hand.

  The failure mode is nastier than a 404. Firebase's SPA rewrite
  (`"**": "/index.html"`) answers a missing static file with **index.html at
  status 200**, so ABCJS receives a web page labelled `text/html`, tries to
  decode it as audio, and reports `Can't decode sound at
  /soundfont/…/B4.mp3` — 88 times, once per note. Nothing in the chain looks
  like a missing file.

  `.github/workflows/deploy.yml` now runs `download_soundfont.sh` before the
  build and then **verifies dist**: 88 notes present and each one really an
  MP3 per `file`. Checking existence alone is not enough here, precisely
  because the broken case is a 200 with a body.

  **Rule:** any asset that is gitignored *and* required by the deployed app
  needs both a CI fetch step and a post-build assertion. `res/nud-meta.json`
  and the WASM are the other two; the tune index is the deliberate exception
  (fetched at runtime from `folkfriend-data.web.app`).

### Diagnosing it on a device

Settings → **Offline Tune Database** is the pre-flight check. It reads
IndexedDB directly rather than inferring from in-memory state, and shows:
offline copy saved/not saved (+ size and when), saved vs latest version, whether
storage is protected from eviction (`navigator.storage.persist()`), the live
index status with download percentage, and any persist error (e.g. quota) —
which used to be swallowed entirely. **"Save offline copy" forces a fresh
download and re-save**, and is also how a legacy-format copy is migrated on
demand.

If a user reports "no tunes offline", that panel says which of the two failure
modes it was: never saved, or saved-then-evicted.

### Tests

`npm test` is `test/run.mjs`, which discovers every `test/*.test.mjs` and runs
each in its own process, in parallel, reporting every failure rather than the
first. A new test file needs no registration. Files run concurrently, so each
must write its scratch copies to a directory of its own (`--serial` rules a race
in or out). `node test/run.mjs mic sessionAudio` runs a subset.

- `app/test/tune-index-cache.test.mjs` (29 cases) — the store and network layers
  with in-memory fakes. Quota failure, partial writes, corrupt payloads, legacy
  reads, stall aborts, the datasets manifest, filename validation, and the
  interruption walk described in rule 5 — which now seeds all three datasets and
  asserts **all three** survive an interruption at every storage operation of an
  update to *one* (P1).

  Its fake IndexedDB counts how often an injected fault actually **fired**
  (`failOnHits`). Fault injection here targets keys by name and the keys are
  namespaced per dataset now, so a test naming a key that no longer exists would
  inject nothing and then pass while testing nothing — worse than failing.
- `app/test/tune-index-install.test.mjs` (81 cases) — the *install* path, i.e.
  rules 7–10. It drives the real `worker.js` with its imports rewritten to fakes
  (in-memory IndexedDB, a scriptable network, a WASM stand-in that can refuse a
  payload), deliberately rather than a reimplementation: the bug was entirely in
  the ORDER of four statements, and a test restating that order would have
  passed against the broken code. Nine bad-but-plausible response bodies are
  each pushed through a background update, a manual refresh and a WASM refusal,
  and the assertion is always the same — read what is actually on disk
  afterwards and confirm it is still the complete, parseable, loadable previous
  version. Verified by reinstating each old behaviour in turn: the write-first
  ordering fails 11, delete-on-load-failure fails 3, the `wasReady`
  read-after-DOWNLOADING fails 1, unguarded concurrent installs fail 1,
  snapshotting from `indexDetail` fails 1, and an unconditional read-side delete
  fails 2.

  It also covers the multi-dataset rules above: partial success, the duplicate
  -content guard, disjoint installs being serialised rather than joined,
  the retired merged blob being ignored and swept only once a per-dataset
  index works, toggling a dataset off and back on,
  and aggregated download progress. **Three of those tests found real bugs
  during development** — the `_partsToKeep` poisoning, the unclamped progress
  bar, and a fake that could not inject a mid-transfer failure.

  Its fake IndexedDB yields before committing each write, as a real transaction
  does — without that gap two overlapping installs interleave in lockstep and
  the concurrency test passes against racy code. Its fake network captures the
  response body when the request is *made*, not when it completes, so a download
  parked mid-flight cannot pick up a payload the test set afterwards. Both
  details are load-bearing; a fake that is too tidy proves nothing.
- `npm run test:e2e` — real headless Chrome, driven over CDP. See
  `app/test/e2e/README.md`, which also documents the traps (CDP network
  emulation does not reach Web Workers; Chrome's HTTP cache masks the failure;
  `.app` is HSTS-preloaded).

  `recovery.mjs` now also walks a **partial** update — one dataset served good,
  another served truncated — and asserts the failed one keeps its previous copy
  while its sibling updates. Note `INDEX_READY` is *not* "the install finished":
  the app becomes usable as soon as the first dataset loads, which is the whole
  point of partial success, so anything that reloads the page must wait on the
  IndexedDB keys instead. `waitForAsync` exists because `waitFor` wraps its
  expression in a synchronous arrow and does not await a promise.

  `recovery.mjs` **existed but was never in the `test:e2e` script**, so the one
  scenario closest to the field failure was not being run. It is now, and it
  bootstraps itself rather than needing the manual `cp -R dist dist-test && sed
  && npx serve` dance: it copies `dist`, rewrites the CDN origin in the emitted
  JS, and serves the result with an SPA fallback on :3001 alongside its
  controllable stand-in for the data host on :8444. It walks captive portal →
  recovery → **a newer version announced with a truncated body** → cold start
  with the host gone, asserting after the bad update that the manifest still
  names the same version and byte count. CI therefore no longer *deletes* the
  tune index before building — it moves it to `/tmp/ff-index/` and passes
  `FF_INDEX_JSON`, because the stand-in has to serve something real.

### IndexedDB (idb-keyval) — full key list

- `'favouriteItems'` — array of `FavouriteItem` objects (optionally carrying
  `aiSummary` and `aiSummaryDeletedAt`; both are synced)
- `'historyItems'` — array of `HistoryItem` objects (capped at 100)
- `'ffIndexRaw:<id>'` / `'ffIndexManifest:<id>'` — one tune dataset and its
  commit marker, per dataset (`thesession` / `folkwiki` / `norbeck`). Schema 3.
- `'ffIndexRaw'` / `'ffIndexManifest'` (merged blob, schema 2) and
  `'tuneIndex'` / `'tuneIndexMetadata'` (schema 1) — RETIRED, not read; deleted
  by `deleteRetiredIndexCopies` once a per-dataset index is working
- `'aiTuneSummaries'` — AI background notes, `{ tuneID: { text, model, generatedAt, sourceUrl } }`
- `'tuneSightings'` — where tunes were heard, append-only, capped at 5000. Synced
- `'places'` — user-named locations, `{ id, name, lat, lon, radiusM, createdAt }`. Synced
- `'liveSessions'` — saved Past Sessions, capped at 300,
  `{ id, startedAt, endedAt, tunes: [...], lat, lon, accuracy }`. Synced
- `'sessionAudio:<id>'` / `'sessionAudioSeg:<id>:<n>'` — one session's audio
  recording: the manifest (the commit marker) and its 60 s segments (180 s before November 2026).
  **Local-only, never synced, never exported in a backup**

Not IndexedDB, but worth listing alongside — localStorage keys: `'userSettings'`,
`'favouritesLocalUpdatedAt'`, `'anthropicApiKey'` (deliberately outside
`userSettings` so it stays out of exported backups), `'aiSummaryUsage'` and
`'aiSummariesClearedAt'` (the local, never-synced watermark that stops a stale
device resurrecting cleared notes), `'metronome'` (its tempo and meter) and
`'tuner'` (instrument, temperament, key, A), `'playSound'` (the volumes and
count-in under Sound), and `'newsSeen'` (the number of the
last News post this device has shown).

### Offline guard in Settings (April 2026) — superseded July 2026

Largely replaced by the offline-architecture rewrite above. `refreshTuneData`
(which deleted `tuneIndexMetadata` and reloaded the page) is gone; the Settings
panel now calls `ffBackend.refreshTuneIndex()`, which downloads and re-saves in
place with no reload. `_fetchRemoteMetadata` still degrades to
`'unavailable (offline)'`, but now via the bounded `fetchTuneIndexMetadata()`
from `tuneIndexNetwork.js` rather than a bare `fetch` that could spin
`'checking…'` forever behind a captive portal.

### Composer/origin display and cache-update fixes (April 2026)

**`app/src/views/Tune.vue`** — Composer and origin fields are now shown above the ABC score in each expansion panel, when present. Styled with `.settingMeta` / `.settingMetaLabel` CSS classes.

**`rust/src/index/schema.rs`** — Added `composer` field to the `Setting` struct. Both `origin` and `composer` now use a `null_as_empty_string` custom serde deserializer that handles both missing keys and explicit JSON `null` values (old cached IndexedDB data had `"composer": null` which caused a WASM panic with a plain `#[serde(default)]`).

**`app/src/services/worker.js`** — Fixed a silent bug where the update path fetched new data but never called `loadTuneIndex()`, so WASM kept running the old index until the next app launch. Also added a `bypassCacheVersion` parameter to `fetchTuneIndexData`: when a forced update is triggered, the URL gains a `?v={remoteVersion}` suffix so the service worker's StaleWhileRevalidate cache is bypassed and the fresh version is always fetched from the network.

**`app/vue.config.js`** — Added `$` anchors to both tune-index SW URL patterns (`/res/folkfriend-non-user-data\.json$` and the CDN URL) so requests with `?v=N` query strings are not intercepted by the service worker cache.

**`folkfriend-app-data/build/src/fill_missing_folkwiki.py`** — NEW gap-fill script. The Wayback CDX API missed ABC files whose URLs used Latin-1 percent-encoding (e.g. `%F6` for ö, `%E4` for ä). This script fetches each folkwiki page HTML, extracts the correctly-encoded `.abc` href, and downloads the file. Result: 7,885 ABC files (up from 6,103), adding 1,782 previously missing Swedish tunes.

**`folkfriend-app-data/build/src/build_folkwiki_data.py`** — Added `C:` (composer) field parsing: extracted from ABC headers and included in the output JSON alongside `origin`.
