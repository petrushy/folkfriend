import micService from './mic.js';
import ffBackend from './backend.js';
import geoService from './geo.js';
import store from './store.js';
import sessionRecorder from './sessionRecorder.js';
import {
    normaliseQueryResults, buildLiveDetections, canReleaseLiveTitle, SESSION_ANALYSIS_DEFAULTS, windowMatchesFromTunes,
} from '@/js/sessionAnalysis.js';
import { biasResultsTowardPrevious, biasResultsTowardSource } from '@/js/biasResults.mjs';
import { detectionFreshness } from '@/js/detectionFreshness.mjs';
import { MUSIC_EVIDENCE_MIN_SCORE } from '@/js/audioKeep.mjs';
import { beginCapture, captureVerdict, captureEndMessage, MAX_CAPTURE_SECONDS } from '@/js/tuneCapture.mjs';
import {
    firstQueryDelaySeconds, updateLatencyEstimate, effectiveStepSeconds,
    isPartialWindow, partialWindowUsable, confirmSpanSeconds,
} from '@/js/liveCadence.mjs';
import { windowPosition } from '@/js/scorePosition.mjs';
import eventBus from '@/eventBus.js';

// How long a tune the user has rejected stays suppressed. Without a cooldown
// the button is useless: the same seconds of audio are still in the ring buffer
// and still match, so the rejected tune reappears on the very next cycle. It is
// deliberately not permanent — a tune genuinely played later in the evening must
// still be findable — and not refreshed on each suppressed match either, so the
// rule stays "two minutes", which is something a user can predict.
const REJECT_COOLDOWN_SECONDS = 120;

// The record button's level display: silence to a loud tune, in dBFS RMS.
// Same span the volume meter uses for its LEDs (js/volumeMeter.mjs), so the
// two agree. Inlined because test harnesses load this file with fixed imports.
const CAPTURE_LEVEL_FLOOR_DB = -65;
const CAPTURE_LEVEL_CEIL_DB = -5;

// How long an edit or a still-playing tune waits before the session is written
// again. Long enough that a burst of corrections costs one write, short enough
// that closing the tab loses at most a few seconds of the list.
const CHECKPOINT_DEBOUNCE_MS = 10_000;

// However often updates arrive, a checkpoint lands at least this often. A pure
// debounce is reset by every update, and the analysis loop produces one every
// few seconds all evening — so the "debounced" save would never actually fire
// during exactly the long unbroken session it exists for.
const CHECKPOINT_MAX_WAIT_MS = 60_000;

// How often the raw window matches are saved when the native recorder keeps a
// journal of its own. They grow all evening, to several MB, and rewriting them
// every minute made iOS report the app for writing 1 GB in five hours.
// Whatever is newer than the last save is read back from the journal.
const MATCHES_SAVE_MS = 10 * 60_000;

// How often a session that is only going on is saved when the native recorder
// keeps a journal. Each save rewrites every stored session (3 MB on the first
// phone measured), and the journal has whatever is newer. Well inside
// AUTO_RESUME_WINDOW_MS. An edit is not in the journal and is still saved
// after CHECKPOINT_DEBOUNCE_MS.
const NATIVE_SAVE_MS = 5 * 60_000;

// The least time between saves caused by the tune changing.
const MIN_TUNE_SAVE_GAP_MS = 15_000;

// How recently a paused session must have been active for the one-tap "Follow
// session" entry point to CONTINUE it rather than start a new one.
//
// A session stays open until a new one is started, so without this the open
// session on Wednesday is still Tuesday's — and Follow would append Wednesday's
// tunes to a record named after Tuesday, with Tuesday's place. Six hours covers
// stepping outside, a set break, or the pub moving to the back room; it does
// not cover coming back the following week, which is the case this app is for.
const RESUME_WINDOW_MS = 6 * 60 * 60 * 1000;

// How recently a session must have been CAPTURING for the app to pick it back
// up by itself after a reload. iOS discards a sleeping web app, so a phone
// left locked mid-session comes back as a fresh page; within this window that
// is the same evening carrying on, and making the user find Session Tools and
// tap Resume loses every tune played until they notice. Beyond it, a session
// coming back on its own would be a surprise, so it stays paused. Checkpoints
// land at least every CHECKPOINT_MAX_WAIT_MS (NATIVE_SAVE_MS in the iOS app),
// so lastActiveAt is fresh.
const AUTO_RESUME_WINDOW_MS = 30 * 60 * 1000;

// How much the live view's own tune list remembers. It is a display, not a
// log: it only has to cover the tune being played and a little before it, and
// pruning keeps re-clustering cheap through an evening of listening.
const LIVE_HISTORY_SECONDS = 30 * 60;

// The options the listener uses when the live view starts it with no session
// to take them from — the same defaults Session Tools starts a capture with.
function defaultLiveOptions(windowSeconds = 10, stepSeconds = 5) {
    return {
        ...SESSION_ANALYSIS_DEFAULTS,
        windowSeconds,
        stepSeconds,
        mergeGapSeconds: windowSeconds,
    };
}

// Two layers share one microphone and one analysis loop:
//
//   LISTENING  isListening — the microphone is open and every window is
//              transcribed and searched. Wanted by the live view (follow
//              score) and by a session capture; runs while EITHER wants it.
//              Feeds the live view's own short-lived list (liveDetections).
//   CAPTURE    isRunning — the open session is logging: windows are also
//              appended to the session's matches, saved, geo-tagged and,
//              if the switch is on, recorded. Pause stops only this.
//
// They are independent on purpose. The live view never creates or resumes
// a session, and pausing a capture leaves the live view following the music.
// `isRunning` keeps its old name and meaning ("the session is capturing")
// because the session bar, the recorder and Session Tools all read it.
class LiveAnalysisService {
    constructor() {
        this.isRunning = false;
        // Set in the iOS app only. See useNative().
        this.native = null;
        // The listener. See the comment above the class.
        this.isListening = false;
        this._liveViewActive = false;
        // Listening time, for the live view and the detection LED. Separate
        // from elapsedSeconds, which is the SESSION's listening time and stops
        // while a capture is paused.
        this.listenSeconds = 0;
        this._liveMatches = [];
        this.liveDetections = [];
        this._liveHeardTuneId = null;
        this._listenStartPromise = null;
        this._listenStopPromise = null;
        // Bumped whenever a capture starts or stops. A window read while
        // capturing whose result lands after a Pause (or a Finish and a new
        // session) must not reach the session — the loop itself keeps running
        // for the live view, so the loop generation cannot be what decides.
        this._captureGeneration = 0;
        // Set by a restore: whether the page died while this session was
        // capturing (see restoreOnLaunch). Only ever read straight after one.
        this._diedCapturing = false;
        this._restorePromise = null;
        this.isPaused = false;
        this.detections = [];   // raw clustered detections from clusterDetections()
        this.elapsedSeconds = 0;
        this.options = null;
        this._windowMatches = [];
        // The tune the analysis heard most recently: the tail of the
        // clustered matches BEFORE a new tune is held back for confirmation,
        // so it can be ahead of this.detections. Each window is biased toward
        // it — see buildLiveDetections. Set by _recluster(), and only read
        // while there are matches, so a reset cannot leave it stale.
        this._heardTuneId = null;
        // The latest window's transcribed contour and when it ended, for the
        // follow view's auto-centre (js/scorePosition.mjs), which aligns it
        // against the setting on screen. Display-only and never persisted: it
        // is about the last few seconds, and goes stale within a minute.
        this.scorePosition = null;
        // The step the loop is actually using, once it knows (null until the
        // first analysis has been timed). Shorter than the configured step on
        // a fast device; see _recluster().
        this._liveStepSeconds = null;
        this._cancelSleep = null;
        this._timerInterval = null;
        this._sampleRate = 48000;
        // Promise that resolves when an in-flight stop() completes. start() awaits
        // this so a quick stop→start cycle cannot create overlapping AudioContexts.
        this._stopPromise = null;
        // Last tuneId written to the sightings log — see _recordSighting().
        this._lastSightingTuneId = null;
        // tuneId (as a string) -> wall-clock ms at which the user rejected it.
        // Wall clock rather than a listening clock: a rejection made in the
        // live view must lapse whether or not a session is counting time.
        this._rejectedTunes = new Map();

        // Non-null while a session is open — i.e. resumable, whether currently
        // running or stopped-but-not-cleared. The single source of truth for
        // whether start() means "begin fresh" or "resume", and for whether the
        // UI should offer Resume/Clear. See start()/stop()/clear().
        this.sessionId = null;
        this.sessionName = '';
        this.customName = false;
        this.placeName = '';
        this._sessionStartedAt = null;
        // First location fix obtained during the session, reused by
        // _persistSession() so a session records where it happened without a
        // second fix per save. Stays null when geoTagDetections is off — see
        // _recordSighting().
        this._sessionFix = null;
        // Edge-tracker for saving the session to IndexedDB, deliberately
        // SEPARATE from _lastSightingTuneId: _recordSighting() returns early
        // when geoTagDetections is off, but session history must be saved
        // regardless of that setting. See _maybeSaveSessionSnapshot().
        this._lastSavedTuneId = null;

        // Whether the microphone is actually delivering audio right now.
        // ensureMicHealthy() returns false when a capture has died and could
        // not be reacquired, and the loop must not go on analysing the stale
        // seconds still sitting in the ring buffer — a session that silently
        // stops hearing anything while claiming to listen is the exact failure
        // this whole health-check path exists to end. See _runLoop().
        this.micHealthy = true;
        this.micIssue = '';

        // 'idle' | 'saving' | 'saved' | 'error', plus the last failure. A save
        // that fails has to be visible: the session lives in memory until it is
        // written, so a silent failure is the one way an evening can still be
        // lost. See _persistSession().
        this.saveState = 'idle';
        this.saveError = null;
        // Serialises reconciliation of the recorder against the setting, so a
        // rapid ON→OFF cannot finish with recording on. See
        // _syncRecorderToSetting().
        this._recorderSync = Promise.resolve();
        // "Record this tune": a recording that is on for one tune only and
        // ends itself when that tune is over — see js/tuneCapture.mjs. Null
        // when none is running. While set it is a second reason to record,
        // beside recordSessionAudio, and nothing else: every start and stop
        // still goes through _reconcileRecorder(), so a capture cannot
        // disagree with the session page's switch about what is happening.
        this.tuneCapture = null;
        // Serialises session writes. Two saves racing (a checkpoint and a
        // finish, say) can otherwise land out of order and leave the older
        // snapshot as the stored one.
        this._saveChain = Promise.resolve();
        // Set once the session has a record on disk. Until then an empty tune
        // list means "nothing recognised yet" and is not worth storing; after
        // it, an empty list is a real edit (the user removed the last row) and
        // MUST be written, or the removal silently un-happens on reload.
        this._hasPersisted = false;
        this._checkpointTimer = null;
        // Latest time a checkpoint actually reached storage, so a stream of
        // updates cannot postpone one indefinitely — see _scheduleCheckpoint().
        this._lastCheckpointAt = 0;
        // Wall-clock time of the last save, i.e. the last time this session was
        // actually doing anything. elapsedSeconds cannot answer that — it is
        // listening time, and stops while paused.
        this._lastActiveAt = 0;

        // Bumped by every lifecycle transition (start, stop, finish, abandon).
        // The analysis loop captures it and re-checks after every await: a
        // transcription in flight when the user pauses resolves into a loop
        // that no longer owns the microphone, and without this it sees
        // isRunning true again after a quick Resume, appends its stale result
        // and carries on running ALONGSIDE the new loop.
        this._generation = 0;

        // mic.js knows capture has died before the next analysis cycle asks,
        // so adopt its verdict directly rather than waiting up to a full step
        // to notice. This keeps micHealthy the SINGLE source of truth — the UI
        // reads the service, never the microphone, so the two cannot disagree.
        eventBus.$on('micLost', ({ reason } = {}) => {
            if (!this.isListening) return;
            this.micHealthy = false;
            this.micIssue = reason || '';
            eventBus.$emit('liveAnalysisMicState', { healthy: false, reason: this.micIssue });
        });
        eventBus.$on('micRecovered', () => {
            if (!this.isListening) return;
            this.micHealthy = true;
            this.micIssue = '';
            eventBus.$emit('liveAnalysisMicState', { healthy: true, reason: '' });
        });
        // Another device removed tunes from (or renamed) the session this one
        // is capturing. See _applyRemoteEdits.
        eventBus.$on('liveSessionsRemoteMerged', ids => {
            if (this.sessionId && (ids || []).includes(String(this.sessionId))) {
                this._applyRemoteEdits().catch(e => console.warn('Could not apply edits from another device:', e && e.message));
            }
        });
    }

