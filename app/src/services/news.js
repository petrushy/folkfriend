// Which News posts this device has not seen. Per device, in localStorage:
// losing it only marks the newest post as new once more.
import Vue from 'vue';
import { NEWS, parseSeen, unseenPosts } from '@/js/news.mjs';

const STORAGE_KEY = 'newsSeen';

function readSeen() {
    try { return parseSeen(localStorage.getItem(STORAGE_KEY)); } catch (e) { return null; }
}

// Reactive, so the menu and the Search page follow without an event.
export const newsState = Vue.observable({ unseen: unseenPosts(NEWS, readSeen()) });

export function markNewsSeen() {
    if (!newsState.unseen.length) return;
    newsState.unseen = [];
    try { localStorage.setItem(STORAGE_KEY, String(NEWS[0].id)); } catch (e) { /* only not remembered */ }
}
