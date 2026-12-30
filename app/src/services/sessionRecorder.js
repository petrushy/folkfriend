// Records the session audio in parallel with detection.
//
// MediaRecorder is attached to the same MediaStream the analysis pipeline is
// reading, so recording is genuinely parallel: the ScriptProcessor path in
// mic.js is untouched, and encoding costs effectively nothing because the
// platform does it in hardware.
//
// The unit of recording is a TRACK: one continuous MediaRecorder run. A session
// has one per listening stretch — a Pause ends one, a Resume starts the next,
// and so does a microphone that had to be reacquired after the OS handed it to
// another app. Two tracks cannot be concatenated into one file (each carries
// its own container header), which is why a clip never spans them.
//
// Within a track, chunks arrive every TIMESLICE_MS and are grouped into
// segments checkpointed during capture and sealed on close. See sessionAudioStore.js for why.
//
// ---- the audio clock -------------------------------------------------------
//
// `audioSeconds` is the position in the recording, and it is what detections
// are stamped with. It deliberately does NOT come from liveAnalysis's
// elapsedSeconds, which is a setInterval tick: that drifts (it is throttled
// whenever the tab is occluded, and the error accumulates over three hours),
// and it keeps counting through a microphone outage during which no audio was
// recorded at all — so every marker after the outage would be shifted.
//
// This clock instead advances only while a track is actually recording, and is
// measured as a single subtraction from that track's origin rather than by
// accumulating ticks. So it agrees with the recording by construction: time the
// recorder did not capture is time the clock did not count.

import micService from './mic.js';
import eventBus from '@/eventBus.js';
import {
    SEGMENT_SECONDS,
    TIMESLICE_MS,
    DEFAULT_BITRATE_KBPS,
    pickMimeType,
    plausibleRecordedMimeType,
    createManifest,
    putManifest,
    patchManifest,
    appendSegment,
    readManifest,
    probeManifest,
    deleteSessionAudio,
    headroomBytes,
    pruneSegments,
} from './sessionAudioStore.js';
import { noteWindow, prunableSegments, settledBefore } from '@/js/audioKeep.mjs';

// The earliest position at which new audio may safely begin.
//
// NOT simply manifest.totalSeconds. When a segment cannot be stored the clock
// steps past it deliberately, so the recording has a hole — and detections were
// stamped with timestamps INSIDE that hole. Restarting at the end of the last
// saved segment would hand those timestamps to audio recorded afterwards, and
// every tune from the lost interval would play something unrelated.
//
// `clockFloor` is the durable record of that, and it only ever increases. The
// `stopped` marker cannot serve: it is cleared on the next resume so recording
// can be retried, and a second reload would then lose the hole entirely.
function storedClockFloor(manifest) {
    if (!manifest) return 0;
    return Math.max(
        manifest.totalSeconds || 0,
        manifest.clockFloor || 0,
        (manifest.stopped && manifest.stopped.atSeconds) || 0,
    );
}

function now() {
    return (typeof performance !== 'undefined' && performance.now)
        ? performance.now()
        : Date.now();
}

class SessionRecorder {
    constructor() {
        this.sessionId = null;
        this.mimeType = null;
        this.bitsPerSecond = 0;
        // How many channels the current track is recording, or null when the
        // browser will not report it. Taken from the track, never from the
        // setting — see micService.recordingChannelCount.
        this.channels = null;
        this.isRecording = false;
        // Why recording ended early, when it did:
        //
        //   'storage'             — ran out of room; retried on the next Resume
        //   'encoder'             — the encoder failed or refused
        //   'unsupported'         — this BROWSER cannot record at all
        //   'manifest-unsupported'— this SESSION's recording was written by a
        //                           newer build; recording works here
        //   'unreadable'          — this session's recording could not be read
        //   'exists'              — refused to create over an existing recording
        //
        // Only 'unsupported' is silent in the UI, because nothing was ever
        // promised on a browser that cannot record. Every other value is
        // something the user needs told: a recording that quietly stops
        // halfway through an evening is indistinguishable from a bug.
        this.stoppedReason = null;
        this.error = '';

        this._recorder = null;
        this._streamGeneration = -1;
        this._transition = null;

        // Audio time (seconds) already committed by finished tracks.
        this._committedSeconds = 0;
        // Audio time at the end of the last chunk received, i.e. where the next
        // chunk starts.
        this._chunkCursorSeconds = 0;
        this._trackStartedPerf = 0;
        // When the last chunk actually arrived. audioSeconds extrapolates from
        // here, not from the track's start — see the getter.
        //
        // null rather than 0, and every check tests for null: performance.now()
        // legitimately reads 0 at the very start of a page, and a truthiness
        // guard then throws away the first chunk's duration on every track.
        this._lastChunkPerf = null;
        this._trackIndex = 0;
        this._trackStartSeconds = 0;
        // Which track the currently wired ondataavailable belongs to, so a
        // chunk arriving from a recorder we have already replaced cannot be
        // filed against the new one.
        this._trackIndexActive = -1;

        this._segmentIndex = 0;
        this._checkpointAt = 0;
        this._pending = [];          // chunks awaiting a segment write
        this._pendingBytes = 0;
        this._pendingStartSeconds = 0;
        this._initBlob = null;

        this.bytes = 0;
        this._writeChain = Promise.resolve();
        // What the manifest currently claims, so _recordActualFormat() writes
        // only when the encoder actually disagreed with the request.
        this._manifestMimeType = null;
        this._manifestBitsPerSecond = 0;
        this._manifestChannels = null;

        // Stretches of the recording the user silenced, in audio-clock
        // seconds. The last entry has `to: null` while a mute is still open.
        // Stored so the player can show them: seeking to a tune and getting
        // silence with no explanation is indistinguishable from a bug.
        this.mutedRanges = [];

        // ---- "tunes only" ----------------------------------------------
        //
        // Set by liveAnalysis from userSettings.sessionAudioTunesOnly every
        // cycle, so turning it on or off takes effect on the running session.
        // The EVIDENCE below is gathered either way: turning the option on
        // part way through an evening can then still clear the break before.
        this.keepTunesOnly = false;
        // In audio-clock seconds. See js/audioKeep.mjs for what each means.
        this.keepRanges = [];
        this.analysedRanges = [];
        // The newest analysed window's stamp, and the longest window seen —
        // together they say how far back a window not yet analysed can reach.
        this._analysedTo = null;
        this._windowSeconds = 0;
        // Whether the ranges above have changed since they were last written.
        this._rangesDirty = false;
        // Audio deleted as breaks this session, for the UI.
        this.prunedBytes = 0;
        this.prunedSeconds = 0;
    }

