// Which microphone is in use (src/js/micInput.mjs): the Bluetooth warning.

import assert from 'node:assert/strict';

import { describeMicInput, silentInputMessage } from '../src/js/micInput.mjs';

let passed = 0;
function check(label, fn) {
    fn();
    passed++;
    void label;
}

check('the iPhone\'s own microphone is not Bluetooth', () => {
    assert.deepEqual(describeMicInput({ label: 'iPhone Microphone', sampleRate: 48000 }),
        { name: 'iPhone Microphone', bluetooth: false, narrowband: false });
});

check('a headset is recognised by its name', () => {
    assert.equal(describeMicInput({ label: 'AirPods Pro', sampleRate: 48000 }).bluetooth, true);
    assert.equal(describeMicInput({ label: 'Jabra Evolve 65', sampleRate: 48000 }).bluetooth, true);
});

check('a hands-free sample rate means Bluetooth whatever the name says', () => {
    const out = describeMicInput({ label: 'Living room speaker', sampleRate: 16000 });
    assert.equal(out.bluetooth, true);
    assert.equal(out.narrowband, true);
    assert.equal(describeMicInput({ label: '', sampleRate: 8000 }).bluetooth, true);
});

check('an unrecognised name at full rate is not called Bluetooth', () => {
    assert.equal(describeMicInput({ label: 'Scarlett 2i2 USB', sampleRate: 48000 }).bluetooth, false);
});

check('nothing known is unknown, not Bluetooth', () => {
    assert.deepEqual(describeMicInput(null), { name: '', bluetooth: false, narrowband: false });
    assert.deepEqual(describeMicInput({}), { name: '', bluetooth: false, narrowband: false });
});

check('a silent microphone is named, and a headset is called one', () => {
    assert.match(silentInputMessage({ label: 'BlackHole 2ch (Virtual)', sampleRate: 48000 }), /BlackHole 2ch.*selected/);
    assert.match(silentInputMessage({ label: 'AirPods Pro', sampleRate: 48000 }), /AirPods Pro.*disconnect/);
    assert.match(silentInputMessage({}), /^No sound from the microphone\./);
});

console.log(`micInput: ${passed} tests passed`);
