// Converting a stored recording to MP3, in the built app and with its bundled
// worker: from the live view's hint, through the dialog, to line marking being
// available, with the recording playing throughout.
// Run after building the app: npm run test:convert-recording
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
assert.ok(existsSync(path.join(dist, 'index.html')), 'Build the app first');
const work = mkdtempSync(path.join(tmpdir(), 'ff-convert-recording-'));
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
async function until(fn, label, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await fn()) return; await sleep(100); }
    writeFileSync(path.join(tmpdir(), 'folkfriend-convert-failure.png'),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    throw new Error(`Timed out: ${label}\n${await bodyText()}`);
}
const bodyText = () => evaluate(`document.body.innerText.replace(/\\s+/g, ' ')`);
const shows = async text => (await bodyText()).includes(text);
// Clicks the visible button with this text, passed as data, not as code.
async function press(label) {
    const { result } = await send('Runtime.evaluate', { expression: 'document' });
    const r = await send('Runtime.callFunctionOn', { objectId: result.objectId, returnByValue: true, arguments: [{ value: label }],
        functionDeclaration: `function (label) {
            const b = [...this.querySelectorAll('button')].filter(e => e.offsetParent && e.innerText.trim().toLowerCase() === label.toLowerCase()).pop();
            if (b) b.click();
            return !!b;
        }` });
    assert.ok(r.result.value, `no button "${label}"`);
}
const stored = () => evaluate(`new Promise((resolve, reject) => {
    const r = indexedDB.open('keyval-store');
    r.onerror = reject;
    r.onsuccess = () => { const q = r.result.transaction('keyval').objectStore('keyval').get('sessionAudio:evening');
        q.onsuccess = () => { r.result.close(); const m = q.result; resolve({ mime: m.mimeType, pieces: m.segments.map(s => s.index), seconds: m.totalSeconds }); }; };
})`);
const shot = async name => writeFileSync(path.join(tmpdir(), name),
    Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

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
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send('Page.navigate', { url: `${origin}/__seed` });
    await until(() => evaluate(`location.pathname === '/__seed'`), 'seed origin');
    // Eleven minutes: long enough that a WAV has no line marking.
    await evaluate(`(async () => {
        localStorage.setItem('userSettings', JSON.stringify({ tuneDatasets: ['thesession'], autoUpdateTuneData: false, geoTagDetections: false, liveAutoCenter: true }));
        const settings = {}, aliases = {};
        for (let n = 1; n <= 150; n++) {
            aliases[n] = ['fixture tune ' + n];
            settings[1000 + n] = { tune_id: String(n), meter: '4/4', mode: 'Dmajor', dance: 'reel', composer: '', origin: '',
                abc: 'ABcd efga|gfed cBAG|ABcd efga|gfed cBAG|', contour: 'xxqqsttvxvvooqstvxxqqstvxzAxvsqAAzxqqstvx' };
        }
        const raw = JSON.stringify({ settings, aliases });
        const rate = 8000, seconds = 660, n = rate * seconds, buffer = new ArrayBuffer(44 + n * 2), v = new DataView(buffer);
        const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
        v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 2, true);
        for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * 440) * 8000, true);
        const id = 'evening', bytes = buffer.byteLength;
        const tune = (tuneId, from, to) => ({ tuneId: String(tuneId), settingId: String(1000 + tuneId), title: 'Fixture tune ' + tuneId,
            startSeconds: from, endSeconds: to, audioStartSeconds: from, audioAnchorSeconds: from, audioEndSeconds: to, bestScore: 0.8 });
        const segment = { index: 0, trackIndex: 0, startSeconds: 0, durationSeconds: seconds, bytes };
        const entries = {
            'ffIndexRaw:thesession': raw,
            'ffIndexManifest:thesession': { schema: 3, dataset: 'thesession', v: 99999, date: '', savedAt: Date.now(), bytes: raw.length },
            liveSessions: [{ id, name: 'Tuesday at the pub', customName: true, startedAt: Date.now() - 1e6, endedAt: Date.now() - 9e5,
                listenedSeconds: seconds, tunes: [tune(1, 0, 300), tune(2, 320, 640)] }],
            ['sessionAudioSeg:' + id + ':0']: { sessionId: id, ...segment, chunks: [{ startSeconds: 0, bytes, init: true }], mimeType: 'audio/wav', data: buffer },
            ['sessionAudio:' + id]: { schema: 1, sessionId: id, mimeType: 'audio/wav', startedAt: Date.now(), totalSeconds: seconds, bytes, segments: [segment],
                tracks: [{ index: 0, startSeconds: 0, durationSeconds: seconds, init: null, mimeType: 'audio/wav', wholeFile: true }], finalizedAt: Date.now() },
        };
        await new Promise((resolve, reject) => {
            const r = indexedDB.open('keyval-store');
            r.onupgradeneeded = () => r.result.createObjectStore('keyval');
            r.onsuccess = () => { const db = r.result, tx = db.transaction('keyval', 'readwrite');
                for (const [k, value] of Object.entries(entries)) tx.objectStore('keyval').put(value, k);
                tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = reject; };
            r.onerror = reject;
        });
    })()`);
    await send('Page.navigate', { url: `${origin}/session-analysis` });
    await until(() => evaluate(`document.body && document.body.textContent.includes('Tuesday at the pub')`), 'the session list');
    await evaluate(`[...document.querySelectorAll('.v-list-item, tr, a, button')].filter(e => e.textContent.includes('Tuesday at the pub')).pop().click()`);
    await until(() => evaluate(`!!document.querySelector('[aria-label="Play recording"]')`), 'the player');
    await evaluate(`document.querySelector('[aria-label="Play recording"]').click()`);
    await until(() => evaluate(`!!document.querySelector('[aria-label="Pause playback"]')`), 'playback');
    await evaluate(`document.querySelector('[aria-label="Open live view"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await until(() => shows('line marking needs an MP3'), 'the reason there is no line marking');
    await shot('folkfriend-convert-live.png');
    await press('Review conversion');
    await until(() => shows('Follow the music line by line'), 'the suggestion under the player');
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), 'fits a phone');
    await shot('folkfriend-convert-suggest.png');
    await press('Review conversion…');
    await until(() => shows('Now: WAV'), 'the dialog');
    assert.ok(await shows('After: MP3, up to'));
    await sleep(400);
    await shot('folkfriend-convert-dialog.png');
    console.log('✓ The live view says why, and leads to the conversion with its consequences');

    const at = () => evaluate(`document.querySelector('audio').currentTime`);
    const before = await at();
    await press('Convert');
    await until(() => shows('Converted to MP3.'), 'the conversion', 60000);
    const after = await stored();
    assert.equal(after.mime, 'audio/mpeg');
    assert.ok(!after.pieces.includes(0) && Math.abs(after.seconds - 660) < 0.1, JSON.stringify(after));
    assert.ok(!(await shows('Follow the music line by line')), 'nothing left to suggest');
    await until(() => evaluate(`!!document.querySelector('[aria-label="Pause playback"]')`), 'still playing');
    await until(async () => (await at()) > before, 'from where it was');
    assert.ok((await at()) < before + 60);
    await shot('folkfriend-convert-done.png');
    console.log('✓ Converted while playing, which carried on');

    await evaluate(`document.querySelector('[aria-label="Open live view"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await until(() => evaluate(`!!document.querySelector('.positionReadout, .liveScoreOverlay')`), 'the live view');
    await sleep(1500);
    assert.ok(!(await shows('line marking needs an MP3')));
    assert.deepEqual(errors, []);
    console.log('✓ Line marking is available; no page errors');
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