    // ---- "tunes only" --------------------------------------------------------

    // One analysed window, reported by liveAnalysis after each cycle with the
    // stamp it read when the window's PCM was taken. `music` is whether its
    // best match sounded like a tune — see MUSIC_EVIDENCE_MIN_SCORE.
    //
    // Never deletes anything itself. Pruning only runs in the write chain,
    // after a segment is committed, so it is serialised with the appends whose
    // manifest it rewrites.
    noteAnalysed(stampSeconds, { music = false, windowSeconds = 0 } = {}) {
        if (!this.sessionId || typeof stampSeconds !== 'number' || !Number.isFinite(stampSeconds)) return;
        const before = this.keepRanges;
        const next = noteWindow(
            { keepRanges: this.keepRanges, analysedRanges: this.analysedRanges },
            stampSeconds, { music, windowSeconds });
        this.keepRanges = next.keepRanges;
        this.analysedRanges = next.analysedRanges;
        this._analysedTo = Math.max(this._analysedTo ?? -Infinity, stampSeconds);
        this._windowSeconds = Math.max(this._windowSeconds, windowSeconds || 0);
        this._rangesDirty = true;
        // Evidence of music is written straight away rather than waiting for
        // the next segment. After a reload, coverage on disk with the music
        // that covered it missing would read as a break and delete a tune's
        // lead-in; coverage on disk WITHOUT its keep is the one state that
        // must never exist. Coverage that runs ahead of the stored keep is
        // only ever followed by silence, which is the truth.
        if (music && JSON.stringify(before) !== JSON.stringify(this.keepRanges)) {
            this._persistRanges();
        }
    }

    _rangesPatch() {
        return {
            keepRanges: this.keepRanges.map(r => ({ ...r })),
            analysedRanges: this.analysedRanges.map(r => ({ ...r })),
        };
    }

    _persistRanges() {
        if (!this.sessionId) return;
        this._rangesDirty = false;
        patchManifest(this.sessionId, this._rangesPatch())
            .catch(e => console.warn('Could not record which audio to keep:', e && e.message));
    }

    // Deletes the stored segments the evidence says were a break. Queued on
    // the write chain; `final` is the end of the session, where no later
    // window can claim anything.
    _queuePrune({ final = false } = {}) {
        const sessionId = this.sessionId;
        if (!sessionId) return this._writeChain;
        this._writeChain = this._writeChain.then(() => this._prune(sessionId, final))
            .catch(e => console.warn('Could not remove the break from the recording:', e && e.message));
        return this._writeChain;
    }

    async _prune(sessionId, final) {
        if (this.sessionId !== sessionId || !this.keepTunesOnly) return;
        const manifest = await readManifest(sessionId);
        if (!manifest) return;
        const indices = prunableSegments(manifest.segments, {
            keepRanges: this.keepRanges,
            analysedRanges: this.analysedRanges,
            settledBeforeSeconds: final
                ? Infinity
                : settledBefore(this._analysedTo, this._windowSeconds),
        });
        if (!indices.length) return;
        // The ranges ride the same write: the decision and its grounds land
        // together or not at all.
        this._rangesDirty = false;
        const next = await pruneSegments(sessionId, indices, this._rangesPatch());
        if (!next) return;
        const removed = manifest.segments.filter(s => indices.includes(s.index));
        this.prunedBytes += removed.reduce((n, seg) => n + (seg.bytes || 0), 0);
        this.prunedSeconds += removed.reduce((n, seg) => n + (seg.durationSeconds || 0), 0);
        this.bytes = next.bytes;
        this._emit();
    }

    _resetKeepState(manifest = null) {
        this.keepRanges = manifest && Array.isArray(manifest.keepRanges)
            ? manifest.keepRanges.map(r => ({ ...r })) : [];
        this.analysedRanges = manifest && Array.isArray(manifest.analysedRanges)
            ? manifest.analysedRanges.map(r => ({ ...r })) : [];
        // Not restored: the newest stamp only matters for windows still to
        // come, and those are later than anything stored.
        this._analysedTo = null;
        this._windowSeconds = 0;
        this._rangesDirty = false;
        this.prunedBytes = 0;
        this.prunedSeconds = 0;
    }

    // ---- mute --------------------------------------------------------------
    //
    // Silences what is RECORDED while leaving capture — and therefore tune
    // detection — running. See micService's recording branch for how.

    get muteSupported() { return micService.recordingMuteSupported; }

    get muted() { return micService.recordingMuted; }

    // Audio-clock seconds spent muted so far, so the UI can show how long a
    // mute has been running. A mute the user forgot about is the failure mode
    // of a manual control, and the only defence is making it visible.
    get mutedSeconds() {
        const now = this.audioSeconds || 0;
        return this.mutedRanges.reduce(
            (total, range) => total + (Math.min(range.to ?? now, now) - range.from), 0);
    }

    // Returns the state actually reached: false on a browser that cannot clone
    // the capture track, where the control is unavailable and the caller must
    // say so rather than appear to have muted.
    setMuted(muted) {
        if (!this.sessionId || !this.muteSupported) return false;
        const applied = micService.setRecordingMuted(muted);
        this._markMuteRange(applied);
        this._emit();
        return applied;
    }

    _markMuteRange(muted) {
        const at = this.audioSeconds || 0;
        const open = this.mutedRanges[this.mutedRanges.length - 1];
        if (muted) {
            if (open && open.to === null) return;   // already open
            this.mutedRanges.push({ from: at, to: null });
        } else if (open && open.to === null) {
            open.to = Math.max(at, open.from);
        }
        this._persistMuteRanges();
    }

