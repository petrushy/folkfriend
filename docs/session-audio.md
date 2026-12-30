# Recording session audio

An opt-in feature that keeps the audio of a live listening session so it can be
played back afterwards, jumped into at any tune the app recognised, and exported
to a player app. Off by default (Settings → **Session Recording**).

A session is routinely three hours. Everything below follows from that.

## What it is made of

| File | Role |
|---|---|
| `app/src/services/sessionAudioStore.js` | IndexedDB persistence, quota reserve, clip assembly |
| `app/src/services/sessionRecorder.js` | MediaRecorder lifecycle, the audio clock |
| `app/src/components/SessionAudioPlayer.vue` | Transport, timeline strip, export |
| `app/test/sessionAudio.test.mjs` | 52 cases, all mutation-verified |

## The encoder is the platform's, and the container is not our choice

`MediaRecorder` attaches to the same `MediaStream` the analysis pipeline reads,
so recording is genuinely parallel — the ScriptProcessor path in `mic.js` is
untouched, and the encoding runs on the platform's hardware encoder.

Encoding in JavaScript instead (lamejs, a libopus build) would give
sample-exact alignment with the analysis clock, and was rejected: it adds bundle
weight to an app already shipping a 14 MB WASM, and it costs three hours of CPU
and battery to buy an alignment the clock below already achieves.

There is no MP3 anywhere in `MediaRecorder`. `pickMimeType()` prefers
`audio/mp4` (AAC) because that opens in every player app, in iOS Files and in
Music; WebM/Opus plays fine inside the app but is awkward to hand to anything
else. iOS — the target platform — records MP4.

Bitrate is the user's choice, 32–160 kbps, default 64:

| kbps | per hour | 3 h |
|---|---|---|
| 32 | 14 MB | 43 MB |
| 64 | 29 MB | 86 MB |
| 160 | 72 MB | 216 MB |

64 is the default rather than the floor because stored audio makes a session
**re-analysable** later — against a better model, or an index that has since
gained the tune — and below 64 kbps that starts to suffer. `audioBitsPerSecond`
is a hint the encoder may ignore, so what it settled on is read back off the
recorder, in the manner of `micService.appliedAudioSettings`.

## Channels: mono is a request, not a default

A recording that plays out of one speaker is not a playback bug, and it is not
what "mono" means. It is what happens when a device reports **two** input
channels and fills only the first: the file is stereo by every label on it, so
every player faithfully sends its silent half to the right speaker. A file that
really is one channel is played through both speakers by every player there is.

So `audioConstraints()` in `mic.js` asks for a channel count **explicitly**, and
asking for one matters as much as asking for two. Left unconstrained the browser
hands through whatever the device reports, which is the failure above. Analysis
is unaffected either way — the `ScriptProcessorNode` has one input channel, so
it downmixes whatever it is given.

Stereo is opt-in (Settings → Session Recording), because it is only worth having
on a device that genuinely captures two channels and it splits the same bitrate
across both, so 64 kbps stereo sounds worse than 64 kbps mono.

Three rules follow, each pinned by a test:

- **The manifest records what the TRACK reported, never the setting.** Asking
  for two channels on a device that captures one produces a mono file, and a
  player that described it as stereo would be repeating a request back to the
  user as a fact. Same rule, and the same reason, as
  `micService.appliedAudioSettings` and the container in `_recordActualFormat`.
- **The channel count belongs to the track**, like the container: the setting
  can be changed between two listening stretches of one session, and a clip
  never spans a track. The session-level value is only ever the first track's.
- **A recording made before any of this has no channel count**, and is described
  as unknown rather than guessed at.

### Correcting a recording that is already one-sided

The stored bytes of an existing recording are what they are, so the player
measures rather than trusts: `_probeChannels()` decodes the first few seconds
(an `OfflineAudioContext`, which needs no user gesture) and compares the
channels' RMS. Two channels where one carries signal and the other is exactly
dead is the one-sided case; two quiet channels is a quiet recording, and
"correcting" that would be a claim about audio nobody has heard yet.

When it is one-sided, playback is routed through a gain node with
`channelCountMode: 'explicit'` and one channel, which downmixes to mono and
back out to both speakers, at `gain: 2` — the downmix is `(L + R) / 2` and R is
zero, so the product is exactly L rather than 6 dB below it.

