/* https://vuejs.org/v2/guide/state-management.html#Simple-State-Management-from-Scratch */
// Vuex is overkill for out needs. Use a very simple global object store for
//  very basic state management.
import eventBus from '@/eventBus.js';
import {get, set} from 'idb-keyval';
import {FavouriteItem} from '@/js/schema';
import {estimateCostUsd, generateNoteForTune, resolveModel as resolveAiModel, DEFAULT_MODEL as DEFAULT_AI_MODEL} from './aiSummary.js';
import {matchPlace, sightingsToAdopt, isValidFix, DEFAULT_PLACE_RADIUS_M} from '@/js/places.mjs';
import {deleteSessionAudio, reclaimAudioForMissingSessions} from './sessionAudioStore.js';
import { GoogleAuthProvider, signInWithPopup, browserPopupRedirectResolver, signOut as firebaseSignOut } from 'firebase/auth';
import {
    subscribeFavourites, pushFavouriteRecords, pendingFavourites, forgetPendingFavourite, getFavouritesSyncState,
    subscribeCollection, pushRecord, pushRecords, deleteRecord, deleteRecords,
} from './sync.js';
import {
    logEvent
} from 'firebase/analytics';

// Canonical map ordering keeps equal-version conflict resolution stable across
// IndexedDB and Firestore, which do not preserve the same object key order.
function canonicalRecord(value) {
    if (Array.isArray(value)) return '[' + value.map(canonicalRecord).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
        .map(k => JSON.stringify(k) + ':' + canonicalRecord(value[k])).join(',') + '}';
    return JSON.stringify(value);
}

// Settings that no longer exist. Dropped from saved settings on load and from
// imported backups, so a removed feature leaves nothing behind in localStorage
// or in the next exported backup. `useMlTranscriber`: the ML transcriber,
// removed in 1.6.0.
const RETIRED_USER_SETTINGS = ['useMlTranscriber'];
function dropRetiredSettings(userSettings) {
    for (const key of RETIRED_USER_SETTINGS) delete userSettings[key];
}

// TODO load from local storage or similar
const USER_SETTING_DEFAULTS = {
    advancedMode: false,
    // 'light' | 'dim' | 'dark' (js/theme.mjs). Applied in main.js before the
    // first paint, and live from Settings.
    colorTheme: 'light',
    preferFileUpload: false,
    showAbcText: false,
    // Show a very similar version of the tune that has chords, when the matched
    // one has none (js/chordVersion.mjs).
    preferChords: false,
    // The tune database that wins a near tie in a search, or '' for none
    // (js/biasResults.mjs).
    preferredDataset: '',
    microphoneChoice: null,
    recordingTimeLimitSecs: 10,
    autoGainControl: false, // let the OS auto-boost quiet mic input at capture
    autoUpdateTuneData: true, // check for a newer tune index on startup
    aiSummariesEnabled: false, // show the (i) tune-background button; needs an API key
    aiSummaryModel: DEFAULT_AI_MODEL, // which Claude model writes the background note
    // Semitones the WRITTEN score is shifted for a transposing instrument. Score
    // only; global because it describes the player, not the tune.
    instrumentShift: 0,
    geoTagDetections: false, // record where each tune was heard; needs location permission
    // Follow view: keep the line being played centred (js/scorePosition.mjs).
    // Off by default — it moves the page on its own, and its estimate of the
    // position is unmeasured against real sessions.
    liveAutoCenter: false,
    // Session plan: how long a planned tune must be heard before it is
    // crossed off (js/sessionPlan.mjs). A few seconds of a tune is a phrase
    // someone tried, or the detector settling, not the tune being played.
    planMinPlayedSeconds: 45,
    // Keep the audio of a live session so it can be listened back to and
    // exported. Off by default and deliberately so: three hours of a pub
    // records the conversations of everyone in it, and it is the largest thing
    // this app will ever put in storage. Neither is something to opt someone
    // into. See sessionAudioStore.js.
    recordSessionAudio: false,
    // For the whole recording. The iOS app records two channels.
    sessionAudioBitrateKbps: process.env.VUE_APP_IOS === 'true' ? 128 : 64,
    // Record two channels rather than one.
    //
    // Off by default, and the default is the load-bearing half of this: asking
    // for ONE channel is what makes a mono recording a genuinely mono file.
    // Left unconstrained, a device that reports two input channels hands both
    // to the encoder — and when only the first carries sound (which is the
    // normal shape of a phone's "stereo" input) the result is a stereo file
    // that plays out of one speaker. See audioConstraints() in mic.js.
    //
    // Stereo is worth having when the device really does capture two channels,
    // but it costs: the same bitrate is split between two channels, so 64 kbps
    // stereo sounds worse than 64 kbps mono.
    sessionAudioStereo: false,
    // Keep only the audio around tunes, deleting the breaks between sets as
    // the evening goes. Off by default: what it deletes is gone, and its
    // judgement of "a tune was playing" rests on the detector, which can miss
    // a tune it does not know. See js/audioKeep.mjs.
    sessionAudioTunesOnly: false,
    // Which tune databases are downloaded, stored offline and searched.
    //
    // A FRESH install gets thesession only. folkwiki's detections are still
    // unreliable enough that having it on out of the box makes the app look
    // worse than it is to someone trying it for the first time; it is one tap
    // away in Settings → Offline Tune Database, exactly as before.
    //
    // This default must never reach a user who was already searching folkwiki
    // — see LEGACY_TUNE_DATASETS.
    tuneDatasets: ['thesession'],
};

// What someone was searching BEFORE this setting existed: the app fetched both
// files unconditionally. An install that has saved settings but no
// `tuneDatasets` key is exactly that user, and narrowing what they can find
// without asking is a regression, not a default change — they would search for
// a Swedish tune they have found before, get nothing, and have no way to tell
// why. So they keep both, and the new default applies only to installs that
// have never saved anything.
//
// Also used for a backup restored from before the setting existed, for the
// same reason.
const LEGACY_TUNE_DATASETS = ['thesession', 'folkwiki'];

// The datasets the app OFFERS by default — the ones it can fetch for you.
//
// Norbeck is deliberately absent: it is built but not published (his terms
// forbid making the ABC files available for download), so offering a checkbox
// for it would be offering something that cannot be fetched. It reaches the
// app through Settings → "Add a database" instead, and appears in the list
// once it is stored, under the name in DATASET_LABELS.
//
// This is NOT the list of ids the app understands — an imported dataset can
// have any id. See sanitiseDatasets and datasetForTuneID.
export const KNOWN_DATASETS = ['thesession', 'folkwiki'];

// Which selection a settings object implies, before sanitising.
//
// `stored` is what was actually on disk (or in a backup), NOT the object already
// merged over the defaults — the whole question is whether the key was there.
// Present (even as an empty array) means the user has answered; absent from an
// otherwise-populated object means they predate the question and were searching
// both. A completely absent settings object is a fresh install and takes
// `fallback`, which is the current default.
function _datasetsFor(stored, fallback) {
    if (!stored || typeof stored !== 'object') return fallback;
    if (stored.tuneDatasets !== undefined) return stored.tuneDatasets;
    return [...LEGACY_TUNE_DATASETS];
}

// Substitute the default ONLY when the key is absent or is not an array.
//
// An explicit empty array is an honest "I deselected everything" and must be
// honoured — quietly replacing it with the default would override the user on
// every launch, and they would have no way to tell why.
function sanitiseDatasets(value) {
    if (!Array.isArray(value)) {
        return [...USER_SETTING_DEFAULTS.tuneDatasets];
    }
    // Any non-empty string id is kept, not just the ones this build knows.
    // Filtering to KNOWN_DATASETS meant a dataset added to the published
    // manifest after this release could be selected but would be dropped from
    // the saved preferences on the next launch — so it silently un-selected
    // itself. An id the manifest does not offer simply fails to install and is
    // dropped from the effective selection there instead.
    return [...new Set(value.filter(
        id => typeof id === 'string' && id !== ''))];
}

// The Anthropic API key lives under its own localStorage key, NOT in
// userSettings. exportUserData() serialises userSettings wholesale into a
// downloadable backup that users share; a key placed there would leak into that
// file. Kept out of both export and import for the same reason.
const API_KEY_STORAGE_KEY = 'anthropicApiKey';

// Running total of what the AI summary feature has cost, so the number in
// Settings is measured rather than guessed. localStorage, not IndexedDB: it is
// tiny, non-critical, and read synchronously when the panel renders.
const AI_USAGE_STORAGE_KEY = 'aiSummaryUsage';

// When this device last cleared its saved notes, so a stale inbound snapshot
// cannot resurrect them. Local-only and never synced — see
// _getAiSummariesClearedAt for why the synced tombstone is not enough.
const AI_CLEARED_AT_STORAGE_KEY = 'aiSummariesClearedAt';

// One record per tuneID: { text, model, generatedAt, sourceUrl }. Kept in its
// own IndexedDB key rather than only on favourites so that summaries survive
// un-favouriting and are available for tunes the user never starred.
const KEY_AI_SUMMARIES = 'aiTuneSummaries';

// Favourites are pushed to Firestore as one document containing the whole
// array, so summary text mirrored onto them is the field most able to bloat it.
const AI_SUMMARY_MAX_CHARS = 1200;

// Where tunes have been heard. An append-only log, NOT a field on history or
// favourites, for two reasons:
//
//  - The same tune is legitimately heard in many places, and that is the whole
//    point of the feature. addToHistory() deliberately removes the previous
//    entry for a tune (see its dedup loop), so a location there would only ever
//    answer "where did I last hear this" — and starring happens on the sofa
//    days later, where the location is not merely absent but wrong.
//  - It is its own key rather than a field on the favourites document, which
//    is what lets it sync as one document per record. These are also a log of
//    the user's physical movements, which is a materially different class of
//    data from a list of tune IDs — it was deliberately never synced at first
//    for that reason, and now syncs to the signed-in user's own account
//    because the log is worth little on the one device that recorded it. See
//    _subscribeRecordCollections.
const KEY_SIGHTINGS = 'tuneSightings';

// Named locations, matched to sightings by proximity rather than by any
// geocoding service. See src/js/places.mjs for why.
const KEY_PLACES = 'places';

// Sightings are the data that cannot be recovered after the fact — an evening
// that was not logged is gone — so the cap is far higher than history's 100.
// At roughly 30 tunes an evening this is several years of playing.
const MAX_SIGHTINGS = 5000;

// Guards against one detection being logged twice by two capture paths (the
// live loop and a result-row tap for the same tune), and against double taps.
// Deliberately short: within one session the semantic rule is "the recognised
// tune changed", which lives in liveAnalysis.js, and a genuine A-B-A set must
// still record two sightings of A.
const SIGHTING_DEDUP_MS = 60 * 1000;

// Saved live-listening sessions ("Past Sessions"). Recorded unconditionally —
// unlike tuneSightings, this is NOT gated by geoTagDetections; that setting
// only controls whether lat/lon get attached to the record (see
// liveAnalysis.js _recordSighting / _sessionFix). Kept as its own key rather
// than folded into tuneSightings because the shapes are different: sightings
// are one flat row per hearing, a live session is one record per evening
// holding an ORDERED tune list with durations.
const KEY_LIVE_SESSIONS = 'liveSessions';

// Sessions are retained until explicitly deleted. Unlike transient search
// history, the user's session log must not disappear when a count is reached.

// Enough state to resume the one unfinished session across a reload: the raw
// window matches clustering needs to keep producing the same list, plus the
// options they were recorded with.
//
// Deliberately NOT part of the session record and NOT synced. It is several
// times the size of the record, it is meaningless to another device (which
// cannot continue this device's capture), and it is scratch state — the
// session itself is already safely in 'liveSessions'.
const KEY_OPEN_LIVE_SESSION = 'openLiveSession';
// Its window matches, where they are saved apart (the iOS app).
const KEY_OPEN_LIVE_MATCHES = 'openLiveMatches';

