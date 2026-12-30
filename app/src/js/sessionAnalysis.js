import utils from '@/js/utils.js';
import { settingSourceUrl } from '@/js/source.mjs';

// Shared by live listening and file analysis — the two must detect the same
// way. Only the window/step differ, and those come from the caller.
export const SESSION_ANALYSIS_DEFAULTS = {
    // 0.45 until 1.5.0, when the search's gap penalty went from -1 to -1.5 and
    // scores moved down (most for weak matches). Measured on the two tagged
    // sessions: 0.40 is where the new search beats the old one on every live
    // number (right tune shown, wrong tune, break false positives, tunes
    // found); quantile-matching the old 0.45 would give 0.425. Lowering it on
    // the OLD search instead raised break false positives from 5 % to 12 %.
    minTopScore: 0.40,
    minClusterHits: 2,
    minContourLength: 12,
    maxAlternatives: 3,
    // Bias toward the most recently confirmed tune: if it appears in the raw
    // results within this score gap of the current top, promote it to first.
    // Suppresses brief one-window outliers without blocking real transitions.
    previousTuneBiasDelta: 0.15,
};

export function getAnalysisOptions(durationSeconds) {
    const options = { ...SESSION_ANALYSIS_DEFAULTS, windowSeconds: 10 };

    // Step size trades off scan density against processing time.
    // Shorter recordings get a finer scan; very long ones coarsen it to keep
    // the total window count reasonable (~600 windows at most).
    // Rule of thumb: a tune must fall inside at least 2 windows to reach
    // MIN_PAST_DETECTION_SECONDS, so step < windowSeconds is ideal — but for
    // long recordings we accept step >= windowSeconds (no overlap) and rely on
    // the strong-single-window exception in filterShortPastDetections.
    if (durationSeconds < 300) {
        options.stepSeconds = 5;        // < 5 min: dense scan
    } else if (durationSeconds < 7200) {
        options.stepSeconds = 10;       // 5 min – 2 h: standard session
    } else {
        options.stepSeconds = 15;       // > 2 h: coarser scan to stay fast
    }

    options.mergeGapSeconds = options.windowSeconds;
    return options;
}

// A tune that was only ever heard for a few seconds is almost always a
// one-window fluke rather than something that was played: at the live defaults
// (10 s window, 5 s step) a single spurious match spans 10 s and two
// consecutive ones span 15 s, so this threshold is what separates "the room
// briefly sounded like this" from "this was played".
export const MIN_PAST_DETECTION_SECONDS = 15;

// A single window this confident survives the minimum-duration rule when the
// scan does not overlap windows (step >= window) — see filterShortPastDetections.
// For scale: correct matches score a median ~0.85 on clean audio, while the
// best wrong match typically sits ~0.3 lower.
export const STRONG_SINGLE_DETECTION_SCORE = 0.7;

// A new tune held back at the tail (see buildSessionDetections'
// confirmSpanSeconds) is released at once when any of its windows scores this.
// Measured on two real sessions tagged by hand (test/bench/scoreTaggedSession.mjs;
// a 90-minute one from a good recorder and a 2 h 20 min one from the app's own
// iPhone recording). At 0.7 the hold delayed nearly every tune by ~4 s. 0.55
// was right for the first session but on the second, with its long breaks,
// one chance match in the talking got through and stayed up until the next
// tune: an unplayed tune on screen for 11 % of break time instead of 5 %.
// At 0.6 both sessions are at 5 %, right tune 91 % / 88 % (0.7: 90 / 87 %),
// median time to show 9 / 10 s (0.7: 10 / 11 s). Requiring two agreeing
// windows as well changed nothing. Re-measure on every new tagged session.
export const CONFIRM_RELEASE_SCORE = 0.6;