Two things this must not do, both in the code:

- **Never build the graph speculatively.** Once an element has a
  `MediaElementAudioSourceNode` its sound comes out of the graph rather than the
  element, permanently, so it is built only when the probe has said it is needed
  — and from `_play()`, which is always a user gesture, so iOS starts the
  context running.
- **Never present the correction as covering the export.** It does not: an
  exported copy of a one-sided recording keeps its original channels, and the
  player says so. Recordings made from now on are one channel at the source,
  which is what makes the exported file play through both speakers.

## Storage: the user's call, above one reserve that is not

Browsers evict per **origin**. An audio store that fills the quota takes the
offline tune index down with it — the plane incident, arriving from a new
direction. So `headroomBytes()` is free space *minus* `STORAGE_RESERVE_BYTES`
(150 MB), and the recorder spends only what is above it. Everything above the
reserve is the user's to spend; there is no cap and nothing is auto-pruned.

Checked before **every** segment write, not only at the start: a three-hour
recording spends its budget gradually, and the point at which it runs out is
exactly the point where it has to stop cleanly.

When it does run out, **the recording stops and the session carries on.** Audio
is the expendable half. The manifest records `stopped: { reason, message,
atSeconds }` so the player can say "audio covers the first 1 h 47 m" instead of
appearing to have lost it, and the session bar says so at the time — this
codebase has three scars from failures that were invisible for a session.

`headroomBytes()` returns `null`, not `0`, on a browser with no
`storage.estimate()`. Zero would read as "no room" and disable the feature
outright on every such browser; `null` means "cannot tell", and the recorder
proceeds and relies on catching `QuotaExceededError` instead.

## Segments, and why not one file

One 86 MB blob would be held in memory for the whole evening, committed in a
single transaction at exactly the moment the user believes the recording is
safe, and lost entirely to a crash. Worse, it would not be seekable:
MediaRecorder output carries no seek index (WebM has no Cues, Safari's
fragmented MP4 has no top-level index), so a three-hour file you cannot scrub
defeats the point.

So the recording is written in `SEGMENT_SECONDS` (60 s; 180 s before November 2026) pieces. During capture the growing piece is checkpointed about every three seconds of delivered audio.
`TIMESLICE_MS` (1000 ms) chunks are the smallest independently-appendable unit,
and each stored segment carries its own chunk offset table.

Keys:

- `sessionAudio:<sessionId>` — the manifest. Tracks (with their init blobs),
  segment metadata, totals, and the stop reason.
- `sessionAudioSeg:<sessionId>:<index>` — one segment: its blob and its chunk
  table.

**Live audio commits atomically.** Each checkpoint stores the cumulative payload
and manifest in one IndexedDB transaction. A failed write leaves the previous
checkpoint intact. A writer token protects the growing segment and is removed
when it closes. Playback and Dropbox see only sealed segments. During
capture this can delay availability of the newest audio by up to a segment.
Finish seals the last stored checkpoint even after a reload without Resume.
While recording, changes to analysis ranges and update timestamps alone
do not trigger a fresh Dropbox verification. Finish includes all metadata.
A separate Web Lock gives one tab ownership of a session through pauses.
The transaction checks for conflicting writers even without Web Locks.

The checkpoint interval is a target, not a bound on data loss. Browsers can
delay delivery and storage can stall. The status bar warns after ten seconds
without encoded audio or fifteen seconds without a successful segment write.
Checkpointing trades additional local writes for a shorter recovery window.
Measure battery and storage behaviour on real phones during long sessions.

A **delete drops the manifest first**, for the same reason from the other
direction: an interrupted delete leaves reclaimable orphans rather than a
half-playable recording the user cannot fix.

## Tracks: why a clip never spans one

A **track** is one continuous `MediaRecorder` run. A session has one per
listening stretch — Pause ends one, Resume starts the next, and so does a
microphone reacquired after the OS handed it to another app. Each carries its
own container header, and two of them concatenated is not a playable file.

So `buildClip()` clips a range to the first track it meets, and whole-session
export is one file per track (the player says so when there is more than one).

