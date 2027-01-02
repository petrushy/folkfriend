// The iOS app's own recorder and detector, as the page sees them.
//
// The native side (ios/App/App/SessionCapture.swift) owns the microphone while
// a session is captured or the live view is open, and goes on recording and
// identifying while the phone is locked and this page is suspended or gone. So
// nothing here may depend on having been told something in time: the page
// PULLS. Analysed windows wait natively until read, a session's windows and
// audio are also on the phone's disk, and audio is only released once it has
// been stored here. The events are just a nudge to look.
//
// What a window means is not decided natively. It goes through the same rules
// as one analysed here (liveAnalysis._acceptNative).

export const NATIVE_SAMPLE_RATE = 48000;
// Level events come four times a second. Without one for this long the clocks
// stop being carried forward and the level reads as nothing.
const FRESH_MS = 1500;

function samplesFrom(base64) {
    const bytes = Uint8Array.from(atob(base64 || ''), c => c.charCodeAt(0));
    return Float32Array.from(new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1), s => s / 32768);
}

export class NativeCapture {
    // `plugin` is the Capacitor plugin and `readFile(path)` resolves to a
    // file's bytes. `beforeStart` gives the web view's microphone back first.
    constructor(plugin, { readFile, beforeStart = async () => {}, now = () => Date.now() } = {}) {
        this.plugin = plugin;
        this.readFile = readFile;
        this.beforeStart = beforeStart;
        this.now = now;
        this.sampleRate = NATIVE_SAMPLE_RATE;
        this.running = false;
        this.sessionId = null;
        this.problem = '';
        this.recording = null;
        this._level = { rms: 0, peak: 0 };
        this._clock = {};
        this._at = -Infinity;
        this._handlers = {};
        // Who has the microphone open: 'listen' (the live view or a session),
        // 'monitor' (Search, practising) and 'record' (a search recording).
        // Only 'listen' identifies tunes, goes on in the background and is
        // shown on the Lock Screen.
        this._holders = new Set();
        this._options = {};
        this._changing = Promise.resolve();
        this._taps = new Set();
    }

    // 'windows', 'segment', 'level', 'status', 'openLiveView'. One plugin subscription each,
    // for the life of the app.
    async connect() {
        await Promise.all([
            this.plugin.addListener('windows', () => this._emit('windows')),
            this.plugin.addListener('openLiveView', () => this._emit('openLiveView')),
            this.plugin.addListener('audio', ({ pcm }) => {
                const chunk = samplesFrom(pcm);
                for (const tap of this._taps) tap(chunk, this.sampleRate);
            }),
            this.plugin.addListener('segment', data => this._emit('segment', data)),
            this.plugin.addListener('state', status => this._adopt(status)),
            this.plugin.addListener('level', data => {
                this._level = { rms: data.rms || 0, peak: data.peak || 0 };
                this._tick(data);
                this._emit('level', data);
            }),
        ]);
        return this.status();
    }

    on(name, handler) { (this._handlers[name] = this._handlers[name] || []).push(handler); }
    _emit(name, data) { for (const handler of this._handlers[name] || []) handler(data); }

    _tick(clock) {
        this._clock = clock;
        this._at = this.now();
    }

    _adopt(status) {
        if (!status) return status;
        this.running = !!status.running;
        this.sessionId = status.sessionId || null;
        this.problem = status.problem || '';
        this.recording = status.recording || null;
        this._tick(status);
        this._emit('status', status);
        return status;
    }

    // The native clocks, carried on between two reports of them.
    _seconds(field) {
        const value = this._clock[field];
        if (typeof value !== 'number') return null;
        if (!this.running || this.problem) return value;
        return value + Math.min(FRESH_MS, Math.max(0, this.now() - this._at)) / 1000;
    }

    get seconds() { return this._seconds('seconds') || 0; }
    get sessionSeconds() { return this._seconds('sessionSeconds'); }
    get audioSeconds() { return this._seconds('audioSeconds'); }
    get level() { return this.now() - this._at < FRESH_MS ? this._level : { rms: 0, peak: 0 }; }

    async status() { return this._adopt(await this.plugin.status()); }

    held(holder) { return this._holders.has(holder); }

    // One change at a time, each for the holders there are when its turn comes.
    _apply() {
        const run = async () => {
            if (this._holders.size) {
                return this._adopt(await this.plugin.start({ ...this._options, keep: this.held('listen') }));
            }
            await this.plugin.stop();
            return this.status();
        };
        const result = this._changing.then(run);
        this._changing = result.catch(() => {});
        return result;
    }