// A version stamp on every session write, and the ONE field that says which of
// two devices' copies of a session is newer.
//
// Firestore carries the record itself between devices, but it arbitrates at the
// document level and hands nothing down to a reader deciding whether the copy
// in front of it is ahead of or behind another. Dropbox needs exactly that:
// without it, its backup compared the two copies whole and read any difference
// as somebody else having changed the cloud copy — and two devices' copies
// differ as a matter of course (`lastActiveAt` is stamped on every save, the
// name and place label are re-derived per device, a Firestore round trip
// reorders the fields), so a device that received a session over Firebase could
// never back it up, permanently.
//
// Taken as one past the previous value when the clock does not already exceed
// it, so it is monotone PER RECORD whatever a device's clock says. Wall clock
// alone would let a device running slow write a stamp below the copy it just
// derived from, and that device could then never replace it.
const nextUpdatedAt = previous => Math.max(Date.now(), (Number(previous) || 0) + 1);

// Whether an incoming synced record should replace the local copy: newer
// `updatedAt`, or the same stamp and the larger canonical form. sync.js's
// versioned seed pushes on exactly the converse, so the two never disagree.
function remoteWins(remote, local) {
    const r = Number(remote.updatedAt) || 0;
    const l = Number(local.updatedAt) || 0;
    if (r !== l) return r > l;
    return canonicalRecord(remote) > canonicalRecord(local);
}

// ---- Tunes removed from a session on another device ----------------------
//
// A session's tune list is REBUILT, on the device capturing it, from that
// device's own window matches on every save — so a tune removed on another
// device came straight back at the next save, with a newer stamp that won
// everywhere (November 2026). Comparing lists cannot fix that: a copy edited
// on one device lacks the tunes the other has heard since, and reading those
// as removals would delete real tunes.
//
// So a removal is a record of its own, `removedTunes: [{ tuneId, startSeconds,
// endSeconds }]`, kept on the session for good. It is a union across devices
// (never lost by a merge, whichever copy wins), and every save drops the tunes
// it names: same tune, overlapping the removed span. A tune heard again LATER
// in the evening does not overlap and is kept.
//
// The same match is inlined in liveAnalysis.js (_removedByTombstone), whose
// test harnesses load it with a fixed import list. Keep the two in step.
export function tuneMatchesRemoval(tune, removal) {
    if (!tune || !removal || tune.tuneId == null || String(tune.tuneId) !== String(removal.tuneId)) return false;
    const start = Number(tune.startSeconds) || 0;
    const end = Number.isFinite(Number(tune.endSeconds)) ? Number(tune.endSeconds) : start;
    return start <= Number(removal.endSeconds) && end >= Number(removal.startSeconds);
}

const removalKey = r => `${r.tuneId}@${r.startSeconds}-${r.endSeconds}`;

function unionRemovals(...lists) {
    const byKey = new Map();
    for (const list of lists) {
        for (const r of Array.isArray(list) ? list : []) {
            if (r && r.tuneId != null && Number.isFinite(Number(r.startSeconds))) byKey.set(removalKey(r), r);
        }
    }
    return [...byKey.values()];
}

// The record with every removal from both copies applied. `changed` says
// whether that differs from `record` as it was.
function withRemovals(record, ...others) {
    const removedTunes = unionRemovals(record.removedTunes, ...others.map(o => o && o.removedTunes));
    const tunes = (record.tunes || []).filter(t => !removedTunes.some(r => tuneMatchesRemoval(t, r)));
    const changed = removedTunes.length !== unionRemovals(record.removedTunes).length ||
        tunes.length !== (record.tunes || []).length;
    if (!removedTunes.length && !('removedTunes' in record)) return { record, changed: false };
    return { record: { ...record, tunes, removedTunes }, changed };
}

// A synced value is untrusted: another device, an older build or a hand-edited
// backup may have written anything. Anything not an integer in range is 0.
export const MAX_TRANSPOSE = 12;
export function clampTranspose(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return 0;
    return Math.max(-MAX_TRANSPOSE, Math.min(MAX_TRANSPOSE, n));
}

class Store {
    constructor() {
        this.state = {
            // Single source of truth for tune-index availability, mirrored from
            // the worker's state machine by backend._onIndexStatus:
            //   'loading' | 'downloading' | 'ready' | 'unavailable'
            // It always reaches a terminal state, so no view ever has to guess
            // with a timeout.
            indexStatus: 'loading',
            indexStatusDetail: {},
            // { loaded: [ids], missing: [ids], errors: {id: message},
            //   migrationPending: bool } — populated by backend._onIndexStatus.
            indexDatasets: { loaded: [], missing: [], errors: {}, migrationPending: false },
            // { received, total } while downloading, else null.
            indexDownloadProgress: null,
            // Convenience mirrors of indexStatus, kept for existing views.
            indexLoaded: false,
            tuneIndexError: false,
            lastResults: [],
            lastContour: '',
            lastTimer: null,
            backendVersion: 'not loaded',
            tuneIndexVersion: null,
            tuneIndexDate: null,
            sessionAnalysis: null,
            // Raw PCM of the most recent manual recording, retained so the
            // Results view can export it as a WAV test clip. Cleared lazily.
            lastRecordedPcm: null,
            lastRecordedSampleRate: null,
        };

        this.searchStates = {
            READY: 'ready',
            RECORDING: 'recording',
            WORKING: 'working',
            LISTENING: 'listening',
        };

        // Spread over the defaults rather than `stored || DEFAULTS`. With the
        // old `||`, any user who had ever saved settings read every
        // newly-added key as undefined, because their stored blob simply did
        // not contain it — which is why so many call sites coalesce with
        // `|| false`. Merging means a new default actually reaches existing
        // installs.
        const storedSettings = JSON.parse(localStorage.getItem('userSettings'));
        this.userSettings = {
            ...USER_SETTING_DEFAULTS,
            ...(storedSettings || {}),
        };
        dropRetiredSettings(this.userSettings);
        this.userSettings.tuneDatasets = sanitiseDatasets(
            _datasetsFor(storedSettings, this.userSettings.tuneDatasets));
        // A retired model ID becomes its replacement, so Settings shows what is
        // actually used rather than an option that no longer exists.
        this.userSettings.aiSummaryModel = resolveAiModel(this.userSettings.aiSummaryModel);
        this.searchState = this.searchStates.READY;

        this._favouriteIDs = null;
        this._favouriteTuneIDs = null;
        this._settingTagsCache = null;  // Map<settingID string, string[]>
        this._tuneTagsCache = null;     // Map<tuneID string, string[]> — union across all settings
        this._favouriteTempoCache = null; // Map<settingID string, number|null>
        this._favouriteTransposeCache = null; // Map<settingID string, semitones>
        this._aiSummariesCache = null;    // object, tuneID string -> summary record
        this.analytics = null;
        this.analyticsLoaded = new Promise(resolve => {
            this.setAnalyticsLoaded = resolve;
        });
        this.currentUser = null;
        this.auth = null;
        this._unsubscribeSync = null;
        this._unsubscribeRecordSync = null;
    }

    // The datasets the user wants searched. Always an array of known ids.
    selectedDatasets() {
        return sanitiseDatasets(this.userSettings.tuneDatasets);
    }

    // Lenient write: logs and continues. Right for the many callers whose data
    // can be regenerated or re-fetched, and who have no way to report a failure
    // to the user anyway.
    async _dbSet(key, value) {
        try {
            await set(key, value);
        } catch (e) {
            console.error(`IndexedDB write error (${key})`, e);
        }
    }

    // Strict write: rethrows.
    //
    // A live session lives in memory until it is written, so swallowing the
    // failure here means the UI is told the save succeeded, "Finish session"
    // discards the only copy, and the evening is gone — the exact outcome the
    // save-error handling exists to prevent. Quota is the realistic cause and
    // it is not rare on a phone holding a 40 MB tune index.
    async _dbSetStrict(key, value) {
        await set(key, value);
    }

    async updateUserSettings(userSettings) {
        // Fill in any key the incoming object lacks. This matters on the import
        // path: a backup written by an older version has no entry for a setting
        // added since, and without this every consumer would read undefined.
        // Mutated in place rather than merged into a copy, because several views
        // hold a reference to this object and rely on it staying the same one.
        const incomingDatasets = _datasetsFor(userSettings, undefined);
        for (const [key, value] of Object.entries(USER_SETTING_DEFAULTS)) {
            if (userSettings[key] === undefined) userSettings[key] = value;
        }
        dropRetiredSettings(userSettings);
        userSettings.tuneDatasets = sanitiseDatasets(
            incomingDatasets === undefined ? userSettings.tuneDatasets : incomingDatasets);
        userSettings.aiSummaryModel = resolveAiModel(userSettings.aiSummaryModel);

        // Usable immediately and synchronously by the entire application.
        this.userSettings = userSettings;
        eventBus.$emit('userSettingsChanged');

        // Save for later so that when we reload the settings page / restart
        //  app, the settings are maintained.
        localStorage.setItem('userSettings', JSON.stringify(userSettings));
    }

    async getHistoryItems() {
        try {
            return await get('historyItems') || [];
        } catch (e) {
            console.error('IndexedDB read error (historyItems)', e);
            return [];
        }
    }

    // For DISPLAY only. A failed read answers [], which is right for rendering
    // a list and wrong as the input to a write — anything that changes the
    // favourites goes through _updateFavourites, which reads strictly.
    async getFavourites() {
        try {
            const stored = await get('favouriteItems') || [];
            return (await this._normaliseFavourites(stored)).items;
        } catch (e) {
            console.error('IndexedDB read error (favouriteItems)', e);
            return [];
        }
    }

    // Rejects on a failed read. For anything that sends the list somewhere —
    // sync pushes it over the Firestore document, so [] there is a deletion.
    async getFavouritesStrict() {
        return (await this._normaliseFavourites(await get('favouriteItems') || [])).items;
    }

    // Brings a stored favourites array up to the current shape: converts the
    // old folderId model to tags, and drops items with an invalid settingID
    // (stored by a previous bug). In memory only; `changed` says whether the
    // stored copy should be rewritten.
    async _normaliseFavourites(stored) {
        let items = stored;
        let migratedFolders = false;
        if (items.some(item => item && item.folderId !== undefined)) {
            const folders = await get('favouriteFolders') || [];
            const folderNameById = new Map(folders.map(f => [f.id, f.name]));
            items = items.map(item => {
                if (item.folderId !== undefined) {
                    const tag = item.folderId ? folderNameById.get(item.folderId) : null;
                    const tags = tag ? [tag] : [];
                    const { folderId: _removed, ...rest } = item;
                    return { ...rest, tags };
                }
                return item;
            });
            migratedFolders = true;
        }
        const valid = items.filter(f => f && f.result && this._isValidSettingID(f.result.settingID));
        const dropped = valid.length !== items.length;
        return { items: valid, changed: migratedFolders || dropped, migratedFolders };
    }

    // Every change to the favourites goes through here.
    //
    // Two things the callers used to get wrong, each of which loses favourites:
    //
    //  - The read was LENIENT. getFavourites() answers a failed read with [],
    //    and a caller adding one star to that wrote a one-item list over the
    //    user's whole collection — then pushed it to Firestore, which replaces
    //    the document wholesale, so every other device adopted the loss.
    //    _withRecords reads strictly: a failed read rejects and nothing is
    //    written or pushed.
    //  - Nothing was SERIALISED. Two quick stars both read the same array and
    //    the second write discarded the first.
    //
    // `mutate(items)` either changes `items` in place and returns true, returns
    // a replacement array, or returns a falsy value for "nothing to change".
    // Resolves to whether the mutation changed anything.
    async _updateFavourites(mutate) {
        let changed = false;
        await this._withRecords('favouriteItems', async stored => {
            const normalised = await this._normaliseFavourites(stored);
            // Taken BEFORE mutate, which edits the items in place.
            const before = this._favouriteSnapshot(normalised.items);
            const outcome = await mutate(normalised.items);
            changed = Boolean(outcome);
            if (!changed && !normalised.changed) return null;
            const records = Array.isArray(outcome) ? outcome : normalised.items;
            const docs = this._stampFavouriteChanges(before, records);
            // Invalidated inside the chain, before the write: a cache load is
            // itself a link in this chain (_loadFavouriteIDs), so one queued
            // behind this write cannot run until it has committed and will
            // read the new list.
            this._invalidateFavouriteCache();
            await this._dbSetStrict('favouriteItems', records);
            if (normalised.migratedFolders) await this._dbSet('favouriteFolders', []);
            // PUSHED INSIDE THE CHAIN, so pushes leave in the order the writes
            // committed. Only the favourites that actually changed are sent,
            // each as its own document with its own stamp — see sync.js for why
            // the whole-list document had to go. Not awaited: offline, a write
            // does not resolve until the server acknowledges, and the chain
            // must not wait on the network.
            if (this.currentUser && docs.length) pushFavouriteRecords(this.currentUser.uid, docs);
            return null;
        });
        return changed;
    }

