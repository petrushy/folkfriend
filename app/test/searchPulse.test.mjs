// The Search page's "listening" pulse must stay cheap: set through data every
// frame it re-rendered the page 60 times a second for a whole session.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sfc = readFileSync(new URL('../src/views/Search.vue', import.meta.url), 'utf8');
const from = sfc.indexOf('_startPulse() {');
const to = sfc.indexOf('async toggleMonitor() {');
assert.ok(from > 0 && to > from);

let tick = null;
let every = 0;
let cleared = 0;
let listening = true;
const liveView = { open: false };
const doc = { hidden: false };
const methods = new Function('store', 'liveView', 'document', 'setInterval', 'clearInterval',
    `return { ${sfc.slice(from, to)} };`)(
    { isListening: () => listening }, liveView, doc,
    (fn, ms) => { tick = fn; every = ms; return 7; }, () => { cleared++; });

let writes = 0;
const view = { ...methods, $refs: { pulse: { style: { setProperty: () => { writes++; } } } } };
view._startPulse();
const keys = Object.keys(view).sort();
view._startPulse();
assert.ok(every >= 500, 'a slow pulse, not one per frame');
tick();
assert.equal(writes, 1);
assert.deepEqual(Object.keys(view).sort(), keys, 'nothing is written to the component');
liveView.open = true; tick();
liveView.open = false; doc.hidden = true; tick();
assert.equal(writes, 1, 'nothing while covered or in the background');
doc.hidden = false; listening = false; tick();
assert.deepEqual([writes, cleared, view._pulseTimer], [1, 1, null], 'and it ends with the listening');
console.log('searchPulse: ok');
