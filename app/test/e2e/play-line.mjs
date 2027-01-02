// A tune's page in the built app, playing its score: the line being played is
// marked beside the note while Follow is on, and Follow goes over from
// listening to the user to the app's playing, with the microphone closed.
// Run after building the app: npm run test:play-line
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
const work = mkdtempSync(path.join(tmpdir(), 'ff-play-line-'));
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
    writeFileSync(path.join(tmpdir(), 'folkfriend-play-line-failure.png'),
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
            settings[1000 + n] = { tune_id: String(n), meter: '6/8', mode: 'Dmajor', dance: 'jig', composer: '', origin: '',
                abc: '|:DFA dAF|DFA dAF|DFA dAF|DFA dAF:|\\nABA BAB|ABA BAB|ABA BAB|ABA BAB|\\ndBd BdB|dBd BdB|dBd BdB|dBd BdB|\\nFEF EFE|FEF EFE|FEF EFE|FEF EFE|', contour: 'qsqqsvxxvxzCECzxvxzxvssqqsvv' };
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
    const follow = `[...document.querySelectorAll('.abcControls')].find(b => b.textContent.trim() === 'Follow')`;
    await until(() => evaluate(`!!${follow} && !!document.querySelector('.abcSheetMusic svg')`), 'the score');
    await evaluate(`(() => {
        window.score = (function find(vm) { if (vm.$options.name === 'AbcDisplay') return vm;
            for (const c of vm.$children) { const hit = find(c); if (hit) return hit; } })(document.querySelector('#app').__vue__.$root);
        window.scrolls = 0;
        const real = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (...a) { if (this.className === 'followAnchor') window.scrolls++; return real.apply(this, a); };
    })()`);
    const band = () => evaluate(`!!document.querySelector('.followBand')`);
    const note = () => evaluate(`!!document.querySelector('.abcjs-current-note')`);
    const press = () => evaluate(`${follow}.click()`);
    const shot = async name => writeFileSync(path.join(tmpdir(), `folkfriend-play-line-${name}.png`),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await evaluate(`(() => {
        window.tracks = [];
        const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (...a) => { const s = await real(...a); window.tracks.push(...s.getTracks()); return s; };
    })()`);
    const micOpen = () => evaluate(`window.tracks.some(t => t.readyState === 'live')`);
    const lit = () => evaluate(`${follow}.getAttribute('aria-pressed') === 'true'`);

    await evaluate('score.playButton()');
    await until(note, 'the note to be marked');
    assert.equal(await band(), false);
    console.log('✓ Marking off: the note is marked and the line is not');

    await press();
    await until(band, 'the line to be marked');
    assert.equal(await note(), true);
    assert.equal(await evaluate(`JSON.parse(localStorage.getItem('userSettings')).liveAutoCenter`), true);
    console.log('✓ Turned on while playing: both are marked, and the live view has the same setting');

    // The marked note must lie inside the marked line, all the way through.
    await sleep(600);
    await shot('marked');
    const seen = await evaluate(`(async () => {
        const seen = { lines: [], out: 0, samples: 0 };
        for (const end = performance.now() + 40000; !score.paused && performance.now() < end;) {
            await new Promise(r => setTimeout(r, 50));
            const note = document.querySelector('.abcjs-current-note'), to = document.querySelector('.followAnchor');
            if (!note || !to) continue;
            if (seen.lines[seen.lines.length - 1] !== score.markedLine) seen.lines.push(score.markedLine);
            const n = note.getBoundingClientRect(), b = to.getBoundingClientRect(), middle = (n.top + n.bottom) / 2;
            seen.samples++;
            if (middle < b.top || middle > b.bottom) seen.out++;
        }
        return { ...seen, scrolls: window.scrolls };
    })()`);
    assert.deepEqual(seen.lines, [0, 1, 2, 3], JSON.stringify(seen));
    assert.ok(seen.samples > 100 && seen.out === 0, JSON.stringify(seen));
    assert.ok(seen.scrolls >= 4, JSON.stringify(seen));
    assert.equal(await band() || await note(), false, 'the end of the tune clears both');
    console.log(`✓ The note was inside the marked line in all ${seen.samples} samples, through the repeat to the end`);

    // Scrolling by hand, and a pause, leave the page where the user put it.
    await evaluate('score.playButton()');
    await until(band, 'the line on the second play');
    await evaluate(`window.dispatchEvent(new WheelEvent('wheel')); window.scrolls = 0;`);
    await until(() => evaluate('score.playLine === 1'), 'the next line');
    assert.equal(await evaluate('window.scrolls'), 0);
    await evaluate('score.playButton()');
    await sleep(8500);
    assert.deepEqual(await evaluate('[window.scrolls, score.paused, score.markedLine]'), [0, true, 1]);
    await evaluate('score.playButton()');
    await until(() => evaluate('window.scrolls > 0'), 'the page to return to the line');
    console.log('✓ A scroll by hand or a pause holds the page, and playing on returns to the line');

    await press();
    assert.equal(await micOpen(), false, 'Follow never listened while the app played');
    await until(async () => !(await band()), 'the line to be unmarked');
    assert.equal(await note(), true);
    await evaluate('score.stopPlaying()');
    console.log('✓ Turned off: only the note is marked');

    // From the user to the app.
    await press();
    await until(micOpen, 'the microphone to open');
    await until(async () => await lit() && await evaluate(`!!document.querySelector('.followReadout')`), 'listening to the user');
    await evaluate('score.playButton()');
    await until(async () => await note() && await band(), 'the app to be followed');
    assert.deepEqual([await micOpen(), await lit(), await evaluate(`!!document.querySelector('.followReadout')`)], [false, true, false]);
    await shot('handover');
    await evaluate('score.stopPlaying()');
    await sleep(1000);
    assert.deepEqual([await micOpen(), await lit()], [false, false]);
    console.log('✓ Play takes Follow over and closes the microphone; stopping does not open it again');

    // Play pressed before the microphone has finished opening.
    await evaluate(`${follow}.click(); score.playButton()`);
    await until(async () => await note() && await band(), 'playing');
    await sleep(1500);
    assert.deepEqual([await micOpen(), await lit()], [false, true]);
    await evaluate('score.stopPlaying()');
    await sleep(300);
    assert.equal(await lit(), false);
    console.log('✓ The same when play comes while the microphone is opening');
    assert.deepEqual(errors, []);
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
