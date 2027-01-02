import ffBackend from '@/services/backend.js';
import eventBus from '@/eventBus.js';
import store from './store';
import {
    audioLoss, continueCaptureStats, createWorkletCapture, MAX_AUDIO_LOSS,
} from '@/js/captureHealth.mjs';

// Build getUserMedia constraints.
//
// All three of these are the browser's VOICE processing chain, tuned for
// speech on a call, and this app is feeding music to a pitch tracker:
//
//  - echoCancellation mangles music outright.
//  - noiseSuppression is a speech-band gate. It attacks exactly what a tune is
//    made of — sustained tones, room reverb, the other instruments — and it is
//    also the one plausible way a WORKING capture reaches digital silence, so
//    it interacts badly with the silence watchdog below.
//  - autoGainControl is opt-in via settings: it lets the OS boost quiet input
//    at capture time (better than post-capture digital gain, which cannot
//    improve SNR), at the risk of level "pumping" on sustained notes.
//
// channelCount is asked for EXPLICITLY, and asking for 1 matters as much as
// asking for 2. Left unconstrained, a device that reports two input channels
// hands both through — and a phone's second channel is routinely silent, which
// produces a recording that plays out of one speaker while every meter in the
// app looks healthy (analysis is unaffected: the ScriptProcessorNode has one
// input channel, so it downmixes whatever it is given). A file that really is
// one channel is played through both speakers by every player there is, so
// mono-by-request is the fix for the one-sided recording, not a limitation of
// it. Stereo is opt-in via settings for a device that genuinely captures two.
//
// Bare values are IDEAL constraints per the spec, not required ones, so a
// browser that does not support one ignores it rather than failing
// getUserMedia. Asking is therefore free; what actually gets applied is
// recorded in appliedAudioSettings, because browsers differ and iOS in
// particular decides much of this from its own audio session.
function audioConstraints() {
    return {
        audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: !!store.userSettings.autoGainControl,
            channelCount: store.userSettings.sessionAudioStereo ? 2 : 1,
        }
    };
}

// How often to check that audio is still flowing while a capture is open. Only
// runs while the tab is in the foreground, and does nothing at all unless
// something is actually wrong.
const HEALTH_CHECK_INTERVAL_MS = 2000;

// No audio chunk for this long, while the context claims to be running and the
// tab is visible, means the capture has silently died.
const AUDIO_STALL_MS = 1500;

// A capture can also die WITHOUT the buffers stopping. When another app takes
// the microphone — a call, a video, anything that grabs the input — the OS
// commonly hands back a track that is still 'live', still unmuted, feeding an
// AudioContext that is still 'running', and every buffer is digital silence,
// for ever. Every other check here passes: chunks arrive on schedule, so the
// stall test is happy, and `track.muted` is the flag browsers set least
// reliably. The session simply stops hearing anything and says it is listening.
//
// Anything above this RMS counts as signal. It is a "is this literally dead"
// threshold, not a "is this quiet" one: a live microphone in a silent room
// still has a noise floor two or three orders of magnitude above it, while a
// dead capture is exact zeroes.
const SILENT_RMS = 1e-6;

// The same failure in a second costume, reported from the field (November
// 2026): the volume meter frozen at two or three bars, nothing recognised,
// nothing on screen, and only a restart bringing the microphone back. A frozen
// meter means chunks are still arriving and they are not silent — so the check
// above passes — but their level never moves. The likeliest reading is a
// capture replaying one stale buffer after an interruption.
//
// A live microphone cannot do that: two consecutive buffers of real input
// never have bit-identical energy, noise floor included. So a chunk whose sum
// of squares exactly equals the previous chunk's is not counted as sound, and
// a capture producing nothing else ages into the silence fault below and is
// rebuilt by exactly the same path, escalation included.

// How long that has to persist before the capture is rebuilt, escalating each
// time a rebuild fails to bring the sound back. Without the escalation, a
// genuinely silent input (a muted external interface, an aggressive noise gate
// in a quiet room) would be reacquired every ten seconds for ever. Any real
// audio resets it.
const SILENT_WINDOWS_MS = [10_000, 30_000, 60_000];

// How much unbroken silence to hear before telling the user, which is a
// different question from when to REBUILD. The rebuild above is slow on
// purpose, and a 10 s recording is over before it says anything: a computer
// whose browser had picked a virtual input (BlackHole, December 2026) recorded
// nothing at all with nothing on screen. A notice costs nothing if wrong and
// goes away with the first sound; three seconds lets a headset wake up.
const SILENT_NOTICE_SECONDS = 3;

// After resuming a suspended context, how long to wait for the first buffer
// before concluding it is never coming. One ScriptProcessor buffer at 48 kHz is
// ~21 ms, so this is very generous.
const AUDIO_RESUME_GRACE_MS = 750;

// Backoff between re-acquisition attempts after a failure, so a permanently
// revoked microphone doesn't spin getUserMedia every couple of seconds.
const RECOVERY_BACKOFF_MS = [2000, 4000, 8000, 15000, 30000];

// Neither of the two awaits a health check depends on is bounded by the
// platform. On iOS an AudioContext.resume() asked for outside a user gesture
// can stay pending, and a getUserMedia made while another app holds the
// microphone can hang rather than reject. Every live-analysis cycle awaits the
// health check, and concurrent callers JOIN the one in flight, so a single
// promise that never settles froze the loop and the watchdog together — the
// session bar still reading Listening while nothing was analysed again.
const RESUME_DEADLINE_MS = 2000;
// Only the RECOVERY path gets this one. The first open of a session can be
// sitting behind a permission prompt the user is still reading, and a deadline
// there would refuse a microphone they were about to allow.
const REACQUIRE_DEADLINE_MS = 10_000;
// Loading the capture worklet, before falling back to the main thread.
const WORKLET_DEADLINE_MS = 3000;

const CAPTURE_STATS_KEY = 'captureStats';
const CAPTURE_STATS_SAVE_MS = 10_000;

class DeadlineError extends Error {}

// Resolves or rejects with `promise`, or rejects with a DeadlineError after
// `ms`. `onLate` receives the value if the promise resolves after the deadline
// — the caller's chance to release what it no longer wants (an open stream).
function withDeadline(promise, ms, label, onLate) {
    let timer;
    let expired = false;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            expired = true;
            reject(new DeadlineError(`${label} did not answer within ${ms} ms`));
        }, ms);
    });
    return Promise.race([
        promise.then(
            value => { if (expired && onLate) onLate(value); return value; },
            error => { throw error; },
        ),
        deadline,
    ]).finally(() => clearTimeout(timer));
}

