// The tuner wired to the real microphone, and its reference tone. The rules
// are in js/tuner.mjs, the microphone sharing in js/tunerListener.mjs.
import eventBus from '@/eventBus.js';
import { TunerListener } from '@/js/tunerListener.mjs';
import { cleanTunerSettings, toneOvertones } from '@/js/tuner.mjs';
import { declarePlayback, resumeContext } from '@/js/tuneSynth.mjs';
import liveAnalysisService from '@/services/liveAnalysis.js';
import micService from '@/services/mic.js';
import store from '@/services/store.js';

const STORAGE_KEY = 'tuner';

export function loadTunerSettings() {
    try { return cleanTunerSettings(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch (e) { return cleanTunerSettings(null); }
}

export function saveTunerSettings(settings) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* only not remembered */ }
}

// One for the page that shows it: { start, stop, setDeaf }.
export function createTunerListener({ onPitch, onStatus }) {
    const listener = new TunerListener({
        mic: {
            startContinuous: s => micService.startContinuous(s),
            stopContinuous: () => micService.stopContinuous(),
            addContinuousTap: tap => micService.addContinuousTap(tap),
            isListening: () => store.isListening(),
            isReady: () => store.isReady(),
        },
        sessionListening: () => liveAnalysisService.isListening,
        onPitch,
        onStatus,
    });
    const changed = () => listener.stateChanged();
    return {
        // Again after a failure, to try once more.
        start() {
            eventBus.$off('setSearchState', changed);
            eventBus.$on('setSearchState', changed);
            return listener.start();
        },
        stop() {
            eventBus.$off('setSearchState', changed);
            return listener.stop();
        },
        setDeaf: deaf => listener.setDeaf(deaf),
    };
}

// ---- the reference tone ----------------------------------------------------

const TONE_LEVEL = 0.5;
// Long enough not to click.
const FADE_SECONDS = 0.03;
let tone = null;

// Call it inside the user's tap: iOS starts sound nowhere else. Replaces a
// tone that is playing. Rejects with a message for the user.
export async function startTone(frequency) {
    stopTone();
    declarePlayback(micService.inUse);
    const context = new AudioContext();
    const gain = context.createGain();
    const oscillator = context.createOscillator();
    const overtones = toneOvertones(frequency);
    oscillator.setPeriodicWave(context.createPeriodicWave(
        new Float32Array(overtones.length + 1), Float32Array.from([0, ...overtones])));
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(TONE_LEVEL, context.currentTime + FADE_SECONDS);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    const mine = tone = { context, gain };
    try {
        await resumeContext(context);
    } catch (e) {
        // Stopped or replaced while it was starting: not a failure.
        if (tone !== mine) return;
        stopTone();
        throw e;
    }
}

export function stopTone() {
    if (!tone) return;
    const { context, gain } = tone;
    tone = null;
    gain.gain.cancelScheduledValues(context.currentTime);
    gain.gain.setTargetAtTime(0, context.currentTime, FADE_SECONDS / 3);
    setTimeout(() => context.close().catch(() => {}), 4 * FADE_SECONDS * 1000);
}