    // Closes a mute that is still open, at the end of the recorded audio.
    // Without this a session finished while muted stores an open-ended range,
    // and the player would grey out everything after it for ever.
    _closeOpenMuteRange() {
        const open = this.mutedRanges[this.mutedRanges.length - 1];
        if (!open || open.to !== null) return;
        open.to = Math.max(this._chunkCursorSeconds, open.from);
        this._persistMuteRanges();
    }

    _persistMuteRanges() {
        if (!this.sessionId) return;
        patchManifest(this.sessionId, { mutedRanges: this.mutedRanges.map(r => ({ ...r })) })
            .catch(e => console.warn('Could not record muted ranges:', e && e.message));
    }

    // Whether this browser can record at all. Null mime means no MediaRecorder;
    // the feature then reports itself unavailable rather than failing later.
    get available() {
        return this._mimeType() !== null;
    }

    _mimeType() { return this._native ? 'audio/aac' : pickMimeType(); }

    get isActive() { return !!this.sessionId; }

    // Position in the recording, in seconds. Null when nothing is being
    // recorded — which is what stops liveAnalysis stamping detections with a
    // clock that is not advancing.
    get audioSeconds() {
        if (!this.sessionId) return null;
        if (!this.isRecording) return this._chunkCursorSeconds;
        if (this._native) return Math.max(this._chunkCursorSeconds, this._native.audioSeconds || 0);
        // Estimate from delivered chunks, with bounded extrapolation while
        // waiting for the next event. MediaRecorder events do not establish
        // exact encoded duration; playback measures the media separately.
        const sinceChunk = this._lastChunkPerf === null ? 0 : (now() - this._lastChunkPerf) / 1000;
        return this._chunkCursorSeconds + Math.min(sinceChunk, (TIMESLICE_MS * 2) / 1000);
    }

    get recordingWarning() {
        if (!this.isRecording || this._native) return '';
        if (now() - this._lastChunkPerf > 10000) return 'No new audio received for over 10 seconds.';
        if (now() - this._lastSavedPerf > 15000) return 'Audio has not been saved for over 15 seconds.';
        return '';
    }

    _emit() {
        eventBus.$emit('sessionAudioState', {
            sessionId: this.sessionId,
            active: this.isActive,
            recording: this.isRecording,
            seconds: this.audioSeconds || 0,
            bytes: this.bytes,
            stoppedReason: this.stoppedReason,
            error: this.error,
            muted: this.muted,
            muteSupported: this.muteSupported,
            mutedSeconds: this.mutedSeconds,
            channels: this.channels,
            tunesOnly: this.keepTunesOnly,
            prunedBytes: this.prunedBytes,
            prunedSeconds: this.prunedSeconds,
        });
    }

    // ---- session lifecycle -------------------------------------------------

    // Opens the audio side of a session. Never throws: recording is the
    // expendable half of a session, and a browser that cannot encode, or a disk
    // with no room, must not stop the user logging their tunes.
    // Hold a separate writer lock across all checkpoints, including pause.
    // Atomic segment ownership checks still apply where locks are unavailable.
    async _open(sessionId, start, hold = true) {
        if (!sessionId) return false;
        if (this.sessionId === sessionId) return start();
        if (this.sessionId) await this.end();
        const locks = typeof navigator !== 'undefined' && navigator.locks;
        if (!locks || !locks.request) return start();
        return new Promise((resolve, reject) => {
            let entered = false;
            const request = locks.request('folkfriend-recorder:' + sessionId, { ifAvailable: true }, async lock => {
                entered = true;
                if (!lock) {
                    this.stoppedReason = 'busy';
                    this.error = 'This session is recording in another tab.';
                    this._emit();
                    resolve(false);
                    return;
                }
                const held = new Promise(release => { this._releaseWriter = () => { release(); return request; }; });
                try {
                    const opened = await start();
                    resolve(opened);
                    if (opened && hold) await held;
                } finally {
                    this._releaseWriter = null;
                }
            }).catch(error => {
                if (entered) reject(error);
                else resolve(start()); // Web Locks denied. IndexedDB still checks ownership.
            });
        });
    }

    begin(sessionId, options) {
        return this._open(sessionId, () => this._begin(sessionId, options));
    }

    async _begin(sessionId, { bitrateKbps = DEFAULT_BITRATE_KBPS } = {}) {
        if (!sessionId) return false;
        if (this.sessionId === sessionId) return true;
        await this.end();

        const mimeType = this._mimeType();
        if (mimeType === null) {
            this.stoppedReason = 'unsupported';
            this.error = 'This browser cannot record audio.';
            this._emit();
            return false;
        }

        // begin() CREATES, and creating over an existing recording destroys it.
        // Held here rather than only at the caller, so no future caller can
        // reintroduce it: anything but genuine absence is refused.
        const probe = await probeManifest(sessionId);
        if (probe.state !== 'absent') {
            this.stoppedReason = { ok: 'exists', unsupported: 'manifest-unsupported' }[probe.state]
                || probe.state;
            this.error = 'This session already has a recording; not starting a new one over it.';
            this._emit();
            return false;
        }

        this.sessionId = sessionId;
        this.mimeType = mimeType;
        this.bitsPerSecond = Math.round(bitrateKbps * 1000);
        this.channels = null;
        this.stoppedReason = null;
        this.error = '';
        this._committedSeconds = 0;
        this._chunkCursorSeconds = 0;
        this._trackIndex = 0;
        this._segmentIndex = 0;
        this.bytes = 0;
        this.mutedRanges = [];
        this._resetKeepState();
        // A NEW session starts recording. Carrying a mute over from the
        // previous one would silently lose an evening's audio to a button
        // pressed hours earlier — and unlike the resume case below, nothing on
        // screen would connect the two.
        micService.setRecordingMuted(false);
        this._resetPending();

        // Refuse before spending anything if there is no room. Starting and
        // dying two minutes later wastes the writes and tells the user less.
        const headroom = await headroomBytes();
        if (headroom !== null && headroom <= 0) {
            this.sessionId = null;
            this.stoppedReason = 'storage';
            this.error = 'Not enough free storage to record audio.';
            this._emit();
            return false;
        }

        try {
            await putManifest(sessionId, createManifest({
                sessionId,
                mimeType,
                bitsPerSecond: this.bitsPerSecond,
            }));
            this._manifestMimeType = mimeType;
            this._manifestBitsPerSecond = this.bitsPerSecond;
            this._manifestChannels = null;
        } catch (e) {
            this.sessionId = null;
            this.stoppedReason = 'storage';
            this.error = `Could not start recording: ${(e && e.message) || e}`;
            this._emit();
            return false;
        }

        this._emit();
        return true;
    }

