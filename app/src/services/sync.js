import {
    doc, collection, setDoc, deleteDoc, writeBatch, onSnapshot, onSnapshotsInSync, disableNetwork, enableNetwork,
} from 'firebase/firestore';
import { firestore as db, renewFirestore } from './firebase.js';
import eventBus from '@/eventBus';

// ---- A broken client -----------------------------------------------------
//
// Once the SDK has hit an internal error, every later call THROWS, there and
// then rather than through its promise. That went straight up through the
// store into the session's own save, which had already succeeded, and told
// the user their session could not be saved (December 2026, iPhone).
//
// So every call goes through attempt(), which only ever rejects, and a broken
// client is replaced by a new one with the same listeners.
const RENEW_INTERVAL_MS = 30_000;
const subscriptions = new Set(); // { attach, detach, resend }
let broken = false;
let renewedAt = -Infinity;

function attempt(call) {
    const note = e => {
        if (!/INTERNAL ASSERTION FAILED/.test((e && e.message) || '')) return;
        broken = true;
        // Not from inside the failed call.
        setTimeout(() => renewIfBroken());
    };
    try {
        const result = Promise.resolve(call());
        result.catch(note);
        return result;
    } catch (e) {
        note(e);
        return Promise.reject(e);
    }
}

// Only in view: hidden is when iOS takes the database away. The regular check
// asks again, also on coming back.
function renewIfBroken(now = Date.now()) {
    if (!broken && subscriptions.size && visible()) {
        // The listeners of a broken client only go quiet, so with nothing
        // being sent, ask.
        attempt(() => onSnapshotsInSync(db, () => {})()).catch(() => {});
    }
    if (!broken || !visible() || now - renewedAt < RENEW_INTERVAL_MS) return false;
    renewedAt = now;
    broken = false;
    console.warn('[folkfriend sync] the Firestore client broke; starting a new one');
    for (const s of subscriptions) s.detach();
    renewFirestore();
    for (const s of subscriptions) s.attach();
    for (const s of subscriptions) if (s.resend) s.resend();
    retryRecords().catch(e => console.warn('[folkfriend sync] could not send again:', e && e.message));
    return true;
}

// onSnapshot, on whichever client is current. `begin` runs at every start.
function listen(ref, onNext, onError, { begin = () => {}, resend = null } = {}) {
    let stop = null;
    const subscription = {
        resend,
        attach() {
            begin();
            attempt(() => {
                stop = onSnapshot(ref(), { includeMetadataChanges: true }, onNext, onError);
            }).catch(e => console.warn('[folkfriend sync] could not listen:', e && e.message));
        },
        detach() {
            try { if (stop) stop(); } catch (e) { /* its client is gone */ }
            stop = null;
        },
    };
    subscriptions.add(subscription);
    subscription.attach();
    return () => {
        subscriptions.delete(subscription);
        subscription.detach();
    };
}

// Canonical map ordering keeps equal-version conflict resolution stable across
// IndexedDB and Firestore, which do not preserve the same object key order.
function canonicalRecord(value) {
    if (Array.isArray(value)) return '[' + value.map(canonicalRecord).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
        .map(k => JSON.stringify(k) + ':' + canonicalRecord(value[k])).join(',') + '}';
    return JSON.stringify(value);
}

// ---- Favourites -------------------------------------------------------------
//
// ONE DOCUMENT PER FAVOURITE, under users/{uid}/favourites/{settingID}
// (November 2026). Favourites used to be one document holding the whole array,
// rewritten wholesale on every star, and that broke in two ways that both end
// with two devices showing different lists:
//
//   • Size. Every item carries its setting's full ABC, its contour and, since
//     3.9.0, a mirrored AI note of up to 1200 characters. A few hundred
//     favourites reach Firestore's 1 MiB document limit, after which EVERY
//     write is rejected — and pushFavourites ended in `.catch(console.error)`,
//     so the rejection was invisible. Each device kept its own edits locally
//     while the account copy sat frozen, and the sign-in light stayed green.
//   • Last writer wins, for the WHOLE LIST. Whichever device pushed last
//     replaced every other device's list, so a star made on one device while
//     the other was offline (or behind on a snapshot) was simply overwritten.
//
// Now each favourite is its own small document, `{ id, updatedAt, item }`, and
// a removal is a TOMBSTONE, `{ id, updatedAt, deleted: true }`, rather than an
// absence — absence cannot be told apart from "not synced yet". Conflicts are
// decided per favourite by `updatedAt`, which the store keeps monotone per
// record, so editing one tune can never cost another.
export const FAVOURITES_COLLECTION = 'favourites';