// The live view and ongoing session share this early release. Compare the raw
// distinct-tune ranking, before rejection or bias can remove a close rival
// or promote the runner-up. Contour units encode duration, not note count.
export function canReleaseLiveTitle(results, acceptedId, contourLength) {
    const [winner, rival] = results;
    return contourLength >= 24 && winner?.setting?.tune_id === acceptedId &&
        winner.score >= 0.50 && Number.isFinite(rival?.score) &&
        winner.score - rival.score >= 0.12;
}

/**
 * Drops short-lived detections from the *past* part of the list.
 *
 * The last entry is always kept, whatever its duration: it is the tune being
 * played right now, and it necessarily starts short. Dropping it would make a
 * newly started tune invisible for its first fifteen seconds — and the live
 * follow overlay reads exactly that entry to decide what to display.
 *
 * Display-only: the underlying window matches are untouched, so a detection
 * dropped here reappears on its own once it has accumulated enough span.
 *
 * `keepLast: false` is for an analysis that has ended (a file fully scanned, a
 * finished session), where nothing is playing "now" and a short final entry is
 * a fluke like any other.
 *
 * `options` (the analysis options) enables the strong-single-window exception:
 * when the step is at least the window, windows do not overlap and a short tune
 * can legitimately land in only one of them, so a single window scoring at
 * least STRONG_SINGLE_DETECTION_SCORE is kept despite spanning one window.
 *
 * @param {Array} detections - clustered detections, oldest first
 * @param {number} [minSeconds]
 * @param {{ keepLast?: boolean, options?: object }} [opts]
 */
export function filterShortPastDetections(detections, minSeconds = MIN_PAST_DETECTION_SECONDS, { keepLast = true, options = null } = {}) {
    if (!detections) return [];
    if (keepLast && detections.length <= 1) return detections;
    const lastIndex = keepLast ? detections.length - 1 : -1;
    const sparseScan = !!options && options.stepSeconds >= options.windowSeconds;
    return detections.filter((detection, index) =>
        index === lastIndex ||
        (detection.endSeconds - detection.startSeconds) >= minSeconds ||
        (sparseScan && detection.hits === 1 && detection.bestScore >= STRONG_SINGLE_DETECTION_SCORE)
    );
}

export function formatSecondsAsClock(totalSeconds) {
    const safe = Math.max(0, totalSeconds);
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    const secondText = seconds.toFixed(1).padStart(4, '0');
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${secondText.padStart(4, '0')}`;
    }
    return `${minutes}:${secondText.padStart(4, '0')}`;
}

export function formatSecondsAsDuration(totalSeconds) {
    const safe = Math.max(0, Math.round(totalSeconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatSecondsAsXscTime(totalSeconds) {
    const safe = Math.max(0, totalSeconds);
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    return `${hours}:${String(minutes).padStart(2, '0')}:${seconds.toFixed(6).padStart(9, '0')}`;
}

export function parseClockTime(text) {
    if (!text) return Number.NaN;
    const trimmed = text.trim();
    const match = trimmed.match(/^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/);
    if (!match) return Number.NaN;
    const hours = Number(match[1] || 0);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    if (Number.isNaN(hours) || Number.isNaN(minutes) || Number.isNaN(seconds)) {
        return Number.NaN;
    }
    return hours * 3600 + minutes * 60 + seconds;
}

function sanitizeMarkerTitle(title) {
    const cleaned = (title || 'Unknown Tune')
        .replace(/,/g, ' -')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned.slice(0, 96) || 'Unknown Tune';
}

export function parseXscMetadata(xscText) {
    const normalized = xscText.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const soundFileLine = lines.find(line => line.startsWith('SoundFileName,'));
    let linkedAudioFileName = '';

    if (soundFileLine) {
        const parts = soundFileLine.split(',');
        linkedAudioFileName = parts[1] || '';
    }

    return {
        linkedAudioFileName,
    };
}

export function buildUpdatedXsc(xscText, detections) {
    const newline = xscText.includes('\r\n') ? '\r\n' : '\n';
    const normalized = xscText.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const markerSection = [
        'SectionStart,Markers',
        `Howmany,${detections.length}`,
        ...detections.map(detection =>
            `S,-1,0,${sanitizeMarkerTitle(detection.title)},0,${formatSecondsAsXscTime(detection.startSeconds)},`
        ),
        'SectionEnd,Markers',
    ];

    let startIndex = -1;
    let endIndex = -1;

    for (let i = 0; i < lines.length; i++) {
        if (lines[i] === 'SectionStart,Markers') {
            startIndex = i;
        }
        if (startIndex !== -1 && lines[i] === 'SectionEnd,Markers') {
            endIndex = i;
            break;
        }
    }

    let outputLines;
    if (startIndex !== -1 && endIndex !== -1) {
        outputLines = [
            ...lines.slice(0, startIndex),
            ...markerSection,
            ...lines.slice(endIndex + 1),
        ];
    } else {
        const insertBefore = lines.findIndex(line => line === 'SectionStart,TextBlocks');
        if (insertBefore === -1) {
            outputLines = [...lines, ...markerSection];
        } else {
            outputLines = [
                ...lines.slice(0, insertBefore),
                ...markerSection,
                ...lines.slice(insertBefore),
            ];
        }
    }

    return outputLines.join(newline);
}

export function buildTuneListText(detections) {
    return detections
        .map(detection => {
            const url = settingSourceUrl({
                tuneID: detection.tuneId,
                settingID: detection.settingId,
                displayName: detection.title,
                sourceUrl: detection.sourceUrl || '',
                dataset: detection.dataset || '',
            });
            const safe = Math.max(0, Math.round(detection.durationSeconds));
            const duration = `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
            return `${detection.title} (${detection.bestScore.toFixed(2)}) ${duration}, ${url}`;
        })
        .join('\n');
}

