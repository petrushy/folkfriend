// Gets a tune ready to play with abcjs's synth.
//
// abcjs keeps every note it loads for the life of the page, as a promise, and
// it keeps the ones that FAILED too. One note that did not load once therefore
// made every tune with that note silent until the app was restarted, while
// tunes without it played. So failed notes are forgotten here, and the tune is
// tried once more.
import ABCJS from 'abcjs';
// Not exported by abcjs. The same module instance its synth uses, as long as
// both come from abcjs's source (its package.json "main" does).
import soundsCache from 'abcjs/src/synth/sounds-cache.js';
import { mixClicks } from './tuneClicks.mjs';
import { cutNotes } from './tuneParts.mjs';

const ATTEMPTS = 2;
const RESUME_DEADLINE_MS = 3000;

export async function forgetFailedNotes(cache = soundsCache) {
    for (const notes of Object.values(cache)) {
        for (const [name, note] of Object.entries(notes)) {
            // A note still loading loses the race and is kept.
            try { await Promise.race([note, null]); } catch (e) { delete notes[name]; }
        }
    }
}

function loadNote(url, context) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.responseType = 'arraybuffer';
        xhr.onload = () => {
            const bytes = xhr.response;
            if ((xhr.status !== 200 && xhr.status !== 0) || !bytes || !bytes.byteLength) {
                reject(new Error(`Could not load ${url}, status ${xhr.status}`));
                return;
            }
            const decoding = context.decodeAudioData(bytes, resolve, () => reject(new Error(`Could not decode ${url}`)));
            if (decoding && decoding.catch) decoding.catch(reject);
        };
        xhr.onerror = () => reject(new Error(`Could not load ${url}`));
        xhr.send();
    });
}

// Fills abcjs's cache before abcjs looks in it. Its own loader accepts only
// status 200, and in the iPhone app Capacitor answers every .mp3 with a reply
// that has no HTTP status, which the page sees as 0: no note ever loaded.
function loadNotes({ visualObj, audioContext, options }) {
    for (const event of visualObj.setUpAudio(options).tracks.flat()) {
        const instrument = ABCJS.synth.instrumentIndexToName[event.instrument];
        const name = ABCJS.synth.pitchToNoteName[event.pitch];
        if (!instrument || !name) continue;
        const notes = soundsCache[instrument] || (soundsCache[instrument] = {});
        if (notes[name]) continue;
        notes[name] = loadNote(`${options.soundFontUrl}${instrument}-mp3/${name}.mp3`, audioContext)
            .then(audioBuffer => ({ instrument, name, status: 'loaded', audioBuffer }));
        notes[name].catch(() => {}); // prime() reports it
    }
}

// How loud a slider at `percent` is. Squared, because halfway on a straight
// scale hardly sounds quieter.
export function gainOf(percent) { return (percent / 100) ** 2; }

// abcjs cuts a note's volume down to a whole number, too coarse for a quiet
// part: so the notes are made louder by this and the whole as much quieter.
const FINE = 100;

// abcjs's options, with the volume of each part in them. It hands over the
// notes as one list for each voice and, last, one for the chords.
function withVolumes(options, { melody, chords }, hasChords, pass) {
    return {
        ...options,
        soundFontVolumeMultiplier: options.soundFontVolumeMultiplier / FINE,
        sequenceCallback: tracks => tracks.forEach((notes, i) => {
            if (pass) notes.splice(0, notes.length, ...cutNotes(notes, pass));
            const gain = gainOf(hasChords && i === tracks.length - 1 ? chords : melody);
            if (!gain) notes.length = 0;
            for (const note of notes) note.volume *= gain * FINE;
        }),
    };
}

// Resolves to a synth that can be started, or throws a message for the user.
// `options` are abcjs's. `volumes` are percentages for melody, chords and
// metronome, and `clicks` are the metronome's, from tuneClicks(). `pass` plays only
// some of the tune (see tuneParts.mjs).
export async function prepareSynth({ clicks = [], pass = null, volumes, hasChords, ...rest }) {
    const options = { ...rest, options: withVolumes(rest.options, volumes, hasChords, pass) };
    for (let attempt = 1; ; attempt++) {
        const synth = new ABCJS.synth.CreateSynth();
        try {
            loadNotes(options);
            // init() swallows a note that did not load; prime() rejects on it.
            await synth.init(options);
            // What prime() makes its sound as long as.
            if (pass) synth.flattened.totalDuration = pass.length;
            await synth.prime();
        } catch (e) {
            console.error('Preparing the tune failed', e);
            await forgetFailedNotes();
            if (attempt < ATTEMPTS) continue;
            throw new Error('Could not load the sounds for this tune. Tap play to try again.');
        }
        if (!synth.audioBuffers.length) throw new Error('This score has no playable notes.');
        mixClicks(synth.audioBuffers[0], clicks, gainOf(volumes.metronome));
        return synth;
    }
}