    // The tune list here is rebuilt from this device's own window matches on
    // every save, so an edit made on another device is lost unless it is
    // applied to THEM — the next checkpoint would otherwise push the old list
    // with a newer stamp, and it would win everywhere (November 2026: tunes
    // removed on the iPhone came back from the recording iPad). Removals are
    // read from the stored record's markers (store.js, "Tunes removed from a
    // session on another device"), never inferred from what the other list
    // lacks: that list predates the tunes heard here since.
    async _applyRemoteEdits() {
        const sessionId = this.sessionId;
        const record = (await store.getLiveSessionsStrict()).find(s => s.id === sessionId);
        if (!record || this.sessionId !== sessionId) return;
        let changed = this._dropRemoved(record.removedTunes);
        if (record.customName && record.name && record.name !== this.sessionName) {
            this.sessionName = record.name;
            this.customName = true;
            changed = true;
        }
        if (changed) eventBus.$emit('liveAnalysisUpdate', this.detections);
    }

    // Drops every detection a removal marker names, by its window matches so a
    // re-cluster cannot bring it back. Returns whether anything went.
    _dropRemoved(removals) {
        if (!Array.isArray(removals) || !removals.length) return false;
        let dropped = false;
        // Each removal re-clusters, which renumbers the rows: look again.
        for (let guard = 0; guard < 500; guard++) {
            const target = this.detections.find(d => removals.some(r => this._removedByTombstone(d, r)));
            if (!target) break;
            const before = this.detections.length;
            this.removeDetection(target.id);
            dropped = true;
            // Nothing went (its matches are not this tune's id): stop rather than spin.
            if (this.detections.length >= before) break;
        }
        return dropped;
    }

    // Same rule as store.js tuneMatchesRemoval (inlined: this file's test
    // harnesses load it with a fixed import list). Keep the two in step.
    _removedByTombstone(tune, removal) {
        if (!tune || !removal || tune.tuneId == null || String(tune.tuneId) !== String(removal.tuneId)) return false;
        const start = Number(tune.startSeconds) || 0;
        const end = Number.isFinite(Number(tune.endSeconds)) ? Number(tune.endSeconds) : start;
        return start <= Number(removal.endSeconds) && end >= Number(removal.startSeconds);
    }

    // ---- the iOS app's own recorder ----------------------------------------
    //
    // With one (services/nativeCapture.js), the microphone and the recognition
    // are native and carry on while this page is suspended. _runLoop is then
    // not used: windows are read in batches, one at a time while the app is in
    // use and an hour's worth after the phone has been in a pocket, and go
    // through the same rules on their own times.
    useNative(native) {
        this.native = native;
        // The n-th window of the session is the last one in _windowMatches'
        // history. Saved with them, so a reload reads on from exactly there.
        this._nativeCursor = 0;
        this._nativeSeq = 0;
        this._clearedAtMs = 0;
        this._unreported = [];
        this._matchesSaved = null;
        this._matchesEditedAt = -Infinity;
        native.on('windows', () => { if (this.isListening) this._readNative(); });
        native.on('status', status => {
            if (!this.isListening || !status.running || !status.problem === this.micHealthy) return;
            this.micHealthy = !status.problem;
            this.micIssue = status.problem || '';
            eventBus.$emit('liveAnalysisMicState', { healthy: this.micHealthy, reason: this.micIssue });
            // Back in view, or the microphone is: there may be windows waiting.
            this._readNative();
        });
    }

    _readNative() {
        this._nativeReadAgain = true;
        if (!this._nativeRead) {
            this._nativeRead = (async () => {
                while (this._nativeReadAgain) {
                    this._nativeReadAgain = false;
                    const windows = await this.native.windows(this._nativeSeq);
                    if (!windows.length) continue;
                    this._nativeSeq = windows[windows.length - 1].seq;
                    await this._acceptNative(windows);
                }
            })().catch(e => console.warn('Could not read what was heard:', e && e.message))
                .finally(() => { this._nativeRead = null; });
        }
        return this._nativeRead;
    }

    async _acceptNative(windows) {
        const responses = windows.map(w => ({
            contour: w.contour,
            error: w.contour ? null : 'nothing transcribed',
            results: w.results.map(r => ({
                setting_id: r.settingID, display_name: r.title, score: r.score, setting: { tune_id: r.tuneID },
            })),
        }));
        try {
            const extras = await ffBackend.attachTuneData(responses.flatMap(r => r.results));
            for (const response of responses) response.results = extras.splice(0, response.results.length);
        } catch (e) {
            console.warn('Could not look up tune sources:', e && e.message);
        }

        const options = this.options;
        if (!options) return;
        let live = false;
        let session = false;
        windows.forEach((w, i) => {
            const response = responses[i];
            let mine = !!w.sessionID && w.sessionID === this.sessionId;
            if (mine && w.n) {
                // Read from disk already, when the session was restored.
                if (w.n <= this._nativeCursor) mine = false;
                else this._nativeCursor = w.n;
            }
            if (mine && w.atMs <= this._clearedAtMs) mine = false;
            if (mine) {
                this.elapsedSeconds = Math.max(this.elapsedSeconds, Math.ceil(w.sessionSeconds));
                this._lastActiveAt = Math.max(this._lastActiveAt, w.atMs);
                const report = [w.audioSeconds ?? null, response, { ...options, windowSeconds: w.windowSeconds }, true];
                if (sessionRecorder.isActive) this._reportAnalysedWindow(...report);
                else this._unreported.push(report);
            }
            this._liveStepSeconds = w.stepSeconds;
            const usable = !isPartialWindow(w.windowSeconds, 1, options.windowSeconds) ||
                partialWindowUsable(response, options.minContourLength);
            const heard = !response.error && usable && this._matchFrom(response, response.results, w.atMs, options);
            if (!heard) return;
            // The next window is biased toward this one, before any clustering.
            if (this.isListening) {
                this._hearLive(heard, w.seconds);
                this._liveHeardTuneId = heard.tuneId;
                live = true;
            }
            if (mine) {
                this._windowMatches.push({ ...heard, startSeconds: w.sessionSeconds, audioSeconds: w.audioSeconds ?? null });
                this._heardTuneId = heard.tuneId;
                session = true;
            }
        });

        const last = windows[windows.length - 1];
        if (this.isListening) this._publishScorePosition(last.contour, last.atMs, last.windowSeconds);
        if (live) this._reclusterLive();
        if (session) this._sessionHeard();
        if (live) eventBus.$emit('liveViewUpdate', this.liveDetections);
        if (this.isRunning) {
            this._checkTuneCapture();
            this._syncRecorderToSetting();
        }
    }

    // Everything the native side still holds that this page has not seen to:
    // called once at launch, after the unfinished session has been restored.
    async _settleNative() {
        const native = this.native;
        // Reads throw rather than answer "none": what is not in this list is deleted.
        const sessions = new Set((await store.getLiveSessionsStrict()).map(s => String(s.id)));
        if (native.running && !this.isListening && !this._listenStartPromise) await native.stop();
        for (const id of await native.storedSessions()) {
            if (id === this.sessionId || id === native.sessionId) continue;
            if (!sessions.has(id)) {
                await native.forget(id, { audio: true });
                continue;
            }
            await sessionRecorder.recoverNative(id)
                .then(() => native.forget(id))
                .catch(e => console.warn('Could not recover recorded audio:', e && e.message));
        }
    }

    // True when a session exists but the microphone is released — the state
    // Pause leaves behind, and the one a reloaded app restores into.
    get isPausedSession() {
        return !!this.sessionId && !this.isRunning;
    }

    // `plannedSession`: a record planned ahead (store.createPlannedSession).
    // The capture goes INTO it — same id, name and plan — rather than into a
    // new record beside it. Refused while another session is open, since
    // that one would otherwise silently become the planned one.
    async start(windowSeconds, stepSeconds, { plannedSession = null } = {}) {
        if (this._sessionTransition) await this._sessionTransition;
        if (this._startPromise) return this._startPromise;
        if (plannedSession && this.sessionId && this.sessionId !== plannedSession.id) {
            throw new Error('Close the current session first, then start this one.');
        }
        this._startPromise = this._startCapture(windowSeconds, stepSeconds, plannedSession);
        try { return await this._startPromise; }
        finally { this._startPromise = null; }
    }

    // Reopens a CLOSED session (or any stored one) and captures into it: the
    // tunes it has stay, new ones append, its plan goes on being crossed off.
    // Its own window matches went with Close, so they are rebuilt from the
    // stored list (windowMatchesFromTunes), and the listening clock carries
    // on from where it stopped so new rows come after the old ones.
    async continueSession(record, windowSeconds, stepSeconds) {
        if (this._sessionTransition) await this._sessionTransition;
        if (!record || !record.id) throw new Error('No session to continue.');
        if (this.sessionId && this.sessionId !== record.id) {
            throw new Error('Close the current session first, then continue this one.');
        }
        if (!this.sessionId) {
            const options = defaultLiveOptions(windowSeconds, stepSeconds);
            const tunes = Array.isArray(record.tunes) ? record.tunes : [];
            const lastEnd = tunes.reduce((m, t) => Math.max(m, Number(t.endSeconds) || 0), 0);
            this._resetSessionState();
            this.sessionId = record.id;
            this.sessionName = record.customName ? (record.name || '') : '';
            this.customName = !!record.customName && !!this.sessionName;
            this.placeName = record.placeName || '';
            this._sessionStartedAt = record.planned ? Date.now() : (record.startedAt || Date.now());
            this._lastActiveAt = Date.now();
            this.elapsedSeconds = Math.max(Number(record.listenedSeconds) || 0, lastEnd);
            this.options = options;
            this._windowMatches = windowMatchesFromTunes(tunes, options);
            if (typeof record.lat === 'number' && typeof record.lon === 'number') {
                this._sessionFix = { lat: record.lat, lon: record.lon, accuracy: record.accuracy ?? null };
            }
            this._lastSavedTuneId = tunes.length ? tunes[tunes.length - 1].tuneId : null;
            this._hasPersisted = true;
            this.isPaused = true;
            this._recluster();
        }
        return this.start(windowSeconds, stepSeconds);
    }