export function tuneOptionValue(option) {
    return `${option.settingId || 'none'}::${option.tuneId || 'unknown'}::${option.title}`;
}

// Selectable candidates for one detection: its own best match first, then the
// merged alternatives, deduplicated by option value.
export function buildTuneOptions(detection) {
    const options = [];
    const seen = new Set();
    const candidates = [
        {
            tuneId: detection.tuneId,
            settingId: detection.settingId,
            sourceUrl: detection.sourceUrl || '',
            dataset: detection.dataset || '',
            title: detection.title,
            score: detection.bestScore,
        },
        ...(detection.alternatives || []),
    ];

    for (const candidate of candidates) {
        const value = tuneOptionValue(candidate);
        if (seen.has(value)) continue;
        seen.add(value);
        options.push({
            value,
            tuneId: candidate.tuneId,
            settingId: candidate.settingId ? String(candidate.settingId) : '',
            sourceUrl: candidate.sourceUrl || '',
            dataset: candidate.dataset || '',
            title: candidate.title,
            score: candidate.score,
            text: `${candidate.title} (${candidate.score.toFixed(2)})`,
        });
    }

    return options;
}

// One detection as a tune-list row: its selectable candidates and which of
// them is chosen. Shared by the Session Tools table and the live view, which
// is mounted app-wide and so cannot borrow the table's rows.
export function buildDetectionRow(detection) {
    const tuneOptions = buildTuneOptions(detection);
    const selectedTuneKey = tuneOptionValue({
        tuneId: detection.tuneId,
        settingId: detection.settingId,
        sourceUrl: detection.sourceUrl,
        title: detection.title,
    });
    const selected = tuneOptions.find(o => o.value === selectedTuneKey) || tuneOptions[0] || null;
    return {
        ...detection,
        editableTime: formatSecondsAsClock(detection.startSeconds),
        selectedTuneKey,
        tuneOptions,
        selectedTuneId: selected ? selected.tuneId : detection.tuneId,
        selectedSettingId: selected ? selected.settingId : (detection.settingId ? String(detection.settingId) : ''),
        selectedSourceUrl: selected ? (selected.sourceUrl || '') : (detection.sourceUrl || ''),
        selectedTitle: selected ? selected.title : (detection.title || ''),
    };
}

