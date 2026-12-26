// Which microphone is being used, as far as the browser will say. Pure.
//
// The reason to show it: a Bluetooth headset that is merely connected can
// take over as the input, and on iOS that switches the whole audio route to
// the hands-free profile — narrowband (8 or 16 kHz) audio with the headset's
// own voice processing. Detection on that is much worse, and nothing else on
// screen says it happened.
//
// Two pieces of evidence, either of which is enough:
// - the track's label, which on iOS is "iPhone Microphone" for the built-in
//   one and the device's own name ("AirPods Pro", "Bose QC45") for Bluetooth;
// - the sample rate: the hands-free profile delivers 16 kHz or less, which no
//   built-in phone or laptop microphone does.
//
// A label can be empty (no permission yet, or a browser that will not say),
// and an unrecognised name is not called Bluetooth on its own. The rate check
// is what catches a headset whose name does not look like one.

const BLUETOOTH_NAME = /bluetooth|airpods|beats|headset|hands-?free|\bhfp\b|buds\b|bose|jabra|sony wh|sony wf/i;
const BUILT_IN_NAME = /iphone|ipad|built-?in|internal|macbook|default/i;

// The hands-free profile's wideband rate. Anything at or below this is a
// telephone-quality route, not a music-capable microphone.
export const NARROWBAND_MAX_HZ = 16000;

// settings: { label, sampleRate } as recorded from the capture track.
// Returns { name, bluetooth, narrowband }. name is '' when unknown.
export function describeMicInput(settings) {
    const name = (settings && typeof settings.label === 'string') ? settings.label.trim() : '';
    const rate = settings && settings.sampleRate;
    const narrowband = typeof rate === 'number' && rate > 0 && rate <= NARROWBAND_MAX_HZ;
    const namedBluetooth = !!name && BLUETOOTH_NAME.test(name) && !BUILT_IN_NAME.test(name);
    return { name, bluetooth: namedBluetooth || narrowband, narrowband };
}

// What to say when that microphone is delivering no sound at all. Naming it is
// the point: "BlackHole 2ch" explains itself, "no sound" does not.
export function silentInputMessage(settings) {
    const { name, bluetooth } = describeMicInput(settings);
    const from = name ? `\u201c${name}\u201d` : 'the microphone';
    if (bluetooth) {
        return `No sound from ${from}. A Bluetooth headset seems to be in use as the microphone: `
            + 'disconnect it to use the built-in one.';
    }
    return `No sound from ${from}. Check that it is not muted, and that it is the microphone `
        + 'selected in your browser or system settings.';
}
