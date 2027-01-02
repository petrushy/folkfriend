import assert from 'node:assert/strict';
import { BEFORE_START, SetMidiPlayer, repetitionsFor } from '../src/js/setMidiPlayer.mjs';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function harness(counts, prepareOverride = null) {
    const events = [], handles = [], states = [];
    const player = new SetMidiPlayer({ entries: counts.map(repetitions => ({ repetitions })),
        prepare: async index => {
            events.push(['prepare', index]);
            if (prepareOverride) await prepareOverride(index);
            const handle = { callback: null, disposed: 0,
                start(callback) { this.callback = callback; events.push(['start', index]); },
                pause() { events.push(['pause', index]); },
                resume(callback) { this.callback = callback; events.push(['resume', index]); },
                dispose() { this.disposed++; events.push(['dispose', index]); },
                progress() { return { line: 0 }; },
            };
            handles[index] = handle; return handle;
        }, onState: state => states.push(state),
    });
    return { player, handles, events, states };
}
assert.equal(repetitionsFor({}), 2);
for (const repetitions of [0, -1, 1.5, 100, null, '', NaN]) assert.throws(() => repetitionsFor({ repetitions }), /whole number/);
const h = harness([2, 1, 3]);
await h.player.start(); await settle();
assert.deepEqual(h.events.filter(e => e[0] === 'prepare').map(e => e[1]), [0, 1], 'only current and next are primed');
h.handles[0].callback(); await settle();
assert.equal(h.player.index, 0); assert.equal(h.player.repetition, 2);
h.handles[0].callback(); await settle();
assert.equal(h.player.index, 1); assert.equal(h.player.repetition, 1);
h.handles[1].callback(); await settle();
for (let i = 0; i < 3; i++) { h.handles[2].callback(); await settle(); }
assert.deepEqual(h.events.filter(e => e[0] === 'start').map(e => e[1]), [0, 0, 1, 2, 2, 2]);
assert.equal(h.player.status, 'complete');
assert.ok(h.handles.every(handle => handle.disposed === 1));

const pause = harness([2]); await pause.player.start();
const beforePause = pause.handles[0].callback;
pause.player.pause(); beforePause();
assert.equal(pause.player.status, 'paused'); assert.equal(pause.player.repetition, 1);
pause.player.resume(); beforePause();
assert.equal(pause.player.repetition, 1, 'a stale end event cannot advance after resume');
pause.handles[0].callback(); await settle();
assert.equal(pause.player.repetition, 2);
const late = pause.handles[0].callback; pause.player.stop(); late(); await settle();
assert.equal(pause.player.status, 'idle');
assert.equal(pause.events.filter(e => e[0] === 'start').length, 2);

let release;
const delayed = harness([2], () => new Promise(resolve => { release = resolve; }));
const starting = delayed.player.start(); await settle(); delayed.player.stop(); release(); await starting;
assert.equal(delayed.player.status, 'idle');
assert.equal(delayed.events.filter(e => e[0] === 'start').length, 0);
assert.equal(delayed.handles[0].disposed, 1, 'stopped preparation disposes its late buffer');
const failure = harness([1, 1], async index => { if (index === 1) throw new Error('sample unavailable'); });
await failure.player.start(); await settle(); failure.handles[0].callback(); await settle();
assert.equal(failure.player.status, 'error');
assert.match(failure.states.at(-1).error, /Tune 2: sample unavailable/);
const stopped = harness([1, 1]); await stopped.player.start(); await settle(); stopped.player.stop();
assert.ok(stopped.handles.every(handle => handle.disposed === 1), 'stopping also disposes the primed next tune');
console.log('Whole-set MIDI playback counts runs, advances in order, pauses, cancels stale work and bounds primed buffers.');

// ---- looping, jumping and changing the sound while it plays ----
const starts = run => run.events.filter(e => e[0] === 'start').map(e => e[1]);
const round = harness([1, 1]);
round.player.setLoop('set'); await round.player.start(); await settle();
round.handles[0].callback(); await settle();
round.handles[1].callback(); await settle();
assert.deepEqual(starts(round), [0, 1, 0], 'a looped set goes back to its first tune');
round.player.setLoop(null);
round.handles[0].callback(); await settle(); round.handles[1].callback(); await settle();
assert.equal(round.player.status, 'complete', 'and ends once Loop is off');

