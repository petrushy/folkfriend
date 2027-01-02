// Tests for syncing places, sightings and live sessions — the record-per-
// document collections added when Past Sessions and geo-tagging stopped being
// device-local.
//
// Run with:  node app/test/recordSync.test.mjs
//
// Favourites sync by replacing local with remote, and that is safe there
// because a favourite is a deliberate act the user can redo. These three are
// observation logs of what was played and where, which CANNOT be recreated
// after the fact, so almost every property worth pinning here is about not
// losing one:
//
//   - Seeding is a UNION. A device that recorded sessions before signing in
//     must keep them AND push them up; replacing local with remote would wipe
//     an evening's log the moment its owner signed in.
//   - Local pruning is not a deletion. A device at its cap drops its oldest
//     records to stay under it, and must never propagate that as a delete —
//     the other device is not at the cap and still has them.
//   - Deleting a PLACE keeps its sightings. They are updated remotely (their
//     placeID goes null), never removed, matching what the local store does.
//   - A clear reads the ids before wiping, or the remote copies outlive it and
//     the next snapshot puts everything straight back.
//
// sync.js and store.js are both loaded from source with their imports
// rewritten to fakes: a fake Firestore whose snapshots the test drives by
// hand, and (for the store half) a fake sync layer that records every push.

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const tmpDir = path.join(here, '.tmp-record-sync');

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (e) {
        failed++;
        console.error(`  ✗ ${name}`);
        console.error(`      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
}

// --- fakes shared by both halves -------------------------------------------

const FAKE_EVENTBUS = `
export const __events = [];
export default { $emit: (name, payload) => __events.push({ name, payload }), $on() {}, $off() {} };
export function __reset() { __events.length = 0; }
`;

// A Firestore stand-in whose listeners the test drives directly. Batches record
// their operations rather than applying them, so a test can assert on how the
// writes were grouped as well as on what they were.
const FAKE_FIRESTORE = `
export const __listeners = [];
export const __writes = [];
export const __batches = [];

// The SDK after an internal error: every call on that client throws, there and
// then, until there is a new one.
let __dead = new Set();
export function __breakClient(db) { __dead.add(db); }
const __check = db => {
    if (db && __dead.has(db)) throw new Error('FIRESTORE (13.1.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815)');
};

export function doc(db, ...segments) { return { db, path: segments.join('/') }; }
export function collection(db, ...segments) { return { db, path: segments.join('/') }; }
export function serverTimestamp() { return '__ts__'; }

// A single write resolves when the SERVER acknowledges it, so offline it
// never does. __holdWrites() models that: writes made after it wait until the
// returned release() is called. __failCommits() refuses them, as for batches.
let __held = null;
export function __holdWrites() {
    let release;
    __held = new Promise(r => { release = r; });
    return () => { __held = null; release(); };
}
const __settle = () => __commitError ? Promise.reject(__commitError) : (__held || Promise.resolve());
export function setDoc(ref, data) {
    __check(ref.db);
    __writes.push({ op: 'set', path: ref.path, data });
    return __settle();
}
export function deleteDoc(ref) {
    __check(ref.db);
    __writes.push({ op: 'delete', path: ref.path });
    return __settle();
}
export function onSnapshotsInSync(db) { __check(db); return () => {}; }
export const __network = [];
export function disableNetwork(db) { __check(db); __network.push('off'); return Promise.resolve(); }
export function enableNetwork(db) { __check(db); __network.push('on'); return Promise.resolve(); }
export function writeBatch(db) {
    __check(db);
    const ops = [];
    __batches.push(ops);
    return {
        set(ref, data) { ops.push({ op: 'set', path: ref.path, data }); },
        delete(ref) { ops.push({ op: 'delete', path: ref.path }); },
        commit() {
            if (__commitError) return Promise.reject(__commitError);
            for (const o of ops) __writes.push(o);
            // Held like a single write: a batch, too, resolves only when the
            // server acknowledges it.
            return __held || Promise.resolve();
        },
    };
}
let __commitError = null;
export function __failCommits(code) { __commitError = code ? Object.assign(new Error(code), { code }) : null; }
// Models the real SDK's one behaviour that matters here: after the first
// snapshot, one that changes no document — e.g. the server confirming that the
// offline cache was already complete, which flips only metadata.fromCache — is
// NOT delivered unless the listener asked for { includeMetadataChanges: true }.
// A fake that delivered everything hid exactly that bug.
export function onSnapshot(ref, ...args) {
    __check(ref.db);
    const options = typeof args[0] === 'object' && args[0] ? args.shift() : {};
    const [deliver, onError] = args;
    let delivered = 0;
    const onNext = snap => {
        if (delivered > 0 && !options.includeMetadataChanges && snap.docChanges().length === 0) {
            return undefined;
        }
        delivered++;
        return deliver(snap);
    };
    const listener = { path: ref.path, options, onNext, onError, active: true };
    __listeners.push(listener);
    return () => { listener.active = false; __check(ref.db); };
}
export function __reset() {
    __commitError = null;
    __held = null;
    __dead = new Set();
    __network.length = 0;
    __listeners.length = 0;
    __writes.length = 0;
    __batches.length = 0;
}
`;

const FAKE_FIREBASE_APP = `
export let firestore = { client: 0 };
export function renewFirestore() { firestore = { client: firestore.client + 1 }; }
export default { __fake: true };`;

async function writeSharedFakes() {
    await mkdir(tmpDir, { recursive: true });
    await writeFile(path.join(tmpDir, 'fake-eventbus.mjs'), FAKE_EVENTBUS);
    await writeFile(path.join(tmpDir, 'fake-firestore.mjs'), FAKE_FIRESTORE);
    await writeFile(path.join(tmpDir, 'fake-firebase.mjs'), FAKE_FIREBASE_APP);
}

// --- half 1: sync.js, against the fake Firestore ---------------------------

async function loadSync({ storage = {} } = {}) {
    await writeSharedFakes();

    let source = await readFile(path.join(srcDir, 'services', 'sync.js'), 'utf8');
    const replacements = [
        ["from 'firebase/firestore'", "from './fake-firestore.mjs'"],
        ["from './firebase.js'", "from './fake-firebase.mjs'"],
        ["from '@/eventBus'", "from './fake-eventbus.mjs'"],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in sync.js`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, 'sync.mjs'), source);

    globalThis.localStorage = {
        _m: new Map(),
        getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
        setItem(k, v) { this._m.set(k, String(v)); },
        removeItem(k) { this._m.delete(k); },
    };
    for (const [k, v] of Object.entries(storage)) globalThis.localStorage.setItem(k, v);

    const firestore = await import(path.join(tmpDir, 'fake-firestore.mjs'));
    firestore.__reset();
    const sync = await import(`${path.join(tmpDir, 'sync.mjs')}?v=${Math.random()}`);
    return { sync, firestore };
}

// Builds a snapshot in the shape onSnapshot delivers. `changes` defaults to
// every doc arriving as 'added', which is what a first snapshot looks like.
function snapshot(records, { fromCache = false, changes = null, pendingWrites = false } = {}) {
    const docs = records.map(r => ({ id: String(r.id), data: () => r, metadata: { hasPendingWrites: pendingWrites } }));
    return {
        docs,
        metadata: { fromCache },
        docChanges: () => changes || docs.map(doc => ({ type: 'added', doc })),
    };
}

function removal(id) {
    return { type: 'removed', doc: { id: String(id), data: () => ({ id }) } };
}

