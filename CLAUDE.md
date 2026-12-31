# FolkFriend — Claude Context

## Environment

### Rust

- Homebrew Rust (`/opt/homebrew/bin/rustc`) is on PATH and takes precedence over rustup.
- rustup is installed. Run `rustup default stable` if it has no default configured.
- The wasm32 target must be installed via rustup: `rustup target add wasm32-unknown-unknown`
- For `wasm-pack build`, force the rustup toolchain explicitly (Homebrew rustc has no wasm32 target):

  ```sh
  PATH="/Users/sepehy/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH" wasm-pack build
  ```

### Web App

- WASM output from `rust/pkg/` must be copied to `app/src/wasm/` before building the Vue app. **Now automated:** `npm run build` runs a `prebuild` hook (`app/build-wasm.sh`) that rebuilds the WASM (forcing the rustup toolchain, since Homebrew rustc lacks wasm32) and copies it in, so the deployed WASM can't go stale relative to the Rust source. `app/src/wasm/` is gitignored, so without this it was easy to ship an old build. `npm run build:wasm` rebuilds WASM only.
- Local tune index data must be downloaded before the dev server works:

  ```sh
  cd app && bash download_tune_data.sh
  ```

  This fetches `nud-meta.json` and `folkfriend-non-user-data.json` into `app/public/res/`.

- Dev server: `cd app && npm run serve` → <http://localhost:8080>
- Production build: `cd app && npm run build` → output in `app/dist/`

### Serving locally (desktop browser / PWA install)

**Quick local serve (no HTTPS, desktop only):**

```sh
cd app && npx serve dist -l tcp://0.0.0.0:3000
```

Open <http://localhost:3000>. Chrome will offer a PWA install icon in the address bar.

**HTTPS serve (required for mobile PWA install):**

One-time setup — install mkcert and create a trusted cert:

```sh
brew install mkcert
mkcert -install
cd app
mkcert 192.168.0.99   # replace with your Mac's IP: ipconfig getifaddr en0
```

Install the root CA on iPhone (one-time):

1. `mkcert -CAROOT` — AirDrop the `rootCA.pem` from that folder to your iPhone
2. On iPhone: tap the file → Settings → General → VPN & Device Management → Install
3. Settings → General → About → Certificate Trust Settings → toggle the mkcert entry **on**

Serve with HTTPS:

```sh
cd app/dist && python3 -c "
import ssl, http.server, os

class SPAHandler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if not os.path.exists(self.directory + self.path.split('?')[0]):
            self.path = '/index.html'
        return super().do_GET()

ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain('../192.168.0.99.pem', '../192.168.0.99-key.pem')
server = http.server.HTTPServer(('0.0.0.0', 3000), SPAHandler)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
print('Serving on https://192.168.0.99:3000')
server.serve_forever()
"
```

Open `https://192.168.0.99:3000` in Safari on iPhone → Share → Add to Home Screen.

After installing, the service worker caches all assets (including WASM) so the app works **offline** — the server does not need to keep running.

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

## Multi-dataset tune index (August 2026 — v3.11.0)

The index is no longer one blob. It is published and stored as **one file per
source** — `thesession` (34.8 MB), `folkwiki` (7.3 MB), `norbeck` (3.1 MB) —
plus a `datasets.json` manifest, and the user chooses which are downloaded,
stored offline and searched (Settings → Offline Tune Database).

**A fresh install selects `['thesession']` only** (August 2026). folkwiki is
published and offered, but off out of the box: its detections are unreliable
enough that having it on makes the app look worse than it is to someone trying
it for the first time. It is one tap away in Settings. norbeck is opt-in as
before, and additionally not published — see below.

**That default must never reach a user who was already searching folkwiki.**
Before this setting existed the app fetched both files unconditionally, so
`LEGACY_TUNE_DATASETS` — both — is what an upgrading install keeps. A key that is
*present*, empty array included, is an answer and is honoured; only an
unanswered question may be revised.

**How "already searching folkwiki" is detected.** `_datasetsFor` (store.js):
a stored `userSettings` blob with no `tuneDatasets` key predates the setting
and gets both. It is NOT persisted on its own, so it must stay for as long as a
device might never have saved settings since — removing it would silently
switch folkwiki off there. (Until November 2026 `resolveDatasetSelection()`
also treated a pre-multi-dataset offline copy on disk as evidence; that went
with the migration, see "Retired: migration from the merged blob".)

