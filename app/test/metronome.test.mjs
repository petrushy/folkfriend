// The metronome's rules (src/js/metronome.mjs): meters, tempo, and above all
// that every click in the file is where it should be.
//
// Run with:  node app/test/metronome.test.mjs
import assert from 'node:assert/strict';
import {
    METERS, SAMPLE_RATE, FILE_SECONDS, parseMeter, beatName, bpmForBar, clampBpm, cleanSettings,
    clickTimes, renderBars, metronomeFile, tempos, bpmAt, lastClick, DEFAULT_SETTINGS,
} from '../src/js/metronome.mjs';
import { encodeWav } from '../src/js/wav.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) {
        failed++;
        console.error(`  ✗ ${name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e}`);
    }
}

// Where clicks start: a sound after at least 20 ms of silence.
function onsets(samples) {
    const found = [];
    let quiet = Infinity;
    samples.forEach((v, i) => {
        if (v !== 128) { if (quiet > 0.02 * SAMPLE_RATE) found.push(i); quiet = 0; } else quiet++;
    });
    return found;
}

await test('every listed meter is understood and keeps its name', () => {
    for (const name of METERS) assert.equal(parseMeter(name).name, name);
});

await test('meters divide into the beats players feel', () => {
    const beats = name => parseMeter(name).beats;
    assert.deepEqual(beats('4/4'), [1, 1, 1, 1]);
    assert.deepEqual(beats('6/8'), [3, 3]);
    assert.deepEqual(beats('9/8'), [3, 3, 3]);
    assert.deepEqual(beats('12/8'), [3, 3, 3, 3]);
    assert.deepEqual(beats('3/8'), [1, 1, 1]);
    assert.deepEqual(beats('2+2+3/16'), [2, 2, 3]);
    assert.equal(parseMeter('C').name, '4/4');
    assert.equal(parseMeter('C|').name, '2/2');
    for (const bad of ['none', '', undefined, '4/4 3/4', '0/4', '3/8+3/8+2/8']) assert.equal(parseMeter(bad), null);
});

await test('the tempo says which note it counts', () => {
    assert.equal(beatName(parseMeter('4/4')), 'quarter note');
    assert.equal(beatName(parseMeter('2/2')), 'half note');
    assert.equal(beatName(parseMeter('6/8')), 'dotted quarter note');
    assert.equal(beatName(parseMeter('2+2+3/16')), 'eighth note');
});

await test('a bar length gives the tempo', () => {
    assert.equal(bpmForBar(parseMeter('4/4'), 2000), 120);
    assert.equal(bpmForBar(parseMeter('C|'), 2000), 60);
    assert.equal(bpmForBar(parseMeter('6/8'), 1000), 120);
    assert.equal(bpmForBar(parseMeter('4/4'), null), null);
    assert.equal(clampBpm(5), 30);
    assert.equal(clampBpm(null), null);
});

await test('damaged saved settings fall back, and older ones gain the rest', () => {
    for (const bad of [null, { meter: 'x', bpm: 'y', ramp: { on: 1, step: -2, bars: 'z', max: null } }]) {
        assert.deepEqual(cleanSettings(bad), DEFAULT_SETTINGS);
    }
    assert.deepEqual(cleanSettings({ meter: '6/8', bpm: 117 }), { ...DEFAULT_SETTINGS, meter: '6/8', bpm: 117 });
    assert.equal(cleanSettings({ ramp: { step: 999 } }).ramp.step, 50);
});

const speedUp = (bpm, step, bars, max, meter = '4/4') => ({ meter, bpm, ramp: { on: true, step, bars, max } });

await test('speeding up starts at the main tempo and stops at the top', () => {
    assert.deepEqual(tempos(speedUp(100, 10, 4, 125)), [100, 110, 120, 125]);
    assert.deepEqual(tempos(speedUp(100, 10, 4, 90)), [100]);
    assert.deepEqual(tempos(DEFAULT_SETTINGS), [60]);
});

await test('speeding up: every click of every bar, across each change of tempo', async () => {
    const settings = speedUp(200, 7, 3, 220, '3/4');
    const { wav, sections, next } = metronomeFile(settings);
    const found = onsets(new Uint8Array(await wav.arrayBuffer(), 44));
    const want = [200, 207, 214].flatMap(bpm => Array(9).fill(bpm)).concat(Array(300).fill(220));
    want.forEach((bpm, i) => {
        const gap = SAMPLE_RATE * 60 / bpm;
        assert.ok(Math.abs(found[i + 1] - found[i] - gap) <= 2, `click ${i}: ${found[i + 1] - found[i]} for ${gap}`);
    });
    assert.deepEqual(sections.map(s => s.bpm), [200, 207, 214, 220]);
    assert.equal(bpmAt(sections, 0), 200);
    assert.equal(bpmAt(sections, sections[1].at + 0.01), 207);
    assert.equal(bpmAt(sections, 1e6), 220);
    // Then the top tempo alone, looped.
    const end = metronomeFile(settings, next);
    assert.deepEqual([end.sections, end.next], [[{ at: 0, bpm: 220 }], null]);
});