// A "close rival": another tune the search rates almost as highly as the
// detected one, window after window — a near-twin a listener may not be able
// to tell apart by ear either (Jimmy O'Brien's / The Maid in the Meadow, Lad
// O'Beirne's / The Clogger's Quilt). The live view offers it as "or: …"
// rather than pretending to know.
//
// Measured on two hand-tagged sessions (test/bench/scoreTaggedSession.mjs
// --review): a rival within 0.08 of the top in at least a quarter of a tune's
// windows flagged 6 of 93 tunes, every one a genuine near-twin (The Glen
// Cottage / Dalaigh's, Out on the Ocean / O'Sullivan's March, Will You Come
// Home With Me? / I Buried My Wife and Danced on Her Grave, and the three
// above). At 0.1 ordinary tunes started to appear.
export const CLOSE_RIVAL_GAP = 0.08;
export const CLOSE_RIVAL_SHARE = 0.25;
export const CLOSE_RIVAL_MIN_WINDOWS = 3;

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// The close rival of a run of window matches of one tune, or null. A rival
// with the SAME name (thesession has several tunes called The Glen Cottage)
// is not offered: "or: The Glen Cottage" under The Glen Cottage says nothing.
export function closeRivalOf(hits) {
    if (!hits || hits.length < CLOSE_RIVAL_MIN_WINDOWS) return null;
    const tally = new Map();
    for (const hit of hits) {
        const rival = (hit.alternatives || []).find(alt =>
            String(alt.tuneId) !== String(hit.tuneId)
            && !sameName(alt.title, hit.displayName)
            && alt.score >= hit.score - CLOSE_RIVAL_GAP);
        if (!rival) continue;
        const key = String(rival.tuneId);
        const entry = tally.get(key) || { windows: 0, best: rival };
        entry.windows += 1;
        if (rival.score > entry.best.score) entry.best = rival;
        tally.set(key, entry);
    }
    let top = null;
    for (const entry of tally.values()) if (!top || entry.windows > top.windows) top = entry;
    if (!top || top.windows / hits.length < CLOSE_RIVAL_SHARE) return null;
    return {
        tuneId: top.best.tuneId,
        settingId: top.best.settingId ? String(top.best.settingId) : '',
        sourceUrl: top.best.sourceUrl || '',
        dataset: top.best.dataset || '',
        title: top.best.title,
        score: top.best.score,
        windows: top.windows,
    };
}

// Two clusters of one tune merged into a row: their rival tallies add up when
// they name the same tune, and the share is re-judged over all the windows.
function mergeCloseRivals(a, b, totalHits) {
    let rival = a;
    if (a && b && String(a.tuneId) === String(b.tuneId)) {
        rival = { ...(b.score > a.score ? b : a), windows: a.windows + b.windows };
    } else if (!a || (b && b.windows > a.windows)) {
        rival = b;
    }
    return rival && rival.windows / totalHits >= CLOSE_RIVAL_SHARE ? rival : null;
}

function mergeAlternatives(...alternativeLists) {
    const byTuneId = new Map();
    for (const alternatives of alternativeLists) {
        for (const alternative of alternatives || []) {
            const key = String(alternative.settingId || `${alternative.tuneId || alternative.title}`);
            const existing = byTuneId.get(key);
            if (!existing || alternative.score > existing.score) {
                byTuneId.set(key, { ...alternative });
            }
        }
    }
    return Array.from(byTuneId.values()).sort((a, b) => b.score - a.score);
}

// Combining an optional number from two clusters. Exported because BOTH merge
// paths need exactly this rule — this one and collapseConsecutiveSameTune in
// liveAnalysis.js — and they must not drift: a merge that keeps only the first
// cluster's value discards a real offset whenever the earlier cluster has none.
export function minDefined(a, b) {
    if (typeof a !== 'number') return typeof b === 'number' ? b : null;
    if (typeof b !== 'number') return a;
    return Math.min(a, b);
}