    async _startCapture(windowSeconds, stepSeconds, plannedSession = null) {
        if (this._stopPromise) await this._stopPromise;
        if (this.isRunning) return;

        const options = defaultLiveOptions(windowSeconds, stepSeconds);
        // A listener already running for the live view keeps its options: the
        // loop is analysing with them, and clustering must agree.
        if (!this.isListening || !this.options) this.options = options;

        if (!this.sessionId) {
            // Fresh session — no open session to resume. Reset everything and
            // start a new session record; see _persistSession()/clear().
            this.detections = [];
            this._windowMatches = [];
            this.elapsedSeconds = 0;
            this._lastSightingTuneId = null;
            this._lastSavedTuneId = null;
            this._rejectedTunes.clear();
            this._sessionFix = null;
            this._hasPersisted = false;
            this.saveState = 'idle';
            this.saveError = null;
            this.sessionId = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            this._sessionStartedAt = Date.now();
            this._lastActiveAt = Date.now();
            if (plannedSession && plannedSession.id) {
                // The planned record already exists: adopt it. Its startedAt
                // was the planned time; the session starts now.
                this.sessionId = plannedSession.id;
                this.sessionName = plannedSession.customName ? (plannedSession.name || '') : '';
                this.customName = !!plannedSession.customName && !!this.sessionName;
                this.placeName = plannedSession.placeName || '';
                this._hasPersisted = true;
            }
        }
        // else: resuming — detections, _windowMatches, elapsedSeconds and the
        // rest are left exactly as stop() left them, so the list keeps
        // appending instead of restarting. See clear() for the only way to end
        // a session and force the next start() down the fresh-session branch.

        this.isRunning = true;
        this.isPaused = false;
        // Windows from before this moment belong to nobody's session.
        this._captureGeneration++;

        // Warms one location fix for the whole session. Not awaited: the
        // session must start on the microphone, never on the radio. By the time
        // the first tune is recognised (a window later, at least) the fix is
        // normally already there.
        geoService.beginSession();
        if (store.userSettings.geoTagDetections && !this._sessionFix) {
            const sessionId = this.sessionId;
            geoService.getFix().then(fix => {
                if (this.sessionId !== sessionId || !store.userSettings.geoTagDetections || !fix) return;
                this._sessionFix = fix;
                this._scheduleCheckpoint();
            }).catch(e => console.warn('Could not locate session:', e && e.message));
        }
        this._persistSession();

        try {
            await this._ensureListening(this.options);
            if (this.native && this.isRunning) {
                await this.native.beginSession(this.sessionId, this.elapsedSeconds);
                this.elapsedSeconds = Math.floor(this.native.sessionSeconds ?? this.elapsedSeconds);
                this._readNative();
            }
        } catch (e) {
            this.isRunning = false;
            if (this.native) await this._maybeStopListening();
            // The session itself survives a microphone that would not open —
            // resuming is exactly what the user will try next, and throwing
            // away their tune list for a failed getUserMedia would be the
            // worst possible answer to it.
            this.micHealthy = false;
            eventBus.$emit('liveAnalysisMicState', { healthy: false });
            throw e;
        }

        if (!this.isRunning) return;

        // Every view showing the capture must hear that it started, whichever
        // of them started it — the session bar's Resume and the Session
        // Capture card's are both on screen at once.
        eventBus.$emit('liveAnalysisStarted');

        // Opened after the microphone, because the recorder attaches to that
        // stream, and never awaited for anything the session depends on:
        // recording is the expendable half. A browser that cannot encode, or a
        // disk with no room, must still let the user log their tunes.
        await this._syncRecorderToSetting({ resuming: true });
    }

    // Opens the microphone and starts the analysis loop, unless it is already
    // running. Shared by a capture and the live view; whichever asks first
    // opens it, and it stays open while either wants it (_maybeStopListening).
    _ensureListening(options) {
        if (this.isListening) return Promise.resolve();
        if (this._listenStartPromise) return this._listenStartPromise;
        this._listenStartPromise = (async () => {
            if (this._listenStopPromise) await this._listenStopPromise;
            this.isListening = true;
            this.micHealthy = true;
            this.listenSeconds = 0;
            this._liveMatches = [];
            this.liveDetections = [];
            this._liveHeardTuneId = null;
            try {
                if (this.native) await this.native.start(options);
                else await micService.startContinuous(options.windowSeconds);
            } catch (e) {
                this.isListening = false;
                throw e;
            }
            // Released again while the microphone was opening.
            if (!this.isListening) return;
            this._sampleRate = micService.audioCtx ? micService.audioCtx.sampleRate : 48000;
            this._startTimer();

            const generation = ++this._generation;
            if (this.native) {
                this._nativeSeq = 0;
                this.micHealthy = !this.native.problem;
                this._liveStepSeconds = null;
                this._readNative();
                return;
            }
            // Fire-and-forget: loop runs independently of any Vue component
            this._runLoop(options, false, generation).catch(e => {
                console.error('Live analysis loop error:', e);
                if (generation !== this._generation) return;
                this._liveViewActive = false;
                if (this.isRunning) this.stop();
                else this._stopListening();
            });
        })().finally(() => { this._listenStartPromise = null; });
        return this._listenStartPromise;
    }

    // Releases the microphone once nothing wants it any more.
    _maybeStopListening() {
        if (this.isRunning || this._liveViewActive) return Promise.resolve();
        return this._stopListening();
    }

    _stopListening() {
        if (!this.isListening) return this._listenStopPromise || Promise.resolve();
        this.isListening = false;
        // Ends the run: any transcription still in flight resolves into a loop
        // that no longer owns the microphone and must not touch anything.
        this._generation++;
        if (this._cancelSleep) { this._cancelSleep(); this._cancelSleep = null; }
        this._stopTimer();
        this.scorePosition = null;
        this._liveMatches = [];
        this.liveDetections = [];
        this._liveHeardTuneId = null;
        this._listenStopPromise = (async () => {
            try {
                if (this.native) await this.native.stop();
                else await micService.stopContinuous();
            } finally {
                this._listenStopPromise = null;
                eventBus.$emit('liveListeningStopped');
            }
        })();
        return this._listenStopPromise;
    }

    // The live view (follow score) opening or closing. It only ever LISTENS:
    // it never creates, resumes or pauses a session. Throws when the
    // microphone will not open, so the view can say why instead of opening.
    //
    // `windowSeconds`/`stepSeconds` apply only when nothing is listening yet;
    // a listener already running keeps the options it is analysing with.
    async setLiveViewActive(active, { windowSeconds, stepSeconds } = {}) {
        if (!active) {
            this._liveViewActive = false;
            await this._maybeStopListening();
            return;
        }
        this._liveViewActive = true;
        const options = this.isListening && this.options
            ? this.options
            : (windowSeconds || stepSeconds
                ? defaultLiveOptions(windowSeconds || 10, stepSeconds || 5)
                : (this.options || defaultLiveOptions()));
        try {
            await this._ensureListening(options);
        } catch (e) {
            this._liveViewActive = false;
            throw e;
        }
        if (!this.options) this.options = options;
    }

    // Releases the microphone and keeps the session open. Resuming is just
    // start() again, which finds sessionId set and continues appending.
    //
    // There used to be a SECOND pause that stopped only the analysis loop and
    // left the capture open. Two pause-shaped controls, one of which quietly
    // held the microphone, is not a distinction a user in a pub can be asked
    // to make — and the one that kept recording was the surprising default.
    // Pause now means what it says.
    pause() {
        return this.stop();
    }

    // Ends the session for good: a final save, then the state reset that makes
    // the next start() a fresh session.
    //
    // Returns { ok, error }. The session is NOT closed when the save fails —
    // the in-memory copy is the only remaining copy at that point, and
    // throwing it away to honour a button press would be the one unrecoverable
    // thing this code can do. The caller shows the error and offers a retry.
    _transitionSession(action) {
        if (this._sessionTransition) return this._sessionTransition;
        this._sessionTransition = (async () => {
            if (this._startPromise) {
                try { await this._startPromise; } catch (_) { /* keep the failed session */ }
            }
            return action();
        })().finally(() => { this._sessionTransition = null; });
        return this._sessionTransition;
    }

    // Used by New session. Saving itself never requires this action.
    finish() { return this._transitionSession(() => this._finishSession()); }

    async _finishSession() {
        if (!this.sessionId) return { ok: true };
        await this.stop();
        this._captureGeneration++;

        // Nothing is playing any more, so a short last tune is a fluke like
        // any other and does not belong in the saved session.
        if (this.options && this._windowMatches.length) this._recluster({ final: true });

        const result = await this._persistSession({ endedAt: Date.now() });
        if (!result.ok) {
            eventBus.$emit('liveAnalysisSaveState', this._saveSnapshot());
            return result;
        }

        // Only once the tune list is safely stored: end() flushes the last
        // segment, and a failure there must not be allowed to abort a finish
        // that has already succeeded at the thing that matters.
        await sessionRecorder.end(this.sessionId)
            .catch(e => console.warn('Could not finish session recording:', e && e.message));

        // Audio that could not be stored stays, for the next launch to retry.
        if (this.native) await this.native.forget(this.sessionId).catch(e => console.warn('Could not clean up:', e && e.message));

        await this._clearResumeState();
        this._resetSessionState();
        eventBus.$emit('liveAnalysisFinished');
        return result;
    }

    // Drops the open session WITHOUT saving. Only for a session the user has
    // deleted from their history: finishing it would write the record straight
    // back, which is what makes a delete look like it silently failed.
    async abandon() {
        if (this.isRunning) await this.stop({ flush: false });
        // Closes the audio side without deleting anything. The delete path
        // discards the recording itself (see _deleteSession); a session
        // abandoned for any other reason keeps whatever it recorded.
        await sessionRecorder.end()
            .catch(e => console.warn('Could not close session recording:', e && e.message));
        this._captureGeneration++;
        this._cancelCheckpoint();
        await this._clearResumeState();
        this._resetSessionState();
        eventBus.$emit('liveAnalysisFinished');
    }

    _resetSessionState() {
        this._cancelCheckpoint();
        this.sessionId = null;
        this.sessionName = '';
        this.customName = false;
        this.placeName = '';
        this._sessionStartedAt = null;
        this._sessionFix = null;
        this._nativeCursor = 0;
        this._clearedAtMs = 0;
        this._unreported = [];
        this._lastSavedTuneId = null;
        this._hasPersisted = false;
        this.detections = [];
        this._windowMatches = [];
        this.elapsedSeconds = 0;
        this._lastSightingTuneId = null;
        this._rejectedTunes.clear();
        this.tuneCapture = null;
        this.saveState = 'idle';
        this.saveError = null;
        this._diedCapturing = false;
    }