    // ---- Favourites sync (one document per favourite) -----------------------
    //
    // Every favourite carries `updatedAt`, a per-record version that is bumped
    // whenever its content changes on this device and decides, per favourite,
    // which device's copy wins. A removal is pushed as a tombstone carrying the
    // next stamp, so a deletion can beat an older copy and lose to a newer one
    // (re-starring after an unstar). See sync.js.

    _favouriteID(item) {
        return String(item && item.result && item.result.settingID);
    }

    // Content without the stamp, for change detection.
    _favouriteBody(item) {
        // eslint-disable-next-line no-unused-vars
        const { updatedAt, ...rest } = item || {};
        return JSON.stringify(rest);
    }

    _favouriteSnapshot(items) {
        const map = new Map();
        for (const item of items || []) {
            map.set(this._favouriteID(item), { body: this._favouriteBody(item), updatedAt: Number(item.updatedAt) || 0 });
        }
        return map;
    }

    // Stamps every favourite that is new or changed since `before` (in place)
    // and returns the documents to push: upserts, plus a tombstone for every
    // favourite that is gone.
    _stampFavouriteChanges(before, records) {
        const docs = [];
        const present = new Set();
        for (const item of records || []) {
            const id = this._favouriteID(item);
            present.add(id);
            const prev = before.get(id);
            if (prev && prev.body === this._favouriteBody(item)) continue;
            item.updatedAt = nextUpdatedAt(Math.max(prev ? prev.updatedAt : 0, Number(item.updatedAt) || 0));
            docs.push({ id, updatedAt: item.updatedAt, item });
        }
        for (const [id, prev] of before) {
            if (!present.has(id)) docs.push({ id, updatedAt: nextUpdatedAt(prev.updatedAt), deleted: true });
        }
        return docs;
    }

    // Remote favourite documents changed. MERGED per favourite, never a
    // replacement of the list: a favourite this device has and the snapshot
    // does not mention is left exactly as it is.
    async _applyRemoteFavourites(docs) {
        const incoming = docs.filter(d => d && !d.deleted && d.item).map(d => d.item);
        // Harvest first, as before: the local cache is the durable copy.
        await this._harvestAiSummaries(incoming);
        let changedAny = false;
        await this._withRecords('favouriteItems', async stored => {
            const { items } = await this._normaliseFavourites(stored);
            const byID = new Map(items.map(f => [this._favouriteID(f), f]));
            let changed = false;
            for (const d of docs) {
                const id = String(d.id);
                const stamp = Number(d.updatedAt) || 0;
                const local = byID.get(id);
                const localStamp = local ? Number(local.updatedAt) || 0 : 0;
                if (d.deleted) {
                    if (local && localStamp <= stamp) { byID.delete(id); changed = true; }
                    continue;
                }
                if (!d.item || !d.item.result || !this._isValidSettingID(d.item.result.settingID)) continue;
                if (local && localStamp > stamp) continue; // ours is newer; already pushed or seeded
                const adopted = { ...JSON.parse(JSON.stringify(d.item)), updatedAt: stamp };
                if (local && this._favouriteBody(local) === this._favouriteBody(adopted)) {
                    if (localStamp !== stamp) { local.updatedAt = stamp; changed = true; }
                    continue;
                }
                byID.set(id, adopted);
                changed = true;
            }
            const merged = [...byID.values()].sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
            // Put back any AI note the sender did not know about, and push
            // that repair out, exactly as the whole-list sync did.
            const beforeRepair = this._favouriteSnapshot(merged);
            const restored = await this._reapplyAiSummaries(merged);
            const repairs = restored ? this._stampFavouriteChanges(beforeRepair, merged) : [];
            if (!changed && !repairs.length) return null;
            this._invalidateFavouriteCache();
            await this._dbSetStrict('favouriteItems', merged);
            changedAny = true;
            if (repairs.length && this.currentUser) pushFavouriteRecords(this.currentUser.uid, repairs);
            return null;
        });
        if (changedAny) eventBus.$emit('syncComplete');
    }

    // After the first server snapshot: push every favourite the account does
    // not have, or has an older copy of. A UNION, like the record logs —
    // favourites made before signing in, or while a push was being refused,
    // are exactly what this exists to carry up.
    async _seedFavourites(remoteByID) {
        await this._withRecords('favouriteItems', async stored => {
            const { items } = await this._normaliseFavourites(stored);
            const docs = [];
            for (const item of items) {
                const id = this._favouriteID(item);
                const remote = remoteByID.get(id);
                const stamp = Number(item.updatedAt) || 0;
                if (!remote || stamp > (Number(remote.updatedAt) || 0)) docs.push({ id, updatedAt: stamp, item });
            }
            if (docs.length && this.currentUser) pushFavouriteRecords(this.currentUser.uid, docs);
            return null;
        });
    }

    // For Settings: how many favourites the account has not confirmed, and why.
    getFavouritesSyncState() {
        return getFavouritesSyncState();
    }

    // Pushes every pending favourite again, from what this device holds NOW:
    // a pending favourite still here goes up as it currently is, a pending
    // unstar goes up as its tombstone. Read strictly — a failed read must not
    // turn into a list of tombstones.
    async retryFavouritesSync() {
        if (!this.currentUser) return 0;
        const pending = pendingFavourites();
        if (!pending.size) return 0;
        const items = await this.getFavouritesStrict();
        const byID = new Map(items.map(f => [this._favouriteID(f), f]));
        const docs = [];
        for (const [id, entry] of pending) {
            const item = byID.get(id);
            if (item) docs.push({ id, updatedAt: Number(item.updatedAt) || 0, item });
            else if (entry.deleted) docs.push({ id, updatedAt: entry.updatedAt, deleted: true });
            // Pending as a star but gone here with no unstar to push: nothing
            // true can be sent, and a count that can never clear is worse
            // than useless.
            else forgetPendingFavourite(id);
        }
        // Not awaited: a write waits for the SERVER, and on poor signal the
        // Retry button would spin for minutes. The status line follows it.
        pushFavouriteRecords(this.currentUser.uid, docs);
        return docs.length;
    }

    async addTagToFavourite(settingID, tag) {
        settingID = String(settingID);
        tag = tag.trim();
        if (!tag) return;
        await this._updateFavourites(items => {
            const item = items.find(f => String(f.result.settingID) === settingID);
            if (!item) return false;
            if (!item.tags) item.tags = [];
            if (item.tags.includes(tag)) return false;
            item.tags.push(tag);
            return true;
        });
    }

    async getAllTags() {
        await this._loadFavouriteIDs();
        const all = new Set();
        for (const tags of this._settingTagsCache.values()) tags.forEach(t => all.add(t));
        return [...all].sort();
    }

    async removeTagFromFavourite(settingID, tag) {
        settingID = String(settingID);
        await this._updateFavourites(items => {
            const item = items.find(f => String(f.result.settingID) === settingID);
            if (!item || !item.tags || !item.tags.includes(tag)) return false;
            item.tags = item.tags.filter(t => t !== tag);
            return true;
        });
    }

    async renameTag(oldName, newName) {
        newName = newName.trim();
        if (!newName || oldName === newName) return;
        await this._updateFavourites(items => {
            let changed = false;
            items.forEach(item => {
                if (item.tags && item.tags.includes(oldName)) {
                    item.tags = item.tags.map(t => (t === oldName ? newName : t));
                    changed = true;
                }
            });
            return changed;
        });
    }

    async deleteTag(name) {
        await this._updateFavourites(items => {
            let changed = false;
            items.forEach(item => {
                if (item.tags && item.tags.includes(name)) {
                    item.tags = item.tags.filter(t => t !== name);
                    changed = true;
                }
            });
            return changed;
        });
    }

    _isValidSettingID(settingID) {
        const s = String(settingID);
        return settingID != null && s !== 'undefined' && s !== 'null' && s !== '';
    }

    async _loadFavouriteIDs() {
        if (this._favouriteIDs === null) {
            // Read as a link in the write chain, so a load can never land
            // between a write committing and _updateFavourites invalidating
            // the cache, and cache a list that predates the write.
            let items;
            try {
                items = await this._withRecords('favouriteItems', async stored => {
                    const { items: normalised, changed } = await this._normaliseFavourites(stored);
                    // Persist the clean-up. Lenient on purpose: the read
                    // succeeded, so this cannot write over anything unread, and
                    // failing to tidy must not stop the stars from showing.
                    if (changed) await this._dbSet('favouriteItems', normalised);
                    return { value: normalised };
                });
            } catch (e) {
                console.error('IndexedDB read error (favouriteItems)', e);
                items = [];
            }
            this._favouriteIDs = new Set(items.map(f => String(f.result.settingID)));
            this._favouriteTuneIDs = new Set(
                items.filter(f => f.result.setting && f.result.setting.tune_id)
                     .map(f => String(f.result.setting.tune_id))
            );
            this._settingTagsCache = new Map(items.map(f => [String(f.result.settingID), f.tags || []]));
            this._favouriteTempoCache = new Map(items.map(f => [String(f.result.settingID), f.tempo ?? null]));
            this._favouriteTransposeCache = new Map(items.map(f => [String(f.result.settingID), clampTranspose(f.transpose)]));
            this._tuneTagsCache = new Map();
            items.forEach(f => {
                if (f.result.setting && f.result.setting.tune_id) {
                    const tid = String(f.result.setting.tune_id);
                    const existing = this._tuneTagsCache.get(tid) || [];
                    (f.tags || []).forEach(t => { if (!existing.includes(t)) existing.push(t); });
                    this._tuneTagsCache.set(tid, existing);
                }
            });
        }
        return this._favouriteIDs;
    }

    async _loadFavouriteTuneIDs() {
        await this._loadFavouriteIDs(); // ensures _favouriteTuneIDs is also populated
        return this._favouriteTuneIDs;
    }

    _invalidateFavouriteCache() {
        this._favouriteIDs = null;
        this._favouriteTuneIDs = null;
        this._settingTagsCache = null;
        this._tuneTagsCache = null;
        this._favouriteTempoCache = null;
        this._favouriteTransposeCache = null;
    }

    async addFavourite(result) {
        if (!this._isValidSettingID(result.settingID)) {
            console.warn('addFavourite: invalid settingID, ignoring', result.settingID);
            return;
        }
        result = { ...result, settingID: String(result.settingID) };
        // Decided against the list as read inside the chain, not the cached
        // ID set, which can predate a write still in flight.
        const added = await this._updateFavourites(items => {
            if (items.some(f => String(f.result.settingID) === result.settingID)) return false;
            items.unshift(new FavouriteItem(result));
            return true;
        });
        if (added) this._autoGenerateNote(result);
    }

    // Starring a tune writes its background note, when AI notes are on and a key
    // is set. Fire-and-forget and silent on failure: the star has already
    // succeeded, and the (i) button remains for a manual attempt. Only reached
    // from addFavourite, not from a synced snapshot, so a second device receiving
    // the favourite does not spend again; the note itself arrives with it.
    _autoGenerateNote(result) {
        const tuneID = result && result.setting && result.setting.tune_id;
        if (!tuneID || !this.userSettings.aiSummariesEnabled || !this.hasApiKey()) return;
        const key = String(tuneID);
        this._autoNotesInFlight = this._autoNotesInFlight || new Set();
        if (this._autoNotesInFlight.has(key)) return;
        this._autoNotesInFlight.add(key);
        (async () => {
            try {
                if (await this.getAiSummary(key)) return;
                const { status, record } = await generateNoteForTune({
                    tuneID: key,
                    displayName: result.displayName || '',
                    sourceUrl: result.setting.source_url || '',
                    model: resolveAiModel(this.userSettings.aiSummaryModel || DEFAULT_AI_MODEL),
                    apiKey: this.getApiKey(),
                });
                if (status !== 'ok') return;
                this.recordAiUsage(record.usage, record.model);
                await this.setAiSummary(key, record);
            } catch (e) {
                console.warn('automatic tune note failed', e && e.message);
            } finally {
                this._autoNotesInFlight.delete(key);
            }
        })();
    }

