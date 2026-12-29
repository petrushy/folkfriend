// Where in the tune a RECORDING is: the live view's line marking while it
// follows a session recording (js/recordingFollow.mjs).
//
// The tune comes from the session's list, so only the position is missing. It
// is read from the recording's own audio: a stretch around the playhead is
// decoded and transcribed (no microphone, no search), and the same follower as
// the live view's (js/scoreFollower.mjs) places it on the score.
//
// Two things a recording can do that a room cannot:
//
// - It can be read AHEAD. Windows end up to AHEAD_SECONDS after the playhead,
//   so the place is known before the music gets there, and the first window
//   after a jump is centred on the playhead instead of trailing it.
// - It can JUMP: a seek, another tune, a loop going round. `epoch` counts the
//   jumps; what was known about the place before one says nothing after it.
//
// All positions are on the recording's clock (ms into the session's audio),
// never the wall clock, so pausing and slowing down need no handling.
//
// Pure apart from what is injected, so it runs in node.
import { recordingParts } from './clipWindow.mjs';
import { mixToMono, leadingPaddingSeconds } from './sessionExport.mjs';
import { windowPosition } from './scorePosition.mjs';

export const WINDOW_SECONDS = 10;
export const AHEAD_SECONDS = 5;
export const STEP_SECONDS = 3;
export const MIN_WINDOW_SECONDS = 4;
// Decoded at once and kept, so consecutive windows share one read.
export const BLOCK_SECONDS = 30;
// The most that is decoded at once when a part cannot be decoded in pieces: an
// imported M4A/WAV is only a file when it is whole. ~200 MB while decoding.
export const MAX_WHOLE_SECONDS = 10 * 60;
export const POLL_MS = 250;
// Consecutive failures before giving up until the next jump.
export const MAX_FAILURES = 3;

export const NOTE_FINDING = 'finding the place…';
export const NOTE_TOO_LONG = 'line marking needs an MP3 of this recording';
export const NOTE_FAILED = 'the line cannot be read from this recording';

// Playback moved by more than playing for `wallMs` explains.
export function isJump(fromSeconds, toSeconds, wallMs, rate = 1) {
    const moved = toSeconds - fromSeconds;
    return moved < -0.5 || moved > (Math.max(0, wallMs) / 1000) * (rate || 1) + 1.5;
}

// The next window to analyse, { from, to } in session seconds, or null when
// the last one still reaches far enough. `part` is the contiguous stretch
// being played; `lastEnd` null after a jump.
export function nextWindow(playhead, part, lastEnd) {
    const latest = Math.min(part.endSeconds, playhead + AHEAD_SECONDS);
    let to = latest;
    if (lastEnd !== null) {
        if (lastEnd + STEP_SECONDS > latest) return null;
        // One step on, or straight to the newest when it has fallen behind.
        if (latest - lastEnd < 2 * STEP_SECONDS) to = lastEnd + STEP_SECONDS;
    }
    const from = Math.max(part.startSeconds, to - WINDOW_SECONDS);
    return to - from >= MIN_WINDOW_SECONDS ? { from, to } : null;
}

class Unavailable extends Error {}

// deps:
//   state()        -> { sessionId, manifest, seconds, rate } or null
//   buildClip(sessionId, from, to, manifest), playsWhole(track)
//   decode(blob)   -> an AudioBuffer-like
//   transcribe(pcm, sampleRate) -> { error, contour }
//   emit(), now() (wall ms), sleep(ms), visible()
export class RecordingPosition {
    constructor(deps) {
        this.deps = deps;
        this._run = 0;
        this._clear();
    }

    // Marking is off only for want of an MP3, which the user can do something about.
    get needsMp3() { return this.note === NOTE_TOO_LONG; }

    _clear() {
        this.position = null;
        this.epoch = 0;
        this.note = '';
        this._seen = null;
        this._lastEnd = null;
        this._failures = 0;
        this._block = null;
    }

    // Where the recording is now, on the clock the positions use.
    nowMs() {
        const s = this.deps.state();
        return s ? s.seconds * 1000 : 0;
    }

    start() {
        if (this.running) return;
        this.running = true;
        this._clear();
        this.note = NOTE_FINDING;
        this._loop(++this._run);
    }

    // Also lets go of the decoded audio.
    stop() {
        this.running = false;
        this._run++;
        this._clear();
    }

    async _loop(run) {
        while (run === this._run) {
            const started = this.deps.now();
            await this._step(run);
            if (run !== this._run) return;
            // Idle at least as long as it worked: a slow phone falls behind
            // and skips ahead rather than running flat out.
            await this.deps.sleep(Math.max(POLL_MS, this.deps.now() - started));
        }
    }

