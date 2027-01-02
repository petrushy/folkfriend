// What of a recorded tune is looped: { from, to } in the recording's seconds,
// within the `stretch` around the tune. Pure, tested by test/recordingLoop.test.mjs.

const SHORTEST = 1;
const STEP = 0.5;

// "Start here" and "End here". An end that would leave nothing gives way to the
// stretch's own. Null when there is no room even then.
export function markAt(loop, end, seconds, stretch) {
    const mark = { from: loop.from, to: loop.to, [end]: Math.min(stretch.to, Math.max(stretch.from, seconds)) };
    if (mark.to - mark.from < SHORTEST) {
        if (end === 'from') mark.to = stretch.to;
        else mark.from = stretch.from;
    }
    return mark.to - mark.from < SHORTEST ? null : mark;
}

// One step earlier (-1) or later (1), or null where that is not possible.
export function moveEnd(loop, end, by, stretch) {
    const mark = { from: loop.from, to: loop.to, [end]: loop[end] + by * STEP };
    return mark.from < stretch.from || mark.to > stretch.to || mark.to - mark.from < SHORTEST ? null : mark;
}

// Whether playing on from `before` to `at` came to the end. A seek did not.
export function reachedEnd(before, at, end) {
    return at >= end - 0.1 && at >= before && at - before < 2;
}