const alone = harness([2]);
alone.player.setLoop('set'); await alone.player.start();
for (let i = 0; i < 4; i++) { alone.handles[0].callback(); await settle(); }
assert.deepEqual(starts(alone), [0, 0, 0, 0, 0]);
assert.equal(alone.handles[0].disposed, 0);

const one = harness([2, 1]);
await one.player.start(); await settle(); one.player.setLoop('tune');
for (let i = 0; i < 4; i++) { one.handles[0].callback(); await settle(); }
assert.deepEqual(starts(one), [0, 0, 0, 0, 0], 'one tune, more often than its times played');

const jumped = harness([2, 1, 1]);
await jumped.player.start(); await settle();
const left = jumped.handles[0];
await jumped.player.jump(2);
assert.equal(left.disposed, 1); assert.equal(jumped.player.index, 2); assert.deepEqual(starts(jumped), [0, 2]);

// Each handle remembers where it was started.
function soundHarness(wait = () => null) {
    const made = [];
    const player = new SetMidiPlayer({ entries: [{ repetitions: 1 }, { repetitions: 1 }], prepare: async index => {
        const nth = made.length;
        const handle = { index, disposed: 0, startedAt: null, start(cb, place = 0) { this.cb = cb; this.startedAt = place; }, pause() {},
            resume(cb) { this.cb = cb; this.resumed = true; }, place: () => 0.4, dispose() { this.disposed++; }, progress: () => null };
        made.push(handle);
        await wait(nth);
        return handle;
    } });
    return { player, made };
}
const sound = soundHarness();
await sound.player.start(); await settle();
await sound.player.refresh(); await settle();
assert.deepEqual(sound.made.map(h => [h.index, h.disposed, h.startedAt]), [[0, 1, BEFORE_START], [1, 1, null], [0, 0, 0.4], [1, 0, null]],
    'a new speed goes on from the same place, and the next tune is prepared again');
sound.player.pause(); await sound.player.refresh();
assert.equal(sound.made.at(-1).startedAt, null, 'silent while paused');
sound.player.resume();
assert.equal(sound.made.at(-1).startedAt, 0.4);
sound.player.stop();
assert.ok(sound.made.every(h => h.disposed === 1));

// The tune ends while its new sound is being prepared.
let ready;
const overtaken = soundHarness(nth => (nth === 2 ? new Promise(r => { ready = r; }) : null));
await overtaken.player.start(); await settle();
const refreshing = overtaken.player.refresh();
overtaken.made[0].cb(); await settle(); ready(); await refreshing; await settle();
assert.equal(overtaken.player.index, 1);
assert.equal(overtaken.made[2].startedAt, null); assert.equal(overtaken.made[2].disposed, 1);

// A prefetch under way when the sound changes may not come back as the next tune.
let lateNext;
const outdated = soundHarness(nth => (nth === 1 ? new Promise(r => { lateNext = r; }) : null));
await outdated.player.start(); await settle();
await outdated.player.refresh(); await settle();
lateNext(); await settle();
assert.equal(outdated.made[1].disposed, 1);
outdated.player.stop();
assert.ok(outdated.made.every(h => h.disposed === 1), 'nothing is left sounding');
console.log('Looping, jumping and changing speed keep one sound at a time.');

// What the user starts is counted in; what the sequence goes on to is not.
const counted = soundHarness();
counted.player.entries[0].repetitions = 2;
await counted.player.start(); await settle();
assert.equal(counted.made[0].startedAt, BEFORE_START);
counted.made[0].cb(); await settle();
assert.equal(counted.made[0].startedAt, 0, 'not before the second time');
counted.made[0].cb(); await settle();
assert.deepEqual([counted.player.index, counted.made[1].startedAt], [1, 0], 'nor before the next tune');
await counted.player.jump(0); await settle();
assert.equal(counted.made.at(-1).index === 0 ? counted.made.at(-1).startedAt : counted.made.at(-2).startedAt, BEFORE_START);
counted.player.stop();
console.log('Only the start the user asked for is counted in.');
