// The bars and the parts (A, B, ...) of a tune, and playing only some of them.
//
// Everything is counted in whole notes, so that neither the tempo nor the meter's
// spelling matters. A "mark" is { from, to }: the first and last bar, as WRITTEN. A
// "pass" is one time through what is played: the whole tune, or what is marked.

const SAME = 0.002; // abcjs rounds its times to milliseconds
const PART_BARS = new Set(['bar_left_repeat', 'bar_right_repeat', 'bar_dbl_repeat', 'bar_thin_thin', 'bar_thin_thick', 'bar_thick_thin']);
const GUESSED_BARS = 8;
const isFirstEnding = bar => /^1/.test(bar.ending || '');

// From a tune parsed by abcjs: [{ start, end (characters in the source), length, ending,
// opensPart, pieces }]. `pieces` says where the bar is drawn, one for each staff
// line it is on. Only the first voice is read.
export function barsOf(tune) {
    const bars = [];
    let bar = null;
    let opensPart = false;
    let ending = null;
    let tuplet = 1;
    let line = -1;
    for (const { staff } of tune.lines || []) {
        if (!staff) continue; // a line of text
        line++;
        let left = null;
        const voices = (staff[0] && staff[0].voices) || [];
        for (const el of voices[0] || []) {
            if (el.el_type === 'part') {
                if (!bar) opensPart = true;
            } else if (el.el_type === 'bar') {
                left = el;
                if (bar) {
                    bar.pieces[bar.pieces.length - 1].right = el;
                    bars.push(bar);
                    bar = null;
                    opensPart = false;
                }
                if (el.endEnding) ending = null;
                if (PART_BARS.has(el.type)) opensPart = true;
                if (el.startEnding) ending = String(el.startEnding);
                if (ending) opensPart = false; // ":|2" is still the same part
            } else if (el.el_type === 'note' && el.duration) {
                if (!bar) bar = { start: el.startChar, end: el.endChar, length: 0, ending, opensPart: opensPart || !bars.length, pieces: [] };
                const piece = bar.pieces[bar.pieces.length - 1];
                if (piece && piece.line === line) piece.last = el;
                else bar.pieces.push({ line, left, first: el, last: el, right: null });
                if (el.startTriplet) tuplet = el.tripletMultiplier || 1;
                bar.length += el.duration * tuplet;
                bar.end = el.endChar;
                if (el.endTriplet) tuplet = 1;
            }
        }
    }
    if (bar) bars.push(bar);
    return bars;
}

// How many bars long a mark is, a second ending not counted beside the first.
export function markLength(bars, { from, to }, barLength) {
    const marked = bars.slice(from, to + 1);
    const both = marked.some(isFirstEnding);
    return marked.reduce((sum, b) => sum + (both && b.ending && !isFirstEnding(b) ? 0 : b.length), 0) / barLength;
}

// { parts: [{ name, from, to }], guessed }. Repeat signs and double bars divide a
// tune into parts: 94 % of thesession and 97 % of folkwiki have them (January 2027).
// Without them eight bars are taken for a part. In tunes that have both the signs and
// a whole number of eights, the parts change on an eight in 97 %. Empty when the tune cannot be divided.
export function partsOf(bars, barLength) {
    const short = p => markLength(bars, p, barLength) < 1 - SAME;
    const parts = [];
    bars.forEach((bar, i) => {
        if (bar.opensPart) parts.push({ from: i, to: i });
        else parts[parts.length - 1].to = i;
    });
    // Less than a bar between two signs is the pickup of what follows.
    for (let i = 0; i < parts.length - 1;) {
        if (short(parts[i])) { parts[i + 1].from = parts[i].from; parts.splice(i, 1); } else i++;
    }
    if (parts.length > 1 && short(parts[parts.length - 1])) parts[parts.length - 2].to = parts.pop().to;

    const guessed = parts.length === 1;
    if (guessed) {
        parts.pop();
        const lead = bars[0].length < barLength - SAME ? 1 : 0;
        const full = Math.round(markLength(bars, { from: lead, to: bars.length - 1 }, barLength));
        // Every bar a whole one, or counting them would miss.
        const regular = bars.slice(lead, lead + full - 1).every(b => Math.abs(b.length - barLength) < SAME);
        if (regular && full > GUESSED_BARS && full % GUESSED_BARS === 0) {
            for (let at = 0; at < full; at += GUESSED_BARS) {
                const last = at + GUESSED_BARS === full;
                parts.push({ from: at ? lead + at : 0, to: last ? bars.length - 1 : lead + at + GUESSED_BARS - 1 });
            }
        }
    }
    return { parts: parts.map((p, i) => ({ name: String.fromCharCode(65 + i % 26), ...p })), guessed: guessed && parts.length > 0 };
}

