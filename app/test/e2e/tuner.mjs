// The tuner in the built app, with a synthetic fiddle as the microphone: the
// readings, how still they are, the tones it plays, and who closes the
// microphone. Run after building the app: npm run test:tuner
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';
import { PitchDetector } from '../../src/js/pitchDetector.mjs';
import { centsBetween } from '../../src/js/tuner.mjs';
import { wavHeader } from '../../src/js/wav.mjs';

const dist = process.env.DIST || fileURLToPath(new URL('../../dist/', import.meta.url));
assert.ok(existsSync(path.join(dist, 'index.html')), 'Build the app first');
const work = mkdtempSync(path.join(tmpdir(), 'ff-tuner-'));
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
// What the microphone hears, over and over: a fiddle's D string 12 cents flat
// for five seconds, then its A string 1 cent sharp for five.
const RATE = 48000;
const heard = path.join(work, 'fiddle.wav');
{
    const samples = new Int16Array(10 * RATE);
    let phase = 0;
    for (let i = 0; i < samples.length; i++) {
        phase += 2 * Math.PI * (i < 5 * RATE ? 440 * 2 / 3 * 2 ** (-12 / 1200) : 440 * 2 ** (1 / 1200)) / RATE;
        const note = [0.6, 1, 0.7, 0.5, 0.45, 0.3, 0.25].reduce((sum, a, k) => sum + a * Math.sin((k + 1) * phase + k * k), 0);
        samples[i] = 32767 * 0.1 * (note + 0.1 * (Math.random() - 0.5));
    }
    writeFileSync(heard, Buffer.concat([Buffer.from(wavHeader(samples.byteLength, RATE)), Buffer.from(samples.buffer)]));
}

