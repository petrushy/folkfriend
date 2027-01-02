// The tuner's listening: the microphone, shared with whatever else has it
// open, and a pitch reading about 25 times a second. Dependencies are injected
// so this runs in node; services/tuner.js wires the real ones.
//
// A tuning pause is usually in the MIDDLE of a session, so:
//   - a microphone that is already open is read along with, and left open;
//   - one opened here is closed again, unless a session or the live view has
//     started on it since;
//   - when its owner closes it, the tuner opens its own;
//   - a search recording is never interrupted: the tuner waits for it.

import { PitchDetector } from './pitchDetector.mjs';
import { PitchTracker } from './tuner.mjs';

// As much as the live view keeps, in case it starts on this microphone.
const WINDOW_SECONDS = 10;
const STEP_SECONDS = 0.04;
// After the reference tone stops, the room still rings with it.
const TONE_TAIL_SECONDS = 0.3;

export class TunerListener {
    // deps: { mic, sessionListening, onPitch, onStatus }
    //   mic      startContinuous(s), stopContinuous(), addContinuousTap(f),
    //            isListening(), isReady()
    //   onPitch  called with each PitchTracker result
    //   onStatus called with 'opening', 'listening', 'waiting' (the microphone
    //            is busy with a search) or 'failed', and the error
    constructor(deps) {
        this.deps = deps;
        this.active = false;
        this.deaf = false;
        this._ownsMic = false;
        this._opening = null;
        this._endTap = null;
        this._forget();
    }

    _forget() {
        this._detector = null;
        this._tracker = new PitchTracker();
        this._samples = null;
        this._heard = 0;
        this._unread = 0;
        this._deafFor = 0;
    }

    start() {
        if (this.active) return this._open();
        this.active = true;
        this._forget();
        return this._open();
    }

    // Attached anew each time the microphone opens: the iPhone app's engine
    // forgets who is reading along when it closes.
    _attach() {
        if (!this._endTap) this._endTap = this.deps.mic.addContinuousTap((chunk, rate) => this._hear(chunk, rate));
    }

    async _detach() {
        const endTap = this._endTap;
        this._endTap = null;
        if (endTap) await endTap();
    }

    async stop() {
        if (!this.active) return;
        this.active = false;
        // One that is still opening is closed by _open.
        const release = this._opening ? null : this._release();
        await Promise.all([this._detach(), release]);
    }

    async _release() {
        const owned = this._ownsMic;
        this._ownsMic = false;
        if (owned && !this.deps.sessionListening()) await this.deps.mic.stopContinuous();
    }

    // Call it when the microphone's state changed: it may have been closed.
    stateChanged() {
        if (this.active) this._open();
    }

    _open() {
        const { mic, onStatus } = this.deps;
        if (mic.isListening()) this._attach();
        else this._detach().catch(e => console.warn('The tuner could not stop reading:', e && e.message));
        if (this._opening) return this._opening;
        if (mic.isListening()) {
            onStatus('listening');
            return Promise.resolve();
        }
        this._ownsMic = false;
        if (!mic.isReady()) {
            onStatus('waiting');
            return Promise.resolve();
        }
        onStatus('opening');
        // Not in this same step: opening announces itself, which comes back
        // here and has to find _opening set.
        this._opening = Promise.resolve().then(async () => {
            try {
                await mic.startContinuous(WINDOW_SECONDS);
                this._ownsMic = true;
                if (this.active) onStatus('listening');
            } catch (e) {
                if (this.active) onStatus('failed', e);
            } finally {
                this._opening = null;
            }
            // The page was left while the microphone was opening.
            if (!this.active) await this._release();
        });
        return this._opening;
    }

    // While the reference tone plays, the microphone would only hear that.
    setDeaf(deaf) {
        this.deaf = deaf;
        if (deaf) return;
        this._forget();
        this._deafFor = TONE_TAIL_SECONDS;
    }

    // In steps, however long the piece: the iPhone app's are longer than one.
    _hear(chunk, rate) {
        const step = Math.ceil(STEP_SECONDS * rate);
        for (let at = 0; at < chunk.length; at += step) this._read(chunk.subarray(at, at + step), rate);
    }

    _read(chunk, rate) {
        if (!this.active || this.deaf || !(rate > 0)) return;
        if (this._deafFor > 0) {
            this._deafFor -= chunk.length / rate;
            return;
        }
        if (!this._detector || this._detector.sampleRate !== rate) {
            this._forget();
            this._detector = new PitchDetector(rate);
            this._samples = new Float32Array(this._detector.size);
        }
        const kept = this._samples;
        const size = kept.length;
        kept.copyWithin(0, chunk.length);
        kept.set(chunk, size - chunk.length);
        this._heard += chunk.length;
        this._unread += chunk.length;
        if (this._heard < size || this._unread < STEP_SECONDS * rate) return;
        this._unread = 0;
        this.deps.onPitch(this._tracker.push(this._detector.detect(kept), this._heard / rate));
    }
}