    // Picks an existing session's audio back up after a reload or a Resume, so
    // the clock continues from where the stored audio ends rather than
    // restarting at zero and overwriting it.
    resume(sessionId, options) {
        return this._open(sessionId, () => this._resume(sessionId, options));
    }

    async _resume(sessionId, { bitrateKbps = DEFAULT_BITRATE_KBPS } = {}) {
        if (!sessionId) return false;
        // Already ours — an ordinary Pause → Resume, where stop() left the
        // session open. Still clear a storage stop: the user has had a chance
        // to free space, and leaving it latched means ensureRecording() refuses
        // for the rest of the session with nothing on screen explaining why.
        // The reset below is not reached on this path, which is what made the
        // ordinary pause/resume case behave differently from a reload.
        if (this.sessionId === sessionId) {
            // Belt and braces against the clock having been left behind by any
            // path that ended a track without committing it. Reading what is
            // actually stored is the only authority on where new audio may
            // safely begin: anything earlier overwrites the timeline of
            // segments that already exist.
            await this._adoptStoredClock(sessionId);
            await patchManifest(sessionId, { finalizedAt: null });
            this._clearStorageStop();
            return true;
        }

        const probe = await probeManifest(sessionId);
        // Only genuine ABSENCE may create a manifest. A read that failed, or a
        // manifest from a build this one does not understand, must never be
        // written over: begin() would replace it with an empty one and orphan
        // every segment of an existing recording.
        if (probe.state === 'unreadable' || probe.state === 'unsupported') {
            // NOT 'unsupported' — that reason already means "this browser
            // cannot record at all", which the session bar deliberately does
            // not report because nothing was ever promised. This is a
            // different claim entirely: recording works here, and is off for
            // this one session for a reason the user can act on.
            this.stoppedReason = probe.state === 'unsupported'
                ? 'manifest-unsupported'
                : probe.state;
            this.error = probe.state === 'unreadable'
                ? 'Could not read this session\'s existing recording, so nothing further is being recorded.'
                : 'This session\'s recording was made by a newer version of the app, so nothing further is being recorded.';
            this._emit();
            return false;
        }
        if (probe.state === 'absent') return this._begin(sessionId, { bitrateKbps });
        const manifest = probe.manifest;

        const mimeType = this._mimeType();
        if (mimeType === null) return false;

        // Clear completion before allowing capture to resume. Keep track startup
        // synchronous so shutdown cannot race an extra storage await there.
        await patchManifest(sessionId, { finalizedAt: null });
        this.sessionId = sessionId;
        // Keep recording in the container the existing tracks are in. A session
        // whose segments were half MP4 and half WebM could not be exported as
        // anything.
        this.mimeType = this._native ? mimeType : manifest.mimeType || mimeType;
        this._manifestMimeType = manifest.mimeType || null;
        this._manifestBitsPerSecond = manifest.bitsPerSecond || 0;
        this._manifestChannels = manifest.channels || null;
        this.channels = null;
        this.bitsPerSecond = Math.round(bitrateKbps * 1000);
        // A new listening stretch gets a fresh chance, even after a stop for
        // storage: the user may well have deleted something in between, and the
        // per-write headroom check will stop it again within a segment if not.
        // Leaving it latched would mean a session that once ran out of space
        // could never record again, with nothing on screen explaining why.
        this.stoppedReason = null;
        this.error = '';
        if (manifest.stopped) {
            patchManifest(sessionId, { stopped: null })
                .catch(e => console.warn('Could not clear audio stop marker:', e && e.message));
        }
        this._committedSeconds = storedClockFloor(manifest);
        this._chunkCursorSeconds = this._committedSeconds;
        this._trackIndex = manifest.tracks.reduce((max, t) => Math.max(max, t.index + 1), 0);
        this._segmentIndex = manifest.segments.reduce((max, s) => Math.max(max, s.index + 1), 0);
        this.bytes = manifest.bytes || 0;
        this.mutedRanges = Array.isArray(manifest.mutedRanges)
            ? manifest.mutedRanges.map(r => ({ ...r }))
            : [];
        this._resetKeepState(manifest);
        this._resetPending();

        // A session that was muted when the app was closed comes back MUTED.
        // The two errors are not symmetric: resuming un-muted records a
        // conversation the user believes is private and cannot be undone,
        // while resuming muted loses audio the user can see is being lost —
        // the bar says so, with the elapsed muted time.
        const open = this.mutedRanges[this.mutedRanges.length - 1];
        micService.setRecordingMuted(!!(open && open.to === null));

        this._emit();
        return true;
    }

    // Never lets the clock sit behind what is on disk.
    async _adoptStoredClock(sessionId) {
        const manifest = await readManifest(sessionId);
        // A failed extension may have left a shorter checkpoint committed.
        // Never reuse its index when recording resumes on a fresh track.
        if (manifest) this._segmentIndex = manifest.segments.reduce(
            (next, segment) => Math.max(next, segment.index + 1), this._segmentIndex);
        const safe = Math.max(
            this._committedSeconds, this._chunkCursorSeconds, storedClockFloor(manifest));
        this._committedSeconds = safe;
        this._chunkCursorSeconds = safe;
    }

