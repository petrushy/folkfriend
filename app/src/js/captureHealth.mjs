// How microphone sound is collected, and how much of it goes missing.
//
// Why (December 2026): at a session an iPad 10.5 jumped between unplayed tunes
// all evening while a newer iPad beside it worked. Sound was collected by a
// ScriptProcessorNode, whose handler runs on the MAIN thread. A buffer that
// thread is too busy to take is dropped, silently, and the remaining pieces
// were searched as if they were continuous. Measured on the clean clips
// (rust/wavs): losing 10 % costs nothing, 40 % gives a wrong tune ≥ 0.40 in
// 9–18 % of windows, 60 % in 55–73 %, i.e. random tunes with believable scores.
//
// So sound is collected in an AudioWorklet, on the audio thread, whose messages
// queue while the main thread is busy instead of being dropped; and what
// arrives is compared with the clock, whichever way it was collected.

export const CHUNK_SAMPLES = 1024;

// Above this share missing, a window is not searched. Between the 20 % that
// did little harm and the 40 % that did, on clean solo clips; a noisy room
// will be less forgiving. Not measured on a device.
export const MAX_AUDIO_LOSS = 0.3;

// Too little audio to compare with a clock: one late buffer would decide it.
const MIN_MEASURED_SECONDS = 2;

const WORKLET_NAME = 'folkfriend-capture';

// Runs in the AudioWorkletGlobalScope. Date.now() there is the time on the
// AUDIO thread, so a busy main thread does not make a chunk look late.
export const WORKLET_SOURCE = `
class FolkFriendCapture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.chunk = new Float32Array(${CHUNK_SAMPLES});
        this.filled = 0;
        this.open = true;
        this.port.onmessage = () => { this.open = false; };
    }
    process(inputs) {
        const input = inputs[0] && inputs[0][0];
        if (!input) return this.open;
        let read = 0;
        while (read < input.length) {
            const n = Math.min(input.length - read, this.chunk.length - this.filled);
            this.chunk.set(input.subarray(read, read + n), this.filled);
            this.filled += n;
            read += n;
            if (this.filled === this.chunk.length) {
                const samples = this.chunk;
                this.chunk = new Float32Array(${CHUNK_SAMPLES});
                this.filled = 0;
                this.port.postMessage({ samples, at: Date.now() }, [samples.buffer]);
            }
        }
        return this.open;
    }
}
registerProcessor('${WORKLET_NAME}', FolkFriendCapture);
`;

/**
 * A capture node on the audio thread, calling onChunk(samples, atMs). Rejects
 * where the browser cannot do it; the caller then falls back.
 *
 * The module is inlined and loaded from a blob, not a file: a file missing
 * from the offline cache would be answered with index.html.
 */
export async function createWorkletCapture(context, onChunk) {
    if (!context.audioWorklet || typeof AudioWorkletNode !== 'function') {
        throw new Error('not supported by this browser');
    }
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
    try {
        await context.audioWorklet.addModule(url);
    } finally {
        URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(context, WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        // As the ScriptProcessorNode had it: whatever arrives is mixed to one.
        channelCount: 1,
        channelCountMode: 'explicit',
    });
    node.port.onmessage = event => onChunk(event.data.samples, event.data.at);
    return node;
}

/**
 * The share of sound missing from a run of chunks, 0..1, or null when there is
 * too little to judge. `chunks` is [{ samples, at, afterBreak }]: a chunk's
 * length in samples and when it ended, in ms. The gap before an `afterBreak`
 * chunk is not counted: the microphone was closed or the app in the background.
 */
export function audioLoss(chunks, sampleRate) {
    if (!(sampleRate > 0)) return null;
    let expected = 0;
    let delivered = 0;
    for (let i = 1; i < chunks.length; i++) {
        if (chunks[i].afterBreak) continue;
        expected += (chunks[i].at - chunks[i - 1].at) / 1000;
        delivered += chunks[i].samples / sampleRate;
    }
    // Chunks handed over in a burst, a clock set back: nothing to compare.
    if (Math.max(expected, delivered) < MIN_MEASURED_SECONDS || !(expected > 0)) return null;
    return Math.max(0, 1 - delivered / expected);
}

// ---- what the last listening was like, for Settings -----------------------

// A pause shorter than this belongs to the same evening.
const SAME_LISTENING_MS = 30 * 60 * 1000;

export function newCaptureStats(now) {
    return {
        startedAt: now, updatedAt: now, method: '', methodNote: '',
        windows: 0, skipped: 0, lossSum: 0, worstLoss: 0,
        analyses: 0, analysisMsSum: 0, slowestMs: 0,
    };
}

export function continueCaptureStats(stats, now) {
    const age = stats ? now - stats.updatedAt : Infinity;
    return age >= 0 && age < SAME_LISTENING_MS ? stats : newCaptureStats(now);
}

export function describeCaptureStats(stats) {
    if (!stats || !stats.windows) return null;
    const percent = x => `${Math.round(100 * x)} %`;
    const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
    return {
        method: stats.method === 'worklet'
            ? 'on its own audio thread'
            : `on the main thread${stats.methodNote ? ` (${stats.methodNote})` : ''}`,
        loss: `${percent(stats.lossSum / stats.windows)} on average, ${percent(stats.worstLoss)} at worst`,
        skipped: `${stats.skipped} of ${stats.windows} checks skipped for missing sound`,
        analysis: stats.analyses
            ? `${seconds(stats.analysisMsSum / stats.analyses)} on average, ${seconds(stats.slowestMs)} at worst`
            : 'not measured',
    };
}
