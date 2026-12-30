// A streaming MP3 encoder, mono unless told otherwise, over lamejs's Mp3Encoder (passed in, so node
// tests and the worker share this exact code).
//
// encode(left, right) takes float samples in [-1, 1], `right` only for stereo; finish() flushes and returns the
// encoded bytes as an array of Uint8Arrays (copies — lamejs reuses its output
// buffer between calls).

// lamejs works in multiples of one MP3 frame's samples.
const BLOCK = 1152 * 16;

export function floatToInt16(samples, out = new Int16Array(samples.length)) {
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i] > 1 ? 1 : samples[i] < -1 ? -1 : samples[i];
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
}

function copy(bytes) {
    return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export function createMp3Encoder(Mp3Encoder, { sampleRate, kbps, channels = 1 }) {
    const lame = new Mp3Encoder(channels, sampleRate, kbps);
    const chunks = [];
    let bytes = 0;
    const blocks = [new Int16Array(BLOCK), new Int16Array(BLOCK)];
    return {
        encode(...samples) {
            for (let i = 0; i < samples[0].length; i += BLOCK) {
                const pcm = samples.slice(0, channels).map((s, c) => {
                    const slice = s.subarray(i, Math.min(s.length, i + BLOCK));
                    return floatToInt16(slice, slice.length === BLOCK ? blocks[c] : new Int16Array(slice.length));
                });
                const out = lame.encodeBuffer(...pcm);
                if (out.length) { chunks.push(copy(out)); bytes += out.length; }
            }
        },
        finish() {
            const out = lame.flush();
            if (out.length) { chunks.push(copy(out)); bytes += out.length; }
            return chunks;
        },
        get bytes() { return bytes; },
    };
}
