# FolkFriend for iPhone and iPad

## First build

The universal Capacitor 8 target in app/ios requires iOS 15 or later. The
development bundle ID is io.github.petrushy.folkfriend. From app/ with Node
22, Rust with wasm32-unknown-unknown, aarch64-apple-ios and
aarch64-apple-ios-sim, wasm-pack and Xcode installed, run
`npm ci`, `npm run build:ios` and `npm run open:ios`. Select a signing team
and a device in Xcode. Rebuild after changing shared assets. If Conda sets
LD, use a clean shell for Xcode. The iOS build uses dist-ios, hash routing
and bundled assets without service worker registration. Local res datasets
are excluded. The web build still publishes dist to Firebase. Keep
folkfriend-app-data separate and use separate web and iOS release pipelines.

The regular app records and listens natively, see Session Capture below. For a
standalone native test, pass `--stereo-test` as a Debug launch argument in Xcode. Press Record,
grant microphone access, lock the phone, then unlock and press Stop. Share
the temporary CAF before leaving the test. The probe requests built-in
stereo, 48 kHz and 24-bit linear PCM, checks the active route and reports
the actual rate. Keep orientation fixed during a take. This probe has no
session library or detection. It is a hardware check before integration.

**iPhone 16 device test, 30 December 2026.** The tester confirmed that
recording continued while the screen was locked. The exported 25.553 s CAF
contained 48 kHz, 24-bit stereo PCM. Left and right RMS were −15.47 and
−16.00 dBFS, with correlation 0.981. Peak was −0.67 dBFS. Both channels
were silent for the first 23.6 ms, with no silent runs after the first
24 ms. Lock and unlock times were unavailable, so this check cannot rule
out dropped frames without silence. Test spatial separation with a moving
source. Background detection and Lock Screen updates require
separate tests once integrated.

### Native recognition test

On the Home Screen, long-press FolkFriend Forked and choose **Live recording test**.
Alternatively, launch the Debug build with `--live-test`. The first run
downloads The Session index. The test reuses the validated cached copy while
available, including offline. This cache is separate from the web catalogue
and has no automatic update schedule. This is a separate device test with a single
AVAudioEngine tap, a stereo PCM file and a mono analysis window. The
first query runs after five seconds, then every five seconds on the latest
ten seconds of audio. The counter shows the end of the latest analyzed
window. Lock the phone for at least 30 seconds during a tune and unlock it
while still recording. Check that the counter advanced and the title is
correct, then stop and share the CAF. On iOS 16.2 or later, the debug test
starts a Live Activity when recording starts. The Lock Screen shows the
latest accepted title and elapsed time. It switches to Listening when no
title passes the filter, marks updates stale after 20 seconds and ends on
stop or audio interruption. The widget also supports Dynamic Island.
Recording works with Live Activities disabled.

For a microphone-free simulator check, launch the Debug build with
`--activity-test`. The app requests an activity and sends The Golden Keyboard
as a sample title. The iPhone 16 Pro simulator on iOS 18.5 launched the
extension and showed the sample title in the app. The actual Lock Screen
layout, background updates, iPad presentation and hardware behavior still
need verification.
The native engine is built by app/ios/build-detector.sh for arm64 devices
and Apple Silicon simulators.

The macOS Swift bridge and WebAssembly produced matching contours and top
three rankings on four overlapping windows of the iPhone CAF, using the
same The Session index. Both also identified The Golden Keyboard (ID 36)
in a five-second fixture window. The CAF had near-constant pitch, which
produced spurious high scores in both engines. The debug UI requires at
least 12 notes, three distinct pitches and a 0.6 score. This suppressed
all five test windows of the CAF and retained the fixture match. This
temporary display rule needs testing on varied music before adoption.
The full live confirmation policy remains pending.

### Recording and detection history

The live test keeps the original stereo CAF in the app's Application Support
directory. Each file has a same-name JSON history. Share the most recent pair
using **Share last recording and history**, also available after reopening
the test. Files are local to the app and excluded from device backups. The
test retains takes, so long sessions consume storage until deleted (below).
The separate stereo-only probe still uses temporary storage.