The **first chunk of a track carries the header AND its first second of audio**,
so it is stored like any other chunk and marked `init: true`. A clip that
already begins there must not have the init blob prepended as well — writing the
header twice produces a file no decoder will accept. This is the one wart in the
format and it is load-bearing; two tests pin it.

## The audio clock

Detections are stamped with `audioSeconds`, read from `sessionRecorder`. It is
deliberately **not** `liveAnalysis.elapsedSeconds`:

- that is a `setInterval` tick, throttled whenever the tab is occluded, and the
  error accumulates over three hours;
- it keeps counting through a microphone outage during which nothing was
  recorded, so every marker after the outage would be shifted.

The recorder estimates elapsed time from delivered chunks, with a bounded
extrapolation between events. It never caps the time credited to a delivered
chunk: a busy browser can legitimately delay delivery by many seconds. Known
microphone interruptions close the track and do not count toward the next one.

This is not an exact encoded-media clock. A silent encoder stall cannot be
distinguished from delayed delivery using event arrival times or Chrome's
`BlobEvent.timecode`. Playback measures clip duration, but precise annotation
alignment through such stalls still requires reading encoded media timestamps.
The browser regression `node test/e2e/recorder-clock.mjs` checks delayed delivery
against the duration of real decoded audio without using the microphone.

The stamp is taken **when the analysed window's PCM is read**, not after the
transcription returns — a backend call takes seconds, and a stamp taken
afterwards would place every tune that much late in the recording.

It is stamped on the **window match, not the detection**. Detections are rebuilt
from those matches on every cycle and their ids are not stable, so anything
recorded against a detection is gone within seconds — the same lesson as
corrections.

`clusterDetections()` then derives `audioStartSeconds` / `audioEndSeconds`
mirroring `startSeconds` / `endSeconds`. A collapsed row keeps the **earliest**
known start and the **latest** known end, unlike the displayed time column which
advances to the most recent cluster: "play this tune" means play it from the
start, and keeping the earliest offset is also what keeps a row playable when
only part of it was recorded.

## Playback

Segments are separate files, so the player walks them: load segment → seek →
on `ended`, load the next. Blob URLs load locally so the join is short, but it
is not gapless.

The one genuinely tricky part is **where a clip's timeline starts**, and the
first answer here was wrong in a way that took a field report to see.

A clip is a track's initialisation bytes followed by chunks that carry that
track's own timestamps, so **a clip's timeline is the TRACK's**: a clip cut an
hour into a track begins, as far as the container is concerned, an hour in. The
player therefore seeks to `target - trackStartSeconds`.

It used to seek to `base + (target - segmentStart)`, with `base` read from
`audio.seekable.start(0)`, on the theory that a mid-stream clip may or may not
be rebased to zero and that this is right either way. It is not: `seekable`
reads `[0, Infinity]` for these clips, so it arbitrates nothing. Worse, the clip
itself was ambiguous — it began with the track's *whole* first chunk, which
carries a second of audio at the track's origin, so the file held two stretches
whose timestamps disagreed. Chromium plays those contiguously but seeks by the
raw timestamps, so which interpretation a tap got depended on what had already
been buffered. The symptom was a timeline that worked near the start of a
session and not further in.

`containerHeader()` cuts the init chunk down to the bytes before its first
frame — before the first Cluster (WebM) or the first `moof`/`styp`/`mdat`
(ISO-BMFF) — so a clip is now an initialisation segment followed by media
segments, with one timeline and nothing to interpret. It walks EBML rather than
scanning for the Cluster ID, whose bytes occur by chance inside `CodecPrivate`;
a container it does not recognise keeps the whole init chunk, degrading to the
old ambiguity rather than to an unplayable file.

### When a clip is refused

A mid-track clip is the track's initialisation bytes followed by the wanted
chunks. Chromium accepts that; whether WebKit does for its own fMP4 has never
been measurable anywhere but the device. So a `MEDIA_ERR_SRC_NOT_SUPPORTED`
refusal retries once, rebuilding the clip **from the track's start** — a prefix
of what MediaRecorder wrote, which is what "Export part N" produces and is
known to play. The timeline is the track's under both, so the seek is unchanged;
only the blob is larger, which is why it is a fallback and not the default.

### The label is a claim; the bytes are the authority

