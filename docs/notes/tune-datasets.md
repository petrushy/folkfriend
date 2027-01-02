# Tune databases

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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

### Preferred source (January 2027)

Settings → Offline Tune Database → Preferred source
(`userSettings.preferredDataset`, `''` for none; `js/biasResults.mjs`). Results
are ordered as if that source scored `SOURCE_BIAS` (0.05) more. **That number is
not measured on recordings**: it was set below `CLOSE_RIVAL_GAP` (0.08).

- Scores are never changed, only the order. Thresholds and the display use them.
- A result under `minTopScore` gets no help, or it could take first place from a
  match that counts and turn a found tune into none.
- It runs before the previous-tune bias, so the tune being played still wins.
- It is applied where results are used, not in the worker: `canReleaseLiveTitle`
  must see the raw ranking.
- A name search has no scores, so the source only decides among equal names.
  Its results carry no `setting_id`; the worker labels them by tune id.
- The iPhone app's page follows it, since it runs the same JavaScript. The Lock
  Screen title (`TuneConfirmer.swift`) does not, and neither does importing a
  native take, which only ever searched thesession.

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