// ---- Favourites sync status ----------------------------------------------
//
// What Settings shows as "All 312 favourites synced" or "10 favourites not
// synced". A favourite is PENDING from the moment it is pushed until the
// SERVER has confirmed it — either the write's own acknowledgement, or a
// server snapshot (not from cache, no pending local writes) carrying that
// stamp or newer. Offline, a write is queued by the SDK and not acknowledged,
// so it rightly counts as not synced.
//
// Persisted in localStorage, so an app relaunched offline still says how many
// are waiting rather than claiming everything is fine.
const PENDING_KEY = 'favouritesUnsynced';
const favSync = {
    pending: new Map(), // id -> { updatedAt, deleted }
    lastError: null,    // code of the last refused push, until one succeeds
    localError: null,   // a remote change this device could not store
    listenerError: null,
    listening: false,
    serverSeen: false,  // a server snapshot has arrived this session
    confirmedAt: 0,     // last time the server confirmed anything
};

(function loadPending() {
    try {
        const raw = JSON.parse(globalThis.localStorage.getItem(PENDING_KEY) || '[]');
        for (const [id, entry] of raw) favSync.pending.set(String(id), entry);
    } catch (e) { /* nothing persisted, or no localStorage */ }
})();

function emitFavSync() {
    try {
        globalThis.localStorage.setItem(PENDING_KEY, JSON.stringify([...favSync.pending]));
    } catch (e) { /* the in-memory count still works */ }
    eventBus.$emit('favouritesSyncState', getFavouritesSyncState());
}

export function getFavouritesSyncState() {
    return {
        pending: favSync.pending.size,
        pendingRemovals: [...favSync.pending.values()].filter(p => p.deleted).length,
        lastError: favSync.lastError,
        localError: favSync.localError,
        listenerError: favSync.listenerError,
        listening: favSync.listening,
        serverSeen: favSync.serverSeen,
        confirmedAt: favSync.confirmedAt,
    };
}

// The pending entries, for a retry: id -> { updatedAt, deleted }.
export function pendingFavourites() {
    return new Map(favSync.pending);
}

// Confirmed by the server at `updatedAt` or newer: no longer pending.
function confirmFavourite(id, updatedAt) {
    const entry = favSync.pending.get(String(id));
    if (entry && (Number(entry.updatedAt) || 0) <= (Number(updatedAt) || 0)) {
        favSync.pending.delete(String(id));
        return true;
    }
    return false;
}

// A pending entry that no longer describes anything this device can push.
export function forgetPendingFavourite(id) {
    if (favSync.pending.delete(String(id))) emitFavSync();
}

// For tests: start from a clean slate.
export function __resetFavouritesSyncState() {
    favSync.pending.clear();
    Object.assign(favSync, { lastError: null, localError: null, listenerError: null,
        listening: false, serverSeen: false, confirmedAt: 0 });
}

