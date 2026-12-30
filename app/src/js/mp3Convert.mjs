// Converting an imported recording to MP3.
//
// An imported M4A, WAV, FLAC or Ogg is only a file when it is whole: a piece
// from its middle cannot be decoded. So it cannot have line marking beyond
// MAX_WHOLE_SECONDS (js/recordingPosition.mjs), and over Dropbox all of it is
// downloaded before a note plays. Any piece of an MP3 is playable by itself.
//
// Unlike the session export (js/sessionExport.mjs) this keeps stereo: it
// REPLACES the stored audio, so it must not throw away what an export may.
//
// Pure: the decoded audio and the encoder are passed in.

import { mixToMono, ExportCancelled } from './sessionExport.mjs';

// Encoded, and copied out of the decoded audio, this much at a time.
export const CONVERT_BLOCK_SECONDS = 10;

// The last of each is used; the others only where that would not fit. Not
// derived from the original's own rate: this is a second lossy encoding, and
// MP3 needs more bits than AAC or Opus for the same sound.
const MONO_KBPS = [96, 128];
const STEREO_KBPS = [128, 160, 192];

const sizeOf = (kbps, seconds) => kbps * 125 * seconds;

// Judged on every STRIDEth sample: three hours is half a billion of them.
const STRIDE = 97;
const SILENT_RMS = 1e-5;
const SAME_RMS = 1e-4;

function strideRms(length, at) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < length; i += STRIDE) { const v = at(i); sum += v * v; n++; }
    return n ? Math.sqrt(sum / n) : 0;
}

// Which channels to encode: [0, 1] for real stereo, one index where the other
// is dead (iOS) or the two are the same, null for a mix of more than two.
export function channelsToKeep(channels) {
    if (channels.length === 1) return [0];
    if (channels.length !== 2) return null;
    const [l, r] = channels;
    const left = strideRms(l.length, i => l[i]);
    const right = strideRms(r.length, i => r[i]);
    if (right <= SILENT_RMS) return [0];
    if (left <= SILENT_RMS) return [1];
    return strideRms(l.length, i => l[i] - r[i]) <= SAME_RMS ? [0] : [0, 1];
}

export function convertKbps(channelCount, seconds = 0, maxBytes = Infinity) {
    const rates = channelCount > 1 ? STEREO_KBPS : MONO_KBPS;
    let at = rates.length - 1;
    while (at > 0 && sizeOf(rates[at], seconds) > maxBytes) at--;
    return rates[at];
}

// Before decoding nobody knows whether the recording is really stereo, so this
// is the most it can come to; and the least, which has to fit for it to be
// worth starting.
export function largestMp3Bytes(seconds, maxBytes = Infinity) {
    return sizeOf(convertKbps(2, seconds, maxBytes), seconds);
}
export function smallestMp3Bytes(seconds) {
    return sizeOf(MONO_KBPS[0], seconds);
}

// The whole recording is decoded at once: about 1.4 GB for an hour of stereo,
// which a phone may not have. The limit is a guess, not measured on one.
export const HEAVY_SECONDS = 60 * 60;
export function isHeavyToConvert(seconds, handheld) {
    return handheld && seconds > HEAVY_SECONDS;
}

// Whether audio of `actual` seconds is all of a recording of `expected`. An
// absolute tolerance: both come from decoding the same file, so they agree
// however long it is, and 1 % of an evening is several tunes.
export const LENGTH_TOLERANCE_SECONDS = 1;
export function sameLength(actual, expected) {
    return actual > 0 && Math.abs(actual - expected) <= LENGTH_TOLERANCE_SECONDS;
}

// --- checking the result ----------------------------------------------------

const FRAME_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const FRAME_RATES = [44100, 48000, 32000];
const FRAME_SAMPLES = 1152;
const READ_BYTES = 1024 * 1024;
// The encoder's own delay and padding are under three frames (0.08 s).
const ENCODED_TOLERANCE_SECONDS = 0.25;
// Decoded again at the start, the middle and the end: about five seconds each.
const SAMPLE_FRAMES = 200;

