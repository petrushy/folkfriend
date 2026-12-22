// The live view following a session recording, in the built app: a generated
// WAV, a small seeded tune index and Chrome's fake microphone.
// Run after building the app: npm run test:live-view-recording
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
const work = mkdtempSync(path.join(tmpdir(), 'ff-live-view-recording-'));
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
    writeFileSync(path.join(tmpdir(), 'folkfriend-live-view-failure.png'),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    throw new Error(`Timed out: ${label}\n${await overlayText()}`);
}
// Clicks a control of the live view by its label, passed as data, not as code.
async function press(label) {
    const { result } = await send('Runtime.evaluate', { expression: 'document' });
    const r = await send('Runtime.callFunctionOn', { objectId: result.objectId, returnByValue: true, arguments: [{ value: label }],
        functionDeclaration: `function (label) {
            const b = [...this.querySelectorAll('.liveScoreOverlay [aria-label]')].find(e => e.getAttribute('aria-label') === label);
            if (b) b.click();
            return !!b;
        }` });
    return r.result.value;
}
const overlayText = () => evaluate(`(document.querySelector('.liveScoreOverlay')?.textContent || '').replace(/\\s+/g, ' ')`);
const shows = async (...texts) => { const t = await overlayText(); return texts.every(x => t.includes(x)); };
const mics = () => evaluate(`window.__mics.filter(t => t.readyState === 'live').length`);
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
    // Every microphone track the page is ever given.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__mics = [];
        if (navigator.mediaDevices) { const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async c => { const s = await gum(c); window.__mics.push(...s.getTracks()); return s; }; }` });
    await send('Page.navigate', { url: `${origin}/__seed` });
    await until(() => evaluate(`location.pathname === '/__seed'`), 'seed origin');
    // 24 s: tune One 0-8, nothing 8-12, tune Two 12-20, nothing to the end.
    await evaluate(`(async () => {
        localStorage.setItem('userSettings', JSON.stringify({ tuneDatasets: ['thesession'], autoUpdateTuneData: false, geoTagDetections: false }));
        const settings = {}, aliases = {};
        for (let n = 1; n <= 150; n++) {
            aliases[n] = ['fixture tune ' + n];
            settings[1000 + n] = { tune_id: String(n), meter: '4/4', mode: 'Dmajor', dance: 'reel', composer: '', origin: '',
                abc: 'ABcd efga|gfed cBAG|ABcd efga|gfed cBAG|', contour: 'xxqqsttvxvvooqstvxxqqstvxzAxvsqAAzxqqstvx' };
        }
        const raw = JSON.stringify({ settings, aliases });
        const rate = 8000, seconds = 24, n = rate * seconds, buffer = new ArrayBuffer(44 + n * 2), v = new DataView(buffer);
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
                listenedSeconds: seconds, tunes: [tune(1, 0, 8), tune(2, 12, 20)] }],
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
    await until(() => shows('Fixture tune 1', 'From recording: Tuesday at the pub', 'Playing'), 'the recording in the live view');
    await until(() => evaluate(`[...document.querySelectorAll('.liveScoreBody svg')].some(e => e.textContent.includes('Sheet Music'))`), 'the score');
    assert.equal(await mics(), 0, 'no microphone while a recording plays');
    assert.ok(!(await overlayText()).includes('Listen with microphone'));
    assert.ok(await evaluate(`!document.querySelector('.liveScoreOverlay .rejectBtn, .liveScoreOverlay .captureBtn, .liveScoreOverlay .freshnessLed')`), 'no microphone controls');
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), 'fits a phone');
    // Down three steps on the slider, and it reaches the audio with its pitch kept.
    const speed = () => evaluate(`(() => { const a = document.querySelector('audio'); return [a.playbackRate, a.preservesPitch]; })()`);
    await evaluate(`document.querySelector('.recordingSpeed [role=slider]').focus()`);
    for (let i = 0; i < 3; i++) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
    }
    await until(() => shows('Speed 85%'), 'slower');
    assert.deepEqual(await speed(), [0.85, true]);
    await shot('folkfriend-live-view-recording.png');
    await evaluate(`document.querySelector('.recordingSpeedLabel').click()`);
    await until(() => shows('Speed 100%'), 'normal speed again');
    assert.deepEqual(await speed(), [1, true]);
    console.log('✓ The tune can be slowed down, and put back to normal speed');
    console.log('✓ A playing recording is shown from the session\'s tune list, with no microphone');

    // Tune One ends at 8 s: looped, the playhead goes back instead of on.
    const at = () => evaluate(`document.querySelector('audio').currentTime`);
    assert.ok(await press('Loop the current tune'), 'the loop button');
    await until(async () => (await at()) > 7, 'the end of the tune');
    await until(async () => (await at()) < 3, 'the loop going round');
    assert.ok(await shows('Fixture tune 1', 'Playing'));
    await shot('folkfriend-live-view-loop.png');
    assert.ok(await press('Stop looping Fixture tune 1'), 'the button turns it off');
    console.log('✓ The current tune loops until the button is tapped again');

    await until(() => shows('Fixture tune 1', 'Between tunes'), 'the gap between tunes');
    await until(() => shows('Fixture tune 2', 'Playing'), 'the next tune');
    console.log('✓ It keeps the last tune between tunes and changes by itself');

    await press('Previous tune');
    await until(() => shows('Fixture tune 1', 'Playing'), 'previous tune');
    await press('Pause recording');
    await until(() => shows('Fixture tune 1', 'Paused', 'Listen with microphone'), 'paused');
    await sleep(500);
    assert.equal(await mics(), 0, 'pausing does not open the microphone');
    await shot('folkfriend-live-view-paused.png');
    await press('Next tune');
    await until(() => shows('Fixture tune 2', 'Playing'), 'next tune');
    await press('Forward 15 seconds');
    await until(() => shows('Fixture tune 2', 'Recording ended', 'Listen with microphone'), 'the end of the recording');
    assert.equal(await mics(), 0);
    console.log('✓ The controls work; pausing and ending keep the score and leave the microphone alone');

    await evaluate(`document.querySelector('.liveScoreOverlay .listenBtn').click()`);
    await until(async () => (await mics()) > 0 && await shows('Listening…'), 'listening');
    assert.ok(!(await overlayText()).includes('From recording'));
    console.log('✓ One tap turns it over to the microphone');

    // The lock screen's play button reaches the player underneath.
    await evaluate(`document.querySelector('audio').play()`);
    await until(async () => (await mics()) === 0 && await shows('From recording', 'Playing'), 'back to the recording');
    console.log('✓ Playing again takes the view back and releases the microphone');

    await evaluate(`document.querySelector('.exitFollowBtn').click()`);
    await until(() => evaluate(`!document.querySelector('.liveScoreOverlay')`), 'closed');
    assert.equal(await evaluate(`document.querySelector('audio').paused`), false, 'closing leaves it playing');
    assert.deepEqual(errors, []);
    console.log('✓ Closing the view leaves the recording playing; no page errors');
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