`MediaRecorder.mimeType` has been wrong in the field twice — a fallback
container that was never written down, and WebKit reporting
`audio/mp3;codecs=mp4a.40.2` for AAC-in-MP4, a type that cannot exist. So
`plausibleRecordedMimeType` keeps a reported type only when its container is
one a recorder could be producing, and `buildClip` sniffs the first bytes
(`ftyp` / EBML magic / `OggS`) and lets them outrank the label. Bytes this build
does not recognise leave the label alone.

### Where ▶ starts

`audioStartSeconds` is the moment the *first matching window ended*, so the
audio that produced the match runs from a window earlier. Seeking to the bare
offset lands past the opening; the first attempt at fixing that subtracted a
fixed 12 s, which on a device turned out to start roughly **two seconds before
the analysed window had even opened**.

So each detection carries its own **`audioAnchorSeconds`**, computed when it is
clustered:

```text
audioAnchorSeconds = audioStartSeconds − windowSeconds / 2
```

The window's midpoint is the one place the tune is certainly playing: its
*start* can still be the tune before it, and anything earlier is audio the
detector never saw. It can clip an opening phrase, which is the right trade for
confirming a detection quickly.

It is computed at detection time and **persisted with the tune**, because the
right distance back depends on the window the session was analysed with — a
constant applied at playback is wrong as soon as that setting changes, and
cannot be recovered for a session already saved. Records written before anchors
existed fall back to half the 10 s default window, which is what the anchor
works out to for anything recorded at that setting.

The anchor is still clamped into the tune's own recorded stretch, so a long
window cannot seek back across a hole in the recording.

## Muting: recording without recording the conversation

Three hours in a pub is not three hours of tunes. Between sets there are
conversations that nobody agreed to have recorded, and the useful control there
is not "stop the session" — the user still wants the tunes that follow
identified. So **Mute audio** silences what is RECORDED while leaving capture,
and therefore detection, entirely alone.

### The mechanism: a cloned track

`MediaStreamTrack.clone()` produces a track that shares the microphone but
carries **its own `enabled` flag**, and a disabled audio track emits silence by
spec. So `mic.js` opens a second, cloned stream next to the capture one:

```text
getUserMedia ─┬─ original track → AudioContext → ScriptProcessor → detection
              └─ clone          → MediaStream  → MediaRecorder    → recording
                                   ▲ enabled = false silences ONLY this branch
```

The obvious implementations are all wrong in the same way: disabling the capture
track, stopping it, or pausing the microphone silences the ScriptProcessor too,
so the tune list quietly stops growing while the app still says "Listening".
`mic.test.mjs` asserts on the two tracks *separately*, and its fake models a
disabled track as emitting silence — without that the fake happily delivers
audio through a muted capture and the test passes against exactly that bug.

A `GainNode` between the source and a `MediaStreamAudioDestinationNode` would
also work and would allow a delay line (useful for an automatic music/speech
gate, which this is not). It was not used: recording from a destination node is
a different, historically flaky path through WebKit, and a manual control needs
no lookbehind because the user decides in advance.

### Silence is recorded, not skipped

Muting does **not** stop the recorder. Skipping the audio would compress the
timeline, and every tune offset after a mute would point at the wrong moment;
recording silence keeps the recording 1:1 with the evening, and compressed
silence costs almost nothing. The audio clock runs straight through.

Muted stretches are written to the manifest as `mutedRanges`, and the player
hatches them on the timeline strip. Seeking to a tune and getting silence with
no explanation is indistinguishable from a bug, and tunes detected during a mute
are still listed — detection never stopped.

### Rules that are not obvious

- **A mute survives a microphone rebuild and a reload.** A recovery that
  silently un-muted would record something the user believes is private, and
  they would never find out; that is the one unrecoverable failure this control
  can produce. A *new* session starts unmuted, though — a resumed session has
  the muted counter on screen, while a new one has nothing connecting it to a
  button pressed hours ago.
- **An open range is closed when the session ends**, or the player would grey
  out everything after it for ever.
- **The elapsed muted time is on screen.** A mute the user forgot is how a
  manual control loses an evening, and a running counter is the only defence.
- **A browser that cannot clone loses the CONTROL, not the recording.**
  `setMuted()` returns the state actually reached, and the bar hides the button
  rather than offering one that silently does nothing.

### What this is not

