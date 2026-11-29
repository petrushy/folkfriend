// Turns the record-collection sync state (sync.js getRecordsSyncState) into the
// one line Settings shows under the favourites line: sessions, places,
// hearings and sets. Pure, so every wording is tested without Vue.
//
// `level` is 'ok', 'pending', 'error' or 'unknown' (not yet confirmed by the
// account), as for favourites. `reconnect` says whether offering Reconnect
// makes sense: whenever the line is not plainly fine.

import { formatDateTime } from './dateFormat.mjs';

const NOUNS = {
    liveSessions: ['session', 'sessions'],
    places: ['place', 'places'],
    sightings: ['hearing', 'hearings'],
    tuneSets: ['set', 'sets'],
};
// Display order: sessions first, since they are what people check.
const ORDER = ['liveSessions', 'tuneSets', 'places', 'sightings'];

function countPhrase(byCollection) {
    const parts = [];
    const names = [...ORDER, ...Object.keys(byCollection || {}).filter(n => !ORDER.includes(n))];
    for (const name of names) {
        const n = Number((byCollection || {})[name]) || 0;
        if (!n) continue;
        const [one, many] = NOUNS[name] || ['change', 'changes'];
        parts.push(`${n} ${n === 1 ? one : many}`);
    }
    if (parts.length <= 1) return parts[0] || '';
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function describeRecordSync(state, { online = true, now = Date.now() } = {}) {
    const s = state || {};
    const pending = Number(s.pending) || 0;
    const what = countPhrase(s.pendingByCollection) || `${pending} changes`;
    const listenerErrors = Object.entries(s.listenerErrors || {});
    const listening = s.listening || [];
    const serverSeen = s.serverSeen || [];

    if (listenerErrors.length) {
        const [, code] = listenerErrors[0];
        return {
            level: 'error',
            reconnect: true,
            text: `Sessions sync is not connected (${code}). Changes are kept on this device.` +
                (pending ? ` ${what} not synced.` : ''),
        };
    }
    if (pending && s.lastError) {
        return {
            level: 'error',
            reconnect: true,
            text: `${what} not synced — your account refused the change (${s.lastError}). ` +
                'They are safe on this device.',
        };
    }
    if (pending && !online) {
        return { level: 'pending', reconnect: false, text: `${what} not synced yet — this device is offline.` };
    }
    if (pending) {
        return { level: 'pending', reconnect: true, text: `${what} waiting to sync…` };
    }
    if (!listening.length || listening.some(name => !serverSeen.includes(name))) {
        return {
            level: 'unknown',
            reconnect: online,
            text: online ? 'Checking sessions with your account…'
                : 'Offline — sessions will be checked with your account when you reconnect.',
        };
    }
    return { level: 'ok', reconnect: false, text: `Sessions, sets and places synced${confirmedSuffix(s.confirmedAt, now)}.` };
}

function confirmedSuffix(at, now) {
    if (!at) return '';
    const mins = Math.round((now - at) / 60000);
    if (mins < 1) return ' · confirmed just now';
    if (mins < 60) return ` · confirmed ${mins} min ago`;
    return ` · confirmed ${formatDateTime(at)}`;
}