    async rename(name) {
        this.sessionName = String(name || '').trim().slice(0, 160);
        this.customName = !!this.sessionName;
        return this._persistSession();
    }

    async clearTunes() {
        // The transcription in flight must not repopulate the cleared list.
        // The loop itself carries on: the live view may be using it.
        this._captureGeneration++;
        this._clearedAtMs = this._nowMs();
        this._matchesEditedAt = this._nowMs();
        this._windowMatches = [];
        this.detections = [];
        this._lastSavedTuneId = null;
        this._lastSightingTuneId = null;
        this._rejectedTunes.clear();
        eventBus.$emit('liveAnalysisUpdate', this.detections);
        return this._persistSession();
    }

    deleteSession() { return this._transitionSession(() => this._deleteSession()); }

    async _deleteSession() {
        await this.stop({ flush: false });
        this._cancelCheckpoint();
        await this._saveChain;
        // Before the record itself, so nothing can append another segment to a
        // recording that is on its way out. store.deleteLiveSession() deletes
        // the audio too, for the paths that never come through here.
        await sessionRecorder.discard(this.sessionId)
            .catch(e => console.warn('Could not delete session audio:', e && e.message));
        if (this.native) {
            await this.native.forget(this.sessionId, { audio: true })
                .catch(e => console.warn('Could not delete recorded audio:', e && e.message));
        }
        // Delete only after earlier checkpoints have settled.
        await store.deleteLiveSession(this.sessionId);
        await this.abandon();
    }

    // Reacquires the microphone for a session that is running but has lost
    // capture, without touching the session or its tune list.
    // An explicit tap must actually try. ensureMicHealthy() honours the
    // automatic retry backoff, which is right for the once-a-second watchdog
    // and wrong here — during a backoff window the button would do nothing at
    // all, which reads as broken.
    async retryMicrophone() {
        if (!this.isListening) return false;
        const healthy = this.native
            ? !(await this.native.retry()).problem
            : await micService.ensureMicHealthy({ force: true });
        this.micHealthy = healthy;
        eventBus.$emit('liveAnalysisMicState', { healthy });
        return healthy;
    }

    // The user picked a different tune for a row than the one detected.
    //
    // The correction is written into the underlying WINDOW MATCHES, not onto
    // the detection object, and that is the whole trick. Detections are
    // rebuilt from those matches every cycle and their ids are not stable
    // across a re-cluster (the id carries the cluster's index, which shifts as
    // clusters merge or get filtered), so anything recorded against a
    // detection is lost within seconds. Rewriting the matches means the very
    // next re-cluster reproduces the correction on its own — and it stays
    // consistent with removeDetection(), which finds matches by tuneId.
    applyCorrection(id, selection) {
        const target = this.detections.find(d => d.id === id);
        if (!target || !selection || selection.tuneId == null) return;

        // A correction of the captured tune renames it; it does not end it.
        // Without this the tail's tuneId changes under the capture and the next
        // check reads it as the next tune having started.
        const capture = this.tuneCapture;
        const tail = this.detections[this.detections.length - 1];
        if (capture && tail === target && capture.tuneId === String(target.tuneId)) {
            this.tuneCapture = { ...capture, tuneId: String(selection.tuneId) };
        }

        this._matchesEditedAt = this._nowMs();
        const epsilon = 1e-6;
        for (const match of this._windowMatches) {
            const withinRow = match.tuneId === target.tuneId &&
                match.startSeconds >= target.startSeconds - epsilon &&
                match.startSeconds <= target.endSeconds + epsilon;
            if (!withinRow) continue;
            match.tuneId = selection.tuneId;
            match.settingId = selection.settingId;
            match.displayName = selection.title;
            match.sourceUrl = selection.sourceUrl || '';
            match.dataset = selection.dataset || '';
        }

        this._recluster();
        this._scheduleCheckpoint();
        eventBus.$emit('liveAnalysisUpdate', this.detections);
    }

    // Drops the underlying window matches that produced a given detection cluster,
    // then re-clusters and emits. Without this, the next analysis cycle would
    // re-cluster the same matches and the row would pop back.
    removeDetection(id) {
        const target = this.detections.find(d => d.id === id);
        if (!target) return;
        this._matchesEditedAt = this._nowMs();
        const epsilon = 1e-6;
        this._windowMatches = this._windowMatches.filter(match => !(
            match.tuneId === target.tuneId &&
            match.startSeconds >= target.startSeconds - epsilon &&
            match.startSeconds <= target.endSeconds + epsilon
        ));
        this._recluster();
        // A removal changes the list without changing the tail tune, so the
        // edge trigger will not fire and the stored copy would keep the row
        // the user just deleted until some later tune change happened to save.
        this._scheduleCheckpoint();
        eventBus.$emit('liveAnalysisUpdate', this.detections);
    }

    // "That is not the tune I am playing." Drops the detection currently on
    // screen and stops it coming straight back, so the display falls back to
    // whatever was detected before it.
    //
    // Rejection targets the LATEST row of that tune, not every appearance of
    // it: an earlier, correct hearing of the same tune with another tune in
    // between is a different claim and must survive.
    rejectTune(tuneId) {
        if (tuneId == null) return;
        const key = String(tuneId);
        this._rejectedTunes.set(key, this._nowMs());
        this._matchesEditedAt = this._nowMs();
        if (this.native) this.native.rejectTune(key).catch(() => {});
        // The user is saying the NAME was wrong, not that the music stopped:
        // the room is still playing whatever made them press record. Unbind
        // the capture so it adopts the next tune recognised, with a fresh
        // allowance — ending it here would stop recording the tune they asked
        // for, because the detector got its name wrong.
        if (this.tuneCapture && this.tuneCapture.tuneId === key) {
            this.tuneCapture = { ...this.tuneCapture, tuneId: null, sinceSeconds: this.elapsedSeconds };
            this._emitCaptureState();
        }

        // Keep going while the tail is still this tune. One removal normally
        // clears the whole row, since a merged row spans every cluster in it,
        // but if anything is left the overlay would sit on the same wrong tune
        // and the button would look broken. Anything with a different tune
        // after it stays: an earlier hearing is a separate claim.
        // The live view's own list, always: that is what it is showing.
        this._rejectFromLiveList(key);

        // The session's list only while it is capturing (or, with nothing
        // listening, for a caller editing the session directly). Rejecting in
        // a live view while the capture is paused must not edit a session
        // that was not listening — its last tune may be a correct hearing.
        if (this.isListening && !this.isRunning) {
            eventBus.$emit('liveViewUpdate', this.liveDetections);
            return;
        }

        let removedAny = false;
        while (this.detections.length) {
            const tail = this.detections[this.detections.length - 1];
            if (String(tail.tuneId) !== key) break;
            const before = this._windowMatches.length;
            this.removeDetection(tail.id);
            removedAny = true;
            // Defensive: if a removal ever failed to drop a match the loop
            // would not terminate. Better a stuck row than a hung session.
            if (this._windowMatches.length === before) break;
        }

        // Nothing was on the list for a tune that never became a detection, but
        // the suppression above is still wanted, so tell the view either way.
        if (!removedAny) eventBus.$emit('liveAnalysisUpdate', this.detections);
        else this._scheduleCheckpoint();
        eventBus.$emit('liveViewUpdate', this.liveDetections);
    }

    // rejectTune's loop, over the live view's list: every trailing cluster of
    // the tune goes, an earlier hearing with another tune after it stays.
    _rejectFromLiveList(key) {
        const epsilon = 1e-6;
        while (this.liveDetections.length) {
            const tail = this.liveDetections[this.liveDetections.length - 1];
            if (String(tail.tuneId) !== key) break;
            const before = this._liveMatches.length;
            this._liveMatches = this._liveMatches.filter(match => !(
                match.tuneId === tail.tuneId &&
                match.startSeconds >= tail.startSeconds - epsilon &&
                match.startSeconds <= tail.endSeconds + epsilon
            ));
            this._reclusterLive();
            if (this._liveMatches.length === before) break;
        }
    }

    _nowMs() {
        return Date.now();
    }

    // Results for tunes the user has rejected, while the rejection still holds.
    // Filtering at the *results* level rather than after normalisation means the
    // next-best candidate is promoted to the top instead of the whole window
    // being thrown away — a window that only matched the rejected tune still
    // yields nothing, which is the same as before.
    // `at` is when the window was heard: one read long afterwards is judged by
    // its own time.
    _withoutRejectedTunes(results, at = this._nowMs()) {
        if (!this._rejectedTunes.size) return results;
        return results.filter(result => {
            const tuneId = result.setting ? result.setting.tune_id : null;
            if (tuneId == null) return true;
            const rejectedAt = this._rejectedTunes.get(String(tuneId));
            if (rejectedAt == null) return true;
            if (at - rejectedAt >= REJECT_COOLDOWN_SECONDS * 1000) {
                this._rejectedTunes.delete(String(tuneId));
                return true;
            }
            return false;
        });
    }

    // Clustering, the short-detection filter and the same-tune merge, via the
    // pipeline file analysis shares — see buildSessionDetections(). `final` is
    // set only when the session is being finished: until then the last entry
    // is the tune playing now and must stay, however short.
    _recluster({ final = false } = {}) {
        const confirm = this._liveStepSeconds === null || !this.options
            ? 0
            : confirmSpanSeconds(this.options.stepSeconds, this._liveStepSeconds);
        const { detections, heardTuneId } = buildLiveDetections(this._windowMatches, this.options, {
            final,
            confirmSpanSeconds: confirm,
        });
        this.detections = detections;
        this._heardTuneId = heardTuneId;
    }

    // The live view's list: the same pipeline over what the listener heard,
    // never final — the last entry is always the tune being played now.
    _reclusterLive() {
        const confirm = this._liveStepSeconds === null || !this.options
            ? 0
            : confirmSpanSeconds(this.options.stepSeconds, this._liveStepSeconds);
        const { detections, heardTuneId } = buildLiveDetections(this._liveMatches, this.options, {
            final: false,
            confirmSpanSeconds: confirm,
        });
        this.liveDetections = detections;
        this._liveHeardTuneId = heardTuneId;
    }

    // The tune each new window is biased toward (previousTuneBiasDelta): what
    // was HEARD, not what is on screen. While a new tune is held back for
    // confirmation the screen still shows the old one, and biasing toward it
    // promoted the old tune again, so the new one was never released
    // (buildLiveDetections).
    _biasTargetTuneId() {
        // Same rule as rejectTune: the session's list unless only the live
        // view is listening, in which case it is the only list being fed.
        if (this.isListening && !this.isRunning) {
            return this._liveMatches.length > 0 ? this._liveHeardTuneId : null;
        }
        return this._windowMatches.length > 0 ? this._heardTuneId : null;
    }

    // The last window that actually produced an accepted match, or null.
    //
    // Derived from _windowMatches rather than tracked in its own field so it
    // cannot drift from what the session believes it heard: rejecting a tune
    // removes its matches, and a restored session brings its matches back, and
    // both must move this with them. A field updated in the loop would survive
    // a rejection and keep the light green for a tune the user has just said
    // was wrong.
    lastWindowMatch() {
        if (!this._windowMatches.length) return null;
        return this._windowMatches[this._windowMatches.length - 1];
    }