await test('a slow rise is split into files that miss and repeat no tempo', () => {
    const settings = speedUp(40, 1, 32, 200);
    const played = [];
    let index = 0, files = 0;
    while (index !== null) {
        const file = metronomeFile(settings, index);
        assert.ok(file.wav.size < 50e6, `${file.wav.size} bytes`);
        played.push(...file.sections.map(s => s.bpm));
        index = file.next;
        assert.ok(++files < 20);
    }
    assert.ok(files > 2);
    assert.equal(played.pop(), 200);
    assert.deepEqual(played.filter((bpm, i) => bpm !== played[i - 1]), tempos(settings).slice(0, played.length));
});

await test('rounding never accumulates: click 10,000 is within half a sample', () => {
    const { clicks } = clickTimes(parseMeter('4/4'), 97, 2501);
    assert.ok(Math.abs(clicks[10000].sample - 10000 * SAMPLE_RATE * 60 / 97) <= 0.5);
});

await test('the whole file ticks evenly, joins included, at awkward tempos', async () => {
    for (const [name, bpm] of [['4/4', 97], ['6/8', 113], ['3/4', 300], ['2+2+3/16', 211]]) {
        const meter = parseMeter(name);
        const wav = await metronomeFile({ ...DEFAULT_SETTINGS, meter: name, bpm }).wav.arrayBuffer();
        const view = new DataView(wav);
        assert.equal(view.getUint32(40, true), wav.byteLength - 44);
        assert.ok(Math.abs((wav.byteLength - 44) / SAMPLE_RATE - FILE_SECONDS) < 65);
        const found = onsets(new Uint8Array(wav, 44));
        const unit = SAMPLE_RATE * 60 / bpm / meter.beatUnits;
        for (let i = 1; i < found.length; i++) {
            const want = meter.beats[(i - 1) % meter.beats.length] * unit;
            assert.ok(Math.abs(found[i] - found[i - 1] - want) <= 2, `${name} click ${i}: ${found[i] - found[i - 1]} for ${want}`);
        }
        // And over the hour, under three milliseconds out.
        const bars = Math.floor((found.length - 1) / meter.beats.length);
        const exact = bars * meter.beats.reduce((a, b) => a + b, 0) * unit;
        assert.ok(Math.abs(found[bars * meter.beats.length] - found[0] - exact) < SAMPLE_RATE * 0.003);
    }
});

await test('only the first beat of the bar is accented', () => {
    const block = renderBars(parseMeter('3/4'), 60, 3);
    const loudness = onsets(block).slice(0, 6)
        .map(at => Math.max(...block.subarray(at, at + 200)) - 128);
    assert.ok(loudness[0] > loudness[1] * 1.3);
    assert.equal(loudness[1], loudness[2]);
    assert.equal(loudness[0], loudness[3]);
});

await test('1/4 is an even tick: every click is the same sound, equally far apart', () => {
    const block = renderBars(parseMeter('1/4'), 97, 40);
    const at = onsets(block);
    assert.equal(at.length, 40);
    for (let i = 1; i < 40; i++) {
        assert.ok(Math.abs(at[i] - at[i - 1] - SAMPLE_RATE * 60 / 97) < 1);
        assert.deepEqual(block.slice(at[i], at[i] + 400), block.slice(at[0], at[0] + 400));
    }
});

await test('the flash is on the clicks of the file, across tempo changes', async () => {
    for (const name of ['4/4', '6/8', '2+2+3/16', '1/4']) {
        const meter = parseMeter(name);
        const { wav, sections } = metronomeFile(speedUp(97, 13, 3, 150, name));
        const found = onsets(new Uint8Array(await wav.arrayBuffer(), 44)).slice(0, 80);
        assert.equal(lastClick(meter, sections, 0), null);
        found.forEach((sample, i) => {
            const { ago, accent } = lastClick(meter, sections, sample / SAMPLE_RATE + 0.01);
            assert.ok(Math.abs(ago - 0.01) < 0.001, `${name} click ${i}: ${ago}`);
            assert.equal(accent, name !== '1/4' && i % meter.beats.length === 0);
        });
    }
});

await test('encodeWav still writes a whole file', async () => {
    const bytes = await encodeWav(new Float32Array([0, 1, -1]), 8000).arrayBuffer();
    assert.equal(bytes.byteLength, 50);
    assert.deepEqual([...new Int16Array(bytes.slice(44))], [0, 32767, -32768]);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