The history is an atomic snapshot, updated after each completed query and
again after stopping and draining the analysis queue. Each window has
startFrame, endFrame (exclusive), completedAt and, when accepted, tuneID,
settingID, title and score. Divide frame numbers by sampleRate for audio
offsets. Windows overlap and should be treated as observations, not tune
boundaries. Missing windows indicate analysis did not finish on schedule.
finalFrame is written only on completion. A partial checkpoint does not
guarantee that an interrupted CAF is playable. Each window also keeps its
contour and up to five candidates within 0.15 of the best score, before the
test screen's display rule. Every checkpoint rewrites the whole history, which
a multi-hour recorder should replace with an append.

A macOS Swift check used the detector and JSON writer on the iPhone CAF
and a musical fixture. The CAF produced five windows, all without a title,
and a final length of 1,226,544 frames. The fixture identified tune 36.
The iPhone build installed successfully. Offline launch, actual capture
and sharing still need hardware verification.

### Import into Past Sessions

In the regular app's debug build, **Sessions → Import recording** lists the
finished takes. **Add to Past Sessions** saves the tune list first, then a
stereo AAC copy of the audio. Importing the same take again adds only audio
that is missing, so edits to the session are kept. Importing never changes or
removes the CAF. Takes that were never finished are listed but cannot be added.
**Delete original** removes a CAF and its history, about 1 GB per hour, after
asking; the question says whether Past Sessions has the audio. A file changed
in the last 30 seconds is taken to be recording and is refused.

- The history goes through the web app's own bias, thresholds and clustering
  (app/src/services/nativeRecordings.js), so the 0.6 display rule does not
  apply. Flat contours are still rejected. Takes from before candidates were
  stored use the one match they have.
- The copy is ADTS AAC at 256 kbps, lower only where it would not fit the
  300 MB import limit (about 2.6 hours at 256 kbps, 5.2 at 128). Pieces of ADTS
  play on their own, so line marking and playback from Dropbox work. WAV would
  reach the limit after 17 minutes. Compare its sound with the CAF by ear.
- The page reads the copy over the Capacitor bridge in 8 MB ranges.

An iPhone 17 simulator on iOS 27.3 imported a 13 minute stereo CAF made from
three benchmark clips, with a history written by the native detector on macOS.
The import took 6 seconds, listed the three tunes and played each one from its
own position. A take recorded on a phone has not been imported yet. Stereo
separation after import, long takes and memory use on a device are untested.

### Session Capture in the regular app

Everything that listens uses one native engine
(app/ios/App/App/SessionCapture.swift). The web view's microphone is never
opened. The engine stays open while anyone holds it (nativeCapture.js):

- **listen**, the live view or a session: tunes are identified natively, it goes
  on while the phone is locked and the page is suspended or gone, and the tune
  is on the Lock Screen. A session only adds logging and recording to it.
- **monitor** and **record**, the Search page and practice follow: only while the
  app is on screen. The page gets the audio and analyses it in WebAssembly.

Imported files, line marking and name search are WebAssembly too.

A tap on the Lock Screen opens the live view (folkfriend://live, handled in
SceneDelegate.swift. The scheme is not registered, so web pages cannot use it).
A live view left open in the background closes the microphone after 30 minutes
without a recognised tune and reopens it when the app is. A session never does.


- **The page pulls, events are only a nudge.** Analysed windows are appended to
  windows.jsonl and closed audio pieces stay in Application Support/Captures
  until the page has stored them in IndexedDB. Only then are they deleted.
- **Detection rules stay in JavaScript.** Windows from the engine go through
  the same bias, clustering and rejection as in the browser. Only the Lock
  Screen title is decided natively (TuneConfirmer.swift).
- **The page hands over its loaded index**, all selected datasets and imports
  included, whenever that changes. The engine works offline from its own copy.
- **Audio is 48 kHz AAC in ADTS files of 60 s**, encoded in one run, so the
  pieces join without a gap. The rate in Settings is the whole recording's, both channels. The bit rate is
  constant: ADTS has no length, WebKit derives it from the byte rate, and with a
  varying rate a 40 s piece read as 35 s.