// iOS can leave a context 'interrupted' (a call, Siri, the microphone), where
// resume() may never answer.
export async function resumeContext(context, deadlineMs = RESUME_DEADLINE_MS) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, deadlineMs); });
    try { await Promise.race([context.resume(), late]); } catch (e) { /* the state says it */ }
    clearTimeout(timer);
    if (context.state !== 'running') throw new Error('The sound could not start. Tap play to try again.');
}

// Without it iOS plays Web Audio as "ambient" sound, which silent mode mutes.
// Never while the microphone is in use: 'playback' does not allow capture.
export function declarePlayback(micInUse) {
    if (micInUse) return;
    try {
        const session = navigator.audioSession;
        if (session && session.type !== 'playback') session.type = 'playback';
    } catch (e) { /* not settable here */ }
}

// Starts a synth after `seconds` of count-in. The clicks are a sound of their own, so
// that a loop or a repeat does not play them again, and both are started by the audio
// clock. Until the tune begins the synth's position is negative.
export function startAfterCountIn(synth, context, { clicks, seconds }) {
    const [sound] = synth.audioBuffers;
    const counted = context.createBuffer(1, Math.ceil(seconds * sound.sampleRate), sound.sampleRate);
    mixClicks(counted, clicks);
    const now = context.currentTime;
    const play = (buffer, at) => {
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start(at);
        return source;
    };
    const tune = play(sound, now + seconds);
    tune.onended = () => synth.onEnded();
    // As abcjs's own start() leaves it, so its stop() and pause() work.
    synth.directSource = [tune, play(counted, now)];
    synth.startTimeSec = now + seconds;
    synth.pausedTimeSec = undefined;
    synth.isRunning = true;
}

// Repeats a playing tune without a gap. The next time round is the same
// sound, started by the audio clock where the last bar ends; nothing is
// prepared again, and the last note fades out over the first.
export class TuneLoop {
    constructor(synth, context) {
        this.synth = synth;
        this.context = context;
        // The buffer is longer than the music by the last note's fade.
        this.passSeconds = synth.duration - synth.fadeLength / 1000;
        this.next = null;
    }
    // Always one time ahead, so a busy or sleeping page cannot delay it.
    queue() {
        if (this.next) return;
        const source = this.context.createBufferSource();
        source.buffer = this.synth.audioBuffers[0];
        source.connect(this.context.destination);
        const at = Math.max(this.synth.startTimeSec + this.passSeconds, this.context.currentTime);
        source.start(at);
        // Among the synth's own sources, so its stop() and pause() reach it.
        this.synth.directSource.push(source);
        this.next = { source, at };
    }
    get nextHasStarted() { return !!this.next && this.context.currentTime >= this.next.at; }
    // Looping was turned off. One that has begun plays to its end.
    cancel() {
        if (!this.next || this.nextHasStarted) return;
        const { source } = this.next;
        source.stop();
        this.synth.directSource = this.synth.directSource.filter(s => s !== source);
        this.next = null;
    }
    // Makes the queued time round the current one. False if there is none.
    advance() {
        if (!this.next) return false;
        const { source, at } = this.next;
        for (const old of this.synth.directSource) {
            if (old === source) continue;
            old.onended = null;
            try { old.stop(); } catch (e) { /* already over */ }
        }
        source.onended = () => this.synth.onEnded();
        this.synth.directSource = [source];
        this.synth.startTimeSec = at;
        this.next = null;
        return true;
    }
    // Returns the position in seconds.
    pause() {
        if (this.nextHasStarted) this.advance();
        this.next = null; // stopped with the rest
        return this.synth.pause();
    }
    elapsed(latency = 0) {
        const seconds = this.context.currentTime - this.synth.startTimeSec - latency;
        return Math.max(0, this.next && seconds >= this.passSeconds ? seconds - this.passSeconds : seconds);
    }
}