const chrome = spawn(CHROME, [...BASE_ARGS, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${heard}`,
    // Chrome's sandboxed audio process may not read that file.
    '--disable-features=AudioServiceSandbox,AudioServiceOutOfProcess', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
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
async function until(fn, label, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await fn()) return; await sleep(100); }
    writeFileSync(path.join(tmpdir(), 'folkfriend-tuner-failure.png'),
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
        window.__tracks = [];
        const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async c => { const s = await open(c); window.__tracks.push(...s.getTracks()); return s; };
        const create = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () {
            const o = create.call(this); window.__tone = this.createAnalyser(); window.__tone.fftSize = 8192; o.connect(window.__tone); return o; };` });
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
    await send('Page.navigate', { url: `${origin}/` });
    const click = selector => evaluate(`(e => { if (!e) throw new Error('missing: ' + ${JSON.stringify(selector)}); e.click(); })(document.querySelector(${JSON.stringify(selector)}))`);
    const text = selector => evaluate(`(document.querySelector(${JSON.stringify(selector)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    const openMics = () => evaluate(`window.__tracks.filter(t => t.readyState === 'live').length`);
    const shot = async name => writeFileSync(path.join(tmpdir(), name),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const listening = () => evaluate(`document.body.textContent.includes('Stop monitoring')`);

    await until(() => evaluate(`!!document.querySelector('a[href$="/tuner"]')`), 'the menu');
    await evaluate(`localStorage.setItem('tuner', JSON.stringify({ instrument: 'violin' }))`);
    await click('a[href$="/tuner"]');
    await until(async () => await text('.tunerNote') === 'D4', 'the D string', 20000);
    await until(async () => await text('.tunerDetail') === '−12 cents', 'its 12 cents');
    assert.equal(await text('.tunerAdvice'), 'Too low: tune up');
    await sleep(400);
    await shot('folkfriend-tuner-flat.png');
    console.log('✓ A flat D string is shown, 12 cents low');

    await until(async () => await text('.tunerNote') === 'A4', 'the A string');
    await until(async () => await text('.tunerAdvice') === 'In tune', 'in tune');
    await sleep(600);
    await shot('folkfriend-tuner.png');
    // Every frame for three seconds: what is on show, and where the needle is.
    const frames = await evaluate(`(async () => { const out = [], needle = document.querySelector('.tunerNeedle');
        for (const end = performance.now() + 3000; performance.now() < end;) { await new Promise(requestAnimationFrame);
            out.push([document.querySelector('.tunerNote').textContent.trim() + document.querySelector('.tunerDetail').textContent, parseFloat(needle.style.left)]); }
        return out; })()`);
    const needle = frames.map(f => f[1]);
    const spread = Math.max(...needle) - Math.min(...needle);
    console.log(`  over 3 s the needle moved ${spread.toFixed(2)} cents`);
    assert.deepEqual([...new Set(frames.map(f => f[0]))], ['A4+1 cents']);
    assert.ok(spread < 0.5);
    console.log('✓ In tune, and it stands still');

    await click('[aria-label="Play G3"]');
    await sleep(700);
    const played = await evaluate(`(() => { const a = new Float32Array(8192); window.__tone.getFloatTimeDomainData(a); return { rate: window.__tone.context.sampleRate, samples: [...a] }; })()`);
    const pitch = new PitchDetector(played.rate).detect(Float32Array.from(played.samples)).frequency;
    console.log(`  the G string's tone is ${pitch.toFixed(3)} Hz`);
    assert.ok(Math.abs(centsBetween(pitch, 440 * 4 / 9)) < 0.1, 'a pure fifth below D');
    assert.equal(await text('.tunerNote'), 'G3');
    assert.match(await text('.tunerAdvice'), /^Playing/);
    await shot('folkfriend-tuner-tone.png');
    await click('[aria-label="Play G3"]');
    await until(async () => /^[DA]4$/.test(await text('.tunerNote')), 'listening again');
    assert.equal(await evaluate('window.__tone.context.state'), 'closed');
    console.log('✓ A string is played at its pure pitch, and then it listens again');

    const choose = async (label, option) => {
        const active = '.v-menu__content.menuable__content__active .v-list-item';
        await evaluate(`[...document.querySelectorAll('.tuner .v-select')].find(s => s.textContent.includes(${JSON.stringify(label)})).querySelector('.v-input__slot').click()`);
        await until(() => evaluate(`[...document.querySelectorAll('${active}')].some(i => i.textContent.trim() === ${JSON.stringify(option)})`), option);
        await sleep(400);
        await evaluate(`[...document.querySelectorAll('${active}')].find(i => i.textContent.trim() === ${JSON.stringify(option)}).click()`);
        await sleep(400);
    };
    const choices = () => text('.tunerTemperament');
    assert.match(await choices(), /Pure fifths/);
    await shot('folkfriend-tuner-pure.png');
    await choose('Instrument', 'Any instrument (all notes)');
    assert.match(await choices(), /Equal temperament/, 'said for every instrument');
    await shot('folkfriend-tuner-all.png');
    await choose('Temperament', 'Just intonation');
    assert.match(await choices(), /Key/);
    assert.match(await text('[aria-label="Play F♯4"]'), /−16$/);
    await shot('folkfriend-tuner-just.png');
    console.log('✓ The temperament is always named, and can be chosen');

    assert.equal(await openMics() > 0, true);
    await click('a[href$="/"]');
    await until(async () => await openMics() === 0, 'the microphone to be closed');
    console.log('✓ Leaving the page closes the microphone');

    await evaluate(`[...document.querySelectorAll('.monitor-row .v-btn')].find(b => b.textContent.includes('Monitor')).click()`);
    await until(async () => await listening() && await openMics() > 0, 'the Search page listening');
    const before = await evaluate('window.__tracks.length');
    await click('a[href$="/tuner"]');
    await until(async () => /^[DA]4$/.test(await text('.tunerNote')), 'reading along');
    assert.equal(await evaluate('window.__tracks.length'), before, 'no second microphone');
    await click('a[href$="/"]');
    await sleep(500);
    assert.ok(await listening() && await openMics() > 0, 'left open');
    console.log('✓ A microphone that was already open is shared, and left open');
    assert.deepEqual(errors, []);
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
