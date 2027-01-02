// The one Sound setting of every score and set (js/playSound.mjs), kept on this
// device like the metronome's and the tuner's.
import Vue from 'vue';
import { cleanPlaySound } from '@/js/playSound.mjs';

const STORAGE_KEY = 'playSound';

function load() {
    try { return cleanPlaySound(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch (e) { return cleanPlaySound(null); }
}

export const playSound = Vue.observable(load());

export function setPlaySound(change) {
    Object.assign(playSound, cleanPlaySound({ ...playSound, ...change }));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(playSound)); } catch (e) { /* only not remembered */ }
}