// Bytes and seconds of the MPEG-1 layer III frame starting at `at`, or null.
function frameAt(bytes, at) {
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xfe) !== 0xfa) return null;
    const kbps = FRAME_KBPS[bytes[at + 2] >> 4];
    const rate = FRAME_RATES[(bytes[at + 2] >> 2) & 3];
    if (!kbps || !rate) return null;
    return { bytes: Math.floor(144 * kbps * 1000 / rate) + ((bytes[at + 2] >> 1) & 1), seconds: FRAME_SAMPLES / rate };
}

// Walks EVERY frame of an MP3 this app encoded, a megabyte at a time. `offsets`
// is where each starts; `complete` is false when the frames do not run, whole
// and unbroken, from the first byte to the last.
export async function measureMp3(blob) {
    const offsets = [];
    let seconds = 0;
    let at = 0;
    let base = 0;
    let bytes = new Uint8Array(0);
    while (at < blob.size) {
        if (at + 4 > base + bytes.length) {
            base = at;
            bytes = new Uint8Array(await blob.slice(at, at + READ_BYTES).arrayBuffer());
        }
        const frame = bytes.length - (at - base) >= 4 ? frameAt(bytes, at - base) : null;
        if (!frame || at + frame.bytes > blob.size) return { seconds, offsets, complete: false };
        offsets.push(at);
        seconds += frame.seconds;
        at += frame.bytes;
    }
    return { seconds, offsets, complete: offsets.length > 0 };
}

// Throws unless `blob` is a whole MP3 of `seconds`. What it guards is the only
// other copy of the recording being deleted.
export async function verifyMp3(blob, seconds, decode) {
    const { seconds: encoded, offsets, complete } = await measureMp3(blob);
    if (!complete || Math.abs(encoded - seconds) > ENCODED_TOLERANCE_SECONDS) {
        throw new Error('the MP3 is not complete');
    }
    const last = Math.max(0, offsets.length - SAMPLE_FRAMES);
    for (const first of new Set([0, Math.floor(last / 2), last])) {
        const count = Math.min(SAMPLE_FRAMES, offsets.length - first);
        const heard = await decode(blob.slice(offsets[first], offsets[first + count] || blob.size));
        // A decoder may drop a few frames at each end of a cut.
        if (!(heard && heard.duration >= count * (encoded / offsets.length) * 0.8)) {
            throw new Error('the MP3 could not be read back');
        }
    }
}

// Resolves { result, seconds }, `result` being whatever the encoder's finish()
// gives. createEncoder({ sampleRate, kbps, channels }) -> { encode(left, right?),
// finish(), close() }, all of which may be async.
export async function convertBuffer(buffer, {
    createEncoder, maxBytes = Infinity, onProgress = null, isCancelled = () => false,
}) {
    const channels = [];
    for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));
    const total = channels.length ? channels[0].length : 0;
    if (!total) throw new Error('the recording decoded to nothing');
    const rate = buffer.sampleRate;
    const seconds = total / rate;
    const keep = channelsToKeep(channels);
    const count = keep ? keep.length : 1;
    const encoder = await createEncoder({
        sampleRate: rate, channels: count, kbps: convertKbps(count, seconds, maxBytes),
    });
    try {
        const block = Math.round(CONVERT_BLOCK_SECONDS * rate);
        for (let from = 0; from < total; from += block) {
            if (isCancelled()) throw new ExportCancelled();
            const to = Math.min(total, from + block);
            // slice() copies, so a block can be transferred to a worker.
            const out = keep ? keep.map(c => channels[c].slice(from, to))
                : [mixToMono(channels.map(c => c.subarray(from, to)))];
            await encoder.encode(...out);
            if (onProgress) onProgress(to / rate, seconds);
        }
        if (isCancelled()) throw new ExportCancelled();
        return { result: await encoder.finish(), seconds };
    } finally {
        if (encoder.close) encoder.close();
    }
}