- **A stored recording can be made smaller** (Storage and backup, *Make
  smaller…*): `AACResampler.swift` encodes it again at a lower rate, piece for
  piece with the same number of frames and no shift, one encoder per continuous
  stretch. `shrinkRecording.js` makes all of it before `replaceWithSmaller()`
  switches the manifest over. A whole-recording copy in Dropbox `/recordings`
  gets a new file; the old one stays until "Delete Dropbox copy".
- **A killed app** loses at most the end of the audio that had not reached the
  disk. The next launch stores the interrupted piece and, under the existing
  30 minute rule, resumes the session.
- Lossless takes remain in the Live recording test only.

`--capture-file <path>` and `--capture-speed <n>` (Debug) feed a file to the
engine instead of the microphone.

Checked on an iPhone 17 simulator, iOS 27.3, with a file as input: index
handover, tune list, pause and resume, mute, closing, playback from the tune
list, and killing the app mid-session, which resumed by itself. The stored audio
was compared with the source and is continuous across all piece boundaries.
The Dynamic Island showed the running recording, and the live view without a
session. simctl screenshots can hide it, a screen video does not. Search
recording, monitoring and the live view link were run the same way. The tap itself
and the Lock Screen layout need a device. Page logic is covered by
app/test/iosCapture.test.mjs.

### Stability on the iPhone comes first (iPad is on hold)

The engine writes `Captures/capture-log.txt` on the phone: every opening and
loss of the microphone, every gap in the hardware's sample count, every time
iOS stopped the app, and every five minutes the audio heard against the time
passed, with battery and heat. It holds nothing that was heard. Read it with:

```sh
xcrun devicectl device copy from --device <UDID> --domain-type appDataContainer \
  --domain-identifier io.github.petrushy.folkfriend \
  --source "Library/Application Support/Captures/capture-log.txt" --destination .
```

- The audio engine's Objective-C exceptions are caught (`FFCatching`). One is
  raised when the hardware changes format while it is opened, and it ended the app.
- When the microphone is lost, the app asks iOS for extra time, so a call that is
  not answered does not suspend it. ⚠️ After a longer call with the phone locked,
  iOS decides whether the app may record again before it is opened.
- Coming to the front reopens a lost microphone at once.
- Waiting audio pieces are read once, not once for each piece released: storing
  three hours of them took 5.8 s of processor time, now 2.0 s.

Detection for the live view and sessions is native Rust. One 10 s window costs
36 ms on an M-series Mac (features 10, notes 1, search 26), so under 1 % of a
core at the 5 s step used in the background. Mixing and metering use Accelerate:
the plain loop cost 2 % of a core in a debug build. Out of sight the analysis
runs at low priority, on the efficient cores. Battery use is not yet measured.

First real evening (iPhone 16, 2026-12-30, the build before the log): 4 h 36 min,
6420 windows, 3.5 s of the time not heard, including 24 min locked. The app
restarted twice, for an unknown reason; no crash report. Two faults, both fixed:

- Sync broke and made a stored session look unsaved. See "A broken Firestore
  client is replaced" in docs/notes/sync.md.
- The page wrote too much. Every checkpoint rewrote all window matches and all
  stored sessions (3 MB on this phone), up to once a minute. The matches are now
  saved every 10 min and the session every 5 min, both soon after an edit; the
  journal has whatever is newer.

iOS also reported 1 GB written in 4.9 h that day. Most of it came before the
session, which began 22 min before the report ended, so the session was not the
main cause. What was is unknown. Look for a new report after the next long
session.

⚠️ **Deleted audio does not give space back to the phone.** WebKit's database
file does not shrink: 595 MB on this phone, of which 360 MB is free inside it and
reused by the next recordings. Making a recording smaller or deleting it
therefore makes room in FolkFriend only. Keeping the audio in files of its own
would fix it.

From the web app's PR 170 this app gets the quieter Search page, cheaper sync,
fewer saves and the second-window rule for a new tune. Its AudioWorklet and
lost-sound check are for the browser's microphone, which is not used here.

To check on the phone, then read the log: 1. a recorded session, locked for an
hour; 2. a call declined and a call answered while locked; 3. the live view and
the recording afterwards; 4. playing a recording while capturing.