**Pushing the selection at startup must not act on it.**
`backend.setupTuneIndex()` seeds the worker with the user's selection before
setup reads disk, and that push uses `primeSelectedDatasets` — which only
assigns. `setSelectedDatasets` treats a *changed* selection as a user toggle and
installs what is missing, which `setupTuneIndex` is about to do anyway: two
passes over the same work, and behind a captive portal two full 8 s metadata
deadlines, so the app takes 16 s rather than 8 s to report itself unavailable —
defeating the point of that deadline. This was invisible for as long as
`DEFAULT_DATASETS` happened to equal what the app pushed, because
`setSelectedDatasets` early-returns on an unchanged selection; changing the
default made it the common case. Caught by `recovery.mjs` step 1 ("app gives up
on the stalled host quickly"), which counts the requests the stand-in host
receives — 1 before, 2 after.

`test/e2e/recovery.mjs` seeds `userSettings.tuneDatasets` with
`Page.addScriptToEvaluateOnNewDocument` rather than inheriting the default: it
exists to exercise the multi-dataset install and partial-failure paths, so it
states that intent, and a future default change cannot silently reduce what it
covers.

**`DEFAULT_DATASETS` and `PUBLISHED_DATASETS` (`worker.js`) are different
questions and were one constant until this change.** The first is what a fresh
install selects; the second is the set of ids the published manifest manages,
which is what an import may not claim (storing under a managed name would put an
unvetted file behind a name the app overwrites). Deselecting folkwiki — or
defaulting it off — must not make `folkwiki` an available name to import under,
so `_isPublishedDataset` reads the second.

Everything in "Offline architecture" below still holds; it is now applied **per
dataset**. The invariants the tests pin:

> **P1 — per dataset.** If a usable offline copy of dataset D existed before an
> operation, one exists after it, wherever the operation died and whatever the
> operation was *about*. An operation concerning E must not touch D at all.
>
> **P2 — coverage.** `indexUsable` is false only when *every* selected dataset
> genuinely has no usable copy, or the selection is empty.

(P3, the migration invariant, retired with the migration in November 2026.)

**The unscoped delete is the bug class this introduces.** A corrupt folkwiki
must never cost the user their thesession copy. Every delete in
`tuneIndexStore.js` is scoped to one id, and the fault-injection walk in
`tune-index-cache.test.mjs` seeds all three datasets and asserts all three
survive an interruption at every storage operation of an update to *one*.

### Datasets the app does not host

**Not every dataset FolkFriend can search is one it may distribute.** Norbeck's
terms forbid making the ABC files available for download on a web page, so that
dataset is built by the data repo but never published: it is absent from
`datasets.json`, absent from `public/`, and `assemble_datasets.py` writes a
`PUBLISHED_FILES.txt` that `build.sh` obeys so it cannot be deployed by accident.

The way in is **Settings → "Add a database"**, which takes either a file the
user picks or a URL they supply (`worker.addUserDataset`). Same order as every
other install — parse → `indexPayloadProblem` → load into WASM → write — because
it replaces a copy just as irrecoverably. A URL is fetched **inside the worker**
so a 3 MB body never crosses the Comlink boundary.

Three things this needs that a published dataset does not:

- **The file must be self-describing.** There is no `datasets.json` entry to say
  what it is, so `assemble_datasets.py` stamps `id`, `label`, `description`, `v`
  and `date` into every dataset file. An import with no usable `id` is refused —
  there would be nothing to store it under and nothing to call it.
- **Its manifest records provenance** (`origin: 'user'`, `label`, and the `url`
  if there was one). Without it the next update check would call the dataset
  "not published" — permanently, and unactionably — and its name would revert to
  its raw id. `_installDatasets` carries these through a refresh for the same
  reason, and takes the version from the *fetched file* rather than the stale
  local manifest, because the file is the thing that describes itself.
- **A cross-origin URL usually will not work**, and the browser reports it as a
  bare "Failed to fetch" that is indistinguishable from being offline. Most
  hosts send no `Access-Control-Allow-Origin`. `fetchUserDatasetText` translates
  that into an explanation naming CORS and pointing at the file route, which
  always works. This will otherwise be the single most common confusion with the
  feature.

**An import is untrusted input, and is guarded accordingly:**

- **It runs under the install lock.** Without it an import merges from its own
  view of what is loaded and can interleave with a startup update or a manual
  refresh, leaving WASM holding one operation's merge while `loadedDatasets`
  claims both.
- **It cannot impersonate a published dataset.** Storing under `thesession`
  would put an unvetted file behind a name the app manages, to be overwritten —
  or not — by the next CDN update depending on ordering.
- **It cannot reuse another dataset's IDs — setting *or* tune.** `mergeIndexParts`
  counts the two separately, because they fail differently. A setting clash
  hides one setting; a **tune** clash is worse — the later dataset's aliases
  overwrite the earlier tune's NAME, its `datasetByTune` entry relabels the
  source, and Rust groups both datasets' settings under one tune. Counting only
  setting ids let a dataset with fresh setting ids but recycled tune ids pass
  every check. Since favourites are keyed by setting id alone, the visible
  symptom either way is a favourite opening the wrong tune.

  For a CDN file a collision stays a warning — denying the user their whole
  index over a data-repo bug is not proportionate. For an import it is a
  refusal.

  **The invariant is enforced at EVERY MERGE, not at the import site.**
  `vetUserParts` runs inside `loadMergedIndex` and drops any user-origin part
  that would collide with anything else in that merge, whatever triggered it.
  Checking only where an import is added left the collision reachable from the
  other end: deselect thesession (keeping its copy and its favourites), import
  something reusing its IDs — accepted, because thesession is not in the merge
  — then re-enable thesession. That merge comes from the selection change, so
  nothing re-checked it.

  The offending part is **dropped, not the whole merge refused**: at startup a
  refusal would leave the user with no index at all, which is worse than
  leaving out one imported dataset. Published data always wins; among imports,
  first in selection order wins.

  **Every path that merges must carry `merged.rejected` into its bookkeeping**
  — cache, selection AND install. The install path missed it at first, so a
  download that displaced an already-loaded import left `_afterInstall`
  starting from the previous `loadedDatasets` and still reporting the import as
  loaded, with no reason given, while its tunes had silently stopped being
  findable. A dropped part is excluded from `datasetsLoaded`, appears in
  `datasetsMissing`, and gets its reason in `datasetErrors`, because the status
  must never claim more than WASM holds. Startup analytics reports the vetted
  set for the same reason.

  **An import is additionally vetted against every STORED dataset**, not just
  the selected ones — a deselected dataset still has favourites pointing into
  it, so its IDs are still spoken for. That is what turns a silent
  refuses-to-load-later into an error at the moment of import.

  **The candidate is vetted by `collisionsForPart`** against every other
  stored part, independently of merge order, before anything is merged or
  loaded.
- **Both checks run on EVERY fetch, not just the first.** The remembered URL is
  not under our control, so a payload that was clean when it was added can start
  colliding later; the refresh path used to merely log it and persist anyway.
- **A refresh cannot change what the dataset IS.** Identity is checked by exact
  equality (`servedId === entry.id`), not "different if it says anything". An
  imported dataset is required to be self-describing, so a payload with no `id`
  is not a lenient case — it is a file that cannot prove it is still the same
  collection.
- **A rejected payload never reaches WASM.** `loadMergedIndex` takes a
  `validate` callback that runs on the merged result *before* the load, so a
  refusal costs nothing and there is nothing to undo. It previously loaded
  first and reloaded the old selection on rejection, which left a window where
  the app was searching data it had just refused to save — and depended on the
  undo itself not failing. The tests assert `loadCalls` does not move.
- **`source_url` is scheme-checked** (`safeSourceUrl`) and escaped where it is
  interpolated. It reaches `href` attributes and the exported favourites HTML,
  which people share — `javascript:` and `data:` are both markup-injection
  routes, and the export previously interpolated it unescaped.

**`KNOWN_DATASETS` in `store.js` is the list the app OFFERS, and Norbeck is
deliberately not in it.** Leaving it there rendered a built-in checkbox for a
dataset nothing serves — ticking it would simply fail. It reaches the app
through "Add a database" and appears in the list once stored. Its name still
lives in `DATASET_LABELS` (`source.mjs`), which is a different question: the app
does not offer to fetch it, but it must still be named properly once someone
imports it.

`KNOWN_DATASETS` is not the list of ids the app *understands* — an imported
dataset can have any id, which is why `sanitiseDatasets` keeps unknown ids and
`datasetForTuneID` passes an unrecognised label through untouched.

**The importable file is `build/data/norbeck.json` from the data repo**, i.e.
the one `assemble_datasets.py` has stamped — not the raw output of
`build_norbeck_data.py`, which has no `id` and is refused on import.

### Partial success is READY

With two of three selected datasets loaded, queries work and return real tunes,
so the app is `READY`. Reporting `UNAVAILABLE` would make
`backend.indexReady()` resolve false and push Tune and Search into
favourites-only mode — strictly worse than searching the 62k tunes the user
does have, and it would take the whole app down whenever one small file 404s.
Same usability-vs-status distinction the state machine already drew for
background updates.

There is deliberately **no `'partial'` status**: a dozen `status === 'ready'`
comparisons across the app would silently stop matching. The detail carries
`datasetsLoaded` / `datasetsMissing` / `datasetErrors`, and **Search.vue
surfaces a note when something is missing** — that part is required work, not
polish. A user whose norbeck download quietly failed would otherwise search a
Swedish tune, get nothing, and conclude FolkFriend does not have it. This
codebase has three separate scars from failures that were invisible for a
session.

One new terminal reason, `'no-datasets-selected'`. It is a legitimate choice,
not a failure, so `backend`'s `'online'` retry handler skips it — otherwise
every network blip re-runs a setup that cannot succeed.

### Rules the tests pin, each verified by reinstating the bug

1. *(Retired November 2026 with the migration: "a per-dataset write does not
   reclaim the merged blob".)*
2. **A toggle never deletes a payload.** Worse than deleting on failure: the
   user may flip it back in thirty seconds and now needs 35 MB of signal they
   may not have. Deselected copies are kept and shown as "saved but not in use";
   `removeDataset`, behind a confirm, is the only path that deletes one.
3. **Turning a dataset back on needs no network** when its copy is on disk.
4. **Turning off the last one unloads** rather than loading an empty index —
   `indexPayloadProblem` would reject one anyway, and Rust would happily return
   nothing with no explanation.
5. **`loadedDatasets` reports only what is genuinely in WASM.** (This rule
   came from the migration's gap-filling "base part", retired November 2026;
   the reporting rule outlived it.)
6. **Only datasets known to load are merged back in.** `_partsToKeep` reads
   `loadedDatasets` ∪ just-installed, **not** everything on disk. Merging back a
   cached copy the Rust side refuses (a real schema change) poisons every
   subsequent install, so the incompatible copy can never be replaced and the
   app stays unavailable forever. Keeping such a copy is right; feeding it back
   into WASM is not. *Found by a test, not by reasoning.*
7. **Joining an in-flight install is narrowed to a subset test.** Joining
   unconditionally is wrong once requests can be disjoint: an install of
   `['thesession']` would hand a caller asking for `['norbeck']` a result with
   no norbeck in it. Anything not covered is serialised behind it on
   `_installChain`. A plain `while (inFlight) await inFlight` is also wrong —
   two waiters both wake, both see null, both start.
8. **A part contributing zero new setting IDs is a failed dataset.** If
   `datasets.json` points two entries at the same file, both documents pass
   `indexPayloadProblem` perfectly and the failure would present as "folkwiki is
   missing" with no error anywhere.
9. **Progress is aggregated and clamped.** `received` counts decoded bytes while
   `size` from `datasets.json` is the uncompressed length; they agree in
   production but a stale manifest must not push the bar past 100%. Preferring
   `size` over `Content-Length` also fixes a pre-existing bug — Firebase gzips
   JSON, so `Content-Length` was the compressed length and the bar always
   overshot, saved only by `Math.min`.

### Retired: migration from the merged blob (November 2026)

Upgrading installs used to load the schema-2 merged blob (or the schema-1
`tuneIndex` object) at startup and migrate to per-dataset files in the
background, with the blob as a gap-filling "base part" until every dataset it
covered was committed. Once every device had migrated, all of it was removed:
the readers, the base part in `mergeIndexParts`, `_migrationBase`,
`migrationPending`, `clearSupersededMergedCopies` and `resolveDatasetSelection`.

What remains is `deleteRetiredIndexCopies()` (`tuneIndexStore.js`): it deletes
the four retired keys **by name** (never `get()` — that would load 42 MB to
learn it exists), in the background, and **only once a per-dataset index is
working** (`indexUsable`). A retired copy is never deleted while it might be
all a device has, because an older build rolled back to could still read it.
Pinned by `tune-index-install.test.mjs` and `offline-index.mjs` step 4.

A device that somehow still held only the merged blob now starts with no index
and downloads the per-dataset files — which is why this waited until every
device was confirmed migrated (Settings → Offline Tune Database).

### Source labelling replaced the ID-range hack

`source.mjs` used to decide the source with `tuneID < 1000000 ? thesession :
folkwiki`. That cannot survive a third source: folkwiki's hash-derived IDs run
to ~1.68e9, so there is no clean range to add.

The worker now labels every tune with the dataset file it came from
(`datasetByTune`, built by `mergeIndexParts` and **rebuilt wholesale on every
merge, never incrementally** — the same hazard class as `abcStringBySetting`).
Every `source.mjs` function takes an optional explicit `dataset` and prefers it.

The ID-range rule survives as the fallback for **any tune with no label** — in
practice a favourite saved before labelling existed. It covers all three
sources.

It originally excluded Norbeck, on the argument that a merged blob contains
nothing else by construction so a third range would be a place to keep in sync
for a case that could not arise. **That argument was wrong**: a favourite is a
self-contained snapshot, so one saved without a label reaches the fallback
carrying a Norbeck tune id and was reported as folkwiki. The ranges here must
match the ID bases in the data repo's builders.

An explicit label **always wins, including one this build does not recognise**.
Passing an unknown id through rather than relabelling it is what makes a fourth
dataset addable from the data repo alone; `sanitiseDatasets` keeps unknown ids
in the saved selection for the same reason. Such a dataset appears under its raw
id with no description, and must carry `source_url` — nothing can derive a link
for it — and `tuneSourceUrl` returns `''` rather than guessing a folkwiki page.

`aiSummary.js` calls `isThesessionTuneID` without a label on purpose: it only
asks "does this tune have a thesession.org page", and the fallback answers that
correctly for every source.

### The service worker guard that this broke

`maximumFileSizeToCacheInBytes: 20 MB` used to double as the guard keeping the
tune index out of the precache. That reasoning was never "20 MB is a sensible
cap" — it was **"smaller than the smallest dataset"** — and the smallest is now
~3 MB, well under the limit. A local build leaves the dataset files in
`public/res/`, so `norbeck.json` would have been **silently precached**,
reintroducing exactly the double-storage failure of the plane incident.

They are excluded **by name** in `vue.config.js` now, and CI asserts none of the
five data filenames appear in the emitted service worker. Do not go back to
relying on a size threshold.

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
device resurrecting cleared notes).

### Firebase / Firestore

Four things sync, in two different shapes. **History is still local-only** — it
lives in IndexedDB on the device and is never pushed to Firestore. The Firestore
SDK handles its own offline queue, so writes made offline are replayed when
connectivity returns. Security rules are in `app/firestore.rules`.

**One document per record**, for everything: favourites since November 2026
(`users/{uid}/favourites/{settingID}`), and `users/{uid}/{places,sightings,liveSessions}/{id}`
since September 2026 — see "Syncing the play log" below.

#### Favourites: why the single document went (November 2026)

Reported as "different favourites on iPad and iPhone, both signed in, both
green". Favourites were ONE document holding the whole array, and every item
carries its setting's full ABC, contour and a mirrored AI note of up to 1200
chars — a few hundred favourites reach Firestore's **1 MiB document limit**,
after which every write is refused. `pushFavourites` ended in
`.catch(console.error)`, so nothing on screen said so: each device kept its own
edits locally while the account copy froze. Separately, whole-list
last-writer-wins meant any device that pushed replaced every other device's
list.

Now (`sync.js` `subscribeFavourites`, store `_applyRemoteFavourites` /
`_seedFavourites`):

- **One document per favourite**, `{ id, updatedAt, item }`. An unstar is a
  **tombstone** `{ id, updatedAt, deleted: true }`, never an absence or a
  document delete — a removed document is ignored, because reading it as an
  unstar is the one interpretation that can lose data.
- **`item.updatedAt` is per favourite** and monotone (`nextUpdatedAt`).
  `_updateFavourites` snapshots every item before `mutate`, then stamps and
  pushes exactly what changed plus a tombstone per removal — so every existing
  mutation path is covered without touching it.
- **A snapshot is merged, never a replacement**: newer stamp wins per
  favourite, ties go to the remote, unmentioned favourites are untouched.
- **Seeding is a union** after the first server snapshot: push what the
  account lacks or holds older.
- **The old `data/favourites` document is no longer read** (November 2026,
  once every device had migrated). It was merged additively after seeding
  during the migration; the code and its Firestore rule are gone, and
  `users/{uid}/data/*` is now denied by default.
- **A refused push is reported** (`syncError` snackbar).
- A restored backup stamps its favourites as new edits and pushes them, but
  never tombstones favourites the backup lacks.
- **Settings → Sync shows what the account has CONFIRMED, not just that you
  are signed in** (`js/favouriteSyncStatus.mjs`, tested by
  `favouriteSyncStatus.test.mjs`): "All 312 favourites synced · confirmed 5 min
  ago", "10 favourites not synced — your account refused the change (…)", "…
  not synced yet — this device is offline", or "not connected". A favourite is
  pending from push until the write is acknowledged OR a server snapshot (not
  cached, no `hasPendingWrites`) carries its stamp or newer — the cached echo
  of our own write must not count. The pending set is persisted
  (`localStorage.favouritesUnsynced`) so an offline relaunch does not claim all
  is well, and zero pending before any server snapshot reads as "checking",
  never "synced". Retry (and the browser's `online` event) re-pushes each
  pending favourite as it is NOW.
- **Every listener needs `{ includeMetadataChanges: true }`** (found
  November 2026 — both devices stuck on "Checking favourites…"). With the
  offline cache warm, the server's answer changes no document and only flips
  `metadata.fromCache`; the SDK does not deliver that without the option. So
  no server snapshot was ever seen: the status never left "Checking", and the
  seed (favourites AND places/sightings/sessions) never ran after the first
  launch. The test fake now suppresses such snapshots the way the SDK does —
  the old fake delivered everything and passed against the bug.

Known trade-offs of the per-favourite layout: two devices editing the SAME
favourite at once keep only the newer edit (tags are not merged); an unstar
made while signed out does not propagate; tombstones are kept for ever (a few
dozen bytes each).

⚠️ Needs `cd app && firebase deploy --only firestore:rules` — without the new
`favourites/{settingID}` rule every push is refused (and now reported).

## CI/CD — GitHub Actions (July 2026)

`.github/workflows/deploy.yml`. Push to `master` deploys live; pull requests get
a Firebase Hosting **preview channel** (temporary URL, expires after 7 days) —
useful because the app is tested on a real iPhone and a preview lets you try a
branch without disturbing the installed PWA.

Pipeline: install Rust (+ wasm32) and Node → download tune index → `cargo test
--release` → `npm test` → **drop the tune index** → `npm run build` → serve
`dist` → `npm run test:e2e` → deploy.

Three things about it are non-obvious:

- **The Rust tests need the 42 MB index**, which is gitignored. CI runs
  `download_tune_data.sh` before `cargo test`, and `--release` because the tests
  run full NW queries over the whole index — debug builds make that the longest
  step in the job.
- **The index is then deleted before `npm run build`.** In production the app
  fetches it from `folkfriend-data.web.app`, so the copy webpack was pasting
  into `dist/` was never read — it was silently adding ~42 MB to every deploy.
  Dropping it takes `dist` from 65 MB to 24 MB. `app/firebase.json` also ignores
  `res/folkfriend-non-user-data.json` so local `firebase deploy` does the same.
- **`res/nud-meta.json` MUST survive.** It is in the service worker's precache
  manifest; a 404 there fails the service worker install and takes offline
  support down with it. Never exclude `res/` wholesale.

Chrome for the e2e tests is resolved by `app/test/e2e/chrome.mjs` (`CHROME_PATH`
env var, then the usual macOS/Linux locations), which also adds `--no-sandbox`
and `--disable-dev-shm-usage` when `CI` is set.

**The e2e tests need Node 22+.** They drive Chrome over the DevTools Protocol
using the global `WebSocket`, which Node only exposes from v22. `chrome.mjs`
checks this and says so, rather than failing with a bare
`WebSocket is not defined`.

### Required secret

`FIREBASE_SERVICE_ACCOUNT` — the JSON key for a service account **in the
`folkfriend-petrush-fork` project** with the Firebase Hosting Admin role.
Firebase console → Project settings → Service accounts → Generate new private
key, then paste the whole file into the GitHub repo secret. Check `project_id`
inside the JSON matches — a key from a different project fails with a
permissions error that reads like a broken workflow.

## Firebase setup (Petrus's fork)

This fork uses a separate Firebase project (`folkfriend-petrush-fork`) — not the original `folk-friend` project used by the upstream app.

- **Project:** `folkfriend-petrush-fork`
- **Hosting:** `https://folkfriend-petrush-fork.web.app`
- **Config:** `app/src/services/firebase.js` (shared instance for Auth, Firestore, Analytics)
- **Deploy:** `cd app && npm run build && firebase deploy --only hosting`

### Firebase services enabled

- **Authentication:** Google sign-in provider; authorized domains include `localhost` and `folkfriend-petrush-fork.web.app`. The local HTTPS IP (e.g. `192.168.0.99`) is **not** an authorized domain — auth only works on the deployed URL or localhost, not the local IP serve.
- **Firestore:** production mode; security rules in `app/firestore.rules` (users can only read/write their own data), tested against the emulator by `npm run test:rules`
- **Analytics:** inherited from original app, wired through `store.loadAnalytics()`

### Google sign-in on iOS — IMPORTANT

**What works:** `signInWithPopup` with `browserPopupRedirectResolver` passed explicitly as the third argument. This is required on both Safari iOS and iOS PWA (WKWebView).

```js
import { signInWithPopup, browserPopupRedirectResolver } from 'firebase/auth';
await signInWithPopup(this.auth, provider, browserPopupRedirectResolver);
```

**Why:** WKWebView (iOS PWA) and some Safari environments cannot auto-detect the popup resolver — Firebase throws `"null is not an object (evaluating 't_popupRedirectResolver')"` without it. Passing it explicitly fixes both.

**What does NOT work on iOS:**

- `signInWithRedirect` — Google redirects back to Safari, not the PWA, so `getRedirectResult()` inside the PWA never sees the result. The page just flashes blank and returns to Settings with no auth state change.
- Detecting Safari via user-agent and switching to redirect — too broad, breaks desktop Safari.
- Detecting PWA via `window.navigator.standalone` and using redirect — same redirect problem.
- `initializeAuth()` with explicit persistence/resolver options instead of `getAuth()` — caused regressions.

**The auth instance** is created once in `app/src/services/firebase.js` via `getAuth(firebaseApp)` and exported as `firebaseAuth`. App.vue imports it directly — do not call `getAuth()` a second time elsewhere.

### Google sync architecture

**New files:**

- `app/src/services/firebase.js` — shared `FirebaseApp` instance
- `app/src/services/sync.js` — Firestore real-time sync logic

**How it works:**

- ⚠️ The bullets below describe the pre-November-2026 single-document favourites sync; see "Favourites: why the single document went" for the current design.
- On sign-in: `sync.subscribe()` set up an `onSnapshot` listener on `users/{uid}/data/favourites` only — **history is intentionally not synced**, it stays per-device in IndexedDB
- First snapshot: if Firestore has no data (first device ever), seeds from local IndexedDB; otherwise replaces local with Firestore data
- Subsequent snapshots: fire in real-time when any device writes favourites, update IndexedDB and emit `syncComplete` on `eventBus`
- On every favourites write (`addFavourite`, `removeFavourite`): pushes the full updated array to Firestore immediately, with a `clientUpdatedAt` millis timestamp mirrored to localStorage so a stale echoed snapshot can't overwrite newer local data
- **Every favourites write goes through `store._updateFavourites`** (October 2026), i.e. `_withRecords`: serialised per key, from a STRICT read. `getFavourites()` is lenient (`[]` on a failed read) and is for display only. Mutating on top of it wrote one star over the whole collection and pushed that over the Firestore document, which every device adopts. Two quick stars also lost one. Sightings, places and history are written through `_withRecords` for the same reason. The `getLocal` that sync.js pushes from (`getFavouritesStrict`) must reject rather than answer `[]`.
- `addToHistory` writes only to IndexedDB. There is no Firestore mirror and no `onSnapshot` listener for history.
- On sign-out: the favourites `onSnapshot` listener is unsubscribed
- Firestore is the source of truth for favourites — deletions propagate correctly; no additive-merge that would re-add removed items
- Firestore SDK queues writes made offline and replays them when connectivity returns

**Reactivity pattern:** `store.currentUser` is a plain object (not Vue reactive). Components listen to `eventBus.$on('authStateChanged', ...)` to update their local `data.currentUser`. Similarly, `eventBus.$on('syncComplete', ...)` triggers list reloads in `Favourites.vue`.

### User settings added

- `recordingTimeLimitSecs` (default: 10, range: 5–60) — max recording length before auto-stop. Note: the search algorithm is optimised for ~10s; longer recordings can reduce accuracy due to NW alignment scoring and quadratic query time.
- `aiSummariesEnabled` (default: false) — shows the (i) tune-background button. See "AI tune background notes" under Recent changes.
- `aiSummaryModel` (default: `claude-haiku-4-5`) — which model writes the note.

### Help/About page additions

- Tune dataset date derived from `store.state.tuneIndexVersion` (set in `backend.js` after `setupTuneIndex`). The version `v` is days since 2020-01-01; convert with `new Date((1577836800 + v * 86400) * 1000)`.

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

## Recent changes

### iOS app: native Session Capture (December 2026)

Full notes in `docs/ios-plan.md`. In the iOS app the microphone, recording and
detection belong to a Swift engine that outlives the page. What to know when
changing shared code:

- `services/iosCapture.js` hands `services/nativeCapture.js` to `mic.js`,
  `sessionRecorder.js` and `liveAnalysis.js` through `useNative()`. Those three
  must not import it: their test harnesses rewrite a fixed list of imports.
- **The web view's microphone is never opened there.** `mic.js` holds the engine
  for a search or practising (`_openNative`), `liveAnalysis.js` for the live view
  and sessions. It closes when the last holder lets go. Only the live view and
  sessions go on in the background and show the tune on the Lock Screen.
- **Never rely on an event from the engine.** The page may be suspended for an
  hour or restarted. It asks for windows after a cursor and for stored pieces.
- **A native audio file is released only after its IndexedDB write succeeded.**
- Tracks from the engine are `audio/aac`, `wholeFile: true` and `live: true`:
  playable piece by piece like an imported AAC, exported like a live session.
- **"Make smaller…"** encodes a recording made there at a lower bitrate
  (`services/shrinkRecording.js`, `AACResampler.swift`). Pieces keep their times
  and get new numbers; `replaced` and `resampledAt` tell the Dropbox backup. The
  bitrate in Settings and in the manifest is the whole recording's.
- **The window matches are saved apart there** (`openLiveMatches`, every 10 min
  and after an edit; `_matchesDue`), not with the session's state every minute:
  they reach several MB. The session itself is saved every 5 min while it only
  goes on (`NATIVE_SAVE_MS`), since each save rewrites every stored session, and
  10 s after an edit. Whatever is newer is read back from the engine's journal.
- **Deleting audio gives no space back to the phone**: WebKit's database file
  keeps its size and reuses the room.
- The install page is hidden there (`installPrompt.js`, `native`).
- A mute is also shown on the Lock Screen and written to the engine's log.
- Google and Dropbox sign in through the system's login page
  (`services/iosLogin.js`), never a popup.

### A muted recording cannot be missed (December 2026)

2 h 23 min of a session's sound was lost to one tap on "Mute audio", shown only as
small grey text. Muting still takes one tap, since it is for privacy, but:

- It is a warning in the session bar, on every page, with *Record sound again*.
- The player says which part was muted, and the hatching covers the lower half of
  the timeline only, so the tunes heard meanwhile keep their colours.
- **A tune without sound has no ▶**, and one partly muted plays from where the
  sound is. `hasSound` in `js/mutedAudio.mjs` is the one rule for every ▶, on the
  session page and in Favourites. A session only in Dropbox is not checked there.
- **"Remove silent part…"** in the player deletes the stored pieces that were muted
  throughout (`services/removeMuted.js`, `pruneSegments`). The recording's clock
  does not move, since tune offsets, Dropbox and other devices count on it. Only
  what the player SHOWS is closed up (`toShown` / `fromShown` in
  `js/mutedAudio.mjs`): anything on screen or on the lock screen's player must go
  through them, and everything else must not.

### A broken Firestore client is replaced, and cannot fail a save (December 2026)

From an iPhone session: "This session could not be saved: FIRESTORE INTERNAL
ASSERTION FAILED (ID: b815)". The session WAS stored on the phone. iOS had
broken Firestore's own IndexedDB; after that the SDK's client throws from every
call, synchronously, until it is replaced. The throw went through
`_syncPush` into the session's save, which also stopped it from being closed.

- **Every SDK call in `sync.js` goes through `attempt()`**, which only ever
  rejects. A new call must too.
- **`renewIfBroken()` starts a new client** (`firebase.js` `renewFirestore`) over
  the same offline database, reattaches every listener (`listen()`), compares in
  full again and re-sends what was refused. Only while visible, at most every
  30 s, and without a snackbar.
- A broken client's listeners only go quiet, so the 30 s check probes it.

Checked against the real SDK in Chrome with IndexedDB made to fail with the same
message: the same error, then a working client with the queued writes. ⚠️ Not yet
seen recovering on an iPhone.

### Sound is collected on the audio thread, and lost sound is measured (December 2026)

Reported from a session: an iPad 10.5 jumped between unplayed tunes all evening
while a newer iPad beside it worked. `js/captureHealth.mjs` is the pure half.

- **Cause (inferred, not measured on that iPad):** the `ScriptProcessorNode`
  handler runs on the MAIN thread. When that is busy, sound is dropped, or
  handed over with old contents (the node owns two buffers), and the pieces
  were searched as if continuous. Simulated on the clean clips: 10 % lost costs
  nothing; 60 % lost accepts a wrong tune in 55–73 % of windows; a page busy for
  500 ms at a time, free for 170, gives 3 % right and 61 % wrong. Desktop Chrome
  queues the buffers and loses nothing, so it cannot reproduce this.
- **`micService` uses an AudioWorklet**, whose messages queue instead. The
  module is inlined and loaded from a blob (a missing file would be answered
  with index.html). It falls back to `ScriptProcessorNode` if it will not load
  in 3 s, or opened and never delivered anything.
- **Loss is chunks against the clock**, stamped on the collecting thread, with
  repeated contents counted as missing. Time in the background or with the
  microphone closed is not loss (`afterBreak`).
- **Above `MAX_AUDIO_LOSS` (0.3) a window is not searched** and
  `MicSilenceNotice` says so. It is not reported as break evidence either.
  ⚠️ 0.3 is from clean clips, not a room.
- **What kept the main thread busy** (measured in Chrome slowed 6x, and worse
  with a session open, as reported). The Search page set its pulsing circle
  through `data` on every animation frame, re-rendering the page 60 times a
  second while anything listened, under the live view too: 98 % busy, 8 % now
  (`searchPulse.test.mjs`). Its hidden loading bar also animated for ever.
  **Never drive an animation through reactive data.**
- **A session save no longer touches every session twice.** Our own write
  echoed back is not merged, and after the first server snapshot only sessions
  the server changed are compared (`subscribeCollection`); comparing 100 took
  1.1-1.3 s. Saves caused by a change of tune are 15 s apart
  (`MIN_TUNE_SAVE_GAP_MS`), since a jumping list saved at every jump.
- **Settings → Audio → Last live listening**: how sound was collected, sound
  lost, checks skipped and analysis time. Kept in `localStorage.captureStats`,
  local only.
- **A new tune needs a second agreeing window at ANY speed**
  (`MIN_CONFIRM_SPAN_SECONDS`). `confirmSpanSeconds` was 0 at the configured
  step, so on a slow device one weak match changed the tune. 12 synthetic hard
  sessions at a 5 s step: unplayed tune shown 6.0 → 0.9 %, right 84.9 → 84.7 %,
  median to show 7.0 → 8.2 s.

Tests: `captureHealth.test.mjs`, cases in `mic`, `liveSessions`, `liveCadence`.

### Imported recordings are stored as MP3 (December 2026)

A piece from the middle of an M4A, WAV, FLAC or Ogg file cannot be decoded, so
a long import in those formats had no line marking in the live view and had to
be downloaded whole from Dropbox before it played. Any piece of an MP3 plays by
itself. `js/mp3Convert.mjs` is the pure half, `services/mp3Conversion.js` the
wiring; the encoder and worker are the session export's.

- **At import** the user chooses, before saving, and only where it matters
  (`shouldImportAsMp3`: not sliceable and over 10 min): MP3 or the original. MP3
  is the default, except over an hour on a phone or tablet (`isHeavyHere`), where
  the original is: it can be converted later. ⚠️ The hour is a guess.
- **An import is one operation for Stop** (`importAsMp3`): `conversion.cancelled`
  is reset only when an operation starts, so a Stop while the original is being
  saved still counts. The button reads `conversion.kept`, i.e. what stopping
  would really leave, not what was hoped for before anything was stored.
- **The original is stored FIRST and converted where it is.** A failure, a
  cancel, too little room for the MP3 or iOS killing the page leaves a session
  with its audio. Only a file that cannot be stored as it is (over 300 MB, or no
  room) is converted before it is stored.
- **Already stored** (`ConvertRecording.vue`): suggested under the player only
  where it would turn line marking on, and always under Storage and backup. Only
  from this device's own copy (`canConvertToMp3`). The live view links there.
- **Replacing is one manifest write** (`replaceWithMp3`): new pieces go in under
  indices never used before, are read back after the switch, and the old ones go
  last. Cancel works until that write (`beforeCommit`).
- **The whole MP3 is checked before that** (`verifyMp3`): every frame header
  walked to the last byte, the length to 0.25 s, and the start, middle and end
  decoded. The decoded input has to match the recording to 1 s; a tolerance in
  per cent let 100 s go missing from an evening.
- **Audio storage is locked across TABS** (Web Locks, `withLock` in
  `sessionAudioStore.js`). `chains` and `sweeping` are per tab, so a second tab
  opening its session list swept pieces the first had written but not yet named,
  and the conversion then deleted the original. Writers hold the lock shared
  plus one per session; the sweep takes it exclusively and only if it is free.
  **No lock (an old browser, a refused request) means nothing is deleted**: no
  sweep and no replacing. Reading the pieces back cannot stand in for it, since
  a sweep that listed them earlier may delete them after the check.
- **`manifest.replaced`** names the old pieces, so the Dropbox backup removes
  them instead of calling their absence a conflict, as `pruned` does. The backup
  skips a recording being converted (`holdBackup`).
- **A piece missing from Dropbox** makes the other device fetch the manifest
  again: changed means start over by itself, from the same place
  (`reloadInPlace`); unchanged means the backup is incomplete, and it says so.
  If the Dropbox account changed meanwhile, nothing is stored or announced.
- 128 kbps mono, 192 stereo, less only where it would not fit. Stereo is kept,
  unlike the export: this replaces the stored audio. A dead or duplicate
  channel is dropped.
- A whole-recording copy already in Dropbox `/recordings` in the old format is
  left there; "Delete Dropbox copy" still removes it.
- ⚠️ The whole file is decoded at once, as the analysis at import does (about
  1.3 GB for an hour of stereo), so memory is the limit on a phone. Decoding in
  pieces would need a demuxer. Not tried on an iPhone or a real Dropbox account.

Tests: `mp3Convert.test.mjs`, `mp3Conversion.test.mjs`, cases in `sessionAudio`
(two tabs, by loading the store twice), `sessionImport`, `sessionAnalysisView`,
`sessionAudioPlayer`, `dropbox` and `dropboxIntegration`, and an 11-minute WAV
through the real worker in `e2e/session-audio-chain.mjs`. `npm run
test:convert-recording` (not in `test:e2e`) does it in the built app, from the
live view's hint to line marking being available.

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

### Making sets from a session's tune list (November 2026)

The Session Tools tune table (live, saved and imported alike) has a checkbox
per tune, a select-all and **Make set (n)**, and splits itself into the sets
it was played in: a header row per run of two or more tunes, "Set 2 · 3 tunes",
with its own checkbox and **Save as set**. Both open the shared
`AddToSetDialog`, in played order, with the name ("<session> · set 2") and
notes ("From the session …") prefilled. Rows show the sets that already hold
the tune. Remove is an × icon now, to make room. Pure rules in
`js/sessionSets.mjs`.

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

Tests: `sessionSets.test.mjs` (10), `addToSetDialog.test.mjs` (6), 7 cases in
`sessionAnalysisView.test.mjs`, wall-clock merges in `sessionAnalysis.test.mjs`,
`indexSetsByTune` in `setMembership.test.mjs`, and a real-browser step in
`e2e/session-workspace.mjs`. Verified by mutation: no favourite priority,
listening clock only, keying ticks by row id, `savedTunes` dropping the span,
either merge dropping it, no tick pruning, and adding a scoreless tune as a
stub each fail. ⚠️ The 45 s is a guess, not measured on the tagged sessions;
`scoreTaggedSession.mjs` has the break tags to calibrate it against.

⚠️ `e2e/session-workspace.mjs` (not in `test:e2e`) fails at its Dropbox step,
independently of this: its fixture caches audio as `blob`, which
`dropbox.js` has refused since September (only `data` bytes are trusted).

### Whole-session export as one MP3 (November 2026)

Reported from the field: one evening exported as **23 files**, because the
native export can only hand out one file per contiguous part — every Pause,
lost-and-reacquired microphone and pruned break starts a new container with
its own header and timestamps. The player now offers **Export whole session
(MP3)** as the primary export; the per-part buttons (the original bytes) sit
behind "Separate parts (N)…". `js/sessionExport.mjs` is the pipeline (pure,
deps injected), `js/mp3Encoder.mjs` the lamejs adaptor,
`services/sessionExport.js` the browser wiring, `services/mp3Worker.js` the
encoder worker. Dependency: `@breezystack/lamejs` (the ESM fork; plain
`lamejs` 1.2.1 breaks under webpack with "MPEGMode is not defined").

- **It re-encodes, deliberately.** Byte-joining containers is not a file, and
  rewriting fMP4/WebM timestamps per browser is fragile. Decode → one PCM
  stream → MP3 works for every container a browser records.
- **Parts are joined back to back, not padded with silence** (a pause can last
  hours), with a 30 ms fade either side of each join. So a position in the MP3
  is NOT the session clock; the note under the buttons says the file is
  shorter than the session.
- **Decoded in ~5-minute windows**, never a part at once — an unpaused session
  is one part, and three hours of float PCM is ~2 GB. A window is [track
  header, ...chunks], the shape playback loads. If a browser refuses a
  mid-track window, the part is decoded whole and finished from there, but only
  up to 40 min; beyond that it is an error naming the part, and the separate
  parts open as the way out. A decoder that pads a window back to the track
  origin is detected by length and trimmed.
- **Stereo if a track in it says it was recorded in stereo** (`exportChannels`,
  December 2026), else mono. Mono drops a dead channel rather than averaging
  it, so one-sided recordings export at full level (the per-part files still
  do not); stereo puts a mono or one-sided track on both sides. A track that
  does not record its channel count counts as mono.
- **WebKit drops the first 44 ms of every AAC clip it decodes**, a skip at each
  window join. The iOS app's own tracks are decoded from 1 s earlier and
  trimmed from the end (`LEAD_SECONDS`).
- Bitrate follows the recording, 64–128 kbps, stereo 128–192 (`mp3KbpsFor`). ~80× realtime
  in node; expect minutes for a long evening on a phone, with progress and
  Cancel. The result always lands on the existing "ready" card: no gesture
  survives that long and `share()` needs one. lamejs is only in lazy chunks,
  and the worker chunk is precached, so it works offline.
- Hidden for imported files (one part already, and decoding a 300 MB import
  whole is the memory ceiling above).

Measured: within-part window joins in real Chrome output show 1–3 sample
discontinuities per join (codec priming at a fresh decode) — a possible faint
click every ~5 minutes, not a skip. ⚠️ Not yet tried on an iPhone: whether
WebKit's `decodeAudioData` accepts a mid-track fMP4 window is the open
question, and the whole-part fallback is what covers it.

Tests: `sessionExport.test.mjs` (15, real lamejs, output duration measured by
walking MP3 frame headers), 7 cases in `sessionAudioPlayer.test.mjs`, and
`e2e/session-audio-chain.mjs` now exports real MediaRecorder WebM and MP4
through the real worker — whole and with a pruned middle segment — and asserts
length, full-level one-sided audio, and that the pruned stretch is left out.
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

### Session recording: keep only the audio around tunes (November 2026)

Optional, off by default (`userSettings.sessionAudioTunesOnly`, Settings →
Session Recording). During a recorded session, a stored 60 s segment is
deleted once the analysis shows nothing in it — or within 20 s either side —
sounded like a tune, so long breaks between sets stop costing storage. Full
design in `docs/session-audio.md` ("Keeping only the audio around tunes"); the
rule is `js/audioKeep.mjs`.

Four things that are not obvious:

- **Evidence is the raw analysis, not the tune list** — every window whose best
  score is ≥ 0.3, before rejections. The note above about an automatic
  music/speech classifier ("must not gate on the tune MATCH") applies here and
  is why the bar is well below the listing bar; a tune the detector cannot
  score at all can still be counted as a break, and the Settings text says so.
- **Unanalysed audio is never judged**, and a segment is only judged once no
  later window's lead-in margin can reach back into it.
- **It is the first source of a hole inside a TRACK.** `buildClip` now stops at
  a manifest gap, export and Dropbox whole-recording files are per contiguous
  part (`recordingParts`), and `backupSession` accepts a cloud segment matching
  `manifest.pruned` exactly instead of calling it a conflict.
- **`SEGMENT_SECONDS` went from 180 to 60** for this: a segment is the smallest
  thing that can be deleted, and at three minutes a break had to last about
  six. Only the recorder reads the constant; old 180 s recordings still play,
  and clipWindow() keeps playback from reloading every minute.
- **The timeline does not move**: `totalSeconds` and `clockFloor` are left
  alone, so a pruned break is a hole that later audio cannot reuse.

Tests: `audioKeep.test.mjs` (12), 9 cases in `sessionAudio.test.mjs`, 2 in
`dropbox.test.mjs`, 2 in `liveAnalysisReject.test.mjs`. Verified by reinstating
each bug: dropping the coverage check fails tests in both files, dropping the
settle check fails 1, splicing across a hole fails 1, treating a pruned cloud
segment as a conflict fails 1, not settling at `end()` fails 1, and not
restoring the evidence on reload fails 1.

⚠️ The 0.3 evidence threshold is uncalibrated against conversation in a real
room; nothing here has run on a device yet.

### Session player: volume and Normalize (September 2026)

Beside the speed slider: **Volume 0–200 %** and a **Normalize** toggle, for
recordings made with the phone at the far end of the table.
`app/src/js/playbackLevel.mjs` is the pure rule set (tested by
`test/playbackLevel.test.mjs`); the player measures and applies it.

- **Volume is a GainNode, never `audio.volume`.** The element's volume stops at
  1 and is read-only on iOS, so anything but 100 % means routing the element
  through Web Audio — permanently, as for the channel correction. The graph is
  still built only when something needs it (correction, volume ≠ 100 %, or
  Normalize on), so a default player plays straight from the element as before.
- **The chain is source → correction → analyser → level → limiter → speakers.**
  The meter sits after the correction (a one-sided file is measured as heard,
  not at its half-level downmix) and before the level stage (no feedback). The
  limiter (−1 dBFS, 20:1) is what makes +6 dB volume on +18 dB normalizing safe.
- **Normalize is measured while playing, not computed up front.** A static
  gain needs the whole recording decoded (~2 GB PCM for three hours) and, for a
  Dropbox copy, downloaded first. It tracks the loud-passage RMS — fast attack
  (0.3 s), slow release (30 s), gated below −60 dBFS so silence never winds the
  gain up — toward −20 dBFS, bounded ×0.5–×8, **per track**, forgotten on a new
  recording. Starts at ×1 until something is heard.
- Normalize is remembered per device (`localStorage.sessionAudioNormalize`);
  volume is not, for the same reason the speed is not.
- "No sound? Play without volume processing." is the same element-swap escape
  as the correction's (`_replaceElement`), since a silent graph cannot be undone
  any other way. The iOS silent-switch rule applies: the graph declares a
  `playback` audio session.

⚠️ Verified in headless Chrome (`e2e/playback-speed.mjs` builds the real
nodes), **not yet on an iPhone** — the silent switch and a suspended context
are the things to watch for there.

### Session Tools: importing a recording as a Past Session (September 2026)

The Session Analysis page is now called **Session Tools** (label only — the
route is still `/session-analysis`, so bookmarks and the installed PWA's links
keep working). Its file tab, now **Import recording**, can save an analysed
file to Past Sessions with its audio, where it plays back from the tune list
and is backed up to Dropbox exactly like a session recorded live.

`js/sessionImport.mjs` is the pure half (the record, the start-time guess, the
tune list), `services/sessionImport.js` the orchestration, and
`sessionAudioStore.importAudioFile()` the storage. Tests:
`test/sessionImport.test.mjs` (15), plus cases in `sessionAudio`, `dropbox`,
`sessionAudioPlayer` and `sessionAnalysisView`.

Five things worth knowing:

1. **An imported file is ONE track marked `wholeFile`, and `buildClip()`
   always returns all of it.** A live recording can be cut into clips because
   MediaRecorder writes a header plus independently appendable chunks; an MP3,
   M4A or WAV is none of that — a byte range from the middle of an M4A is not a
   file. So the browser gets the whole file and seeks inside it natively.

   **Except MP3 and ADTS AAC** (`playsWhole()`), found on the first device test:
   a 133 MB MP3 played on a phone that had it only in Dropbox had to download
   all 33 pieces before a note, through a 32 MB download cache — so every tap
   started the whole download again and nothing played. Those containers are
   self-synchronising frames, so a piece is itself a playable file: they play
   piece by piece like a live recording, and `buildClip` reports the piece's
   own start as `trackStartSeconds`, since raw MP3 carries no timestamps and
   the element's zero is where the slice begins. Decided at READ time from the
   stored container, so earlier imports get it without being re-imported.

   ⚠️ **M4A/WAV/FLAC imports played from Dropbox still download the whole
   file**, through the same 32 MB cache. The fix for those is streaming the
   whole-recording copy through a Dropbox temporary link (range requests, no
   download), which needs "whole recordings" on at the device that imported
   it — not built.
2. **It is still stored in 4 MB pieces** (`IMPORT_PIECE_BYTES`), each a
   segment with one chunk, so IndexedDB writes stay small and each Dropbox
   segment fits a single-request upload and the 60 s download deadline. A
   piece's time span is its share of the bytes — exact for CBR, approximate
   otherwise, and irrelevant either way, since every piece yields the same
   clip. The player therefore **seeks within a loaded whole file instead of
   reloading it** on a piece change, **advances by clip end, not by next
   index**, and **never runs the channel probe on one** (it would decode the
   whole file, and one-sided capture cannot have happened to it).
3. **Record first, audio second.** The tune list is what cannot be recovered
   without re-analysing; the audio is a copy of a file the user has. A failure
   to keep the audio (too large — `MAX_IMPORT_AUDIO_BYTES`, 300 MB, since
   playback holds the whole file in memory — or not enough headroom above the
   reserve) saves the session anyway and says why. The reverse would orphan
   audio no record points at.
4. **Saving is offered only once the scan is complete**, and it saves the ROWS
   ON SCREEN — a tune chosen from the dropdown and an edited start time are
   what the user is looking at. An edited start moves the tune in the list and
   keeps its length; the audio offsets stay as analysed, since they say where
   the tune was heard in the file. File analysis now stamps `audioSeconds`
   (the window's end, as the live recorder does), which is what gives those
   rows their ▶.
5. **The Dropbox validators had to learn new extensions.** They accepted only
   what MediaRecorder writes (`m4a|webm|ogg|bin`), so an imported MP3's backup
   would have been refused as "Unfamiliar Dropbox segment" on its next read.
   `AUDIO_EXTENSIONS` in `dropboxBackup.mjs` now includes `mp3|wav|flac|aac`,
   and `fileExtensionFor` names them — matched exactly, so the impossible
   `audio/mp3;codecs=mp4a.40.2` label still gets `.bin`. ⚠️ An **older build**
   reading such a backup still refuses it; that only affects imported sessions
   on a device that has not updated.

The start time defaults to the file's modification time minus its length (a
recorder writes as it goes, so the file date is when recording ended), shown in
an editable field because a copied file carries the copy's date.

⚠️ **Still bounded by the analysis, not the storage**: decoding a whole file to
PCM in the browser is the memory ceiling, as before. Three hours of audio is
~2 GB of float PCM at 48 kHz, which a phone will not survive; that limit
predates this change and is what to fix next if people import long sessions.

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

### Session audio recording (September 2026 — v3.13.0)

A live session can now keep its **audio**, so an evening can be played back,
jumped into at any tune the app recognised, and exported to a player app. Off by
default: Settings → *Session Recording*. Full design in `docs/session-audio.md`;
`app/test/sessionAudio.test.mjs` (52 cases) is the contract.

`MediaRecorder` attaches to the same `MediaStream` the analysis pipeline reads,
so recording is parallel to detection and the encoding is the platform's. There
is no MP3 in `MediaRecorder` anywhere: `pickMimeType()` prefers `audio/mp4`
(AAC) because it opens in every player app and in iOS Files, falling back to
WebM/Opus. Bitrate is 32–160 kbps, **default 64** — not the floor, because
stored audio makes a session re-analysable later and below 64 that suffers.
Three hours is 43 MB at 32, 86 MB at 64, 216 MB at 160.

Five things are worth knowing before touching any of it.

**1. Browsers evict per ORIGIN, so this can cost the user their tune index.**
That is the plane incident arriving from a new direction, and it is why
`headroomBytes()` is free space *minus* `STORAGE_RESERVE_BYTES` (150 MB) and is
re-checked before **every** segment write, not just at the start. Everything
above the reserve is the user's to spend — there is no cap and nothing is
auto-pruned. When it runs out **the recording stops and the session carries
on**: audio is the expendable half, and the manifest records `stopped: {reason,
message, atSeconds}` so the player can say "audio covers the first 1 h 47 m"
rather than appearing to have lost it. `headroomBytes()` returns `null`, never
`0`, when the browser has no `storage.estimate()` — zero would read as "no room"
and silently disable the feature everywhere it cannot measure.

**2b. The clock is anchored to what was RECORDED, and playback re-measures it.**
Reported from the field as "the detections didn't really match the audio", with
mutes and several segments involved — and the code contradicted its own stated
rule. `audioSeconds` free-ran on wall clock from the track's start, and each
chunk's end was that same wall clock sampled when `ondataavailable` fired. So
any period where the recorder produced nothing while the track still claimed to
be recording — a disabled track yielding no data rather than silence, an
encoder stalled under load — was counted into the timeline anyway, and every
detection after it pointed later into the file than the audio it came from, by
a margin that never closes.

Now: the live clock extrapolates from the last chunk (capped at two
timeslices, so several detections inside one chunk still get distinct stamps),
and a chunk advances the cursor by the interval since the last one, with no
cap — a busy main thread legitimately delivers one chunk holding several
seconds, and truncating that to a multiple of the timeslice would lose exactly
the time it took.

⚠️ **Arrival times cannot distinguish "recorded silence" from "recorded
nothing", so this reduces the error and cannot eliminate it.** The audio element
is the only authority on its own timeline, so `_measureDrift()` compares each
clip's real decoded length against the manifest's and SCALES every seek by the
ratio — accepted between 0.25× and 4×, outside which the measurement itself is
not believable. That correction is what makes playback right whatever the clock
did.

`_lastChunkPerf` is `null` when unset, never `0`: `performance.now()` reads 0 at
the very start of a page, and a truthiness guard silently dropped the first
chunk of every track. Found by tracing a test that was off by exactly one chunk.

**2. The audio clock is NOT `elapsedSeconds`.** Detections are stamped with
`audioSeconds` from `sessionRecorder`, because `elapsedSeconds` is a
`setInterval` tick that drifts over three hours *and* keeps counting through a
microphone outage during which nothing was recorded — which would shift every
marker after the outage. The recorder's clock advances only while a track is
recording and is a single subtraction from that track's origin, so time it did
not capture is time the clock did not count. The stamp is taken **when the
window's PCM is read**, not after the transcription returns (a backend call
takes seconds), and it goes on the **window match, not the detection** — the
same reason corrections do.

**3. Segments, and payload-before-manifest.** One 86 MB blob would sit in memory
all evening, commit in a single transaction at the moment the user believes it
is safe, and be unseekable anyway: MediaRecorder output has no seek index (WebM
no Cues, Safari's fMP4 no top-level index). So it is written in 180 s segments as
they close, and the manifest — written LAST, exactly as `tuneIndexStore.js` does
— names only segments already on disk. An interrupted append is "one segment
shorter", never a manifest pointing at audio that is not there. A **delete drops
the manifest first**, for the same reason from the other end. Both leave orphans,
which `reclaimOrphans()` sweeps.

**4. A clip never spans a TRACK.** A track is one continuous `MediaRecorder`
run; Pause, Resume and a reacquired microphone each start a new one, and each
carries its own container header, so two concatenated is not a playable file.
Whole-session export is therefore one file per track. The **first chunk of a
track carries the header AND its first second of audio**, so it is stored like
any other chunk and marked `init` — prepending the init blob to a clip that
already begins there writes the header twice and produces a file no decoder
accepts. That wart is load-bearing; two tests pin it.

**Playback starts at a PERSISTED anchor, not a fixed offset** (found on the
first device test — playback felt noticeably early). `audioStartSeconds` is the
moment the first matching window *ended*, so the audio behind the match runs
from a window earlier; subtracting a fixed 12 s landed about 2 s **before that
window even began**. `clusterDetections` therefore stores
`audioAnchorSeconds = audioSeconds − windowSeconds / 2` — the window's
midpoint, the one place the tune is certainly playing, where the window's
*start* can still be the previous tune.

It is computed at detection time and persisted with the tune because it depends
on the window the session was analysed with: a constant at playback time is
wrong the moment that setting changes and cannot be recovered for an
already-saved session. Records written before it fall back to half the 10 s
default window, not the old 12 s. It is still clamped into the tune's own
recorded stretch (rule 17).

**5. A CLIP'S TIMELINE IS THE TRACK'S** (corrected September 2026 — this bullet
previously said the opposite, and that is what broke seeking).

It used to read "where a clip's timeline starts is unknowable in advance", on
the argument that a clip cut from mid-stream may keep its original timestamps or
be rebased to zero, and that reading `audio.seekable.start(0)` after
`loadedmetadata` and seeking to `base + (target - segmentStart)` is right under
both. **Both halves were wrong**, and the second only because of the first.

Reported from the field as a timeline that responds near the start of a session
and not further in, and ▶ buttons on the tune list that work for the early tunes
only. The cause was that a mid-stream clip was `[the track's whole first chunk,
...the wanted chunks]`, and **the track's first chunk carries a second of
audio** — so the clip held two stretches whose container timestamps disagreed,
one at the track's origin and one an hour in. Nothing defines where a media
element lands when asked to seek into that. Measured in Chromium over
MediaRecorder output, with a marker tone stepping every second so the audio says
which second it is: the element plays the two stretches contiguously but SEEKS
by the raw timestamps, and which of the two a given offset resolves under
depends on how much had already been buffered. So the same tap gave different
answers at different points in an evening. `seekable` cannot arbitrate — it
reads `[0, Infinity]` for every one of these clips.

The fix is to prepend the **initialisation bytes only**: everything before the
first Cluster (WebM) or the first `moof`/`styp`/`mdat` (ISO-BMFF), which
`containerHeader()` cuts out of the init chunk. What is left is an
initialisation segment followed by media segments — the arrangement MSE is built
on — and since the timestamps are then the only thing describing the file, the
clip's timeline IS the track's, at every offset. Re-measured: every seek lands
on the second it names. `buildClip` reports `trackStartSeconds`, and the player
seeks to `target - trackStartSeconds` rather than to anything derived from where
the clip happens to begin.

Two things about that cut are load-bearing. **It walks EBML rather than scanning
for the Cluster's four ID bytes** — those bytes occur inside `CodecPrivate` and
the seek table often enough to matter, and cutting there leaves a header no
decoder accepts, which takes the audio away entirely rather than putting it at
the wrong offset. The test plants them deliberately. And **a container the
walker does not recognise keeps the whole init chunk**, i.e. degrades to the old
ambiguity rather than to silence.

This is also the likeliest answer to the "still unexplained: a refused clip
mid-track" note below — `[whole init chunk, ...mid chunks]` is not a shape iOS
was ever obliged to accept, and it is no longer produced.

Where playback STARTS is a separate question, answered by the persisted
`audioAnchorSeconds` rather than by any constant here — see the anchor section
above. Only a session recorded before that existed falls back to a fixed offset,
and that fallback is half the default window, not the old 12 s.

**A tap on the strip is never answered with silence.** `onStripClick` returned
early when `covers()` said no, which is indistinguishable from a timeline that
does not respond to taps — and that is how this was reported. It calls
`playFrom` unconditionally now, which already distinguishes "not saved yet" from
"that part was never recorded".

**A recording that plays out of one speaker is a CAPTURE bug, not a playback
one** (September 2026). A device that reports two input channels and fills only
the first produces a file that is stereo by every label on it, so every player
faithfully sends its silent half to the right speaker — and nothing in the app
looks wrong, because analysis downmixes whatever it is given (the
`ScriptProcessorNode` has one input channel). `audioConstraints()` therefore
asks for a channel count **explicitly**, and asking for **one** matters as much
as asking for two: a file that really is one channel is played through both
speakers by every player there is. Stereo is opt-in
(`userSettings.sessionAudioStereo`), since it splits the same bitrate across two
channels.

⚠️ **On iOS none of this does anything: WebKit's getUserMedia is mono only**
and has no `channelCount` constraint at all (WebKit bug 210231, open since 2020;
a stereo source is reduced to its LEFT channel, not mixed). That covers Safari,
the installed PWA and every other iOS browser. Measured September 2026 on a
2 h 42 min export recorded with stereo ON: an AAC file labelled 2-channel,
left at −26 dB RMS, right at −123 dB — i.e. dead. So the one-sided file
on iPhone is most likely made by WebKit's `MediaRecorder` writing a mono track
into two-channel AAC, which asking for one channel cannot prevent. Unverified:
whether stereo OFF gives the same dead right channel (record 30 s, export,
check). If it does, the fix is recording through a Web Audio upmix
(source → 2-channel `MediaStreamAudioDestinationNode`), not a constraint. The
Settings text now tells iOS users the switch has no effect there. Real stereo
from the iPhone's built-in mics exists natively since iOS 14 (AVAudioSession
stereo polar pattern) and would need a native wrapper.

The manifest records what the **track** reported rather than what was asked for,
per track (the setting can change between two stretches of one session, exactly
as the container can), and a recording made before this has no channel count and
is described as unknown rather than guessed at.

An existing one-sided recording cannot be fixed in its stored bytes, so the
player measures instead: `_probeChannels()` decodes the first few seconds
through an `OfflineAudioContext` and, when one channel carries signal and the
other is exactly dead, routes playback through a `channelCountMode: 'explicit'`
mono gain node at `gain: 2` — the downmix is `(L + R) / 2` with R at zero, so
the product is exactly L. Two quiet channels is a quiet recording, not a
one-sided one. The graph is **never built speculatively** (an element that has
been given a `MediaElementAudioSourceNode` outputs through the graph
permanently) and only from `_play()`, which is always a user gesture. The
**export is not corrected** and the player says so; what fixes the exported file
is recording one channel in the first place.

#### The channel repair did not reach the device, twice over (September 2026)

Reported from the field after the correction shipped: *"gaps, and only sound in
the left speaker still"*. Two independent defects, and **neither could be seen
from the tests**, because the fake decoder was too tidy — the same lesson as the
container fake and the disabled-track silence.

1. **The probe decoded through a ONE-channel `OfflineAudioContext.`** Per spec
   the decoding context's channel count does not constrain what
   `decodeAudioData` returns — the buffer carries the FILE's channels — so
   `new Offline(1, 1, 44100)` reads as harmless. But WebKit has a long history
   of remixing decoded data to the decoding context's own configuration, and
   this probe exists *precisely* to count the file's channels. Where WebKit
   does remix, a stereo file comes back as one channel, `numberOfChannels > 1`
   is false, and the probe reports the very recording it was asked to examine
   as healthy: one speaker, no correction, no explanation. It asks for **two**
   now, which removes the dependency rather than betting on it — a genuinely
   mono file still answers mono where the spec is followed, and upmixes to two
   IDENTICAL channels where it is not, which reads as not-one-sided either way.

   The fake `OfflineAudioContext` ignored its constructor arguments and handed
   back whatever the test had set, so it could not see this. It models the
   remix now, and reverting to a one-channel context fails a test.

2. **The repair graph could be built outside a user gesture**, which is the
   rule this feature had already written down and did not keep:
   `_probeChannels()` ended by calling `_applyChannelRepair()`, and the probe
   runs from `reload()` and `refreshManifest()` — neither a gesture. On iOS an
   `AudioContext` created outside one starts suspended and cannot be resumed
   without one, and **an element that has been given a
   `MediaElementAudioSourceNode` outputs through the graph permanently**. So
   building it there does not merely fail to correct the audio; it can take
   playback to SILENT for the whole session. The probe records its finding and
   `_play()` applies it, which is the only caller that is always a gesture.

**A probe that could not answer now says so.** It reported failure to
`console.debug`, which on an installed iPhone app is unreadable without a Mac
and a cable — and "nothing to correct" and "could not work out whether to
correct" sound completely different coming out of a phone. `channelProbeFailed`
puts one line on screen.

**`play()` rejects with `NotSupportedError` for every reason a clip could not be
used**, and "Could not play: The operation is not supported." cannot tell them
apart — it sends anyone reading it to the wrong half of the system. The message
now carries `audio.error.code` (4 is `SRC_NOT_SUPPORTED`, i.e. *these bytes*,
not *this situation*) plus the clip's declared container and size, because on
the one device this matters on there is no console to read them from.

**A refused clip mid-track now retries from the track's start**, which is the
fallback this note used to say was not built. A mid-track clip is `[the track's
initialisation bytes, ...the wanted chunks]` — the arrangement MSE is built on,
and Chromium accepts it, but whether WebKit does for its own fMP4 has never
been measurable anywhere but the device. A clip from the track's start needs no
assembly at all: it is a prefix of what MediaRecorder wrote, which is what
"Export part N" produces and is known to play. `_retryFromTrackStart` fires once
per clip and only on `MEDIA_ERR_SRC_NOT_SUPPORTED` (code 4), so a working clip
never pays for the larger blob, and the timeline is the track's under both — so
nothing about seeking changes with it. A second refusal is reported as the real
answer.

**And the reported container cannot be taken at its word** (September 2026).
From the field: *"Could not play: The operation is not supported. (format not
supported, audio/mp3;codecs=mp4a.40.2, 1437 kb)"*. That media type cannot
exist — `mp4a.40.2` is AAC in MP4, and no `MediaRecorder` anywhere encodes
MP3 — but `_startTrack` adopted `recorder.mimeType` unchecked, so WebKit's
bogus report went into the manifest, onto every blob built from that track, and
into the exported filename. Two independent consequences, one certain and one
likely:

