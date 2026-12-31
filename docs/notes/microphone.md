# Microphone capture

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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