    // How fresh and how good the current detection is — the session bar's LED.
    // Computed on demand rather than pushed on an event: it changes with the
    // CLOCK as much as with the matches (the whole point is that it goes red
    // while nothing at all is happening), so there is no event to hang it on
    // and every reader already ticks once a second.
    //
    // It is about the ROOM, so it reads the listener — the live view's list
    // and clock — which is fed whenever anything is listening, capture or not.
    detectionFreshness() {
        const match = this._liveMatches.length ? this._liveMatches[this._liveMatches.length - 1] : null;
        return detectionFreshness({
            listening: this.isListening,
            micHealthy: this.micHealthy,
            elapsedSeconds: this.listenSeconds,
            lastMatchSeconds: match ? match.startSeconds : null,
            lastMatchScore: match ? match.score : null,
            options: this.options,
        });
    }

    // `flush` is false only for abandon(), which is tearing down a session the
    // user has just deleted — flushing there writes the deleted record
    // straight back, and the delete looks like it silently failed.
    async stop({ flush = true } = {}) {
        if (!this.isRunning) return this._stopPromise || Promise.resolve();
        this.isRunning = false;
        this.isPaused = false;
        this._cancelCheckpoint();
        // A Pause ends a capture. Resuming must never silently start recording
        // again on the strength of a tap made before the break: the tune it was
        // for is over, and whatever is played after the break is the user's to
        // decide about. The recorder itself is paused below as usual and is
        // closed by the reconcile that Resume runs.
        if (this.tuneCapture) this._clearTuneCapture('paused');
        // Any transcription still in flight belongs to the capture that has
        // just ended. The loop may carry on for the live view; this is what
        // keeps its next result out of the session.
        this._captureGeneration++;
        this._stopPromise = (async () => {
            try {
                // Before the microphone, because the recorder's final chunk —
                // the audio of whatever tune was playing when Pause was tapped
                // — only arrives when MediaRecorder.stop() flushes it, and
                // stopping the stream's tracks first can lose it. The WRITE of
                // that chunk is not awaited, so this stays fast.
                if (sessionRecorder.isActive) {
                    await sessionRecorder.stop()
                        .catch(e => console.warn('Could not stop session recording:', e && e.message));
                }
                // What was heard up to this moment, before the session's clock
                // is let go.
                if (this.native && this.native.running) {
                    try {
                        this.elapsedSeconds = Math.max(this.elapsedSeconds, Math.ceil(this.native.sessionSeconds || 0));
                        await this.native.endSession();
                        await this._readNative();
                    } catch (e) {
                        console.warn('Could not close the capture:', e && e.message);
                    }
                }
                // The microphone is released FIRST — unless the live view is
                // still using it. Pause is a direct response to a tap — often
                // "stop listening to me" — and making it wait on a storage
                // write means slow or failing storage holds the microphone
                // open for as long as it takes.
                await this._maybeStopListening();
                // Flushes the tail tune's up-to-date endSeconds —
                // _maybeSaveSessionSnapshot() only saves on a tune CHANGE, so
                // without this the last tune's duration in IndexedDB could be
                // stale by however long it kept playing since that edge.
                // sessionId is deliberately left untouched, which is what makes
                // this session resumable rather than finished — see clear().
                //
                // QUEUED here, not awaited (November 2026). Every save goes
                // through _saveChain in the order it was called, so this one
                // is still ORDERED before finish()'s own finalizing write —
                // finish() only calls _persistSession() after this promise
                // resolves, i.e. after this line has queued. What it must not
                // do is make the Pause button wait for the write: late in a
                // long session the save rewrites every stored session plus a
                // resume state of several MB, behind any checkpoint already in
                // flight, and Pause sat spinning for that long on the
                // recording iPad. The result is reported through saveState
                // ('saving' → 'saved' / 'error'), which the session bar shows.
                if (flush) this._persistSession();
            } finally {
                eventBus.$emit('liveAnalysisStopped');
                this._stopPromise = null;
            }
        })();
        return this._stopPromise;
    }

    _startTimer() {
        if (this._timerInterval) return;
        this._timerInterval = setInterval(() => {
            // The listener's clock always; the session's only while capturing.
            if (this.native) this.listenSeconds = Math.floor(this.native.seconds);
            else this.listenSeconds++;
            eventBus.$emit('liveListenTick', this.listenSeconds);
            if (this.isRunning) {
                if (!this.native) this.elapsedSeconds++;
                else {
                    this.elapsedSeconds = Math.max(this.elapsedSeconds, Math.floor(this.native.sessionSeconds || 0));
                    this._checkTuneCapture();
                }
                eventBus.$emit('liveAnalysisTimerTick', this.elapsedSeconds);
            }
        }, 1000);
    }

    _stopTimer() {
        if (this._timerInterval) {
            clearInterval(this._timerInterval);
            this._timerInterval = null;
        }
    }

    // `generation` is the run this loop belongs to. Anything that ends a run —
    // pause, finish, abandon, a restart — bumps it, and every await below is
    // followed by a check, so a loop whose run is over stops touching state
    // that now belongs to a different one.
    async _runLoop(options, skipInitialWait, generation) {
        const current = () => generation === this._generation;

        if (!skipInitialWait) {
            // Not a whole window: the first query runs on the few seconds
            // already heard, and the window grows to full length over the
            // next cycles. See js/liveCadence.mjs.
            await this._sleepCancellable(firstQueryDelaySeconds(options.windowSeconds) * 1000);
        }
        // Measured analysis time, for the adaptive step. Per run, because a
        // resume can follow a long break in which the device's load changed.
        let latencyMs = null;
        this._liveStepSeconds = null;

        while (this.isListening && current()) {
            const cycleStart = Date.now();
            // Capture can die under us mid-session: the AudioContext suspends
            // (backgrounded tab, or a browser power-saving heuristic), or the
            // OS hands the microphone to another app and our track ends or
            // goes permanently muted. Either way the ring buffer silently
            // freezes and we keep re-analysing the same stale seconds. Check
            // every cycle so the session recovers on its own rather than
            // needing the user to notice and restart it. See mic.js.
            const healthy = await micService.ensureMicHealthy();
            if (!current()) break;
            if (healthy !== this.micHealthy) {
                this.micHealthy = healthy;
                eventBus.$emit('liveAnalysisMicState', { healthy });
            }

            // Checked every cycle for the same reason the microphone is: a
            // recovery replaces the MediaStream, and a MediaRecorder left
            // attached to the old one stays in state 'recording' while
            // producing nothing at all. It also re-reads the SETTING, because
            // Settings is a different route and the session keeps running
            // while the user is on it — so the toggle has to take effect
            // without needing a Pause. Not awaited: a slow encoder start must
            // not delay detection.
            // Before the recorder sync, so a capture that has just ended is
            // stopped by that same reconcile.
            // Capture only: with the session paused nothing is recorded, and
            // a reconcile here would restart the recorder behind the Pause.
            if (this.isRunning) {
                this._checkTuneCapture();
                if (healthy) this._syncRecorderToSetting();
            }

            // A capture that could not be reacquired leaves the ring buffer
            // frozen on the last seconds it managed to record. Analysing those
            // again produces confident detections of audio from minutes ago —
            // worse than no detection, because the list then claims tunes were
            // played that were not. Skip the cycle and try again next time;
            // mic.js is backing off and retrying underneath.
            // The same goes for a window with too much sound missing: its pieces
            // joined together match random tunes (js/captureHealth.mjs).
            const usable = healthy && !micService.checkSoundLost();
            const pcm = usable ? micService.getContinuousAudio() : new Float32Array(0);
            // Read here rather than after the transcription: this is the moment
            // the analysed window ends, and a backend call can take seconds. A
            // stamp taken afterwards would place every tune that much late in
            // the recording.
            const audioSeconds = sessionRecorder.isRecording ? sessionRecorder.audioSeconds : null;
            // Same moment, on the wall clock: the follow view projects the
            // position forward from where this window ENDED.
            const readAt = Date.now();
            // Whether THIS window belongs to the session: decided when its
            // audio was read, and re-checked when its result lands.
            const captureGeneration = this.isRunning ? this._captureGeneration : null;

            if (pcm.length > 0) {
                // Capture this decision before awaiting the worker. An index
                // arriving mid-window cannot turn Follow into break evidence.
                const search = store.state.indexLoaded;
                const sampleRate = micService.sampleRate || this._sampleRate;
                const partialWindow = isPartialWindow(pcm.length, sampleRate, options.windowSeconds);
                const analysisStart = Date.now();
                // Guard against a hung worker — generous ceiling well beyond
                // any healthy backend latency (~3s), so a real backend never
                // hits this and a stuck cycle still recovers on the next step.
                const analysisCeilingMs = Math.max(15_000, options.windowSeconds * 4 * 1000);
                let response;
                try {
                    response = await Promise.race([
                        // Re-read rather than using the rate captured at
                        // start(): a recovery reopens the pipeline and can come
                        // back on a different rate.
                        search ? ffBackend.transcribeAndQueryPCMSignal(pcm, sampleRate)
                            : ffBackend.transcribePCMSignal(pcm, sampleRate),
                        new Promise((_, reject) => setTimeout(
                            () => reject(new Error('analysis timeout')),
                            analysisCeilingMs,
                        )),
                    ]);
                } catch (e) {
                    console.warn('Live analysis cycle skipped:', e && e.message);
                    response = { error: e && e.message, results: [] };
                }

                // Only a completed analysis says how fast this device is; a
                // timeout would just pin the step at its configured maximum.
                if (!response.error) {
                    micService.noteAnalysisTime(Date.now() - analysisStart);
                    latencyMs = updateLatencyEstimate(latencyMs, Date.now() - analysisStart);
                    // What the windows are about to be spaced by, which is
                    // what decides how much a run of matches is worth.
                    this._liveStepSeconds = effectiveStepSeconds(options.stepSeconds, latencyMs);
                }

                // A partial window (the first seconds of a run) must earn its
                // result with a real contour; a full window is judged as it
                // always was.
                const usableResults = response.results &&
                    (!partialWindow || partialWindowUsable(response, options.minContourLength))
                    ? response.results
                    : [];

                // The transcription above is the long await, and the one a
                // pause is most likely to land inside.
                if (!current()) break;

                if (search) this._reportAnalysedWindow(audioSeconds, response, options);
                if (!response.error) {
                    this._publishScorePosition(response.contour, readAt, pcm.length / sampleRate);
                }

                if (this.isListening && !response.error) {
                    const heard = this._matchFrom(response, usableResults, readAt, options);
                    if (heard) {
                        // The live view's list hears everything.
                        this._hearLive(heard, this.listenSeconds);
                        this._reclusterLive();

                        // The session only what was heard while it captured.
                        if (captureGeneration !== null && this.isRunning &&
                            captureGeneration === this._captureGeneration) {
                            this._windowMatches.push({
                                ...heard,
                                startSeconds: this.elapsedSeconds,
                                // Where this window sits in the recording, or
                                // null when nothing is being recorded. From the
                                // recorder's own clock, never derived from
                                // elapsedSeconds — see sessionRecorder.
                                audioSeconds,
                            });
                            this._sessionHeard();
                        }
                        eventBus.$emit('liveViewUpdate', this.liveDetections);
                    }
                }
            }

            if (!this.isListening || !current()) break;
            // Subtract the time already spent analysing so the effective step
            // stays close to its target regardless of backend latency. The
            // target is the configured step on a slow device and shorter on a
            // fast one — never longer (js/liveCadence.mjs).
            const analysisMs = Date.now() - cycleStart;
            const stepMs = effectiveStepSeconds(options.stepSeconds, latencyMs) * 1000;
            const remainingMs = Math.max(0, stepMs - analysisMs);
            await this._sleepCancellable(remainingMs);
        }
    }