    // Notices a jump; returns the state, or null with nothing to read.
    _observe() {
        const s = this.deps.state();
        if (!s || !s.manifest) return null;
        const wall = this.deps.now();
        const part = recordingParts(s.manifest)
            .find(p => s.seconds >= p.startSeconds - 0.25 && s.seconds < p.endSeconds) || null;
        const partKey = part ? part.firstSegmentIndex : null;
        const seen = this._seen;
        if (seen && seen.sessionId !== s.sessionId) this._block = null;
        if (seen && (seen.sessionId !== s.sessionId || seen.partKey !== partKey ||
            isJump(seen.seconds, s.seconds, wall - seen.wall, Math.max(seen.rate, s.rate || 1)))) {
            this.epoch++;
            this.position = null;
            this.note = NOTE_FINDING;
            this._lastEnd = null;
            this._failures = 0;
            this.deps.emit();
        }
        this._seen = { sessionId: s.sessionId, seconds: s.seconds, wall, partKey, rate: s.rate || 1 };
        return part ? { ...s, part } : null;
    }

    async _step(run) {
        if (!this.deps.visible()) return;
        const s = this._observe();
        if (!s || this._failures >= MAX_FAILURES) return;
        const window = nextWindow(s.seconds, s.part, this._lastEnd);
        if (!window) return;
        const epoch = this.epoch;
        let contour = '';
        let heard = 0;
        let failure = null;
        try {
            const { samples, sampleRate } = await this._read(s, window, run);
            if (run !== this._run) return;
            heard = samples.length / sampleRate;
            // No notes found is an answer (a break, a muted stretch).
            const response = await this.deps.transcribe(samples, sampleRate);
            if (!response.error) contour = response.contour;
        } catch (e) {
            failure = e;
        }
        if (run !== this._run) return;
        // Jumped meanwhile: this is about somewhere else.
        this._observe();
        if (epoch !== this.epoch) return;
        this._lastEnd = window.to;
        if (failure) {
            this._failures = failure instanceof Unavailable ? MAX_FAILURES : this._failures + 1;
            if (this._failures >= MAX_FAILURES) {
                console.warn('Line marking: could not read the recording', failure);
                this.note = failure instanceof Unavailable ? failure.message : NOTE_FAILED;
                this.position = null;
                this.deps.emit();
            }
            return;
        }
        this._failures = 0;
        const position = windowPosition(contour, { readAt: window.to * 1000, windowSeconds: heard });
        // Too few notes keeps the previous place, which ages out by itself.
        if (!position) return;
        this.position = position;
        this.note = '';
        this.deps.emit();
    }

    // Mono samples of [from, to), out of the block already decoded if it can.
    async _read(s, { from, to }, run) {
        const trackIndex = s.part.trackIndex;
        const covers = b => b && b.trackIndex === trackIndex && b.from <= from + 0.05 && b.to >= to - 0.05;
        if (!covers(this._block)) {
            const block = await this._decodeBlock(s, from, to);
            if (run !== this._run) throw new Error('stopped');
            this._block = block;
        }
        const b = this._block;
        // Measured against the decoded length: the manifest's seconds are wall
        // clock, and the player scales by the same ratio.
        const perSecond = b.samples.length / (b.to - b.from);
        const samples = b.samples.slice(
            Math.max(0, Math.round((from - b.from) * perSecond)),
            Math.max(0, Math.round((to - b.from) * perSecond)));
        if (samples.length < MIN_WINDOW_SECONDS * b.sampleRate * 0.5) throw new Error('that part of the recording is missing');
        return { samples, sampleRate: b.sampleRate };
    }

    async _decodeBlock(s, from, to) {
        const { part, manifest, sessionId } = s;
        const track = (manifest.tracks || []).find(t => t.index === part.trackIndex) || {};
        const whole = this.deps.playsWhole(track);
        if (whole && part.endSeconds - part.startSeconds > MAX_WHOLE_SECONDS) throw new Unavailable(NOTE_TOO_LONG);
        const decode = async (a, b) => {
            const clip = await this.deps.buildClip(sessionId, a, b, manifest);
            if (!clip || !clip.blob) throw new Error('that part of the recording is missing');
            const buffer = await this.deps.decode(clip.blob);
            const channels = [];
            for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));
            let samples = mixToMono(channels);
            const pad = leadingPaddingSeconds(samples.length / buffer.sampleRate,
                { fromSeconds: clip.startSeconds, toSeconds: clip.endSeconds }, clip.trackStartSeconds);
            if (pad > 0) samples = samples.slice(Math.round(pad * buffer.sampleRate));
            return {
                trackIndex: part.trackIndex, from: clip.startSeconds, to: clip.endSeconds,
                samples, sampleRate: buffer.sampleRate,
            };
        };
        try {
            return await decode(from, Math.max(to, Math.min(part.endSeconds, from + BLOCK_SECONDS)));
        } catch (e) {
            // A browser may refuse a piece cut from mid-track and still decode
            // the part from its start (the export has the same fallback).
            if (whole || from <= part.startSeconds || to - part.startSeconds > MAX_WHOLE_SECONDS) throw e;
            return decode(part.startSeconds, Math.min(part.endSeconds, part.startSeconds + MAX_WHOLE_SECONDS));
        }
    }
}