// handlers:
//   applyRemote(docs)        — docs that changed remotely (tombstones included).
//                              Must merge, never replace.
//   seed(remoteByID)         — once, after the first SERVER snapshot has been
//                              applied: push whatever this device has that the
//                              account does not, or has newer.
//   retry()                  — re-push whatever is pending; called when the
//                              browser comes back online.
export function subscribeFavourites(uid, { applyRemote, seed, retry }) {
    const remoteByID = new Map();
    let seeded = false;

    // Serialised: a seed must see the merge of the snapshot that triggered it,
    // and two snapshots must not merge concurrently.
    let chain = Promise.resolve();
    const enqueue = fn => { chain = chain.then(fn).catch(e => console.error('[folkfriend sync] favourites', e)); return chain; };

    favSync.listening = true;
    favSync.listenerError = null;
    favSync.serverSeen = false;
    emitFavSync();
    favSync.listeningSince = Date.now();
    startAutoReconnect();

    // includeMetadataChanges is REQUIRED. With the offline cache warm, the
    // server's answer usually changes no document — it only flips
    // metadata.fromCache — and without this option the SDK never delivers it.
    // The device then never sees a server snapshot: the status reads
    // "Checking…" for ever and seeding never runs.
    const unsubCollection = listen(() => collectionRef(uid, FAVOURITES_COLLECTION), snap => enqueue(async () => {
        const changed = [];
        const fromServer = !(snap.metadata && snap.metadata.fromCache);
        let confirmed = false;
        for (const change of snap.docChanges()) {
            // A hard delete of a document (only ever done by hand, in the
            // console) is ignored: nothing in the app deletes these, and
            // reading it as "remove the favourite" is the one interpretation
            // that can lose data.
            if (change.type === 'removed') continue;
            const data = change.doc.data();
            if (!data || data.id == null) continue;
            remoteByID.set(String(data.id), data);
            changed.push(data);
        }
        // Read from the whole snapshot, not from what changed in it: once the
        // cache already holds our write, the server's answer changes only
        // metadata, and docChanges() leaves that out. After a relaunch nothing
        // else would ever confirm it, and the count stayed for ever.
        if (fromServer && favSync.pending.size) {
            for (const d of snap.docs) {
                // Only the server's own copy confirms anything: a document with
                // pending writes is this device's write echoed back.
                if (!favSync.pending.has(String(d.id)) || (d.metadata && d.metadata.hasPendingWrites)) continue;
                if (confirmFavourite(d.id, (d.data() || {}).updatedAt)) confirmed = true;
            }
        }
        if (fromServer) noteServerContact();
        if (fromServer && (!favSync.serverSeen || confirmed)) {
            favSync.serverSeen = true;
            favSync.confirmedAt = Date.now();
            emitFavSync();
        }
        if (changed.length) {
            try {
                await applyRemote(changed);
                if (favSync.localError) { favSync.localError = null; emitFavSync(); }
            } catch (e) {
                const reason = (e && (e.name || e.message)) || 'unknown error';
                console.error('[folkfriend sync] could not store favourites locally:', e);
                reportSyncProblem('local:favourites', `Could not save favourites on this device (${reason}).`);
                favSync.localError = reason;
                emitFavSync();
                return;
            }
        }
        if (!seeded && !snap.metadata.fromCache) {
            try {
                await seed(remoteByID);
                seeded = true;
            } catch (e) {
                // Retried on the next server snapshot rather than seeding nothing.
                console.error('[folkfriend sync] could not read local favourites to seed', e);
            }
        }
    }), err => {
        console.error('[folkfriend sync] favourites listener failed:', err.code, err.message, err);
        reportSyncProblem('listen:favourites',
            `Favourites sync failed (${err.code || 'unknown'}) — they may be out of date.`);
        favSync.listenerError = err.code || 'unknown';
        favSync.listening = false;
        emitFavSync();
    }, {
        begin() {
            seeded = false;
            favSync.serverSeen = false;
            favSync.listening = true;
        },
        resend: retry,
    });

    const onOnline = () => { if (favSync.pending.size && retry) retry(); };
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', onOnline);

    return () => {
        unsubCollection();
        if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('online', onOnline);
        favSync.listening = false;
        emitFavSync();
        stopAutoReconnectIfIdle();
    };
}