async function run() {
    await rm(tmpDir, { recursive: true, force: true });

    console.log('\nsync.js — seeding a record collection');

    await test('a first snapshot pushes up records only this device has', async () => {
        const { sync, firestore } = await loadSync();
        const applied = [];
        sync.subscribeCollection('u1', 'liveSessions', {
            applyRemote: (upserts, removals) => { applied.push({ upserts, removals }); },
            getLocal: async () => [
                { id: 'local-only', startedAt: 2 },
                { id: 'shared', startedAt: 1 },
            ],
        });

        await firestore.__listeners[0].onNext(snapshot([{ id: 'shared', startedAt: 1 }]));

        const paths = firestore.__writes.map(w => w.path);
        assert.deepEqual(paths, ['users/u1/liveSessions/local-only'],
            'exactly the record Firestore did not have goes up');
        assert.deepEqual(applied[0].upserts.map(r => r.id), ['shared'],
            'and the one it did have comes down');
    });

    await test('seeding never deletes a local record Firestore has not seen', async () => {
        const { sync, firestore } = await loadSync();
        const applied = [];
        sync.subscribeCollection('u1', 'sightings', {
            applyRemote: (upserts, removals) => { applied.push({ upserts, removals }); },
            getLocal: async () => [{ id: 'recorded-before-signing-in', timestamp: 1 }],
        });

        // Firestore has nothing at all — the case of signing in for the first
        // time on a device that has been recording for months.
        await firestore.__listeners[0].onNext(snapshot([]));

        assert.deepEqual(applied, [], 'an empty remote collection is not a deletion');
        assert.deepEqual(firestore.__writes.map(w => w.path),
            ['users/u1/sightings/recorded-before-signing-in']);
    });

    await test('a cache-only snapshot does not seed', async () => {
        const { sync, firestore } = await loadSync();
        sync.subscribeCollection('u1', 'sightings', {
            applyRemote: () => {},
            getLocal: async () => [{ id: 'a', timestamp: 1 }],
        });

        // The local cache answers before the server does. Seeding from it would
        // push up everything the cache happens not to hold yet.
        await firestore.__listeners[0].onNext(snapshot([], { fromCache: true }));
        assert.deepEqual(firestore.__writes, [], 'nothing is pushed from a cached snapshot');

        await firestore.__listeners[0].onNext(snapshot([{ id: 'a', timestamp: 1 }]));
        assert.deepEqual(firestore.__writes, [], 'and the server snapshot has it after all');
    });

    await test('a warm cache confirmed by the server with no changes still seeds', async () => {
        // Every launch after the first: the cache already holds every record,
        // so the server's answer changes no document and only flips fromCache.
        const { sync, firestore } = await loadSync();
        sync.subscribeCollection('u1', 'sightings', {
            applyRemote: () => {},
            getLocal: async () => [{ id: 'a', timestamp: 1 }, { id: 'offline-only', timestamp: 2 }],
        });
        await firestore.__listeners[0].onNext(snapshot([{ id: 'a', timestamp: 1 }], { fromCache: true }));
        await firestore.__listeners[0].onNext(snapshot([{ id: 'a', timestamp: 1 }], { changes: [] }));
        assert.deepEqual(firestore.__writes.map(w => w.path), ['users/u1/sightings/offline-only']);
    });

    await test('seeding runs once, not on every later snapshot', async () => {
        const { sync, firestore } = await loadSync();
        let localReads = 0;
        sync.subscribeCollection('u1', 'places', {
            applyRemote: () => {},
            getLocal: async () => { localReads++; return []; },
        });

        await firestore.__listeners[0].onNext(snapshot([]));
        await firestore.__listeners[0].onNext(snapshot([{ id: 'p1', name: 'A' }]));
        await firestore.__listeners[0].onNext(snapshot([{ id: 'p2', name: 'B' }]));

        assert.equal(localReads, 1);
    });

    await test('a removal is reported as a removal, not as a missing record', async () => {
        const { sync, firestore } = await loadSync();
        const applied = [];
        sync.subscribeCollection('u1', 'sightings', {
            applyRemote: (upserts, removals) => { applied.push({ upserts, removals }); },
            getLocal: async () => [],
        });

        await firestore.__listeners[0].onNext(snapshot([{ id: 'a', timestamp: 1 }]));
        await firestore.__listeners[0].onNext(
            snapshot([], { changes: [removal('a')] }));

        assert.deepEqual(applied[1], { upserts: [], removals: ['a'] });
    });

    await test('a large push is split into batches Firestore will accept', async () => {
        const { sync, firestore } = await loadSync();
        const records = Array.from({ length: 900 }, (_, i) => ({ id: `s${i}`, timestamp: i }));

        await sync.pushRecords('u1', 'sightings', records);

        assert.equal(firestore.__writes.length, 900, 'every record is written');
        assert.ok(firestore.__batches.length > 1, 'and not in one oversized batch');
        for (const batch of firestore.__batches) {
            assert.ok(batch.length <= 500, `batch of ${batch.length} exceeds the Firestore limit`);
        }
    });

    await test('a record with no id is never written to an undefined path', async () => {
        const { sync, firestore } = await loadSync();
        await sync.pushRecord('u1', 'sightings', { timestamp: 1 });
        await sync.pushRecords('u1', 'sightings', [{ timestamp: 1 }, null]);
        await sync.deleteRecord('u1', 'sightings', null);
        assert.deepEqual(firestore.__writes, []);
    });

    // --- half 2: store.js, against a fake sync layer ------------------------

    await test('a versioned seed pushes a session edited here while signed out, and only that one', async () => {
        const { sync, firestore } = await loadSync();
        sync.subscribeCollection('u1', 'liveSessions', {
            versioned: true,
            applyRemote: async () => {},
            getLocal: async () => [
                { id: 'edited', startedAt: 1, updatedAt: 200, tunes: [] },
                { id: 'same', startedAt: 2, updatedAt: 50, tunes: [] },
                { id: 'older-here', startedAt: 3, updatedAt: 10, tunes: [] },
            ],
        });
        await firestore.__listeners[0].onNext(snapshot([
            { id: 'edited', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 9 }] },
            { id: 'same', startedAt: 2, updatedAt: 50, tunes: [] },
            { id: 'older-here', startedAt: 3, updatedAt: 20, tunes: [] },
        ]));
        assert.deepEqual(firestore.__writes.map(w => w.path), ['users/u1/liveSessions/edited']);
    });

    console.log('\nsync.js — favourites, one document each');

    const favPath = 'users/u1/favourites';
    const legacyPath = 'users/u1/data/favourites';
    const listenerFor = (firestore, p) => firestore.__listeners.find(l => l.path === p && l.active);
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    await test('seeding waits for the server, and a failed read is retried rather than skipped', async () => {
        const { sync, firestore } = await loadSync();
        const seeds = [];
        let fail = true;
        sync.subscribeFavourites('u1', {
            applyRemote: async () => {},
            seed: async remote => { if (fail) throw new Error('read failed'); seeds.push(new Map(remote)); },
        });
        await listenerFor(firestore, favPath).onNext(snapshot([{ id: '1', updatedAt: 5 }], { fromCache: true }));
        await settle();
        assert.equal(seeds.length, 0, 'not from the local cache');

        await listenerFor(firestore, favPath).onNext(snapshot([{ id: '1', updatedAt: 5 }]));
        await settle();
        assert.equal(seeds.length, 0, 'the read failed');

        fail = false;
        await listenerFor(firestore, favPath).onNext(snapshot([], { changes: [] }));
        await settle();
        assert.equal(seeds.length, 1, 'retried on the next server snapshot');
        assert.ok(seeds[0].has('1'), 'with everything the account holds');
    });

    await test('a removed document is never read as an unstar', async () => {
        const { sync, firestore } = await loadSync();
        const applied = [];
        sync.subscribeFavourites('u1', {
            applyRemote: async docs => { applied.push(docs); },
            seed: async () => {},
        });
        await listenerFor(firestore, favPath).onNext(snapshot([], { changes: [removal('1')] }));
        await settle();
        assert.deepEqual(applied, [], 'only an explicit tombstone removes a favourite');
    });

    await test('the retired single favourites document is neither read nor written', async () => {
        const { sync, firestore } = await loadSync();
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, seed: async () => {} });
        await listenerFor(firestore, favPath).onNext(snapshot([{ id: '3', updatedAt: 1 }]));
        await settle();
        assert.ok(!firestore.__listeners.some(l => l.path === legacyPath), 'no listener on it');
        assert.ok(!firestore.__writes.some(w => w.path === legacyPath), 'and no write to it');
    });

    await test('a warm cache confirmed by the server with no changes is not "Checking…" for ever', async () => {
        const { sync, firestore } = await loadSync();
        const seeds = [];
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, seed: async r => { seeds.push(r.size); } });
        await listenerFor(firestore, favPath).onNext(snapshot([{ id: '1', updatedAt: 5 }], { fromCache: true }));
        await settle();
        assert.equal(sync.getFavouritesSyncState().serverSeen, false, 'the cache alone is not confirmation');
        await listenerFor(firestore, favPath).onNext(snapshot([{ id: '1', updatedAt: 5 }], { changes: [] }));
        await settle();
        assert.equal(sync.getFavouritesSyncState().serverSeen, true, 'the server answered');
        assert.deepEqual(seeds, [1], 'and seeding ran');
    });

    console.log('\nsync.js — counting favourites the account has not confirmed');

    const favDoc = (id, updatedAt) => ({ id, updatedAt, item: { result: { settingID: id } } });

    await test('a pushed favourite is pending until the write is acknowledged', async () => {
        const { sync } = await loadSync();
        await sync.pushFavouriteRecords('u1', [favDoc('1', 5)]);
        assert.equal(sync.getFavouritesSyncState().pending, 0, 'acknowledged: synced');
        assert.ok(sync.getFavouritesSyncState().confirmedAt > 0);
    });

    await test('a refused write stays counted, with the reason', async () => {
        const { sync, firestore } = await loadSync();
        firestore.__failCommits('invalid-argument');
        await sync.pushFavouriteRecords('u1', [favDoc('1', 5), favDoc('2', 6), { id: '3', updatedAt: 7, deleted: true }]);
        const state = sync.getFavouritesSyncState();
        assert.equal(state.pending, 3);
        assert.equal(state.pendingRemovals, 1);
        assert.equal(state.lastError, 'invalid-argument');

        firestore.__failCommits(null);
        await sync.pushFavouriteRecords('u1', [favDoc('1', 5), favDoc('2', 6), { id: '3', updatedAt: 7, deleted: true }]);
        assert.equal(sync.getFavouritesSyncState().pending, 0);
        assert.equal(sync.getFavouritesSyncState().lastError, null, 'and the error clears with it');
    });

    await test('the count survives a relaunch, so an offline start does not claim all is well', async () => {
        const { sync, firestore } = await loadSync();
        firestore.__failCommits('unavailable');
        await sync.pushFavouriteRecords('u1', [favDoc('1', 5), favDoc('2', 6)]);
        const persisted = globalThis.localStorage.getItem('favouritesUnsynced');

        const relaunched = await loadSync({ storage: { favouritesUnsynced: persisted } });
        assert.equal(relaunched.sync.getFavouritesSyncState().pending, 2);
    });

    await test('only the server copy confirms a favourite — not the cache, not our echo', async () => {
        const { sync, firestore } = await loadSync();
        firestore.__failCommits('unavailable');
        await sync.pushFavouriteRecords('u1', [favDoc('1', 5)]);
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, seed: async () => {} });

        await listenerFor(firestore, favPath).onNext(snapshot([favDoc('1', 5)], { fromCache: true }));
        await settle();
        assert.equal(sync.getFavouritesSyncState().pending, 1, 'cache');
        await listenerFor(firestore, favPath).onNext(snapshot([favDoc('1', 5)], { pendingWrites: true }));
        await settle();
        assert.equal(sync.getFavouritesSyncState().pending, 1, 'latency-compensated echo');
        await listenerFor(firestore, favPath).onNext(snapshot([favDoc('1', 4)]));
        await settle();
        assert.equal(sync.getFavouritesSyncState().pending, 1, 'an older server copy');
        await listenerFor(firestore, favPath).onNext(snapshot([favDoc('1', 5)]));
        await settle();
        assert.equal(sync.getFavouritesSyncState().pending, 0, 'the server holds it');
        assert.equal(sync.getFavouritesSyncState().serverSeen, true);
    });

    await test('favourites the account already held are confirmed after a relaunch', async () => {
        // The cache answers first with our write in it, and the server's answer
        // then changes no document: docChanges() is empty.
        const { sync, firestore } = await loadSync({ storage: { favouritesUnsynced: JSON.stringify([
            ['1', { updatedAt: 5, deleted: false }], ['2', { updatedAt: 6, deleted: true }], ['3', { updatedAt: 9, deleted: false }]]) } });
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, seed: async () => {} });
        const docs = [favDoc('1', 5), { id: '2', updatedAt: 6, deleted: true }, favDoc('3', 8)];
        await listenerFor(firestore, favPath).onNext(snapshot(docs, { fromCache: true }));
        await settle();
        assert.equal(sync.getFavouritesSyncState().pending, 3, 'the cache confirms nothing');
        await listenerFor(firestore, favPath).onNext(snapshot(docs, { changes: [] }));
        await settle();
        assert.deepEqual([...sync.pendingFavourites().keys()], ['3'], 'only the one the account holds an older copy of');
    });

    await test('a dead listener is reported as not connected', async () => {
        const { sync, firestore } = await loadSync();
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, seed: async () => {} });
        listenerFor(firestore, favPath).onError({ code: 'permission-denied', message: 'no' });
        assert.equal(sync.getFavouritesSyncState().listenerError, 'permission-denied');
    });

    await test('each favourite is its own document', async () => {
        const { sync, firestore } = await loadSync();
        await sync.pushFavouriteRecords('u1', [
            { id: '1', updatedAt: 1, item: { result: { settingID: '1' } } },
            { id: '2', updatedAt: 2, deleted: true },
        ]);
        assert.deepEqual(firestore.__writes.map(w => w.path), [`${favPath}/1`, `${favPath}/2`]);
        assert.equal(firestore.__writes[1].data.deleted, true, 'an unstar is a tombstone, not a delete');
    });

    await test('a refused favourites write is reported, not swallowed', async () => {
        // The bug this layout replaces: a write over Firestore's 1 MiB document
        // limit was refused on every star, and .catch(console.error) meant two
        // devices quietly drifted apart behind a green sign-in light.
        const { sync, firestore } = await loadSync();
        const events = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
        events.__reset();
        firestore.__failCommits('invalid-argument');
        await sync.pushFavouriteRecords('u9', [{ id: '1', updatedAt: 1, item: { result: { settingID: '1' } } }]);
        assert.ok(events.__events.some(e => e.name === 'syncError' && /favourites/.test(e.payload)),
            'the user is told');
    });


    console.log('\nsync.js — counting session changes the account has not confirmed');

    const sessPath = 'users/u1/liveSessions';
    const sessionListener = firestore => firestore.__listeners.find(l => l.path === sessPath && l.active);
    const subscribeSessions = (sync, getLocal = async () => []) => sync.subscribeCollection('u1', 'liveSessions', {
        applyRemote: async () => {}, getLocal,
    });

    await test('a session save is pending until the server acknowledges it', async () => {
        // The field failure: the recording iPad's saves sat in the offline
        // queue all evening and nothing anywhere said so.
        const { sync, firestore } = await loadSync();
        const release = firestore.__holdWrites();
        const write = sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 5, tunes: [] });
        assert.equal(sync.getRecordsSyncState().pending, 1);
        assert.deepEqual(sync.getRecordsSyncState().pendingByCollection, { liveSessions: 1 });
        release();
        await write;
        assert.equal(sync.getRecordsSyncState().pending, 0);
    });

    await test('a refused session write stays counted, with the reason', async () => {
        const { sync, firestore } = await loadSync();
        firestore.__failCommits('permission-denied');
        await sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 5 });
        const state = sync.getRecordsSyncState();
        assert.equal(state.pending, 1);
        assert.equal(state.lastError, 'permission-denied');
    });

    await test('a refused delete is counted and reported, not swallowed', async () => {
        const { sync, firestore } = await loadSync();
        const events = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
        events.__reset();
        firestore.__failCommits('permission-denied');
        await sync.deleteRecord('u1', 'liveSessions', 's1');
        await sync.deleteRecords('u1', 'liveSessions', ['s2']);
        assert.equal(sync.getRecordsSyncState().pending, 2);
        assert.ok(events.__events.some(e => e.name === 'syncError'), 'the user is told');
    });

    await test('the count survives a relaunch, and only the server\'s copy at that version clears it', async () => {
        const stored = JSON.stringify([['liveSessions/s1', { name: 'liveSessions', id: 's1', updatedAt: 10, deleted: false }]]);
        const { sync, firestore } = await loadSync({ storage: { recordsUnsynced: stored } });
        assert.equal(sync.getRecordsSyncState().pending, 1, 'a relaunch does not claim all is well');
        subscribeSessions(sync);
        const listener = sessionListener(firestore);

        await listener.onNext(snapshot([{ id: 's1', updatedAt: 10 }], { fromCache: true }));
        assert.equal(sync.getRecordsSyncState().pending, 1, 'the cache confirms nothing');
        await listener.onNext(snapshot([{ id: 's1', updatedAt: 10 }], { pendingWrites: true }));
        assert.equal(sync.getRecordsSyncState().pending, 1, 'nor does our own write echoed back');
        await listener.onNext(snapshot([{ id: 's1', updatedAt: 9 }]));
        assert.equal(sync.getRecordsSyncState().pending, 1, 'nor an older version on the server');
        await listener.onNext(snapshot([{ id: 's1', updatedAt: 10 }]));
        assert.equal(sync.getRecordsSyncState().pending, 0);
    });

    await test('a pending delete clears once the server no longer holds the document', async () => {
        const stored = JSON.stringify([['liveSessions/s1', { name: 'liveSessions', id: 's1', updatedAt: 0, deleted: true }]]);
        const { sync, firestore } = await loadSync({ storage: { recordsUnsynced: stored } });
        subscribeSessions(sync);
        const listener = sessionListener(firestore);
        await listener.onNext(snapshot([{ id: 's1', updatedAt: 3 }]));
        assert.equal(sync.getRecordsSyncState().pending, 1, 'still on the server: not deleted yet');
        await listener.onNext(snapshot([], { changes: [removal('s1')] }));
        assert.equal(sync.getRecordsSyncState().pending, 0);
    });

    await test('the status knows whether the server has answered for each collection', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync);
        assert.deepEqual(sync.getRecordsSyncState().serverSeen, []);
        await sessionListener(firestore).onNext(snapshot([], { fromCache: true }));
        assert.deepEqual(sync.getRecordsSyncState().serverSeen, [], 'a cache answer is not the server');
        await sessionListener(firestore).onNext(snapshot([]));
        assert.deepEqual(sync.getRecordsSyncState().serverSeen, ['liveSessions']);
    });

    await test('a dead session listener is reported per collection, and cleared by a new subscription', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync);
        sessionListener(firestore).onError({ code: 'unavailable', message: 'gone' });
        assert.deepEqual(sync.getRecordsSyncState().listenerErrors, { liveSessions: 'unavailable' });
        assert.deepEqual(sync.getRecordsSyncState().listening, []);
        subscribeSessions(sync);
        assert.deepEqual(sync.getRecordsSyncState().listenerErrors, {});
    });

    await test('Reconnect restarts the connection and re-sends a refused session from this device\'s own copy', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => [{ id: 's1', updatedAt: 12, tunes: ['now'] }]);
        firestore.__failCommits('unavailable');
        await sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 11, tunes: ['then'] });
        firestore.__failCommits(null);
        firestore.__writes.length = 0;

        await sync.reconnectSync();

        assert.deepEqual(firestore.__network, ['off', 'on']);
        const sent = firestore.__writes.filter(w => w.path === `${sessPath}/s1`);
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0].data.tunes, ['now'], 'the session as it is NOW, not as it was refused');
        assert.equal(sync.getRecordsSyncState().pending, 0);
        assert.equal(sync.getRecordsSyncState().lastError, null);
    });

    await test('a retry whose local read came back empty does not quietly clear the count', async () => {
        // getLocal for sessions is lenient and answers [] on a failed read.
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => []);
        firestore.__failCommits('unavailable');
        await sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 11 });
        firestore.__failCommits(null);
        await sync.retryRecords();
        assert.equal(sync.getRecordsSyncState().pending, 1);
    });

    await test('a session deleted here while its save was pending is sent as a delete', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => [{ id: 'other' }]);
        firestore.__failCommits('unavailable');
        await sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 11 });
        await sync.deleteRecord('u1', 'liveSessions', 's1');
        firestore.__failCommits(null);
        firestore.__writes.length = 0;
        firestore.__batches.length = 0;
        await sync.retryRecords();
        assert.deepEqual(firestore.__writes.map(w => [w.op, w.path]), [['delete', `${sessPath}/s1`]]);
        assert.equal(sync.getRecordsSyncState().pending, 0);
    });

    console.log('\nsync.js — reconnecting by itself, without ever getting in the way');

    const MIN = 60_000;
    const withNavigator = async (nav, fn) => {
        const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
        try { return await fn(); } finally {
            if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator;
        }
    };
    const stalledSession = async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync);
        await sessionListener(firestore).onNext(snapshot([]));   // the server answered once
        firestore.__holdWrites();                                // ...and then went quiet
        sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 5 });
        firestore.__network.length = 0;
        return { sync, firestore, t0: Date.now() };
    };

    console.log('\nsync.js — a client the SDK has given up on');

    const breakClient = async (firestore) => {
        const app = await import(path.join(tmpDir, 'fake-firebase.mjs'));
        firestore.__breakClient(app.firestore);
        return app;
    };
    const tick = () => new Promise(r => setTimeout(r, 5));

    await test('a broken client never throws at the caller, and a new one takes over', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => [{ id: 's1', updatedAt: 5 }]);
        sync.subscribeFavourites('u1', { applyRemote: async () => {}, getLocal: async () => [] });
        await sessionListener(firestore).onNext(snapshot([]));
        firestore.__writes.length = 0;
        firestore.__batches.length = 0;
        const app = await breakClient(firestore);
        const before = app.firestore.client;
        const old = [...firestore.__listeners];

        // As store.upsertLiveSession calls it: without waiting for it.
        assert.doesNotThrow(() => { sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 5 }); });
        await tick();
        assert.equal(app.firestore.client, before + 1);
        assert.ok(old.every(l => !l.active));
        const attached = firestore.__listeners.filter(l => l.active).map(l => l.path).sort();
        assert.deepEqual(attached, ['users/u1/favourites', 'users/u1/liveSessions']);
        assert.ok(firestore.__writes.some(w => w.path === 'users/u1/liveSessions/s1'), 'the refused save is sent again');
        assert.equal(sync.getRecordsSyncState().pending, 0);
    });

    await test('a new client compares everything again, and signing out stops its listeners', async () => {
        const { sync, firestore } = await loadSync();
        const stop = sync.subscribeCollection('u1', 'liveSessions', {
            versioned: true, applyRemote: async () => {}, getLocal: async () => [{ id: 'mine', updatedAt: 3 }],
        });
        await firestore.__listeners[0].onNext(snapshot([{ id: 'mine', updatedAt: 3 }]));
        await breakClient(firestore);
        sync.deleteRecord('u1', 'liveSessions', 'other');
        await tick();
        firestore.__writes.length = 0;
        await firestore.__listeners.find(l => l.active).onNext(snapshot([]));
        assert.deepEqual(firestore.__writes.map(w => w.path), ['users/u1/liveSessions/mine']);
        stop();
        assert.ok(firestore.__listeners.every(l => !l.active));
    });

    await test('a client that broke with nothing on its way to the account is noticed too', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync);
        await sessionListener(firestore).onNext(snapshot([]));
        const app = await breakClient(firestore);
        const before = app.firestore.client;
        sync.checkAutoReconnect(Date.now());
        await tick();
        assert.equal(app.firestore.client, before + 1);
    });

    await test('in the background it waits, and a client that keeps breaking is not replaced in a loop', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => [{ id: 's1', updatedAt: 5 }]);
        const app = await breakClient(firestore);
        const before = app.firestore.client;
        const { __events } = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
        __events.length = 0;
        globalThis.document = { visibilityState: 'hidden', addEventListener() {} };
        try {
            sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 5 });
            await tick();
            assert.equal(app.firestore.client, before, 'hidden');
            globalThis.document.visibilityState = 'visible';
            const now = Date.now();
            assert.equal(sync.checkAutoReconnect(now), true);
            await tick();
            assert.equal(app.firestore.client, before + 1);
            firestore.__breakClient(app.firestore);
            sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 6 });
            await tick();
            assert.equal(app.firestore.client, before + 1, 'not again at once');
            sync.checkAutoReconnect(now + 40_000);
            await tick();
            assert.equal(app.firestore.client, before + 2);
            assert.equal(__events.filter(e => e.name === 'syncError').length, 0, 'nothing alarming on screen');
        } finally { delete globalThis.document; }
    });

    await test('a quiet connection with nothing outstanding is left alone, however long', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync);
        await sessionListener(firestore).onNext(snapshot([]));
        assert.equal(sync.checkAutoReconnect(Date.now() + 120 * MIN), false);
        assert.deepEqual(firestore.__network, []);
    });

    await test('an unacknowledged write reconnects after a minute, then backs off to every five', async () => {
        const { sync, firestore, t0 } = await stalledSession();
        assert.equal(sync.checkAutoReconnect(t0 + 30_000), false, 'not before a minute');
        const attempts = [];
        for (let t = t0; t <= t0 + 30 * MIN; t += 15_000) {
            if (sync.checkAutoReconnect(t)) attempts.push(Math.round((t - t0) / MIN * 4) / 4);
        }
        // 1, then +2, +4, then every 5 minutes.
        assert.deepEqual(attempts.slice(0, 6), [1, 3, 7, 12, 17, 22]);
        await new Promise(r => setTimeout(r, 0));
        assert.ok(firestore.__network.includes('off') && firestore.__network.includes('on'));
    });

    await test('a word from the server resets the backoff', async () => {
        const { sync, firestore, t0 } = await stalledSession();
        assert.equal(sync.checkAutoReconnect(t0 + MIN), true);
        assert.equal(sync.checkAutoReconnect(t0 + 3 * MIN), true);   // backoff now 4 min
        await sessionListener(firestore).onNext(snapshot([{ id: 's2', updatedAt: 1 }]));
        const answered = Date.now();
        sync.pushRecord('u1', 'liveSessions', { id: 's3', updatedAt: 1 });
        assert.equal(sync.checkAutoReconnect(answered + 30_000), false);
        assert.equal(sync.checkAutoReconnect(Math.max(answered, t0 + 3 * MIN) + MIN), true, 'back to one minute');
    });

    await test('offline, it never tries — there is nothing to reconnect to', async () => {
        const { sync, firestore, t0 } = await stalledSession();
        await withNavigator({ onLine: false }, () => {
            assert.equal(sync.checkAutoReconnect(t0 + 60 * MIN), false);
        });
        assert.deepEqual(firestore.__network, []);
    });

    await test('a fresh launch carrying old unsynced changes is given a minute first', async () => {
        const stored = JSON.stringify([['liveSessions/s1', { name: 'liveSessions', id: 's1', updatedAt: 1, deleted: false, since: 1 }]]);
        const { sync } = await loadSync({ storage: { recordsUnsynced: stored } });
        subscribeSessions(sync);
        const t0 = Date.now();
        assert.equal(sync.checkAutoReconnect(t0 + 1000), false, 'waiting since yesterday is not a stall of this connection');
        assert.equal(sync.checkAutoReconnect(t0 + MIN), true);
    });

    await test('a listener the server never answered counts as waiting', async () => {
        const { sync } = await loadSync();
        subscribeSessions(sync);
        assert.equal(sync.checkAutoReconnect(Date.now() + MIN), true);
    });

    await test('an unacknowledged upload does not hold back changes from the other device', async () => {
        // Poor signal: the seed's write is never acknowledged. Snapshots that
        // arrive after it must still be applied.
        const { sync, firestore } = await loadSync();
        const applied = [];
        firestore.__holdWrites();
        sync.subscribeCollection('u1', 'liveSessions', {
            applyRemote: async upserts => { applied.push(...upserts.map(r => r.id)); },
            getLocal: async () => [{ id: 'only-here', startedAt: 1 }],
        });
        const listener = sessionListener(firestore);
        // Both under a deadline: a chain held by the upload hangs on the FIRST
        // snapshot, with no timer pending, and node would simply exit 0.
        const within = (p, what) => Promise.race([p,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} was held back`)), 200))]);
        await within(listener.onNext(snapshot([{ id: 'a', startedAt: 2 }])), 'the first snapshot');
        await within(listener.onNext(snapshot([{ id: 'b', startedAt: 3 }], {
            changes: [{ type: 'added', doc: { id: 'b', data: () => ({ id: 'b', startedAt: 3 }), metadata: {} } }],
        })), 'the second snapshot');
        assert.deepEqual(applied, ['a', 'b']);
    });

    await test('Reconnect returns at once on poor signal, without waiting for the re-sent writes', async () => {
        const { sync, firestore } = await loadSync();
        subscribeSessions(sync, async () => [{ id: 's1', updatedAt: 2 }]);
        firestore.__failCommits('unavailable');
        await sync.pushRecord('u1', 'liveSessions', { id: 's1', updatedAt: 2 });
        firestore.__failCommits(null);
        firestore.__holdWrites();
        await Promise.race([
            sync.reconnectSync(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Reconnect waited for the server')), 200)),
        ]);
        assert.equal(sync.getRecordsSyncState().pending, 1, 'still waiting, and saying so');
    });

    console.log('\nstore.js — what each change pushes');

    await test('a sighting is pushed as its own document', async () => {
        const { store, sync } = await signedInStore();
        await store.addSighting({ tuneID: '42', displayName: 'The Kesh', fix: COBBLESTONE });

        const pushes = sync.__records.filter(r => r.name === 'sightings' && r.op === 'push');
        assert.equal(pushes.length, 1);
        assert.equal(pushes[0].record.tuneID, '42');
    });

    await test('nothing is pushed while signed out', async () => {
        const { store, sync } = await loadStore();
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE });
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        assert.deepEqual(sync.__records, []);
    });

    await test('naming a place pushes the place AND the sightings it adopted', async () => {
        const { store, sync } = await signedInStore();
        await store.addSighting({ tuneID: '1', fix: NEARBY, timestamp: 1000 });
        await store.addSighting({ tuneID: '2', fix: STOCKHOLM, timestamp: 2000 });
        sync.__reset();

        await store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE });

        const places = sync.__records.filter(r => r.name === 'places');
        assert.equal(places.length, 1, 'the place itself');
        const sightings = sync.__records.filter(r => r.name === 'sightings');
        assert.equal(sightings.length, 1,
            'and only the sighting whose placeID actually changed');
        assert.equal(sightings[0].record.tuneID, '1');
        assert.ok(sightings[0].record.placeID, 'carrying its new place');
    });

    await test('deleting a place updates its sightings remotely rather than deleting them', async () => {
        const { store, sync } = await signedInStore();
        const place = await store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE });
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE });
        sync.__reset();

        await store.deletePlace(place.id);

        assert.deepEqual(
            sync.__records.filter(r => r.name === 'places').map(r => r.op),
            ['delete'],
        );
        const sightings = sync.__records.filter(r => r.name === 'sightings');
        assert.deepEqual(sightings.map(r => r.op), ['push'],
            'an observation survives its label being deleted, here as much as locally');
        assert.equal(sightings[0].record.placeID, null);
    });

    await test('un-tagging a tune from a place deletes exactly those sightings', async () => {
        const { store, sync } = await signedInStore();
        const place = await store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE });
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 1000 });
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 500_000 });
        await store.addSighting({ tuneID: '77', fix: COBBLESTONE, timestamp: 900_000 });
        sync.__reset();

        const removed = await store.removeTuneFromPlace('42', place.id);

        const deletes = sync.__records.filter(r => r.op === 'delete' && r.name === 'sightings');
        assert.equal(deletes.length, 2);
        assert.deepEqual(
            new Set(deletes.map(d => d.id)),
            new Set(removed.map(r => r.id)),
        );
    });

    await test('undo pushes the restored hearings back up', async () => {
        const { store, sync } = await signedInStore();
        const place = await store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE });
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 1000 });
        const removed = await store.removeTuneFromPlace('42', place.id);
        sync.__reset();

        await store.restoreSightings(removed);

        const pushes = sync.__records.filter(r => r.op === 'push' && r.name === 'sightings');
        assert.equal(pushes.length, 1);
        assert.equal(pushes[0].record.id, removed[0].id);
    });

    await test('clearing reads the ids before wiping, so the remote copies go too', async () => {
        const { store, sync } = await signedInStore();
        await store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE });
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 1000 });
        await store.addSighting({ tuneID: '77', fix: COBBLESTONE, timestamp: 900_000 });
        sync.__reset();

        await store.clearSightings();

        assert.equal(
            sync.__records.filter(r => r.op === 'delete' && r.name === 'sightings').length, 2);
        assert.equal(
            sync.__records.filter(r => r.op === 'delete' && r.name === 'places').length, 1);
    });

    await test('a live session is pushed on every save and deleted on delete', async () => {
        const { store, sync } = await signedInStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 10, tunes: [{ tuneId: 1 }] });
        await store.upsertLiveSession({ id: 's1', startedAt: 10, tunes: [{ tuneId: 1 }, { tuneId: 2 }] });
        assert.equal(sync.__records.filter(r => r.op === 'push').length, 2,
            'each save pushes the one document, not the whole history');

        sync.__reset();
        await store.deleteLiveSession('s1');
        assert.deepEqual(sync.__records, [{ op: 'delete', name: 'liveSessions', id: 's1' }]);
    });

    await test('a session\'s plan survives the live service\'s next save, here and remotely', async () => {
        // _persistSession rebuilds the record from the fields it owns and has
        // no `plan`; replacing the stored record wholesale would erase the
        // plan at the first checkpoint, on every device.
        const { store, sync } = await signedInStore();
        const planned = await store.createPlannedSession({ name: 'Thursday' });
        assert.equal(planned.planned, true);
        await store.updateSessionPlan(planned.id, plan => [...plan, { id: 'p1', kind: 'tune', tuneID: '1', title: 'The Kesh' }]);
        sync.__reset();

        await store.upsertLiveSession({ id: planned.id, startedAt: 10, planned: false, tunes: [{ tuneId: 1 }] });

        const stored = (await store.getLiveSessionsStrict()).find(s => s.id === planned.id);
        assert.deepEqual(stored.plan.map(i => i.id), ['p1']);
        assert.equal(stored.planned, false);
        const pushed = sync.__records.filter(r => r.op === 'push');
        assert.equal(pushed.length, 1);
        assert.deepEqual(pushed[0].record.plan.map(i => i.id), ['p1'], 'the pushed copy carries it too');
    });

    await test('a favourite\'s own name is stored on it, pushed, and removed by an empty name', async () => {
        const { store, sync } = await signedInStore();
        await store.addFavourite({ settingID: 42, displayName: 'kesh, the', setting: { tune_id: '1', abc: 'X:1' } });
        sync.__reset();
        await store.setFavouriteCustomName(42, '  Annas vals  ');
        let fav = (await store.getFavourites()).find(f => String(f.result.settingID) === '42');
        assert.equal(fav.customName, 'Annas vals');
        assert.equal(fav.result.displayName, 'kesh, the', 'the database name stays');
        await store.setFavouriteCustomName(42, '');
        fav = (await store.getFavourites()).find(f => String(f.result.settingID) === '42');
        assert.equal('customName' in fav, false);
    });

    await test('plan edits apply to the stored plan, so two quick ones both land', async () => {
        const { store } = await signedInStore();
        const s = await store.createPlannedSession({ name: 'Thursday' });
        await Promise.all([
            store.updateSessionPlan(s.id, plan => [...plan, { id: 'a', kind: 'tune', title: 'A' }]),
            store.updateSessionPlan(s.id, plan => [...plan, { id: 'b', kind: 'tune', title: 'B' }]),
        ]);
        const stored = (await store.getLiveSessionsStrict()).find(r => r.id === s.id);
        assert.deepEqual(stored.plan.map(i => i.id).sort(), ['a', 'b']);
    });

    await test('clearing sessions deletes each of them remotely', async () => {
        const { store, sync } = await signedInStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [] });
        await store.upsertLiveSession({ id: 's2', startedAt: 2, tunes: [] });
        sync.__reset();

        await store.clearLiveSessions();
        assert.deepEqual(
            new Set(sync.__records.map(r => r.id)),
            new Set(['s1', 's2']),
        );
    });

    await test('a restored backup is pushed up rather than left on this device', async () => {
        const { store, sync } = await signedInStore();
        await store.importUserData(JSON.stringify({
            version: 5,
            historyItems: [],
            favouriteItems: [],
            tuneSightings: [{ id: 'sight-1', tuneID: '42', timestamp: 1 }],
            places: [{ id: 'place-1', name: 'A', lat: 1, lon: 2 }],
            liveSessions: [{ id: 'sess-1', startedAt: 1, tunes: [] }],
        }));

        for (const name of ['sightings', 'places', 'liveSessions']) {
            assert.equal(
                sync.__records.filter(r => r.op === 'push' && r.name === name).length, 1,
                `${name} reached the other devices`);
        }
    });

    console.log('\nstore.js — merging what arrives from another device');

    await test('a remote record is merged into the local log', async () => {
        const { store, sync } = await signedInStore();
        await store.addSighting({ tuneID: 'local', fix: COBBLESTONE, timestamp: 1000 });

        await applyRemote(sync, 'sightings', [
            { id: 'remote-1', tuneID: 'remote', timestamp: 2000, placeID: null },
        ], []);

        const ids = (await store.getSightings()).map(s => s.tuneID);
        assert.deepEqual(new Set(ids), new Set(['local', 'remote']),
            'the other device adds to this one rather than replacing it');
    });

    await test('a remote removal removes the local copy', async () => {
        const { store, sync } = await signedInStore();
        const sighting = await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 1000 });

        await applyRemote(sync, 'sightings', [], [sighting.id]);

        assert.deepEqual(await store.getSightings(), []);
    });

    await test('a remote update replaces the record with the same id', async () => {
        const { store, sync } = await signedInStore();
        const sighting = await store.addSighting({ tuneID: '42', fix: COBBLESTONE, timestamp: 1000 });

        await applyRemote(sync, 'sightings', [
            { ...sighting, placeID: 'place-from-the-other-device' },
        ], []);

        const stored = await store.getSightings();
        assert.equal(stored.length, 1, 'merged by id rather than appended');
        assert.equal(stored[0].placeID, 'place-from-the-other-device');
    });

    await test('merging applies the local cap without deleting anything remotely', async () => {
        const { store, sync } = await signedInStore();
        // 5001 records arriving at a store capped at 5000. The oldest falls off
        // THIS device's copy; nothing is deleted for the other device, which
        // may be showing them right now.
        const incoming = Array.from({ length: 5001 }, (_, i) => ({
            id: `s${i}`, tuneID: '1', timestamp: i,
        }));
        sync.__reset();
        await applyRemote(sync, 'sightings', incoming, []);

        const stored = await store.getSightings();
        assert.equal(stored.length, 5000, 'the local cap still holds');
        assert.equal(stored[0].id, 's5000', 'newest first');
        assert.equal(sync.__records.length, 0,
            'pruning is a local storage decision and must never propagate as a delete');
    });

    await test('places are never capped away, since sightings point at them', async () => {
        const { store, sync } = await signedInStore();
        const incoming = Array.from({ length: 400 }, (_, i) => ({
            id: `p${i}`, name: `Place ${i}`, lat: 1, lon: 2, createdAt: i,
        }));
        await applyRemote(sync, 'places', incoming, []);
        assert.equal((await store.getPlaces()).length, 400);
    });

    await test('sessions arriving from the phone show up in Past Sessions', async () => {
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [
            { id: 'from-phone', startedAt: 5000, endedAt: 6000, tunes: [{ tuneId: 1, title: 'The Kesh' }] },
        ], []);

        const sessions = await store.getLiveSessions();
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0].tunes[0].title, 'The Kesh');
    });

    await test('an OLDER copy of a session never replaces a newer edit made here', async () => {
        // The field case: tunes removed on the recording iPad while its sync
        // had stalled; on reconnect the account's older copy, with the short
        // tunes still in it, arrived and replaced the edited list.
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [
            { id: 's1', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 1 }, { tuneId: 2 }] },
        ], []);
        const edited = await store.updateLiveSession('s1', { tunes: [{ tuneId: 1 }] });
        assert.ok(edited.updatedAt > 100);

        await applyRemote(sync, 'liveSessions', [
            { id: 's1', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 1 }, { tuneId: 2 }] },
        ], []);

        const [stored] = await store.getLiveSessions();
        assert.deepEqual(stored.tunes, [{ tuneId: 1 }], 'the removal survives');
    });

    await test('a NEWER copy of a session replaces the local one', async () => {
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 1 }, { tuneId: 2 }] }], []);
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 200, tunes: [{ tuneId: 2 }] }], []);
        const [stored] = await store.getLiveSessions();
        assert.deepEqual(stored.tunes, [{ tuneId: 2 }]);
    });

    await test('equal stamps are settled by content, the same way on both devices', async () => {
        const a = { id: 's1', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 1 }] };
        const b = { id: 's1', startedAt: 1, updatedAt: 100, tunes: [{ tuneId: 2 }] };
        const settle = async (local, remote) => {
            const { store, sync } = await signedInStore();
            await applyRemote(sync, 'liveSessions', [local], []);
            await applyRemote(sync, 'liveSessions', [remote], []);
            return (await store.getLiveSessions())[0].tunes[0].tuneId;
        };
        assert.equal(await settle(a, b), await settle(b, a), 'both devices keep the same copy');
    });

    await test('sessions are subscribed versioned, so a newer local copy is pushed up', async () => {
        const { sync } = await signedInStore();
        const sub = sync.__subs.find(s => s.name === 'liveSessions' && s.active);
        assert.equal(sub.handlers.versioned, true);
    });

    await test('a remote removal still removes a session, whatever its version', async () => {
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 100, tunes: [] }], []);
        await applyRemote(sync, 'liveSessions', [], ['s1']);
        assert.deepEqual(await store.getLiveSessions(), []);
    });

    await test('a removal survives the capturing device rebuilding its full list', async () => {
        // The recording device saves its whole list, rebuilt from its own
        // matches, on every checkpoint — removed tune included.
        const { store } = await signedInStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [
            { tuneId: 1, startSeconds: 0, endSeconds: 60 },
            { tuneId: 2, startSeconds: 60, endSeconds: 70 },
        ] });
        await store.updateLiveSession('s1', {
            tunes: [{ tuneId: 1, startSeconds: 0, endSeconds: 60 }],
            removedTunes: [{ tuneId: 2, startSeconds: 60, endSeconds: 70 }],
        });

        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [
            { tuneId: 1, startSeconds: 0, endSeconds: 60 },
            { tuneId: 2, startSeconds: 60, endSeconds: 80 },
            { tuneId: 2, startSeconds: 900, endSeconds: 960 },
        ] });

        const [stored] = await store.getLiveSessions();
        assert.deepEqual(stored.tunes.map(t => [t.tuneId, t.startSeconds]), [[1, 0], [2, 900]],
            'the removed hearing stays gone; the same tune heard again later is kept');
        assert.equal(stored.removedTunes.length, 1);
    });

    await test('a rename elsewhere keeps the removal markers', async () => {
        const { store } = await signedInStore();
        await store.upsertLiveSession({ id: 's1', startedAt: 1, tunes: [], removedTunes: [{ tuneId: 2, startSeconds: 1, endSeconds: 2 }] });
        await store.updateLiveSession('s1', { name: 'Tuesday', customName: true });
        assert.equal((await store.getLiveSessions())[0].removedTunes.length, 1);
    });

    await test('a NEWER copy without a removal marker cannot undo it here, and the fix is pushed', async () => {
        // The iPhone removed a tune; the iPad, capturing, saved its list again
        // (newer stamp) before it had heard of the removal.
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 100, tunes: [
            { tuneId: 1, startSeconds: 0, endSeconds: 60 }, { tuneId: 2, startSeconds: 60, endSeconds: 70 },
        ] }], []);
        await store.updateLiveSession('s1', {
            tunes: [{ tuneId: 1, startSeconds: 0, endSeconds: 60 }],
            removedTunes: [{ tuneId: 2, startSeconds: 60, endSeconds: 70 }],
        });
        const editStamp = (await store.getLiveSessions())[0].updatedAt;
        sync.__reset();

        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: editStamp + 50, tunes: [
            { tuneId: 1, startSeconds: 0, endSeconds: 60 }, { tuneId: 2, startSeconds: 60, endSeconds: 75 },
            { tuneId: 3, startSeconds: 80, endSeconds: 140 },
        ] }], []);

        const [stored] = await store.getLiveSessions();
        assert.deepEqual(stored.tunes.map(t => t.tuneId), [1, 3], 'the new tune arrives, the removed one does not');
        assert.ok(stored.updatedAt > editStamp + 50, 'stamped above both copies');
        const pushed = sync.__records.filter(r => r.op === 'push' && r.name === 'liveSessions');
        assert.equal(pushed.length, 1, 'and pushed, so the other devices converge on it');
        assert.equal(pushed[0].record.removedTunes.length, 1);
    });

    await test('an OLDER copy carrying a removal still applies it', async () => {
        const { store, sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 500, tunes: [
            { tuneId: 1, startSeconds: 0, endSeconds: 60 }, { tuneId: 2, startSeconds: 60, endSeconds: 70 },
        ] }], []);
        sync.__reset();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 400, tunes: [],
            removedTunes: [{ tuneId: 2, startSeconds: 60, endSeconds: 70 }] }], []);
        const [stored] = await store.getLiveSessions();
        assert.deepEqual(stored.tunes.map(t => t.tuneId), [1], 'the newer list is kept, minus the removal');
        assert.equal(sync.__records.filter(r => r.op === 'push').length, 1);
    });

    await test('a merge with nothing to combine pushes nothing', async () => {
        const { sync } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 100, tunes: [] }], []);
        sync.__reset();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 200, tunes: [{ tuneId: 1 }] }], []);
        assert.equal(sync.__records.length, 0, 'no echo loop between devices');
    });

    await test('the capturing device is told which sessions another device changed', async () => {
        const { sync } = await signedInStore();
        const events = await import(path.join(tmpDir, 'fake-eventbus.mjs'));
        events.__reset();
        await applyRemote(sync, 'liveSessions', [{ id: 's1', startedAt: 1, updatedAt: 1, tunes: [] }], []);
        const e = events.__events.find(x => x.name === 'liveSessionsRemoteMerged');
        assert.deepEqual(e && e.payload, ['s1']);
    });

    await test('a session deleted on another device takes its recording with it', async () => {
        // Audio cleanup lived only in deleteLiveSession(). A remote removal
        // arrives through _mergeRemoteRecords instead, so the recording — the
        // largest thing this app stores, and three hours of a room full of
        // people — stayed on the device that made it, indefinitely, with the
        // session it belonged to already gone.
        const { store, sync, audio } = await signedInStore();
        await applyRemote(sync, 'liveSessions', [
            { id: 'keep', startedAt: 5000, tunes: [] },
            { id: 'goes', startedAt: 6000, tunes: [] },
        ], []);
        audio.__reclaimCalls.length = 0;

        await applyRemote(sync, 'liveSessions', [], ['goes']);

        assert.equal(audio.__reclaimCalls.length, 1, 'the sweep ran after the merge');
        const alive = audio.__reclaimCalls[0];
        assert.ok(alive.includes('keep'));
        assert.ok(!alive.includes('goes'), 'the deleted session is not protected');
    });

    await test('the sweep never touches the session being recorded right now', async () => {
        // A session's audio manifest is created moments BEFORE its record is
        // written, so a remote merge landing in that window would otherwise
        // delete the recording of the session currently running.
        const { store, sync, audio } = await signedInStore();
        await store.setOpenLiveSession({ sessionId: 'in-progress', startedAt: 1 });
        audio.__reclaimCalls.length = 0;

        await applyRemote(sync, 'liveSessions', [], ['whatever']);

        assert.ok(audio.__reclaimCalls[0].includes('in-progress'));
    });

    await test('a failed read NEVER lets the sweep delete every recording', async () => {
        // The worst thing this feature can do. getLiveSessions() answers a
        // failed read with [], which is right for rendering a list and
        // catastrophic here: "no sessions exist" is exactly the input that
        // makes the sweep delete every recording on the device, irreversibly,
        // during a routine sync merge, with nothing on screen.
        //
        // Driven directly rather than through applyRemote, because the merge
        // ahead of it rejects on its own strict read and would mask this. The
        // sweep has to be safe on its own terms — it is the destructive step.
        const { store, idb, audio } = await signedInStore();
        await store.upsertLiveSession({ id: 'keep', startedAt: 5000, tunes: [] });
        audio.__reclaimCalls.length = 0;

        idb.__failReadsOf('liveSessions');
        try { await store._reclaimOrphanSessionAudio(); } finally { idb.__allowAll(); }

        assert.equal(audio.__reclaimCalls.length, 0,
            'abandoned, not run against an empty list');
    });

    await test('a failed open-session read also abandons the sweep', async () => {
        // The open session is the one the sweep must never touch, so failing to
        // find out which it is has to stop the sweep too — otherwise it deletes
        // the recording of the session running right now.
        const { store, idb, audio } = await signedInStore();
        await store.upsertLiveSession({ id: 'keep', startedAt: 5000, tunes: [] });
        audio.__reclaimCalls.length = 0;

        idb.__failReadsOf('openLiveSession');
        try { await store._reclaimOrphanSessionAudio(); } finally { idb.__allowAll(); }

        assert.equal(audio.__reclaimCalls.length, 0);
    });

    await test('with healthy reads the sweep runs, and protects the open session', async () => {
        const { store, audio } = await signedInStore();
        await store.upsertLiveSession({ id: 'keep', startedAt: 5000, tunes: [] });
        await store.setOpenLiveSession({ sessionId: 'in-progress', startedAt: 1 });
        audio.__reclaimCalls.length = 0;

        await store._reclaimOrphanSessionAudio();

        assert.equal(audio.__reclaimCalls.length, 1);
        assert.ok(audio.__reclaimCalls[0].includes('keep'));
        assert.ok(audio.__reclaimCalls[0].includes('in-progress'));
    });

    console.log('\nstore.js — overlapping writes to one collection');

    await test('two saves at the same moment do not lose one', async () => {
        const { store } = await signedInStore();

        // read → modify → write is not atomic against IndexedDB. Unserialised,
        // both of these read the same array before either writes, and whichever
        // commits second silently discards the other. The analysis loop
        // checkpointing while a remote snapshot merges is exactly this.
        await Promise.all([
            store.upsertLiveSession({ id: 'A', startedAt: 1, tunes: [] }),
            store.upsertLiveSession({ id: 'B', startedAt: 2, tunes: [] }),
        ]);

        assert.deepEqual(
            new Set((await store.getLiveSessions()).map(s => s.id)),
            new Set(['A', 'B']),
            'the later write must not be built on a copy that predates the earlier one',
        );
    });

    console.log('\nstore.js — favourites, sightings and history are written from a strict, serialised read');

    const fav = (settingID, tuneID, extra = {}) => ({
        result: { settingID, setting: { tune_id: tuneID, setting_id: settingID }, displayName: `Tune ${tuneID}` },
        timestamp: 1,
        ...extra,
    });
    const storedFavouriteIDs = idb => (idb.__db.get('favouriteItems') || []).map(f => f.result.settingID);

    await test('a failed favourites read does not write one star over the collection', async () => {
        // getFavourites() answers a failed read with [], and every mutation
        // used to build on it: starring one tune stored a one-item list and
        // pushed it over the Firestore document, which every device adopts.
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10'), fav('2', '20')]);

        idb.__failReadsOf('favouriteItems');
        try {
            await assert.rejects(store.addFavourite({
                settingID: '3', setting: { tune_id: '30', setting_id: '3' }, displayName: 'New',
            }));
        } finally { idb.__allowAll(); }

        assert.deepEqual(storedFavouriteIDs(idb), ['1', '2'], 'the collection is untouched');
        assert.deepEqual(sync.__pushes, [], 'and nothing reaches Firestore');
    });

    await test('every favourites mutation refuses on a failed read', async () => {
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10', { tags: ['reel'] })]);

        idb.__failReadsOf('favouriteItems');
        try {
            for (const call of [
                () => store.removeFavourite('1'),
                () => store.addTagToFavourite('1', 'jig'),
                () => store.removeTagFromFavourite('1', 'reel'),
                () => store.renameTag('reel', 'jig'),
                () => store.deleteTag('reel'),
                () => store.setFavouriteTempo('1', 80),
                () => store.setFavouriteTranspose('1', 2),
                () => store.clearAiSummaries(),
            ]) await assert.rejects(call());
        } finally { idb.__allowAll(); }

        assert.deepEqual(idb.__db.get('favouriteItems'), [fav('1', '10', { tags: ['reel'] })]);
        assert.deepEqual(sync.__pushes, []);
    });

    await test('two stars at the same moment are both kept', async () => {
        const { store, idb, sync } = await signedInStore();
        await Promise.all([
            store.addFavourite({ settingID: '1', setting: { tune_id: '10' }, displayName: 'A' }),
            store.addFavourite({ settingID: '2', setting: { tune_id: '20' }, displayName: 'B' }),
        ]);

        assert.deepEqual(new Set(storedFavouriteIDs(idb)), new Set(['1', '2']));
        const pushedIDs = new Set(sync.__pushes.flat().filter(d => !d.deleted).map(d => d.id));
        assert.deepEqual(pushedIDs, new Set(['1', '2']), 'and both reach Firestore');
        assert.ok(!sync.__pushes.flat().some(d => d.deleted), 'neither push unstars the other');
    });

    await test('a tag added while a star lands is kept', async () => {
        const { store, idb } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10')]);
        await Promise.all([
            store.addTagToFavourite('1', 'reel'),
            store.addFavourite({ settingID: '2', setting: { tune_id: '20' }, displayName: 'B' }),
        ]);

        const items = idb.__db.get('favouriteItems');
        assert.deepEqual(new Set(items.map(f => f.result.settingID)), new Set(['1', '2']));
        assert.deepEqual(items.find(f => f.result.settingID === '1').tags, ['reel']);
    });

    await test('favourites reach Firestore in the order the writes committed', async () => {
        // pushFavourites stamps clientUpdatedAt when it is called and Firestore
        // keeps the newest stamp, so an edit pushed AFTER the write chain
        // released could land behind a later edit's push and replace the newer
        // list everywhere. The folder migration's extra write is what widened
        // that window; here it is held open so the second edit runs inside it.
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [{ ...fav('1', '10'), folderId: 'f1' }]);
        idb.__db.set('favouriteFolders', [{ id: 'f1', name: 'Reels' }]);
        idb.__delaySetsOf('favouriteFolders', 50);
        try {
            await Promise.all([
                store.addTagToFavourite('1', 'jig'),
                store.addFavourite({ settingID: '2', setting: { tune_id: '20' }, displayName: 'B' }),
            ]);
        } finally { idb.__allowAll(); }

        const docs = sync.__pushes.flat();
        const last1 = docs.filter(d => d.id === '1').pop();
        assert.deepEqual(last1.item.tags, ['Reels', 'jig'], 'the newest copy of each favourite goes last');
        const stamps = docs.filter(d => d.id === '1').map(d => d.updatedAt);
        assert.deepEqual(stamps, [...stamps].sort((a, b) => a - b), 'with rising stamps');
        assert.ok(docs.some(d => d.id === '2' && !d.deleted));
    });

    console.log('\nstore.js — favourites merge per favourite, never replace');

    const remoteDoc = (settingID, updatedAt, extra = {}) =>
        ({ id: String(settingID), updatedAt, item: fav(String(settingID), `${settingID}0`, extra) });

    await test('a snapshot never removes a favourite it does not mention', async () => {
        // The whole-list sync replaced this device's favourites with the
        // sender's. Two devices that had each starred something the other had
        // not ended up with whichever list was pushed last.
        const { idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10'), fav('2', '20')]);
        await sync.__favHandlers.applyRemote([remoteDoc('3', 50)]);
        assert.deepEqual(new Set(storedFavouriteIDs(idb)), new Set(['1', '2', '3']));
    });

    await test('a remote unstar removes only an older copy', async () => {
        const { idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10', { updatedAt: 100 })]);
        await sync.__favHandlers.applyRemote([{ id: '1', updatedAt: 50, deleted: true }]);
        assert.deepEqual(storedFavouriteIDs(idb), ['1'], 'starred again here since: kept');
        await sync.__favHandlers.applyRemote([{ id: '1', updatedAt: 150, deleted: true }]);
        assert.deepEqual(storedFavouriteIDs(idb), [], 'unstarred elsewhere later: removed');
    });

    await test('an older remote copy does not overwrite a newer local edit', async () => {
        const { idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10', { tags: ['mine'], updatedAt: 100 })]);
        await sync.__favHandlers.applyRemote([remoteDoc('1', 50, { tags: ['stale'] })]);
        assert.deepEqual(idb.__db.get('favouriteItems')[0].tags, ['mine']);
        await sync.__favHandlers.applyRemote([remoteDoc('1', 200, { tags: ['newer'] })]);
        assert.deepEqual(idb.__db.get('favouriteItems')[0].tags, ['newer']);
    });

    await test('editing one favourite pushes only that one; unstarring pushes a tombstone', async () => {
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10'), fav('2', '20')]);
        await store.addTagToFavourite('1', 'reel');
        assert.deepEqual(sync.__pushes.flat().map(d => d.id), ['1']);
        sync.__reset();
        await store.removeFavourite('2');
        const [tomb] = sync.__pushes.flat();
        assert.equal(tomb.id, '2');
        assert.equal(tomb.deleted, true);
        assert.ok(tomb.updatedAt > 0);
    });

    await test('seeding pushes what the account lacks or holds an older copy of', async () => {
        const { idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [
            fav('1', '10', { updatedAt: 100 }), fav('2', '20', { updatedAt: 5 }), fav('3', '30'),
        ]);
        await sync.__favHandlers.seed(new Map([
            ['1', { id: '1', updatedAt: 50 }],
            ['2', { id: '2', updatedAt: 5 }],
        ]));
        assert.deepEqual(new Set(sync.__pushes.flat().map(d => d.id)), new Set(['1', '3']));
    });

    await test('Retry re-sends each pending favourite as it is now, and pending unstars as tombstones', async () => {
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('favouriteItems', [fav('1', '10', { tags: ['latest'], updatedAt: 40 })]);
        sync.__pending.set('1', { updatedAt: 30, deleted: false });
        sync.__pending.set('2', { updatedAt: 35, deleted: true });
        sync.__pending.set('3', { updatedAt: 20, deleted: false });
        const sent = await store.retryFavouritesSync();
        const docs = sync.__pushes.flat();
        assert.equal(sent, 2);
        assert.deepEqual(docs.find(d => d.id === '1').item.tags, ['latest']);
        assert.equal(docs.find(d => d.id === '1').updatedAt, 40);
        assert.deepEqual(docs.find(d => d.id === '2'), { id: '2', updatedAt: 35, deleted: true });
        assert.deepEqual(sync.__forgotten, ['3'], 'a pending star with nothing behind it cannot block the count for ever');
    });

    await test('Retry pushes nothing when the local read fails', async () => {
        const { store, idb, sync } = await signedInStore();
        sync.__pending.set('2', { updatedAt: 35, deleted: true });
        idb.__failReadsOf('favouriteItems');
        try {
            await assert.rejects(store.retryFavouritesSync());
        } finally { idb.__allowAll(); }
        assert.deepEqual(sync.__pushes, []);
    });

    await test('the star cache never answers from before a write it raced', async () => {
        // A cache load reading just before a write commits, and assigning just
        // after it is invalidated, would cache the old list until the next edit.
        const { store } = await signedInStore();
        const [, seen] = await Promise.all([
            store.addFavourite({ settingID: '1', setting: { tune_id: '10' }, displayName: 'A' }),
            store.isFavourite('1'),
        ]);
        assert.equal(seen, true, 'the check queued behind the write sees it');
        assert.equal(await store.isFavourite('1'), true);
    });

    await test('a failed sightings read does not write one sighting over the log', async () => {
        const { store, idb, sync } = await signedInStore();
        const existing = { id: 's1', tuneID: '42', timestamp: 1, placeID: null };
        idb.__db.set('tuneSightings', [existing]);

        idb.__failReadsOf('tuneSightings');
        try {
            await assert.rejects(store.addSighting({ tuneID: '43', fix: COBBLESTONE }));
            await assert.rejects(store.removeTuneFromPlace('42', null));
            await assert.rejects(store.clearSightings());
        } finally { idb.__allowAll(); }

        assert.deepEqual(idb.__db.get('tuneSightings'), [existing]);
        assert.deepEqual(sync.__records.filter(r => r.name === 'sightings'), []);
    });

    await test('a clear that fails on places has still deleted the sightings remotely', async () => {
        // The sightings are wiped first. Holding their remote deletes until
        // the places were wiped too meant a failure there lost the ids for
        // good: a retry reads an empty log, so the remote copies survive the
        // clear and come back with the next snapshot.
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('tuneSightings', [
            { id: 's1', tuneID: '42', timestamp: 2, placeID: null },
            { id: 's2', tuneID: '43', timestamp: 1, placeID: null },
        ]);
        idb.__db.set('places', [{ id: 'p1', name: 'Pub', ...COBBLESTONE, radiusM: 150, createdAt: 1 }]);

        idb.__failReadsOf('places');
        try {
            await assert.rejects(store.clearSightings());
        } finally { idb.__allowAll(); }

        assert.deepEqual(idb.__db.get('tuneSightings'), []);
        const deleted = sync.__records.filter(r => r.op === 'delete' && r.name === 'sightings').map(r => r.id);
        assert.deepEqual(new Set(deleted), new Set(['s1', 's2']));
        assert.equal(idb.__db.get('places').length, 1, 'places untouched, ready for a retry');
    });

    await test('deleting a place whose sightings cannot be read still deletes it remotely', async () => {
        const { store, idb, sync } = await signedInStore();
        idb.__db.set('places', [{ id: 'p1', name: 'Pub', ...COBBLESTONE, radiusM: 150, createdAt: 1 }]);
        idb.__db.set('tuneSightings', [{ id: 's1', tuneID: '42', timestamp: 1, placeID: 'p1' }]);

        idb.__failReadsOf('tuneSightings');
        try {
            await assert.rejects(store.deletePlace('p1'));
        } finally { idb.__allowAll(); }

        assert.deepEqual(idb.__db.get('places'), []);
        assert.ok(sync.__records.some(r => r.op === 'delete' && r.name === 'places' && r.id === 'p1'),
            'or the next snapshot brings the deleted place back');
    });

    await test('two sightings at the same moment are both kept', async () => {
        const { store, idb } = await signedInStore();
        await Promise.all([
            store.addSighting({ tuneID: '42', fix: COBBLESTONE }),
            store.addSighting({ tuneID: '43', fix: COBBLESTONE }),
        ]);
        assert.deepEqual(new Set(idb.__db.get('tuneSightings').map(s => s.tuneID)), new Set(['42', '43']));
    });

    await test('naming a place while a sighting lands keeps the sighting', async () => {
        const { store, idb } = await signedInStore();
        await Promise.all([
            store.namePlace({ name: 'The Cobblestone', ...COBBLESTONE }),
            store.addSighting({ tuneID: '42', fix: NEARBY }),
        ]);
        assert.deepEqual(idb.__db.get('tuneSightings').map(s => s.tuneID), ['42']);
        assert.equal(idb.__db.get('places').length, 1);
    });

    await test('a failed history read leaves the history as it was', async () => {
        const { store, idb } = await signedInStore();
        const old = { result: { setting: { tune_id: '1' } }, timestamp: 1 };
        idb.__db.set('historyItems', [old]);

        idb.__failReadsOf('historyItems');
        try {
            await store.addToHistory({ result: { setting: { tune_id: '2' } }, timestamp: 2 });
        } finally { idb.__allowAll(); }

        assert.deepEqual(idb.__db.get('historyItems'), [old]);
    });

    const setDraft = (id = 'set-one') => ({
        id, name: 'Session reels', tags: ['Tuesday'], notes: 'Steady tempo',
        entries: ['420', '430'].map((sid, i) => ({
            id: `entry-${i}`, result: { settingID: sid, displayName: `Tune ${i}`,
                setting: { tune_id: String(i + 1), abc: 'X:1\nK:D\nDEFG|', mode: 'Dmajor', dance: 'reel' } },
        })),
    });
    await test('sets save and sync full ordered settings without starring tunes', async () => {
        const { store, sync, idb } = await signedInStore();
        const saved = await store.saveTuneSet(setDraft());
        assert.deepEqual(saved.entries.map(e => e.result.settingID), ['420', '430']);
        assert.equal(saved.entries[0].result.setting.mode, 'Dmajor');
        assert.equal(idb.__db.get('favouriteItems'), undefined);
        assert.ok(sync.__records.some(r => r.name === 'tuneSets'));
        const read = await store.getTuneSets();
        read[0].entries.reverse();
        assert.equal((await store.getTuneSets())[0].entries[0].result.settingID, '420');
    });
    await test('set validation names the tune with a missing setting ID or score', async () => {
        const { store } = await signedInStore();
        const draft = setDraft();
        delete draft.entries[1].result.settingID;
        await assert.rejects(store.saveTuneSet(draft), /Tune 2 \(Tune 1\) has no setting ID/);
        draft.entries[1].result.settingID = '430';
        delete draft.entries[1].result.setting.abc;
        await assert.rejects(store.saveTuneSet(draft), /Tune 2.*missing its name or score/);
        assert.equal((await store.getTuneSets()).length, 0);
    });
    await test('set repetition counts default to two, persist and reject invalid values', async () => {
        const { store } = await signedInStore();
        const saved = await store.saveTuneSet(setDraft());
        assert.equal(saved.entries[0].repetitions, 2);
        saved.entries[0].repetitions = 3;
        const edited = await store.saveTuneSet(saved, saved.updatedAt);
        assert.equal((await store.getTuneSets())[0].entries[0].repetitions, 3);
        const backup = await store.exportUserData();
        assert.equal(JSON.parse(backup).tuneSets[0].entries[0].repetitions, 3);
        for (const repetitions of [0, 1.5, 100, '2', null]) {
            const draft = { ...edited, entries: edited.entries.map((e, i) => i ? e : { ...e, repetitions }) };
            await assert.rejects(store.saveTuneSet(draft, edited.updatedAt), /times played.*whole number/);
        }
    });
    await test('reordering, duplication and deletion remain independent', async () => {
        const { store } = await signedInStore();
        const one = await store.saveTuneSet(setDraft());
        const copy = await store.saveTuneSet({ ...one, id: 'set-copy', entries: [...one.entries].reverse() });
        assert.equal(copy.entries[0].result.settingID, '430');
        await store.deleteTuneSet(one.id, one.updatedAt);
        assert.deepEqual((await store.getTuneSets()).map(r => r.id), ['set-copy']);
        assert.equal((await store.getTuneSets(true)).find(r => r.id === one.id).deleted, true);
    });
    await test('stale set edits and stale remote copies cannot resurrect deleted sets', async () => {
        const { store } = await signedInStore();
        const one = await store.saveTuneSet(setDraft());
        const edited = await store.saveTuneSet({ ...one, name: 'Changed' }, one.updatedAt);
        await assert.rejects(store.saveTuneSet(one, one.updatedAt), /changed/);
        await store.deleteTuneSet(edited.id, edited.updatedAt);
        await store._mergeRemoteTuneSets([one]);
        assert.equal((await store.getTuneSets()).length, 0);
        await assert.rejects(store.saveTuneSet(one, one.updatedAt), /changed/);
    });
    await test('one unusable remote set is skipped without blocking the others', async () => {
        const { store } = await signedInStore();
        const good = { ...setDraft('good'), createdAt: 1, updatedAt: 5 };
        const bad = { ...setDraft('bad'), name: '', createdAt: 1, updatedAt: 5 };
        await store._mergeRemoteTuneSets([bad, good]);
        assert.deepEqual((await store.getTuneSets()).map(r => r.id), ['good']);
    });
    await test('two concurrent set creations survive, and a failed read never wipes sets', async () => {
        const { store, idb } = await signedInStore();
        await Promise.all([store.saveTuneSet(setDraft('a')), store.saveTuneSet(setDraft('b'))]);
        assert.equal((await store.getTuneSets()).length, 2);
        idb.__failReadsOf('tuneSets');
        await assert.rejects(store.saveTuneSet(setDraft('c')), /read failed/);
        idb.__allowAll();
        assert.equal((await store.getTuneSets()).length, 2);
    });
    await test('sets survive backup and restore without dropping sets absent from the file', async () => {
        const { store } = await signedInStore();
        await store.saveTuneSet(setDraft());
        const json = await store.exportUserData();
        assert.equal(JSON.parse(json).tuneSets[0].entries.length, 2);
        await store.saveTuneSet(setDraft('another'));
        await store.importUserData(json);
        assert.equal((await store.getTuneSets()).length, 2);
        await assert.rejects(store.importUserData(JSON.stringify({ version: 6, tuneSets: [{}] })), /Invalid set/);
    });
    await test('saving a session does not make this device read and rewrite every other one', async () => {
        const { sync, firestore } = await loadSync();
        let reads = 0;
        const applied = [];
        const local = [{ id: 's1', updatedAt: 5 }, { id: 's2', updatedAt: 9 }];
        sync.subscribeCollection('u1', 'liveSessions', {
            versioned: true,
            getLocal: async () => { reads++; return local; },
            applyRemote: async upserts => { applied.push(upserts.map(r => r.id)); },
        });
        const { onNext } = firestore.__listeners[0];
        await onNext(snapshot([{ id: 's1', updatedAt: 5 }, { id: 's2', updatedAt: 9 }]));
        assert.equal(reads, 1, 'the first server snapshot is compared in full');
        applied.length = 0;

        // A save: our own write echoed back, then acknowledged.
        await onNext(snapshot([{ id: 's1', updatedAt: 6 }], { pendingWrites: true }));
        await onNext(snapshot([{ id: 's1', updatedAt: 6 }, { id: 's2', updatedAt: 9 }], { changes: [] }));
        assert.deepEqual([reads, applied], [1, []]);

        // Another device sending an older copy is still merged and answered.
        const old = snapshot([{ id: 's2', updatedAt: 8 }]).docs[0];
        await onNext({ ...snapshot([{ id: 's1', updatedAt: 1 }, { id: 's2', updatedAt: 8 }]),
            docChanges: () => [{ type: 'modified', doc: old }] });
        assert.deepEqual(applied, [['s2']]);
        assert.deepEqual(firestore.__writes.map(w => w.path), ['users/u1/liveSessions/s2'],
            'and only the session that changed is compared');
    });

    await test('versioned collection seeds newer offline edits and deletion tombstones', async () => {
        const { sync, firestore } = await loadSync();
        const local = [ { id: 'edit', updatedAt: 20 }, { id: 'gone', deleted: true, updatedAt: 30 } ];
        sync.subscribeCollection('u1', 'tuneSets', {
            versioned: true, getLocal: async () => local, applyRemote: async () => {},
        });
        await firestore.__listeners[0].onNext(snapshot([{ id: 'edit', updatedAt: 10 }]));
        assert.equal(firestore.__writes.length, 2);
        assert.equal(firestore.__writes[1].data.deleted, true);
    });

    await test('signing out stops the collection listeners', async () => {
        const { store, sync } = await signedInStore();
        assert.equal(sync.__subs.length, 4, 'sets, places, sightings and sessions');
        store.onSignedOut();
        await store.addSighting({ tuneID: '42', fix: COBBLESTONE });
        assert.deepEqual(sync.__records, [], 'and nothing is pushed after');
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    await rm(tmpDir, { recursive: true, force: true });
    if (failed) process.exit(1);
}

// --- store harness ----------------------------------------------------------

const FAKE_SYNC = `
export const __pushes = [];
export const __records = [];
export const __subs = [];
export function pushFavouriteRecords(uid, docs) { __pushes.push(docs); }
export let __favHandlers = null;
export const __pending = new Map();
export const __forgotten = [];
export function pendingFavourites() { return new Map(__pending); }
export function forgetPendingFavourite(id) { __forgotten.push(id); __pending.delete(id); }
export function getFavouritesSyncState() { return { pending: __pending.size }; }
export function subscribeFavourites(uid, handlers) { __favHandlers = handlers; return () => { __favHandlers = null; }; }
export function subscribeCollection(uid, name, handlers) {
    const sub = { uid, name, handlers, active: true };
    __subs.push(sub);
    return () => { sub.active = false; };
}
export function pushRecord(uid, name, record) { __records.push({ op: 'push', name, record }); }
export function pushRecords(uid, name, records) {
    for (const record of records) __records.push({ op: 'push', name, record });
}
export function deleteRecord(uid, name, id) { __records.push({ op: 'delete', name, id }); }
export function deleteRecords(uid, name, ids) {
    for (const id of ids) __records.push({ op: 'delete', name, id });
}
export function __reset() { __pushes.length = 0; __records.length = 0; __pending.clear(); __forgotten.length = 0; }
`;

const STORE_FAKES = {
    // Yields before reading and before committing, as a real IndexedDB
    // transaction does. Without that gap two overlapping read-modify-writes
    // never actually interleave and a serialisation test passes against
    // unserialised code.
    'fake-idb.mjs': `
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
export const __db = new Map();
// Read faults are injected HERE, at the IndexedDB boundary, because that is
// where a transient failure actually happens — and because the lenient getters
// above it are exactly what turns one into a destructive empty answer.
const __failReads = new Set();
export function __failReadsOf(key) { __failReads.add(key); }
export function __allowAll() { __failReads.clear(); __slowSets.clear(); }
// Holds writes to one key open for a while, to widen a window between two
// steps that a test needs another operation to land in.
const __slowSets = new Map();
export function __delaySetsOf(key, ms) { __slowSets.set(key, ms); }
// Values are CLONED in and out, as IndexedDB's structured clone does. Handing
// every reader the same array would let two overlapping read-modify-writes
// both mutate one object, and a lost-write test would pass against
// unserialised code.
export async function get(key) {
    await tick();
    if (__failReads.has(key)) throw new Error('read failed');
    return structuredClone(__db.get(key));
}
export async function set(key, value) {
    await tick();
    if (__slowSets.has(key)) await new Promise(resolve => setTimeout(resolve, __slowSets.get(key)));
    __db.set(key, structuredClone(value));
}
export async function del(key) { await tick(); __db.delete(key); }
`,
    'fake-sync.mjs': FAKE_SYNC,
    'fake-ai.mjs': `
export const DEFAULT_MODEL = 'claude-haiku-4-5';
export function resolveModel(model) { return model || DEFAULT_MODEL; }
export function estimateCostUsd() { return 0; }
export async function generateNoteForTune() { return { status: 'no-discussion' }; }
`,
    'fake-firebase-auth.mjs': `
export class GoogleAuthProvider {}
export const browserPopupRedirectResolver = {};
export async function signInWithPopup() {}
export async function signOut() {}
`,
    'fake-firebase-analytics.mjs': `export function logEvent() {}`,
};

class FakeLocalStorage {
    constructor() { this.map = new Map(); }
    getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
    setItem(key, value) { this.map.set(key, String(value)); }
    removeItem(key) { this.map.delete(key); }
}

async function loadStore() {
    await writeSharedFakes();
    for (const [name, source] of Object.entries(STORE_FAKES)) {
        await writeFile(path.join(tmpDir, name), source);
    }
    // store.js deletes a session's recording alongside the record, and sweeps
    // audio for sessions a remote merge removed. Both are covered against the
    // real store in sessionAudio.test.mjs; here the calls are recorded so the
    // sync path can assert that the sweep actually runs.
    await writeFile(path.join(tmpDir, 'fake-audio-store.mjs'), `
export const __deleted = [];
export const __reclaimCalls = [];
// The cloud copy goes with an explicit session delete, so the fake records it:
// "delete session" leaving three hours of a room in the user's Dropbox, with
// the record that pointed at it gone, is the failure this covers.
export const __cloudDeleted = [];
export async function deleteCloudAudio(id) { __cloudDeleted.push(id); return true; }
export async function deleteSessionAudio(id) { __deleted.push(id); }
export async function reclaimAudioForMissingSessions(ids) {
    __reclaimCalls.push([...(ids || [])]);
    return 0;
}
`);
    for (const name of ['schema.js', 'places.mjs']) {
        await writeFile(
            path.join(tmpDir, name.replace('.js', '.mjs')),
            await readFile(path.join(srcDir, 'js', name), 'utf8'),
        );
    }

    let source = await readFile(path.join(srcDir, 'services', 'store.js'), 'utf8');
    const replacements = [
        ["from '@/eventBus.js'", "from './fake-eventbus.mjs'"],
        ["from 'idb-keyval'", "from './fake-idb.mjs'"],
        ["from '@/js/schema'", "from './schema.mjs'"],
        ["from '@/js/places.mjs'", "from './places.mjs'"],
        ["from './aiSummary.js'", "from './fake-ai.mjs'"],
        ["from './sessionAudioStore.js'", "from './fake-audio-store.mjs'"],
        ["from 'firebase/auth'", "from './fake-firebase-auth.mjs'"],
        ["from './sync.js'", "from './fake-sync.mjs'"],
        ["from 'firebase/analytics'", "from './fake-firebase-analytics.mjs'"],
    ];
    for (const [from, to] of replacements) {
        assert.ok(source.includes(from), `expected to find ${JSON.stringify(from)} in store.js`);
        source = source.split(from).join(to);
    }
    await writeFile(path.join(tmpDir, 'store.mjs'), source);

    globalThis.localStorage = new FakeLocalStorage();
    globalThis.localStorage.setItem('userSettings', JSON.stringify({ geoTagDetections: true }));

    const idb = await import(path.join(tmpDir, 'fake-idb.mjs'));
    idb.__db.clear();
    idb.__allowAll();
    const sync = await import(path.join(tmpDir, 'fake-sync.mjs'));
    sync.__reset();
    sync.__subs.length = 0;

    const audio = await import(path.join(tmpDir, 'fake-audio-store.mjs'));
    audio.__reclaimCalls.length = 0;
    audio.__deleted.length = 0;

    const mod = await import(`${path.join(tmpDir, 'store.mjs')}?v=${Math.random()}`);
    return { store: mod.default, sync, idb, audio };
}

async function signedInStore() {
    const { store, sync, idb, audio } = await loadStore();
    await store.onSignedIn({ uid: 'u1' });
    sync.__reset();
    return { store, sync, idb, audio };
}

// Drives the handler the store registered for one collection, as a snapshot
// from another device would.
function applyRemote(sync, name, upserts, removals) {
    const sub = sync.__subs.find(s => s.name === name && s.active);
    assert.ok(sub, `no active listener for ${name}`);
    return sub.handlers.applyRemote(upserts, removals);
}

const COBBLESTONE = { lat: 53.3489, lon: -6.2795 };
const NEARBY = { lat: 53.3494, lon: -6.2795 };
const STOCKHOLM = { lat: 59.3293, lon: 18.0686 };

run().catch(e => {
    console.error(e);
    process.exit(1);
});