    // Gives a recording that ran out of space another go. Only 'storage' is
    // cleared: 'unsupported' and 'encoder' say something about the browser, not
    // about a condition the user can change between two taps.
    _clearStorageStop() {
        if (this.stoppedReason !== 'storage') return;
        this.stoppedReason = null;
        this.error = '';
        const sessionId = this.sessionId;
        if (sessionId) {
            // `stopped` only. clockFloor records where the recording actually
            // reached and must survive every retry.
            patchManifest(sessionId, { stopped: null })
                .catch(e => console.warn('Could not clear audio stop marker:', e && e.message));
        }
        this._emit();
    }

    // Stops recording, keeping everything written so far. This is Pause: the
    // session stays open and a later ensureRecording() opens a fresh track.
    async stop() {
        await this._stopTrack();
        this._emit();
    }

    // Closes the audio side of the session entirely.
    async end(restoredId = null) {
        if (!this.sessionId) {
            if (!restoredId) return;
            // Finish after a reload may never have opened the microphone.
            // Take the same writer lock before sealing the recovered tail.
            if (this._native) await this._drainNative(restoredId);
            const sealed = await this._open(restoredId, () =>
                patchManifest(restoredId, { finalizedAt: Date.now() }), false);
            if (sealed) eventBus.$emit('sessionAudioState', { sessionId: restoredId, recording: false });
            return;
        }
        await this._stopTrack();
        this._closeOpenMuteRange();
        // Last, after the final segment is queued: nothing analysed later can
        // claim anything now. Audio after the last analysed window is not
        // covered and so is kept — it was not judged.
        this._queuePrune({ final: true });
        await this._writeChain.catch(() => {});
        if (this._rangesDirty) {
            await patchManifest(this.sessionId, this._rangesPatch())
                .catch(e => console.warn('Could not record which audio to keep:', e && e.message));
        }
        await patchManifest(this.sessionId, { finalizedAt: Date.now() });
        if (this._releaseWriter) await this._releaseWriter();
        this.sessionId = null;
        this.mimeType = null;
        this.channels = null;
        this.stoppedReason = null;
        this.error = '';
        this.bytes = 0;
        this.mutedRanges = [];
        this._resetKeepState();
        micService.setRecordingMuted(false);
        this._emit();
    }

    // Tears the recording down and deletes it. For a session the user has
    // deleted: keeping its audio would be both a privacy failure and the
    // largest single thing in storage with nothing referencing it.
    async discard(sessionId = this.sessionId) {
        if (!sessionId) return;
        if (this.sessionId === sessionId) await this.end();
        await deleteSessionAudio(sessionId);
    }

    // ---- the iOS app's own recorder ----------------------------------------
    //
    // There the audio is recorded natively, so that it goes on while the phone
    // is locked: stereo AAC in one-minute files (ios/App/App/AACSegments.swift),
    // cut from one continuous encoder. Its frames carry their own headers, so
    // a track is stored like an imported AAC file (`wholeFile`), which already
    // plays, exports and backs up piece by piece.
    //
    // A native file is deleted only after it is stored here. The native side
    // also decides which track number and position a new recording gets, since
    // it alone knows of audio this page has not read yet.
    useNative(native) {
        this._native = native;
        // How long the next recording may run by itself ("record this tune"
        // with the phone locked). Null for the whole session.
        this.limitSeconds = null;
        native.on('segment', () => { if (this.sessionId) this._queueDrain(); });
        native.on('status', status => this._nativeStatus(status));
    }

    _ensureNative() {
        // Asked again while recording only to change how long it may go on:
        // the rest of the session was wanted after all.
        if (this.isRecording && this._native.recording && this._limitGiven === this.limitSeconds) {
            return Promise.resolve(true);
        }
        this._transition = this._startNative().finally(() => { this._transition = null; });
        return this._transition;
    }

    async _startNative() {
        const sessionId = this.sessionId;
        const limit = this.limitSeconds;
        let recording;
        try {
            recording = await this._native.startRecording({
                trackIndex: this._trackIndex,
                startSeconds: this._committedSeconds,
                bitsPerChannel: this.bitsPerSecond,
                muted: micService.recordingMuted,
                ...(limit ? { limitSeconds: limit } : {}),
            });
        } catch (e) {
            const message = (e && e.message) || String(e);
            if (this.sessionId === sessionId) this._fail(e && e.code === 'storage' ? 'storage' : 'encoder', message);
            return false;
        }
        if (!recording || this.sessionId !== sessionId) return false;
        this._limitGiven = limit;
        this._trackIndexActive = recording.trackIndex;
        this._trackIndex = recording.trackIndex + 1;
        this._chunkCursorSeconds = Math.max(this._chunkCursorSeconds, recording.startSeconds);
        this._committedSeconds = this._chunkCursorSeconds;
        this.channels = recording.channels;
        this.isRecording = true;
        // Still running from before this page was loaded: what it does is the truth.
        if (recording.muted !== micService.recordingMuted) this.setMuted(recording.muted);
        this._recordActualFormat();
        this._queueDrain();
        this._emit();
        return true;
    }

    async _stopNative() {
        if (this._transition) await this._transition;
        const at = this.audioSeconds || 0;
        this.isRecording = false;
        const end = await this._native.stopRecording().catch(e => {
            console.warn('Could not stop the recording:', e && e.message);
            return null;
        });
        this._chunkCursorSeconds = Math.max(this._chunkCursorSeconds, end === null ? at : end);
        this._committedSeconds = this._chunkCursorSeconds;
        this._trackIndexActive = -1;
        this._queueDrain();
    }

    // The native recorder stopped by itself, perhaps while the page slept.
    _nativeStatus(status) {
        const ended = status.recordingEnded;
        if (!this.isRecording || this._transition || status.recording || !ended ||
            ended.sessionId !== this.sessionId) return;
        this._chunkCursorSeconds = Math.max(this._chunkCursorSeconds, ended.endSeconds);
        this._committedSeconds = this._chunkCursorSeconds;
        this._queueDrain();
        if (ended.reason === 'limit') {
            this.isRecording = false;
            this._trackIndexActive = -1;
            this._emit();
        } else {
            this._fail(ended.reason, ended.message);
        }
    }

    _queueDrain() {
        const sessionId = this.sessionId;
        this._writeChain = this._writeChain
            .then(() => this._drainNative(sessionId))
            .catch(e => console.warn('Could not store recorded audio yet:', e && e.message));
        return this._writeChain;
    }