// The bars in the order they sound, repeats written out: [{ bar, from, length }].
// `timings` are abcjs's noteTimings, `wholePerMs` the tempo they were made at.
export function playedBars(timings, bars, wholePerMs) {
    const played = [];
    const close = at => {
        const last = played[played.length - 1];
        if (last && last.length === null) last.length = at - last.from;
    };
    for (const t of timings) {
        const at = t.milliseconds * wholePerMs;
        if (t.type === 'end') close(at);
        if (t.type !== 'event' || typeof t.startChar !== 'number') continue;
        const bar = bars.findIndex(b => t.startChar >= b.start && t.startChar < b.end);
        const last = played[played.length - 1];
        if (bar < 0 || (last && last.bar === bar && !t.measureStart)) continue;
        close(at);
        played.push({ bar, from: at, length: null });
    }
    return played.filter(p => p.length > 0);
}

// Where the tune goes through the mark. A part is played with its repeat and both
// endings; a few bars that only come back in a repeat are played once.
function stretches(played, mark) {
    if (!mark) return [played];
    const runs = [];
    let run = null;
    for (const p of played) {
        if (p.bar < mark.from || p.bar > mark.to) { run = null; continue; }
        if (!run) runs.push(run = []);
        run.push(p);
    }
    const keys = runs.map(r => `,${r.map(p => p.bar).join()},`);
    return runs.filter((r, i) => !keys.some((k, j) => j !== i && k.includes(keys[i]) && (k !== keys[i] || j < i)));
}

// A pickup is made up for by a short last bar. Where the last bar is a whole one
// ("F|:...:|", the F written once, outside the repeat) it would put every next time
// round off the beat, so there it is left out.
function withoutSparePickup(run, barLength) {
    const over = run.reduce((sum, p) => sum + p.length, 0) % barLength;
    const pickup = run[0].length;
    return run.length > 1 && pickup < barLength - SAME && Math.abs(over - pickup) < SAME ? run.slice(1) : run;
}

// { bars: [{ bar, from, length, at, end }], length, leadIn }: `from` is the place in
// the whole tune, `at` in the pass, `end` where the music around it breaks off.
// `countIn` leaves a bar free in front, less the pickup.
export function makePass(played, barLength, mark = null, countIn = false) {
    const pass = { bars: [], length: 0, leadIn: 0 };
    const evened = mark || countIn ? run => withoutSparePickup(run, barLength) : run => run;
    const runs = stretches(played, mark).filter(r => r.length).map(evened);
    if (!runs.length) return pass;
    if (countIn) {
        const first = runs[0][0].length;
        pass.leadIn = pass.length = first < barLength - SAME ? barLength - first : barLength;
    }
    for (const run of runs) {
        const start = pass.length;
        const last = run[run.length - 1];
        for (const p of run) {
            pass.bars.push({ ...p, at: pass.length, end: last.from + last.length });
            pass.length += p.length;
        }
        // What is short of a whole bar at the end is a rest, so that the beat goes
        // on evenly into the next time round.
        if (mark || countIn) pass.length = start + Math.ceil((pass.length - start) / barLength - 0.01) * barLength;
    }
    return pass;
}

const inside = (at, bar) => at >= bar.from - SAME && at < bar.from + bar.length - SAME;

// The place in `to` for a position in `from`: the same note, or null if it is not there.
export function samePlace(from, position, to) {
    const bar = from.bars.filter(b => b.at <= position + SAME).pop();
    if (!bar) return null;
    const offset = Math.min(position - bar.at, bar.length);
    const there = to.bars.find(b => b.from === bar.from) || to.bars.find(b => b.bar === bar.bar && b.length >= offset);
    return there ? there.at + offset : null;
}

// The notes of a pass, from abcjs's for the whole tune: [{ start, end, ... }].
export function cutNotes(notes, pass) {
    return pass.bars.flatMap(bar => notes.filter(n => inside(n.start, bar)).map(n => {
        const shift = bar.at - bar.from;
        return { ...n, start: Math.max(bar.at, n.start + shift), end: Math.min(n.end, bar.end) + shift };
    }));
}

// The same for abcjs's noteTimings.
export function cutTimings(timings, pass, wholePerMs) {
    const events = pass.bars.flatMap(bar => timings
        .filter(t => t.type === 'event' && inside(t.milliseconds * wholePerMs, bar))
        .map(t => ({ ...t, milliseconds: t.milliseconds + (bar.at - bar.from) / wholePerMs })));
    return [...events, { type: 'end', milliseconds: pass.length / wholePerMs }];
}

// Tapping bars: the first tap marks one, the second as far as that, in either
// direction, and a third starts again. `anchor` is the bar waiting for a second.
export function tapBar(anchor, bar) {
    return anchor === null ? { anchor: bar, mark: { from: bar, to: bar } }
        : { anchor: null, mark: { from: Math.min(anchor, bar), to: Math.max(anchor, bar) } };
}

// Moves one end of the mark by a bar. Null where it cannot go.
export function moveMark(mark, end, by, barCount) {
    const next = { ...mark, [end]: mark[end] + by };
    return next.from >= 0 && next.to < barCount && next.from <= next.to ? next : null;
}