- **Certain:** `fileExtensionFor` matched `mp4` anywhere in the string, so that
  label hit the `mp4` branch via its CODECS parameter — the right extension for
  the wrong reason, and any other bogus label would have exported as `.bin`.
  It reads the container alone now.
- **Likely:** a `Blob` whose declared type contradicts its bytes. Measured in
  Chromium, the declared type is ignored entirely and the bytes are sniffed —
  so this is provably harmless there. WebKit checks the declared type against
  `canPlayType` before looking at the bytes, and an MP3 container with an AAC
  codecs parameter is not something it can claim to play. **That half is
  reasoned, not measured**, since the failure is on the one device this cannot
  be tested from.

Two guards, because they fail in different places. `plausibleRecordedMimeType`
keeps a reported type only when its CONTAINER is one a `MediaRecorder` could be
producing — deliberately **not** `isTypeSupported(reported)`, which is
conservative in several browsers and would reject the genuine fallback that
`_recordActualFormat` exists for. And `buildClip` sniffs the clip's first bytes
(`ftyp` / EBML magic / `OggS`) and lets them outrank the label, because a
recording already on disk carries its bad label for ever and the repair has to
reach it. Bytes this build does not recognise leave the label alone — being
unable to tell is not grounds for relabelling someone's recording.

> **Rule: the label on stored audio is a claim, and this one has now been wrong
> in the field twice** — a fallback container that was never written down, and
> a browser reporting a type that cannot exist. The bytes are the only
> authority.

