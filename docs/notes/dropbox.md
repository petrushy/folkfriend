# Dropbox backup: history and lessons

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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

#### The status said "Local only" about recordings that were in Dropbox (January 2027)

Reported from an iPhone: a synced session said "Local only", then "Syncing" with
a spinner for a long time; in Settings it was unclear whether one was signed in.
The uploads worked. The status did not:

- **Labels lived in memory only** and were set as a pass reached each session, so
  after every start each one said "Local only" until its turn. A session whose
  audio is only in Dropbox kept saying it for as long as its receipt was fresh.
  `showKnownStatuses()` reads the receipts now, before any request and outside
  the queue. Unknown is "Checking", never "Local only".
- **Every recording was confirmed again every five minutes**: each piece read,
  hashed and looked up, labelled "Syncing". No audio was sent, but three hours
  took minutes, and a pass over many sessions outlasted the five minutes. It is
  once a day now, when a recording is finished, and on "Check again". In between,
  pieces the manifest in Dropbox already names are trusted (`trustRemote`), so an
  edited tune list or a new piece no longer reads the whole evening again. A
  file removed by hand in Dropbox is therefore noticed within a day, not minutes.
- **`verifiedAt` is the last full check.** A trusted pass must not move it.
- **A lost connection relabelled a confirmed copy "Backup pending"**, also when
  it was playback that failed. `report()` keeps "Backed up" for transient errors;
  a missing, changed or conflicting copy still replaces it.
- **Signing in waited for the whole first backup**, so its button kept spinning.

A session still open says "Backed up so far", since its last piece follows when it
is finished. Sessions not in Dropbox go first in a pass, newest first.

When the phone locks, the page is suspended and the request in flight fails. The
pieces (about three minutes each) already sent are kept and the rest follows on
return. The whole playable file is different: an interrupted one starts again
from its beginning, per continuous stretch.

**Freeing space.** Deleting a session keeps its Dropbox copy on purpose, and left
no page from which to delete it. Settings lists what is in Dropbox with its size
(`listDropboxRecordings`, reads only), sessions no longer listed first. Delete goes
through `deleteDropboxCopy`, one at a time with a question. `incomplete` allows a
copy whose upload never finished, and only from that list. A delete waits for the
session being uploaded, not the whole pass (`urgent`).

Not tried on an iPhone or with a real Dropbox account.
