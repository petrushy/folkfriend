import assert from 'node:assert/strict';
import { accountStatus, backupDetail } from '../src/js/dropboxStatus.mjs';

const state = patch => ({ enabled: true, connected: true, busy: false, activity: null, sessions: {}, ...patch });

// Signed in or not is the first thing said, whatever else is going on.
assert.equal(accountStatus(state({ enabled: false })).title, 'Not connected to Dropbox');
assert.equal(accountStatus(state({ connected: false, busy: true })).title, 'Signed out of Dropbox');
assert.equal(accountStatus(state({ busy: true })).title, 'Connected to Dropbox');

// "All" only when every one is.
const two = { a: 'Backed up', b: 'Waiting to back up', c: 'Local only' };
assert.match(accountStatus(state({ sessions: two })).text, /^1 of 2 recordings/);
assert.equal(accountStatus(state({ sessions: two })).level, 'waiting');
assert.equal(accountStatus(state({ sessions: { a: 'Backed up', b: 'Backed up, updating details' } })).level, 'ok');
assert.match(accountStatus(state({ sessions: { a: 'Backed up' } })).text, /^The one recording is backed up/);

// Uploading and checking again are told apart.
const activity = { id: 'b', name: 'Friday', kind: 'upload', percent: 34 };
assert.match(accountStatus(state({ sessions: two, busy: true, activity })).text, /Uploading “Friday”, 34%/);
const checking = accountStatus(state({ sessions: { a: 'Backed up' }, busy: true, activity: { ...activity, kind: 'check' } }));
assert.match(checking.text, /Checking “Friday” again/);
assert.equal(checking.level, 'ok');
assert.equal(accountStatus(state({ sessions: { a: 'Dropbox full' } })).level, 'action');

// Only a whole, confirmed recording is called whole.
assert.match(backupDetail('Backed up', Date.now()), /whole recording is in Dropbox.*Last checked/);
for (const label of ['Backed up so far', 'Backing up 34%', 'Waiting to back up', 'Backup pending', 'Dropbox full', 'Local only']) {
    assert.doesNotMatch(backupDetail(label), /whole recording is in/, label);
    assert.ok(backupDetail(label), label);
}
console.log('Dropbox status tests passed');