// At most five minutes of a search recording kept for "Save clip".
const NATIVE_RECORDING_CHUNKS = Math.ceil(5 * 60 * 48000 / 1024);

class MicService {
    constructor() {
        this.micProcessor = null;
        this.micSource = null;
        this.micStream = null;
        this.audioCtx = null;
        this.opening = Promise.resolve();
        this.finishOpening = null;
        this.bufferSize = 1024;

        this.recordingTimer = null;

        // Which capture pipeline is meant to be open: 'recording',
        // 'continuous', or null for none. Recovery needs to know what to
        // rebuild, and it doubles as "should the mic be running at all" — every
        // health check is a no-op while it is null.
        this._mode = null;
        this._continuousDurationSecs = null;
        // Bumped by every stop, so a recovery that was in flight when the user
        // stopped can tell that its result is no longer wanted.
        this._captureGeneration = 0;
        // Bumped every time a NEW MediaStream is opened, including by a
        // recovery. Anything holding the stream itself — the session audio
        // recorder — watches this: a MediaRecorder left attached to the stream
        // the OS took away stays in state 'recording' and silently produces
        // nothing for the rest of the evening.
        this._streamGeneration = 0;

        // The branch the session audio recorder reads: a CLONE of the capture
        // track, in its own MediaStream.
        //
        // Cloning is what makes a mute button possible at all. A cloned track
        // shares the microphone but carries its own `enabled` flag, and a
        // disabled audio track emits silence by spec — so the recording can be
        // silenced while the analysis path, which reads the original track
        // through the AudioContext, keeps hearing everything and keeps
        // detecting tunes. Muting the capture itself would stop detection too,
        // which is not what a "don't record this conversation" button means.
        this._recordingStream = null;
        // Survives a pipeline rebuild on purpose. A microphone reacquired
        // mid-conversation must come back MUTED: silently un-muting would
        // record something the user believes is private, which is the one
        // failure here that cannot be undone.
        this._recordingMuted = false;
        this._recovering = null;
        this._healthCheck = null;
        this._resumeDeadlineMs = RESUME_DEADLINE_MS;
        this._reacquireDeadlineMs = REACQUIRE_DEADLINE_MS;
        this._healthInterval = null;
        this._recoveryFailures = 0;
        this._nextRecoveryAt = 0;

        // Monotonic count of audio chunks delivered by the ScriptProcessorNode,
        // and when the last one arrived. Never reset — what matters for health
        // is whether the count *advances*, not its value.
        this._chunkCount = 0;
        this._lastChunkAt = 0;
        // Last time a chunk contained anything at all, and how many times a
        // rebuild has failed to change that. See SILENT_RMS.
        this._lastSoundAt = 0;
        this._silenceStrikes = 0;
        this._silenceReported = false;
        // Silent samples since the last sound, and what to tell the user once
        // that has gone on too long — see silentInput. Counted in samples, not
        // wall clock, so time spent backgrounded is not heard as silence, and
        // NOT reset by a rebuild, which would blink the notice off each time.
        this._silentSamples = 0;
        this._silentInput = null;
        // Energy of the previous chunk, and whether the latest run of
        // soundless chunks is a REPEAT rather than zeroes — only for saying
        // which it was. See the note above SILENT_RMS's neighbour.
        this._prevSumSquares = -1;
        this._prevPrevSumSquares = -1;
        this._repeating = false;

        // What the device ACTUALLY applied, from the track itself — asking for
        // a constraint and getting it are different things, and on an iPhone
        // PWA there is no console to check without a Mac and a cable. Surfaced
        // in Settings so it can be read on the device that matters.
        this.appliedAudioSettings = null;

        // Running RMS accumulator. Both startRecording() and startContinuous()
        // feed every chunk through _accumulateRms(); UI components call
        // getRmsLevel() at their poll rate (e.g. once per second) to get the
        // integrated level since the last read.
        this._rmsSquaredSum = 0;
        this._rmsSampleCount = 0;
        // Loudest single SAMPLE since the last read, squared. RMS is an
        // average, and averages hide clipping completely: a signal hitting
        // full scale on every peak can sit twelve dB down on RMS and read as
        // comfortable, which is how a recording nobody can use gets made while
        // the meter says it is fine. Accumulated here rather than measured
        // separately because the loop over the buffer is already running.
        this._peakSquared = 0;
        // RMS of the most recent chunk and when it arrived. Unlike the two
        // accumulators above this is NOT reset on read, so any number of
        // displays can look at it without stealing readings from the volume
        // meter — see currentLevel.
        this._lastChunkRms = 0;
        this._lastLevelAt = 0;

        this._ringBuffer = [];
        // Length and time of every chunk in the ring buffer, to measure how
        // much sound is missing from it (js/captureHealth.mjs).
        this._ringTimes = [];
        // The next chunk follows a stretch where none were expected.
        this._captureBreak = true;
        this._soundLost = false;
        // 'worklet' (audio thread) or 'main' (ScriptProcessorNode), and why
        // the worklet was not used.
        this._captureMethod = '';
        this._captureMethodNote = '';
        // Set when a worklet opened and never delivered anything, so the
        // rebuild does not repeat it.
        this._workletSilent = false;
        this._pipelineChunks = 0;
        this._captureStats = null;
        this._captureStatsSavedAt = 0;
        // Listeners for every continuous-capture chunk (the Follow diagnostic
        // capture). Held on the service, not the pipeline, so they survive a
        // microphone recovery; a recovery shows up as a gap, not a stop.
        this._continuousTaps = new Set();
        this._ringBufferMaxChunks = 0;

        // Retained PCM of the current manual recording, for optional WAV export
        // (building a personal test-clip collection). Ring-bounded for safety.
        this._recordingPcm = [];
        this._recordingSampleRate = null;
        // Cap retained audio at ~120 s to bound memory (advancedMode removes the
        // recording time limit). Older chunks are dropped beyond this.
        this._recordingMaxChunks = Math.ceil((120 * 48000) / this.bufferSize);

        // Coming back from another app is where capture dies, and there are two
        // distinct failures behind the one symptom of "it stopped hearing me":
        //
        //  - The AudioContext is suspended. Browsers suspend a context that
        //    isn't producing audible output (ours never does — the
        //    ScriptProcessorNode is wired to destination only to keep
        //    onaudioprocess firing, and never writes to the output buffer)
        //    after a period of inactivity, and unconditionally whenever the tab
        //    is backgrounded. resume() fixes this one.
        //  - The MediaStreamTrack itself is gone. iOS hands the microphone to
        //    whatever the user switched to, and our track ends, or comes back
        //    permanently muted. Resuming the context achieves nothing here:
        //    onaudioprocess fires again and delivers silence forever. The only
        //    fix is a fresh getUserMedia and a rebuilt graph.
        //
        // Either way a live session silently stops seeing new audio — the ring
        // buffer keeps re-serving its last few seconds, and the follow view
        // looks "stuck" on whatever was last detected. ensureMicHealthy()
        // handles both, and is called whenever we return to the foreground, on
        // a track 'ended' event, from the watchdog below, and once per cycle by
        // the live analysis loop.
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                this._captureBreak = true;
                if (document.visibilityState !== 'visible') return;
                // Returning to the foreground is exactly when a backed-off
                // retry deserves a fresh chance.
                this._nextRecoveryAt = 0;
                this.ensureMicHealthy();
            });
        }
    }

    // The rate the currently open capture is delivering. Analysis jobs declare
    // this so a concurrent file analysis cannot change how their samples are
    // interpreted — see backend._applySampleRateForJob.
    get sampleRate() {
        if (this._native) return this._native.sampleRate;
        return (this.audioCtx && this.audioCtx.sampleRate) || this._recordingSampleRate || null;
    }

    // Set while the open microphone is delivering nothing at all: its applied
    // settings ({ label, sampleRate, ... }, or {} if the browser will not
    // say). null when it is heard. Stays set after a one-shot recording ends
    // silent, until the next capture, because by then the user is looking at
    // "could not detect any music" and this is why. 'micSilence' announces
    // every change.
    get silentInput() { return this._silentInput; }

    // Listening or recording, in the page or in the iPhone app's engine.
    get inUse() { return !!this._mode; }

    _setSilentInput(value) {
        if (!value) this._silentSamples = 0;
        if (value === this._silentInput) return;
        this._silentInput = value;
        eventBus.$emit('micSilence', value);
    }

    // The live capture stream, for anything that needs to consume the audio
    // independently of the analysis graph (the session audio recorder).
    get stream() { return this.micStream; }

    // Which stream that is. See _streamGeneration.
    get streamGeneration() { return this._streamGeneration; }

    // The stream the session audio recorder should record: the muteable clone
    // when one could be made, and the raw capture otherwise.
    get recordingStream() { return this._recordingStream || this.micStream; }

    // Whether the recording branch can actually be silenced independently.
    // False on a browser with no MediaStreamTrack.clone(), where the mute
    // control must not be offered rather than quietly doing nothing.
    get recordingMuteSupported() { return !!this._native || !!this._recordingStream; }

    get recordingMuted() { return this._recordingMuted; }

    // How many channels the recording branch is actually carrying, or null when
    // the browser will not say. Read from the track rather than from the
    // setting, because asking for a channel count and getting it are different
    // things — it is what the manifest records and what the player reports, so
    // a recording is never described as stereo on the word of a request alone.
    get recordingChannelCount() {
        const stream = this._recordingStream || this.micStream;
        if (!stream) return null;
        const tracks = stream.getAudioTracks ? stream.getAudioTracks() : stream.getTracks();
        const track = tracks && tracks.length ? tracks[0] : null;
        if (!track || typeof track.getSettings !== 'function') return null;
        try {
            const count = (track.getSettings() || {}).channelCount;
            return Number.isFinite(count) && count > 0 ? count : null;
        } catch (e) {
            return null;
        }
    }

    // Silences (or restores) the recorded audio without touching capture.
    // Returns what the state actually is afterwards, which is not necessarily
    // what was asked for: on a browser that cannot clone, mute is unavailable
    // and the caller must be told rather than left believing it worked.
    setRecordingMuted(muted) {
        const wanted = !!muted;
        if (!this.recordingMuteSupported) return false;
        this._recordingMuted = wanted;
        this._applyRecordingMute();
        if (this._nativeRunning) {
            this._native.setMuted(wanted).catch(e => console.error('Could not mute the recording:', e && e.message));
        }
        return this._recordingMuted;
    }

    _applyRecordingMute() {
        if (!this._recordingStream) return;
        for (const track of this._recordingStream.getTracks()) {
            track.enabled = !this._recordingMuted;
        }
    }

    // Builds the recording branch. Best-effort: a browser that will not clone
    // simply loses the mute control, not the recording.
    _openRecordingBranch() {
        this._recordingStream = null;
        const track = this._micTrack();
        if (!track || typeof track.clone !== 'function') return;
        try {
            const clone = track.clone();
            const Stream = globalThis.MediaStream;
            this._recordingStream = Stream ? new Stream([clone]) : null;
            if (!this._recordingStream) { clone.stop(); return; }
            this._applyRecordingMute();
        } catch (e) {
            console.warn('Could not open a muteable recording branch:', e && e.message);
            this._recordingStream = null;
        }
    }

    _closeRecordingBranch() {
        if (!this._recordingStream) return;
        for (const track of this._recordingStream.getTracks()) {
            // The clone holds its own reference to the microphone; leaving it
            // running keeps the OS recording indicator lit after a stop.
            try { track.stop(); } catch (e) { /* already stopped */ }
        }
        this._recordingStream = null;
    }

    async resumeIfSuspended() {
        // 'interrupted' is WebKit's state after a call, Siri or the lock
        // screen; it needs a resume just as 'suspended' does.
        const state = this.audioCtx && this.audioCtx.state;
        if (state === 'suspended' || state === 'interrupted') {
            this._captureBreak = true;
            try {
                await withDeadline(this.audioCtx.resume(), this._resumeDeadlineMs, 'AudioContext.resume()');
            } catch (e) {
                // Refused, or still pending. Either way the check carries on:
                // the stall test below decides whether audio is flowing, and
                // the next check asks again.
            }
        }
    }

    // ---- capture health ---------------------------------------------------

    _isHidden() {
        return typeof document !== 'undefined' && document.visibilityState === 'hidden';
    }

    _micTrack() {
        if (!this.micStream) return null;
        const tracks = this.micStream.getAudioTracks
            ? this.micStream.getAudioTracks()
            : this.micStream.getTracks();
        return tracks && tracks.length ? tracks[0] : null;
    }

    // Why the current capture is unusable, or null if it looks healthy.
    // Records what the browser actually gave us. Safari reports a narrower set
    // than Chrome, and a key that is simply absent means "this browser will not
    // say" — which is different from "off" and must not be shown as off.
    _recordAppliedSettings() {
        const track = this._micTrack();
        if (!track || typeof track.getSettings !== 'function') {
            this.appliedAudioSettings = null;
            return;
        }
        try {
            const settings = track.getSettings() || {};
            this.appliedAudioSettings = {
                echoCancellation: settings.echoCancellation,
                noiseSuppression: settings.noiseSuppression,
                autoGainControl: settings.autoGainControl,
                sampleRate: settings.sampleRate,
                channelCount: settings.channelCount,
                // Which input this is ("iPhone Microphone", "AirPods Pro"),
                // so Settings can say when a Bluetooth headset has taken
                // over. Empty when the browser will not say.
                label: typeof track.label === 'string' ? track.label : '',
            };
            console.debug('Microphone audio processing applied:', this.appliedAudioSettings);
        } catch (e) {
            this.appliedAudioSettings = null;
        }
    }

    _captureFault() {
        if (!this.micStream) return 'no stream';
        const track = this._micTrack();
        if (!track) return 'no audio track';
        // 'ended' is terminal — the OS gave the microphone to another app.
        if (track.readyState && track.readyState !== 'live') return `track ${track.readyState}`;
        // iOS mutes the track when another app takes the microphone (a call,
        // Siri, Voice Memos) and does not reliably unmute it on return.
        if (track.muted) return 'track muted';
        if (!this.audioCtx || this.audioCtx.state === 'closed') return 'audio context closed';
        return null;
    }

    _audioStalled() {
        return this._lastChunkAt > 0 && Date.now() - this._lastChunkAt > AUDIO_STALL_MS;
    }

    _silenceWindowMs() {
        return SILENT_WINDOWS_MS[Math.min(this._silenceStrikes, SILENT_WINDOWS_MS.length - 1)];
    }

    // Buffers are arriving, and every one of them is empty.
    //
    // Not checked while backgrounded: a hidden tab may legitimately deliver
    // nothing, and re-acquiring there would either fail or snatch the
    // microphone back from whatever the user switched to.
    _audioSilent() {
        if (!this._mode || !this._lastSoundAt || this._isHidden()) return false;
        if (this._audioStalled()) return false;   // that is the other fault
        return Date.now() - this._lastSoundAt > this._silenceWindowMs();
    }

    // Resolves true as soon as a new audio chunk arrives, false if none does
    // within ms (or the capture is stopped while waiting).
    _waitForAudio(ms) {
        const start = this._chunkCount;
        const deadline = Date.now() + ms;
        return new Promise(resolve => {
            const check = () => {
                if (this._chunkCount > start) return resolve(true);
                if (!this._mode || Date.now() >= deadline) return resolve(false);
                setTimeout(check, 25);
            };
            setTimeout(check, 25);
        });
    }

    // Verify the capture is actually alive and rebuild it if it isn't. Safe to
    // call at any time: a no-op when no capture is open, and serialised so
    // concurrent callers share a single check. Resolves true if the mic is (or
    // has been made) healthy.
    //
    // The serialisation matters: returning to the foreground fires the
    // visibility handler, the watchdog and the live-analysis loop at nearly the
    // same moment, and each one racing its own getUserMedia would leave
    // orphaned microphones open. `_healthCheck` is assigned before the first
    // await, so concurrent callers always join the one in flight.
    // `force` is for an explicit user action ("Retry microphone"). The
    // automatic backoff below exists to stop the watchdog spinning
    // getUserMedia against a permanently denied microphone; applying it to a
    // deliberate tap means the button silently does nothing for up to thirty
    // seconds, which reads as broken. A tap is also new information — the user
    // has probably just hung up the call that took the microphone.
    ensureMicHealthy({ force = false } = {}) {
        if (this._native) {
            return force
                ? this._native.retry().then(status => !status.problem)
                : Promise.resolve(!this._native.problem);
        }
        if (!this._mode) return Promise.resolve(true);
        if (this._recovering) return this._recovering;
        if (force) {
            this._nextRecoveryAt = 0;
            this._recoveryFailures = 0;
            // Never join an in-flight passive check: it may already have
            // decided to back off, and returning its answer would make the tap
            // look ignored.
            this._healthCheck = null;
        } else if (this._healthCheck) {
            return this._healthCheck;
        }

        this._healthCheck = this._runHealthCheck(force)
            .finally(() => { this._healthCheck = null; });
        return this._healthCheck;
    }

    async _runHealthCheck(force = false) {
        await this.resumeIfSuspended();
        if (!this._mode) return true;

        let fault = this._captureFault();

        if (!fault && this._audioStalled()) {
            // The track says it is live and the context says it is running, but
            // nothing is coming out. A context that has just resumed takes a
            // few milliseconds to deliver its first buffer, so give it a
            // moment before writing the capture off.
            const flowing = await this._waitForAudio(AUDIO_RESUME_GRACE_MS);
            if (!this._mode) return true;
            fault = flowing ? this._captureFault() : 'no audio delivered';
        }

        if (!fault && this._audioSilent()) {
            // Count the attempt before making it, so a rebuild that does not
            // restore the sound waits longer before the next one.
            this._silenceStrikes++;
            fault = this._repeating ? 'audio frozen (the same buffer repeating)' : 'no signal';

            // Rebuilding usually fixes this and the user never needs to know.
            // Once a rebuild has already failed to bring the sound back, it is
            // not going to fix itself, and an app sitting there claiming to
            // listen while it hears nothing is the failure this whole path
            // exists to end — so say so.
            if (this._silenceStrikes > 1 && !this._silenceReported) {
                this._silenceReported = true;
                eventBus.$emit('micLost', {
                    reason: this._repeating
                        ? 'the microphone is stuck repeating the same sound'
                        : 'no signal from the microphone',
                });
            }
        }

        if (!fault) {
            this._recoveryFailures = 0;
            this._nextRecoveryAt = 0;
            return true;
        }
        // Honour the backoff here rather than only in the watchdog, so the
        // live-analysis loop's per-cycle check can't turn a permanently denied
        // microphone into a getUserMedia call every few seconds. A forced
        // check has already cleared it.
        if (!force && Date.now() < this._nextRecoveryAt) return false;
        return this._recoverCapture(fault);
    }

    _recoverCapture(reason) {
        const mode = this._mode;
        const durationSecs = this._continuousDurationSecs;
        const generation = this._captureGeneration;

        this._recovering = (async () => {
            console.warn(`Microphone capture lost (${reason}) — reacquiring`);
            if (reason === 'no audio delivered' && this._captureMethod === 'worklet' &&
                !this._pipelineChunks && this.audioCtx && this.audioCtx.state === 'running') {
                this._workletSilent = true;
            }
            try {
                await this._teardownPipeline();
                if (this._captureGeneration !== generation) return false;

                await this._openPipeline(mode, durationSecs, { deadlineMs: this._reacquireDeadlineMs });
                if (this._captureGeneration !== generation) {
                    // Stopped while we were re-opening — throw the new pipeline
                    // away rather than leaving an orphaned microphone open.
                    await this._teardownPipeline();
                    this._mode = null;
                    return false;
                }

                this._recoveryFailures = 0;
                this._nextRecoveryAt = 0;
                console.debug('Microphone capture reacquired');
                eventBus.$emit('micRecovered');
                return true;
            } catch (e) {
                // getUserMedia may have succeeded before a later step failed —
                // don't leave a half-built pipeline (or an open mic) behind.
                try { await this._teardownPipeline(); } catch (_) { /* swallow */ }

                const attempt = this._recoveryFailures++;
                const backoff = RECOVERY_BACKOFF_MS[
                    Math.min(attempt, RECOVERY_BACKOFF_MS.length - 1)
                ];
                this._nextRecoveryAt = Date.now() + backoff;
                console.warn('Microphone recovery failed', e);
                // Only shout about the first failure of a streak — the watchdog
                // keeps retrying behind the scenes, and the mic often comes
                // back on its own once the other app lets go of it.
                if (attempt === 0) {
                    eventBus.$emit('micLost', {
                        reason,
                        message: (e && e.message) || String(e),
                    });
                }
                return false;
            } finally {
                this._recovering = null;
            }
        })();

        return this._recovering;
    }

    _startHealthWatchdog() {
        if (this._healthInterval || typeof setInterval !== 'function') return;
        this._healthInterval = setInterval(() => {
            if (!this._mode || this._recovering) return;
            // Nothing is expected to flow while backgrounded, and re-acquiring
            // there would either fail or snatch the microphone from whatever
            // the user switched to. The visibilitychange handler covers the
            // return trip.
            if (this._isHidden()) return;
            if (Date.now() < this._nextRecoveryAt) return;
            this.ensureMicHealthy();
        }, HEALTH_CHECK_INTERVAL_MS);
    }

    _stopHealthWatchdog() {
        if (this._healthInterval) {
            clearInterval(this._healthInterval);
            this._healthInterval = null;
        }
    }

    // ---- capture pipeline -------------------------------------------------

    // `mode` is bound at wiring time rather than read from this._mode, so a
    // buffer that lands during setup can't be routed to the wrong sink.
    // `channelData` belongs to this service from here on. `at` is when the
    // chunk ended, on the thread that collected it.
    _onAudioChunk(channelData, at, mode) {
        this._chunkCount++;
        this._pipelineChunks++;
        this._lastChunkAt = Date.now();
        const sumSquares = this._accumulateRms(channelData);

        // A buffer bit-identical in energy to the one before is a capture
        // replaying itself, not a microphone — see the note by SILENT_RMS.
        const repeat = sumSquares === this._prevSumSquares;
        // A main-thread collector may also hand over the RIGHT number of
        // buffers with old contents: the node owns two, and a late handler
        // reads whatever they hold by then (A B A B). That is lost sound, so
        // it counts as none. Real sound never has equal energy twice.
        const stale = sumSquares > 0 && (repeat || sumSquares === this._prevPrevSumSquares);
        this._prevPrevSumSquares = this._prevSumSquares;
        this._prevSumSquares = sumSquares;
        const audible = sumSquares > channelData.length * SILENT_RMS * SILENT_RMS;
        if (audible) this._repeating = repeat;

        // Real audio: the capture is alive, and any escalated silence window is
        // forgotten.
        if (audible && !repeat) {
            this._lastSoundAt = Date.now();
            this._silenceStrikes = 0;
            this._setSilentInput(null);
            if (this._silenceReported) {
                this._silenceReported = false;
                eventBus.$emit('micRecovered');
            }
        } else {
            this._silentSamples += channelData.length;
            if (!this._silentInput && this._silentSamples >= SILENT_NOTICE_SECONDS * this.sampleRate) {
                this._setSilentInput(this.appliedAudioSettings || {});
            }
        }

        if (mode === 'continuous') {
            this._ringBuffer.push(channelData);
            this._ringTimes.push({ samples: stale ? 0 : channelData.length, at, afterBreak: this._captureBreak });
            this._captureBreak = false;
            for (const tap of this._continuousTaps) {
                try { tap(channelData, this.sampleRate || (this.audioCtx && this.audioCtx.sampleRate)); } catch (e) { console.warn('continuous tap failed', e); }
            }
            if (this._ringBuffer.length > this._ringBufferMaxChunks) {
                this._ringBuffer.shift();
                this._ringTimes.shift();
            }
        } else {
            this._recordingPcm.push(channelData); // kept for export
            if (this._recordingPcm.length > this._recordingMaxChunks) {
                this._recordingPcm.shift();
            }
            ffBackend.feedSinglePCMWindow(channelData);
        }
    }

    _watchMicTrack() {
        const track = this._micTrack();
        if (!track || typeof track.addEventListener !== 'function') return;

        track.addEventListener('ended', () => {
            // Fires when the OS hands the microphone to another app. The track
            // never comes back to life, so a fresh getUserMedia is the only
            // fix — but not while we're in the background, where it would fail
            // or take the mic away from whatever the user switched to.
            if (this._mode && !this._isHidden()) this.ensureMicHealthy();
        });
        track.addEventListener('mute', () => console.debug('Microphone track muted'));
        track.addEventListener('unmute', () => console.debug('Microphone track unmuted'));
    }

    async _openPipeline(mode, durationSecs, { deadlineMs = 0 } = {}) {
        // This is the case on ios/chrome, when clicking links from within ios/slack (sometimes), etc.
        if (!navigator || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            alert('Missing support for navigator.mediaDevices.getUserMedia');
            throw new Error('Missing support for navigator.mediaDevices.getUserMedia');
        }

        // The recording player declares the page's audio session 'playback'
        // (Safari 16.4+), which does not allow capture. Hand the choice back
        // to the browser; the player declares it again on its next play.
        try {
            const session = navigator.audioSession;
            if (session && session.type === 'playback') session.type = 'auto';
        } catch (e) { /* not settable here */ }

        const request = navigator.mediaDevices.getUserMedia(audioConstraints());
        // A timed-out request that answers later hands back a live microphone
        // nobody is using: stop it, or the OS recording light stays on and
        // the next reacquire competes with it.
        const stopLate = stream => {
            try { stream.getTracks().forEach(track => track.stop()); } catch (_) { /* gone */ }
        };
        this.micStream = deadlineMs > 0
            ? await withDeadline(request, deadlineMs, 'getUserMedia', stopLate)
            : await request;
        this._streamGeneration++;
        this._recordAppliedSettings();
        this._watchMicTrack();
        // Re-applies the current mute state, so a microphone reacquired during
        // a muted stretch does not come back recording.
        this._openRecordingBranch();
        // A fresh capture gets a full window before anything judges it silent —
        // otherwise the very first health check condemns a pipeline that has
        // not had time to deliver a single buffer.
        this._lastSoundAt = Date.now();

        // IMPORTANT NOTE: we can simply set
        //  { sampleRate: FFConfig.SAMPLE_RATE }
        //  as a config for this constructor and Chrome magically resamples
        //  everything into our desired sample rate. Unfortunately I don't
        //  trust that this works in Safari etc so we allow arbitrary
        //  sampleRates (within reason), which we detect after getUserMedia.
        //  The WebAssembly DSP functions can handle arbitrary sample rates.
        this.audioCtx = new AudioContext();

        // On Chrome, Safari, we can use MediaTrackSettings.sampleRate to
        //  get the sample rate and then initialise the AudioContext with
        //  that. Firefox doesn't let you know the sample rate until after
        //  you've connected it up to the audio context.
        // Sized before the processor is wired, so the very first buffer is
        // already governed by the right ring-buffer bound.
        const sampleRate = this.audioCtx.sampleRate;
        this._recordingSampleRate = sampleRate;
        if (mode === 'continuous') {
            this._continuousDurationSecs = durationSecs;
            this._ringBufferMaxChunks = Math.ceil(
                (durationSecs || store.userSettings.recordingTimeLimitSecs || 10) * sampleRate / this.bufferSize
            );
        }

        // TODO this needs investigated further and confirmed the value is high
        //  enough for different devices.
        // Ideally we would set fftSize to FFConfig.SPEC_WINDOW_SIZE but on
        //  some devices (confirmed on Tom's old Samsung Galaxy S6) this
        //  introduces glitches where WebAudio can't update itself fast
        //  enough, so each frame is duplicated three or four times without
        //  changing (disastrously bad for audio quality). We choose a longer
        //  size which introduces more latency (which doesn't really matter)
        //  which reduces glitches. The latency doesn't matter because we're
        //  not doing any real-time processing of audio that is *sent back* to
        //  to the user.

        // Yes yes, ScriptProcessorNode is deprecated. But there isn't enough
        //  widespread support for anything else (e.g. AudioWorklet) to replace
        //  it yet. But the cognoscente (rtoy) reckon it's not going anywhere
        //  anytime soon; https://github.com/WebAudio/web-audio-api/issues/2391.
        // December 2026: AudioWorklet is that support now, and is used where it
        //  works, because this node's handler loses sound whenever the main
        //  thread is busy (js/captureHealth.mjs). This is the fallback.
        this._captureBreak = true;
        this._pipelineChunks = 0;
        this.micProcessor = await this._createWorkletProcessor(mode);
        if (!this.micProcessor) {
            this.micProcessor = this.audioCtx.createScriptProcessor(this.bufferSize, 1, 1);
            this.micProcessor.onaudioprocess = (event) => this._onAudioChunk(
                new Float32Array(event.inputBuffer.getChannelData(0)), Date.now(), mode);
        }

        // Connect things up
        this.micSource = this.audioCtx.createMediaStreamSource(this.micStream);
        this.micSource.connect(this.micProcessor);
        this.micProcessor.connect(this.audioCtx.destination);

        // Only now is the pipeline live enough to be worth health-checking.
        this._mode = mode;
        // Don't let the watchdog declare a stall before the first buffer has
        // had a chance to arrive.
        this._lastChunkAt = Date.now();
        this._startHealthWatchdog();

        console.debug(`Microphone open (${mode}): sample rate ${sampleRate}`);
        // set_sample_rate is a no-op in WASM when the rate is unchanged, so
        // re-opening the pipeline mid-session doesn't disturb buffered audio.
        await ffBackend.setSampleRate(sampleRate);
    }

    // The audio-thread capture node, or null to use the main thread instead.
    async _createWorkletProcessor(mode) {
        try {
            if (this._workletSilent) throw new Error('the audio thread delivered no sound');
            const node = await withDeadline(
                createWorkletCapture(this.audioCtx, (samples, at) => this._onAudioChunk(samples, at, mode)),
                WORKLET_DEADLINE_MS, 'The audio thread');
            this._captureMethod = 'worklet';
            this._captureMethodNote = '';
            return node;
        } catch (e) {
            this._captureMethod = 'main';
            this._captureMethodNote = (e && e.message) || String(e);
            console.warn('Collecting sound on the main thread:', this._captureMethodNote);
            return null;
        }
    }

    // ---- missing sound ----------------------------------------------------

    // Whether so much is missing from the current window that searching it
    // would find random tunes. Asked once per analysis cycle, which is also
    // what the figures in Settings count.
    checkSoundLost() {
        const loss = audioLoss(this._ringTimes, this.sampleRate);
        this._setSoundLost(loss !== null && loss > MAX_AUDIO_LOSS);
        if (loss !== null) {
            const stats = this._currentCaptureStats();
            stats.windows++;
            stats.lossSum += loss;
            stats.worstLoss = Math.max(stats.worstLoss, loss);
            if (this._soundLost) stats.skipped++;
            this._saveCaptureStats();
        }
        return this._soundLost;
    }

    noteAnalysisTime(ms) {
        const stats = this._currentCaptureStats();
        stats.analyses++;
        stats.analysisMsSum += ms;
        stats.slowestMs = Math.max(stats.slowestMs, ms);
    }

    get soundLost() { return this._soundLost; }

    _setSoundLost(value) {
        if (value === this._soundLost) return;
        this._soundLost = value;
        eventBus.$emit('micSoundLost', value);
    }

    // The last listening's figures: this run's, or what an earlier launch
    // stored, since iOS may have discarded the app before anyone looked.
    get captureStats() {
        if (this._captureStats) return this._captureStats;
        try { return JSON.parse(localStorage.getItem(CAPTURE_STATS_KEY)); } catch (e) { return null; }
    }

    _currentCaptureStats() {
        const now = Date.now();
        this._captureStats = continueCaptureStats(this.captureStats, now);
        this._captureStats.updatedAt = now;
        this._captureStats.method = this._captureMethod;
        this._captureStats.methodNote = this._captureMethodNote;
        return this._captureStats;
    }

    _saveCaptureStats({ force = false } = {}) {
        if (!this._captureStats) return;
        if (!force && Date.now() - this._captureStatsSavedAt < CAPTURE_STATS_SAVE_MS) return;
        this._captureStatsSavedAt = Date.now();
        try { localStorage.setItem(CAPTURE_STATS_KEY, JSON.stringify(this._captureStats)); } catch (e) { /* full or blocked */ }
    }

    async _teardownPipeline() {
        this._stopHealthWatchdog();
        // Nothing is expected to arrive with no capture open, so a closed
        // pipeline must not read as a silent one.
        this._lastSoundAt = 0;

        if (this.micProcessor) {
            if (this.micProcessor.port) {
                this.micProcessor.port.onmessage = null;
                this.micProcessor.port.postMessage('stop');
            } else {
                this.micProcessor.onaudioprocess = null;
            }
            this.micProcessor.disconnect();
            this.micProcessor = null;
        }
        if (this.micSource) {
            this.micSource.disconnect();
            this.micSource = null;
        }
        this._closeRecordingBranch();
        if (this.micStream) {
            this.micStream.getTracks().forEach((track) => track.stop());
            this.micStream = null;
        }
        if (this.audioCtx) {
            try {
                await this.audioCtx.close();
            } catch (e) {
                // Already closed, or closing twice — nothing to do.
            }
            this.audioCtx = null;
        }
    }

    // Returns this chunk's sum of squares, which _onAudioChunk uses to tell
    // signal from digital silence without a second pass over the buffer.
    _accumulateRms(samples) {
        let sum = 0;
        let loudest = 0;
        for (let i = 0; i < samples.length; i++) {
            const square = samples[i] * samples[i];
            sum += square;
            if (square > loudest) loudest = square;
        }
        this._rmsSquaredSum += sum;
        this._rmsSampleCount += samples.length;
        if (loudest > this._peakSquared) this._peakSquared = loudest;
        if (samples.length) {
            this._lastChunkRms = Math.sqrt(sum / samples.length);
            this._lastLevelAt = Date.now();
        }
        return sum;
    }

    // The level of the most recent audio (linear RMS, 0..1), for displays
    // that only want "is sound arriving, and how loud". Non-destructive, so
    // it can be read alongside the volume meter. Reads 0 once nothing has
    // arrived for a second: a frozen capture must not keep showing its last
    // level, which is the one thing this reading exists to reveal.
    get currentLevel() {
        if (this._nativeRunning) return this._native.level.rms;
        if (!this._lastLevelAt || Date.now() - this._lastLevelAt > 1000) return 0;
        return this._lastChunkRms;
    }

    // Returns the integrated RMS level since the last call (linear amplitude,
    // 0..1). Resets the accumulator. If no audio has flowed since the last
    // read, returns 0. Designed for a single consumer at a time — concurrent
    // consumers would each see partial readings.
    getRmsLevel() {
        if (this._nativeRunning) return this._native.level.rms;
        if (this._rmsSampleCount === 0) return 0;
        const rms = Math.sqrt(this._rmsSquaredSum / this._rmsSampleCount);
        this._rmsSquaredSum = 0;
        this._rmsSampleCount = 0;
        return rms;
    }

    // The loudest sample since the last call (linear amplitude, 0..1), and
    // resets. Separate from the RMS reading above because the two answer
    // different questions: RMS is how loud the room is, peak is whether the
    // input has run out of headroom. Only the second can say "this is being
    // clipped", and only the first is worth drawing as a level.
    getPeakLevel() {
        if (this._nativeRunning) return this._native.level.peak;
        const peak = Math.sqrt(this._peakSquared);
        this._peakSquared = 0;
        return peak;
    }

    async startRecording() {
        if (this._native && this._native.held('listen')) throw new Error('The microphone is in use by a session.');
        if (store.isRecording()) {
            return;
        }
        store.setSearchState(store.searchStates.RECORDING);
        this._setSilentInput(null);
        this._recordingPcm = [];
        store.state.lastRecordedPcm = null; // repopulated when this recording stops

        // It's possible for a call to stopRecording to come in whilst we are
        //  still running startRecording (if the button is pushed very quickly).
        //  Track how we're doing setting up the audio pipeline so we can
        //  block stopRecording until this is finished.
        this.opening = new Promise((resolve) => {
            this.finishOpening = resolve;
        });

        try {
            await (this._native ? this._openNative('recording') : this._openPipeline('recording'));
        } catch (e) {
            // finishOpening must run before stopRecording, which awaits it.
            this.finishOpening();
            console.warn(e);
            await this.stopRecording();
            store.setSearchState(store.searchStates.READY);
            throw e;
        }

        this.finishOpening();
    }

    async startContinuous(durationSecs) {
        // Serialise against any in-flight startContinuous/stopContinuous so a
        // rapid toggle cannot leave two AudioContexts alive at once.
        if (this._continuousTransition) await this._continuousTransition;
        if (store.isListening()) return;

        // A one-shot recording holds its own pipeline. Opening a second one on
        // top leaves two live AudioContexts on the same microphone, so the
        // recording is torn down first — "Follow session" is reachable from the
        // Search screen while a recording is running, and must not have to be
        // disabled to stay safe.
        if (this._mode === 'recording') {
            await (this._native ? this._closeNative() : this._teardownPipeline());
        }

        this._continuousTransition = (async () => {
            store.setSearchState(store.searchStates.LISTENING);
            this._setSilentInput(null);
            this._setSoundLost(false);
            this._ringBuffer = [];
            this._ringTimes = [];

            try {
                await (this._native
                    ? this._openNative('continuous')
                    : this._openPipeline('continuous', durationSecs));
            } catch (e) {
                store.setSearchState(store.searchStates.READY);
                throw e;
            }
            console.debug(`Continuous mode: max chunks ${this._ringBufferMaxChunks}`);
        })();

        try {
            await this._continuousTransition;
        } catch (e) {
            this._continuousTransition = null;
            await this.stopContinuous();
            throw e;
        }
        this._continuousTransition = null;
    }

    // `tap(chunk, sampleRate)` for every continuous chunk until removed. The
    // chunk is shared with the ring buffer: read it, never modify it.
    addContinuousTap(tap) {
        if (this._native) return this._native.tapAudio(tap);
        this._continuousTaps.add(tap);
        return () => this._continuousTaps.delete(tap);
    }

    // ---- the iOS app's own recorder ----------------------------------------
    //
    // There, a native engine owns the microphone (services/nativeCapture.js),
    // so that a session and the live view survive the lock screen. This
    // service then never opens the web view's own. What is opened here, for a
    // search or practising, holds the same engine.
    useNative(native) {
        this._native = native;
        native.on('level', ({ silent }) => {
            if (!silent) this._setSilentInput(null);
            else if (!this._silentInput) this._setSilentInput(this.appliedAudioSettings || {});
        });
        native.on('status', status => {
            if (!status.running) return this._setSilentInput(null);
            this.appliedAudioSettings = {
                label: status.input, channelCount: status.channels, sampleRate: native.sampleRate, native: true,
            };
        });
    }

    get _nativeRunning() { return !!(this._native && this._native.running); }

    async _openNative(mode) {
        this._mode = mode;
        this._recordingSampleRate = this._native.sampleRate;
        const recording = mode === 'recording';
        if (recording) await ffBackend.setSampleRate(this._native.sampleRate);
        await this._native.start({ windowSeconds: 10, stepSeconds: 5 }, recording ? 'record' : 'monitor');
        if (!recording) return;
        // The detector takes windows of exactly this size, and the rest of a
        // window at the end is dropped, as from the web view's microphone.
        let rest = new Float32Array(0);
        this._endNativeTap = this._native.tapAudio(chunk => {
            const samples = new Float32Array(rest.length + chunk.length);
            samples.set(rest);
            samples.set(chunk, rest.length);
            let at = 0;
            for (; at + this.bufferSize <= samples.length; at += this.bufferSize) {
                const piece = samples.slice(at, at + this.bufferSize);
                this._recordingPcm.push(piece);
                if (this._recordingPcm.length > NATIVE_RECORDING_CHUNKS) this._recordingPcm.shift();
                ffBackend.feedSinglePCMWindow(piece);
            }
            rest = samples.slice(at);
        });
    }

    async _closeNative() {
        const mode = this._mode;
        this._mode = null;
        const endTap = this._endNativeTap;
        this._endNativeTap = null;
        try {
            if (endTap) await endTap();
        } finally {
            if (mode) await this._native.stop(mode === 'recording' ? 'record' : 'monitor');
        }
    }

    // The live view or a session is starting: a search recording gives way.
    async releaseForNative() {
        if (this._mode === 'recording') await this._closeNative();
    }

    // What was just heard, from whichever microphone is open.
    async recentAudio() {
        if (this._nativeRunning) return this._native.recentAudio();
        return { pcm: this.getContinuousAudio(), sampleRate: this.sampleRate };
    }

    getContinuousAudio() {
        const chunks = this._ringBuffer || [];
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const out = new Float32Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.length;
        }
        return out;
    }

    async stopContinuous() {
        if (this._continuousTransition) {
            // Wait for any in-flight start before tearing down — otherwise we
            // may try to disconnect resources that haven't been wired up yet.
            try { await this._continuousTransition; } catch (_) { /* swallow */ }
        }
        await this._endCapture();

        this._setSilentInput(null);
        this._setSoundLost(false);
        this._saveCaptureStats({ force: true });
        this._ringBuffer = [];
        this._ringTimes = [];
        this._rmsSquaredSum = 0;
        this._rmsSampleCount = 0;
        this._peakSquared = 0;
        // Still open for the live view or a session.
        if (this._native && this._native.held('listen')) return;
        store.setSearchState(store.searchStates.READY);
    }

    async stopRecording() {
        // There is never a use case where we don't want this to be in working state
        //  Even if the mic has failed to open we might still have to wait a second
        //  before the audio context closes.
        store.setSearchState(store.searchStates.WORKING);

        // Make sure we don't try to close whilst in the process
        //  of opening.
        await this.opening;

        await this._endCapture();

        // Finalise the retained recording into the store so Results can export
        // it as a WAV test clip.
        if (this._recordingPcm && this._recordingPcm.length) {
            const total = this._recordingPcm.reduce((n, c) => n + c.length, 0);
            const out = new Float32Array(total);
            let offset = 0;
            for (const chunk of this._recordingPcm) {
                out.set(chunk, offset);
                offset += chunk.length;
            }
            store.state.lastRecordedPcm = out;
            store.state.lastRecordedSampleRate = this._recordingSampleRate || 48000;
        }
        this._recordingPcm = [];

        this._rmsSquaredSum = 0;
        this._rmsSampleCount = 0;
        this._peakSquared = 0;
    }

    // Shared stop path: mark the capture as no longer wanted, let any in-flight
    // recovery notice (via the generation bump) and finish, then tear down.
    async _endCapture() {
        if (this._native) return this._closeNative();
        this._captureGeneration++;
        this._mode = null;
        this._continuousDurationSecs = null;
        this._recoveryFailures = 0;
        this._nextRecoveryAt = 0;

        // Let any in-flight check or recovery run to completion first — with
        // _mode cleared and the generation bumped they will bail out on their
        // own, but tearing down underneath them would leave a half-built
        // pipeline (and possibly an open microphone) behind.
        if (this._healthCheck) {
            try { await this._healthCheck; } catch (_) { /* swallow */ }
        }
        if (this._recovering) {
            try { await this._recovering; } catch (_) { /* swallow */ }
        }
        // A recovery that got as far as re-opening will have set _mode again
        // before it noticed the generation bump.
        this._mode = null;

        await this._teardownPipeline();
    }
}

const micService = new MicService();
export default micService;