Not checked on a device: the microphone through this engine, screen lock,
calls and other interruptions, Bluetooth routes, playing a recording while
capturing, long sessions, low storage, battery, and iPad.

## Product requirements

- Keep web feature parity, including offline use, tune identification, score
  follow, session editing, recovery, backups, playback and sharing.
- Record and identify continuously while locked or in the background. Keep
  a single native audio owner for the entire session, including foreground.
- Show the current confirmed tune on the Lock Screen. Update it when the
  tune changes and clear it on pause, interruption or loss of confidence.
- Preserve real stereo through recording, playback, clips and export. Show
  channel levels, clipping and the actual route. Label any mono fallback.

## Recording evidence and validation

The browser requests no echo cancellation or noise suppression, with optional
automatic gain and stereo. In the September 2026 iPhone export documented in
docs/notes/session-audio.md, 2 h 42 min of two-channel AAC had left RMS −26 dB and right −123 dB.
[WebKit issue 210231](https://bugs.webkit.org/show_bug.cgi?id=210231) describes
the mono capture limitation. Playback repair cannot restore spatial information.
The whole-session MP3 (app/src/js/sessionExport.mjs) keeps stereo for tracks
recorded in stereo.

Compare the same passage on each device in Safari, native stereo and
[measurement mode](https://developer.apple.com/documentation/avfaudio/avaudiosession/mode-swift.struct/measurement).
Measurement mode minimizes processing and uses the primary mic. Listen to
quiet attacks, swells, room sound and loud passages. Move a source from left
to right and check channel separation, clipping, duration and continuity
through screen lock. Test both orientations and external routes. Follow
[Apple's stereo guide](https://developer.apple.com/documentation/avfaudio/capturing-stereo-audio-from-built-in-microphones).

## Implementation sequence

1. **Capture.** Replace the test recorder with an AVAudioEngine input tap.
   Write stereo on a dedicated queue and feed a bounded mono ring buffer
   from the same frames. Keep disk, analysis and bridge work off the audio
   callback. Use actual sample counts as the session clock. Compare lossless
   storage with high bitrate AAC. At 48 kHz, stereo 24-bit PCM costs about
   1.04 GB/hour. Check free space and handle route changes, interruptions,
   media service resets and interrupted writes. Use the audio background
   mode only during active capture.
2. **Recognition.** Build the existing Rust FolkFriend engine as a native
   static library with a small Swift bridge. Load the selected index before
   starting, including aliases and user datasets. Reuse the web cadence,
   confidence, rejection and tune-change rules from liveAnalysis.js and
   liveCadence.mjs. Compare native results with WASM on identical windows.
   Persist timestamped detections while the web view is suspended. Reconcile
   on foreground without duplicate markers or a second microphone.
3. **Lock Screen.** Connect the existing WidgetKit extension and ActivityKit
   Live Activity to confirmed native detections in the regular app. Test
   iPhone and iPad separately. Handle the system activity lifetime and
   disabled activities without affecting capture. See
   [ActivityKit](https://developer.apple.com/documentation/activitykit).
4. **Integrity and parity.** Coordinate with recording-integrity before
   changing the session contract. Preserve committed audio boundaries,
   atomic checkpoints, single-writer protection, recovery and track IDs.
   Reconcile native files and the shared timeline from durable metadata.
   Test pause/resume, seeking, backup, stereo export, old mono sessions,
   offline launch, account login, Dropbox redirects, soundfonts and iPad
   layouts. Safari storage is separate from the app. Use explicit import
   for existing sessions.
5. **Device trials.** Run multi-hour sessions with known tune changes,
   interruptions, screen lock and low storage. Check marker drift against
   audio, dropped frames, recognition latency, stale titles and recovery.
   Compare web and native on the same phone at matched duration and settings
   using [Power Profiler](https://developer.apple.com/documentation/xcode/measuring-your-app-s-power-use-with-power-profiler).
   Screen-off operation should help, but ongoing analysis costs energy.
   Measure battery per hour, thermal state and detection latency. No savings
   have been measured. A slower cadence may help if recognition stays live.

The initial estimate was 1–2 weeks for a prototype and 6–10 weeks for a
hybrid release. That assumed foreground recognition. Allow roughly 3–5 more
weeks for native background recognition, Live Activity and device validation,
subject to the index and parity tests. A full SwiftUI rewrite would take
several months.

## Builds from CI

`.github/workflows/ios.yml` runs on every pull request and push that touches
`app/` or `rust/`. It compiles the Release app for the iPhone, then installs the
Debug app in a simulator and runs `app/ios/test/page-test.js` in it. That test
runs inside the app's own page, so the web view, the Swift recorder and the
detector are the real ones; the microphone is a file. Screenshots and logs are
the run's `simulator` artifact. Locally, after `npm run build:ios`:
`bash ios/test/run-simulator.sh`.

From master, the same build goes to TestFlight once this is set up:

1. The app exists in App Store Connect, with the bundle ID
   `io.github.petrushy.folkfriend`. TestFlight needs the paid Apple Developer
   Program.
2. App Store Connect → Users and Access → Integrations: a team key with the role
   **Admin**. Apple lets no lower role sign with its cloud certificate.
3. In GitHub, Settings → Environments: `testflight`, limited to the branch
   `master`, with the secrets `APP_STORE_CONNECT_KEY` (the whole .p8 file),
   `APP_STORE_CONNECT_KEY_ID` and `APP_STORE_CONNECT_ISSUER_ID`.
4. Settings → Secrets and variables → Actions → Variables: `APPLE_TEAM_ID`.
   Until it exists, the TestFlight job is skipped.

- The key must be in the environment, not among the repository's secrets: any
  branch's workflow can read those.
- The app is archived unsigned and signed as it is exported, so no certificate
  is stored and none is made for each run.
- The builds are for internal testers only. See Distribution before others.
- `Info.plist` says that the app uses no encryption beyond what Apple exempts
  (HTTPS), or every build would wait for that question to be answered.
- `PrivacyInfo.xcprivacy` names the system calls Apple wants explained. A new use
  of file dates, free disk space, uptime or UserDefaults in Swift belongs there.

The iPhone app is called **FolkFriend Forked**, in App Store Connect too, because
it is not Tom Wyllie's original. The bundle ID keeps `folkfriend`: users do not
see it, and another ID would be another app, without the recordings.

What a simulator cannot show: the microphone, the screen lock, calls, silent
mode, Bluetooth and battery.

## Signing in

Google refuses sign-in inside an app's web view, and a popup cannot return to
the app. `WebLoginPlugin.swift` therefore shows the page with
`ASWebAuthenticationSession`, and listening continues underneath.
`services/iosLogin.js` hands it to the store and to `dropbox.js`;
`services/webLogin.mjs` is the OAuth part (PKCE, no secret).

- **Google.** The code is traded for an ID token, which Firebase accepts.
  The client ID in `iosLogin.js` is that of the iOS app "FolkFriend iOS" in the
  Firebase project, registered for `io.github.petrushy.folkfriend`.
- **Firebase Auth** is opened with `initializeAuth` in the iOS build only.
- **Dropbox** returns to `db-<app key>://2/token`. Dropbox accepts that for
  this app key without registration in its console (checked December 2026;
  other unregistered addresses are refused).

Checked on an iPhone: Google sign-in, and favourites and sessions syncing. Not
yet checked: a complete Dropbox login, staying signed in after a restart, and
signing in while listening.

## Distribution

Keep the Swift and shared sources together under GPLv3. Rust specifies
GPL-3.0-only and Capacitor is MIT. Tag exact releases with build scripts,
dependency locks, notices and corresponding source. Before public TestFlight
or App Store distribution, review [GPL sections 6 and 10](https://www.gnu.org/licenses/gpl-3.0.en.html)
against [Apple's terms](https://www.apple.com/legal/internet-services/itunes/dev/stdeula/).
Check rights holders before any alternative license. Obtain permission for
[Norbeck](https://www.norbeck.nu/abc/AboutTunes.asp) redistribution and
commercial use as applicable. Preserve notices and tune IDs. Check The
Session, Folkwiki and FluidR3 sample rights separately. Review both bundled
and remotely fetched content. Resolve these issues before public release.
