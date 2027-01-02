// Minimal PCM mono WAV encoder.

// The 44 bytes in front of `dataSize` bytes of mono samples: signed 16-bit, or
// unsigned 8-bit for one byte each.
export function wavHeader(dataSize, sampleRate, bytesPerSample = 2) {
    const buffer = new ArrayBuffer(44);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    // RIFF header
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    // fmt chunk
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // chunk size
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
    view.setUint16(32, bytesPerSample, true); // block align
    view.setUint16(34, bytesPerSample * 8, true); // bits per sample
    // data chunk
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);
    return buffer;
}

// For exporting recorded clips as test data. Input is Float32 samples in
// [-1, 1] at `sampleRate` Hz.
export function encodeWav(float32, sampleRate) {
    const view = new DataView(new ArrayBuffer(float32.length * 2));

    // Samples (clamped, scaled to int16)
    let offset = 0;
    for (let i = 0; i < float32.length; i++) {
        let s = Math.max(-1, Math.min(1, float32[i]));
        s = s < 0 ? s * 0x8000 : s * 0x7fff;
        view.setInt16(offset, s, true);
        offset += 2;
    }

    return new Blob([wavHeader(view.byteLength, sampleRate), view], { type: 'audio/wav' });
}

// Filesystem-safe slug for a clip filename.
export function slugify(s) {
    return (s || 'clip')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'clip';
}