    async removeFavourite(settingID) {
        settingID = String(settingID);
        await this._updateFavourites(items => {
            const kept = items.filter(f => String(f.result.settingID) !== settingID);
            return kept.length !== items.length && kept;
        });
    }

    async isFavourite(settingID) {
        if (!this._isValidSettingID(settingID)) return false;
        const ids = await this._loadFavouriteIDs();
        return ids.has(String(settingID));
    }

    async isTuneFavourite(tuneID) {
        if (!tuneID) return false;
        const ids = await this._loadFavouriteTuneIDs();
        return ids.has(String(tuneID));
    }

    async getTagsForSetting(settingID) {
        if (!this._isValidSettingID(settingID)) return [];
        if (this._settingTagsCache === null) await this._loadFavouriteIDs();
        return this._settingTagsCache.get(String(settingID)) || [];
    }

    async getTagsForTune(tuneID) {
        if (!tuneID) return [];
        if (this._tuneTagsCache === null) await this._loadFavouriteIDs();
        return this._tuneTagsCache.get(String(tuneID)) || [];
    }

    async getFavouriteTempo(settingID) {
        if (!this._isValidSettingID(settingID)) return null;
        if (this._favouriteTempoCache === null) await this._loadFavouriteIDs();
        return this._favouriteTempoCache.get(String(settingID)) ?? null;
    }

    // The user's own name for a favourite ("what we call it"). Stored on the
    // favourite like `tempo`, so it syncs per favourite with no rules change;
    // the database name stays in result.displayName as the alternative. An
    // empty name removes it.
    async setFavouriteCustomName(settingID, name) {
        settingID = String(settingID);
        const value = String(name || '').trim().slice(0, 200);
        await this._updateFavourites(items => {
            const item = items.find(f => String(f.result.settingID) === settingID);
            if (!item) return false;
            if ((item.customName || '') === value) return false;
            if (value) item.customName = value;
            else delete item.customName;
            return true;
        });
    }

    async setFavouriteTempo(settingID, tempoPercent) {
        settingID = String(settingID);
        await this._updateFavourites(items => {
            const item = items.find(f => String(f.result.settingID) === settingID);
            if (!item) return false; // not a favourite — nothing to save
            item.tempo = tempoPercent;
            return true;
        });
    }

    // Semitones the score is shown and played transposed, -12..12. Stored on
    // the favourite exactly like `tempo`, so it rides the favourites document
    // to the user's other devices with no sync changes. Absent means 0.
    async getFavouriteTranspose(settingID) {
        if (!this._isValidSettingID(settingID)) return 0;
        if (this._favouriteTransposeCache === null) await this._loadFavouriteIDs();
        return clampTranspose(this._favouriteTransposeCache.get(String(settingID)));
    }

    async setFavouriteTranspose(settingID, semitones) {
        settingID = String(settingID);
        const value = clampTranspose(semitones);
        await this._updateFavourites(items => {
            const item = items.find(f => String(f.result.settingID) === settingID);
            if (!item) return false; // not a favourite — nothing to save
            item.transpose = value;
            return true;
        });
    }

    // ---- Anthropic API key -------------------------------------------------
    // Deliberately not part of userSettings; see API_KEY_STORAGE_KEY above.

    getApiKey() {
        try {
            return localStorage.getItem(API_KEY_STORAGE_KEY) || '';
        } catch (e) {
            return '';
        }
    }

    hasApiKey() {
        return this.getApiKey().length > 0;
    }

    setApiKey(key) {
        const trimmed = (key || '').trim();
        if (!trimmed) {
            this.clearApiKey();
            return;
        }
        localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
    }

    clearApiKey() {
        localStorage.removeItem(API_KEY_STORAGE_KEY);
    }

    // ---- AI summary spend tracking -----------------------------------------

    getAiUsage() {
        let stored = null;
        try {
            stored = JSON.parse(localStorage.getItem(AI_USAGE_STORAGE_KEY));
        } catch (e) {
            stored = null;
        }
        return {
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            ...(stored && typeof stored === 'object' ? stored : {}),
        };
    }

    // Called once per successful generation. The cost is an estimate at list
    // prices — see estimateCostUsd — but a measured token count beats an
    // unknowable one.
    recordAiUsage(usage, model) {
        const total = this.getAiUsage();
        total.calls += 1;
        total.inputTokens += Number(usage && usage.input_tokens) || 0;
        total.outputTokens += Number(usage && usage.output_tokens) || 0;
        total.costUsd += estimateCostUsd(usage, model);
        localStorage.setItem(AI_USAGE_STORAGE_KEY, JSON.stringify(total));
        return total;
    }

    resetAiUsage() {
        localStorage.removeItem(AI_USAGE_STORAGE_KEY);
    }

    // ---- AI summary cache --------------------------------------------------

    // When this device last cleared its notes. Deliberately **not** synced: it
    // is this device's own defence against being told to un-delete, and it is
    // read on every inbound snapshot.
    //
    // The synced `FavouriteItem.aiSummaryDeletedAt` tombstone tells *other*
    // devices about the deletion, but it cannot protect this one. Favourites
    // sync is whole-document last-writer-wins, arbitrated by a document-level
    // `Date.now()`: a device that has not yet processed the clear can touch an
    // unrelated favourite and push its whole array, still carrying the note and
    // no tombstone, and that write is legitimately newer at the document level.
    // Reconciliation only ever sees the incoming array, so the tombstone this
    // device wrote is simply not in the conversation. The watermark is.
    //
    // A single timestamp rather than a per-tune tombstone map, because "Clear
    // saved notes" is inherently clear-*all* — and because per-tune markers
    // cannot cover the case where the other device holds a note this one never
    // had: there would be no local tombstone to consult for that tune, and the
    // stale write carries none either.
    _getAiSummariesClearedAt() {
        return Number(localStorage.getItem(AI_CLEARED_AT_STORAGE_KEY) || 0) || 0;
    }

    async _loadAiSummaries() {
        if (this._aiSummariesCache === null) {
            let stored;
            try {
                stored = await get(KEY_AI_SUMMARIES);
            } catch (e) {
                console.error(`IndexedDB read error (${KEY_AI_SUMMARIES})`, e);
                stored = null;
            }
            this._aiSummariesCache = (stored && typeof stored === 'object') ? stored : {};
        }
        return this._aiSummariesCache;
    }

    async getAiSummary(tuneID) {
        if (!tuneID) return null;
        const summaries = await this._loadAiSummaries();
        return summaries[String(tuneID)] || null;
    }

    async countAiSummaries() {
        const summaries = await this._loadAiSummaries();
        return Object.keys(summaries).length;
    }

    async setAiSummary(tuneID, record) {
        if (!tuneID || !record || !record.text) return;
        tuneID = String(tuneID);

        const stored = {
            text: String(record.text).slice(0, AI_SUMMARY_MAX_CHARS),
            model: record.model || null,
            generatedAt: record.generatedAt || Date.now(),
            sourceUrl: record.sourceUrl || '',
        };

        const summaries = await this._loadAiSummaries();
        summaries[tuneID] = stored;
        await this._dbSet(KEY_AI_SUMMARIES, summaries);

        // Mirror onto any favourited setting of this tune. That is the only
        // channel that syncs — sync.js knows about the favourites document and
        // nothing else — so a summary generated on the phone reaches the laptop
        // for tunes the user cares enough to have starred.
        //
        // A failure here is logged, not thrown: the note is already in the
        // durable cache above, and only its synced copy is missing.
        try {
            await this._updateFavourites(items => {
                let touched = false;
                for (const item of items) {
                    const itemTuneID = item.result && item.result.setting && item.result.setting.tune_id;
                    if (itemTuneID != null && String(itemTuneID) === tuneID) {
                        item.aiSummary = stored;
                        // Regenerating after a clear must win. The tombstone is only
                        // meaningful against an older summary, and this one is newer by
                        // construction, so drop it rather than leave a stale marker for
                        // the comparison in _harvestAiSummaries to reason about.
                        delete item.aiSummaryDeletedAt;
                        touched = true;
                    }
                }
                return touched;
            });
        } catch (e) {
            console.error('Could not mirror the note onto favourites', e);
        }
    }

    async clearAiSummaries() {
        this._aiSummariesCache = {};
        await this._dbSet(KEY_AI_SUMMARIES, {});

        // Strip the mirrors too, otherwise the next inbound snapshot (or the
        // next harvest) would quietly restore everything the user just cleared.
        //
        // Stripping alone is not enough, because absence is ambiguous: a
        // favourite with no `aiSummary` is exactly what a device that never
        // generated one looks like, and _reapplyAiSummaries is *supposed* to
        // restore those from its durable cache. Without a tombstone, a second
        // device would read this deletion as ignorance, put its own copy back
        // and push it — undoing the clear the confirm dialog promised would
        // reach the user's synced favourites. So record *when* the deletion
        // happened and let the timestamps decide.
        //
        // The marker goes on every favourite, not only the ones that currently
        // carry a mirror: another device may hold a note this one has never
        // seen, and "clear all" has to reach that too.
        const deletedAt = Date.now();
        localStorage.setItem(AI_CLEARED_AT_STORAGE_KEY, String(deletedAt));

        await this._updateFavourites(items => {
            for (const item of items) {
                delete item.aiSummary;
                item.aiSummaryDeletedAt = deletedAt;
            }
            return items.length > 0;
        });
    }

    // Adopt the newest clear-all this snapshot tells us about, and return the
    // effective watermark for reconciling it.
    //
    // Deletion protection has to be **transitive**. Without this, a device that
    // merely *hears* about a clear deletes its copy and is then defenceless: it
    // has no cached note left to compare against and no watermark of its own, so
    // a third device that never saw the clear resurrects the note there. Only
    // the device where the user pressed Clear was protected.
    //
    // Adopted before reconciling rather than during it, so a tombstone and a
    // stale note arriving in the *same* snapshot are judged against the clear
    // too — the ordering of items in the array must not decide the outcome.
    //
    // ⚠️ This promotes a per-favourite marker into a global watermark, which is
    // only sound because `aiSummaryDeletedAt` is written in exactly two places
    // and both mean clear-*all*: clearAiSummaries, and the re-stamp in
    // _reapplyAiSummaries (which derives from this same watermark). **A per-tune
    // delete must not reuse this field** — it would read as "clear everything
    // older than this" and take out unrelated notes.
    _adoptIncomingClear(items) {
        let incomingClear = 0;
        for (const item of items) {
            const deletedAt = (item && item.aiSummaryDeletedAt) || 0;
            if (deletedAt > incomingClear) incomingClear = deletedAt;
        }

        const local = this._getAiSummariesClearedAt();
        if (incomingClear > local) {
            localStorage.setItem(AI_CLEARED_AT_STORAGE_KEY, String(incomingClear));
            return incomingClear;
        }
        return local;
    }