    async start({ windowSeconds, stepSeconds }, holder = 'listen') {
        if (holder === 'listen') await this.beforeStart();
        if (holder === 'listen' || !this.held('listen')) this._options = { windowSeconds, stepSeconds };
        this._holders.add(holder);
        try {
            return await this._apply();
        } catch (e) {
            this._holders.delete(holder);
            throw e;
        }
    }

    // Closes the microphone when nobody else has it open.
    stop(holder = 'listen') {
        this._holders.delete(holder);
        return this._apply();
    }

    // `tap(chunk, sampleRate)` for all audio from now on. The returned function
    // ends it, and resolves when the last chunk has been delivered.
    tapAudio(tap) {
        this._taps.add(tap);
        const on = this.plugin.stream({ on: true });
        on.catch(e => console.warn('Could not read the microphone:', e && e.message));
        return async () => {
            if (!this._taps.has(tap)) return;
            try {
                await on;
                if (this._taps.size === 1) await this.plugin.stream({ on: false });
            } finally {
                this._taps.delete(tap);
            }
        };
    }

    async retry() { return this._adopt(await this.plugin.retry()); }

    async beginSession(sessionId, seconds) {
        return this._adopt(await this.plugin.beginSession({ sessionId, seconds }));
    }

    async endSession() { return this._adopt(await this.plugin.endSession()); }

    // Windows after `seq`; asking says the earlier ones are done with.
    async windows(seq) {
        const { windows, status } = await this.plugin.windows({ after: seq });
        this._adopt(status);
        return windows || [];
    }

    // A session's windows after its n-th, from disk.
    async journal(sessionId, n) {
        const { windows, status } = await this.plugin.journal({ sessionId, after: n });
        this._adopt(status);
        return windows || [];
    }

    async startRecording(options) {
        this._adopt(await this.plugin.startRecording(options));
        return this.recording;
    }

    // Resolves to where the recording ended, or null when there was none.
    async stopRecording() {
        const { endSeconds } = await this.plugin.stopRecording() || {};
        this.recording = null;
        return typeof endSeconds === 'number' ? endSeconds : null;
    }

    setMuted(muted) {
        return this.plugin.setMuted({ muted }).then(status => this._adopt(status));
    }

    async segments(sessionId) { return (await this.plugin.segments({ sessionId })).segments || []; }

    async readSegment(segment) {
        const bytes = await this.readFile(segment.path);
        if (bytes.byteLength !== segment.bytes) throw new Error('The recording could not be read from the device.');
        return bytes;
    }

    releaseSegment(sessionId, name) { return this.plugin.releaseSegment({ sessionId, name }); }
    async storedSessions() { return (await this.plugin.storedSessions()).ids || []; }

    // `audio` also removes audio that has not been stored here.
    forget(sessionId, { audio = false } = {}) { return this.plugin.forget({ sessionId, audio }); }

    rejectTune(tuneId) { return this.plugin.rejectTune({ tuneId: String(tuneId) }); }

    async recentAudio() {
        const { pcm, sampleRate } = await this.plugin.recentAudio();
        return { pcm: samplesFrom(pcm), sampleRate };
    }

    // Settings' preferred source, for the title on the Lock Screen. The native
    // side does not know which source a tune is from. Call it again when the
    // setting or the index changes: it sends only what is new.
    syncPreferred(source, dataset) {
        this._preferredSync = (this._preferredSync || Promise.resolve()).catch(() => {}).then(async () => {
            const ids = dataset ? await source.tuneIDsOf(dataset) : '';
            if (ids === this._preferredIDs) return;
            await this.plugin.preferTunes({ ids });
            this._preferredIDs = ids;
        });
        return this._preferredSync;
    }

    // Gives the native detector the index the page has loaded, unless it has
    // it already. `source` is the backend.
    syncIndex(source) {
        this._indexSync = (this._indexSync || Promise.resolve()).catch(() => {}).then(async () => {
            const wanted = await source.indexSignature();
            if (!wanted || (await this.plugin.status()).indexSignature === wanted) return false;
            await this.plugin.beginIndex();
            const sent = await source.exportIndex(text => this.plugin.appendIndex({ text }));
            // It changed while it was being sent. The change asks again.
            if (!sent) return false;
            await this.plugin.commitIndex({ signature: sent });
            return true;
        });
        return this._indexSync;
    }
}