**The label was corrected and the clip was STILL refused** (September 2026).
The same message came back from the device reading `audio/mp4;codecs=mp4a.40.2`
— the right container this time, same 1437 kB — so the label half worked and
the bytes are genuinely being rejected by WebKit. Two things follow, and
neither is a fix yet:

- **The retry cannot have fired**, since it returns true and stays quiet while
  it runs. It refuses only when the failing clip is the track's FIRST segment,
  where there is nothing larger to try — the clip already begins at the track's
  own first chunk and is exactly what "Export part N" produces. If that is what
  happened, the container is not sliceable on iOS at all and no assembly this
  code does can help.
- **So the message now says which clip it was**: `hdr <n> B` for a clip that
  had a header prepended (0 means it began at the track's own first chunk),
  `from track start` when it was already the fallback, plus `describeContainer`
  — `ftyp+moov`, `ftyp+mdat` or `webm`. **The decisive question is whether
  there is an initialisation segment in the clip at all**: `ftyp+moov` says the
  cut found one and the fragments themselves are being refused; `ftyp+mdat`
  says the `moov` is elsewhere (some writers emit it only on stop), which would
  make every clip but a whole finished track unplayable and is not something a
  different cut could repair.

**The FIRST failure carried no detail, which is why it took two taps to learn
anything.** From the field: the first attempt said only *"This browser could
not play the recorded audio"*, and the container and size appeared on the
second — because those are two different paths. The element's own `error` event
is the informative moment and had the bare string; the detailed message came
from the rejection of `play()` on an element that had already failed to load,
which is only reached by tapping again. `_clipDetail()` is shared by both now.

That sequence also says the retry DECLINED on the first attempt rather than
running quietly: it returns true while it works, so a message at all means it
refused — and it refuses only for a track's first segment.

**And one refusal is reported twice.** A refused clip reaches both the
element's `error` event and the rejection of the `play()` waiting on it, in no
reliable order. Each was starting its own rebuild of the same clip — over
Dropbox a second download of the whole track — and the two raced on
`_loadGeneration`, so which clip the element ended up holding was undefined.
`_retryingFromTrackStart` makes the second one join the first silently.

#### "Format not supported" was really "cannot read the bytes" (September 2026)

From the field, on a track-start clip (`hdr 0 B`): *"format not supported,
audio/mp4;codecs=mp4a.40.2, 1435 kB"*, and **no container shape** in the
message, although `describeContainer` had shipped. An empty shape means
`readHead` could not read the clip's first bytes at all; the channel probe
failing on the same session ("could not examine the recording's channels") is
the same fault, seen from a second reader.

**Segments were stored in IndexedDB as `Blob`s.** WebKit stores such a Blob as
a separate file beside the database, and on iOS that reference can stop being
readable: the record is there, `size` answers, and every read fails. The media
element then reports it as an unsupported format, which is why three rounds
of container work could not fix it.

- **Payloads are stored as `ArrayBuffer`s** (`data` on the segment record, the
  track's `init` in the manifest, and the Dropbox download cache), which are
  serialised into the record itself. `readSegment` / `readManifest` rehydrate
  Blobs, so nothing downstream changed.
- **Old recordings are still Blobs.** `readSegment` tests a few bytes and
  returns `{ blob: null, unreadable }` rather than a Blob nothing can read, and
  `buildClip` then takes that segment (or the track header, from the cloud
  manifest's `initBase64`) from **Dropbox**, hash-verified.
- **With no other copy it says so**: an error with `code: 'unreadable'` naming
  the reason, never a decoder's "format not supported".

**A 16-byte probe was not enough** (the next field report): *"can no longer be
read (the assembled clip)"* while some tunes of the same recording played. So a
stored Blob can be readable at its start and not further in — every probe
passed, the cloud copy was never tried, and the clip failed only when its head
was read. `buildClip` now **reads the exact byte range each clip needs** and
builds the clip from those bytes in memory; a range that cannot be read is
taken from Dropbox, and the verified download is written back over the bad
record as bytes (`healSegment`), so the next play is local and works offline.
The message only says a backed-up copy "could not be fetched" when one was
actually tried.

⚠️ The WebKit behaviour is inferred from the empty shape plus the failed probe,
not measured on the device.

**"Check recording" (the player's diagnostic).** Asked for after the fourth
round of one-error-at-a-time diagnosis. `inspectRecording()` reads EVERY byte
of every stored segment and track header, in 256 kB steps so a failing Blob is
located rather than just flagged, and cross-references the Dropbox manifest
(never downloading audio). It is strictly read-only — it does not repair,
which is playback's job. `recordingCheck.mjs` turns the report into a verdict
and a plain-text report the dialog offers to **copy**, so the whole state of a
recording on the phone reaches whoever is diagnosing it in one paste: app
version, user agent, `canPlayType`, storage and persistence, per-part header
state, and one line per piece (`#12 · part 2 · 36:00 · blob · 1435 kB · FAILS
at 512 kB (NotReadableError) · moof+mdat · in backup`). The verdict never says
playback will fetch from the backup unless the backup is confirmed to hold
every unreadable piece; an unreachable backup counts as not covered. If a fresh recording made after this still fails
the same way, the bytes really are the problem and this was not it.

#### The iPhone never had the recording — it was the Dropbox cache all along (September 2026)

The first copyable check report from the device settled it: *"This device holds
no recording for this session"*. The session was recorded on another device, so
**the iPhone had no manifest and no segments of its own and played everything
from the Dropbox backup**, through `remoteSegment`'s download cache in
IndexedDB. That cache stored each downloaded segment **as a Blob** — the same
WebKit hazard fixed for local segments two rounds earlier, in the one place
those fixes never reached. Every symptom in this section fits: no container
shape (the first bytes could not be read), the channel probe failing, and
finally *"That part of the recording is missing"* past the first minute — the
legacy cache entry passed a 16-byte probe, `readRange` then failed on it, and
the failure was recorded only for LOCAL reads, so the loop fell through to
"missing".

- **A cached Blob is never trusted** (`cachedSegment`): only a bytes entry of
  the manifest's size is used; anything else is deleted and downloaded again —
  about a megabyte and a hash check per segment, once.
- **A backup copy that cannot be read says so** (`unreadableBackup`) rather than
  reading as a missing part.
- **The check covers a device with no copy of its own**: it inspects the backup
  manifest and what this device has cached of each piece (`cached bytes` /
  `cached blob` / `not cached`), via the provider's `cached()`, without
  downloading. It also stopped printing "Dropbox: not configured" when it had
  merely not looked.

> **Rule: a device that did not make a recording plays it through a different
> store.** Any fix to how audio is stored or read has to reach the download
> cache too — and a diagnostic that stops at "no local copy" is looking in the
> wrong place for exactly the device most likely to be reporting a problem.

⚠️ `backupStatus()` still reads **"Local only"** for a session this device only
has in the backup, because per-session statuses are set by the upload loop,
which skips sessions with no local audio. The label is wrong for this case and
is not yet fixed.

#### Downloads fixed, then "the clock moves but there is no sound" (September 2026)

With the cache fix in, the check report showed every played piece downloaded
and stored as bytes, reading cleanly. Tunes late in a part then played with a
running clock and no sound. Two independent causes can produce exactly that,
and neither can be told apart from here:

1. **The one-channel correction's AudioContext was only resumed from
   `'suspended'`.** iOS also has **`'interrupted'`** (a call, Siri, the lock
   screen), and a context left there in front of the element is silence with a
   running clock. `_resumeGraph()` now resumes from any state but `running` /
   `closed`.
2. **Where the element puts a mid-part clip.** Seeking by the TRACK's timeline
   was measured in Chromium only. If WebKit rebases a clip to start at zero,
   that seek lands past the end of the audio — early tunes in a part play,
   later ones do not, which is the symptom reported. `_decideTimeline()` reads
   the element's **duration**: the clip's length means rebased
   (`clipOriginSeconds` = clip start), the part's reach means track timeline.

   ⚠️ **`buffered` starting at 0 is NOT evidence of rebasing** — measured in
   Chromium with real MediaRecorder MP4: a clip 6 s into a part reports
   duration 7.25 (the part's reach) *and* buffered `[0, 7.25]`. The first
   draft used it and would have broken every Chrome seek; a test pins the
   measured case. With no evidence (duration `Infinity`) the track timeline is
   kept and labelled `track (assumed)`.

The check report now has a **Playback** section (`playbackDiagnostics()`): the
loaded clip's span, the timeline decision, the element's duration / seekable /
buffered / currentTime / readyState / error, where the last seek was aimed and
where it landed, and the audio graph's state. If the silence survives both
fixes, that section says which half it is.

#### Everything healthy and still silent: the iPhone's silent switch (September 2026)

The next report had every part of the chain healthy: element `playing`,
readyState 4, no error, not muted, landed exactly where it was sought, graph
`running`, correction on. It still made no sound, and now even the first minute
that had played before was silent. The one thing that had changed was
**correction on**: the playback was now going through Web Audio.

**iOS gives Web Audio the "ambient" audio session by default, and ambient audio
obeys the ring/silent switch. A plain `<audio>` element does not.** So on a
phone set to silent, the correction takes audible playback and makes it
silence, while every readout says it is playing. That fits the report exactly,
but it is inferred, not measured on the device.

- `setPlaybackAudioSession()` sets `navigator.audioSession.type = 'playback'`
  (Safari 16.4+) before the context is built and again on every play. Where
  the API is missing, it does nothing.
- **An escape, because nothing else can undo the graph:** "No sound? Play
  without the correction" turns it off on this device (localStorage,
  `sessionAudioNoChannelRepair`). Closing the context is not enough, since an
  element given a `MediaElementAudioSourceNode` outputs through the graph for
  ever. So it swaps in a new element (`audioKey` on the `<audio>`) and carries
  on from the same second.
- The check report prints `audio session: <type>`, including when no clip has
  loaded yet.

> **Rule: anything routed through Web Audio on iOS must declare its audio
> session.** Otherwise a feature meant to improve playback is silent on every
> phone set to silent. That is the usual state of a phone in a pub, and
> nothing on screen will explain it.

#### Playback keeps going on other pages (September 2026)

With sound finally working, the next report was that playback stopped when a
tune's score was opened. That is a route change, and the player lived inside
the Session Analysis view, so the view, the player and its `<audio>` element
were all destroyed with it.

**There is now ONE player, owned by `App.vue` for the life of the app**
(`services/sessionPlayerHost.js`). The view borrows it: `_placePlayer()` (run
in `mounted` and `updated`) hands it the session, detections and listening
state and moves its element into the recording card's `playerSlot`.
`parkPlayer()` moves it back into a hidden holder in `App.vue` when the view
is destroyed, or when the card goes away. A mini player at the bottom of every
other page pauses, resumes or closes it, and returns to the session.

- **Moving the element does not pause it.** The HTML spec pauses a media
  element only if it is still out of the document at the next stable state.
  `appendChild` is an atomic move, and both removal paths (the route change and
  the card's `v-if`) put it back in the same task.
- **The session is set by the view and never cleared on the way out.** Clearing
  it on destroy would be exactly the stop this replaced; a test pins it.
- **Why not `<keep-alive>` on the view:** the view does real work on
  entry and exit (the `?follow=1` auto-start, saving `sessionWorkspace`,
  cancelling file analysis on navigation), and caching it would silently
  change all of it. Keeping only the player alive changes nothing else.

#### A read of the whole chain (September 2026)

Asked for after the third field failure in a row. Three defects found, each
certain and each fixed; the rest of the chain was read and is listed below as
checked, because "I looked and it is sound" is worth as much here as a finding.

1. **The export declared MP3 for a container it could not name.** `new File(…,
   { type: clip.mimeType || 'audio/mpeg' })` — `audio/mpeg` is MP3, which no
   `MediaRecorder` produces, so an unnamed container was exported to whatever
   the user opens it in under a label contradicting its bytes. Exactly the
   mislabelling that had just been fixed inside the app, still live on the way
   out of it. An unnameable container is left unnamed now.
2. **A segment could be filed against a track that had ended.** `_fail()` ends
   a track without flushing and clears `_trackIndexActive`, leaving the pending
   chunks behind; a later flush would write them under index **-1**, and
   `mergeTrack` adds a phantom track there — which `trackRanges` then offers as
   a part to export and `buildClip` cannot assemble. The `stoppedReason` guard
   inside the write chain does not cover it, and that is the whole point: a
   storage stop is deliberately cleared on the next Resume so recording can be
   retried, and the stale chunks are still sitting there when it is. `_fail()`
   drops them, and `_flushPending` refuses to write without a track.
3. **A refusal told the user nothing they could act on.** When even a
   track-start clip is refused there is nothing left for the app to try, but
   there is something for the USER to try: Export hands them the bytes
   MediaRecorder wrote for a whole continuous stretch, which is a plain file
   rather than anything this code assembled. Offered only on
   `MEDIA_ERR_SRC_NOT_SUPPORTED` — a network or aborted failure has nothing to
   do with the container, and sending someone to the export for it wastes
   their time.

**Read and found sound** (worth recording so the next pass need not redo it):
the payload-before-manifest ordering and its delete-manifest-first inverse;
`withSession` serialisation and the sweep gate taken before joining the chain;
`probeManifest`'s three answers on every write path; `storedClockFloor` and the
two redundant guards against a rewound clock; per-track container and channel
recording; `_onChunk`'s stale-track rejection; the chunk cursor and the bounded
extrapolation in `audioSeconds`; `recordedRanges` and the gap drawing;
`_rangeContaining` clamping in `playTune`; the load-generation cancellation in
both `playFrom` branches.

**One documentation drift found:** the notes above say a chunk advances the
cursor "capped at four timeslices". There is no cap in `_onChunk` any more —
the comment beside it explains why one would be wrong ("a busy main thread can
delay a blob containing arbitrarily many seconds"). The code is right and this
description was stale.

#### Segment boundaries: fewer, prefetched, and not shown as a pause (September 2026)

Reported from a session: short skips in playback, and the ⏸ button flicking to
▶ for a moment. The export of the same recording, one continuous file, had no
skips — so it was playback, not capture. Every clip was ONE 180 s segment, and
moving to the next is a reload of the element (new source, metadata, seek,
`play()`), which is not gapless on any browser. The element also pauses itself
at the end of a clip, just before `ended`, and `@pause` passed that straight to
the button (and to the lock-screen card through the `playing` watcher).

- **A clip after the first spans several segments** (`js/clipWindow.mjs`):
  same track, no hole, up to `CLIP_WINDOW_BYTES` (24 MB, ~28 min at 114 kbps,
  ~50 min at 64) and at most 20 segments when sizes are unknown. The FIRST clip
  of a tap stays one segment, because over Dropbox each segment is a download
  before any sound.
- **The next window is built while this one plays**, from the moment it starts
  playing (it was the last 90 s until December 2026, see below). With nothing
  being built it falls back to ONE segment, not a whole window. A tap while a
  prefetch is finishing wins (generation check), and any other load stops the
  prefetch and its remaining downloads.
- **`onPause` holds ⏸ through a handover** (`audio.ended` with more recording or
  a loop to follow); a failed handover, a refused `play()` and an element error
  set it back.
- A seek anywhere inside the loaded clip seeks in place rather than reloading.

**Playback went silent for ~10 s every 15–20 minutes, and could not be paused**
(December 2026). A window is up to 20 segments, over Dropbox 20 downloads in a
row, and 90 s was not enough on a slow connection: `onEnded` waited for the
whole window. ⚠️ Read from the code; not reproduced on the device.

- **At the end of a clip, what has arrived plays.** `clipCutoff()` tells
  `buildClip` to stop after the segments it has; the rest is prefetched while
  that shorter clip plays. A failed download mid-window ends the clip there
  too. `remoteSegment` shares a download already under way.
- **Pause works while waiting.** The element has already ended, so it fires no
  `pause` event. While `waitingForAudio` is set, `_pauseRequested` alone decides
  whether the next clip plays when it lands.
- **Between a new source and its `loadedmetadata`, a seek or pause edits the
  pending request** (`pendingSeekSeconds`, `_autoplayAfterLoad`). Seeking the
  element directly ended the wait early: the metadata then went back to the old
  target and played over a pause. Found in review of PR #163.
- **"Play when ready" is one flag from the start of a load to its metadata**
  (`_building`, then `pendingSeekSeconds`; `_playWhenReady`). A clip superseded
  while another is being built neither plays nor ends the wait, and a pause or ▶
  during a download is obeyed. Capturing `autoplay` as an argument lost both.
- "Loading…" shows after 400 ms, also in the mini player and the live view.
- After a failed handover ▶ loads the next segment; it used to start the
  finished clip over.

⚠️ **The remaining boundaries are still reloads**, now every window rather than
every segment, and each is only a switch to a blob already in memory. Truly
gapless needs Media Source Extensions (`ManagedMediaSource` on iOS 17.1+) and
has not been attempted. Verified in headless Chrome by
`e2e/session-audio-chain.mjs` (real MediaRecorder, 3 s segments: a mid-track
window decodes as one file, and the player crosses a boundary with no pause
flip — the old player fails it), **not yet on an iPhone.**

**A manual mute silences the RECORDING without stopping detection.** The
mechanism is `MediaStreamTrack.clone()`: a cloned track shares the microphone
but carries its own `enabled` flag, and a disabled audio track emits silence by
spec — so `mic.js` records from a clone while the analysis graph reads the
original. Muting the capture track instead would stop the tune list dead, which
is not what "do not record this conversation" means. Chosen over a `GainNode`
into a `MediaStreamAudioDestinationNode` (which routes recorded audio through
the Web Audio graph — a flakier path through WebKit) and over stopping the
recorder (which compresses the timeline; silence encodes to almost nothing, so
keeping it running is nearly free and keeps every offset valid).

An automatic music/speech classifier was considered and deferred: the error rate
in a pub is real in both directions and the two errors are not symmetric —
muting real music costs the user the recording they asked for. The audio from
this feature is the corpus to calibrate one on, if it is ever built. **If one is
built, it must not gate on the tune MATCH**, tempting as that is given the score
is already computed every cycle: its false negatives are systematically the
unrecognised tunes — one not in the index, an unusual setting, a poor window —
so it would delete exactly the audio the user most wants to go back to. The
signal has to be "is this pitched, sustained, melodic sound", independent of
whether anything matched.

Four mute rules, each mutation-verified: **the recording keeps running while
muted** (the timeline stays 1:1 with the evening); **a reacquired microphone and
a resumed session come back MUTED** (silently un-muting records something the
user believes is private and cannot be undone; staying muted loses audio the
user can see is being lost, since the bar shows a running counter); **a NEW
session starts recording** whatever the last one was doing (nothing on screen
connects it to a button pressed hours earlier); and **mute reports failure
rather than pretending** on a browser that cannot clone. `mutedRanges` are drawn
as hatched bands on the timeline, and an open range is closed at `end()`.

**Whether to record is a PER-SESSION decision, so the switch is on the Session
Analysis page, not in Settings** (moved after the first device test). Some
evenings are ones to record and most are not, and Settings is a different route
that a session keeps listening through — so the control has to reach the
session already running, which is what `liveAnalysisService.syncAudioRecording()`
does. It is on the start card too, since whether tonight is one to record is
usually known walking in.

⚠️ **`store.userSettings` IS NOT VUE-REACTIVE.** It is a plain object assigned
in the store's constructor, so a `computed` reading it has no reactive
dependency at all — Vue evaluates it once and caches that value for the life of
the component. The record switch was written that way and showed a frozen
position: it read "Recording this session's audio" while nothing was being
recorded, and only appeared to work at all if Settings had been opened first,
because `Settings.vue` puts the same object in its own `data()` and Vue
deep-observes it there. **Any view binding a `userSettings` field needs local
`data` refreshed explicitly**, the same pattern `store.currentUser` already
forces.

⚠️ **The SFC test harnesses cannot catch this.** They install computeds as
plain getters, evaluated on every read, so an uncached getter always looks
correct — the stale switch passed every test. Anything that must track a change
to a non-reactive source belongs in `data`, and its test must assert on the data
field. A green harness test is not evidence that a computed updates under a real
Vue runtime.

**The switch's LABEL is neutral and never says "Recording…".** A session merely
existing is not recording: it can be paused, out of storage, or its encoder can
have failed. The switch is a control; what is actually happening is reported in
exactly one place, the session bar's REC/MUTED chip, which is on every route.
Two places claiming it is how they come to disagree.

**Reconciling the recorder against the setting is SERIALISED, and the setting is
read late — inside the queued body, and again after every await.** `resume()`
awaits a manifest read, and an OFF landing inside that window saw `isActive`
false (resume has not claimed the session yet), concluded there was nothing to
stop, and returned; the older ON then completed and started recording *after an
explicit opt-out*, until the loop's next cycle noticed. The two guards cover
each other, so each has a test that isolates it: the re-read by flipping the
setting only once the job is inside `resume()`, and serialisation by asserting
two reconciles never overlap — which the end state alone cannot show.

**The switch reads the RECORDER while a session is open**, not the stored
preference — so it can never claim to be recording something that is not being
recorded. A start that fails (no storage, an unreadable manifest) snaps it back
off with the reason in the session bar, and recording stopping on its own
reaches it through `sessionAudioState`. With no session open there is nothing
running to report and it shows what the next one will do.

`userSettings.recordSessionAudio` still stores it, as what the NEXT session
starts as, so the usual answer is remembered. That carry-over is only safe
because an inherited "on" is never invisible: the session bar shows a REC chip
on every route for as long as it is recording. Settings keeps the parts that
genuinely are permanent — quality, storage used, and deleting recordings.

### Dropbox backup, and the four things it broke

**The app key is per-APP, not per user, and no user ever opens the Dropbox
console.** One registration, its public key shipped in the build
(`VUE_APP_DROPBOX_APP_KEY`, with a fallback in `dropbox.js`); users tap Connect
and approve. There is deliberately no Settings field for an app key — that would
push a developer's concern onto everyone. The console steps in
`docs/dropbox-backup.md` are one-time deployment steps, and that doc now says so
explicitly, because it read as though users had to perform them.

**A whole-session file is written to a flat `/recordings` folder, opt-in.**
Segments are how audio is stored and are useless to anything that is not
FolkFriend. The concatenation is free — `buildClip` already produces exactly the
bytes MediaRecorder would have written, which is what local "Export audio"
hands you. Four rules: only for a FINISHED session (a live track is still
growing, so every segment would re-upload the whole file), one file per
continuous stretch (two tracks carry two container headers and cannot be
joined), a rename MOVES the file rather than re-uploading it and orphaning the
old name, and `deleteDropboxCopy` reaches both locations because the file lives
outside the session folder.

⚠️ **`files/upload` is capped at 150 MB and this client aborts at 60 s.** A
three-hour recording is rejected outright above ~96 kbps and needs ~11.5 Mbit/s
at 64 kbps to beat the timeout, so `uploadLarge()` uses an upload session in
8 MB pieces — each its own request with its own deadline. **Anything here that
can exceed a few megabytes must use it, not `upload()`.**

⚠️ **A Dropbox app is capped in Development status** (50 linked accounts at the
time of writing) until it is submitted for production approval. That is the one
real barrier to "any user can just connect", and it is invisible from the code.

Audio backup to the user's own Dropbox is opt-in and off by default
(`docs/dropbox-backup.md`). Four defects came out of integrating it, three of
them instances of rules this feature had already learned:

1. **`sessionAudioState` is the RECORDER's event and nothing else may send it.**
   Backup progress was announced on it with a payload of only `{ sessionId }`,
   so every recorder field read `undefined` and `SessionStatusBar` — which
   renders straight from that payload — cleared the REC chip, the muted
   indicator and any storage error **while recording continued**, on a 30 s
   timer, in the direction that understates recording. Dropbox has
   `dropboxStateChanged` now. One event, one meaning; the bar's test asserts it
   ignores the other.
2. **A refresh may only ADD to what is known.** The player assigned the result
   of a manifest read even when it was null, and that read answers a failed
   IndexedDB lookup exactly as it answers "no recording" — so one hiccup took
   the player off screen mid-session. Fourth instance of lenient-read-as-absence.
3. **`main.js` must mount the app whatever Dropbox does.** It gated the mount on
   the callback handler and started the service before mounting, so a throw in
   an opt-in feature that is off by default left a blank page. It also claimed
   any tab carrying a callback query string — including a stale one from
   history, where there is no opener to hand the code to — and never mounted.
   Both are wrapped, the mount is unconditional, and a callback with no opener
   falls through to the app.
4. **"Delete session" has to reach the cloud copy.** It deleted the local audio
   only, and the record that pointed at the remote copy was then gone, so
   nothing in the app could reach it — three hours of a room orphaned in the
   user's Dropbox. `deleteCloudAudio()` is called from the explicit deletions
   only, never from the reclamation sweeps: a local tidy-up must not destroy the
   user's own Dropbox files.

#### Staying connected: offline access and a refresh token (September 2026)

Reported from the field as "the imported session synced but the phone has no
audio". Neither device was connected to Dropbox any more. `connectDropbox`
asked for `token_access_type: 'online'` — a four-hour access token and nothing
to renew it with — so every device dropped to **Reconnect required** a few
hours after connecting, and from then on nothing was backed up and no other
device could fetch its audio. Nothing on screen outside the storage panel said
so.

It asks for **offline** access now, and `services/dropboxAuth.mjs` trades the
refresh token for a new access token five minutes before each expires. PKCE
means the refresh carries only the refresh token and the public app key — no
secret in the build. Three rules, each pinned in `test/dropboxAuth.test.mjs`
and verified by reinstating the bug:

1. **A refresh that fails on the network is not a refusal.** Offline, a
   captive portal or a Dropbox 5xx/429 keeps the credentials and reports a
   transient error; only 400/401 from the token endpoint (a revoked grant) is
   `'auth'`. Treating the first as the second is the reconnect-every-flight
   behaviour this replaces — the lenient-read-as-absence rule again, applied to
   credentials.
2. **One refresh at a time**, shared by every caller that finds the token stale.
   Two TABS refreshing is harmless (Dropbox does not rotate refresh tokens), and
   a tab adopts another's refreshed token from the `storage` event without
   tearing its backup state down.
3. **A refresh landing after a disconnect is not saved.** And Disconnect
   **revokes** the grant at Dropbox (`auth/token/revoke`, which also ends the
   refresh token), best-effort and not blocking — a refresh token is a
   long-lived credential and forgetting it locally does not end it.

The transport retries a 401 once with forced-fresh credentials before calling it
an auth failure, and the coordinator decides "connected" by
`credentialsUsable()` — a refresh token counts even when the access token beside
it has expired, which the old `expiresAt` checks did not know.

A grant from before this change has no refresh token, works until it expires,
and then needs one last reconnect.

#### A fifth: "The Dropbox session has changed" on a device that changed nothing

Reported from the field (September 2026) — an iPhone showing a session recorded
on an iPad, permanently **Backup pending** with *"The Dropbox session has
changed. No files were overwritten."* and a Retry button that could never
succeed. Nothing had touched Dropbox.

**The conflict guard tested for DIFFERENCE and called it staleness.** It
compared the local session record against the copy in `session.json` with
`JSON.stringify` and treated any inequality as another device having edited the
cloud copy. Two devices sharing a session through Firestore hold copies that
differ as a matter of course, and for at least three independent reasons:

- `lastActiveAt` is stamped `Date.now()` on **every** `_persistSession`, so the
  recording device's record moves on after each backup;
- `name` and `placeName` are re-derived per device by `_liveSessionLabel` from
  *that device's* list of places;
- a Firestore round trip hands the fields back in its own order, and
  `JSON.stringify` is order-sensitive.

So on the device that did not write the cloud copy — exactly the device the
feature exists for, the one reading a session it received over Firebase —
"different" was the ordinary state, and the backup was refused for ever.

The guard had no way to tell which copy was newer, because nothing on the record
said. `updatedAt` is that field now: stamped by `store.upsertLiveSession` and
`updateLiveSession`, monotone **per record** (`Math.max(Date.now(), previous + 1)`,
so a slow clock cannot write a stamp below the copy it just derived from), and
it rides the Firestore document to every device for free.
`mayReplaceRemoteSession` refuses only a **strictly newer** cloud copy. A cloud
copy written before the field existed reads as 0 and is replaceable — which is
what unsticks an install already in this state, and costs nothing since the
refresh stamps it.

A genuine conflict now resolves itself rather than sitting there: the device
holding the newer copy pushes it to Firestore, every device adopts it, and the
next pass has the newer stamp locally. The irreplaceable half was never what
this guard protected anyway — the **audio** is immutable segments, protected by
`backupSession`'s own "Dropbox contains audio absent from this device" check,
the content-hash verification, and the rev CAS on every upload.

**And one conflicted session took every session behind it down with it.** The
metadata loop `break`s, where the audio loop above it breaks only on a
transient, whole-account fault (`auth`/`full`/`rate`/`network`). So the first
session stuck in conflict silently stopped the rest of the log from syncing at
all. Same rule in both loops now.

> **Rule: a cross-device guard needs a version, not an equality test.** Firestore
> arbitrates at the document level and tells a reader nothing about whether the
> copy in front of it is ahead or behind. Anything comparing two devices' copies
> has to carry its own stamp.

Three cases in `dropboxIntegration.test.mjs` and one in `liveSessions.test.mjs`.
Note the first of those has to **clear the receipt**: this device never backed
the session up itself (it holds the cloud manifest because it *played* the
audio), and without clearing it the test passes through the "a copy this device
wrote is its own" shortcut and never reaches the rule it exists to pin — it
survived the mutation on the first attempt.

Verified by reinstating each bug: the equality-only guard fails 2, the
unconditional `break` fails 1, dropping the stamp from `upsertLiveSession` fails
1, from `updateLiveSession` fails 1, and a plain wall clock with no monotonic
step fails 1.

#### An outside review found six more (September 2026)

A second reviewer went over the session-audio and Dropbox work end to end. Six
findings, and the two serious ones are both the same shape as things already
learned here: **a fact recorded on one device only, and a guard that runs once
when it needs to run every time.**

1. **A deletion was recorded only on the device that made it.** "Delete Dropbox
   copy" removed the cloud files and wrote a local exclusion key — so any other
   device still holding that session's local audio saw a session with audio and
   no cloud copy, did exactly what it is for, and uploaded the whole recording
   again. The deletion undone by a machine that was never told about it.

   A deletion is a SHARED fact, so it is written into Dropbox:
   `/deleted/<id>.json`, published **before** any file is removed (an
   interrupted delete then leaves the marker rather than a half-emptied folder
   nothing explains) and **outside** the folder being deleted. Every device
   reads it and adopts the exclusion locally, which is also what keeps this
   cheap: the listing is taken **lazily, once per pass, and only when the pass
   is about to upload something**, so a settled account still makes no requests
   at all — `syncDropbox()` runs every thirty seconds for as long as the app is
   open, and a listing on each of those would be a request a minute, for ever,
   about nothing. `enableSessionBackup` ("Retry backup" for one session) deletes
   the marker as well as the local key, or the next pass would read the deletion
   and switch the session straight back off.

   > **Rule, the second half of the one above it: a cross-device decision needs
   > a cross-device record.** A version says which copy is newer; this says the
   > copy is gone on purpose. Neither can live in one device's IndexedDB.

2. **The repair graph was resumed only when it was built.** A browser suspends
   an AudioContext whose page is backgrounded, and an element that has been
   given a `MediaElementAudioSourceNode` outputs through the graph
   **permanently** — so a context resumed once at construction and never again
   means SILENCE on every play after the first time the phone was put down, not
   merely an uncorrected recording. `_resumeGraph()` runs on every `_play()`,
   and a resume that does not take sets `channelRepairStalled`, which says so on
   screen: the two outcomes sound completely different out of a phone and there
   is no console on the device this matters on.

   The same finding noted that `_play()` is reached from `onLoadedMetadata`,
   several awaits after the tap — which is not a user gesture on iOS however it
   started. `playFrom()` and `togglePlay()` now call `_prepareAudioGraph()`
   **synchronously, before their first await**, so the graph is built while the
   gesture is still current. `_probeChannels` reconfigures an existing graph but
   still never builds one (`_applyChannelRepair({ build: false })`).

3. **A slower seek could overrule a newer one.** `segmentIndex` names the
   segment currently *in* the element, and a load only sets it once its clip is
   built — which over Dropbox is a download and a hash verification. So while a
   load was in flight, a seek back into the loaded segment took the "already
   loaded" branch, and the older request then landed, replaced the source and
   sought to ITS target. Every seek now bumps `_loadGeneration`, including that
   branch: a newer seek invalidates the ones before it.

4. **The timeline claimed audio the detector never looked at.** `audioSeconds`
   is stamped when the analysed window's PCM is READ, i.e. where that window
   *ends* — so a cluster's audio finishes at its last stamp, and
   `clusterDetections` was adding a whole window on top. At the live defaults
   that painted every tune over ten further seconds of recording, and the "now
   playing" label under the strip kept naming it for those ten seconds too.

   The other end is reached the right way round: the player draws each block
   from the persisted `audioAnchorSeconds` (the first window's midpoint) rather
   than from `audioStartSeconds` (where that window ended), which is both
   truthful and what gives a row matched in a single window a visible extent.
   `audioStartSeconds` keeps its meaning — it is persisted, and the anchor is
   derived from it.

5. **The channel probe assumed the first four seconds spoke for the evening.**
   It ran once per session, on the first track. A track is one continuous
   `MediaRecorder` run, and Pause, Resume and a reacquired microphone each start
   a new one — so a later track could be on a different device entirely, and
   applying the first track's finding to a later MONO track means an explicit
   one-channel downmix at gain 2, i.e. twice as loud as it was recorded. It is
   per track now, keyed by the loaded clip's `trackIndex`.

   And **silence is inconclusive, not "nothing to correct"**: a muted opening
   and a dead channel decode identically, so a session muted for its first
   minute was being declared healthy. An inconclusive answer is retried from
   further into the same track — offsets `[0, 30, 120]` seconds, three attempts
   and no more, because a genuinely silent recording must not be decoded again
   on every manifest refresh of a live session.

6. **The conflict message offered a recovery the app could not perform.** The
   refusal said to "restore or review that copy", and nothing could do either:
   "Recover missing sessions" deliberately skips a session that already exists
   locally, so unless Firebase happened to deliver the newer version the Retry
   button could never succeed. `sessionConflict(id)` returns the two copies side
   by side and `resolveSessionConflict(id, 'local' | 'remote')` settles it.

   Neither branch reaches past the version rule: both make the LOCAL record
   legitimately the newest copy and let the ordinary backup replace Dropbox with
   it, so the decision rides Firestore to every other device rather than being
   re-fought on the next pass. The stamp is taken above **both** copies —
   a phone whose clock runs ahead writes a session stamped in the future, and a
   resolution stamped from the local record alone is still the older one, so the
   backup is refused again immediately and the button reads as having done
   nothing. A conflict is also labelled `'Needs review'` rather than
   `'Backup pending'`: retrying cannot change it, and calling it pending is what
   left a button being pressed for ever against a state it had no way to move.

**Also from that review, on the interface rather than the mechanism:**

- **The volume meter is labelled, and clipping is reported separately.** It sits
  beside transport buttons and the detection LED, which mean entirely different
  things, and an unlabelled bar of lights next to them reads as a confidence or
  quality indicator — it is neither: it is the level arriving from the
  microphone and it gates nothing. Its red LEDs start around −13 dBFS RMS and
  have never meant clipping.

  So: it says *Mic*, its aria-label says "Microphone input level", and
  `micService.getPeakLevel()` drives a separate CLIP indicator. **RMS is an
  average and averages hide clipping completely** — a signal hitting full scale
  on every peak can sit twelve dB down on RMS and light exactly the same LEDs as
  a healthy one, which is how a recording nobody can use gets made while the
  display says it is fine. The peak is accumulated in the loop `_accumulateRms`
  already runs, held for four polls (a clip is momentary; the meter looks once a
  second), and both readings reset on read so one clip is never reported twice.
  The thresholds of the LEDs themselves are deliberately unchanged: the reviewer
  was right that there is nothing to calibrate them against yet.

- **The recording card exists only where there is a recording.** It was gated on
  there being an active session rather than on there being audio, so every
  session ever saved carried a full card of backup explanation and Delete
  buttons about audio that did not exist — which at phone width pushed the tune
  list off the first screen. `hasSessionRecording` reads `audioSessionIDs`
  (which already covers a cloud-only copy) plus "this session is recording right
  now", since segments are only written every three minutes and a card that
  appeared part way through the first tune would be its own kind of surprise.

- **Transport first, storage collapsed underneath.** The player is above the
  backup panel now, and the panel is a collapsed expansion panel — but **never
  silent**: the backup state travels in its header, so closing it cannot hide
  that a session is not backed up, and a conflict (the one backup state waiting
  on the user) opens it by itself.

- **The timeline strip is a real slider.** It was a click-only `div`: no
  keyboard seeking, nothing for a screen reader, and no way to land on a given
  second of a three-hour evening where one phone pixel is about twenty of them.
  It has `role="slider"`, `tabindex`, live `aria-valuenow`/`aria-valuetext`,
  arrow/Page/Home/End bindings, labelled time ticks under it, and ±15 s skip
  buttons either side of play — which are the precise control a phone needs.
  `onStripKey` calls `preventDefault` only for keys it acts on, so Tab still
  leaves the control.

Tests: 10 new cases in `sessionAudioPlayer.test.mjs` (37 total), 8 in
`dropboxIntegration.test.mjs`, 4 in `sessionAnalysisView.test.mjs`, 1 in
`sessionAudio.test.mjs` and 1 in `mic.test.mjs`. Verified by reinstating each
bug: the extra window fails 6, an uncancelled pending load fails 1, resuming
only at construction fails 2, one probe for the whole session fails 1, silence
read as conclusive fails 2, blocks drawn from the window end fail 2, a
device-local deletion fails 1, a marker never written fails 1, a retry that
leaves the marker fails 1, a conflict labelled "pending" fails 1, a resolution
stamped from the local copy alone fails 1, an always-visible recording card
fails 2, and a peak that is really the RMS fails 1.

Two of those tests needed the fakes to be less tidy first, which is the
recurring lesson of this feature: `FakeAudioContext` had to model a context that
can be suspended after construction and a resume that fails, and the fake clip
builder had to let a test hold a load open and release it — a `buildClip` that
always resolves immediately cannot express two seeks racing at all.

**Still unverified, and named as such by the reviewer:** physical iPhone
interruption and recovery, a real Dropbox account, and long multi-segment
seeking. Arbitrary `MediaRecorder` chunks are not guaranteed independently
playable by the recording specification, so real container and browser coverage
is still the thing that would settle the remaining container questions.

### The backup is the only true snapshot, and is tested as one

`app/test/userDataBackup.test.mjs` (14 cases) exists because nothing tested the
backup's own robustness — the ~15 existing cases that touch export/import are
feature tests that happen to route through it (AI summaries surviving a
restore, the dataset selection in an old backup, a sightings round trip).

It matters more than the other stores: Firebase holds ONE live copy, so a
mistaken "clear" propagates everywhere, and Dropbox holds only the audio. Four
defects were found by writing those tests, all in `importUserData`:

1. **Absence was treated as deletion.** `historyItems` and `favouriteItems`
   were written as `payload.x || []`, so a file missing them — hand-edited,
   truncated, written by something else — silently destroyed every favourite.
   The other three collections were already guarded; now all of them are. The
   other half of the rule still holds: an export with nothing in it writes an
   empty ARRAY, which is present and must still restore as empty, or a
   deliberately cleared backup would put the data back.
2. **The version was the only gate.** Any JSON carrying `version: 5` went
   straight into IndexedDB. `_importProblem()` is the structural check, and
   unlike `indexPayloadProblem` it leans toward strictness: a false rejection
   costs nothing, because the file is still there to try again, while a false
   acceptance overwrites the data the user was protecting.
3. **Writes were LENIENT.** `_dbSet` logs and continues, so a failed restore
   reported "✓ Data restored successfully" over the top of it — to someone who
   is already recovering from something going wrong.
4. **There was no rollback.** Five sequential writes; a failure at the third
   left the user half-restored with the old data already overwritten. The
   previous values are snapshotted first (strictly — an unreadable store
   refuses before touching anything) and put back if any write fails.

**`exportUserData` reads STRICTLY and refuses rather than writing a partial
backup.** Every getter it used answers a failed read with `[]`, so one transient
error produced a file that looked complete and had silently lost every
favourite, or an entire year of sessions — discovered while restoring it, which
is the one moment nothing can be done. Sessions have been in the export since
v5 and carry the tune list, times, place and the playback offsets; the audio
itself never does, and its Dropbox copy is the backup of that.

**Privacy is why several of these choices are not configurable.** Three hours of
a pub records everyone in it. Off by default; a **REC chip in the session bar**
on every route; **never synced** (and no `hasAudio` flag on the session record —
on another device that would be a lie); **not in `exportUserData`**, which stays
version 5; and deleted with its session from every path, because that happens in
`store.deleteLiveSession()` rather than at the call sites.

Verified by reinstating each bug: writing the manifest before the payload fails
3 tests, restarting the clock per track fails 2, always prepending the init blob
fails 3, letting a clip cross a track boundary fails 1, mirroring the displayed
`startSeconds` semantics in the collapse fails 1, dropping the audio fields from
`_persistSession` fails 2, and dropping them from `clusterDetections` fails 6.
For the mute: muting the capture track rather than the clone fails 3 in
`mic.test.mjs` (and the fake must model a disabled track as silence, or one of
those passes against the bug), un-muting on a pipeline rebuild fails 1, letting
a double tap open a second range fails 1, and restoring a CLOSED range as muted
fails 1.

**Six defects found in review, each of which looked right and did nothing
visible.** They are worth listing because five of the six share a shape — a
guard that reads the wrong half of a two-part state:

1. **The recording setting was read once, at start.** A paused recorder still
   holds its session, so `isActive` stays true; turning the setting off and
   resuming skipped `resume()` while the analysis loop restarted the recorder
   anyway — recording after an explicit opt-out. `_syncRecorderToSetting()` now
   runs every cycle and reconciles in BOTH directions, so the toggle also takes
   effect mid-session without a Pause (Settings is a different route, and the
   session keeps running while the user is on it).
2. **Playback guessed when it did not know.** Detections are stamped
   immediately; segments are written every 180 s. `_segmentFor` fell back to the
   *last stored* segment, so a tune from the pending segment played unrelated
   audio from minutes earlier — indistinguishable from a working button, and
   permanent after a crash or a refused quota write. It now returns null unless
   a segment genuinely covers the moment, and the view gates the ▶ on
   `audioCoveredSeconds` so the button appears when the audio lands.
3. **`savedTunes()` dropped the audio offsets.** Editing a stored session
   re-serialises every row, so a field it forgets is gone — and then synced, to
   devices where the recording never existed to re-derive it from. Nothing on
   screen showed the loss until every ▶ and every timeline block had vanished.
4. **Only LOCAL deletes reclaimed audio.** A session deleted on another device
   arrives through `_mergeRemoteRecords`, never `deleteLiveSession()`, so its
   recording stayed on the device that made it indefinitely — contradicting the
   delete-with-session promise, and leaving three hours of a room on disk.
   `_reclaimOrphanSessionAudio()` runs after the merge and explicitly protects
   the OPEN session, whose manifest exists moments before its record does.
5. **The manifest kept the REQUESTED container.** `_startTrack` adopted what the
   encoder actually reported but never wrote it down, so a fallback to the
   browser's own container wrote WebM bytes that the export named `.m4a` and the
   player handed to a decoder as MP4 — presenting as corrupt audio rather than a
   mislabelled file.
6. **A storage stop could not be retried by an ordinary Pause/Resume.** The
   reset sat *after* `resume()`'s "already ours" early return, so only a reload
   cleared it. Only `'storage'` is cleared — `'encoder'` and `'unsupported'`
   describe the browser, not something the user can change between two taps.

The test that would have caught (5) needed the fake to report a container
different from the one requested; echoing the request back passes against the
bug. Same lesson as the mute fake and the disabled-track silence.

**A second review round found four more, three of them created by the first
round's own fixes.** That is the pattern worth remembering: each fix added a
new reader of existing state, and inherited an assumption that was true only
for the old reader.

7. **The sweep in (4) used LENIENT reads.** `getLiveSessions()` answers a failed
   read with `[]` — correct for rendering a list, catastrophic as the input to a
   delete: "no sessions exist" is precisely what makes it reclaim every
   recording on the device, irreversibly, during a routine sync merge, with
   nothing on screen. It uses `getLiveSessionsStrict()` and a strict open-session
   read now, and abandons the sweep entirely if either fails. Exactly the rule
   the store already learned for `_withRecords`; a destructive step needs it
   most.
8. **Coverage from (2) froze after the first segment.** The `sessionAudioState`
   handler skipped a session already in `audioSessionIDs` — right when its only
   job was to make the player appear, silently wrong once it also tracked how
   much audio was committed. No tune after the first three minutes ever gained a
   ▶ until the view was reloaded.
9. **The storage-stop reset from (6) was unreachable from the real Resume.** It
   lives in `sessionRecorder.resume()`, but the recorder still OWNS the session
   after a Pause, so `_syncRecorderToSetting()` reached `ensureRecording()`
   directly and never called `resume()` at all. The previous test called
   `resume()` by hand — a path the app does not take — and so passed while the
   app stayed stuck. `_syncRecorderToSetting({ resuming })` now distinguishes a
   lifecycle transition from the loop's periodic check, which also stops the
   loop retrying a full segment's encoding every three minutes for ever.
10. **The format fix in (5) could mislabel a resumed session's older segments.**
    An existing MP4 session whose encoder falls back to WebM had the
    session-wide mimeType rewritten under segments that really were MP4. Format
    is recorded **per track** now, and `buildClip` prefers the track's own —
    which costs nothing, since a clip never spans a track and export is already
    one file per track. The session-level value is only ever the first track's.

**A third round found two more, and both are the same two mistakes again.**
Worth stating as rules rather than incidents:

11. **`reclaimOrphans()` was lenient in exactly the way (7) was.** It read
    manifests through `listManifests()`, which turns a failed read into a
    *missing* manifest — and then deletes every segment no manifest claims. One
    transient error destroys a whole recording, from a screen the user opened
    to look at their sessions. It now reads strictly and abandons the sweep if
    anything fails, and a manifest whose schema it does not recognise
    **protects** that session's audio rather than condemning it (it may be a
    newer format — the tune index's read-side rule). It also could **race the
    payload-first/manifest-second window**: a sweep between the two deletes the
    new payload, and the manifest then lands naming audio that is gone, which is
    precisely the state that ordering exists to prevent. Sweeps and writes are
    now serialised, with the gate taken *before* joining the per-session chain
    so the sweep waiting on those chains cannot deadlock.

    > **Rule: a read that feeds a delete must be strict.** "Could not tell" has
    > to mean "delete nothing", never "delete everything". This is the second
    > time it was got wrong in this feature.

12. **`_fail()` ended a track without committing the clock.** `_stopTrack()`
    advances `_committedSeconds`; `_fail()` did not, so after a storage stop the
    next track restarted at the *failed* track's start and laid new audio over
    segments already written at those offsets. Two segments then claim the same
    seconds and every later detection seeks into the wrong one. The existing
    test ran out of space on the FIRST segment, where restarting at zero is
    invisible — the bug lived entirely in the case the test did not cover.

    `_adoptStoredClock()` is a second, independent guard on the resume path
    ("never start behind what is stored"). Because the two are redundant, each
    is pinned by its own test: with both present, either can regress unnoticed.

13. **A RECORDING IS NOT NECESSARILY CONTINUOUS**, which is what (12) made true
    and the UI had not been told. Stepping the clock past a segment that could
    not be stored leaves a real hole, and coverage was tracked as a single
    "playable up to" figure — so a tune inside the hole got a ▶ that found no
    segment and failed, and the timeline drew that stretch as recorded. Both
    now work from actual segment RANGES (contiguous runs merged, with a 0.25 s
    tolerance because segment ends are wall-clock measurements that meet within
    microseconds rather than exactly), and the strip draws the gaps.

    > This is the shape the whole review found five times over: **a fix adds a
    > new reader of existing state and inherits an assumption that was only
    > true for the old one.** Here the assumption — "coverage is one contiguous
    > run from zero" — was true right up until the previous fix made it false.

14. **The hole has to survive a reload, and the stop marker cannot carry it.**
    A new recorder restored `manifest.totalSeconds`, which is the end of the
    last SAVED segment — i.e. where the hole begins — so audio recorded after a
    reload took the timestamps detections from the lost interval already had.
    `manifest.clockFloor` is the durable record: monotone, written by `_fail()`
    beside the stop marker, and **never cleared**, because `stopped` is cleared
    on the next resume so that recording can be retried and a second reload
    would otherwise lose the hole entirely. `storedClockFloor()` is the single
    rule both resume paths use.

15. **The 12 s preroll had to be clamped to the tune's own recorded stretch.**
    A tune 5 s after a hole was sought from 7 s inside it, found no segment, and
    reported the audio missing — for a tune whose audio was right there. The
    clamp also removes the negative-seek case at the start of a recording. Full
    preroll everywhere else, which is the point of it: a cluster's start is the
    moment its first matching window *ended*, so the bare offset lands past the
    opening phrase.

    `app/test/sessionAudioPlayer.test.mjs` (37 cases) exists for this — the
    player had no tests of its own, and both of these live entirely in it.

16. **`readManifest()` collapses three answers into `null`**, and `resume()`
    read that as "no recording exists" and called `begin()` — which writes a
    fresh empty manifest over a real recording and orphans every segment it
    named. "Nothing stored", "the read failed" and "a newer build wrote this"
    are the same value to a reader that only wants to play something, and
    completely different to one about to WRITE. `probeManifest()` keeps them
    apart; only genuine absence may create. **Third instance of "could not tell
    means it is gone" in this feature** — after the orphan sweep and the
    session sweep — and the first on a write path.

    `begin()` holds the same invariant on its own terms, so no future caller
    can reintroduce it. The two are redundant, so each is pinned by what only
    it produces: the resume guard by its MESSAGE, since begin() can only say
    "this session already has a recording", which is wrong and unactionable for
    a transient read failure.

17. **`playTune()` sought even when nothing contained the tune.** With no
    containing range there is nothing to clamp to, and `start - 12 s` lands in
    the PRECEDING stretch — so a tune just inside a hole played unrelated audio
    rather than failing. It refuses now. The view does not offer a button
    there, but it decides from state that can be a moment stale while a segment
    is being written, so the player has to hold the line itself.

18. **`stoppedReason` values are a vocabulary, and one word meant two things.**
    `'unsupported'` already meant "this BROWSER cannot record", which the
    session bar deliberately does not report — nothing was ever promised. (16)
    reused it for "this SESSION's recording was written by a newer build",
    which is the opposite situation: recording works here, it is off for one
    session, and the user can act on it. It was silently swallowed, so
    recording just stayed off with nothing on screen — the exact failure the
    REC chip and the error line exist to prevent.

    `'manifest-unsupported'` is its own reason now, and the suppression matches
    **exactly** rather than by prefix or substring. The full vocabulary is
    listed on `stoppedReason` in `sessionRecorder.js`: only `'unsupported'` is
    silent; `'storage'`, `'encoder'`, `'unreadable'`, `'manifest-unsupported'`
    and `'exists'` are all things the user needs told.

19. **There are TWO merge paths and they must combine offsets the same way.**
    `collapseConsecutiveSameTune` (liveAnalysis) did; `mergeAdjacentDetections`
    (sessionAnalysis, active only when `mergeGapSeconds` is set) kept the first
    cluster's values. Recording can be turned on BETWEEN two nearby clusters of
    the same tune — the switch is on the session page for exactly that reason —
    so the earlier cluster has no offsets and the later one has real ones, and
    the merge threw the real ones away, hiding playback for a tune whose audio
    was recorded. `minDefined`/`maxDefined` now live in `sessionAnalysis.js` and
    both paths import them, so the rule cannot drift.

    The tests missed it because their `CLUSTER_OPTIONS` has no
    `mergeGapSeconds`, which disables that path entirely — **an options object
    that quietly skips a code path is as good as no test of it.**

**A test-harness bug surfaced by (16):** several writes are deliberately
fire-and-forget (mute ranges, the stop marker, the format patch), and
`resetAll()` cleared the fake database synchronously — so one of those could
land *afterwards*, inside the next test's supposedly empty store. Invisible
until `begin()` started refusing to overwrite. `resetAll()` is async now and
drains first.

⚠️ **Three things are unmeasured on a device**, and are what the first iPhone
test is for: which container iOS actually records, whether
`[initialisation bytes, ...midChunks]` plays standalone and seeks there, and
whether an 86 MB `navigator.share` is accepted. Each degrades rather than
breaks — the second now falls back to a track-start clip rather than failing. Also unchanged and now acute: **a web
app stops running when the phone locks**, so recording pauses with detection —
Settings says so.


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

#### Syncing the play log

Sightings, places and sessions were device-local, which answers the question for
the wrong device: recorded on a phone in a pub, wanted later on a computer.

**They do NOT reuse the favourites shape, and could not.** Favourites are one
document holding the whole array. At their caps, 5000 sightings and 300 sessions
each approach or pass Firestore's **1 MiB document limit** — so that shape would
have started failing for the people using the feature most, silently. And a live
session saves on every tune change, so an array push would re-upload the user's
entire history every time a tune was recognised, over an evening, on mobile data.

So: **one document per record**, under `users/{uid}/{places,sightings,liveSessions}/{id}`.
Each write is a few hundred bytes, and deletion is a deleted document rather than
an absence — which is what forced the whole tombstone apparatus around AI
summaries.

Rules the tests pin, each verified by reinstating the bug:

1. **Seeding is a UNION, not a replace.** This is the opposite of what the
   favourites document does, and it is the property everything else rests on:
   these are observation logs, so a record on one side and not the other is
   always "not yet synced", never "deleted". Replacing local with remote would
   wipe every session a device recorded before its owner signed in.
2. **Seeding waits for a SERVER snapshot.** With the offline cache on, the local
   cache answers first; seeding from it pushes up everything the cache happens
   not to hold yet.
3. **Local pruning is not a deletion.** A device at its cap drops its oldest
   records and must never propagate that — the other device is not at the cap
   and is still showing them. The cap is applied after merging, locally only.
4. **Deleting a place UPDATES its sightings remotely, never deletes them** —
   same reasoning as locally, where the observation survives its label.
5. **A clear reads the ids before wiping.** Otherwise the local log is cleared,
   the remote copies are not, and the next snapshot puts everything back.
6. **A restored backup is pushed up**, rather than waiting for a seed that only
   runs when a listener is first attached.

**Sync status for these collections, and Reconnect** (November 2026). Until
then only favourites had a status line. A session's edits sat in the recording
iPad's offline queue for an evening while Settings showed the grey favourites
"Checking…" and said nothing about sessions; the iPhone signed in later showed
the list from before the edits, and only signing out and in again (which
restarts the Firestore connection) moved the queue. `sync.js` now tracks every
record write as pending until the server acknowledges it, or until a server
snapshot holds that version (a delete: no longer holds the document). The
pending set is persisted (`localStorage.recordsUnsynced`) so a relaunch does not
claim all is well. Deletes are tracked and reported too; they used to end in
`.catch(console.error)`. Settings shows it (`js/recordSyncStatus.mjs`) and offers
**Reconnect** (`reconnectSync`: `disableNetwork` → `enableNetwork`, then re-push
anything refused, read from this device's copy via the collection's `getLocal`).
A retry never clears a pending session because a lenient read returned `[]`.

**It reconnects by itself, and a poor network never blocks anything**
(November 2026). Sessions happen where signal is bad, so the rule is: no
network or a bad one must not affect any function. `sync.js` reconnects on its
own (`checkAutoReconnect`, a 30 s check plus the `online` and
`visibilitychange` events) only while WAITING on the account (unconfirmed
writes, or a listener the server has not answered) and only after a minute
with no word from the server, backing off 1 → 2 → 4 → then every 5 minutes,
reset by any server contact. Never offline, never while hidden, never in the
first minute after the listeners attach (a launch carrying yesterday's
unsynced changes is not a stall). A quiet connection with nothing outstanding
is left alone however long it is silent.

Nothing awaits a server acknowledgement any more, because on poor signal
that is minutes: the seed's upload used to be awaited inside the chain that
applies snapshots (holding back changes from the other device), and Reconnect
and Retry awaited the re-sent writes (spinning). The status lines follow the
writes instead. The test fake's batch commits are held by `__holdWrites()` like
single writes; before that, the "upload does not hold back snapshots" test
could not fail.

**Sessions merge by version, not by arrival** (November 2026). Every
incoming session used to replace the local copy, older or not, and the seed
only pushed sessions the account lacked entirely. So edits made while sync had
stalled (or while signed out) were overwritten by the account's older copy the
moment the device reconnected, and never sent. Sessions now merge like sets:
newer `updatedAt` wins, ties broken by canonical content (`remoteWins` in
store.js, the converse of sync.js's versioned seed — they must agree), and the
versioned seed pushes any local copy newer than the account's on every server
snapshot. A missing stamp is 0 on both sides. Places and sightings are still
unversioned (they carry no `updatedAt`).

**A tune removed on one device stays removed on the device capturing the
session** (November 2026). The capturing device rebuilds its tune list from
its own window matches on every save and pushed it with a newer stamp, so a
removal made elsewhere came back within a minute and won everywhere. A list
diff cannot fix it (the other copy lacks the tunes heard since), so a removal
is a marker on the session, `removedTunes: [{ tuneId, startSeconds,
endSeconds }]`: written by the view on a stored session's ✕ and "Clear tune
list"; unioned and applied by `upsertLiveSession` / `updateLiveSession`
(`withRemovals`, store.js); combined by the merge even when the copy carrying
it loses on version, with the result restamped above both and pushed; and
applied to the capturing device's window matches on `liveSessionsRemoteMerged`
and at restore (`liveAnalysis._applyRemoteEdits` / `_dropRemoved`). Match rule:
same tune id, overlapping span, so a later hearing of the same tune is kept.
It is inlined twice (`tuneMatchesRemoval`, `_removedByTombstone`) because both
files' harnesses load them with fixed import lists. A custom name given
elsewhere is adopted the same way. ⚠️ A *correction* (choosing another tune
for a row) made elsewhere is still overwritten by the capturing device.

`enableMultiTabIndexedDbPersistence` is enabled in `firebase.js` so a launch
reads from disk and the server sends only what changed — without it, every
launch re-downloads up to 5000 sighting documents. It is never awaited and never
fatal: the app's own IndexedDB is the source of truth for everything displayed,
and Firestore is only the transport.

`app/firestore.rules` gained the three subcollections. The rules are
ownership-based — nothing in this app is readable by anyone but its owner — with
light shape validation. Deliberately light: over-strict rules reject writes,
and a rejected write here is a lost observation that the user never learns
about, since the local IndexedDB copy has already saved and is what every view
reads.

That failure mode is why the rules have their own tests. `app/test/firestoreRules.test.mjs`
(20 cases) runs against the **real Firestore emulator** and checks two separate
things: that owners reach their own data and nobody else's, and — the quiet one
— that the rules accept the EXACT documents the app writes. Those fixtures are
copied from `addSighting` / `namePlace` / `_persistSession`, including the
awkward ones: a sighting with no fix, a manual sighting with no `settingID`, a
session still open with `endedAt: null`, a session recorded with geo-tagging
off. If a field changes in the store and not here, this fails rather than the
user's evening quietly not leaving their phone.

```sh
cd app && npm run test:rules
```

It is **not** in `npm test`: it needs the emulator, and therefore Java, which
`npm test` deliberately does not require. `test/run.mjs` excludes it by name.

> ⚠️ **firebase-tools 14+ requires JDK 21.** With an older JDK the emulator
> refuses to start, with a message that has nothing to do with the rules. The
> fallback is `npx firebase-tools@13`, which accepts Java 11 — see the header of
> the test file. That older CLI also rejects a `rules` path outside the project
> directory, which is why `firestore.rules` now sits next to `firebase.json` in
> `app/` rather than at the repo root where it used to live.

> ⚠️ **Rules are NOT deployed by CI**, which runs `--only hosting`, and they were
> not wired into any `firebase.json` until this change — the file sat at the repo
> root and had been pasted into the console by hand. The deploy is:
>
> ```sh
> cd app && firebase deploy --only firestore:rules
> ```
>
> Until that runs after a rules change, writes to anything the deployed ruleset
> does not cover are rejected with `permission-denied` — and because the app
> keeps working from its local copy and the sync failure only reaches
> `console.error`, that presents as "sync silently does nothing".

`openLiveSession` and `liveSessions` are both written through one per-key chain
(`store._withRecords`). read → modify → write is not atomic against IndexedDB,
so the analysis loop checkpointing while a remote snapshot merges, or while the
user deletes a row, loses whichever write commits second. Pinned by a test that
saves two records at the same moment and requires both to survive — verified by
removing the chain, which loses one. Note the fake IndexedDB has to YIELD before
reading and before committing, as a real transaction does; without that gap the
two never interleave and the test passes against unserialised code.

Tests: `app/test/recordSync.test.mjs` (25) — `sync.js` against a fake Firestore
whose snapshots the test drives by hand, plus `store.js` write serialisation.
`app/test/liveSessions.test.mjs` (26) covers the session state machine,
corrections, save failures and reload recovery.
`app/test/sessionAnalysisView.test.mjs` (29) covers the view, including that
switching tabs never stops capture and that live and file results stay separate.
`app/test/firestoreRules.test.mjs` (20, emulator) covers the rules.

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

### Geo-tagged tune sightings (August 2026 — v3.10.0)

Records roughly **where** each tune was recognised, so the app can answer "which
session did I learn this at". Off by default (Settings → *Places*,
`userSettings.geoTagDetections`). New view at `/places`; a "Heard at" chip strip
on the Tune view.

`app/src/js/places.mjs` is the pure geometry and clustering,
`app/src/services/geo.js` is the location layer, `store.js` owns the log, and
`app/src/views/Places.vue` is the UI.

#### It is a log, not a field — and that is the whole design

The obvious implementation is a `lat`/`lon` on `HistoryItem` or `FavouriteItem`.
Both are wrong, for reasons that only show up once the feature is used:

- **`addToHistory` deliberately deletes the previous entry for a tune** (see its
  dedup loop). A location there answers "where did I *last* hear this", never
  "the six sessions this tune came up at" — which is the actual question. The
  same tune in several places is the normal case, not an edge case.
- **Starring happens on the sofa, days later.** A location captured at
  favouriting time is not merely absent, it is *wrong*, and confidently so.
- **Favourites are one Firestore document.** Coordinates on it would ride a
  document that is rewritten wholesale on every star, and would bloat the one
  document the whole app depends on.

So sightings are their own append-only IndexedDB key, `'tuneSightings'`, capped
at 5000 (history's 100 is far too low — an evening that was not logged cannot be
recovered). A test asserts directly that coordinates never reach
`favouriteItems`.

⚠️ They were **local-only and never touched by `sync.js`** until September 2026,
on the argument that a log of the user's physical movements is a materially
different class of data from a list of tune IDs and should not leave the device.
That was reversed deliberately — see "Syncing the play log" — because the log is
worth very little on the single device that happened to record it. The privacy
argument was not wrong, and it is why this data goes to the user's **own**
account and nowhere else.

#### Battery: one fix per session, and high accuracy on purpose

What drains a phone is `watchPosition` with high accuracy held open — the
navigation-app pattern. This never watches. `geoService.beginSession()` takes
**one** fix when a capture opens (live analysis start, or the record button) and
every sighting that evening is stamped with it; you do not move between tunes.
`FIX_MAX_AGE_MS` (30 min) bounds how long that holds, so a change of venue
mid-evening still re-fixes.

`enableHighAccuracy: true` reverses the obvious power-saving instinct, and
deliberately. The feature is "which pub"; a network-derived fix is 50–100 m,
which in a city centre is several pubs, so a coarse fix would save nothing
measurable and produce data that cannot answer the question. `maximumAge: 2 min`
lets the platform skip the radio entirely when it already knows where it is —
that is the real saving.

Set against what the app already does during a session (microphone open,
AudioContext running, every window through the transcriber), one fix
an evening is not measurable.

#### Rules the tests pin (each verified by reinstating the bug)

1. **The same tune in several places is never deduplicated.** Reinstating
   history-style dedup in `addSighting` fails 1 test. `SIGHTING_DEDUP_MS` is 60 s
   and exists only to collapse a double tap or two capture paths logging the same
   detection — a genuine A-B-A set must still record two hearings of A.
2. **Naming is retroactive.** People play somewhere for weeks before naming it;
   if naming only labelled future sightings the feature would look broken to
   exactly the people using it most. `namePlace` adopts every *unplaced* sighting
   inside the radius. Making it forward-only fails 2 tests.
3. **A sighting is recorded with no fix at all.** Refused permission, no signal
   in a cellar, or a slow radio must still leave "I heard this tune that night".
   Location is the bonus, not the record.
4. **Deleting a place keeps its sightings**, returning them to unplaced. They are
   observations; the name was only ever a label over them. Same reasoning as
   never deleting the offline index on a failure path.
5. **Concurrent callers join one acquisition** (`geo._inFlight`, assigned before
   the first await — same shape as `micService._healthCheck`). Removing it fails
   1 test. Several detections can land in one analysis cycle.
6. **A refusal is sticky for the run.** Retrying re-prompts on some platforms and
   spins the radio on others, and the user has just said no.
7. **A failed refresh keeps the previous fix** rather than nulling it, and a
   backgrounded app never requests a position — the prompt would be invisible and
   on iOS the request tends to hang.

#### The map, and the two things that nearly broke it

`app/src/components/PlacesMap.vue` — Leaflet 1.9, OpenStreetMap tiles.

**Loaded with a dynamic `import()`**, so it lands in its own chunk (146 KB /
42 KB gzipped) that never reaches a user who does not open Places, and a
failure to load it degrades to the scatter rather than breaking the view.

**Markers are `L.circleMarker`, never `L.marker`.** The default marker pulls PNG
icons through webpack's asset pipeline, which is the single most common
Leaflet-with-webpack breakage (`marker-icon.png` 404s at a hashed path). Circles
also carry the hearing count naturally, by *area* — scaling the radius linearly
makes a busy place look wildly more dominant than it is. Named places are
filled, unnamed ones hollow, because an unnamed place is a question the user has
not answered yet and the map is where they will notice it.

**Never put a `:class` binding on the element Leaflet is mounted into.** This
was a real bug, caught only by a browser check. Leaflet writes its own classes
straight onto the container (`leaflet-container`, `leaflet-touch`,
`leaflet-touch-drag`, `leaflet-touch-zoom`, the fade/zoom-anim classes); a
reactive class binding makes Vue re-render the `class` attribute whenever the
bound value changes, silently stripping all of them. A `ready` flag flipping
false→true was enough. **The map still looked perfect** — the panes Leaflet
created underneath keep their own classes — but the container lost
`position`/`overflow` and, critically, `touch-action: none`, so pinch and drag
on iOS quietly stopped working. That is the entire reason Leaflet is here rather
than a hand-rolled tile grid. State classes go on the wrapper.

The container class list is the assertion to make: after mount it must still
contain `leaflet-touch-drag` and `leaflet-touch-zoom`.

**Tiles are the one part of this app that genuinely cannot work offline the
first time**, which is why the tile-free scatter stays as a fallback rather than
being deleted. `PlacesMap` emits `unavailable` when *no* tile has loaded and
several have failed — a partial failure does not count, since a map drawn from
last week's cached tiles is still a useful map — and `Places.vue` swaps in the
scatter with an honest note about why. `scrollWheelZoom` is off: the map sits
inside a scrolling page, and grabbing the wheel would trap it.

Attribution is required by the OSM tile usage policy and is on by default via
Leaflet's attribution control. If this app ever gets real traffic, that policy
expects a different tile provider.

#### Filtering and grouping favourites by place

`Favourites.vue` gains a "Heard at" chip bar, above the tag bar, which only
appears once geo-tagging has produced places that actually contain favourites —
so it costs nothing for anyone not using the feature, and never offers a chip
that would filter to nothing (each carries its match count).

Two decisions worth knowing:

- **Places are OR; tags are AND.** Selecting two tags means "has both", which is
  the useful reading for labels the user applied deliberately. Selecting two
  places means "heard at either" — a tune heard at *both* of two named pubs is a
  rare thing to ask for and would usually filter to nothing.
- **`placeIDsByTune` is a computed index**, not a per-row lookup. Favourites are
  matched to sightings by `tune_id` (sightings are per tune, favourites per
  setting), and doing that as a nested scan would run over the whole sightings
  log on every keystroke in the name filter.

A place deleted from the Places view is dropped from `activePlaceIDs` on reload —
otherwise the list stays filtered against something no chip can clear.

**Grouping** is the fourth mode on the existing group-by button (none → tag →
date → place), ordered by most recently heard there, so last night's session is
at the top when someone opens the view after a session. Three details:

- **A tune heard at three sessions appears under all three.** That repetition is
  the answer to "what do we play here", not a bug — and it matches the tag
  grouping, where a row already appears under each of its tags.
- **`place` is skipped in the cycle when there is nothing to group by**, so
  anyone not using geo-tagging does not tab through a mode that can only show one
  "Not heard anywhere yet" heading.
- **Under an active place filter, only the filtered places get headings**, and
  the "Not heard anywhere yet" group is suppressed entirely — those favourites
  are precisely what the filter was asked to exclude.

#### No reverse geocoding

Place names come from clustering the user's own coordinates, not from a geocoding
service. A geocoder means a third-party request carrying the user's location
off-device, and it stops working exactly where this app is supposed to keep
working. Instead: a sighting stores raw coordinates, the user names a spot once,
and `sightingsToAdopt` labels everything within the radius. After two or three
evenings the tagging is automatic, fully offline, and the names are the ones the
user actually says.

`DEFAULT_PLACE_RADIUS_M` is 150 (per-place overridable — a festival field and a
back room are not the same size); unnamed proposal clusters use a tighter 80,
because merging two proposals by giving them one name is easier for a user than
splitting one that swallowed the pub next door.

Note this is a different decision from the basemap. Tiles are a picture the user
looks at; a geocoder would be told *where they were*, which is the part that must
not leave the device. Tiles are fetched by z/x/y for an area the user is already
looking at, and the tile server is never sent a place name, a tune, or anything
tying the request to this user.

The **tile-free SVG scatter** is still there as the fallback when tiles cannot be
reached — shape and grouping are real, absolute geography is not, and the page
says so. Dot area (not radius) tracks the count.

#### Where sightings are captured

- **`liveAnalysis._recordSighting()`** — the important one. An evening in a pub
  is 30+ hearings that previously vanished entirely: follow mode recognises tune
  after tune and wrote nothing unless something was starred. It logs on the
  **edge**, when the tail detection's `tuneId` differs from the last logged one.
  `collapseConsecutiveSameTune` has already merged a continuing tune into one
  tail entry, so that edge is exactly the musical event wanted — and A, B, A
  across an evening correctly gives three sightings. Recording per cycle would
  log one reel forty times. Fire-and-forget: a sighting must never delay or break
  the analysis loop.
- **`ResultRow.addToHistory`** — tapping a result is the user confirming which
  tune it was, which makes it the honest moment on the search path (the query
  itself produces a ranked list, not an identification). `RecorderButton` warms
  the fix when recording starts, so the tap reads a cached value.

`HistoryRow` still has no capture point: it is passed only
`name`/`descriptor`/`timestamp` and carries no tune identity.

#### Creating places, not just naming what was recorded

At first a place could only come into existence one way: play somewhere with
geo-tagging on, then name the cluster that produced. That covers the pub you
were just in and nothing else — you could not set up the session you are going
to on Tuesday, or move a pin that landed in the car park.

`PlacePickerDialog.vue` adds an explicit "Add a place", with three ways to
choose a point, in the order people reach for them:

1. **Tap the map.** The primary route, and the reason Leaflet was worth adding.
2. **Take a fix** ("Use my location"), via `geoService.requestPermission()` — a
   deliberate tap is the right moment for the OS prompt, and an earlier refusal
   must not leave the button permanently inert.
3. **Type coordinates.** Not a power-user afterthought: the map needs tiles and
   tiles need a network, so offline with nothing cached the first route is gone.
   The panel opens itself automatically when the map fails.

The same dialog handles naming an unnamed cluster and editing an existing place,
so there is one code path for all three. Naming a cluster starts the pin at its
centre — the picker is there to nudge it, not to make the user find it again.

**The radius is drawn as a live circle on the map**, not just a slider value. It
is the setting that decides which past hearings the new name adopts, and 150 m
means nothing until you see it over a street. Other places are drawn faintly for
context, which is what stops someone unknowingly creating a second pin for a pub
they already named.

**`groupSightingsByPlace` had to change to list places with no hearings.** It
previously returned only places that had sightings, which was correct when the
only way to create one was to record there — and silently wrong the moment
places could be created deliberately: saving a new place left the Places view
still saying "Nothing recorded yet", so it looked like the save had failed.
Empty places sort last, having `lastSeen` 0. Two tests pin this, both verified
against the old filter.

**Not built: search by place name.** It is the obvious convenience — type "The
Cobblestone" instead of panning — and it would need a geocoder such as
Nominatim. That is a *different* privacy question from the reverse geocoding
this feature has always refused: a forward search sends a string the user typed,
not their coordinates. It is defensible, but it adds a third-party dependency
and a usage policy to respect, so it is a deliberate open decision rather than
an oversight.

#### Correcting the log by hand

Automatic capture has two failure modes no amount of tuning removes: the
detector sometimes identifies the wrong tune, and it never hears the tunes
played while the phone was in a pocket. Without a way to correct that, the log
is a subset of the truth with errors baked in — so both directions are editable.

**Un-tagging** works at **tune-at-place** granularity
(`store.removeTuneFromPlace(tuneID, placeID)`), not per hearing. That is the
claim the UI makes ("Heard at The Cobblestone ×3") and therefore the claim the
user is disagreeing with; removing one of three would leave the chip in place
and look like nothing happened. `placeID` of `null` targets the unnamed bucket,
which is what the "an unnamed place" chip refers to. Two entry points: the ✕ on
each "Heard at" chip on the Tune view, and a ✕ per tune row under a place on the
Places view.

**Every removal is undoable**, and `restoreSightings` puts back the *whole
records* rather than re-adding them, so an undone removal keeps the original
timestamps and does not quietly rewrite when the tune was heard. Sightings
cannot be recreated after the fact and the chips are small targets on a phone,
so a mis-tap must not be final. `Places.vue::notify(text, undoable)` gates the
Undo button — without that flag a later unrelated message inherits the previous
removal's records and offers to undo something the user was never told about.

**Manual tagging** is `TunePlaceDialog.vue`, opened from an "Add place" chip on
the Tune view, with two ways in for two genuinely different situations:

- *"I'm here now"* takes a fix, for tagging in the pub. It calls
  `geoService.requestPermission()` rather than `getFix()`, because a deliberate
  tap is the right moment to raise the OS prompt and an earlier refusal must not
  leave the button silently doing nothing forever.
- *Picking a named place* needs no fix at all, for tagging afterwards — where a
  fix would be both unavailable and actively wrong. That is the same reasoning
  that made sightings a separate log rather than a field on favourites.

`addSighting` grew `placeID` and `source: 'manual'` for this. Three details that
are easy to get wrong:

1. **The place is resolved before the duplicate check, not after.** A manual
   "here now" must be compared against sightings at the place its fix lands in,
   not against the unplaced bucket — otherwise an existing unplaced sighting for
   the same tune silently swallows it. This was a real bug, caught by a test.
2. **Manual adds skip the time-window dedup** (`SIGHTING_DEDUP_MS`), which
   exists to collapse double taps during live capture. The user is deliberately
   adding something the detector missed, possibly months later. They are instead
   deduplicated by **(tune, place)**: "this tune was heard here" is either true
   or not, so recording it twice adds nothing — and the existing record is
   returned so the caller still sees success.
3. **An explicit `placeID` naming no known place is refused**, rather than
   falling back to an unplaced sighting. A record the user cannot see anywhere
   is worse than no record.

#### Export includes them

`exportUserData` is **version 5** and carries `tuneSightings` + `places` +
`liveSessions`. A backup that silently drops the one dataset that cannot be
regenerated is not a backup. The Settings panel says plainly that a backup file
therefore discloses where the user has played. `importUserData` accepts v1–v5
and only writes the keys when present, so restoring an older backup does not
wipe records made since.

Sync does not make the export redundant, and the reverse least of all: sync
holds **one live copy**, so a mistaken "clear" propagates to every device,
while an export is a snapshot that does not.

#### Tests

`app/test/sightings.test.mjs` (40 cases, in `npm test`) — geometry and
clustering, the store log, and the geo service, with `store.js` and `geo.js`
loaded from source against in-memory fakes and a scriptable `navigator.geolocation`.
`places.mjs` is used **for real** rather than faked: it is pure geometry with no
browser surface, and stubbing it would weaken the store tests that depend on
proximity matching.

Note `aiSummaryStore.test.mjs` also had to learn about `places.mjs`, since
`store.js` now imports it — its loader copies the real module alongside `schema`.

### AI tune background notes (August 2026 — v3.9.0)

An **(i)** button on the Tune view writes a ~10-line program note about the tune —
origin, earliest documented date, the story attached to it — via the Claude API
using the **user's own** API key. Off by default (Settings → *AI Tune Summaries*).

`app/src/services/aiSummary.js` is the whole network layer;
`app/src/components/TuneBackgroundButton.vue` is the (i) button,
`app/src/components/TuneBackgroundDialog.vue` the panel it opens; `store.js` owns
the cache, the key and the spend counter.

#### One dialog, four buttons

The button appears on the Tune view, on each search result row
(`ResultRow.vue`), on each favourite (`FavouriteRow.vue`) and in the live session
follow view (`LiveScoreFollow.vue`). The **dialog is mounted once, in `App.vue`**,
and buttons open it with `eventBus.$emit('showTuneBackground', { tuneID,
displayName, sourceUrl })`.

That split is not cosmetic. A per-row dialog would instantiate one `v-dialog` per
favourite — a lot of DOM for something at most one of which is ever visible — and
would copy the cost guardrails (cache-first, never generate without a tap, single
in-flight request) into four places. Centralising introduces exactly one new
failure mode, and the dialog guards it: `show()` clears `summary`, `grounding`
and `commentCount` **when the tune ID changed**, so opening the panel for tune B
can never show tune A's note.

`FavouriteRow` takes `tuneID` and `sourceUrl` as their own props rather than
digging them out of `setting`, because the tag- and date-grouped favourite lists
deliberately do not bind `setting` (no ABC preview there) and would otherwise
lose the button. `Favourites.vue::_toRow` lifts both out.

`HistoryRow.vue` has no button: it is passed only `name`/`descriptor`/
`timestamp` and carries no tune identity at all, so adding one means changing
what `History.vue` passes down.

**No proxy, no Cloud Function, and none needed.** Both hops go straight from the
browser:

- **thesession.org** `/tunes/{id}?format=json` for hard facts (name, aliases,
  type, meter, mode). This origin already serves CORS-permissive JSON to this
  app — `Settings.vue`'s bookmarks import has fetched it from the browser in
  production for months. Failure here is deliberately **non-fatal**: it resolves
  to `null` and the note is written anyway.
- **api.anthropic.com** `/v1/messages`, which permits browser calls when the
  request carries `anthropic-dangerous-direct-browser-access: true`. There is no
  server-side infrastructure in this repo (no `functions/`, hosting-only
  `app/firebase.json`) and this feature does not add any.

**The API key is deliberately NOT in `userSettings`.** `exportUserData()`
serialises `userSettings` wholesale into the downloadable backup users share, so
a key placed there would leak into that file. It lives under its own
localStorage key (`anthropicApiKey`) and is excluded from both export and
import. There is a test asserting the exported JSON does not contain it.

#### Three API details that 400 if you get them wrong

1. **The `web_fetch` tool version is model-gated.** The `_20260209` variant
   (dynamic filtering) requires Opus 4.6+ / Sonnet 4.6+, so **Haiku 4.5 must use
   `web_fetch_20250910`**. `webFetchToolFor()` encodes this and a unit test pins
   it, so adding a model can't silently 400.
2. **Some deployments require `anthropic-beta: web-fetch-2025-09-10`.** Rather
   than guess, `requestWithLadder()` degrades: bare request → retry with the beta
   header → retry with the tool removed entirely (note written from the model's
   own knowledge, `degraded: true`). A 400 therefore never reaches the user as
   "HTTP 400", and the open question of whether Haiku 4.5 serves `web_fetch` at
   all resolves itself at runtime.
3. **Thinking is left at each model's default.** Haiku 4.5 has no adaptive
   thinking; Sonnet 5.5 runs adaptive when `thinking` is omitted, which is *wanted*
   here because a thinking-disabled Sonnet reaches for tools noticeably less
   often and `web_fetch` firing is the point. Hence `max_tokens: 1500` — that cap
   covers thinking *and* visible text together. Do **not** add
   `thinking: {type: "disabled"}` for Sonnet 5.5: it returns a 400 there (the
   off switch on that model is `{type: "between_tools"}`). Nor a forced
   `tool_choice` — also a 400 on 5.5.

**Model IDs never move up a minor version on their own** (October 2026).
Sonnet was offered as `claude-sonnet-5`, which stayed Sonnet 5.0 after 5.5
shipped. It is `claude-sonnet-5-5` now. Since the choice is stored in each
user's settings, and an unknown ID falls back to the *default* (Haiku),
dropping the old key alone would have quietly moved everyone who chose
Sonnet onto the cheaper model. `REPLACED_MODELS` / `resolveModel()` in
`aiSummary.js` map a retired ID to its replacement. The store applies it on
load and on backup import, so Settings shows the model actually in use, and
`generateTuneSummary` applies it to whatever it is handed. **When retiring a
model from `MODELS`, add it to `REPLACED_MODELS`**; a test asserts that every
replacement is itself offered.

#### What the first on-device test actually broke (August 2026)

The unit tests fake `fetch`, so they could not have caught any of this. The first
real generation returned a *refusal* rather than a note, and it took three
separate bugs to produce it. All three are now pinned by tests, each verified by
reinstating the bug:

1. **The tool-call preamble was being treated as part of the note.** The model
   narrates before calling a server tool ("I'll fetch that page to research the
   tune's history"), and `extractText` joined *every* `text` block, so that
   narration was prepended to the summary. It now takes only prose **after the
   last `web_fetch_tool_result`**, falling back to all text when no tool ran.
   This affected successful notes too, not just failures.
2. **A fetch that failed at runtime made the model decline entirely.** The
   ladder below only covers the API *rejecting* the tool with a 400; a tool that
   is accepted and then cannot reach the page returns HTTP 200 with an error
   object. The prompt still said "fetch this page first and prefer what it says",
   so the model reported the network problem and refused to write — reinforced by
   the honesty rule ("don't fill gaps with invention"), which it read as "no
   record exists". Fixed at both levels: the prompt now says a failed fetch means
   silently fall back to knowledge and **never decline**, and
   `generateTuneSummary` **regenerates once with the tool and the fetch
   instruction removed** when `pageRead === 'error'`. If that retry also fails,
   the first attempt is kept rather than turning a caveated note into an error.
3. **It asked the reader to paste the page in.** The model had no idea it was
   writing into a one-shot panel. The prompt now states that the reply is
   rendered verbatim with no reply channel, so it must never ask a question,
   suggest retrying, or describe its own tools and difficulties.

A fourth, latent version of (2): rung 3 of the ladder dropped the tool but
**reused the prompt built for rung 1**, leaving "fetch this page first" in a
request with no fetch tool — precisely the state that causes the refusal. The
ladder now takes a `makeBody(canFetch)` function and rebuilds the prompt.

Also hardened: `allowed_domains` now carries **both** host spellings
(`thesession.org` and `www.thesession.org`), since a redirect between them would
be blocked by our own allowlist and would look like an unexplained fetch failure.

**The lesson:** a prompt that names an authority the model may not be able to
reach needs an explicit instruction for what to do when it cannot — and the
fallback path must rebuild the prompt, not just strip the tool.

**The actual cause of that first failure was our own allowlist.** With the `www.`
variant added the fetch started working, so a redirect between `thesession.org`
and `www.thesession.org` was being blocked by `allowed_domains`. It surfaced as a
"network issue" the model reported in prose, which is about as indirect as a bug
report gets.

#### Then the notes were shallow (August 2026)

Once the page was reachable, notes came back restating the tune's aliases, key
and type — all of which the Tune view renders inches above the note — with almost
no history. Three causes, two of them self-inflicted:

1. **We were feeding it the metadata and telling it to prefer it.** `factsBlock`
   listed title/aliases/type/meter/key/setting-count under the heading "Known
   facts from the source database (authoritative — **prefer these over the
   page**…)". That is an instruction to write about metadata. Meter, mode and
   setting count are no longer collected at all, and what remains is labelled
   identification-only with an explicit "none of it belongs in your note".
2. **The prompt never said what to leave out.** It now names the five things the
   UI already shows (aliases, key/mode/meter, tune type, setting count, melodic
   description) and forbids them, and asks in priority order for geography,
   dates, named sources, named people, and disputes — "prefer specifics over
   characterisation".
3. **`max_content_tokens: 6000` was probably truncating before the comments.** A
   thesession page carries a full ABC block *per setting* above the discussion,
   and notation is token-dense, so on a tune with many settings the budget was
   spent before the comments began — leaving the header metadata as the only
   thing the model actually saw. Raised to **30000**, and the prompt now says
   explicitly that the notation is near the top, the discussion is lower down,
   and the discussion is the point.

#### And then the model stopped being asked to fetch at all (August 2026)

Raising the budget did not fix it either, because truncation was never the cause.
The decisive observation came from a note on tune 1316 (*Maggie's Pancakes*)
generated with **Sonnet 5**: it claimed no documentary record existed, while the
page names the composer in its *first line* and carries 36 comments including the
composer's own post dating the tune to Live Aid day. Two things follow:

- Truncation keeps the **top** of a page, so any page content at all would have
  carried the composer. Not a `max_content_tokens` problem.
- The dialog showed **no caveat**, meaning `pageRead === 'ok'` — the tool ran and
  reported success — while the model plainly had nothing. Sonnet 5 uses the
  `_20260209` web_fetch variant, whose dynamic filtering runs code over the page
  before it reaches the model; on a page that is mostly ABC notation and link
  lists that can discard the discussion entirely.

So **`pageRead === 'ok'` is worthless as a quality signal** — worse, it silently
told the reader the source had been read when it had not, which is what hid this
for two rounds. It is replaced by `grounding`
(`'comments' | 'page' | 'knowledge'`), and the page path only counts as grounded
when `pageFetchStats()` reports substantial text that reaches the comments.

**The app now fetches the discussion itself and puts it in the prompt**
(`fetchSessionComments`): `?format=json` first (that origin+format is
CORS-proven), falling back to the HTML page parsed with `DOMParser`, selecting
`[id^="comment"]` and then a comments-heading slice. When comments are in hand the
`web_fetch` tool is **not offered at all** — leaving it attached invites a
re-fetch and reintroduces the filtering step that lost them.

This is cheaper as well as better: a few thousand tokens of prose instead of tens
of thousands of notation, so `WEB_FETCH_MAX_CONTENT_TOKENS` went back down to
10000 (it now only governs the fallback) and the default model stays Haiku 4.5 —
with the material supplied, a cheap model summarising real text beats an
expensive one guessing.

> ⚠️ **Whether thesession.org sends CORS headers on HTML is unverified.**
> `?format=json` demonstrably does; the HTML page is a bet. It could not be tested
> from a Claude Code session (the host is blocked by egress policy), which is why
> the JSON attempt comes first and the whole thing degrades to `'knowledge'`
> rather than failing. If `grounding` reads `'page'` or `'knowledge'` on every
> tune in the field, that bet lost and the next step is a read-only proxy — which
> this repo has no infrastructure for.

`estimateCostPerNoteUsd()` derives the Settings figure from `MAX_COMMENTS_CHARS`,
so changing the cap cannot leave a stale (flatteringly cheap) number on screen:
~$0.009 per note on Haiku 4.5 and ~$0.018 on Sonnet 5.5, once per tune, cached
forever.

**`pageFetchStats()` is how to tell whether any of this worked**, since "the
fetch succeeded" and "the model saw the comments" are different claims. It digs
the fetched text back out of the `web_fetch_tool_result` and reports its length
plus whether comment markers appear; it is logged to the console on every
generation and printed by `scripts/probe_tune_summary.mjs`. If `looksLikeComments`
is false, the budget is still too small — that is the number to raise.

> ⚠️ **`thesession.org` is blocked by the sandbox egress policy**, so none of the
> above could be verified from a Claude Code session — not by `curl`, not by
> `WebFetch`. The unit tests fake the network. Whether the discussion actually
> reaches the model can only be established on a real device or with a real key
> via the probe script, which is exactly what `pageFetchStats` exists to answer.

#### Response-handling traps (all silent when got wrong)

- **Never `content[0].text`.** With a server tool in play, `content[0]` is a
  `web_fetch_tool_result` or a thinking block — and the *first* text block is
  usually the pre-tool preamble, not the answer. See (1) above.
- **`web_fetch` errors do not raise** — they arrive as HTTP 200 with an error
  object inside the result block. `pageRead` is the only way to detect it, and it
  now drives a regeneration rather than just a UI caveat. See (2) above.
- **Check `stop_reason` before reading `content`.** On a refusal `content` is
  empty, so indexing it throws a `TypeError` instead of reporting what happened.
- **`pause_turn` must be resumed** (re-send with the assistant turn appended, no
  synthetic "continue" message) but capped — 2 continuations, then `incomplete`.

#### Cost guardrails

Nothing is ever generated automatically: opening the dialog reads the cache and
stops, so a cache miss shows a Generate button and waits for a tap. Results are
cached permanently, so a tune costs at most one call per account. Default model
is Haiku 4.5 (~$0.009/note; Sonnet 5.5 ~$0.018). `max_content_tokens: 6000` bounds
the page read, `max_uses: 1` bounds the fetching, and `allowed_domains` is
derived from the tune's own URL so the model cannot be talked into fetching
anything else. Settings shows call count and approximate spend.

#### Storage, and the invariant that matters

Two copies, on purpose:

- **`aiTuneSummaries`** (IndexedDB, `{ tuneID: { text, model, generatedAt,
  sourceUrl } }`) is the durable copy. Covers every tune and survives
  un-favouriting.
- **`FavouriteItem.aiSummary`** is a mirror that exists *only* so the note rides
  the existing favourites Firestore sync to the user's other devices. `sync.js`
  knows about the favourites document and nothing else. Text is capped at 1200
  chars because that document is the whole array in one `setDoc`.

**The hazard:** an inbound snapshot replaces the local favourites array
wholesale, so a second device that has never generated a summary would strip
every mirror and propagate that deletion. `store.onChange` therefore
`_harvestAiSummaries` (take anything newer the remote knows) then
`_reapplyAiSummaries` (put back anything it does not) and re-pushes if it
restored something. `npm test` asserts the property directly — *if a summary
existed before a snapshot, it exists after* — and reinstating the naive
wholesale replace fails 3 tests.

**The other half of that hazard: deletion cannot be encoded as absence.** The
repair above is *why* — `_reapplyAiSummaries` is supposed to treat a favourite
with no `aiSummary` as a device that never generated one, and restore it. So
"Clear saved notes" stripping the mirrors was undone by the user's other device:
it read the deletion as ignorance, put its own cached copy back and pushed it.
The confirm dialog promises the clear reaches "your synced favourites", so this
was a broken promise, not just a design choice.

`clearAiSummaries` therefore writes a tombstone, **`FavouriteItem.aiSummaryDeletedAt`**
(millis), onto *every* favourite — not only ones that currently carry a mirror,
because another device may hold a note this one has never seen and "clear all"
has to reach that too. `_harvestAiSummaries` honours a tombstone newer than the
local copy by deleting it; `_reapplyAiSummaries` refuses to restore under one.
`setAiSummary` **deletes the tombstone** when it mirrors, so regenerating after a
clear wins. Both comparisons use `>=` deliberately: a clear and a generate in the
same millisecond is unresolvable either way, and what matters is that the two
functions agree — disagreeing would let the pair delete in one and restore in the
other on the same snapshot.

**The synced tombstone cannot protect the device that wrote it.** Favourites sync
is whole-document last-writer-wins, arbitrated by a document-level `Date.now()`
(`sync.js`, `clientUpdatedAt`). A device that has not yet processed the clear can
touch an unrelated favourite and push its whole array — still carrying the note,
and with no tombstone, because it never saw one — and that write is legitimately
newer *at the document level*. Reconciliation only ever sees the incoming array,
so the tombstone this device wrote is not in the conversation, and `!existing`
cannot tell "never had it" from "deleted it". The note came back.

So there is also a local watermark, **`localStorage['aiSummariesClearedAt']`**,
never synced. `_harvestAiSummaries` drops any incoming note with
`generatedAt <= clearedAt`; `_reapplyAiSummaries` strips such a note from the
inbound array and **re-stamps the tombstone**, so the correction propagates —
without that the two devices trade the note back and forth forever, because the
only device that knows it was deleted never says so.

A single timestamp, not a per-tune tombstone map, for two reasons: "Clear saved
notes" is inherently clear-*all*, and per-tune markers cannot cover a note the
*other* device holds and this one never had — there is no local marker to consult
for that tune and the stale write carries none either. `npm test` pins that case
specifically.

**Protection has to be transitive, so an incoming tombstone advances the
watermark.** `_adoptIncomingClear` takes the newest `aiSummaryDeletedAt` in a
snapshot and raises the local watermark to it (`max`, never lowering).
Without it only the device where Clear was pressed is defended: a device that
merely *hears* about the clear deletes its copy and is then defenceless — no
cached note left to compare against and no watermark of its own — so a third
device that never saw the clear resurrects the note there. It runs as a pre-pass
rather than inside the reconciliation loop, so a tombstone and a stale note in the
*same* snapshot are both judged against the clear and item order cannot decide
the outcome.

⚠️ That promotes a per-favourite marker into a global watermark, which is only
sound because `aiSummaryDeletedAt` is written in exactly two places and both mean
clear-*all*: `clearAiSummaries`, and the re-stamp in `_reapplyAiSummaries` (which
derives from this same watermark). **A per-tune delete must not reuse that
field** — it would read as "clear everything older than this" and take out
unrelated notes.

`importUserData` clears the watermark first: restoring a backup is an explicit
request for its contents, so it outranks an earlier clear rather than having its
older notes silently filtered out.

This is wall-clock across devices, so a badly skewed clock can still slip a note
through. Every other conflict decision in favourites sync has the same exposure,
and losing this one costs a resurrected note rather than a lost one.

#### The async race that the tune-ID guards do *not* cover

`TuneBackgroundDialog.generateSummary()` captures **every** input to the request
synchronously, before the first `await`, into a `request` object. Reading
`displayName` or `sourceUrl` off `this` after an await is a bug: the dialog is
dismissible by tapping outside it, so the user can reopen it for another tune
while the comment fetch is still in flight, and tune A's note then gets built
with tune B's title and page URL — and saved under A. `sourceUrl` also derives
`allowed_domains`, so a crossed request is pointed at the wrong page, not merely
mislabelled.

The `String(this.tuneID) === String(tuneID)` guards further down govern only what
is *displayed*. They cannot un-poison a record that has already been written.
This got materially more reachable when the (i) button moved onto list rows,
where dismiss-and-tap-the-next-row is a natural gesture.

`app/test/tuneBackgroundDialog.test.mjs` pins it by holding
`fetchSessionComments` unresolved, switching the dialog to another tune, then
releasing. It needs no Vue runtime: the component is a plain Options-API object,
so the test lifts its `<script>` block out of the SFC, rewrites the three
imports to fakes, and calls `methods.generateSummary` against a fake `this` built
from `data()`. That only works because the network layer is kept out of the
component — worth preserving.

#### Also fixed here: `userSettings` never picked up new defaults

`store.js` loaded settings as `JSON.parse(stored) || USER_SETTING_DEFAULTS` — an
`||`, not a merge. Any user who had ever saved settings read **every
subsequently added key as `undefined`**, which is why call sites throughout the
app coalesce with `|| false` / `?? 10`. Now spread over the defaults on load, and
`updateUserSettings()` fills in missing keys in place (mutating rather than
replacing, because several views hold a reference to that object and rely on its
identity). This is what makes the two new settings reach existing installs.

#### Tests

- `app/test/aiSummary.test.mjs` (39 cases) — the network layer with a faked
  `fetch`: block-type extraction, refusal, `pause_turn` resume and cap, the
  web_fetch error path, the three-rung ladder, status→kind mapping, the bounded
  deadline, and offline/no-key short-circuits that must not spend a request.
- `app/test/aiSummaryStore.test.mjs` (37 cases) — both storage invariants above.
  The deletion half is covered from seven angles, because each one fails a
  different plausible implementation: a tombstoned deletion must not be
  resurrected; a *stale device's* push must not resurrect it either; nor must one
  for a tune this device never held; a *third* device must not resurrect it at a
  device that only heard about the clear; a note generated elsewhere *after* the
  clear must still be accepted, including after an adopted clear; and a
  regenerate on this device must stick. Plus key exclusion from backups,
  truncation, mirror targeting, and spend accounting.
- `app/test/tuneBackgroundDialog.test.mjs` (8 cases) — the shared dialog: the
  request is built only from the tune it started for, a late result is saved but
  not shown, opening never generates, reopening a different tune clears the
  previous note, and a double tap collapses to one paid call.
- `scripts/probe_tune_summary.mjs` — live probe (`ANTHROPIC_API_KEY=... node
  scripts/probe_tune_summary.mjs 14109 [model]`). Not in CI: it costs money.
  Prints which ladder rung served, whether the page was actually read, real
  token usage and cost. **This is the only way to confirm the `web_fetch` /
  beta-header behaviour for a given model** — the unit tests fake the network.

### Microphone capture recovery after app switching (July 2026 — v3.8.0)

**Symptom:** switch to another app and come back, and FolkFriend silently stops
hearing anything. The follow view stays stuck on the last tune it saw, the
volume meter sits at zero, and only stopping and restarting the session fixes
it.

**There are two independent causes with that one symptom, and the code only
handled the first:**

1. **The AudioContext suspends.** Browsers suspend a context that isn't
   producing audible output (ours never does) after a period of inactivity, and
   unconditionally when the tab is backgrounded. `resume()` fixes it, and
   `resumeIfSuspended()` already did.
2. **The MediaStreamTrack dies.** iOS hands the microphone to whatever the user
   switched to (a call, Siri, Voice Memos, another recorder). Our track either
   ends (`readyState === 'ended'`, terminal) or comes back **live but
   permanently muted**. Resuming the context achieves nothing here:
   `onaudioprocess` fires again and delivers digital silence forever. The only
   fix is a fresh `getUserMedia` and a rebuilt graph.

Case 2 is the one that looks most like a bug, because everything *claims* to be
healthy — context `running`, track `live`, buffers arriving on schedule.

**`micService.ensureMicHealthy()`** (`app/src/services/mic.js`) now covers both.
It resumes a suspended context, then checks for a fault (`no stream`, `track
ended`, `track muted`, `audio context closed`), and separately for a **stall** —
no buffer delivered for 1.5 s. A stall is confirmed rather than assumed: it
waits up to 750 ms for the next buffer first, because a just-resumed context
takes a few milliseconds to produce one. Any confirmed fault tears the pipeline
down and rebuilds it from a fresh `getUserMedia`.

It is called from four places, and is deliberately safe to call from all of them
at once: a `visibilitychange` → visible handler, a `MediaStreamTrack` `'ended'`
listener, a 2 s watchdog interval that runs while a capture is open, and the
live-analysis loop once per cycle (replacing its `resumeIfSuspended()` call).
Concurrent callers join the single in-flight check via `_healthCheck`, assigned
before the first `await` — without that, returning to the foreground fires three
of those paths at once and each races its own `getUserMedia`, leaving orphaned
microphones open.

**There is a THIRD failure, and it was not covered until September 2026: the
buffers keep arriving and contain nothing.** When another app takes the
microphone, the OS commonly hands back a track that is still `live`, still
UNMUTED, on a context still `running`, delivering digital silence for ever.
Every check above passes — chunks arrive on schedule so the stall test is
happy, and `track.muted` is the flag browsers set least reliably — so the
watchdog reported healthy while the session heard nothing and said it was
listening. `_audioSilent()` closes it: `_onAudioChunk` records the last chunk
that contained any signal at all, and sustained digital silence is a fault like
any other.

The thresholds matter more than the mechanism, because the failure mode of
getting them wrong is tearing down a working microphone in a quiet room:

- `SILENT_RMS` is 1e-6 — a "this is literally dead" threshold, not a "this is
  quiet" one. A live microphone in a silent room has a noise floor orders of
  magnitude above it; a dead capture is exact zeroes.
- The window escalates (10 s → 30 s → 60 s) each time a rebuild fails to bring
  the sound back, and any real audio resets it. Without that, a genuinely
  silent input — a muted external interface, an aggressive noise gate — would
  be reacquired every ten seconds for ever.
- Silence is never judged while backgrounded, for the same reason nothing else
  is.
- The first detection rebuilds silently; only once a rebuild has already failed
  does it emit `micLost`, because by then it is not going to fix itself and an
  app claiming to listen while hearing nothing is the whole problem.

**A FOURTH: the buffers keep arriving, are not silent, and never change**
(November 2026). Reported as the volume meter frozen at two or three bars,
nothing recognised, nothing on screen, only a restart helping — so chunks were
arriving (a stall drops the meter to zero) and were not digital silence (that
check passes). The likeliest reading is a capture replaying one stale buffer
after an interruption. Real input never has bit-identical energy in two
consecutive buffers, so `_onAudioChunk` does not count an exact repeat as
sound; a frozen capture then ages into the existing silence fault and is
rebuilt by the same path and escalation, and `micLost` names it ("stuck
repeating the same sound"). ⚠️ The diagnosis is inferred from the frozen meter,
not measured on the device. The test fake's `deliver()` now varies each buffer
by a hair for this reason; `deliverFrozen()` models the failure.

**Silence is SHOWN long before it is acted on** (December 2026). Edge on a Mac
had BlackHole 2ch (a virtual input) as its microphone: a 10 s recording is over
before the first rebuild, and `micLost` needs ~40 s, so nothing on screen said
why. After 3 s of unbroken silence `micService.silentInput` is set
(`'micSilence'` event) and `MicSilenceNotice`, on Search and in the live view,
names the microphone. It is counted in samples, survives a rebuild, clears on
the first sound, and stays after a silent one-shot recording until the next
capture. While it is set, Search does not announce "Microphone reconnected":
a rebuild that brings back silence has reconnected nothing.

**`noiseSuppression: false` is now requested explicitly**, alongside
`echoCancellation: false`. All three of these constraints are the browser's
VOICE processing chain, tuned for speech on a call, and this app feeds music to
a pitch tracker: noise suppression is a speech-band gate that attacks exactly
what a tune is made of, and it is also the one plausible way a WORKING capture
reaches digital silence and trips the watchdog above.

They are sent as BARE values, which the spec treats as **ideal**, not required.
Sending them as `exact` would make `getUserMedia` reject outright on a browser
that cannot honour them — trading damaged audio for no microphone at all.

⚠️ **Asking is not getting, and on iOS especially.** WebKit decides much of
this from its own audio session, and on iOS `echoCancellation: false` has
historically been the lever that moves capture off the voice-processing audio
unit (taking NS and AGC with it) rather than the individual flags. Safari also
reports a narrower set from `getSettings()` than Chrome. So `micService.appliedAudioSettings`
records what the track actually reports, an absent key reads as **"not
reported"** rather than "off", and Settings → Audio displays it — because on an
installed iPhone app there is no console to check without a Mac and a cable.
**What iOS actually applies here is still unmeasured**; that readout is how to
find out on the device that matters.

**Which microphone is in use is shown there too** (November 2026). A
connected Bluetooth headset can take over as the input, and on iOS that puts
the phone on the hands-free profile: narrowband audio with the headset's own
voice processing, which detection does badly on. Nothing else on screen said
so. `appliedAudioSettings.label` records `track.label` ("iPhone Microphone",
"AirPods Pro"), and `js/micInput.mjs` calls it Bluetooth when the name looks
like a headset OR the rate is ≤ 16 kHz (the hands-free rate, which catches a
headset with an unrecognisable name). Settings then says to disconnect it.
Choosing the input from the app (`deviceId`) is not built: whether iOS honours
it while a headset is connected is unknown. ⚠️ The label wording on iOS and
the rate a headset reports are not yet checked on a device.

Things that are easy to get wrong here, and how they're handled:

- **Never re-acquire while backgrounded.** It would fail, or snatch the mic back
  from whatever the user switched to. Both the watchdog and the `'ended'`
  listener check `document.visibilityState` first; the visibility handler covers
  the return trip.
- **Failed recovery backs off** (2/4/8/15/30 s) and emits `micLost` only on the
  first failure of a streak, so a denied mic doesn't spin `getUserMedia` or spam
  snackbars. The capture stays "wanted", so it recovers on its own once the other
  app lets go. `micRecovered` fires on success; `Search.vue` shows both.
- **The ring buffer survives recovery.** It *is* the analysis window — emptying
  it would throw away the audio the next query runs on.
- **Stops during recovery.** `_captureGeneration` is bumped by every stop, and an
  in-flight recovery that has already re-opened checks it and tears its own new
  pipeline down. Otherwise stopping mid-recovery leaves the microphone on.

The pipeline setup/teardown shared by `startRecording` and `startContinuous` was
factored into `_openPipeline(mode, durationSecs)` / `_teardownPipeline()` so
recovery rebuilds exactly what the original open built. The chunk handler binds
its `mode` at wiring time instead of reading `this._mode`, so a buffer arriving
mid-setup can't be routed to the wrong sink. `set_sample_rate` is a no-op in
WASM when the rate is unchanged, so re-opening mid-session doesn't disturb
audio already fed to the backend.

**Tests:** `app/test/mic.test.mjs` (14 cases, in `npm test`). Fakes the
`getUserMedia`/Web Audio surface so the dead-track, muted-track, live-but-silent,
background, foreground-return, failed-recovery and stop-during-recovery paths are
all covered without a browser. Note that "live but silent" and "track ended" fail
for different reasons and need separate cases — a mutation that neuters
`_captureFault` still passes the stall test.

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

### ABC thumbnails in search results (April 2026)

**`app/src/components/ResultRow.vue`** — Search result rows now show an ABC score preview thumbnail, matching the `FavouriteRow` pattern.

- `loadedAbc` reactive data property: pre-populated from `result.setting.abc` when the worker pre-attaches it (transcription results), otherwise lazily fetched via `ffBackend.settingsFromTuneID`.
- `ResizeObserver` tracks row width; thumbnail shown only when row ≥ 480 px (constant `ABC_PREVIEW_MIN_ROW_WIDTH`).
- `abcSvg` computed: strips chords/tempo, filters to voice 1, clips to 4 bars, renders via ABCJS at scale 0.65.
- **`app/src/views/Results.vue`** — fixed striping CSS selector from `.resultsTable > a:nth-child(odd)` to `.resultsTable > div:nth-child(odd)` (ResultRow root is a `div`).
- **`app/src/services/worker.js`** — `runTranscriptionQuery` and `runNameQuery` now re-attach ABC strings from `abcStringBySetting` to results that have a `setting_id`.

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

### Folkwiki integration and source links (April 2026)

Swedish folk music from folkwiki.se is included in the tune index. See `folkfriend-app-data/CLAUDE.md` for the full data pipeline description.

**App-side changes:**

- **`app/src/js/source.mjs`** — NEW helper module for source URL and label logic. Exports `isThesessionTuneID`, `sourceNameForTuneID`, `tuneSourceUrl`, `settingSourceUrl`. All source URL construction is centralised here.
  - For thesession tunes: `https://thesession.org/tunes/{tuneID}[#setting{settingID}]`
  - For folkwiki tunes: uses `source_url` from the index when set (72% of tunes get `/Musik/{pageID}`); falls back to title-based URL otherwise.
  - Tested in `app/test/source-links.test.mjs` (run with `node app/test/source-links.test.mjs`).

- **`app/src/views/Tune.vue`** — Source chip label changes to `thesession` or `folkwiki` based on tune origin. `sourceUrl` and `settingSourceUrl` now use `source.mjs`. Full-screen exit: added visible ✕ button (`exitFullScreenBtn`) and toggle icon on the expand button (`mdiArrowCollapse`).

- **`app/src/components/AbcDisplay.vue`** — Added `ref="abcTarget"` to the inner render div (fixes a Vue 2 `v-if` comment-node bug where `firstChild` traversal broke ABCJS rendering when the exit button was added).

- **`app/src/views/Favourites.vue`** — Share/export URLs now use `source.mjs` (supports folkwiki tunes correctly).

- **`app/src/services/worker.js`** — Extracts `source_url` from each setting as a sideband (same pattern as `abc`), stored in `sourceUrlBySetting`. Re-attached in `settingsFromTuneID`. Production data URLs updated to `https://folkfriend-data.web.app/...`. Update threshold changed from `daysSinceUpdate >= 28` to `remoteVersion > localVersion`. (Fetching, caching and the update check were rewritten in July 2026 — see "Offline architecture" above.)

- **`app/vue.config.js`** — Added `StaleWhileRevalidate` runtime cache entries for both local and CDN tune index URLs. **Removed in July 2026** — they were a second 42 MB copy of the IndexedDB data; see "Offline architecture" above.

- **`docs/system-architecture.md`** — NEW: end-to-end architecture overview (repos, topology, data flow, service worker, Firebase, Rust/WASM).

### Firebase Hosting — multi-site deployment

Two sites in the `folkfriend-petrush-fork` Firebase project:

- **`folkfriend-data.web.app`** — hosts the tune index JSON. Deploy: `cd folkfriend-app-data && firebase deploy --only hosting`
- **`folkfriend-petrush-fork.web.app`** — hosts the Vue app. Deploy: `cd folkfriend/app && npm run build && firebase deploy --only hosting`

The data site is separate to avoid the SPA rewrite rule (`"**": "/index.html"`) intercepting static JSON requests.

### CLI: settingID in query output (`rust/src/bin.rs`)

The `query` command outputs 4 tab-separated columns: `tune_id`, `setting_id`, `display_name`, `score`.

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