It is not a privacy guarantee, and the UI does not claim one. Talking over the
tunes is recorded, because there is no separating them. Automatic music/speech
detection was considered and deliberately not built: the literature's ~98% is on
broadcast radio, a pub is far worse, and the two error directions trade the
user's recording against their privacy with no setting that satisfies both. A
manual control has perfect precision when used, and the honest framing is that
it covers the conversation you *notice* wanting to keep.

## The mute button

An automatic music/speech classifier was considered and rejected for now: the
error rate in a pub is real in both directions, and the two errors are not
symmetric — muting real music costs the user the recording they asked for. A
**manual mute** has none of that risk and perfect precision when used.

The mechanism is `MediaStreamTrack.clone()`. A cloned track shares the
microphone but carries its **own `enabled` flag**, and a disabled audio track
emits silence by spec. So `mic.js` records from a clone and the analysis graph
reads the original:

```text
getUserMedia track ─┬─ original → AudioContext → ScriptProcessor → detection
                    └─ clone    → MediaStream  → MediaRecorder    (enabled=false to mute)
```

**Detection carries on through a mute.** That is the whole point: the user is
silencing the recording of a conversation, not asking the app to stop
identifying tunes. Muting the capture track instead would stop the tune list
dead.

This was chosen over the two obvious alternatives:

- **A `GainNode` into a `MediaStreamAudioDestinationNode`** would work, and
  would also allow a delay line for a future classifier — but it routes the
  recorded audio through the Web Audio graph, which is a different and
  historically flakier path through WebKit. Cloning needs no graph at all.
- **Stopping the recorder** removes the audio rather than silencing it, which
  compresses the timeline. Keeping the recorder running means the audio clock
  is unaffected and every tune offset after a mute still points at the right
  moment. Silence also costs almost nothing to encode.

Four rules, each mutation-verified:

1. **The recording keeps running while muted.** The timeline stays 1:1 with the
   evening.
2. **A microphone reacquired while muted comes back MUTED**, and so does a
   session resumed after a reload while a muted range was still open. The two
   errors are not symmetric: silently un-muting records something the user
   believes is private and cannot be undone, while staying muted loses audio
   the user can see is being lost — the bar shows the muted state and a running
   counter.
3. **A NEW session starts recording**, whatever the last one was doing. Not a
   contradiction of (2): a resumed session is visibly the same one, with the
   counter on screen, whereas a new session has nothing connecting it to a
   button pressed hours earlier.
4. **Mute reports failure rather than pretending.** On a browser with no
   `MediaStreamTrack.clone()` the control is not offered, and `recordingMuted`
   reads false — a bar claiming the room is not being recorded while it is
   would be the worst thing this control could do.

Muted stretches are stored in the manifest as `mutedRanges` and drawn as hatched
bands on the player's timeline, because seeking to a tune and getting
unexplained silence is indistinguishable from a bug. An open range is closed at
`end()`, or it would grey out everything after it for ever.

## Keeping only the audio around tunes

Optional, off by default (Settings → Session Recording → *Keep only the audio
around tunes*, `userSettings.sessionAudioTunesOnly`). A three-hour evening is
often an hour or more of talk between sets, and at 64 kbps every hour is ~29 MB.
With the option on, a stored segment is deleted during the evening once the
analysis has shown that nothing in it — or within 20 s either side of it —
sounded like a tune. `js/audioKeep.mjs` is the rule, pure and tested by
`test/audioKeep.test.mjs`.

Every rule is "could not tell means keep":

- **Evidence is the analysis, not the tune list.** A window counts as music
  when its raw best score is ≥ `MUSIC_EVIDENCE_MIN_SCORE` (0.3, against 0.45 to
  be listed), before rejections and corrections — "that was not tune X" still
  means a tune was playing. Uncalibrated against recorded speech; lower is the
  safe direction.
- **Only analysed audio can be judged.** A segment is deleted only when the
  analysed windows cover all of it. An analysis error, an index that is not
  loaded (every query answers `[]`), or a dead microphone reports nothing, so
  the audio recorded meanwhile is kept.
- **A segment is judged only once no later window can reach back into it**
  (`settledBefore`), so the tail of the segment before a tune survives as its
  lead-in. `end()` settles everything analysed; anything recorded after the
  last window is not covered and is kept.

