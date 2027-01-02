# iPhone app

Moved unchanged from CLAUDE.md. "Above", "below" and "Recent changes" refer to
that file as it was; a section named here may now be in a sibling file.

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
- **The title on the Lock Screen is chosen in Swift** (`TuneConfirmer.swift`), since
  the page may be asleep. A rule in `liveAnalysis._matchFrom` that changes which
  tune wins needs its counterpart there. The preferred source has one: the page
  sends the ids of that source's tunes (`syncPreferred`).
- CI builds the app and tries it in a simulator (`.github/workflows/ios.yml`,
  "Builds from CI" in `docs/ios-plan.md`).
- The install page is hidden there (`installPrompt.js`, `native`).
- A mute is also shown on the Lock Screen and written to the engine's log.
- Google and Dropbox sign in through the system's login page
  (`services/iosLogin.js`), never a popup.

### Icon and App Store screenshots (January 2027)

- The icon is Tom Wyllie's two notes above a blue band with "FORK" (Petrus's choice),
  drawn in `resources/ios-app-icon.svg`. It is for test builds: Apple's rule
  4.1(c) asks for the original developer's approval of a name or icon that is
  theirs, so a public release waits for Tom's. The launch screen shows the same.
- The icon PNG must be 1024 x 1024 without an alpha channel, or Apple refuses it.
- `bash ios/store/screenshots.sh` takes the App Store screenshots in simulators.
  `ios/store/screens.js` fills an empty app with traditional tunes and prints
  `SHOT <name>` when each screen is ready.
