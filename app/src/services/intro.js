// Whether the introduction is to be shown (js/intro.mjs). Per device, in
// localStorage.
import Vue from 'vue';
import { keys } from 'idb-keyval';
import { introStatus } from '@/js/intro.mjs';

const STORAGE_KEY = 'intro';

// `due`: shown by itself when the Search page is. `open`: asked for.
export const introState = Vue.observable({ due: false, open: false });

/**
 * Call as the app opens, before it has stored anything: a tune database or a
 * setting saved by this very launch would read as earlier use.
 *
 * When the device's data or the remembered answer cannot be read or written,
 * nothing is shown: it would come back at every launch.
 */
export async function checkIntro() {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        const usedBefore = localStorage.getItem('userSettings') !== null
            || localStorage.getItem('newsSeen') !== null
            || (stored === null && (await keys()).length > 0);
        const status = introStatus(stored, usedBefore);
        if (status !== stored) localStorage.setItem(STORAGE_KEY, status);
        introState.due = status === 'due';
    } catch (e) {
        console.warn('Could not tell whether the introduction has been shown:', e && e.message);
    }
}

export function openIntro() {
    introState.open = true;
}

/** Finished or skipped. */
export function closeIntro() {
    introState.open = false;
    introState.due = false;
    try { localStorage.setItem(STORAGE_KEY, 'seen'); } catch (e) { /* only not remembered */ }
}