export function maxDefined(a, b) {
    if (typeof a !== 'number') return typeof b === 'number' ? b : null;
    if (typeof b !== 'number') return a;
    return Math.max(a, b);
}

function mergeAdjacentDetections(detections, options) {
    if (!detections.length) return [];

    const merged = [];

    for (const detection of detections) {
        const previous = merged[merged.length - 1];
        const gapSeconds = previous ? detection.startSeconds - previous.endSeconds : Number.POSITIVE_INFINITY;
        const shouldMerge = previous &&
            previous.tuneId === detection.tuneId &&
            gapSeconds <= options.mergeGapSeconds;

        if (!shouldMerge) {
            merged.push({ ...detection });
            continue;
        }

        previous.endSeconds = Math.max(previous.endSeconds, detection.endSeconds);
        // Audio offsets are combined, not inherited from the first cluster.
        //
        // Recording can start BETWEEN two nearby clusters of the same tune —
        // the switch is on the session page precisely so it can be turned on
        // mid-session — leaving the earlier cluster with no offsets and the
        // later one with real ones. Keeping the first's values threw the real
        // ones away and hid playback for a tune whose audio was recorded.
        previous.audioStartSeconds = minDefined(previous.audioStartSeconds, detection.audioStartSeconds);
        previous.audioAnchorSeconds = minDefined(previous.audioAnchorSeconds, detection.audioAnchorSeconds);
        previous.audioEndSeconds = maxDefined(previous.audioEndSeconds, detection.audioEndSeconds);
        previous.startedAtMs = minDefined(previous.startedAtMs, detection.startedAtMs);
        previous.endedAtMs = maxDefined(previous.endedAtMs, detection.endedAtMs);
        previous.hits += detection.hits;
        previous.bestScore = Math.max(previous.bestScore, detection.bestScore);
        previous.averageScore = (previous.averageScore + detection.averageScore) / 2;
        previous.alternatives = mergeAlternatives(previous.alternatives, detection.alternatives);
        previous.id = `${previous.id}-m`;
    }

    return merged;
}