    // An inbound Firestore snapshot replaces the whole favourites array, so any
    // summary a remote device does not know about would be destroyed. Harvest
    // incoming summaries into the local cache, and keep the newer of the two
    // where both sides have one — the local cache, not the synced document, is
    // the durable copy.
    async _harvestAiSummaries(items) {
        if (!Array.isArray(items) || !items.length) return;
        const summaries = await this._loadAiSummaries();
        const clearedAt = this._adoptIncomingClear(items);
        let changed = false;

        for (const item of items) {
            const incoming = item && item.aiSummary;
            const tuneID = item && item.result && item.result.setting && item.result.setting.tune_id;
            if (tuneID == null) continue;

            const key = String(tuneID);
            const existing = summaries[key];
            const deletedAt = (item && item.aiSummaryDeletedAt) || 0;

            if (!incoming || !incoming.text) {
                // A tombstone is a deliberate deletion on another device, which
                // is a different thing from a device that simply never had the
                // note. Honour it, but only against a copy older than it — a
                // note regenerated since the clear must not be undone by the
                // old marker.
                //
                // Equality deletes, matching _reapplyAiSummaries below. A clear
                // and a generate in the same millisecond is unresolvable either
                // way; what matters is that the two functions agree, or the pair
                // could delete here and restore there on the same snapshot.
                if (deletedAt && existing && deletedAt >= (existing.generatedAt || 0)) {
                    delete summaries[key];
                    changed = true;
                }
                continue;
            }

            // A note this device deleted must not come back just because another
            // device still had it. `!existing` below cannot tell "never had it"
            // from "deleted it", so the watermark is the only thing standing
            // between a clear and a stale device undoing it.
            //
            // This is wall-clock across devices, so a badly skewed clock can
            // still slip a note through. Every other conflict decision in
            // favourites sync has the same exposure, and losing this one costs a
            // resurrected note rather than a lost one.
            if (clearedAt && (incoming.generatedAt || 0) <= clearedAt) continue;

            if (!existing || (incoming.generatedAt || 0) > (existing.generatedAt || 0)) {
                summaries[key] = incoming;
                changed = true;
            }
        }

        if (changed) await this._dbSet(KEY_AI_SUMMARIES, summaries);
    }

    // Re-apply locally cached summaries onto a favourites array that arrived
    // without them, so the next outbound push carries them rather than
    // propagating the deletion.
    async _reapplyAiSummaries(items) {
        if (!Array.isArray(items) || !items.length) return false;
        const summaries = await this._loadAiSummaries();
        const clearedAt = this._getAiSummariesClearedAt();
        let changed = false;

        for (const item of items) {
            const tuneID = item && item.result && item.result.setting && item.result.setting.tune_id;
            if (tuneID == null) continue;
            const cached = summaries[String(tuneID)];

            // Re-state a deletion the sending device had not heard about yet.
            // Without this the two devices trade the note back and forth: it
            // strips nothing, so the next push carries the note straight back
            // out, and the device that actually knows it was deleted never says
            // so. Stamping the tombstone is what ends the loop.
            if (clearedAt && item.aiSummary && (item.aiSummary.generatedAt || 0) <= clearedAt) {
                delete item.aiSummary;
                item.aiSummaryDeletedAt = Math.max(item.aiSummaryDeletedAt || 0, clearedAt);
                changed = true;
                continue;
            }

            if (!cached) continue;
            // Never re-apply over a deletion that is newer than what we hold —
            // that is the case this device is being *told* about, not one it
            // knows better than.
            const deletedAt = item.aiSummaryDeletedAt || 0;
            if (deletedAt >= (cached.generatedAt || 0)) continue;
            const current = item.aiSummary;
            if (!current || (cached.generatedAt || 0) > (current.generatedAt || 0)) {
                item.aiSummary = cached;
                changed = true;
            }
        }

        return changed;
    }

    async clearHistory() {
        await this._dbSet('historyItems', []);
    }

    // Strict read through the write chain: a failed read used to be treated as
    // an empty history and the new entry written over the whole of it. Callers
    // fire and forget, so a failure is logged here and the history left as it
    // was.
    async addToHistory(tuneHistoryItem) {
        try {
            await this._withRecords('historyItems', historyItems => {
                if (tuneHistoryItem.result.setting && tuneHistoryItem.result.setting.tune_id) {
                    let newTuneID = tuneHistoryItem.result.setting.tune_id;
                    for (let [i, oldHistoryItem] of historyItems.entries()) {
                        if (oldHistoryItem.result.setting && oldHistoryItem.result.setting.tune_id === newTuneID) {
                            historyItems.splice(i, 1);
                            break;
                        }
                    }
                }

                historyItems.unshift(tuneHistoryItem);
                return { write: true, records: historyItems.slice(0, 100) };
            });
        } catch (e) {
            console.error('Could not add to history', e);
        }
    }

    // ---- Tune sightings (where a tune was heard) ---------------------------

    async getSightings() {
        try {
            return await get(KEY_SIGHTINGS) || [];
        } catch (e) {
            console.error(`IndexedDB read error (${KEY_SIGHTINGS})`, e);
            return [];
        }
    }

    async getPlaces() {
        try {
            return await get(KEY_PLACES) || [];
        } catch (e) {
            console.error(`IndexedDB read error (${KEY_PLACES})`, e);
            return [];
        }
    }

    // Records that `tuneID` was heard, optionally at `fix`. Returns the stored
    // sighting, or null if it was suppressed as a duplicate.
    //
    // A sighting is recorded even with no fix at all. Location is the bonus;
    // "I heard this tune on the 3rd of March" is still worth keeping, and
    // making the log conditional on a successful fix would mean an evening
    // indoors with no signal vanishes entirely.
    async addSighting({
        tuneID, settingID = null, displayName = '',
        fix = null, source = 'live', timestamp = null,
        // Set by the manual path, which names a place directly rather than
        // deriving one from coordinates: the user is recording "we played this
        // at the Cobblestone last Tuesday" from their sofa, where a fix would be
        // both unavailable and wrong.
        placeID = null,
    } = {}) {
        if (tuneID == null || tuneID === '') return null;

        // Places are only READ here, so the lenient getter is fine: a failed
        // read records the sighting unplaced rather than losing it.
        const places = await this.getPlaces();
        const at = timestamp || Date.now();

        const explicitPlace = placeID ? places.find(p => p.id === placeID) || null : null;
        // An explicit placeID that names nothing is a caller bug, not a reason
        // to silently record an unplaced sighting the user cannot see.
        if (placeID && !explicitPlace) return null;

        // Resolved before the duplicate check, not after: a manual add made
        // with a fix ("here now") still lands at whichever named place contains
        // that fix, and must be compared against sightings at THAT place rather
        // than against the unplaced bucket.
        const place = explicitPlace || (isValidFix(fix) ? matchPlace(fix, places) : null);

        // The duplicate checks and the write share one strict, serialised read
        // of the log: two sightings landing together must both survive, and a
        // failed read must not become an empty log with one entry written over it.
        const outcome = await this._withRecords(KEY_SIGHTINGS, sightings => {
            if (source === 'manual') {
                // Deliberate acts are not deduplicated by time — the whole point is
                // that the user is adding something the detector missed, possibly
                // long after the fact. They ARE deduplicated by (tune, place): the
                // UI says "this tune was heard here", which is a fact that is either
                // true or not, so recording it twice adds nothing. The existing
                // record is returned so the caller still sees success.
                const already = sightings.find(s =>
                    String(s.tuneID) === String(tuneID) &&
                    (s.placeID || null) === (place ? place.id : null)
                );
                if (already) return { value: { sighting: already, isNew: false } };
            } else {
                const duplicate = sightings.some(s =>
                    String(s.tuneID) === String(tuneID) &&
                    Math.abs((s.timestamp || 0) - at) < SIGHTING_DEDUP_MS
                );
                if (duplicate) return null;
            }

            const sighting = {
                id: `${at}-${tuneID}-${Math.random().toString(36).slice(2, 8)}`,
                tuneID: String(tuneID),
                settingID: settingID == null ? null : String(settingID),
                displayName: displayName || '',
                timestamp: at,
                source, // 'live' | 'search' | 'manual' — how it came to be recorded
                lat: isValidFix(fix) ? fix.lat : (explicitPlace ? explicitPlace.lat : null),
                lon: isValidFix(fix) ? fix.lon : (explicitPlace ? explicitPlace.lon : null),
                accuracy: isValidFix(fix) ? (fix.accuracy ?? null) : null,
                placeID: place ? place.id : null,
            };

            sightings.unshift(sighting);
            return {
                write: true,
                records: sightings.slice(0, MAX_SIGHTINGS),
                value: { sighting, isNew: true },
            };
        }, 'sightingsChanged');

        if (!outcome) return null;
        if (outcome.isNew) this._syncPush('sightings', outcome.sighting);
        return outcome.sighting;
    }

    // Un-tags a tune from a place: "we never actually played this here".
    //
    // Works at tune-at-place granularity rather than per hearing, because that
    // is the claim the UI makes ("Heard at The Cobblestone ×3") and therefore
    // the claim the user is disagreeing with. Removing one of three hearings
    // would leave the chip in place and look like nothing happened.
    //
    // `placeID` of null targets the unnamed bucket, which is what the "an
    // unnamed place" chip refers to.
    //
    // Returns the removed records so the caller can offer an undo — these are
    // observations that cannot be recreated, and a mis-tap on a small screen
    // must not be final.
    async removeTuneFromPlace(tuneID, placeID = null) {
        if (tuneID == null || tuneID === '') return [];
        const target = placeID || null;
        const removed = await this._withRecords(KEY_SIGHTINGS, sightings => {
            const matching = sightings.filter(s =>
                String(s.tuneID) === String(tuneID) && (s.placeID || null) === target
            );
            if (!matching.length) return { value: [] };
            const removedIDs = new Set(matching.map(s => s.id));
            return {
                write: true,
                records: sightings.filter(s => !removedIDs.has(s.id)),
                value: matching,
            };
        }, 'sightingsChanged');
        if (removed.length) this._syncDeleteMany('sightings', removed.map(s => s.id));
        return removed;
    }

    // Puts back records removed by removeTuneFromPlace. Restoring by whole
    // record rather than re-adding keeps the original timestamps, so an undone
    // removal does not quietly rewrite when the tune was heard.
    async restoreSightings(records) {
        if (!Array.isArray(records) || !records.length) return;
        const missing = await this._withRecords(KEY_SIGHTINGS, sightings => {
            const known = new Set(sightings.map(s => s.id));
            const absent = records.filter(r => r && r.id && !known.has(r.id));
            if (!absent.length) return { value: [] };
            const merged = [...absent, ...sightings]
                .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
                .slice(0, MAX_SIGHTINGS);
            return { write: true, records: merged, value: absent };
        }, 'sightingsChanged');
        if (missing.length) this._syncPushMany('sightings', missing);
    }