    // Moves what the native recorder has finished into the app's storage. What
    // does not fit stays where it is, for the next try.
    async _drainNative(sessionId) {
        const waiting = await this._native.segments(sessionId);
        if (!waiting.length) return;
        const probe = await probeManifest(sessionId);
        if (probe.state === 'absent') {
            await putManifest(sessionId, createManifest({
                sessionId, mimeType: 'audio/aac', channels: waiting[0].channels,
            }));
        } else if (probe.state !== 'ok') {
            throw new Error('this session\'s recording cannot be read');
        }
        for (const segment of waiting) {
            const manifest = await readManifest(sessionId);
            const known = [...manifest.segments, ...(manifest.pruned || [])];
            // Stored already, by a page that died before it could say so.
            const stored = known.some(s => s.trackIndex === segment.trackIndex &&
                Math.abs(s.startSeconds - segment.startSeconds) < 0.01);
            if (!stored) {
                const headroom = await headroomBytes();
                if (headroom !== null && headroom < segment.bytes) {
                    if (this.sessionId === sessionId) this._fail('storage', 'Ran out of free storage — audio recording stopped.');
                    return;
                }
                const bytes = await this._native.readSegment(segment);
                const own = this.sessionId === sessionId;
                const next = await appendSegment(sessionId, {
                    index: known.reduce((n, s) => Math.max(n, s.index + 1), own ? this._segmentIndex : 0),
                    trackIndex: segment.trackIndex,
                    startSeconds: segment.startSeconds,
                    durationSeconds: segment.durationSeconds,
                    bytes: segment.bytes,
                    chunks: [{ startSeconds: segment.startSeconds, bytes: segment.bytes }],
                    blob: new Blob([bytes], { type: 'audio/aac' }),
                }, {
                    index: segment.trackIndex,
                    startSeconds: segment.trackStartSeconds,
                    durationSeconds: segment.startSeconds + segment.durationSeconds - segment.trackStartSeconds,
                    init: null,
                    wholeFile: true,
                    // Recorded here rather than imported: made of many files,
                    // and as long as an evening. See js/sessionExport.mjs.
                    live: true,
                    mimeType: 'audio/aac',
                    bitsPerSecond: Math.round(segment.bytes * 8 / segment.durationSeconds),
                    channels: segment.channels,
                }, own ? this._rangesPatch() : null);
                if (own) {
                    this._segmentIndex = next.segments.reduce((n, s) => Math.max(n, s.index + 1), this._segmentIndex);
                    this._rangesDirty = false;
                    this.bytes = next.bytes;
                }
            }
            await this._native.releaseSegment(sessionId, segment.name);
            if (this.sessionId === sessionId) {
                this._emit();
                await this._prune(sessionId, false);
            }
        }
    }

    // Audio left behind for a session that is not open: the app was closed, or
    // there was no room.
    async recoverNative(sessionId) {
        await this._drainNative(sessionId);
        const probe = await probeManifest(sessionId);
        if (probe.state === 'ok' && !probe.manifest.finalizedAt) await patchManifest(sessionId, { finalizedAt: Date.now() });
    }

    // ---- track lifecycle ---------------------------------------------------

    // Called once per analysis cycle, next to micService.ensureMicHealthy().
    // Starts a track when there is none, and replaces one whose stream has been
    // rebuilt underneath it — a microphone reacquired after the OS took it
    // leaves the old MediaRecorder attached to a dead stream, silently
    // recording nothing for the rest of the evening.
    ensureRecording() {
        if (!this.sessionId || this.stoppedReason) return Promise.resolve(false);
        if (this._encoderStop) return Promise.resolve(false);
        if (this._transition) return this._transition;
        if (this._native) return this._ensureNative();

        const stream = micService.recordingStream;
        if (!stream) return Promise.resolve(false);

        const healthy = this._recorder &&
            this._recorder.state === 'recording' &&
            this._streamGeneration === micService.streamGeneration;
        if (healthy) return Promise.resolve(true);

        this._transition = (async () => {
            await this._stopTrack();
            return this._startTrack(stream);
        })().finally(() => { this._transition = null; });
        return this._transition;
    }

    async _startTrack(stream) {
        const Recorder = globalThis.MediaRecorder;
        if (!Recorder || !stream) return false;

        const trackIndex = this._trackIndex++;
        this._trackStartSeconds = this._committedSeconds;
        this._chunkCursorSeconds = this._committedSeconds;
        this._trackStartedPerf = now();
        this._lastSavedPerf = now();
        // Nothing has been recorded on this track yet, so there is nothing to
        // extrapolate from until the first chunk lands.
        this._lastChunkPerf = now();
        this._initBlob = null;
        this._resetPending();

        try {
            const options = { mimeType: this.mimeType || undefined };
            if (this.bitsPerSecond) options.audioBitsPerSecond = this.bitsPerSecond;
            this._recorder = new Recorder(stream, options);
        } catch (e) {
            // A mimeType the browser advertised but will not instantiate.
            // Falling back to its default container is better than no recording.
            try {
                this._recorder = new Recorder(stream);
                this.mimeType = plausibleRecordedMimeType(
                    this._recorder.mimeType, this.mimeType);
            } catch (e2) {
                this._fail('encoder', `Could not start recording: ${(e2 && e2.message) || e2}`);
                return false;
            }
        }

        // What the encoder settled on, which is not necessarily what was asked
        // for — same rule as micService.appliedAudioSettings. Recorded so the
        // Settings readout can show the truth rather than the request.
        if (this._recorder.audioBitsPerSecond) {
            this.bitsPerSecond = this._recorder.audioBitsPerSecond;
        }
        // Adopted only if the browser will vouch for it. Safari reports
        // 'audio/mp3;codecs=mp4a.40.2' for AAC-in-MP4 — a type that cannot
        // exist, since no MediaRecorder encodes MP3 — and taking it at its
        // word put it in the manifest, on every blob built from the track and
        // in the exported filename, where the decoder then refused the bytes.
        this.mimeType = plausibleRecordedMimeType(this._recorder.mimeType, this.mimeType);
        // What the microphone is actually delivering to this encoder. A request
        // for two channels on a device that only captures one produces a mono
        // file, and the manifest must say so — otherwise the player reports a
        // recording as stereo on the strength of a setting.
        this.channels = micService.recordingChannelCount;
        // What was ASKED for and what the encoder does are different things,
        // and the manifest is what the export and the player read. Left
        // unpatched, a fallback to the browser's own container writes WebM
        // bytes that get exported as .m4a and handed to a decoder as MP4 —
        // which fails in a way that looks like corrupt audio rather than a
        // mislabelled file.
        this._recordActualFormat();

        this._recorder.ondataavailable = (event) => this._onChunk(event, trackIndex);
        this._recorder.onerror = (event) => {
            const message = (event && event.error && event.error.message) || 'recording error';
            if (trackIndex !== this._trackIndexActive) return;
            // Accept the encoder's final data event before sealing the tail.
            if (this._encoderStop || !this._recorder) return;
            this._encoderStop = this._stopTrack(true).then(() => this._writeChain).then(() => {
                if (this.sessionId && this._trackIndexActive < 0) this._fail('encoder', message);
            }).finally(() => { this._encoderStop = null; });
        };

        try {
            this._recorder.start(TIMESLICE_MS);
        } catch (e) {
            this._recorder = null;
            this._fail('encoder', `Could not start recording: ${(e && e.message) || e}`);
            return false;
        }

        this._streamGeneration = micService.streamGeneration;
        this._trackIndexActive = trackIndex;
        this.isRecording = true;
        this._emit();
        return true;
    }

