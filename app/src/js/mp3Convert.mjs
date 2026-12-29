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

const MONO_KBPS = [96, 112, 128];
const STEREO_KBPS = [128, 160, 192];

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

// Not below the original's own rate until the top one, stepped down only where
// the result would be too large to keep.
export function convertKbps(bitsPerSecond, channelCount, seconds = 0, maxBytes = Infinity) {
    const rates = channelCount > 1 ? STEREO_KBPS : MONO_KBPS;
    const source = Number(bitsPerSecond) / 1000;
    let at = Number.isFinite(source) && source > 0 ? rates.findIndex(r => r >= source) : -1;
    if (at === -1) at = rates.length - 1;
    while (at > 0 && rates[at] * 125 * seconds > maxBytes) at--;
    return rates[at];
}

// Whether audio of `actual` seconds can be all of a recording of `expected`.
export function sameLength(actual, expected) {
    return actual > 0 && Math.abs(actual - expected) <= Math.max(2, expected * 0.01);
}

// Resolves { result, seconds }, `result` being whatever the encoder's finish()
// gives. createEncoder({ sampleRate, kbps, channels }) -> { encode(left, right?),
// finish(), close() }, all of which may be async.
export async function convertBuffer(buffer, {
    createEncoder, bitsPerSecond, maxBytes = Infinity, onProgress = null, isCancelled = () => false,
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
        sampleRate: rate, channels: count, kbps: convertKbps(bitsPerSecond, count, seconds, maxBytes),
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
