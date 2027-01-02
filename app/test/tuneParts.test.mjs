// The bars and parts of a tune, and playing only some of them (js/tuneParts.mjs).
import assert from 'node:assert/strict';
import abcjs from 'abcjs';
import { barsOf, cutNotes, cutTimings, makePass, markLength, moveMark, partsOf, playedBars, samePlace, tapBar } from '../src/js/tuneParts.mjs';

let passed = 0;
let failed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n      ${e.stack.split('\n').slice(0, 5).join('\n      ')}`); }
}

const KESH = `|:~G3 GAB|~A3 ABd|edd gdd|edB dBA|
~G3 GAB|~A3 ABd|edd gdB|1 AGF G2D:|2 AGF G2A||
|:~B3 dBd|ege dBG|~B3 dBG|ABA AGA|
BAB dBd|ege dBd|~g3 aga|bgf g3:|`;
// A pickup, and a last bar short by it; the parts change in the middle of a line.
const SLANGPOLSKA = `D | G>G B<d c>B | A>D F<A d2 | F>G A<c B>A | G2 B<d g>D | G>G B<d c>B |
A>D F<A d2 | F>G A<c B>A | G2 G3 :: c>c (3ece g>e | c>c (3ece g2 |
G>G (3BGB d>B | G>G (3BGB d2 | D>F A<d f>e | d>D F<A d2 | F>G A<c B>A | G2 G3 :|`;
const bar = 'ABcd efga|';

// The played-out order is abcjs's; drawing needs a page, so it is written out here.
function load(meter, abc, order = null) {
    const tune = abcjs.parseOnly(`X:1\nM:${meter}\nL:1/8\nK:G\n${abc}`)[0];
    const { num, den } = tune.getMeterFraction();
    const bars = barsOf(tune);
    let at = 0;
    const played = (order || bars.map((_, i) => i)).map(i => {
        const from = at;
        at += bars[i].length;
        return { bar: i, from, length: bars[i].length };
    });
    return { bars, barLength: num / den, played, ...partsOf(bars, num / den) };
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const names = t => t.parts.map(p => [p.name, p.from, p.to]);
const order = pass => pass.bars.map(b => b.bar);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const kesh = () => load('6/8', KESH, [...range(0, 7), ...range(0, 6), 8, ...range(9, 16), ...range(9, 16)]);

test('repeats divide the parts, and a second ending belongs to the first', () => {
    assert.deepEqual(names(kesh()), [['A', 0, 8], ['B', 9, 16]]);
    assert.equal(kesh().guessed, false);
    assert.equal(Math.round(markLength(kesh().bars, { from: 0, to: 8 }, 0.75)), 8);
});

test('a part can begin in the middle of a line, and a pickup belongs to what follows', () => {
    assert.deepEqual(names(load('3/4', SLANGPOLSKA)), [['A', 0, 8], ['B', 9, 16]]);
    assert.deepEqual(names(load('4/4', `AB |:${bar.repeat(4)}|:${bar.repeat(4)}`)), [['A', 0, 4], ['B', 5, 8]]);
});

test('a double bar and a P: line divide too', () => {
    assert.deepEqual(names(load('4/4', `${bar.repeat(4)}|${bar.repeat(4)}`)), [['A', 0, 3], ['B', 4, 7]]);
    assert.deepEqual(names(load('4/4', `P:A\n${bar.repeat(4)}\nP:B\n${bar.repeat(4)}`)), [['A', 0, 3], ['B', 4, 7]]);
});

test('with no signs, eight bars are guessed to be a part, or nothing', () => {
    const plain = load('4/4', bar.repeat(16));
    assert.deepEqual(names(plain), [['A', 0, 7], ['B', 8, 15]]);
    assert.equal(plain.guessed, true);
    assert.deepEqual(names(load('4/4', 'AB|' + bar.repeat(16))), [['A', 0, 8], ['B', 9, 16]]);
    for (const n of [7, 8, 13]) assert.deepEqual(load('4/4', bar.repeat(n)).parts, []);
    assert.deepEqual(load('4/4', `${bar.repeat(5)}AB|${bar.repeat(10)}ABcdef|`).parts, [], 'irregular bars cannot be counted');
});

test('a tune without notes has no bars and no parts', () => {
    assert.deepEqual(load('4/4', ''), { bars: [], barLength: 1, played: [], parts: [], guessed: false });
});

test('triplets count as long as they sound', () => {
    near(load('4/4', '(3ABc (3def g4|').bars[0].length, 1);
});

test('a part is played with its repeat and both endings', () => {
    const t = kesh();
    const pass = makePass(t.played, t.barLength, t.parts[0]);
    assert.deepEqual(order(pass), [...range(0, 7), ...range(0, 6), 8]);
    near(pass.length, 16 * 0.75);
});

test('a few bars are played once, not once for each repeat', () => {
    const t = kesh();
    assert.deepEqual(order(makePass(t.played, t.barLength, { from: 2, to: 4 })), [2, 3, 4]);
    // Around the endings, one way after the other.
    assert.deepEqual(order(makePass(t.played, t.barLength, { from: 6, to: 8 })), [6, 7, 6, 8]);
    // Across two parts: not also the end of A going back to its start.
    assert.deepEqual(order(makePass(t.played, t.barLength, { from: 8, to: 10 })), [8, 9, 10]);
});

test('a short last bar is filled with a rest, and a pickup fills it itself', () => {
    const t = load('3/4', SLANGPOLSKA);
    near(t.bars[8].length, 5 / 8);
    near(makePass(t.played, t.barLength, { from: 7, to: 8 }).length, 2 * 0.75);
    near(makePass(t.played, t.barLength, { from: 0, to: 8 }).length, 8 * 0.75);
});

test('a pickup that no short bar makes up for is left out', () => {
    const t = load('4/4', `AB|:${bar.repeat(4)}:|`, [0, 1, 2, 3, 4, 1, 2, 3, 4]);
    const pass = makePass(t.played, t.barLength, { from: 0, to: 4 });
    assert.deepEqual(order(pass), [1, 2, 3, 4, 1, 2, 3, 4]);
    near(pass.length, 8);
    assert.equal(order(makePass(t.played, t.barLength))[0], 0, 'the whole tune is played as written');
    assert.deepEqual(order(makePass(t.played, t.barLength, { from: 0, to: 0 })), [0]);
});

test('the count-in is one bar, less the pickup', () => {
    const t = load('3/4', SLANGPOLSKA);
    near(makePass(t.played, t.barLength, { from: 1, to: 1 }, true).bars[0].at, 0.75);
    near(makePass(t.played, t.barLength, t.parts[0], true).leadIn, 5 / 8);
});

test('the notes keep their places in the bar and end with the stretch', () => {
    const t = kesh();
    const pass = makePass(t.played, t.barLength, { from: 2, to: 2 });
    const notes = [{ start: 1.25, end: 1.5 }, { start: 1.499, end: 1.6 }, { start: 1.875, end: 9, pitch: 60 }, { start: 2.25, end: 2.5 }];
    const cut = cutNotes(notes, pass);
    assert.deepEqual(cut.map(n => [n.start, n.end].map(v => +v.toFixed(3))), [[0, 0.1], [0.375, 0.75]]);
    assert.equal(cut[1].pitch, 60);
    assert.equal(notes[2].start, 1.875, 'the whole tune\'s notes are left alone');
});

test('the timings follow the notes, and give the played order back', () => {
    const t = kesh();
    const perMs = 0.001;
    const timings = [...t.played.map(p => ({ type: 'event', milliseconds: p.from / perMs, startChar: t.bars[p.bar].start, measureStart: true })),
        { type: 'end', milliseconds: 24000 }];
    const played = playedBars(timings, t.bars, perMs);
    assert.deepEqual(played.map(p => p.bar), t.played.map(p => p.bar));
    near(played[played.length - 1].length, 0.75);
    const cut = cutTimings(timings, makePass(played, t.barLength, { from: 9, to: 10 }, true), perMs);
    assert.deepEqual(cut.map(e => [e.type, Math.round(e.milliseconds)]), [['event', 750], ['event', 1500], ['end', 2250]]);
});

test('going over to another mark keeps the place in the music', () => {
    const t = kesh();
    const whole = makePass(t.played, t.barLength);
    const few = makePass(t.played, t.barLength, { from: 2, to: 4 });
    near(samePlace(whole, 3 * 0.75 + 0.25, few), 0.75 + 0.25);
    near(samePlace(whole, 11 * 0.75 + 0.25, few), 0.75 + 0.25); // in the repeat
    assert.equal(samePlace(whole, 20 * 0.75, few), null);
    near(samePlace(whole, 11 * 0.75 + 0.25, whole), 11 * 0.75 + 0.25); // and stays there at another speed
    near(samePlace(few, 0.8, whole), 3 * 0.75 + 0.05);
    assert.equal(samePlace(makePass(t.played, t.barLength, { from: 2, to: 4 }, true), 0.3, whole), null, 'still counting in');
});

test('one tap marks a bar, a second as far as that, a third starts again', () => {
    const one = tapBar(null, 5);
    assert.deepEqual(one.mark, { from: 5, to: 5 });
    const two = tapBar(one.anchor, 2);
    assert.deepEqual(two, { anchor: null, mark: { from: 2, to: 5 } });
    assert.deepEqual(tapBar(two.anchor, 7).mark, { from: 7, to: 7 });
});

test('an end moves by a bar, inside the tune and not past the other', () => {
    assert.deepEqual(moveMark({ from: 2, to: 3 }, 'from', 1, 8), { from: 3, to: 3 });
    assert.equal(moveMark({ from: 3, to: 3 }, 'from', 1, 8), null);
    assert.equal(moveMark({ from: 0, to: 7 }, 'to', 1, 8), null);
    assert.equal(moveMark({ from: 0, to: 7 }, 'from', -1, 8), null);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