    // The format is recorded PER TRACK, and the session-level one is only ever
    // the first track's.
    //
    // A resumed session asks for the container its existing segments are in,
    // but the encoder can still hand back a different one — a fallback after a
    // failed construction, or simply a browser that reports its own. Rewriting
    // the session-level mimeType then relabels segments that are genuinely MP4
    // as WebM, and the export hands a decoder bytes that are neither. Tracks
    // are already the unit a clip never spans, so labelling them individually
    // is both correct and free: buildClip() prefers the track's own format.
    _recordActualFormat() {
        const sessionId = this.sessionId;
        if (!sessionId) return;
        // The iOS recorder is asked for a rate per channel, and reports the whole.
        const bitsPerSecond = (this._native && this._native.recording && this._native.recording.bitRate) ||
            this.bitsPerSecond;
        if (this.mimeType === this._manifestMimeType &&
            bitsPerSecond === this._manifestBitsPerSecond &&
            this.channels === this._manifestChannels) return;
        this._manifestMimeType = this.mimeType;
        this._manifestBitsPerSecond = bitsPerSecond;
        this._manifestChannels = this.channels;

        // Nothing is stored yet, so this track's format IS the session's.
        // Otherwise the session keeps the container its existing audio is in
        // and only this track carries the difference (see _flushPending).
        if (this._segmentIndex !== 0) return;
        patchManifest(sessionId, {
            mimeType: this.mimeType,
            bitsPerSecond,
            channels: this.channels,
        }).catch(e => console.warn('Could not record audio format:', e && e.message));
    }

    async _stopTrack(encoderError = false) {
        if (this._encoderStop) return this._encoderStop;
        if (this._native) return this._stopNative();
        const recorder = this._recorder;
        this._recorder = null;
        this.isRecording = false;
        if (!recorder) {
            this._flushPending(true);
            this._trackIndexActive = -1;
            return;
        }

        // The final ondataavailable lands during stop(), so wait for the
        // recorder to actually finish before flushing — otherwise the tail of
        // the track is dropped, which is the audio for whatever tune was
        // playing when the user hit Pause.
        await new Promise(resolve => {
            let settled = false;
            const done = () => { if (!settled) { settled = true; resolve(); } };
            recorder.onstop = done;
            try {
                if (recorder.state !== 'inactive') recorder.stop();
                else if (!encoderError) done();
            } catch (e) { done(); }
            // A recorder that never fires onstop must not hang a Pause.
            setTimeout(done, 2000);
        });

        // Deliberately not awaited. Pause is a direct response to a tap and
        // must not be held up by a segment write; end() awaits _writeChain when
        // the session is actually being closed. The clock below is safe either
        // way — _flushPending captures its chunks synchronously.
        this._flushPending(true);
        this._committedSeconds = this._chunkCursorSeconds;
        this._trackIndexActive = -1;
    }

    _resetPending() {
        this._checkpointAt = 0;
        this._pending = [];
        this._pendingBytes = 0;
        this._pendingStartSeconds = this._chunkCursorSeconds;
    }

    _onChunk(event, trackIndex) {
        const blob = event && event.data;
        if (!blob || !blob.size) return;
        if (trackIndex !== this._trackIndexActive) return;   // a stale track

        // Event delivery is not a measure of encoded duration: a busy main
        // thread can delay a blob containing arbitrarily many seconds. Never
        // truncate that interval to a multiple of the requested timeslice.
        // This remains an elapsed-time estimate, not a decoded-media clock.
        // Actual capture interruptions must close the track through the
        // lifecycle handlers; missing events alone cannot prove lost audio.
        const startSeconds = this._chunkCursorSeconds;
        const sinceLast = this._lastChunkPerf === null
            ? TIMESLICE_MS / 1000
            : (now() - this._lastChunkPerf) / 1000;
        this._chunkCursorSeconds = startSeconds + Math.max(0, sinceLast);
        this._lastChunkPerf = now();

        const isInit = this._initBlob === null;
        if (isInit) this._initBlob = blob;

        if (!this._pending.length) {
            this._pendingStartSeconds = startSeconds;
            this._writer = Date.now() + '-' + Math.random().toString(36).slice(2);
        }
        this._pending.push({ blob, startSeconds, bytes: blob.size, init: isInit });
        this._pendingBytes += blob.size;

        const span = this._chunkCursorSeconds - this._pendingStartSeconds;
        if (span >= SEGMENT_SECONDS) this._flushPending(false);
        else if (span - this._checkpointAt >= Math.min(3, SEGMENT_SECONDS / 2)) {
            this._checkpointAt = span;
            this._flushPending(false, true);
        }
    }