Granularity is a whole segment, which is why `SEGMENT_SECONDS` went from 180 s
to 60 s with this change: at three minutes a break had to run about six before
anything was deleted. At one minute it needs about two, and is trimmed to the
nearest minute either side. Recordings made at 180 s still play — every reader
works from the manifest's own segment spans.

**The timeline is untouched.** `pruneSegments()` drops the segments from the
manifest first, then deletes the payloads (an interruption leaves orphans for
`reclaimOrphans()`), and leaves `totalSeconds` and `clockFloor` alone — so a
pruned break is a hole, never a shift, and later audio cannot take timestamps
detections already hold. Deleted segments are listed in `manifest.pruned`; the
player uses that to say "a break between tunes, not kept" instead of
"missing".

**This is the first thing that puts a hole INSIDE a track.** Until now a track
was continuous by construction, and three readers assumed it:

- `buildClip` stops at a manifest-level gap, rather than handing the element
  one file whose timeline jumps.
- Export is per **part** (`recordingParts()`, in `js/clipWindow.mjs`): one per
  contiguous run within a track. For an ordinary recording that is exactly one
  per track, as before.
- Dropbox whole-recording files are per part too. A whole track keeps its
  `[id-track-N]` identity, so nothing already uploaded is renamed; a part of a
  split track is `[id-track-<1000000 + first segment index>]` — still a number,
  which older builds' inventory check requires.

**Dropbox.** A segment uploaded before it was pruned is in the cloud and not
on the device, which `backupSession` treats as "audio absent from this device"
— a conflict. A segment matching a `pruned` record exactly is the explanation,
not a conflict; it is dropped from the cloud manifest and its file deleted
after the manifest is published. Anything else missing is still refused.

The evidence (`keepRanges`, `analysedRanges`) is persisted in the manifest:
with every segment append, in the prune write itself, and whenever music
extends it — so coverage on disk is never ahead of the music that covered it,
and a resumed session after a reload judges by the same evidence. It is
gathered whether or not the option is on, so switching it on mid-session also
clears breaks already recorded.

⚠️ Not yet tried on a device: the rule rests on the detector's scores during
real conversation, which have never been measured. The audio this records
with the option OFF is the corpus to calibrate it on.

## Privacy

Three hours of a pub records the conversations of everyone in it.

- Off by default, and a **REC chip in the session bar** wherever the user
  navigates — the bar exists precisely because a session outlives the page that
  started it. The chip shows the MUTED state too, with the elapsed muted time:
  that is the claim the user most needs to be able to check at a glance.
- **Local-only.** Nothing here is synced. `sync.js` never sees it, and the
  session record carries no "has audio" flag — on another device that would be a
  lie.
- **Not in backups.** `exportUserData` is untouched. A backup stays small, and a
  file people share does not carry three hours of a room.
- Deleted with the session it belongs to, from every delete path, because that
  is done in `store.deleteLiveSession()` rather than at the call sites.

## Complete exports and finalization

Playback can use an available prefix if a later segment is missing. Export and
whole-recording backup instead require every segment in the requested track;
missing, unreadable, or truncated payloads produce an error rather than a
shortened file. A new manifest carries `finalizedAt: null` until the recorder's
final write has drained. Recording again clears this marker before capture.
Dropbox waits for completion before publishing the optional whole-file copy;
legacy manifests without the field remain supported once their recorder closes.

Deleting local audio first removes its manifest. If that operation fails, the
error reaches the UI and no segment is removed. Once the manifest is gone,
failed payload deletions leave orphans that the normal sweep can reclaim.

## Known limitations

- **A web app stops running when the phone locks**, so recording pauses with
  detection. Settings says so. This is pre-existing for live sessions; the
  feature makes it acute.
- Turning the setting on mid-session takes effect at the next Resume.
- Muting is manual. There is no automatic gate on music vs speech — see above
  for why that was rejected rather than deferred.
- Whole-session export is one file per track. Remuxing several tracks into one
  file would need a muxer this repo does not have.
- **Not yet measured on a real device**: which container iOS records, whether
  `[init, ...midChunks]` plays standalone there, and whether an 86 MB
  `navigator.share` is accepted. The player degrades rather than breaks in each
  case, but these are the three things to check first.
