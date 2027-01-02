// Looping a part or a few bars of a score, in the built app: the row of controls, the
// bars tapped in the score, and that only the marked bars are played, without a stop.
// Run after building the app: npm run test:play-loop
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';

const dist = process.env.DIST || fileURLToPath(new URL('../../dist/', import.meta.url));
assert.ok(existsSync(path.join(dist, 'index.html')), 'Build the app first');
const work = mkdtempSync(path.join(tmpdir(), 'ff-play-loop-'));
const profile = path.join(work, 'profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const types = { '.js': 'application/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const files = new Map(readdirSync(dist, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => path.join(f.parentPath, f.name)).map(f => ['/' + path.relative(dist, f).split(path.sep).join('/'), f]));
// Every note of the instrument: a second of silence. Only the clock matters here.
const silence = Buffer.alloc(44 + 2 * 22050);
silence.write('RIFF', 0); silence.writeUInt32LE(silence.length - 8, 4); silence.write('WAVEfmt ', 8);
silence.writeUInt32LE(16, 16); silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22);
silence.writeUInt32LE(22050, 24); silence.writeUInt32LE(44100, 28); silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34);
silence.write('data', 36); silence.writeUInt32LE(silence.length - 44, 40);
const server = createServer((req, res) => {
    if (req.url === '/__seed') { res.end('<html><body>Test setup</body></html>'); return; }
    if (req.url.startsWith('/soundfont/')) { res.setHeader('Content-Type', 'audio/mpeg'); res.end(silence); return; }
    // Only files listed up front are served; anything else is the app's page.
    const file = files.get(decodeURIComponent(req.url.split('?')[0])) || path.join(dist, 'index.html');
    res.setHeader('Content-Type', types[path.extname(file)] || 'text/html');
    res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(CHROME, [...BASE_ARGS, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
let ws, session, seq = 0;
const pending = new Map();
const errors = [];
function send(method, params = {}, sessionId = session) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
}
async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
}
// Runs a function in the page, its arguments passed as data, not as code.
async function inPage(functionDeclaration, ...args) {
    const { result } = await send('Runtime.evaluate', { expression: 'document' });
    const r = await send('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration,
        arguments: args.map(value => ({ value })), returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
}
async function until(fn, label, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await fn()) return; await sleep(100); }
    writeFileSync(path.join(tmpdir(), 'folkfriend-play-loop-failure.png'),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    throw new Error(`Timed out: ${label}`);
}
try {
    await (async () => { while (!existsSync(path.join(profile, 'DevToolsActivePort'))) await sleep(100); })();
    const port = readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    ws.onmessage = ({ data }) => {
        const m = JSON.parse(data);
        if (m.id && pending.has(m.id)) {
            const p = pending.get(m.id); pending.delete(m.id);
            if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
        }
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const { targetInfos } = await send('Target.getTargets', {}, undefined);
    ({ sessionId: session } = await send('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page').targetId, flatten: true }, undefined));
    await send('Page.enable');
    await send('Runtime.enable');
    // Without it a headless page never has the focus, and a field no blur.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send('Page.navigate', { url: `${origin}/__seed` });
    await until(() => evaluate(`location.pathname === '/__seed'`), 'seed origin');
    await evaluate(`(async () => {
        localStorage.setItem('userSettings', JSON.stringify({ tuneDatasets: ['thesession'], autoUpdateTuneData: false }));
        const settings = {}, aliases = {};
        for (let n = 1; n <= 150; n++) {
            aliases[n] = ['fixture tune ' + n];
            if (n < 8) settings[2000 + n] = { tune_id: '4', meter: '6/8', mode: 'Dmajor', dance: 'jig', composer: '', origin: '', abc: '|:DFA dAF|DFA dAF:|', contour: 'qsqq' };
            settings[1000 + n] = { tune_id: String(n), meter: '6/8', mode: 'Dmajor', dance: 'jig', composer: '', origin: '',
                abc: n === 3 ? '|ABA BAB|ABA BAB|' : n === 2 ? 'DFA dAF|'.repeat(16)
                    : 'F|:DFA dAF|DFA dAF|DFA dAF|DFA dAF:|\\nABA BAB|ABA BAB|ABA BAB|ABA BAB||\\ndBd BdB|dBd BdB|dBd BdB|dBd BdB|', contour: 'qsqqsvxxvxzCECzxvxzxvssqqsvv' };
        }
        const raw = JSON.stringify({ settings, aliases, id: 'thesession', v: 99999 });
        const entries = { 'ffIndexRaw:thesession': raw,
            'ffIndexManifest:thesession': { schema: 3, dataset: 'thesession', v: 99999, date: '', savedAt: Date.now(), bytes: raw.length } };
        await new Promise((resolve, reject) => {
            const r = indexedDB.open('keyval-store');
            r.onupgradeneeded = () => r.result.createObjectStore('keyval');
            r.onsuccess = () => { const db = r.result, tx = db.transaction('keyval', 'readwrite');
                for (const [k, value] of Object.entries(entries)) tx.objectStore('keyval').put(value, k);
                tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = reject; };
            r.onerror = reject;
        });
    })()`);
    await send('Page.navigate', { url: `${origin}/tune?tuneID=1&settingID=1001` });
    await until(() => evaluate(`!!document.querySelector('.abcSheetMusic svg')`), 'the score');
    const button = name => `[...document.querySelectorAll('.playButtons button')].find(b => b.textContent.includes('${name}'))`;
    const press = name => evaluate(`${button(name)}.click()`);
    const choose = name => evaluate(`[...document.querySelectorAll('.loopChoices button')].find(b => b.textContent.trim() === '${name}').click()`);
    const marked = () => evaluate(`[...document.querySelectorAll('.scoreBar.marked')].map(b => +b.getAttribute('aria-label').match(/\\d+/)[0])`);
    // A real tap, at the middle of the bar, so that anything lying over it shows.
    const tap = async bar => {
        const at = await evaluate(`(() => { const b = document.querySelector('.scoreBar[aria-label^="Bar ${bar}"]'); b.scrollIntoView({ block: 'center' });
            const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(400);
    };
    const shot = async name => writeFileSync(path.join(tmpdir(), `folkfriend-play-loop-${name}.png`),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const findScore = () => evaluate(`(() => {
        window.score = (function find(vm) { if (vm.$options.name === 'AbcDisplay') return vm;
            for (const c of vm.$children) { const hit = find(c); if (hit) return hit; } })(document.querySelector('#app').__vue__.$root);
    })()`);
    await findScore();
    // The bars heard, 1-based, in the order they come, for so many seconds.
    const heard = seconds => evaluate(`(async () => {
        const bars = [];
        for (const end = performance.now() + ${seconds} * 1000; performance.now() < end;) {
            await new Promise(r => setTimeout(r, 20));
            const event = score._activeHighlightEvent;
            const bar = event ? 1 + score._bars.findIndex(b => event.startChar >= b.start && event.startChar < b.end) : 0;
            if (bar !== bars[bars.length - 1]) bars.push(bar);
        }
        return bars;
    })()`);

    // The row stays on the screen, and every button fits a finger.
    const row = await evaluate(`(() => { const r = document.querySelector('.playButtons').getBoundingClientRect();
        return { bottom: r.bottom, widths: [...document.querySelectorAll('.playButtons button')].map(b => b.getBoundingClientRect().width),
                 wide: document.documentElement.scrollWidth, page: innerHeight }; })()`);
    assert.ok(Math.abs(row.bottom - row.page) < 2 && row.wide <= 390, JSON.stringify(row));
    assert.ok(row.widths.length === 7 && row.widths.every(w => w >= 44), JSON.stringify(row));
    await shot('row');
    assert.equal(await evaluate(`document.querySelectorAll('.scoreBar').length`), 0);
    console.log('✓ The row of controls is on the screen, and bars cannot be tapped while Loop is off');

    await press('Loop');
    await sleep(300);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.loopChoices button')].map(b => b.textContent.trim())`), ['Whole tune', 'A', 'B', 'C']);
    assert.deepEqual(await marked(), []);
    assert.equal(await evaluate(`document.querySelector('.playButtons').getBoundingClientRect().bottom`), row.bottom, 'what opens does not move the buttons');
    await tap(3);
    assert.deepEqual(await marked(), [3]);
    await tap(4);
    assert.deepEqual(await marked(), [3, 4]);
    await shot('marked');
    await evaluate(`document.querySelector('.loopEnd.to button:last-child').click()`);
    await sleep(100);
    assert.deepEqual(await marked(), [3, 4, 5]);
    await evaluate(`document.querySelector('.loopEnd.to button').click()`);
    console.log('✓ Two taps mark the bars between them, and the arrows move an end by one');

    await evaluate('score.tempoPercent = 200');
    await press('Play');
    await until(() => evaluate('!!score._activeHighlightEvent'), 'playing');
    let bars = await heard(4);
    assert.ok(bars.length >= 6 && bars.every((b, i) => b === (bars[0] === 3 ? [3, 4] : [4, 3])[i % 2]), JSON.stringify(bars));
    console.log(`✓ Only the marked bars are played, over and over: ${bars.join(' ')}`);

    // Widened while playing: the music goes on from where it is.
    await until(() => evaluate('score._activeHighlightEvent && score._bars[3].start <= score._activeHighlightEvent.startChar'), 'bar 4');
    await choose('Whole tune');
    bars = await heard(2.5);
    assert.ok(bars[0] === 4 && bars[1] === 5 && !bars.includes(1), JSON.stringify(bars));
    await choose('C');
    await sleep(600);
    bars = await heard(3);
    assert.ok(bars.every(b => b >= 10 && b <= 13) && new Set(bars).size === 4, JSON.stringify(bars));
    assert.equal(await evaluate('score.paused'), false);
    console.log('✓ Another mark is taken over while playing, going on from the same place when it is inside');

    await press('Pause');
    await sleep(200);
    await choose('A');
    assert.equal(await evaluate('score.paused'), true);
    await press('Play');
    await sleep(700);
    bars = await heard(5.5);
    assert.ok(bars.length > 6 && bars.every((b, i) => !i || b === (bars[i - 1] === 5 ? 2 : bars[i - 1] + 1)), JSON.stringify(bars));
    console.log(`✓ Marked while paused, part A is played next: ${bars.join(' ')}`);

    await press('Sound');
    await sleep(200);
    await shot('sound');
    await evaluate(`document.querySelector('.playPanel .v-input--switch input').click()`);
    await press('Sound');
    await sleep(200);
    await choose('B');
    await sleep(600);
    // Seconds until the music starts, negative once it has.
    const ahead = () => evaluate('score.midiBuffer ? score.midiBuffer.startTimeSec - score.audioContext.currentTime : null');
    assert.ok(await ahead() < 0, 'switched on while playing, it does not stop the music');
    await press('Restart');
    await until(async () => await ahead() > 0, 'the count-in');
    const counted = await evaluate('score.midiBuffer.startTimeSec');
    await press('Pause');
    await sleep(300);
    assert.equal(await evaluate('score._activeHighlightEvent === null || score.paused'), true);
    await press('Play');
    await until(async () => await ahead() > 0, 'counting in again after a pause in it');
    assert.ok(await evaluate('score.midiBuffer.startTimeSec') > counted);
    await until(async () => await ahead() < 0, 'the music');
    const began = await evaluate('score.midiBuffer.startTimeSec');
    await until(async () => await evaluate('score.midiBuffer.startTimeSec') > began, 'the second time round');
    const round = await evaluate('score.midiBuffer.startTimeSec') - began;
    const music = await evaluate('score._soundPass.length / score._barLength * score._msPerMeasure() / 1000');
    assert.ok(Math.abs(round - music) < 0.01, `round ${round}, music ${music}`);
    console.log('✓ The count-in comes before the start, also after a pause in it, and not before the repeat');

    await press('Loop');
    await sleep(500);
    assert.deepEqual(await evaluate('[score.looping, score.mark, score.paused]'), [false, null, false]);
    await until(() => evaluate('score.paused'), 'the tune to end', 20000);
    console.log('✓ Loop off: the tune goes on to its end and stops');

    await press('Full');
    await press('Loop');
    await sleep(400);
    await tap(8);
    assert.deepEqual(await marked(), [8]);
    const fits = await evaluate(`(() => { const b = document.querySelector('.scoreBar.marked').getBoundingClientRect(), s = document.querySelector('.abcSheetMusic svg').getBoundingClientRect();
        return b.height > 20 && b.height < 120 && b.top >= s.top - 1 && b.bottom <= s.bottom + 1; })()`);
    assert.equal(fits, true);
    await shot('full');
    console.log('✓ The same in full screen');

    for (const [id, choices] of [[2, ['Whole tune', 'A?', 'B?']], [3, ['Whole tune']]]) {
        await send('Page.navigate', { url: `${origin}/tune?tuneID=${id}&settingID=100${id}` });
        await sleep(500);
        await until(() => evaluate(`!!document.querySelector('.abcSheetMusic svg')`), 'the score');
        await press('Loop');
        await sleep(200);
        assert.deepEqual(await evaluate(`[...document.querySelectorAll('.loopChoices button')].map(b => b.textContent.trim())`), choices);
    }
    await shot('plain');
    // No chords here: a melody turned off elsewhere must not leave silence.
    const reopen = async () => {
        await send('Page.navigate', { url: `${origin}/__seed` });
        await until(() => evaluate(`location.pathname === '/__seed'`), 'seed origin');
        await send('Page.navigate', { url: `${origin}/tune?tuneID=1&settingID=1001` });
        await until(() => evaluate(`!!document.querySelector('.abcSheetMusic svg')`), 'the score');
        await findScore();
        return evaluate('({ ...score.volumes, countIn: score.countIn, speed: score.tempoPercent })');
    };
    await findScore();
    assert.equal(await evaluate('score.countIn'), true, 'set on another tune');
    await evaluate(`score.setVolume('metronome', 40); score.setVolume('melody', 30); score.tempoPercent = 50; score.tempoChanged()`);
    assert.deepEqual(await reopen(), { melody: 30, chords: 100, metronome: 40, countIn: true, speed: 100 });
    await evaluate(`score.setVolume('metronome', 0); score.setVolume('melody', 0)`);
    assert.equal((await reopen()).melody, 100);
    await press('Sound'); await sleep(300);
    await shot('remembered');
    assert.equal(await evaluate(`JSON.parse(localStorage.getItem('playSound')).melody`), 0, 'opening a tune changes no setting');
    await evaluate(`score.setVolume('melody', 95)`);
    assert.deepEqual(await reopen(), { melody: 95, chords: 100, metronome: 0, countIn: true, speed: 100 });
    await press('Loop'); await sleep(200);
    console.log('✓ Volumes and count-in go with the user to other tunes and the next start, the speed does not');
    console.log('✓ Without repeat signs the parts are a guess, or there are none');
    await press('Loop'); await sleep(200);
    await press('Speed'); await sleep(200);
    assert.equal(await evaluate(`!!document.querySelector('.loopChoices')`), false);
    await press('Loop'); await sleep(200);
    assert.equal(await evaluate(`!!document.querySelector('.loopChoices') && ${button('Loop')}.getAttribute('aria-pressed')`), 'true');
    await press('Loop'); await sleep(200);
    assert.equal(await evaluate(`${button('Loop')}.getAttribute('aria-pressed')`), 'false');
    console.log('✓ From Speed, Loop goes back to its settings, and switches off at the next tap');

    // One of several settings open: the row is at the bottom of the screen and
    // outside the list, which can hide what is fixed inside it.
    await send('Page.navigate', { url: `${origin}/tune?tuneID=4&settingID=2005` });
    await until(() => evaluate(`!!document.querySelector('.abcSheetMusic svg')`), 'one of several settings');
    const rows = () => evaluate(`[...document.querySelectorAll('.playControls')].filter(e => e.offsetHeight).map(e => ({
        inList: !!e.closest('.v-expansion-panels'), atBottom: Math.abs(e.getBoundingClientRect().bottom - innerHeight) < 1 }))`);
    const head = n => evaluate(`document.querySelectorAll('.expansionPanel .v-expansion-panel-header')[${n}].click()`);
    await sleep(500);
    assert.deepEqual(await rows(), [{ inList: false, atBottom: true }]);
    // Opening another closes the first, and what it played.
    const open = () => evaluate(`[...document.querySelectorAll('.expansionPanel')].map((e, i) => e.classList.contains('v-expansion-panel--active') ? i : -1).filter(i => i >= 0)`);
    const first = await open();
    await findScore(); await press('Play');
    await until(() => evaluate(`!window.score.paused && !window.score.preparing`), 'the first setting to play');
    await head(7); await sleep(1000);
    assert.equal(first.length, 1);
    assert.deepEqual(await open(), [7]);
    assert.deepEqual(await rows(), [{ inList: false, atBottom: true }]);
    assert.equal(await evaluate(`window.score.paused`), true, 'a closed setting is silent');
    assert.ok(await evaluate(`document.querySelectorAll('.expansionPanel')[7].getBoundingClientRect().top >= 50`));
    await head(7); await sleep(800);
    assert.deepEqual(await rows(), [], 'none open, nothing to control');
    await evaluate(`document.querySelector('#app').__vue__.$router.push('/settings').then(() => true)`);
    await sleep(500);
    assert.deepEqual(await rows(), [], 'it goes with the page');
    console.log('✓ One setting is open at a time, and the row at the bottom is its own');
    assert.deepEqual(errors, []);
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
