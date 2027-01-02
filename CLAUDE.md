# FolkFriend: Claude Context

Recognises folk tunes from audio. `rust/` is the detector (native, and WASM in
the web app), `app/` the Vue 2 PWA, `app/ios/` the iPhone app (Capacitor plus a
Swift engine). The tune data is built in the separate `folkfriend-app-data` repo.

This file holds what most tasks need. The reasons, measurements and past bugs are
in `docs/notes/`. **Before changing an area, read its file in the table at the end.**
New history goes there too, not here.

## Commands

```sh
cd app
bash download_tune_data.sh   # once: tune data for the dev server and Rust tests
npm run serve                # http://localhost:8080
npm test                     # every test/*.test.mjs; `node test/run.mjs mic` for some
npx eslint --quiet --ext .js,.mjs,.vue src   # CI refuses what this refuses
npm run build                # rebuilds the WASM first, output in dist/
npm run test:e2e             # headless Chrome on the build; needs Node 22+
npm run test:session-audio-chain   # after touching recording, storage or playback
npm run build:ios            # the web half of the iPhone app
npm run test:rules           # Firestore rules; needs Java 21
cd ../rust && cargo test --release
```

- `app/src/wasm/` is compiled Rust and gitignored. Never deploy without
  `npm run build`, or an old detector ships.
- Homebrew's rustc comes first on PATH and has no wasm32 target. `build-wasm.sh`
  forces rustup's; do the same for `wasm-pack` by hand.
- When detection changes, bump `VERSION` in `ff_config.rs` and `Cargo.toml`
  together. Help/About shows it, which is how to tell which build a device runs.

## Deploying

- A push to `master` deploys the web app live. A pull request gets a preview.
- Firestore rules are **not** deployed by CI:
  `cd app && firebase deploy --only firestore:rules`. Without it, new kinds of
  writes are refused.
- The Firebase project is `folkfriend-petrush-fork`, not upstream's `folk-friend`.
- A gitignored file the deployed app needs must be fetched in CI **and** checked
  after the build. A missing file is answered with index.html and status 200.

## News

A change users will notice gets a post in `app/src/js/news.mjs`, in the same pull
request: what they can do now, short and factual,
not cheerful, and without explaining what everyone knows. Several changes on one day share one.

## Rules for every change

**The user's data**
- The app must work offline once it has been opened with a connection. The saved
  tune data always loads first, and the network never decides whether it is ready.
- Never delete or overwrite a working copy on a failure path. Check the new data,
  load it, then write it: payload first, manifest last.
- A read that feeds a delete or a write must be strict. "Could not read" means
  "change nothing", never "there is nothing". Lenient getters (`[]` on failure) are
  for display only.
- Change stored records only through the store's serialised writers
  (`_withRecords`, `_updateFavourites`).
- Tune data stays out of the service worker's cache: a second copy makes the
  browser likelier to evict the first.
- Failures the user would only notice later must be shown, not logged.

**Sync**
- One Firestore document per record. Newer `updatedAt` wins; comparing two copies
  for equality does not say which is newer.
- A deletion or removal needs a marker. A missing record means "not synced yet".
- Never wait for the server before showing or saving something.

**Vue**
- `store.userSettings` and `store.currentUser` are not reactive. Copy what a view
  shows into `data` and refresh it on the event. The test harnesses do not catch this.
- Never drive an animation through reactive data.
- Use the theme's `var(--ff-*)` colours, not literal white or grey.

**Navigation**
- Back and the menu follow one rule, in `js/navigation.mjs`. Never call
  `router.back()` for a Back button: it can leave the app.

**Audio**
- Tune offsets are on the recording's own clock (`audioSeconds`), not
  `elapsedSeconds`. Recordings can have holes, so work with ranges.
- `hasSound` in `js/mutedAudio.mjs` decides every ▶ on a tune.
- Store audio as bytes (`ArrayBuffer`), never as a `Blob`: iOS can lose those.
- On iOS, build and resume Web Audio inside the user's tap, and declare the
  `playback` audio session, or the silent switch mutes it.

**Detection**
- The same audio must always give the same answer: every sort of query results
  needs a tiebreak, and nothing may depend on `HashMap` order.
- `dedup_runs` belongs in the shortlist only, never in the scoring pass.
- Measure on real recordings (`scripts/bench_tagged_sessions.sh`). Clean clips do
  not predict a pub.

**The iPhone app** (`docs/ios-plan.md` is the controlling document)
- The Swift engine owns the microphone, recording and detection, and outlives the
  page. Never rely on an event from it: the page may have been asleep for an hour.
- `mic.js`, `sessionRecorder.js` and `liveAnalysis.js` get it through `useNative()`
  and must not import it.
- Google sign-in: `signInWithPopup` with `browserPopupRedirectResolver` in the web
  app, the system's login page in the iPhone app. Redirect sign-in does not work.

**Privacy**
- Session recordings and their tags never enter this public repo, only numbers.
- Recordings are not in backups or Firestore. The Anthropic API key stays out of
  `userSettings`, which is exported.
- `folkfriend-app-data` must not publish the Norbeck data; its terms forbid it.

**Tests**
- Test what must stay true, then put the bug back and see the test fail.
- Many tests load a source file with a fixed list of import rewrites, the browser
  tests included. A new import in the player or a service needs adding there.
- Add `*.ext binary` to `.gitattributes` before the first file of a new binary
  type, or git rewrites its line endings and ruins it.

## Where the rest is

| Before you work on | Read in `docs/notes/` |
|---|---|
| Building, HTTPS for a phone, CI, hosting, Firebase, sign-in | `setup-and-deploy.md` |
| Which tune databases there are, imports, source links | `tune-datasets.md` |
| The offline copy, its download, the service worker, storage keys | `offline.md` |
| Favourites, sessions, places and sightings in Firestore | `sync.md` |
| The Rust search and transcriber, benchmarks, confirming a new tune | `detection.md` |
| The microphone, lost or silent sound | `microphone.md` |
| The live view, following the score, practice, the detection light | `live-view.md` |
| Sessions, plans, their tune list, sets made from them | `sessions.md` |
| Recording, playback, export, import, MP3, muting, backup files | `session-audio.md` |
| Dropbox | `dropbox.md` |
| Places and the map | `places.md` |
| AI background notes | `ai-notes.md` |
| Favourites page, set partners, looping and the play controls, metronome, tuner, themes, install page, back and the menu, older features | `other-features.md` |
| The iPhone app | `ios-app.md`, and `docs/ios-plan.md` |

Designs, not history: `docs/system-architecture.md`, `docs/session-audio.md`,
`docs/dropbox-backup.md`, `docs/session-workspace.md`, `docs/sets.md`.