    // The tune one window counts as, or null: rejected tunes out, the tune
    // already being heard favoured, and the score high enough.
    _matchFrom(response, results, atMs, options) {
        const candidates = this._withoutRejectedTunes(results, atMs);
        if (!candidates.length) return null;
        // The preferred source first, so the tune already heard still wins.
        const ranked = biasResultsTowardSource(
            candidates, store.userSettings?.preferredDataset, options.minTopScore);
        const normalized = normaliseQueryResults(biasResultsTowardPrevious(
            ranked, this._biasTargetTuneId(), options.previousTuneBiasDelta), options);
        return normalized && {
            // Wall clock, for the gaps between sets: see startedAtMs in
            // sessionAnalysis.js.
            atMs,
            tuneId: normalized.tuneId,
            settingId: normalized.settingId,
            sourceUrl: normalized.sourceUrl,
            dataset: normalized.dataset,
            displayName: normalized.displayName,
            score: normalized.score,
            alternatives: normalized.alternatives,
            // Decide once for both the live view and the ongoing session.
            releaseLiveTitle: canReleaseLiveTitle(
                response.results, normalized.tuneId, response.contour?.length,
            ),
        };
    }

    _hearLive(heard, seconds) {
        this._liveMatches.push({ ...heard, startSeconds: seconds, audioSeconds: null });
        const horizon = seconds - LIVE_HISTORY_SECONDS;
        if (this._liveMatches[0].startSeconds < horizon) {
            this._liveMatches = this._liveMatches.filter(m => m.startSeconds >= horizon);
        }
    }

    // The session's matches have grown.
    _sessionHeard() {
        this._recluster();
        this._recordSighting();
        if (this.native) {
            this._scheduleNativeCheckpoint();
            eventBus.$emit('liveAnalysisUpdate', this.detections);
            return;
        }
        // Not at every change of tune: each save rewrites every stored
        // session, so a list that is jumping about would load a slow device
        // just when it can least afford it. The next window or the checkpoint
        // below picks it up.
        if (Date.now() - (this._lastCheckpointAt || 0) >= MIN_TUNE_SAVE_GAP_MS) {
            this._maybeSaveSessionSnapshot();
        }
        // Even when the tail tune has not changed, the tune's duration, the
        // elapsed time and the resume state have — so a tune played for twenty
        // minutes would otherwise store nothing after its first cycle.
        this._scheduleCheckpoint();
        eventBus.$emit('liveAnalysisUpdate', this.detections);
    }

    // Hands the follow view what was just heard. Whether it matched anything is
    // for the view to judge, against the setting it is showing: the query's own
    // results carry one setting per tune, rarely the one on screen.
    _publishScorePosition(contour, readAt, windowSeconds) {
        const position = windowPosition(contour, { readAt, windowSeconds });
        // A window too short to place keeps the previous one, which ages out
        // on its own.
        if (!position) return;
        this.scorePosition = position;
        eventBus.$emit('liveScorePosition', this.scorePosition);
    }

    // Tells the recorder what this window sounded like, for a "tunes only"
    // recording (js/audioKeep.mjs).
    //
    // Only a window that was genuinely analysed counts. An error, or an index
    // that is not loaded — where every query answers [] — says nothing about
    // whether a tune was playing, and reporting it as "no music" would delete
    // audio that was never judged. The RAW results, before rejections: a tune
    // the user said was misidentified was still a tune being played.
    // `searched`: the native detector has an index of its own.
    _reportAnalysedWindow(audioSeconds, response, options, searched = !!(store.state && store.state.indexLoaded)) {
        sessionRecorder.keepTunesOnly = !!store.userSettings.sessionAudioTunesOnly;
        if (audioSeconds === null || audioSeconds === undefined) return;
        if (!response || response.error || !searched) return;
        const best = Array.isArray(response.results) ? response.results[0] : null;
        const music = !!(best && typeof best.score === 'number' &&
            best.score >= MUSIC_EVIDENCE_MIN_SCORE);
        sessionRecorder.noteAnalysed(audioSeconds, {
            music,
            windowSeconds: options.windowSeconds,
        });
    }

    // Brings the recorder into line with `recordSessionAudio`, in both
    // directions.
    //
    // The setting cannot be read once at start(). Turning it OFF has to stop a
    // recording that is already running — a paused recorder still holds its
    // session, so a guard of "is the recorder active" happily restarted it
    // after an explicit opt-out, which is the one thing this setting exists to
    // prevent. Turning it ON mid-session has to start one, for the same reason
    // in reverse: the user changed it while the session was listening, and
    // nothing else is going to notice.
    //
    // Never throws and never blocks the caller: audio is the expendable half.
    // Public: the session page's "Record audio" switch. Whether recording is
    // wanted is a per-session decision — some evenings you want the audio, most
    // you do not — so the control lives beside the session rather than in
    // Settings, and takes effect on the session that is running.
    //
    // The switch is the explicit, whole-session decision, so it supersedes a
    // one-tune capture in both directions: ON records the rest of the session
    // anyway, and OFF means stop — including the tune being captured.
    syncAudioRecording() {
        if (this.tuneCapture) this._clearTuneCapture('switch');
        return this._syncRecorderToSetting();
    }

    // ---- Record this tune -------------------------------------------------

    // Starts recording for the tune being played, to stop by itself when it
    // is over. Returns { ok, error }, read back from the recorder rather than
    // assumed: the button must not claim to be recording a tune it is not.
    //
    // Only while listening: there is no tune to follow otherwise. And not
    // while the whole session is being recorded already — there is nothing to
    // add, and ending the capture would then look as though it should stop a
    // recording the user asked for separately.
    async captureTune() {
        if (!this.sessionId || !this.isRunning) {
            return { ok: false, error: 'Start listening first.' };
        }
        if (this.tuneCaptureAvailability() === 'recording') {
            return { ok: false, error: 'Audio is already being recorded.' };
        }
        if (!this.tuneCapture) {
            const tail = this.detections[this.detections.length - 1] || null;
            const last = this.lastWindowMatch();
            this.tuneCapture = beginCapture({
                tailTuneId: tail ? tail.tuneId : null,
                lastMatchSeconds: last && tail && String(last.tuneId) === String(tail.tuneId)
                    ? last.startSeconds : null,
                elapsedSeconds: this.elapsedSeconds,
                options: this.options,
            });
            this._emitCaptureState();
        }
        // `resuming`: a deliberate tap, so it goes through resume() — which is
        // also what gives an earlier storage stop its retry.
        await this._syncRecorderToSetting({ resuming: true });
        if (!this.tuneCapture) return { ok: false, error: '' };
        if (!sessionRecorder.isActive) {
            const error = sessionRecorder.error || 'Recording could not start.';
            this._clearTuneCapture('failed');
            return { ok: false, error };
        }
        return { ok: true };
    }

    // Whether the follow view's record button can do anything:
    //   'not-listening' — no tune to follow;
    //   'recording'     — audio is already being recorded (the session switch
    //                     is on, or the recorder is running for any other
    //                     reason), so the button would add nothing;
    //   'available'     — tap to record this tune;
    //   'capturing'     — a capture is running and a tap stops it.
    // Reads the RECORDER, not only the setting, for the same reason the session
    // page's switch does: what matters is whether audio is being kept now.
    tuneCaptureAvailability() {
        if (!this.sessionId || !this.isRunning) return 'not-listening';
        if (this.tuneCapture) return 'capturing';
        if (store.userSettings.recordSessionAudio || sessionRecorder.isActive) return 'recording';
        return 'available';
    }

    // How loud the audio being RECORDED is, 0..1 on a dB scale, for the
    // record button — whether the recording is a one-tune capture or the
    // whole session (the switch on the session page). Null when nothing is
    // being recorded, so the button can tell "not recording" from
    // "recording silence"; 0 when recording but muted or no sound is
    // arriving — a muted recording keeps silence, whatever the mic hears.
    recordingLevel() {
        if (!sessionRecorder.isRecording) return null;
        if (sessionRecorder.muted) return 0;
        const rms = micService.currentLevel || 0;
        if (rms <= 0) return 0;
        const db = 20 * Math.log10(rms);
        return Math.max(0, Math.min(1, (db - CAPTURE_LEVEL_FLOOR_DB) / (CAPTURE_LEVEL_CEIL_DB - CAPTURE_LEVEL_FLOOR_DB)));
    }

    // The button tapped again: stop now.
    async cancelTuneCapture() {
        if (!this.tuneCapture) return;
        this._clearTuneCapture('cancelled');
        await this._syncRecorderToSetting();
    }

    // Applies the rule in js/tuneCapture.mjs. Runs once per analysis cycle,
    // which is often enough: the rule's own margins are several cycles long.
    _checkTuneCapture() {
        const capture = this.tuneCapture;
        if (!capture) return;
        const tail = this.detections[this.detections.length - 1] || null;
        let lastCapturedMatchSeconds = null;
        if (capture.tuneId != null) {
            for (let i = this._windowMatches.length - 1; i >= 0; i--) {
                if (String(this._windowMatches[i].tuneId) === capture.tuneId) {
                    lastCapturedMatchSeconds = this._windowMatches[i].startSeconds;
                    break;
                }
            }
        }
        const verdict = captureVerdict({
            capture,
            tail,
            lastCapturedMatchSeconds,
            lastMatch: this.lastWindowMatch(),
            elapsedSeconds: this.elapsedSeconds,
            options: this.options,
        });
        if (verdict.action === 'adopt') {
            this.tuneCapture = { ...capture, tuneId: verdict.tuneId };
            this._emitCaptureState();
        } else if (verdict.action === 'end') {
            this._clearTuneCapture(verdict.reason);
            this._syncRecorderToSetting();
        }
    }

    _clearTuneCapture(reason) {
        this.tuneCapture = null;
        this._emitCaptureState(reason);
    }

    _emitCaptureState(endedReason = null) {
        const capture = this.tuneCapture;
        eventBus.$emit('liveAnalysisCaptureState', {
            capturing: !!capture,
            tuneId: capture ? capture.tuneId : null,
            endedReason,
            message: endedReason && !['paused', 'switch', 'failed'].includes(endedReason)
                ? captureEndMessage(endedReason) : '',
        });
    }

