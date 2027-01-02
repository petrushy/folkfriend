# Firestore sync

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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
- **Pending favourites are confirmed from the whole server snapshot, not its
  `docChanges()`** (January 2027: the iPhone app said "2 favourites waiting to
  sync…" while everything else was synced). If the app closes before a write is
  acknowledged, the cache holds it at the next launch, and the server's answer
  then changes metadata only, which `docChanges()` omits. The records did this
  correctly already (`confirmFromServerSnapshot`).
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