export function clusterDetections(windowMatches, options) {
    if (!windowMatches.length) return [];

    const sorted = [...windowMatches].sort((a, b) => a.startSeconds - b.startSeconds);
    const clusters = [];

    for (const match of sorted) {
        const lastCluster = clusters[clusters.length - 1];
        const canExtend = lastCluster &&
            lastCluster.tuneId === match.tuneId &&
            match.startSeconds - lastCluster.lastWindowStart <= options.stepSeconds * 1.6;

        if (!canExtend) {
            clusters.push({
                tuneId: match.tuneId,
                hits: [match],
                firstWindowStart: match.startSeconds,
                lastWindowStart: match.startSeconds,
            });
            continue;
        }

        lastCluster.hits.push(match);
        lastCluster.lastWindowStart = match.startSeconds;
    }

    const clustered = clusters
        .map((cluster, index) => {
            const bestHit = cluster.hits.reduce((best, hit) => hit.score > best.score ? hit : best, cluster.hits[0]);
            const averageScore = cluster.hits.reduce((sum, hit) => sum + hit.score, 0) / cluster.hits.length;
            // Where this cluster sits in the session's audio recording, when
            // there is one. A separate clock from startSeconds/endSeconds on
            // purpose: those come from a setInterval tick that drifts and that
            // keeps counting through a microphone outage, so over three hours
            // they cannot be used to seek. Matches recorded while audio was not
            // being captured carry no stamp at all, and a cluster made only of
            // those simply has no audio to offer.
            const stamped = cluster.hits.filter(hit => typeof hit.audioSeconds === 'number');
            return {
                id: `${cluster.tuneId}-${index}-${Math.round(cluster.firstWindowStart)}`,
                tuneId: cluster.tuneId,
                settingId: bestHit.settingId,
                sourceUrl: bestHit.sourceUrl || '',
                dataset: bestHit.dataset || '',
                title: bestHit.displayName,
                startSeconds: cluster.firstWindowStart,
                endSeconds: cluster.lastWindowStart + options.windowSeconds,
                audioStartSeconds: stamped.length ? stamped[0].audioSeconds : null,
                // Where the LAST matching window ended — not a window later.
                //
                // audioSeconds is stamped at the moment the analysed window's
                // PCM is read, i.e. where that window ENDS. So the audio this
                // cluster was recognised in finishes at the last stamp, and
                // adding a window on top painted every tune through ten
                // seconds of recording the detector never looked at: the
                // coloured block on the timeline, and the "now playing" label
                // under it, both ran on past the end of the tune. The other
                // end is handled by audioAnchorSeconds below, which reaches
                // BACK into the first window rather than guessing forward.
                audioEndSeconds: stamped.length
                    ? stamped[stamped.length - 1].audioSeconds
                    : null,
                // Where playback should START for this tune, computed here
                // rather than as a fixed offset at playback time.
                //
                // audioStartSeconds is the moment the first matching window
                // ENDED, so the audio that produced the match runs from a
                // window earlier. The midpoint is the best single place to
                // land: the tune is definitely playing there, whereas the
                // window's start can still be the previous tune, and anything
                // ahead of that is audio the detector never saw.
                //
                // Persisted with the detection because it depends on the
                // window the session was recorded with — a fixed constant at
                // playback time is wrong the moment that setting changes, and
                // cannot be recovered for an already-saved session.
                audioAnchorSeconds: stamped.length
                    ? Math.max(0, stamped[0].audioSeconds - options.windowSeconds / 2)
                    : null,
                // Wall-clock span, in ms since the epoch, of the windows that
                // matched. The listening clock above STOPS while a session is
                // paused, so a break the user paused through leaves no gap in
                // it; this one does, which is what splits a session into the
                // sets it was played in (sessionSets.mjs). Null for file
                // analysis and for anything recorded before it existed.
                startedAtMs: typeof cluster.hits[0].atMs === 'number' ? cluster.hits[0].atMs : null,
                endedAtMs: typeof cluster.hits[cluster.hits.length - 1].atMs === 'number'
                    ? cluster.hits[cluster.hits.length - 1].atMs : null,
                bestScore: bestHit.score,
                averageScore,
                hits: cluster.hits.length,
                alternatives: mergeAlternatives(...cluster.hits.map(hit => hit.alternatives || [])),
                closeRival: closeRivalOf(cluster.hits),
            };
        })
        // Keep clusters with multiple hits (robust) or a single hit that
        // cleared the entry score threshold — short tunes can legitimately
        // appear in only one window when step >= window.
        .filter(cluster => cluster.hits >= options.minClusterHits || cluster.bestScore >= options.minTopScore)
        .sort((a, b) => a.startSeconds - b.startSeconds);

    return mergeAdjacentDetections(clustered, options);
}