    // `resuming` marks an actual lifecycle transition — start() or Resume — as
    // opposed to the loop's periodic check. Only a transition goes through
    // sessionRecorder.resume(), which is what clears a stop for lack of
    // storage: the user has had a chance to free space between two taps, while
    // the loop running every few seconds has not, and clearing it there would
    // retry a full segment's worth of encoding every three minutes for ever.
    //
    // Getting this wrong is invisible: the recorder still owns the session
    // after a Pause, so a guard of "is it active" reaches ensureRecording()
    // directly and never calls resume() at all — which is how the storage-stop
    // reset came to exist while remaining unreachable from the actual Resume.
    _syncRecorderToSetting({ resuming = false } = {}) {
        if (!this.sessionId) return Promise.resolve();
        // SERIALISED, and the setting is read inside the queued body rather
        // than captured here.
        //
        // resume() awaits a manifest read, and an OFF arriving inside that
        // window saw isActive false — resume has not claimed the session yet —
        // did nothing, and returned. The older ON then completed and called
        // ensureRecording(), so recording started AFTER an explicit opt-out and
        // kept going until the loop's next cycle noticed. Several seconds of a
        // conversation the user had just asked not to record.
        //
        // Queuing alone is not enough: a job that captured `wanted` when it was
        // enqueued would still act on a stale answer. Read late, and re-read
        // after every await, so the last tap always wins.
        this._recorderSync = this._recorderSync
            .catch(() => {})
            .then(() => this._reconcileRecorder(resuming));
        return this._recorderSync;
    }

    async _reconcileRecorder(resuming) {
        if (!this.sessionId) return;
        const wanted = () => !!store.userSettings.recordSessionAudio || !!this.tuneCapture;

        if (!wanted()) {
            // end() rather than stop(): stop() is a Pause, and leaves the
            // session open for the loop to pick straight back up.
            if (!sessionRecorder.isActive) {
                // Still recording natively from before a reload, for a reason
                // that no longer holds. Adopt it, or nothing could stop it.
                if (!this.native || !this.native.recording) return;
                await sessionRecorder.resume(this.sessionId);
            }
            await sessionRecorder.end()
                .catch(e => console.warn('Could not stop session recording:', e && e.message));
            return;
        }

        // Never START recording behind a paused capture: the microphone may be
        // open for the live view alone, and the session is not listening.
        if (!this.isRunning) return;

        if (this.native) {
            sessionRecorder.limitSeconds = store.userSettings.recordSessionAudio ? null : MAX_CAPTURE_SECONDS;
        }
        if (sessionRecorder.isActive && !resuming) {
            sessionRecorder.ensureRecording();
            return;
        }

        try {
            await sessionRecorder.resume(this.sessionId, {
                bitrateKbps: store.userSettings.sessionAudioBitrateKbps,
            });
        } catch (e) {
            console.warn('Could not start session recording:', e && e.message);
            return;
        }

        // Re-read: the user may have turned it off while resume() was reading
        // the manifest, and starting now would be recording against an explicit
        // opt-out that already happened.
        if (!this.sessionId || !wanted()) {
            if (sessionRecorder.isActive) {
                await sessionRecorder.end()
                    .catch(e => console.warn('Could not stop session recording:', e && e.message));
            }
            return;
        }
        if (this.native && sessionRecorder.isActive) {
            for (const report of this._unreported.splice(0)) this._reportAnalysedWindow(...report);
        }
        sessionRecorder.ensureRecording();
    }

    // Logs "this tune was heard here" when the recognised tune changes.
    //
    // The edge, not the state: this loop runs every few seconds for hours, so
    // recording per cycle would log one reel forty times. collapseConsecutive-
    // SameTune() has already merged a continuing tune into a single tail entry,
    // which makes "the tail's tuneId is not the one we last logged" exactly the
    // musical event wanted — and it correctly logs A, B, A as three sightings
    // when a set comes back round, which is the case this feature exists for.
    //
    // Fire-and-forget. A sighting must never delay or break the analysis loop,
    // so the promise is not awaited and every failure is swallowed.
    _recordSighting() {
        if (!store.userSettings || !store.userSettings.geoTagDetections) return;
        const latest = this.detections[this.detections.length - 1];
        if (!latest || latest.tuneId == null) return;
        if (String(latest.tuneId) === String(this._lastSightingTuneId)) return;
        // Several at once when they were heard with the phone locked: every
        // row after the last one logged. Only the latest when that row is gone.
        let from = this.detections.length - 1;
        if (this.native) {
            const logged = this._lastSightingTuneId === null ? -1
                : this.detections.map(d => String(d.tuneId)).lastIndexOf(String(this._lastSightingTuneId));
            if (logged >= 0 || this._lastSightingTuneId === null) from = logged + 1;
        }
        const heard = this.detections.slice(from).filter(d => d.tuneId != null);
        this._lastSightingTuneId = latest.tuneId;

        const sessionId = this.sessionId;
        (async () => {
            // A fix already cached from the start of the session costs nothing
            // here; only the first tune of an evening can wait on the radio.
            // Heard a while ago, with the phone locked: where the session was,
            // not where the phone is by now.
            const late = this.native && this._sessionFix && Date.now() - latest.endedAtMs > 5 * 60 * 1000;
            const fix = late ? this._sessionFix : await geoService.getFix();
            // First fix of the session, reused by _persistSession() so a saved
            // session records where it happened without a second fix per save.
            // Only ever set here, so it stays null whenever geoTagDetections is
            // off (this whole method returns early above) — no separate gating
            // needed in _persistSession().
            if (this.sessionId !== sessionId) return;
            if (this._sessionFix === null) {
                this._sessionFix = fix;
                this._scheduleCheckpoint();
            }
            for (const tune of heard) {
                await store.addSighting({
                    tuneID: tune.tuneId,
                    settingID: tune.settingId,
                    displayName: tune.title,
                    fix,
                    source: 'live',
                    ...(this.native ? { timestamp: tune.startedAtMs } : {}),
                });
            }
        })().catch(e => console.warn('Could not record sighting:', e && e.message));
    }

    // Edge-triggered on tail-tune-change, same rule as _recordSighting — but
    // tracked separately (_lastSavedTuneId, not _lastSightingTuneId) because
    // _recordSighting() returns early when geoTagDetections is off, and session
    // history must be saved regardless of that setting.
    // Returns the write so a caller that needs it settled can await it. The
    // analysis loop deliberately does not — a slow disk must never stall
    // detection — but everything else, tests included, should.
    _maybeSaveSessionSnapshot() {
        const latest = this.detections[this.detections.length - 1];
        if (!latest || latest.tuneId == null) return Promise.resolve({ ok: true });
        if (String(latest.tuneId) === String(this._lastSavedTuneId)) {
            return Promise.resolve({ ok: true });
        }
        this._lastSavedTuneId = latest.tuneId;
        return this._persistSession();
    }

    // A save that is not tied to the tail tune changing.
    //
    // The edge trigger alone leaves real gaps: one long tune played for twenty
    // minutes writes nothing after its first cycle, and an edit — a removal, a
    // rejection, a corrected tune — changes the list without changing the tail
    // at all. Debounced rather than immediate so a burst of corrections costs
    // one write, and because these arrive from the UI thread while the loop is
    // also saving.
    _scheduleCheckpoint(delayMs = CHECKPOINT_DEBOUNCE_MS) {
        if (!this.sessionId || this._sessionTransition) return;

        // Overdue: save now rather than pushing the deadline out again.
        const since = Date.now() - (this._lastCheckpointAt || 0);
        if (this._lastCheckpointAt && since >= CHECKPOINT_MAX_WAIT_MS) {
            this._cancelCheckpoint();
            this._persistSession();
            return;
        }

        // Otherwise debounce, but never past the ceiling.
        const remaining = this._lastCheckpointAt
            ? Math.max(0, CHECKPOINT_MAX_WAIT_MS - since)
            : CHECKPOINT_MAX_WAIT_MS;
        this._cancelCheckpoint();
        this._checkpointTimer = setTimeout(() => {
            this._checkpointTimer = null;
            this._persistSession();
        }, Math.min(delayMs, remaining));
    }

    // See NATIVE_SAVE_MS. A save already waiting, for an edit, is left alone.
    _scheduleNativeCheckpoint() {
        if (!this.sessionId || this._sessionTransition) return;
        const wait = this._rejectionUnsaved() ? CHECKPOINT_MAX_WAIT_MS : NATIVE_SAVE_MS;
        const since = Date.now() - (this._lastCheckpointAt || 0);
        if (since >= wait) this._persistSession();
        else if (!this._checkpointTimer) {
            this._checkpointTimer = setTimeout(() => {
                this._checkpointTimer = null;
                this._persistSession();
            }, wait - since);
        }
    }

    _cancelCheckpoint() {
        if (this._checkpointTimer) {
            clearTimeout(this._checkpointTimer);
            this._checkpointTimer = null;
        }
    }

    _saveSnapshot() {
        return { state: this.saveState, error: this.saveError };
    }

    _setSaveState(state, error = null) {
        if (this.saveState === state && this.saveError === error) return;
        this.saveState = state;
        this.saveError = error;
        eventBus.$emit('liveAnalysisSaveState', this._saveSnapshot());
    }

    // Serialises the current detections into the session record and writes it,
    // reporting { ok, error } rather than swallowing a failure — the in-memory
    // list is the only copy until this succeeds, so a silent failure here is
    // the one remaining way to lose an evening.
    //
    // Every write goes through _saveChain, so a checkpoint and a finish cannot
    // land out of order and leave the older snapshot stored.
    //
    // Empty sessions are records too: a new session and a cleared list both
    // survive a reload. No Finish action is needed to make a session durable.
    _persistSession({ endedAt = null } = {}) {
        if (!this.sessionId) return Promise.resolve({ ok: true });

        this._cancelCheckpoint();
        const record = {
            id: this.sessionId,
            startedAt: this._sessionStartedAt,
            name: this.sessionName,
            customName: this.customName,
            placeName: this.placeName,
            endedAt,
            // Once anything is captured into a session it is no longer a plan
            // for one. The plan itself (`plan`) is not this service's: the
            // store keeps the stored one (upsertLiveSession).
            planned: false,
            tunes: this.detections.map(d => ({
                tuneId: d.tuneId,
                settingId: d.settingId,
                sourceUrl: d.sourceUrl,
                dataset: d.dataset,
                title: d.title,
                startSeconds: d.startSeconds,
                endSeconds: d.endSeconds,
                // Where to find this tune in the session recording. Null when
                // there is none, and null on every tune of a session recorded
                // before this existed — both mean "no ▶ on this row", which is
                // the only sane answer either way.
                audioStartSeconds: typeof d.audioStartSeconds === 'number' ? d.audioStartSeconds : null,
                audioEndSeconds: typeof d.audioEndSeconds === 'number' ? d.audioEndSeconds : null,
                audioAnchorSeconds: typeof d.audioAnchorSeconds === 'number' ? d.audioAnchorSeconds : null,
                startedAtMs: typeof d.startedAtMs === 'number' ? d.startedAtMs : null,
                endedAtMs: typeof d.endedAtMs === 'number' ? d.endedAtMs : null,
                bestScore: d.bestScore,
                alternatives: d.alternatives || [],
            })),
            // How long the microphone was actually listening, which is not the
            // same as endedAt - startedAt once a session has been paused.
            listenedSeconds: Math.round(this.elapsedSeconds),
            lastActiveAt: Date.now(),
            lat: this._sessionFix ? this._sessionFix.lat : null,
            lon: this._sessionFix ? this._sessionFix.lon : null,
            accuracy: this._sessionFix ? (this._sessionFix.accuracy ?? null) : null,
        };

        this._setSaveState('saving');
        this._saveChain = this._saveChain.then(async () => {
            try {
                const saved = await store.upsertLiveSession(record);
                if (saved && this.sessionId === record.id && !this.customName) {
                    this.sessionName = saved.name || this.sessionName;
                    this.placeName = saved.placeName || '';
                }
                this._hasPersisted = true;
                this._lastCheckpointAt = Date.now();
                this._lastActiveAt = record.lastActiveAt;
                // Reported, not swallowed: resume state that failed to save is
                // a session that cannot be recovered after a reload, and the
                // user has no way to know unless we say so.
                await this._saveResumeState();
                this._setSaveState('saved');
                return { ok: true };
            } catch (e) {
                const message = (e && e.message) || String(e);
                console.warn('Could not save live session:', message);
                this._setSaveState('error', message);
                return { ok: false, error: message };
            }
        });
        return this._saveChain;
    }