    // Writes the accumulated chunks as one segment. Serialised on _writeChain so
    // a flush triggered by a full segment and one triggered by Pause cannot
    // interleave and store segments out of order.
    _flushPending(final, checkpoint = false) {
        if (!this._pending.length || !this.sessionId) {
            if (final) this._resetPending();
            return this._writeChain;
        }
        // A segment belongs to a track or it does not get written. _fail()
        // ends a track without flushing and clears _trackIndexActive, so
        // anything still pending afterwards would be filed under index -1 —
        // and `mergeTrack` would add a phantom track at that index, which
        // `trackRanges` then offers as a part to export. The write is guarded
        // again inside the chain by `stoppedReason`, but that can be cleared
        // by a Resume before the queued body runs, which is exactly when this
        // would land.
        if (this._trackIndexActive < 0) {
            this._resetPending();
            return this._writeChain;
        }

        const chunks = this._pending.slice();
        const writer = this._writer;
        const bytes = this._pendingBytes;
        const startSeconds = this._pendingStartSeconds;
        const endSeconds = this._chunkCursorSeconds;
        const index = this._segmentIndex;
        if (!checkpoint) this._segmentIndex++;
        const trackIndex = this._trackIndexActive;
        const sessionId = this.sessionId;
        const initBlob = this._initBlob;
        const trackStartSeconds = this._trackStartSeconds;
        const trackMimeType = this.mimeType;
        const trackBitsPerSecond = this.bitsPerSecond;
        const trackChannels = this.channels;
        if (!checkpoint) this._resetPending();

        this._writeChain = this._writeChain.then(async () => {
            if (this.sessionId !== sessionId || this.stoppedReason) return;

            // Checked before every write, not only at the start: a three-hour
            // recording spends its budget gradually, and the point at which it
            // runs out is exactly the point where it must stop cleanly rather
            // than start throwing.
            const headroom = await headroomBytes();
            if (headroom !== null && headroom < bytes) {
                this._fail('storage', 'Ran out of free storage — audio recording stopped.');
                return;
            }

            try {
                const manifest = await appendSegment(sessionId, {
                    index,
                    writer,
                    checkpoint,
                    trackIndex,
                    startSeconds,
                    durationSeconds: Math.max(0, endSeconds - startSeconds),
                    bytes,
                    chunks: chunks.map(c => ({
                        startSeconds: c.startSeconds,
                        bytes: c.bytes,
                        ...(c.init ? { init: true } : {}),
                    })),
                    blob: new Blob(chunks.map(c => c.blob), { type: trackMimeType || '' }),
                }, {
                    index: trackIndex,
                    startSeconds: trackStartSeconds,
                    durationSeconds: Math.max(0, endSeconds - trackStartSeconds),
                    init: initBlob,
                    // What this track's bytes actually are, which need not match
                    // the session's other tracks. See _recordActualFormat().
                    mimeType: trackMimeType,
                    bitsPerSecond: trackBitsPerSecond,
                    channels: trackChannels,
                }, this._rangesPatch());
                this._rangesDirty = false;
                this._lastSavedPerf = now();
                this.bytes = manifest.bytes;
                // Only sealed segments trigger backup and player refresh.
                if (checkpoint) return;
                this._emit();
                // Inside the same chain step, so the next append waits for it.
                // Caught here: a prune that fails costs disk space, and must
                // never be reported as the recording failing.
                await this._prune(sessionId, false).catch(e =>
                    console.warn('Could not remove the break from the recording:', e && e.message));
            } catch (e) {
                const message = (e && e.message) || String(e);
                const quota = /quota/i.test(message) || (e && e.name === 'QuotaExceededError');
                this._fail(quota ? 'storage' : 'encoder',
                    quota
                        ? 'Ran out of free storage — audio recording stopped.'
                        : `Could not save audio: ${message}`);
            }
        });

        return this._writeChain;
    }

    // Ends recording for this session while leaving everything already written
    // exactly as it is, and records WHY in the manifest so the player can say
    // "audio recorded for the first 1 h 47 m" rather than appearing to lose it.
    //
    // The session itself is untouched. Audio is the expendable half: a full
    // disk must cost the user their recording, never their tune list.
    _fail(reason, message) {
        if (this.stoppedReason) return;
        this.stoppedReason = reason;
        this.error = message;
        this.isRecording = false;

        if (this._native) {
            this._chunkCursorSeconds = Math.max(this._chunkCursorSeconds, this._native.audioSeconds || 0);
            this._native.stopRecording().catch(() => {});
        }
        const recorder = this._recorder;
        this._recorder = null;
        if (recorder) {
            try { if (recorder.state !== 'inactive') recorder.stop(); } catch (e) { /* ignore */ }
        }

        // Commit the clock, exactly as _stopTrack() does. This path ends a
        // track without going through it, and skipping this rewinds the clock:
        // the next track would start at the position the FAILED one did, laying
        // new audio over segments already written at those offsets. Two
        // segments then claim the same seconds, and every detection after the
        // failure seeks into the wrong one.
        this._committedSeconds = this._chunkCursorSeconds;
        this._trackIndexActive = -1;
        // Chunks accumulated since the last segment closed cannot be stored:
        // that is what has just failed. Holding them keeps the audio alive in
        // memory for the rest of the session for nothing, and leaves them to
        // be filed against a track that has ended.
        this._resetPending();

        const sessionId = this.sessionId;
        const atSeconds = this._chunkCursorSeconds;
        if (sessionId) {
            // clockFloor alongside the stop marker, because the marker is
            // cleared on the next resume and this must outlive it — see
            // storedClockFloor().
            patchManifest(sessionId, {
                stopped: { reason, message, atSeconds },
                clockFloor: atSeconds,
            }).catch(e => console.warn('Could not record audio stop reason:', e && e.message));
        }
        console.warn(`Session audio stopped (${reason}): ${message}`);
        this._emit();
    }
}

const sessionRecorder = new SessionRecorder();
export default sessionRecorder;
