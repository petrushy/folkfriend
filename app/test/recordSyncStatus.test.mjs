// The Settings line about sessions, places, hearings and sets. It did not
// exist until November 2026: the recording iPad's session saves sat in the
// offline queue for an evening while the only light in Settings was the
// favourites one, grey, saying nothing about sessions.
//
// Run with:  node app/test/recordSyncStatus.test.mjs

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { describeRecordSync } = await import(path.join(here, '..', 'src', 'js', 'recordSyncStatus.mjs'));

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++; console.error(`  ✗ ${name}\n      ${e.message}`);
    }
}

const NOW = 1_800_000_000_000;
const ALL = ['places', 'sightings', 'liveSessions', 'tuneSets'];
const settled = { listening: ALL, serverSeen: ALL, pending: 0 };

console.log('\nsessions sync status');

test('all confirmed says so, and when', () => {
    const d = describeRecordSync({ ...settled, confirmedAt: NOW - 3 * 60000 }, { now: NOW });
    assert.equal(d.level, 'ok');
    assert.equal(d.text, 'Sessions, sets and places synced · confirmed 3 min ago.');
    assert.equal(d.reconnect, false);
});

test('pending changes are named by kind, sessions first', () => {
    const d = describeRecordSync({ ...settled, pending: 4, pendingByCollection: { sightings: 1, liveSessions: 2, places: 1 } });
    assert.equal(d.level, 'pending');
    assert.equal(d.text, '2 sessions, 1 place and 1 hearing waiting to sync…');
    assert.equal(d.reconnect, true, 'a stalled queue is what Reconnect is for');
});

test('pending while offline says offline, and offers nothing that cannot work', () => {
    const d = describeRecordSync({ ...settled, pending: 1, pendingByCollection: { liveSessions: 1 } }, { online: false });
    assert.equal(d.text, '1 session not synced yet — this device is offline.');
    assert.equal(d.reconnect, false);
});

test('a refused change is an error with the reason', () => {
    const d = describeRecordSync({ ...settled, pending: 1, pendingByCollection: { liveSessions: 1 }, lastError: 'permission-denied' });
    assert.equal(d.level, 'error');
    assert.match(d.text, /^1 session not synced — your account refused the change \(permission-denied\)/);
});

test('a dead listener is an error even with nothing pending', () => {
    const d = describeRecordSync({ ...settled, listenerErrors: { liveSessions: 'unavailable' } });
    assert.equal(d.level, 'error');
    assert.match(d.text, /not connected \(unavailable\)/);
    assert.equal(d.reconnect, true);
});

test('no server answer yet is "checking", never "synced" — the grey state of the field report', () => {
    const d = describeRecordSync({ listening: ALL, serverSeen: ['places'], pending: 0 });
    assert.equal(d.level, 'unknown');
    assert.equal(d.text, 'Checking sessions with your account…');
    assert.equal(d.reconnect, true);
});

test('not listening at all is not "synced" either', () => {
    assert.equal(describeRecordSync({ pending: 0 }).level, 'unknown');
    assert.equal(describeRecordSync(null).level, 'unknown');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
