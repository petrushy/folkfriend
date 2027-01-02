// Plays the metronome: one looping <audio> element, like any music file, so it
// carries on across pages and with the screen locked. Speeding up may take
// several files, one after the other. js/metronome.mjs makes
// the file and explains why it is one.
import Vue from 'vue';
import { bpmAt, bpmForBar, cleanSettings, lastClick, metronomeFile, parseMeter } from '@/js/metronome.mjs';
import { applyActionHandlers, applyMetadata, applyPlaybackState, clearMediaSession, MEDIA_ACTIONS } from '@/js/mediaSession.mjs';
import { playerHost } from '@/services/sessionPlayerHost.js';

const STORAGE_KEY = 'metronome';
// Dragging the tempo slider makes one new file, not one per step.
const CHANGE_DELAY_MS = 200;

function loadSettings() {
    try { return cleanSettings(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch (e) { return cleanSettings(null); }
}

// `bpm` is the tempo that was set, `nowBpm` the one being played.
const saved = loadSettings();
export const metronome = Vue.observable({ ...saved, nowBpm: saved.bpm, playing: false, error: '' });

const settings = () => ({ meter: metronome.meter, bpm: metronome.bpm, ramp: { ...metronome.ramp } });

let audio = null;
let url = null;
let loaded = '';
let file = null;
let changeTimer = null;
let card = null;

function element() {
    if (audio) return audio;
    audio = new Audio();
    // The element has the last word: the lock screen, a phone call or
    // unplugged headphones can stop it too.
    for (const event of ['play', 'pause', 'error']) {
        audio.addEventListener(event, () => {
            // The end of one file of several is not a stop.
            if (event === 'pause' && audio.ended) return;
            metronome.playing = !audio.paused && !audio.error;
            syncCard();
        });
    }
    audio.addEventListener('ended', () => { if (file.next !== null) play(file.next); });
    audio.addEventListener('timeupdate', showTempo);
    return audio;
}

function showTempo() {
    metronome.nowBpm = bpmAt(file.sections, audio.currentTime);
}

// How brightly the beat shows right now, 0 to 1: full on the first beat of the
// bar, less on the others, gone within FLASH_SECONDS. Read from where the sound
// is, so it cannot drift from it.
const FLASH_SECONDS = 0.18;
export function beatLight() {
    if (!metronome.playing || !file) return 0;
    const click = lastClick(parseMeter(metronome.meter), file.sections, audio.currentTime);
    if (!click) return 0;
    return Math.max(0, 1 - click.ago / FLASH_SECONDS) * (click.accent ? 1 : 0.6);
}

// The lock screen's card. A session recording that is playing keeps it.
function syncCard() {
    const session = navigator.mediaSession;
    if (!session || typeof MediaMetadata !== 'function') return;
    const ours = card !== null && session.metadata === card;
    if (metronome.playing) {
        if (playerHost.playback.playing) return;
        applyMetadata(navigator, MediaMetadata, {
            title: 'Metronome', artist: 'FolkFriend', album: `${metronome.meter}, ${metronome.bpm} a minute`,
        }, null);
        card = session.metadata;
        applyActionHandlers(navigator, {
            ...Object.fromEntries(MEDIA_ACTIONS.map(action => [action, null])),
            play: startMetronome,
            pause: stopMetronome,
        });
        applyPlaybackState(navigator, true);
    } else if (ours) {
        applyPlaybackState(navigator, false);
    }
}

// Call it inside the user's tap: iOS starts sound nowhere else.
export function startMetronome() {
    clearTimeout(changeTimer);
    metronome.error = '';
    return play(0);
}

function play(index) {
    const player = element();
    const wanted = JSON.stringify([settings(), index]);
    if (loaded !== wanted || player.error) {
        const previous = url;
        file = metronomeFile(settings(), index);
        url = URL.createObjectURL(file.wav);
        player.src = url;
        player.loop = file.next === null;
        loaded = wanted;
        if (previous) URL.revokeObjectURL(previous);
    } else {
        player.currentTime = 0;
    }
    metronome.nowBpm = file.sections[0].bpm;
    return player.play().catch(error => {
        // Stopped, or given a new tempo, before it had started.
        if (error && error.name === 'AbortError') return;
        console.error('Metronome', error);
        metronome.playing = false;
        metronome.error = 'The metronome could not start. Tap play to try again.';
    });
}

export function stopMetronome() {
    clearTimeout(changeTimer);
    if (audio) audio.pause();
}

// The panel was closed with the metronome stopped: nothing is left to resume.
export function releaseMetronomeCard() {
    if (metronome.playing || card === null) return;
    if (navigator.mediaSession && navigator.mediaSession.metadata === card) clearMediaSession(navigator);
    card = null;
}

export function toggleMetronome() {
    return metronome.playing ? stopMetronome() : startMetronome();
}

// `change` holds only what changes: meter, bpm, and any part of ramp.
export function setMetronome(change) {
    const before = settings();
    const next = cleanSettings({ ...before, ...change, ramp: { ...before.ramp, ...change.ramp } }, before);
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    Object.assign(metronome, next);
    if (!metronome.playing) metronome.nowBpm = next.bpm;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch (e) { /* only not remembered */ }
    clearTimeout(changeTimer);
    if (metronome.playing) {
        changeTimer = setTimeout(() => { if (metronome.playing) startMetronome(); }, CHANGE_DELAY_MS);
    }
}

// A tune's own beat, at the speed its score is played. A tune without a usable
// meter changes nothing.
export function setMetronomeForTune({ meter, msPerMeasure }) {
    const parsed = parseMeter(meter);
    if (parsed) setMetronome({ meter: parsed.name, bpm: bpmForBar(parsed, msPerMeasure) });
}