// Writes favourite documents (upserts and tombstones). Failures are REPORTED:
// a rejected write here is the whole bug this layout replaces.
export async function pushFavouriteRecords(uid, docs) {
    const usable = (docs || []).filter(d => d && d.id != null);
    if (!usable.length) return;
    // Pending from now until the server confirms it. A newer stamp replaces
    // an older pending one; an older one never lowers it.
    for (const d of usable) {
        const id = String(d.id);
        const prev = favSync.pending.get(id);
        if (!prev || (Number(d.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
            favSync.pending.set(id, { updatedAt: Number(d.updatedAt) || 0, deleted: Boolean(d.deleted),
                since: (prev && prev.since) || Date.now() });
        }
    }
    emitFavSync();
    for (let i = 0; i < usable.length; i += BATCH_LIMIT) {
        const slice = usable.slice(i, i + BATCH_LIMIT);
        try {
            await attempt(() => {
                const batch = writeBatch(db);
                for (const d of slice) batch.set(recordRef(uid, FAVOURITES_COLLECTION, d.id), toPlain(d));
                return batch.commit();
            });
            for (const d of slice) confirmFavourite(d.id, d.updatedAt);
            favSync.lastError = null;
            favSync.confirmedAt = Date.now();
            noteServerContact();
        } catch (e) {
            console.error('[folkfriend sync] could not push favourites:', e && e.code, e);
            favSync.lastError = (e && e.code) || (e && e.message) || 'unknown';
            reportSyncProblem('push:favourites',
                `Could not sync favourites to your account (${favSync.lastError}). ` +
                'They are safe on this device.');
        }
        emitFavSync();
    }
}

function toPlain(items) {
    return JSON.parse(JSON.stringify(items));
}

// ---- Record-per-document collections -------------------------------------
//
// Places, sightings and live sessions sync as ONE DOCUMENT PER RECORD, not as
// one array document like favourites. Two reasons, and both are hard limits
// rather than preferences:
//
//   • Size. Firestore caps a document at 1 MiB. At their local caps, 5000
//     sightings and 300 sessions (each holding its own tune list) are both
//     around or past that, so the favourites shape would start failing once a
//     user had a year of sessions behind them — silently, and only for the
//     people using the feature most.
//   • Write amplification. A live session saves on every tune change, so an
//     array push would re-upload the user's ENTIRE history every time a tune
//     is recognised — repeatedly, over an evening, on mobile data. One
//     document per record makes that write a few hundred bytes.
//
// It also makes deletion explicit. The favourites document has to encode
// deletion as absence, which is what forced the tombstone machinery around AI
// summaries; here a delete is a deleted document and the listener reports it.
export const SYNCED_COLLECTIONS = ['places', 'sightings', 'liveSessions', 'tuneSets'];


// ---- Sync status of the record collections ------------------------------
//
// Sessions, places, sightings and sets had NO status at all (November 2026),
// and that is how an evening's edits went missing in plain sight: the iPad
// recording the session lost its connection to Firestore, every save after
// that sat in the SDK's offline queue, and the only light in Settings was the
// favourites one — which said "Checking…" in grey and nothing about sessions.
// The iPhone signed in later and showed the list from before the edits, with
// nothing on either device saying why.
//
// Same rule as favourites: a write is PENDING from the moment it is pushed
// until the server confirms it, by the write's own acknowledgement or by a
// server snapshot (not cache, no pending local writes) holding that version
// or newer — or, for a delete, not holding the document at all. Persisted, so
// a relaunch does not claim everything is fine while the queue still waits.
const RECORDS_PENDING_KEY = 'recordsUnsynced';
const recSync = {
    pending: new Map(),        // `${name}/${id}` -> { name, id, updatedAt, deleted }
    lastError: null,           // code of the last refused write, until one succeeds
    listenerErrors: new Map(), // name -> code
    listening: new Set(),      // names with a live listener
    serverSeen: new Set(),     // names that have had a server snapshot this session
    listeningSince: new Map(), // name -> when its listener was attached
    confirmedAt: 0,
};
const recLocal = new Map();    // name -> getLocal, for retry
const recUid = new Map();      // name -> uid of the live listener, for retry

(function loadRecordsPending() {
    try {
        const raw = JSON.parse(globalThis.localStorage.getItem(RECORDS_PENDING_KEY) || '[]');
        for (const [key, entry] of raw) if (entry && entry.name) recSync.pending.set(key, entry);
    } catch (e) { /* nothing persisted, or no localStorage */ }
})();

function emitRecordSync() {
    try {
        globalThis.localStorage.setItem(RECORDS_PENDING_KEY, JSON.stringify([...recSync.pending]));
    } catch (e) { /* the in-memory count still works */ }
    eventBus.$emit('recordsSyncState', getRecordsSyncState());
}

const pendingKey = (name, id) => `${name}/${id}`;

export function getRecordsSyncState() {
    const pendingByCollection = {};
    for (const entry of recSync.pending.values()) {
        pendingByCollection[entry.name] = (pendingByCollection[entry.name] || 0) + 1;
    }
    return {
        pending: recSync.pending.size,
        pendingByCollection,
        lastError: recSync.lastError,
        listenerErrors: Object.fromEntries(recSync.listenerErrors),
        listening: [...recSync.listening],
        serverSeen: [...recSync.serverSeen],
        confirmedAt: recSync.confirmedAt,
    };
}

function markRecordPending(name, id, updatedAt, deleted) {
    const key = pendingKey(name, id);
    const prev = recSync.pending.get(key);
    const stamp = Number(updatedAt) || 0;
    // A newer write replaces an older pending one, and a delete always
    // replaces an upsert (it is the later act); an older one never lowers it.
    if (!prev || deleted || stamp >= (Number(prev.updatedAt) || 0)) {
        // `since` is when this record started waiting, kept across newer
        // writes of it: a record saved every minute is still waiting since
        // the first unacknowledged save.
        const since = (prev && prev.since) || Date.now();
        recSync.pending.set(key, { name, id: String(id), updatedAt: stamp, deleted: Boolean(deleted), since });
    }
}

// Confirmed at `updatedAt` or newer (an upsert), or confirmed gone (a delete).
function confirmRecord(name, id, { updatedAt = 0, deleted = false } = {}) {
    const key = pendingKey(name, id);
    const entry = recSync.pending.get(key);
    if (!entry || entry.deleted !== deleted) return false;
    if (!deleted && (Number(entry.updatedAt) || 0) > (Number(updatedAt) || 0)) return false;
    recSync.pending.delete(key);
    return true;
}

// For tests: start from a clean slate.
export function __resetRecordsSyncState() {
    recSync.pending.clear();
    recSync.listenerErrors.clear();
    recSync.listening.clear();
    recSync.serverSeen.clear();
    recSync.listeningSince.clear();
    recLocal.clear();
    recUid.clear();
    Object.assign(recSync, { lastError: null, confirmedAt: 0 });
}

// ---- Reconnecting by itself ---------------------------------------------
//
// Reconnect fixes a stalled connection, but only if someone notices the status
// line — and the place this matters is a pub, mid-session, on poor signal.
// So the app reconnects on its own, under rules chosen so that a poor or
// absent network costs nothing and is never made worse:
//
//   • Only while WAITING on the account: writes not yet confirmed, or a
//     listener the server has not answered since it was attached. A quiet
//     connection with nothing outstanding is healthy, however long it has
//     been silent — snapshots only arrive when something changes.
//   • Only after STALL_MS with no word from the server, then backing off
//     (doubling to MAX_BACKOFF_MS: 1, 2, 4, then every 5 minutes), reset the
//     moment the server answers. A slow network gets one restart every few
//     minutes at most, never a storm.
//   • Never while offline (nothing to reconnect to) or hidden (iOS suspends
//     the page; the foreground return is checked instead).
//   • Fire and forget. Nothing anywhere waits for it, and capture, saving and
//     everything the app shows run from this device's own storage regardless.
const STALL_MS = 60_000;
// Five minutes at most between attempts. A restart only reopens the
// connection, so it is cheap even on bad signal, and waiting longer on a
// connection that has silently died is the failure this exists to prevent.
const MAX_BACKOFF_MS = 5 * 60_000;
const CHECK_INTERVAL_MS = 30_000;
const autoSync = {
    timer: null,
    startedAt: 0,      // first listener attached this session
    lastServerAt: 0,   // last acknowledgement or server snapshot
    lastAttemptAt: 0,
    backoffMs: STALL_MS,
    attempts: 0,
};

function noteServerContact(now = Date.now()) {
    autoSync.lastServerAt = now;
    autoSync.backoffMs = STALL_MS;
}

// When the app started waiting on the account, or null if it is not.
function waitingSince() {
    const times = [];
    for (const entry of recSync.pending.values()) times.push(Number(entry.since) || autoSync.startedAt);
    for (const entry of favSync.pending.values()) times.push(Number(entry.since) || autoSync.startedAt);
    for (const name of recSync.listening) {
        if (!recSync.serverSeen.has(name)) times.push(recSync.listeningSince.get(name) || autoSync.startedAt);
    }
    if (favSync.listening && !favSync.serverSeen) times.push(favSync.listeningSince || autoSync.startedAt);
    return times.length ? Math.min(...times) : null;
}

function online() {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function visible() {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

// One look, at `now`. Returns whether it reconnected. Exported for tests.
export function checkAutoReconnect(now = Date.now()) {
    if (renewIfBroken(now)) return true;
    if (!online() || !visible()) return false;
    const since = waitingSince();
    if (since == null) return false;
    // Measured from the latest of: when the wait began, when the listeners
    // were attached (a fresh launch is not a stall), the last word from the
    // server, and the last attempt.
    const quietSince = Math.max(since, autoSync.startedAt, autoSync.lastServerAt, autoSync.lastAttemptAt);
    if (now - quietSince < autoSync.backoffMs) return false;
    autoSync.lastAttemptAt = now;
    autoSync.backoffMs = Math.min(autoSync.backoffMs * 2, MAX_BACKOFF_MS);
    autoSync.attempts++;
    console.info(`[folkfriend sync] no word from the account for ${Math.round((now - quietSince) / 1000)} s; reconnecting`);
    reconnectSync().catch(e => console.warn('[folkfriend sync] automatic reconnect failed:', e && e.message));
    return true;
}

const onWake = () => checkAutoReconnect();

function startAutoReconnect() {
    if (!autoSync.startedAt) autoSync.startedAt = Date.now();
    if (autoSync.timer || typeof setInterval === 'undefined') return;
    autoSync.timer = setInterval(onWake, CHECK_INTERVAL_MS);
    // Never what keeps a process (a test runner) alive.
    if (autoSync.timer && autoSync.timer.unref) autoSync.timer.unref();
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('online', onWake);
    if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onWake);
}

function stopAutoReconnectIfIdle() {
    if (recSync.listening.size || favSync.listening) return;
    if (autoSync.timer) clearInterval(autoSync.timer);
    autoSync.timer = null;
    if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('online', onWake);
    if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onWake);
    Object.assign(autoSync, { startedAt: 0, lastServerAt: 0, lastAttemptAt: 0, backoffMs: STALL_MS });
}

export function getAutoReconnectState() {
    return { ...autoSync, timer: undefined };
}

// For tests.
export function __resetAutoReconnect() {
    if (autoSync.timer) clearInterval(autoSync.timer);
    Object.assign(autoSync, { timer: null, startedAt: 0, lastServerAt: 0, lastAttemptAt: 0, backoffMs: STALL_MS, attempts: 0 });
}

// Restarts the connection to Firestore without signing out. A stalled stream
// — a long background on iOS, a network change behind a captive portal — is
// what "sign out and sign in again" was really fixing, and it costs the user
// nothing to do here. The SDK re-sends its queued writes on reconnect, and
// whatever the queue does not hold (a write the server REFUSED) is pushed
// again from this device's own copy.
export async function reconnectSync() {
    try {
        await attempt(() => disableNetwork(db));
    } finally {
        await attempt(() => enableNetwork(db));
    }
    await retryRecords();
}

// Re-pushes every pending record from what this device holds NOW. A pending
// delete goes up as a delete. A pending upsert whose record is gone here is
// forgotten only when the local read clearly worked (returned something), so
// a failed lenient read cannot quietly clear the count.
export async function retryRecords() {
    const byName = new Map();
    for (const entry of recSync.pending.values()) {
        if (!byName.has(entry.name)) byName.set(entry.name, []);
        byName.get(entry.name).push(entry);
    }
    for (const [name, entries] of byName) {
        const uid = recUid.get(name);
        const getLocal = recLocal.get(name);
        if (!uid || !getLocal) continue;
        const deletes = entries.filter(e => e.deleted).map(e => e.id);
        // Not awaited, here or below: a write resolves only when the server
        // acknowledges it, and on a poor connection that is minutes — the
        // Reconnect button would spin for all of them. The writes are queued
        // by the SDK the moment they are made; the status line follows them.
        if (deletes.length) deleteRecords(uid, name, deletes);
        const upserts = entries.filter(e => !e.deleted);
        if (!upserts.length) continue;
        let local;
        try { local = await getLocal(); } catch (e) { continue; }
        const byID = new Map((local || []).filter(r => r && r.id != null).map(r => [String(r.id), r]));
        const records = [];
        for (const e of upserts) {
            const record = byID.get(e.id);
            if (record) records.push(record);
            else if (byID.size) recSync.pending.delete(pendingKey(name, e.id));
        }
        if (records.length) pushRecords(uid, name, records);
    }
    emitRecordSync();
}

// Firestore rejects a batch over 500 operations.
const BATCH_LIMIT = 400;

// One report per collection per minute. A rules rejection or a lost connection
// fails EVERY record, and seeding can be thousands of them — without this the
// first sign of trouble is a stampede of identical snackbars that buries the
// one message worth reading.
const REPORT_INTERVAL_MS = 60_000;
const lastReported = new Map();

function reportSyncProblem(key, message) {
    const now = Date.now();
    // Being put right already. The status line keeps count meanwhile.
    if (broken || now - renewedAt < RENEW_INTERVAL_MS) return;
    if (now - (lastReported.get(key) || 0) < REPORT_INTERVAL_MS) return;
    lastReported.set(key, now);
    eventBus.$emit('syncError', message);
}

function collectionRef(uid, name) {
    return collection(db, 'users', uid, name);
}

function recordRef(uid, name, id) {
    return doc(db, 'users', uid, name, String(id));
}

// Subscribes to one collection.
//
// `applyRemote(upserts, removals)` receives what actually changed, so a local
// store only has to merge deltas rather than diff whole arrays. `getLocal()`
// is called once, on the first snapshot that came from the server, to find
// records this device has that Firestore does not.
//
// Seeding is a UNION, deliberately, and this is the property the whole design
// rests on: these are append-only observation logs, and a record missing from
// one side is always "not yet synced", never "deleted". Replacing local with
// remote — what the favourites document does — would throw away every session
// recorded before the user signed in, on a device that was working perfectly.
//
// The seed waits for a SERVER snapshot (`fromCache` false). The local cache
// answers first when persistence is on, and seeding from it would push
// everything the cache happens to be missing straight back up.
export function subscribeCollection(uid, name, { applyRemote, getLocal, versioned = false }) {
    let seeded = false;
    recSync.listening.add(name);
    recSync.listenerErrors.delete(name);
    recSync.serverSeen.delete(name);
    recLocal.set(name, getLocal);
    recUid.set(name, uid);
    recSync.listeningSince.set(name, Date.now());
    emitRecordSync();
    startAutoReconnect();

    // includeMetadataChanges: see subscribeFavourites — without it a warm
    // cache means the server snapshot is never delivered and the seed never runs.
    let chain = Promise.resolve();
    let active = true;
    const unsubscribe = listen(() => collectionRef(uid, name), snap => {
        return chain = chain.then(async () => {
            if (!active) return;
            const upserts = [];
            const removals = [];
            for (const change of snap.docChanges()) {
                if (change.type === 'removed') { removals.push(change.doc.id); continue; }
                // Our own write coming back before the server has it. It was
                // stored on this device before it was pushed, so merging it
                // would only read and rewrite the whole collection again — on
                // the main thread, at every save of a running session.
                if (change.doc.metadata && change.doc.metadata.hasPendingWrites) continue;
                upserts.push(change.doc.data());
            }
            if (!snap.metadata.fromCache) confirmFromServerSnapshot(name, snap);

            if (upserts.length || removals.length) {
                // The store's writes are strict now, so a failed merge rejects
                // rather than quietly writing an empty collection. Inside an
                // onSnapshot callback that would otherwise surface only as an
                // unhandled rejection.
                try {
                    await applyRemote(upserts, removals);
                } catch (e) {
                    // NOT a sync failure: the data arrived, and writing it to this
                    // device's own IndexedDB is what failed — quota, or a browser
                    // blocking storage. Saying "sync error" sends anyone debugging
                    // it to the network and the security rules, which is the wrong
                    // half of the system entirely.
                    const reason = (e && (e.name || e.message)) || 'unknown error';
                    console.error(`[folkfriend sync] could not store ${name} locally:`, e);
                    reportSyncProblem(`local:${name}`,
                        `Could not save ${name} on this device (${reason}).`);
                    return;
                }
            }

            // The first server snapshot is compared in full. After that only
            // what the server changed can have become older than our copy, and
            // the acknowledgement of our own write changes nothing: comparing
            // every session each time cost over a second per save on a slow
            // tablet, during which it could not collect sound.
            const reseed = seeded && versioned && upserts.length > 0;
            if ((!seeded || reseed) && !snap.metadata.fromCache) {
                seeded = true;
                const changed = reseed ? new Set(upserts.map(r => String(r && r.id))) : null;
                const local = (await getLocal() || []).filter(r => r && r.id && (!changed || changed.has(String(r.id))));
                const docs = changed ? snap.docs.filter(d => changed.has(d.id)) : snap.docs;
                const remoteIDs = new Set(docs.map(d => d.id));
                const remote = new Map(docs.map(d => [d.id, d.data()]));
                // Versioned: push what the account lacks OR holds older. A
                // missing stamp counts as 0 here and in the store's merge
                // (remoteWins), so the two always pick the same winner.
                const stamp = x => Number(x && x.updatedAt) || 0;
                const missing = local.filter(r => (versioned
                    ? !remote.has(String(r.id)) || stamp(r) > stamp(remote.get(String(r.id))) ||
                        (stamp(r) === stamp(remote.get(String(r.id))) && canonicalRecord(r) > canonicalRecord(remote.get(String(r.id))))
                    : !remoteIDs.has(String(r.id))));
                // Not awaited: this runs inside the chain that applies every
                // later snapshot, and a write's promise waits for the SERVER.
                // On a poor connection that held back changes arriving from the
                // other device behind an upload that had not been acknowledged.
                if (missing.length) pushRecords(uid, name, missing);
            }
        }).catch(e => reportSyncProblem(`merge:${name}`, `Could not sync ${name}: ${e.message}`));
    }, err => {
        console.error(`[folkfriend sync] ${name} listener failed:`, err.code, err.message, err);
        reportSyncProblem(`listen:${name}`,
            `Could not read ${name} from your account (${err.code || 'unknown'}).`);
        recSync.listenerErrors.set(name, err.code || 'unknown');
        recSync.listening.delete(name);
        emitRecordSync();
    }, {
        begin() {
            seeded = false;
            recSync.serverSeen.delete(name);
            recSync.listening.add(name);
        },
    });
    return () => {
        active = false;
        unsubscribe();
        recSync.listening.delete(name);
        recSync.serverSeen.delete(name);
        recLocal.delete(name);
        recUid.delete(name);
        recSync.listeningSince.delete(name);
        emitRecordSync();
        stopAutoReconnectIfIdle();
    };
}

// A server snapshot holds the whole collection as the account has it, so it
// settles every pending write of that collection, including ones persisted
// from before a relaunch whose acknowledgement this page never saw. A
// document still carrying this device's pending writes is our own echo and
// confirms nothing.
function confirmFromServerSnapshot(name, snap) {
    noteServerContact();
    const firstServer = !recSync.serverSeen.has(name);
    recSync.serverSeen.add(name);
    const docs = new Map(snap.docs.map(d => [String(d.id), d]));
    let confirmed = false;
    for (const entry of [...recSync.pending.values()]) {
        if (entry.name !== name) continue;
        const d = docs.get(entry.id);
        if (entry.deleted) {
            if (!d) confirmed = confirmRecord(name, entry.id, { deleted: true }) || confirmed;
            continue;
        }
        if (!d || (d.metadata && d.metadata.hasPendingWrites)) continue;
        const data = d.data() || {};
        confirmed = confirmRecord(name, entry.id, { updatedAt: data.updatedAt }) || confirmed;
    }
    if (firstServer || confirmed) {
        recSync.confirmedAt = Date.now();
        emitRecordSync();
    }
}

export function pushRecord(uid, name, record) {
    if (!record || record.id == null) return Promise.resolve();
    markRecordPending(name, record.id, record.updatedAt, false);
    emitRecordSync();
    return attempt(() => setDoc(recordRef(uid, name, record.id), toPlain(record))).then(() => {
        confirmRecord(name, record.id, { updatedAt: record.updatedAt });
        recSync.lastError = null;
        noteServerContact();
        recSync.confirmedAt = Date.now();
        emitRecordSync();
    }, e => {
        recSync.lastError = (e && e.code) || (e && e.message) || 'unknown';
        emitRecordSync();
        // A rejected write here is usually the security rules refusing the
        // document's shape, which is otherwise completely silent: the local
        // copy saved fine and every view reads that, so the app looks perfect
        // while nothing reaches the account.
        console.error(`[folkfriend sync] could not push ${name}/${record.id}:`, e && e.code, e);
        reportSyncProblem(`push:${name}`,
            `Could not sync ${name} to your account (${(e && e.code) || 'unknown'}).`);
    });
}

export async function pushRecords(uid, name, records) {
    const usable = (records || []).filter(r => r && r.id != null);
    for (const record of usable) markRecordPending(name, record.id, record.updatedAt, false);
    if (usable.length) emitRecordSync();
    for (let i = 0; i < usable.length; i += BATCH_LIMIT) {
        const slice = usable.slice(i, i + BATCH_LIMIT);
        await attempt(() => {
            const batch = writeBatch(db);
            for (const record of slice) batch.set(recordRef(uid, name, record.id), toPlain(record));
            return batch.commit();
        }).then(() => {
            for (const record of slice) confirmRecord(name, record.id, { updatedAt: record.updatedAt });
            recSync.lastError = null;
            noteServerContact();
            recSync.confirmedAt = Date.now();
        }, e => {
            console.error(`[folkfriend sync] could not push a batch of ${name}:`, e && e.code, e);
            recSync.lastError = (e && e.code) || (e && e.message) || 'unknown';
            reportSyncProblem(`push:${name}`,
                `Could not sync ${name} to your account (${(e && e.code) || 'unknown'}).`);
        });
        emitRecordSync();
    }
}

// Deletes are tracked and reported like every other write. They used to end
// in `.catch(console.error)`, so a refused delete left the record on every
// other device with nothing on screen to say so.
export function deleteRecord(uid, name, id) {
    if (id == null) return Promise.resolve();
    markRecordPending(name, id, 0, true);
    emitRecordSync();
    return attempt(() => deleteDoc(recordRef(uid, name, id))).then(() => {
        confirmRecord(name, id, { deleted: true });
        recSync.lastError = null;
        noteServerContact();
        recSync.confirmedAt = Date.now();
        emitRecordSync();
    }, e => {
        console.error(`[folkfriend sync] could not delete ${name}/${id}:`, e && e.code, e);
        recSync.lastError = (e && e.code) || (e && e.message) || 'unknown';
        reportSyncProblem(`push:${name}`,
            `Could not sync a deletion to your account (${recSync.lastError}).`);
        emitRecordSync();
    });
}

export async function deleteRecords(uid, name, ids) {
    const usable = (ids || []).filter(id => id != null);
    for (const id of usable) markRecordPending(name, id, 0, true);
    if (usable.length) emitRecordSync();
    for (let i = 0; i < usable.length; i += BATCH_LIMIT) {
        const slice = usable.slice(i, i + BATCH_LIMIT);
        await attempt(() => {
            const batch = writeBatch(db);
            for (const id of slice) batch.delete(recordRef(uid, name, id));
            return batch.commit();
        }).then(() => {
            for (const id of slice) confirmRecord(name, id, { deleted: true });
            recSync.lastError = null;
            noteServerContact();
            recSync.confirmedAt = Date.now();
        }, e => {
            console.error(`[folkfriend sync] could not delete a batch of ${name}:`, e && e.code, e);
            recSync.lastError = (e && e.code) || (e && e.message) || 'unknown';
            reportSyncProblem(`push:${name}`,
                `Could not sync a deletion to your account (${recSync.lastError}).`);
        });
        emitRecordSync();
    }
}