// Merges consecutive rows of the same tune into one, however far apart they
// are: when a tune is detected, lost for a while and detected again with
// nothing else in between, the gap is assumed to be that same tune still
// playing. The row keeps the EARLIEST start — it is when the tune began — and
// takes its setting and title from the best-scoring cluster.
export function mergeConsecutiveSameTune(detections) {
    const result = [];
    for (const det of detections) {
        const prev = result[result.length - 1];
        if (!prev || prev.tuneId !== det.tuneId) {
            result.push({ ...det });
            continue;
        }
        const prevHits = prev.hits || 1;
        const detHits = det.hits || 1;
        prev.startSeconds = Math.min(prev.startSeconds, det.startSeconds);
        prev.endSeconds = Math.max(prev.endSeconds, det.endSeconds);
        // Same rule as mergeAdjacentDetections: the audio span covers every
        // merged cluster, so a row stays playable when only part of it was
        // recorded.
        prev.audioStartSeconds = minDefined(prev.audioStartSeconds, det.audioStartSeconds);
        prev.audioEndSeconds = maxDefined(prev.audioEndSeconds, det.audioEndSeconds);
        prev.audioAnchorSeconds = minDefined(prev.audioAnchorSeconds, det.audioAnchorSeconds);
        prev.startedAtMs = minDefined(prev.startedAtMs, det.startedAtMs);
        prev.endedAtMs = maxDefined(prev.endedAtMs, det.endedAtMs);
        prev.averageScore = ((prev.averageScore ?? prev.bestScore) * prevHits +
            (det.averageScore ?? det.bestScore) * detHits) / (prevHits + detHits);
        prev.hits = prevHits + detHits;
        prev.alternatives = mergeAlternatives(prev.alternatives, det.alternatives);
        prev.closeRival = mergeCloseRivals(prev.closeRival || null, det.closeRival || null, prev.hits);
        if (det.bestScore > prev.bestScore) {
            prev.bestScore = det.bestScore;
            prev.settingId = det.settingId;
            prev.sourceUrl = det.sourceUrl;
            prev.dataset = det.dataset;
            prev.title = det.title;
        }
    }
    return result;
}

// The one detection pipeline, shared by live listening and file analysis so the
// two cannot drift: cluster, drop short-lived detections, then merge
// consecutive same-tune rows. The filter runs BEFORE the merge so that a
// dropped blip in the middle of a tune lets the two halves either side of it
// become one row rather than reading as the same tune twice.
//
// `final` is true once nothing more is coming — a file fully scanned, a live
// session finished. The last entry is then no longer "the tune playing now"
// and is filtered like every other.
//
// `confirmSpanSeconds` holds back a NEW tune at the tail until its matching
// windows span at least that long (first to last), unless one of them scored
// CONFIRM_RELEASE_SCORE. The previous tune stays the current one
// meanwhile. Live listening sets it when it queries faster than the configured
// step (js/liveCadence.mjs confirmSpanSeconds): windows two seconds apart share
// eight of their ten seconds of audio, so one misleading passage produces two
// or three matching windows for the same wrong tune, and "it matched twice"
// stops meaning what it did at a five-second step. Measured on synthetic
// sessions (rust/examples/detect_sim.rs) that was the larger part of a rise in
// time spent showing a tune nobody played. Not applied when `final`.
export function buildSessionDetections(windowMatches, options, { final = false, confirmSpanSeconds = 0 } = {}) {
    return buildLiveDetections(windowMatches, options, { final, confirmSpanSeconds }).detections;
}

// buildSessionDetections plus the tune the analysis HEARD most recently,
// which differs from the tail of `detections` while a new tune is held back.
//
// Live listening biases each window toward that heard tune, not toward the
// one on screen. Biasing toward the screen fed the hold: while a new tune was
// held back the old one was still the tail, so the next window was promoted
// back to the old tune, the new tune's run was broken, and it was never
// released. On the real session (test/bench/scoreTaggedSession.mjs) that kept
// a tune off screen for its whole length (The Glen Cottage, shown as nothing
// for 100 s), and an unplayed tune was on screen 3 % of the time; biased
// toward what was heard, 1 %.
export function buildLiveDetections(windowMatches, options, { final = false, confirmSpanSeconds = 0 } = {}) {
    const filtered = filterShortPastDetections(
        clusterDetections(windowMatches, options),
        MIN_PAST_DETECTION_SECONDS,
        { keepLast: !final, options },
    );
    const merged = mergeConsecutiveSameTune(filtered);
    const heardTuneId = merged.length ? merged[merged.length - 1].tuneId : null;
    if (final || !(confirmSpanSeconds > 0) || merged.length < 2) return { detections: merged, heardTuneId };
    const tail = merged[merged.length - 1];
    // endSeconds is the last window's start plus a whole window.
    const span = tail.endSeconds - options.windowSeconds - tail.startSeconds;
    if (span >= confirmSpanSeconds || tail.bestScore >= CONFIRM_RELEASE_SCORE) return { detections: merged, heardTuneId };
    // Keep an early title through weaker windows of this same run. Looking
    // only at the contiguous tail avoids carrying confidence across a change.
    for (let i = windowMatches.length - 1; i >= 0; i--) {
        const match = windowMatches[i];
        if (match.tuneId !== heardTuneId || match.startSeconds < tail.startSeconds) break;
        if (match.releaseLiveTitle) return { detections: merged, heardTuneId };
    }
    return { detections: merged.slice(0, -1), heardTuneId };
}

