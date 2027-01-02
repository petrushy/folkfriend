// What the Dropbox panels say about the state in services/dropbox.js. Pure.
import { formatDateTime } from './dateFormat.mjs';

// The sentence under a session's status: what it means for the recording.
export function backupDetail(label, verifiedAt = 0) {
    const checked = verifiedAt ? ` Last checked ${formatDateTime(verifiedAt)}.` : '';
    if (label === 'Backed up so far') return `The finished parts are in Dropbox. The last part follows when the session is finished.${checked}`;
    if (label === 'Backed up, updating details') return `The audio is in Dropbox. The tune list there is being updated.${checked}`;
    if (label === 'Backed up, saving playable file') return 'The recording is in Dropbox. A copy as one playable file is being added.';
    if (label === 'Backed up') return `The whole recording is in Dropbox.${checked}`;
    if (/^Backing up/.test(label)) return 'Keep FolkFriend open. If the phone locks, the upload stops and goes on when you come back.';
    return {
        'Waiting to back up': 'Not all of this recording is in Dropbox yet. It is uploaded while FolkFriend is open.',
        'Backup pending': 'Not all of this recording is in Dropbox yet. The last attempt was interrupted and is repeated by itself.',
        'Local only': 'This recording is only on this device.',
        'Reconnect required': 'This device is signed out of Dropbox, so nothing is backed up.',
        'Dropbox full': 'Not all of this recording is in Dropbox. Free some space there, then choose Check again.',
    }[label] || '';
}

export function isBackedUp(label) { return /^Backed up/.test(label || ''); }

// The state of the account as a whole: signed in or not, and how far it is.
// `level` is 'off', 'action', 'working', 'waiting' or 'ok'.
export function accountStatus(state) {
    if (!state.enabled) return { level: 'off', title: 'Not connected to Dropbox', text: 'Recordings are kept on this device only.' };
    if (!state.connected) return { level: 'action', title: 'Signed out of Dropbox', text: 'Nothing is backed up until you reconnect.' };
    const title = 'Connected to Dropbox';
    const labels = Object.values(state.sessions).filter(label => label !== 'Local only');
    const done = labels.filter(isBackedUp).length;
    const review = labels.filter(label => label === 'Needs review').length;
    const count = !labels.length ? 'No recordings to back up yet.'
        : done === labels.length ? `All ${done} recordings are backed up.`.replace('All 1 recordings are', 'The one recording is')
            : `${done} of ${labels.length} recordings are backed up.`;
    if (labels.includes('Dropbox full')) return { level: 'action', title, text: `${count} Dropbox is full.` };
    if (review) return { level: 'action', title, text: `${count} ${review} need${review === 1 ? 's' : ''} your choice: open the session.` };
    const now = state.activity;
    if (state.busy && now && now.kind !== 'details') {
        const name = now.name ? `“${now.name}”` : 'a session';
        const doing = now.kind === 'upload' ? `Uploading ${name}, ${now.percent}%.`
            : now.kind === 'file' ? `Saving ${name} as a playable file.` : `Checking ${name} again, ${now.percent}%.`;
        return { level: now.kind === 'check' && done === labels.length ? 'ok' : 'working', title, text: `${count} ${doing}` };
    }
    return { level: done === labels.length ? 'ok' : 'waiting', title, text: count };
}