    // Names a location. `fix` is the centre — normally the leader of an unnamed
    // cluster the user tapped. Every unplaced sighting within the radius adopts
    // it, which is what makes naming retroactive: play somewhere six times,
    // name it once, and all six evenings are labelled.
    async namePlace({ name, lat, lon, radiusM = DEFAULT_PLACE_RADIUS_M, id = null }) {
        const trimmed = (name || '').trim();
        if (!trimmed) return null;
        const centre = { lat: Number(lat), lon: Number(lon) };
        if (!isValidFix(centre)) return null;

        // Places first, then sightings, each through its own chain — one after
        // the other, never one inside the other. Each step is synced as soon as
        // it commits: if the second step fails, what the first one changed
        // locally has still reached the other devices, rather than being
        // undone by the next snapshot.
        const place = await this._withRecords(KEY_PLACES, places => {
            let found = id ? places.find(p => p.id === id) : null;
            if (found) {
                found.name = trimmed;
                found.lat = centre.lat;
                found.lon = centre.lon;
                found.radiusM = radiusM;
            } else {
                found = {
                    id: `place-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    name: trimmed,
                    lat: centre.lat,
                    lon: centre.lon,
                    radiusM,
                    createdAt: Date.now(),
                };
                places.push(found);
            }
            return { write: true, records: places, value: found };
        }, 'sightingsChanged');
        this._syncPush('places', place);

        const adopted = await this._withRecords(KEY_SIGHTINGS, sightings => {
            const adopting = new Set(sightingsToAdopt(place, sightings).map(s => s.id));
            if (!adopting.size) return { value: [] };
            for (const sighting of sightings) {
                if (adopting.has(sighting.id)) sighting.placeID = place.id;
            }
            return {
                write: true,
                records: sightings,
                value: sightings.filter(s => adopting.has(s.id)),
            };
        }, 'sightingsChanged');
        // Naming is retroactive, so it rewrites the placeID of every sighting
        // it adopted — those have to go up too, or the other device keeps
        // showing them as unplaced under a name it can already see.
        this._syncPushMany('sightings', adopted);
        return place;
    }

    // Deletes a place. Its sightings are kept and returned to unplaced — they
    // are observations, and the name was only ever a label over them. Losing an
    // evening's log because a name was tidied up would be the same class of
    // mistake as deleting the offline index on a failed update.
    //
    // The place's remote delete is sent as soon as the local one commits, not
    // after the sightings step: if that step failed, the place would be gone
    // here and still in Firestore, and the next snapshot would bring it back.
    async deletePlace(placeID) {
        await this._withRecords(KEY_PLACES, places => ({
            write: true,
            records: places.filter(p => p.id !== placeID),
        }), 'sightingsChanged');
        this._syncDelete('places', placeID);

        const orphaned = await this._withRecords(KEY_SIGHTINGS, sightings => {
            const unplaced = [];
            for (const sighting of sightings) {
                if (sighting.placeID === placeID) {
                    sighting.placeID = null;
                    unplaced.push(sighting);
                }
            }
            return { write: unplaced.length > 0, records: sightings, value: unplaced };
        }, 'sightingsChanged');
        // The sightings survive the name being deleted, so they are UPDATED
        // remotely, never removed — the other device has to learn they are
        // unplaced now, not that they never happened.
        this._syncPushMany('sightings', orphaned);
    }

    async deleteSighting(sightingID) {
        await this._withRecords(KEY_SIGHTINGS, sightings => ({
            write: true,
            records: sightings.filter(s => s.id !== sightingID),
        }));
        this._syncDelete('sightings', sightingID);
        eventBus.$emit('sightingsChanged');
    }

    async clearSightings() {
        // Read before wiping: the remote copies are addressed by id, so the
        // ids have to be collected while they still exist locally. Without
        // this the local log is cleared and the synced one is not, and the
        // next snapshot puts every record straight back. Strictly, and in the
        // same link as the wipe, so the ids are exactly what was wiped.
        //
        // Each collection's remote deletes go out as soon as ITS wipe commits.
        // Holding them until both were wiped meant a failure on the second
        // lost the first one's ids for good: a retry reads an empty log, and
        // the remote copies outlive the clear and come back.
        const wipe = records => ({ write: true, records: [], value: records.map(r => r.id) });
        const sightingIDs = await this._withRecords(KEY_SIGHTINGS, wipe, 'sightingsChanged');
        this._syncDeleteMany('sightings', sightingIDs);
        const placeIDs = await this._withRecords(KEY_PLACES, wipe, 'sightingsChanged');
        this._syncDeleteMany('places', placeIDs);
    }

    // ---- Live listening sessions (Past Sessions) ---------------------------

    async getLiveSessions() {
        try {
            return await get(KEY_LIVE_SESSIONS) || [];
        } catch (e) {
            console.error(`IndexedDB read error (${KEY_LIVE_SESSIONS})`, e);
            return [];
        }
    }

    // Every mutation of one stored array runs through here, one at a time, per
    // key.
    //
    // read → modify → write is not atomic against IndexedDB, so two of them
    // overlapping both read the same array and the second write silently
    // discards the first. That is not hypothetical here: the analysis loop
    // checkpoints while the user is deleting a row, and a snapshot from
    // another device merges in while both are happening. A delete losing that
    // race reappears as the deleted session coming back.
    _withRecords(key, mutate, event) {
        this._writeChains = this._writeChains || new Map();
        const previous = this._writeChains.get(key) || Promise.resolve();

        const run = previous.then(async () => {
            // A FAILED READ IS NOT AN EMPTY COLLECTION. Substituting [] here
            // and then writing the mutation on top of it turns one unreadable
            // read into a wiped history — the read failed, so we have no idea
            // what was there, and the one thing we must not do is claim it was
            // nothing. Let it propagate; the caller reports it and the stored
            // copy is left exactly as it was.
            const records = await get(key) || [];
            const result = await mutate(records);
            if (result && result.write) {
                await this._dbSetStrict(key, result.records);
                if (event) eventBus.$emit(event);
            }
            return result ? result.value : undefined;
        });

        // The chain must survive a failed link, or one error stalls every
        // later write for the life of the page.
        this._writeChains.set(key, run.catch(() => {}));
        return run;
    }

    // Sets are independent of favourites. Deleted records stay as tombstones so
    // a device returning from offline cannot seed a deleted arrangement again.
    async getTuneSets(includeDeleted = false) {
        const records = await get('tuneSets') || [];
        return JSON.parse(JSON.stringify(records.filter(r => includeDeleted || !r.deleted))).map(record => ({ ...record, ...(record.entries ? { entries: record.entries.map(entry => ({ ...entry, repetitions: entry.repetitions === undefined ? 2 : entry.repetitions })) } : {}) }));
    }

    _validateTuneSet(record) {
        if (!record || typeof record.id !== 'string' || !record.id || record.id.includes('/') ||
            !Number.isFinite(record.updatedAt)) throw new Error('Invalid set record.');
        if (record.deleted === true) return;
        if (typeof record.name !== 'string' || !record.name.trim()) throw new Error('Give the set a name before saving.');
        if (record.name.length > 200) throw new Error('The set name must be 200 characters or fewer.');
        if (typeof record.notes !== 'string' || record.notes.length > 10000) throw new Error('Set notes must be text with at most 10,000 characters.');
        if (!Array.isArray(record.tags) || record.tags.length > 50 ||
            record.tags.some(t => typeof t !== 'string' || !t.trim() || t.length > 100)) {
            throw new Error('Use at most 50 set tags, each with 1–100 characters.');
        }
        if (!Array.isArray(record.entries) || record.entries.length > 100) throw new Error('A set can contain at most 100 tune entries.');
        record.entries.forEach((entry, index) => {
            const label = `Tune ${index + 1}${entry?.result?.displayName ? ' (' + entry.result.displayName + ')' : ''}`;
            if (!entry || typeof entry.id !== 'string' || !entry.id || !entry.result || !entry.result.setting) {
                throw new Error(`${label} has incomplete setting data. Remove it and add it again from search.`);
            }
            if (entry.repetitions !== undefined && (!Number.isInteger(entry.repetitions) || entry.repetitions < 1 || entry.repetitions > 99)) {
                throw new Error(`${label}: times played must be a whole number from 1 to 99.`);
            }
            if (!this._isValidSettingID(entry.result.settingID)) {
                throw new Error(`${label} has no setting ID. Remove it and add a specific setting from search.`);
            }
            if (typeof entry.result.displayName !== 'string' || typeof entry.result.setting.abc !== 'string' || !entry.result.setting.abc.trim()) {
                throw new Error(`${label} is missing its name or score. Remove it and add it again from search.`);
            }
        });
        if (new Set(record.entries.map(e => e.id)).size !== record.entries.length) {
            throw new Error('Two tune entries have the same entry ID. Remove the duplicate entry and add the tune again.');
        }
        // Leave room below Firestore's 1 MiB document limit, including overhead.
        if (new TextEncoder().encode(JSON.stringify(record)).length > 700000) {
            throw new Error('This set is too large to save. Remove some tunes or notes.');
        }
    }

    async saveTuneSet(draft, expectedVersion = null) {
        return this._withRecords('tuneSets', records => {
            const previous = records.find(r => r.id === draft.id);
            if (previous && (previous.deleted || previous.updatedAt !== expectedVersion)) {
                throw new Error('This set changed on another screen or device. Reopen it before saving. Your draft is still here.');
            }
            const record = JSON.parse(JSON.stringify({
                id: draft.id, name: draft.name.trim(), notes: draft.notes || '',
                tags: [...new Set((draft.tags || []).map(t => t.trim()).filter(Boolean))],
                entries: draft.entries.map(entry => ({ ...entry, repetitions: entry.repetitions === undefined ? 2 : entry.repetitions })),
                createdAt: previous ? previous.createdAt : Date.now(),
                updatedAt: nextUpdatedAt(previous ? previous.updatedAt : 0),
            }));
            this._validateTuneSet(record);
            const next = records.filter(r => r.id !== record.id).concat(record);
            // Start remote work only after the strict local write, while still
            // inside the mutation chain, preserving edit/delete ordering.
            return this._commitTuneSets(next, record);
        }, 'tuneSetsChanged');
    }

    async _commitTuneSets(records, record) {
        await this._dbSetStrict('tuneSets', records);
        this._syncPush('tuneSets', record);
        eventBus.$emit('tuneSetsChanged');
        return { value: record };
    }

    deleteTuneSet(id, expectedVersion) {
        return this._withRecords('tuneSets', records => {
            const previous = records.find(r => r.id === id);
            if (!previous || previous.deleted) return;
            if (previous.updatedAt !== expectedVersion) throw new Error('This set changed. Reopen it before deleting.');
            const record = { id, deleted: true, updatedAt: nextUpdatedAt(previous.updatedAt) };
            return this._commitTuneSets(records.filter(r => r.id !== id).concat(record), record);
        });
    }

    _mergeRemoteTuneSets(incoming) {
        return this._withRecords('tuneSets', records => {
            const merged = new Map(records.map(r => [r.id, r]));
            const refused = [];
            for (const record of incoming) {
                // One unusable document must not block every other set: skip
                // it (keeping any local copy) and say so, rather than
                // rejecting the whole snapshot.
                try { this._validateTuneSet(record); }
                catch (e) { refused.push(`${(record && record.name) || (record && record.id) || 'unknown'}: ${e.message}`); continue; }
                const local = merged.get(record.id);
                if (!local || record.updatedAt > local.updatedAt ||
                    (record.updatedAt === local.updatedAt && canonicalRecord(record) > canonicalRecord(local))) {
                    merged.set(record.id, record);
                }
            }
            if (refused.length) {
                console.warn('[folkfriend sync] skipped unusable sets from the account:', refused);
                eventBus.$emit('syncError', `Skipped ${refused.length} set${refused.length === 1 ? '' : 's'} from your account that could not be read (${refused[0]}).`);
            }
            return { write: true, records: [...merged.values()] };
        }, 'tuneSetsChanged');
    }

    // Creates or updates a session record by id. liveAnalysis.js calls this
    // repeatedly while a session is open (on each tune change, on a checkpoint,
    // on Pause and on Finish), so lookup is always by id rather than by list
    // position.
    _liveSessionLabel(record, places) {
        if (record.customName) return { name: record.name, placeName: record.placeName || '' };
        const place = matchPlace(record, places);
        const placeName = place ? place.name : (record.placeName || '');
        // YYYY-MM-DD HH:MM, as js/dateFormat.mjs (inlined: several test
        // harnesses load this file with a fixed import list).
        const d = new Date(record.startedAt);
        const pad = n => String(n).padStart(2, '0');
        const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        return { name: placeName ? `${date} · ${placeName}` : date, placeName };
    }

    async getNamedLiveSessions() {
        const [records, places] = await Promise.all([
            this.getLiveSessionsStrict(),
            this.userSettings.geoTagDetections ? this.getPlaces() : [],
        ]);
        // Also gives older sessions date/place labels without rewriting them.
        return records.map(record => ({ ...record, ...this._liveSessionLabel(record, places) }));
    }

    async upsertLiveSession(session) {
        if (!session || !session.id) return null;
        const record = { ...session, updatedAt: nextUpdatedAt(session.updatedAt) };
        Object.assign(record, this._liveSessionLabel(record, this.userSettings.geoTagDetections ? await this.getPlaces() : []));
        const stored = await this._withRecords(KEY_LIVE_SESSIONS, sessions => {
            const index = sessions.findIndex(s => s.id === record.id);
            // The live service rebuilds its record from the fields IT owns and
            // knows nothing of the plan, so a plan already stored is kept
            // unless the caller says otherwise. Merged here, inside the write
            // queue, so a plan edit that landed a moment ago is what is kept.
            const withPlan = index >= 0 && !('plan' in record) && 'plan' in sessions[index]
                ? { ...record, plan: sessions[index].plan }
                : record;
            // Removals made anywhere are kept and applied, so the live
            // service's rebuilt list cannot bring a removed tune back.
            const merged = withRemovals(withPlan, index >= 0 ? sessions[index] : null).record;
            if (index === -1) sessions.unshift(merged);
            else sessions[index] = merged;
            sessions.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
            return { write: true, records: sessions, value: merged };
        }, 'liveSessionsChanged');
        // Push what was STORED: pushing `record` would erase the plan on every
        // other device.
        this._syncPush('liveSessions', stored);
        return stored;
    }

    // A session planned ahead: a record with nothing captured yet, so that a
    // plan can be built on it and the evening captured into it. Only a name:
    // the date, time and place are the start's (liveAnalysis adopts the
    // record and stamps them then). startedAt holds when it was planned until
    // capture starts — the rules require a number, and it sorts it.
    async createPlannedSession({ name, placeName = '' } = {}) {
        const when = Date.now();
        const label = String(name || '').trim().slice(0, 200);
        return this.upsertLiveSession({
            id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            startedAt: when,
            endedAt: null,
            name: label,
            customName: !!label,
            placeName,
            planned: true,
            plan: [],
            tunes: [],
            listenedSeconds: 0,
            lastActiveAt: Date.now(),
            lat: null,
            lon: null,
            accuracy: null,
        });
    }

    // A plan edit: `mutate(plan)` returns the new plan, applied to the plan as
    // it is in storage NOW (inside the write queue), so two quick edits, or an
    // edit racing a checkpoint, cannot lose one another.
    async updateSessionPlan(sessionID, mutate) {
        const record = await this._withRecords(KEY_LIVE_SESSIONS, sessions => {
            const index = sessions.findIndex(s => s.id === sessionID);
            if (index < 0) throw new Error('This session was deleted. Your changes have not been saved.');
            const current = sessions[index];
            const plan = mutate(Array.isArray(current.plan) ? current.plan : []);
            const updated = { ...current, plan, id: sessionID, updatedAt: nextUpdatedAt(current.updatedAt) };
            sessions[index] = updated;
            return { write: true, records: sessions, value: updated };
        }, 'liveSessionsChanged');
        this._syncPush('liveSessions', record);
        return record;
    }

    // Edits merge with the latest record inside the write queue. A deleted
    // session must never be recreated by a late editor save.
    async updateLiveSession(sessionID, patch) {
        const record = await this._withRecords(KEY_LIVE_SESSIONS, sessions => {
            const index = sessions.findIndex(s => s.id === sessionID);
            if (index < 0) throw new Error('This session was deleted. Your changes have not been saved.');
            const updated = withRemovals(
                { ...sessions[index], ...patch, id: sessionID, updatedAt: nextUpdatedAt(sessions[index].updatedAt) },
                sessions[index],
            ).record;
            sessions[index] = updated;
            return { write: true, records: sessions, value: updated };
        }, 'liveSessionsChanged');
        this._syncPush('liveSessions', record);
        return record;
    }

    async deleteLiveSession(sessionID) {
        await this._withRecords(KEY_LIVE_SESSIONS, sessions => ({
            write: true,
            records: sessions.filter(s => s.id !== sessionID),
        }), 'liveSessionsChanged');
        // Every delete path comes through here, which is why the audio is
        // dropped here rather than at the call sites: a recording nothing
        // references is both the largest orphan this app can leave behind and,
        // being three hours of a room full of people, the one it has the least
        // business keeping. Best-effort — a failure must not stop the session
        // record itself being deleted.
        await deleteSessionAudio(sessionID)
            .catch(e => console.warn('Could not delete session audio:', e && e.message));
        // Dropbox archives are removed only through the separate cloud action.
        this._syncDelete('liveSessions', sessionID);
    }

    async clearLiveSessions() {
        // Ids collected before the wipe, for the same reason as clearSightings.
        let sessionIDs = [];
        await this._withRecords(KEY_LIVE_SESSIONS, sessions => {
            sessionIDs = sessions.map(s => s.id);
            return { write: true, records: [] };
        }, 'liveSessionsChanged');
        for (const sessionID of sessionIDs) {
            await deleteSessionAudio(sessionID)
                .catch(e => console.warn('Could not delete session audio:', e && e.message));
        }
        this._syncDeleteMany('liveSessions', sessionIDs);
    }

    // ---- The one unfinished session, for resuming across a reload ----------

    async getOpenLiveSession() {
        try {
            return await get(KEY_OPEN_LIVE_SESSION) || null;
        } catch (e) {
            console.error(`IndexedDB read error (${KEY_OPEN_LIVE_SESSION})`, e);
            return null;
        }
    }

    // Strict, like the session writes: resume state that silently failed to
    // save is a session that silently cannot be resumed after a reload.
    async setOpenLiveSession(state) {
        await this._dbSetStrict(KEY_OPEN_LIVE_SESSION, state);
    }

    async clearOpenLiveSession() {
        await this._dbSetStrict(KEY_OPEN_LIVE_SESSION, null);
        await this._dbSetStrict(KEY_OPEN_LIVE_MATCHES, null);
    }

    // Both strict: a failed read is not an empty evening.
    async setOpenLiveMatches(matches) {
        await this._dbSetStrict(KEY_OPEN_LIVE_MATCHES, matches);
    }

    async getOpenLiveMatches() {
        return await get(KEY_OPEN_LIVE_MATCHES) || null;
    }

    // Rethrows rather than answering "no sessions" for a read that failed.
    // restoreOpenSession() decides whether to DROP the resume state on the
    // answer, so a swallowed read error there would throw away a recoverable
    // session because the disk hiccuped once.
    async getLiveSessionsStrict() {
        return await get(KEY_LIVE_SESSIONS) || [];
    }

    // ---- Syncing places, sightings and live sessions -----------------------
    //
    // These three are the user's own record of what they played and where, and
    // they are the one thing in the app that CANNOT be regenerated — an evening
    // that was not logged is gone. They are also recorded on a phone in a pub
    // and read back later on a computer, so a device-local log answers the
    // question for the wrong device.
    //
    // Every push is fire-and-forget. The Firestore SDK queues writes made
    // offline and replays them, and a sync failure must never break the local
    // write that has already happened — IndexedDB is the source of truth for
    // everything the app displays, and Firestore is only the transport.

    _syncPush(name, record) {
        if (!this.currentUser || !record) return;
        pushRecord(this.currentUser.uid, name, record);
    }

    _syncPushMany(name, records) {
        if (!this.currentUser || !records || !records.length) return;
        pushRecords(this.currentUser.uid, name, records);
    }

    _syncDelete(name, id) {
        if (!this.currentUser || id == null) return;
        deleteRecord(this.currentUser.uid, name, id);
    }

    _syncDeleteMany(name, ids) {
        if (!this.currentUser || !ids || !ids.length) return;
        deleteRecords(this.currentUser.uid, name, ids);
    }

    // Merges inbound records into a stored array, by id.
    //
    // Local pruning is NOT a deletion. A device at its cap drops the oldest
    // records to stay within it, and pushing that as authoritative would delete
    // another device's history — so only ids Firestore actually reported as
    // removed are removed here, and the cap is applied afterwards, locally.
    //
    // `versioned` (sessions): an incoming copy replaces the local one only if
    // it is NEWER by `updatedAt`, ties broken by the same canonical ordering
    // sync.js seeds with, so two devices always agree on the winner. Without
    // it, any copy arriving replaced the local one, older or not — and one
    // does arrive on every sign-in, from the server or from Firestore's own
    // cache. That is how edits made on a device whose sync had stalled were
    // thrown away the moment it reconnected (November 2026). The newer local
    // copy is then pushed by the versioned seed in sync.js.
    //
    // `combine(winner, other)` (sessions) lets the losing copy contribute what
    // must never be lost by a merge — removed tunes. It returns the record to
    // keep and whether it differs from the winner; one that does is restamped
    // above both copies and pushed, so every device converges on it.
    async _mergeRemoteRecords(key, upserts, removals, { sortBy, cap, event, versioned = false, combine = null, syncName = null }) {
        // Through the same per-key chain as the local mutations: a snapshot
        // arriving from another device while this one is mid-save is exactly
        // the interleaving that loses a write.
        const toPush = [];
        await this._withRecords(key, records => {
            const byID = new Map(records.map(r => [String(r.id), r]));
            for (const record of upserts || []) {
                if (!record || record.id == null) continue;
                const local = byID.get(String(record.id));
                const remoteWon = !(versioned && local && !remoteWins(record, local));
                let kept = remoteWon ? record : local;
                if (combine && local) {
                    const other = remoteWon ? local : record;
                    const result = combine(kept, other);
                    if (result.changed) {
                        kept = { ...result.record, updatedAt: nextUpdatedAt(Math.max(
                            Number(record.updatedAt) || 0, Number(local.updatedAt) || 0)) };
                        toPush.push(kept);
                    }
                }
                byID.set(String(record.id), kept);
            }
            for (const id of removals || []) byID.delete(String(id));

            const merged = [...byID.values()]
                .sort((a, b) => (b[sortBy] || 0) - (a[sortBy] || 0))
                .slice(0, cap);

            return { write: true, records: merged };
        }, event);
        if (toPush.length && syncName) this._syncPushMany(syncName, toPush);
    }

    _subscribeRecordCollections(uid) {
        const subs = [
            subscribeCollection(uid, 'tuneSets', {
                versioned: true,
                getLocal: () => this.getTuneSets(true),
                applyRemote: upserts => this._mergeRemoteTuneSets(upserts),
            }),
            subscribeCollection(uid, 'places', {
                getLocal: () => this.getPlaces(),
                applyRemote: (upserts, removals) => this._mergeRemoteRecords(
                    KEY_PLACES, upserts, removals,
                    // Places have no natural recency and are few, so the cap is
                    // effectively absent — capping them would silently drop the
                    // names that every sighting's placeID points at.
                    { sortBy: 'createdAt', cap: Infinity, event: 'sightingsChanged' },
                ),
            }),
            subscribeCollection(uid, 'sightings', {
                getLocal: () => this.getSightings(),
                applyRemote: (upserts, removals) => this._mergeRemoteRecords(
                    KEY_SIGHTINGS, upserts, removals,
                    { sortBy: 'timestamp', cap: MAX_SIGHTINGS, event: 'sightingsChanged' },
                ),
            }),
            subscribeCollection(uid, 'liveSessions', {
                versioned: true,
                getLocal: () => this.getLiveSessions(),
                applyRemote: async (upserts, removals) => {
                    await this._mergeRemoteRecords(
                        KEY_LIVE_SESSIONS, upserts, removals,
                        {
                            sortBy: 'startedAt', cap: Infinity, event: 'liveSessionsChanged', versioned: true,
                            combine: (winner, other) => withRemovals(winner, other), syncName: 'liveSessions',
                        },
                    );
                    // The device capturing a session holds its tune list in
                    // memory and must drop what another device removed.
                    const ids = (upserts || []).map(r => r && String(r.id)).filter(Boolean);
                    if (ids.length) eventBus.$emit('liveSessionsRemoteMerged', ids);
                    // A session deleted on another device arrives as a removal
                    // here, never through deleteLiveSession() — so without this
                    // its recording stays on the device that made it, for ever.
                    // That is the largest orphan the app can leave and, being
                    // three hours of a room full of people, the one it has least
                    // business keeping.
                    await this._reclaimOrphanSessionAudio();
                },
            }),
        ];
        return () => { for (const unsub of subs) unsub(); };
    }

    // Drops audio for sessions this device no longer has. Best-effort, and
    // never allowed to break a sync merge.
    //
    // The OPEN session is protected explicitly. Its record is written moments
    // after the recorder creates the manifest, so a remote merge landing in
    // that window would otherwise delete the recording of the session that is
    // running right now.
    async _reclaimOrphanSessionAudio() {
        let alive;
        try {
            // STRICT reads, and the whole sweep is abandoned if either fails.
            //
            // getLiveSessions() answers a failed read with [], which is the
            // right answer for rendering a list and a catastrophic one here:
            // "no sessions exist" is precisely the input that makes this delete
            // every recording on the device. A transient IndexedDB error during
            // a sync merge would have wiped the lot, irreversibly, with nothing
            // on screen. Same rule the store already learned for _withRecords —
            // a failed read is not an empty collection.
            const sessions = await this.getLiveSessionsStrict();
            alive = sessions.map(s => s.id);
            const open = await get(KEY_OPEN_LIVE_SESSION);
            if (open && open.sessionId) alive.push(open.sessionId);
        } catch (e) {
            console.warn('Not reclaiming session audio — could not read what exists:',
                e && e.message);
            return;
        }

        try {
            await reclaimAudioForMissingSessions(alive);
        } catch (e) {
            console.warn('Could not reclaim orphaned session audio:', e && e.message);
        }
    }

    // Every read here is STRICT, and a failure aborts the whole export.
    //
    // The ordinary getters answer a failed IndexedDB read with [] — right for
    // rendering a list, and the worst possible behaviour for a backup: the file
    // is written, looks complete, and has silently lost every favourite, every
    // sighting or an entire year of sessions. The user finds out when they
    // restore it, which is exactly when they can no longer do anything about
    // it. A backup that refuses to be written is recoverable; one that is
    // quietly incomplete is not.
    //
    // Same rule the audio sweeps learned: a read that feeds an irreversible
    // step has to be strict.
    async _exportRead(key) {
        const value = await get(key);          // rethrows
        return value || [];
    }

    async exportUserData() {
        const payload = {
            version: 6,
            exportedAt: Date.now(),
            userSettings: this.userSettings,
            tuneSets: await this.getTuneSets(true),
            historyItems: await this._exportRead('historyItems'),
            // Read strictly, then handed to getFavourites() for the folderId
            // migration — so a failed read cannot present as "no favourites".
            favouriteItems: await this._exportRead('favouriteItems').then(() => this.getFavourites()),
            // Sightings carry coordinates, so a shared backup file discloses
            // where the user has played. They are included regardless: a backup
            // that silently drops the one dataset that cannot be regenerated is
            // not a backup, and while these are synced to the signed-in user's
            // own account now, that is a convenience and not an archive — it
            // holds one live copy, which a mistaken "clear" removes everywhere.
            // The Settings panel warns before the file is written.
            tuneSightings: await this._exportRead(KEY_SIGHTINGS),
            places: await this._exportRead(KEY_PLACES),
            // Same reasoning as tuneSightings, and it may carry coordinates too
            // when geoTagDetections is on. The tune list, times, place and the
            // audio offsets travel with it; the AUDIO itself does not — a
            // recording is hundreds of megabytes and does not belong in a file
            // people mail to themselves. Its Dropbox copy, if there is one, is
            // the backup of that.
            liveSessions: await this._exportRead(KEY_LIVE_SESSIONS),
        };
        return JSON.stringify(payload, null, 2);
    }

    // Why a restore is refused, or null if the payload is usable.
    //
    // The version check alone was the only gate, so any JSON carrying
    // `version: 5` went straight into IndexedDB: a truncated file that still
    // closed its braces, an error document, another app's export. The tune
    // index learned this as indexPayloadProblem(); the balance here tips
    // further toward strictness, because a false rejection costs nothing — the
    // file is still there to try again — while a false acceptance overwrites
    // the data the user was trying to protect.
    _importProblem(payload) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return 'the file does not contain FolkFriend data';
        }
        if (![1, 2, 3, 4, 5, 6].includes(payload.version)) {
            return `unsupported data version: ${payload.version}`;
        }
        for (const key of ['historyItems', 'favouriteItems', 'tuneSightings',
            'places', 'liveSessions', 'tuneSets', 'favouriteFolders']) {
            if (payload[key] !== undefined && !Array.isArray(payload[key])) {
                return `"${key}" is not a list — the file looks damaged`;
            }
        }
        if (payload.userSettings !== undefined &&
            (typeof payload.userSettings !== 'object' || payload.userSettings === null ||
             Array.isArray(payload.userSettings))) {
            return 'the settings in this file look damaged';
        }
        // A backup carrying none of these parsed, but is not a backup.
        const carries = ['historyItems', 'favouriteItems', 'tuneSightings', 'places', 'liveSessions', 'tuneSets']
            .some(key => Array.isArray(payload[key]));
        if (!carries) return 'the file contains no favourites, history, sessions or places';
        return null;
    }

    async importUserData(jsonString) {
        let payload;
        try {
            payload = JSON.parse(jsonString);
        } catch (e) {
            throw new Error('Could not parse import file: invalid JSON.');
        }
        const problem = this._importProblem(payload);
        if (problem) throw new Error(`Could not restore this file: ${problem}.`);
        // ABSENT means "leave alone", for every collection.
        //
        // historyItems and favouriteItems used to be written as `payload.x ||
        // []`, so a file missing them — hand-edited, truncated, or written by
        // something else — silently destroyed every favourite. Absence is not an
        // instruction to delete; an export that genuinely has none writes an
        // empty array, which is present and still restores as empty.
        if (payload.tuneSets) payload.tuneSets.forEach(r => this._validateTuneSet(r));
        const writes = [];
        if (payload.tuneSets) {
            const merged = new Map((await this.getTuneSets(true)).map(r => [r.id, r]));
            for (const r of payload.tuneSets) merged.set(r.id, { ...r, updatedAt: nextUpdatedAt(Math.max(r.updatedAt, merged.get(r.id)?.updatedAt || 0)) });
            writes.push(['tuneSets', [...merged.values()]]);
        }
        if (payload.historyItems) writes.push(['historyItems', payload.historyItems]);
        if (payload.tuneSightings) writes.push([KEY_SIGHTINGS, payload.tuneSightings]);
        if (payload.places) writes.push([KEY_PLACES, payload.places]);
        if (payload.liveSessions) writes.push([KEY_LIVE_SESSIONS, payload.liveSessions]);
        // v1/v2 exports may have folderId on items; getFavourites() migrates them on next load.
        if (payload.favouriteItems) {
            // Stamped as edits made now, so the restored copies win over the
            // account's — a restore is an explicit request for its contents.
            // Favourites the backup does not hold are NOT tombstoned: a restore
            // must never delete anything on the user's other devices.
            for (const item of payload.favouriteItems) {
                if (item && typeof item === 'object') item.updatedAt = nextUpdatedAt(item.updatedAt);
            }
            writes.push(['favouriteItems', payload.favouriteItems]);
        }
        if (payload.favouriteFolders) writes.push(['favouriteFolders', payload.favouriteFolders]);

        // ALL OR NOTHING, as far as IndexedDB allows.
        //
        // These were sequential LENIENT writes, so a failure at the third left
        // the user half-restored — old data already overwritten, the rest not —
        // and _dbSet swallowed the error, so Settings reported "restored
        // successfully" over the top of it. Someone restoring a backup is
        // already recovering from something that went wrong; telling them it
        // worked when it did not is the worst answer available.
        const previous = new Map();
        try {
            for (const [key] of writes) previous.set(key, await get(key));
        } catch (e) {
            throw new Error('Could not read the current data, so nothing was changed. ' +
                'Close other tabs and try again.');
        }

        const written = [];
        try {
            for (const [key, value] of writes) {
                await this._dbSetStrict(key, value);
                written.push(key);
            }
        } catch (e) {
            let rolledBack = true;
            for (const key of written) {
                try { await this._dbSetStrict(key, previous.get(key)); } catch (_) { rolledBack = false; }
            }
            throw new Error(rolledBack
                ? `Restore failed (${e.message}). Your existing data was put back unchanged.`
                : `Restore failed (${e.message}) and the previous data could not be fully put ` +
                  'back. Do not delete your backup file — try restoring it again.');
        }

        // Restored records are pushed up rather than left for the seeding pass,
        // which only runs when a listener is first attached — an import made
        // while already signed in would otherwise stay on this device until the
        // next launch, looking as though half the restore had failed.
        for (const [key, value] of writes) {
            if (key === 'tuneSets') { this._syncPushMany('tuneSets', value); eventBus.$emit('tuneSetsChanged'); }
            if (key === KEY_SIGHTINGS) this._syncPushMany('sightings', value);
            if (key === KEY_PLACES) this._syncPushMany('places', value);
            if (key === KEY_LIVE_SESSIONS) this._syncPushMany('liveSessions', value);
            if (key === 'favouriteItems' && this.currentUser) {
                pushFavouriteRecords(this.currentUser.uid, value
                    .filter(item => item && item.result && this._isValidSettingID(item.result.settingID))
                    .map(item => ({ id: this._favouriteID(item), updatedAt: item.updatedAt, item })));
            }
        }
        // Backups made after 3.9.0 carry AI summaries on favourited settings.
        // Restoring a backup is an explicit request for its contents, so it
        // outranks an earlier clear on this device — drop the watermark first,
        // or notes older than that clear would be silently dropped from the
        // import.
        localStorage.removeItem(AI_CLEARED_AT_STORAGE_KEY);
        await this._harvestAiSummaries(payload.favouriteItems || []);
        await this.updateUserSettings(payload.userSettings || this.userSettings);
        this._invalidateFavouriteCache();
    }

    loadAuth(auth) {
        this.auth = auth;
    }

    async onSignedIn(user) {
        // Defensively clear any existing sync listener before creating a new one.
        if (this._unsubscribeSync) {
            this._unsubscribeSync();
            this._unsubscribeSync = null;
        }
        if (this._unsubscribeRecordSync) {
            this._unsubscribeRecordSync();
            this._unsubscribeRecordSync = null;
        }
        this.currentUser = user;
        eventBus.$emit('authStateChanged', user);
        // Set before the listeners, since seeding pushes local-only records and
        // every push reads this.currentUser to address them.
        this._unsubscribeRecordSync = this._subscribeRecordCollections(user.uid);
        this._unsubscribeSync = subscribeFavourites(user.uid, {
            applyRemote: docs => this._applyRemoteFavourites(docs),
            seed: remoteByID => this._seedFavourites(remoteByID),
            retry: () => this.retryFavouritesSync().catch(e => console.error('[folkfriend sync] retry failed', e)),
        });
    }

    onSignedOut() {
        if (this._unsubscribeSync) {
            this._unsubscribeSync();
            this._unsubscribeSync = null;
        }
        if (this._unsubscribeRecordSync) {
            this._unsubscribeRecordSync();
            this._unsubscribeRecordSync = null;
        }
        this.currentUser = null;
        eventBus.$emit('authStateChanged', null);
    }

    // The iOS app signs in through the system's login page (iosLogin.js).
    useNativeSignIn(signIn) {
        this._nativeSignIn = signIn;
    }

    async signIn() {
        if (this._nativeSignIn) return this._nativeSignIn(this.auth);
        const provider = new GoogleAuthProvider();
        // Pass browserPopupRedirectResolver explicitly — WKWebView (iOS PWA) cannot
        // auto-detect it, causing "null is not an object (t_popupRedirectResolver)".
        await signInWithPopup(this.auth, provider, browserPopupRedirectResolver);
    }

    async signOut() {
        await firebaseSignOut(this.auth);
    }

    loadAnalytics(analytics) {
        this.analytics = analytics;
        this.setAnalyticsLoaded();
    }

    async logAnalyticsEvent(eventLabel, eventData) {
        await this.analyticsLoaded;
        if (process.env.NODE_ENV === 'production') {
            console.debug('EVENT LOGGED', eventLabel);
            logEvent(this.analytics, eventLabel, eventData);
        }
    }

    isReady() {
        return this.searchState === this.searchStates.READY;
    }

    isRecording() {
        return this.searchState === this.searchStates.RECORDING;
    }

    isWorking() {
        return this.searchState === this.searchStates.WORKING;
    }

    isListening() {
        return this.searchState === this.searchStates.LISTENING;
    }

    setSearchState(state) {
        this.searchState = state;
        if (!(this.isReady() || this.isRecording() || this.isWorking() || this.isListening())) {
            this.searchState = this.searchStates.READY;
            console.error(`Invalid state ${state}`);
        }
        eventBus.$emit('setSearchState');
    }

    setSessionAnalysisState(sessionAnalysisState) {
        this.state.sessionAnalysis = sessionAnalysisState;
    }

    clearSessionAnalysisState() {
        this.state.sessionAnalysis = null;
    }
}

const store = new Store();
export default store;