// The window matches that would have produced a stored tune list, for
// continuing a session that was closed (its own matches are local resume
// state, dropped at Close). Windows one step apart from each tune's start to
// its last window, so clusterDetections() rebuilds the same rows: same tune,
// setting, start and end, and the same audio and wall-clock spans, which are
// interpolated across the windows from the row's own ends. At least two
// windows per tune, so a row the list kept is never dropped as a lone weak
// match.
export function windowMatchesFromTunes(tunes, options) {
    const step = Math.max(0.5, Number(options && options.stepSeconds) || 5);
    const windowSeconds = Number(options && options.windowSeconds) || 10;
    const lerp = (a, b, f) => (typeof a === 'number' && typeof b === 'number') ? a + (b - a) * f
        : (typeof a === 'number' ? a : null);
    const matches = [];
    for (const tune of tunes || []) {
        if (!tune || tune.tuneId == null || typeof tune.startSeconds !== 'number') continue;
        const start = tune.startSeconds;
        const end = typeof tune.endSeconds === 'number' ? tune.endSeconds : start + windowSeconds;
        const last = Math.max(start, end - windowSeconds);
        const times = [];
        for (let t = start; t < last; t += step) times.push(t);
        times.push(last);
        if (times.length < 2) times.push(last);
        times.forEach((t, i) => {
            const f = times.length > 1 ? i / (times.length - 1) : 0;
            matches.push({
                tuneId: tune.tuneId,
                settingId: tune.settingId,
                sourceUrl: tune.sourceUrl || '',
                dataset: tune.dataset || '',
                displayName: tune.title,
                score: typeof tune.bestScore === 'number' ? tune.bestScore : 0,
                alternatives: i === 0 ? (tune.alternatives || []) : [],
                startSeconds: t,
                audioSeconds: lerp(tune.audioStartSeconds, tune.audioEndSeconds, f),
                atMs: lerp(tune.startedAtMs, tune.endedAtMs, f),
            });
        });
    }
    return matches;
}

export function normaliseQueryResults(results, options) {
    if (!results || !results.length) return null;
    const best = results[0];
    if (!best.setting || !best.setting.tune_id || best.score < options.minTopScore) {
        return null;
    }

    const alternatives = results
        .slice(0, options.maxAlternatives)
        .map(result => ({
            tuneId: result.setting ? result.setting.tune_id : null,
            settingId: result.setting_id != null ? String(result.setting_id) : '',
            sourceUrl: result.setting ? (result.setting.source_url || '') : '',
            dataset: result.setting ? (result.setting.dataset || '') : '',
            title: utils.parseDisplayableName(result.display_name || 'Unknown tune'),
            score: result.score || 0,
        }));

    return {
        tuneId: best.setting.tune_id,
        settingId: best.setting_id != null ? String(best.setting_id) : '',
        sourceUrl: best.setting ? (best.setting.source_url || '') : '',
        dataset: best.setting ? (best.setting.dataset || '') : '',
        displayName: utils.parseDisplayableName(best.display_name),
        score: best.score,
        alternatives,
    };
}
