// Makes a stored recording smaller by encoding it again at a lower bitrate, in
// the iOS app (ios/App/App/AACResampler.swift does the audio).
//
// Piece for piece: every stored minute comes back as the same minute, so the
// tune positions, the breaks and the parts stay as they are. All of it is made
// before anything stored is touched; until then a cancel, an error or iOS
// ending the app leaves the recording as it was.
import eventBus from '@/eventBus.js';
import { conversion, enter, exclusively } from '@/services/mp3Conversion.js';
import { decodeBlob } from '@/services/sessionExport.js';
import {
    IOS_BITRATE_CHOICES_KBPS, bytesPerHour, canShrink, formatBytes, headroomBytes, readManifest, readSegment,
    replaceWithSmaller,
} from '@/services/sessionAudioStore.js';
import { syncDropbox } from '@/services/dropbox.js';

// { plugin, readFile(path) -> ArrayBuffer, capturing() }
let native = null;
export function useNativeShrinker(shrinker) { native = shrinker; }

const secondsOf = manifest => manifest.segments.reduce((n, s) => n + s.durationSeconds, 0);

// The rate the stored audio really has.
export function currentKbps(manifest) {
    const seconds = secondsOf(manifest);
    return seconds > 0 ? manifest.bytes * 8 / seconds / 1000 : 0;
}

export function sizeAt(manifest, kbps) { return bytesPerHour(kbps) * secondsOf(manifest) / 3600; }

// The rates that would make it clearly smaller, or none where it cannot be done.
export function shrinkChoices(manifest) {
    if (!native || !canShrink(manifest)) return [];
    return IOS_BITRATE_CHOICES_KBPS.filter(kbps => kbps <= currentKbps(manifest) * 0.85);
}

async function base64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
}

// Whether `next` follows `segment` in the same continuous stretch of audio.
function follows(segment, next) {
    return !!next && next.trackIndex === segment.trackIndex &&
        Math.abs(next.startSeconds - segment.startSeconds - segment.durationSeconds) < 0.01;
}

async function shrink(sessionId, kbps) {
    enter('preparing');
    const manifest = await readManifest(sessionId);
    if (!shrinkChoices(manifest).includes(kbps)) throw new Error('it cannot be made smaller on this device');
    if (native.capturing()) throw new Error('stop listening first');
    // Twice: as the files it is made in, and stored, before the old audio goes.
    const wanted = sizeAt(manifest, kbps) * 2.1;
    const room = await headroomBytes();
    if (room !== null && room < wanted) {
        throw new Error(`it needs ${formatBytes(wanted)} of free storage while it works`);
    }

    const segments = [...manifest.segments].sort((a, b) => a.trackIndex - b.trackIndex || a.startSeconds - b.startSeconds);
    await native.plugin.begin({ bitsPerSecond: kbps * 1000 });
    try {
        enter('encoding');
        conversion.total = segments.length;
        let paths = [];
        for (let i = 0; i < segments.length; i++) {
            const stored = await readSegment(sessionId, segments[i].index);
            if (!stored || !stored.blob || stored.blob.size !== segments[i].bytes) {
                throw new Error('part of the recording could not be read');
            }
            const data = await base64(stored.blob);
            paths = (await native.plugin.append({ data, endRun: !follows(segments[i], segments[i + 1]) })).paths;
            conversion.done = i + 1;
            enter('encoding');
        }
        if (paths.length !== segments.length) throw new Error('part of the recording could not be converted');

        enter('verifying');
        const read = i => native.readFile(paths[i]);
        for (const i of new Set([0, segments.length >> 1, segments.length - 1])) {
            const heard = await decodeBlob(new Blob([await read(i)], { type: 'audio/aac' }));
            if (!(heard.duration >= segments[i].durationSeconds * 0.8 - 0.1)) {
                throw new Error('the new recording could not be read back');
            }
        }

        enter('saving');
        await replaceWithSmaller(sessionId, manifest, segments.map((s, i) => ({ index: s.index, read: () => read(i) })), {
            bitsPerSecond: kbps * 1000,
            onPiece: () => enter('saving'),
            beforeCommit: () => enter('finishing'),
        });
    } finally {
        await native.plugin.end().catch(() => {});
    }
    eventBus.$emit('sessionAudioReplaced', { sessionId });
    return true;
}

// Resolves true, or false when cancelled.
export async function shrinkRecording(sessionId, kbps) {
    const start = { stage: 'preparing', shrinking: true };
    if (!await exclusively(sessionId, start, () => shrink(sessionId, kbps))) return false;
    try { Promise.resolve(syncDropbox()).catch(() => {}); } catch (e) { /* next pass */ }
    return true;
}