    // Enough state to carry an unfinished session across a reload.
    //
    // Local-only and separate from the session record: it holds the raw window
    // matches, which are what clustering needs to keep producing the SAME list
    // rather than starting a second one beside it. They are also several times
    // the size of the record itself and of no interest to another device, so
    // they have no business on the synced document.
    async _saveResumeState() {
        if (!this.sessionId) return;
        // Before the state that relies on them.
        if (this.native && this._matchesDue()) {
            const saved = { sessionId: this.sessionId, at: this._nowMs() };
            await store.setOpenLiveMatches({
                sessionId: this.sessionId, windowMatches: [...this._windowMatches], nativeCursor: this._nativeCursor,
            });
            this._matchesSaved = saved;
            if (this.sessionId !== saved.sessionId) return;
        }
        await store.setOpenLiveSession({
            sessionId: this.sessionId,
            startedAt: this._sessionStartedAt,
            elapsedSeconds: this.elapsedSeconds,
            options: this.options,
            ...(this.native ? { matchesApart: true } : { windowMatches: this._windowMatches }),
            lastSightingTuneId: this._lastSightingTuneId,
            lastSavedTuneId: this._lastSavedTuneId,
            lastActiveAt: this._lastActiveAt,
            fix: this._sessionFix,
            // Whether the capture was RUNNING when this was written, i.e.
            // whether a page that dies now died mid-capture. A Pause writes
            // false (stop() flushes after clearing isRunning), which is what
            // keeps a session the user paused from coming back on its own.
            capturing: this.isRunning,
            ...(this.native ? { clearedAtMs: this._clearedAtMs } : {}),
        });
    }

    // The journal holds what was heard, not what the user made of it. So an
    // edit is saved with the next checkpoint, and again for as long as a
    // rejection keeps changing what the windows count as.
    _matchesDue() {
        const saved = this._matchesSaved;
        if (!saved || saved.sessionId !== this.sessionId || !this.isRunning) return true;
        const now = this._nowMs();
        return now - saved.at >= MATCHES_SAVE_MS || this._rejectionUnsaved();
    }

    // No save yet from after the latest edit, and after the time a rejection
    // may go on changing what the windows count as.
    _rejectionUnsaved() {
        const saved = this._matchesSaved;
        return !!saved && saved.at - this._matchesEditedAt < (REJECT_COOLDOWN_SECONDS + 60) * 1000;
    }

    _clearResumeState() {
        return store.clearOpenLiveSession()
            .catch(e => console.warn('Could not clear session resume state:', e && e.message));
    }

    // Restores an unfinished session left behind by a reload, WITHOUT opening
    // the microphone. The user is offered Resume and Finish; listening again
    // is always a deliberate act, never something a page load does on its own.
    //
    // Single-flight: App.vue restores at launch and Session Tools does too on
    // its first load, often in the same tick. Two overlapping restores would
    // both assign the saved state, and the later one could land after the
    // first had already resumed — rewinding a running capture.
    restoreOpenSession() {
        if (this.sessionId) return Promise.resolve(true);
        if (this._restorePromise) return this._restorePromise;
        this._restorePromise = this._restoreOpenSession()
            .finally(() => { this._restorePromise = null; });
        return this._restorePromise;
    }

    async _restoreOpenSession() {
        const saved = await store.getOpenLiveSession();
        if (!saved || !saved.sessionId) return false;

        if (saved.matchesApart) {
            const apart = await store.getOpenLiveMatches();
            const own = apart && apart.sessionId === saved.sessionId ? apart : null;
            // Without them the journal is read from its beginning.
            saved.windowMatches = own ? own.windowMatches : [];
            saved.nativeCursor = own ? own.nativeCursor : 0;
        }

        // Strict: a read that FAILED must not be read as "the record is gone",
        // because the next line would then throw away recoverable state over a
        // transient disk error.
        const record = (await store.getLiveSessionsStrict())
            .find(s => s.id === saved.sessionId);

        // The resume state outlived the session record — the user deleted it
        // from their history in another tab, or a save never landed. Either
        // way there is nothing to resume into.
        //
        // A record with endedAt is FINISHED, and resuming it would reopen a
        // session the user has already closed — appending tonight's tunes to
        // last night's evening.
        if (!record || record.endedAt) {
            await this._clearResumeState();
            return false;
        }

        this.sessionId = saved.sessionId;
        this.sessionName = record.name || '';
        this.customName = !!record.customName;
        this.placeName = record.placeName || '';
        this._sessionStartedAt = saved.startedAt || record.startedAt || Date.now();
        this._lastActiveAt = saved.lastActiveAt || record.lastActiveAt || this._sessionStartedAt;
        this.elapsedSeconds = saved.elapsedSeconds || 0;
        this.options = saved.options || null;
        this._windowMatches = saved.windowMatches || [];
        this._lastSightingTuneId = saved.lastSightingTuneId ?? null;
        this._lastSavedTuneId = saved.lastSavedTuneId ?? null;
        this._sessionFix = saved.fix || null;
        this._hasPersisted = true;
        this.isRunning = false;
        this.isPaused = true;
        this._diedCapturing = saved.capturing === true;

        // Re-cluster from the matches where possible so a resumed session
        // keeps appending to the same rows. With no options (a session saved
        // by an older build) the stored tune list is still shown, but it can
        // only be finished, not extended — clustering needs the window and
        // step it was recorded with.
        if (this.options && this._windowMatches.length) {
            this._recluster();
            // Removals made on another device while this one was closed.
            this._dropRemoved(record.removedTunes);
        } else {
            this.detections = (record.tunes || []).map((tune, index) => ({
                ...tune,
                id: `restored-${index}`,
                averageScore: tune.bestScore,
                hits: 1,
                alternatives: [],
            }));
        }

        if (this.native) await this._restoreNative(saved)
            .catch(e => console.warn('Could not read what was heard meanwhile:', e && e.message));

        eventBus.$emit('liveAnalysisRestored', this.detections);
        return true;
    }

    // What the native recorder heard after the page's last save, whether it is
    // still at it or was closed as well.
    async _restoreNative(saved) {
        this._nativeCursor = saved.nativeCursor || 0;
        this._clearedAtMs = saved.clearedAtMs || 0;
        const windows = await this.native.journal(this.sessionId, this._nativeCursor);
        if (windows.length && this.options) {
            // For the links and sources; without the index they are only plainer.
            await Promise.race([ffBackend.indexReady(), new Promise(resolve => setTimeout(resolve, 10_000))]);
            await this._acceptNative(windows);
        }
        if (this.native.running && this.native.sessionId === this.sessionId) {
            this._diedCapturing = true;
            this._stillCapturing = true;
            this._lastActiveAt = Date.now();
        }
    }

    // App launch. Brings an unfinished session back so the session bar shows
    // it on every page, and — only when the app died MID-CAPTURE, recently —
    // resumes it, because that is a phone that went to sleep during a session
    // and was discarded by iOS, not a user who stopped.
    //
    // Returns { restored, resumed, error }. Never throws: a failed restore or
    // a refused microphone leaves the session paused, which the bar offers
    // to resume with one tap.
    //
    // `indexReady` resolves true once the tune index can answer queries;
    // a session configured to save audio can resume before that point.
    async restoreOnLaunch(options) {
        const result = await this._restoreOnLaunch(options);
        // Not after a failed read: what looks unknown then may be a session.
        if (this.native && !(result.error && !result.restored)) {
            await this._settleNative().catch(e => console.warn('Could not tidy up after the recorder:', e && e.message));
        }
        return result;
    }

    async _restoreOnLaunch({ indexReady = null } = {}) {
        let restored = false;
        try {
            restored = await this.restoreOpenSession();
        } catch (e) {
            console.warn('Could not check for an unfinished session:', e && e.message);
            return { restored: false, resumed: false, error: (e && e.message) || String(e) };
        }
        if (!restored || this.isRunning) return { restored, resumed: false };
        if (!this._diedCapturing || !this.canResume()) return { restored, resumed: false };
        if (Date.now() - (this._lastActiveAt || 0) > AUTO_RESUME_WINDOW_MS) {
            return { restored, resumed: false };
        }

        const sessionId = this.sessionId;
        if (!this._stillCapturing && !store.userSettings.recordSessionAudio && indexReady && !(await indexReady())) return { restored, resumed: false };
        // The user may have closed, deleted or resumed it while we waited.
        if (this.sessionId !== sessionId || this.isRunning) return { restored, resumed: false };

        try {
            await this.start(this.options.windowSeconds, this.options.stepSeconds);
        } catch (e) {
            // On iOS a microphone may not open without a tap. The session is
            // kept, paused, exactly as a manual Resume failure leaves it.
            return { restored, resumed: false, error: (e && e.message) || String(e) };
        }
        eventBus.$emit('liveAnalysisAutoResumed', { sessionId });
        return { restored, resumed: true };
    }

    // Whether the open session is recent enough that continuing it is what the
    // user meant. See RESUME_WINDOW_MS.
    isRecentEnoughToResume() {
        if (!this.sessionId) return false;
        if (this.isRunning) return true;
        const lastActive = this._lastActiveAt || this._sessionStartedAt || 0;
        return Date.now() - lastActive <= RESUME_WINDOW_MS;
    }

    // The one-tap "Follow session" entry point, which must always end on the
    // score whatever state it finds:
    //
    //   nothing open  → start a session
    //   paused, recent → resume it
    //   paused, stale  → save it, start a separate one
    //   already running → nothing to do
    //
    // A stale session is FINISHED rather than abandoned, and the new one only
    // starts once that has actually been written — resuming into a fresh
    // session while the old one failed to save would be the one way to lose it.
    async startForFollow(windowSeconds, stepSeconds) {
        if (this.isRunning) return { ok: true };

        if (this.sessionId && !this.isRecentEnoughToResume()) {
            const result = await this.finish();
            if (!result.ok) return result;
        }

        await this.start(windowSeconds, stepSeconds);
        return { ok: true };
    }

    // Whether a restored session can actually keep clustering, or can only be
    // read and finished.
    canResume() {
        return !!this.sessionId && !!this.options;
    }

    _sleepCancellable(ms) {
        return new Promise(resolve => {
            const id = setTimeout(resolve, ms);
            this._cancelSleep = () => {
                clearTimeout(id);
                this._cancelSleep = null;
                resolve();
            };
        });
    }
}

export default new LiveAnalysisService();
