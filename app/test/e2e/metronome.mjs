// The metronome in the built app: the clicks Chrome really plays are recorded
// and timed, while the page is kept busy. Also its panel, and the tune it is
// opened from. Run after building the app: npm run test:metronome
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
const work = mkdtempSync(path.join(tmpdir(), 'ff-metronome-'));
const profile = path.join(work, 'profile');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const types = { '.js': 'application/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const files = new Map(readdirSync(dist, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => path.join(f.parentPath, f.name)).map(f => ['/' + path.relative(dist, f).split(path.sep).join('/'), f]));
const server = createServer((req, res) => {
    if (req.url === '/__seed') { res.end('<html><body>Test setup</body></html>'); return; }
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
    writeFileSync(path.join(tmpdir(), 'folkfriend-metronome-failure.png'),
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
        window.Audio = class extends Audio { constructor(...a) { super(...a); window.__metronome = this; } };` });
    await evaluate(`(async () => {
        localStorage.setItem('userSettings', JSON.stringify({ tuneDatasets: ['thesession'], autoUpdateTuneData: false }));
        const settings = {}, aliases = {};
        for (let n = 1; n <= 150; n++) {
            aliases[n] = ['fixture tune ' + n];
            settings[1000 + n] = { tune_id: String(n), meter: '6/8', mode: 'Dmajor', dance: 'jig', composer: '', origin: '',
                abc: 'DFA dAF|DFA dAF|', contour: 'qsqqsvxxvxzCECzxvxzxvssqqsvv' };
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
    const click = selector => inPage(`function (selector) {
        const e = this.querySelector(selector);
        if (!e) throw new Error('missing: ' + selector);
        e.click(); }`, selector);
    const exists = selector => inPage('function (selector) { return !!this.querySelector(selector); }', selector);
    const panel = () => evaluate(`(document.querySelector('.menuable__content__active .metronomePanel')?.textContent || '').replace(/\\s+/g, ' ')`);
    const fromScore = '[aria-label="Metronome at this tune\'s beat and speed"]';
    await until(() => exists('.playButtons [aria-label^="Speed"]'), 'the score');
    await click('.playButtons [aria-label^="Speed"]');
    await until(() => exists(fromScore), 'the speed panel');

    await click(fromScore);
    await until(async () => (await panel()).includes('6/8'), 'the panel');
    assert.match(await panel(), /120.*6\/8.*dotted quarter notes a minute/);
    assert.equal(await evaluate('!!window.__metronome'), false, 'nothing plays until asked');
    console.log('✓ Opened from a jig: 6/8 at the speed its score plays');

    await click('[aria-label="Start metronome"]');
    await until(() => exists('[aria-label="Stop metronome"]'), 'the metronome to start');
    await sleep(400);
    await send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
        writeFileSync(path.join(tmpdir(), 'folkfriend-metronome.png'), Buffer.from(data, 'base64')));

    // The icon's light against the sound, frame by frame, over three seconds.
    const light = await evaluate(`(async () => { const icon = document.querySelector('.metronomeButton'), out = [];
        for (const end = performance.now() + 3000; performance.now() < end;) { await new Promise(requestAnimationFrame);
            out.push([(window.__metronome.currentTime - 0.05) % 0.5, +getComputedStyle(icon, '::before').opacity]); }
        return out; })()`);
    const near = light.filter(([ago]) => ago > 0.02 && ago < 0.06), between = light.filter(([ago]) => ago > 0.25 && ago < 0.47);
    assert.ok(near.length && near.every(([, o]) => o > 0.1), JSON.stringify(near));
    assert.ok(between.length && between.every(([, o]) => o === 0), JSON.stringify(between));
    console.log('✓ The icon lights up on the beat, and is dark between');

    // Everything the element plays, from here on, as samples.
    await evaluate(`(async () => {
        const ctx = new AudioContext();
        await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([\`registerProcessor('tap', class extends AudioWorkletProcessor {
            process([input]) { this.port.postMessage({ at: currentFrame, data: input[0] ? input[0].slice() : null }); return true; } });\`], { type: 'text/javascript' })));
        const tap = new AudioWorkletNode(ctx, 'tap');
        window.__heard = { rate: ctx.sampleRate, blocks: [] };
        tap.port.onmessage = ({ data }) => window.__heard.blocks.push(data);
        ctx.createMediaElementSource(window.__metronome).connect(tap).connect(ctx.destination);
        await ctx.resume();
    })()`);
    // The gaps between clicks, in ms, heard over `seconds`.
    async function listen(seconds, busy) {
        await evaluate('window.__heard.blocks.length = 0');
        for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) {
            if (busy) await evaluate('(() => { const t = performance.now(); while (performance.now() - t < 400); })()');
        }
        await sleep(300);
        return evaluate(`(() => { const { rate, blocks } = window.__heard, on = []; let last = -1e9;
            for (const { at, data } of blocks) if (data) data.forEach((v, i) => { if (Math.abs(v) > 0.02) { if (at + i - last > 0.05 * rate) on.push((at + i) / rate * 1000); last = at + i; } });
            return on.slice(1).map((t, i) => t - on[i]); })()`);
    }
    // The first gap may begin in the middle of a click.
    const worst = (gaps, beat) => Math.max(...gaps.slice(1).map(g => Math.abs(g - beat)));
    await sleep(500);
    const busy = await listen(12, true);
    console.log(`  ${busy.length + 1} clicks with the page blocked 80% of the time: at most ${worst(busy, 500).toFixed(3)} ms out`);
    assert.ok(busy.length > 18 && worst(busy, 500) < 1, String(busy));
    console.log('✓ A busy page does not move a click');

    await evaluate('window.__metronome.currentTime = window.__metronome.duration - 4');
    await sleep(700);
    const loop = await listen(7);
    console.log(`  where the file loops: at most ${worst(loop, 500).toFixed(3)} ms out`);
    assert.ok(loop.length > 10 && worst(loop, 500) < 30, String(loop));
    assert.ok(await evaluate('window.__metronome.currentTime < 10'), 'it went round');
    console.log('✓ It carries on when the file loops');

    for (let i = 0; i < 5; i++) await click('[aria-label="Faster"]');
    await sleep(1000);
    const faster = await listen(5);
    assert.ok(faster.length > 7 && worst(faster, 60000 / 125) < 1, String(faster));
    assert.match(await evaluate(`localStorage.getItem('metronome')`), /^\{"meter":"6\/8","bpm":125,/);
    console.log('✓ A new tempo is played, and remembered');

    const type = (label, value) => inPage(`async function (label, value) {
        const rest = () => new Promise(r => setTimeout(r, 50));
        const i = [...this.querySelectorAll('.metronomePanel .v-text-field')].find(f => f.textContent.includes(label)).querySelector('input');
        i.focus(); await rest(); i.value = value; i.dispatchEvent(new Event('input')); await rest(); i.blur(); await rest(); }`, label, value);
    await click('.metronomePanel .v-input--switch input');
    await until(async () => (await panel()).includes('Every (bars)'), 'the speed-up fields');
    await type('Faster by', '9999');
    await until(() => evaluate(`document.querySelectorAll('.metronomePanel .v-text-field input[type=number]')[0].value === '50'`), 'an impossible step to be corrected');
    await type('Faster by', '25'); await type('Every (bars)', '4'); await type('Up to', '175');
    await until(async () => (await panel()).includes('Starts at 125, stays at 175'), 'the speed-up summary');
    await sleep(700);
    await send('Page.captureScreenshot', { format: 'png' }).then(({ data }) =>
        writeFileSync(path.join(tmpdir(), 'folkfriend-metronome-speed-up.png'), Buffer.from(data, 'base64')));
    await evaluate('window.__metronome.currentTime = 0');
    const rising = await listen(11);
    // Eight clicks at each tempo, and the tempo after the last of them.
    const pace = rising.slice(1).map(g => Math.round(60000 / g));
    assert.deepEqual([...new Set(pace)], [125, 150, 175], String(pace));
    assert.equal(pace.filter(b => b === 150).length, 8);
    assert.match(await panel(), /Now 175/);
    await evaluate('window.__metronome.currentTime = window.__metronome.duration - 1');
    await sleep(2500);
    assert.ok(await evaluate('!window.__metronome.paused && window.__metronome.loop && window.__metronome.currentTime < 3'), 'the top tempo goes on');
    assert.ok(await exists('[aria-label="Stop metronome"]'));
    console.log('✓ It speeds up by the step, after the bars, and stays at the top');

    const spaces = await evaluate(`(() => { const r = ['.metronomeButton', '[aria-label="Open live view"]'].map(s => document.querySelector(s).getBoundingClientRect());
        r.push([...document.querySelectorAll('.v-app-bar .v-icon')].pop().getBoundingClientRect()); return [r[1].left - r[0].right, r[2].left - r[1].right]; })()`);
    assert.equal(spaces[0], spaces[1], 'even spacing in the app bar');

    await click('a[href$="/settings"]');
    await until(() => evaluate(`location.pathname === '/settings'`), 'another page');
    assert.equal(await evaluate('window.__metronome.paused'), false);
    console.log('✓ It plays on while the app is used');
    await evaluate('window.__metronome.pause()');
    await until(() => exists('.metronomeButton[aria-label="Metronome"]'), 'the button to follow an outside pause');
    console.log('✓ Stopped from outside the app, the button says so');
    await sleep(100);
    assert.equal(await evaluate(`document.querySelector('.metronomeButton').parentElement.style.getPropertyValue('--beat')`), '0.00');
    assert.deepEqual(errors, []);
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
