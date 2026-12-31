# Session audio: history and lessons

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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
