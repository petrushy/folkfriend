// The marked line of a session recording, in the built app: a synthesised tune
// recorded by the browser's own MediaRecorder, transcribed by the real WASM, and
// the band on screen compared with what is really playing each half second.
// Run after building the app: npm run test:recording-line (-- row: only the
// controls on the tune page)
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
const work = mkdtempSync(path.join(tmpdir(), 'ff-recording-line-'));
const profile = path.join(work, 'profile');
const rowOnly = process.argv[2] === 'row';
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
    writeFileSync(path.join(tmpdir(), 'folkfriend-recording-line-failure.png'),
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
    // Eight quavers a bar, 16 bars on 4 lines, no phrase repeated; 7 quavers a
    // second, so one time through is 18.3 s and a line 4.6 s.
    const setup = await evaluate(`(async () => {
        const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV';
        // D major from D4 up: letter offsets above MIDI 48, and their ABC.
        const notes = [[14, 'D'], [16, 'E'], [18, 'F'], [19, 'G'], [21, 'A'], [23, 'B'], [25, 'c'], [26, 'd'], [28, 'e'], [30, 'f'], [31, 'g']];
        let x = 7, at = 4; const tune = [];
        while (tune.length < 128) {
            x = (x * 1103515245 + 12345) % 2147483648;
            const next = at + [-3, -2, -1, 1, 2, 3][Math.floor(x / 65536) % 6];
            if (next < 0 || next >= notes.length) continue;
            at = next; tune.push(at);
        }
        let abc = '';
        tune.forEach((n, i) => { abc += notes[n][1] + (i % 32 === 31 ? '|\\n' : i % 8 === 7 ? '|' : i % 4 === 3 ? ' ' : ''); });
        const contour = tune.map(n => ALPHABET[notes[n][0]]).join('');
        const PACE = 7, SECONDS = 38;
        localStorage.setItem('userSettings', JSON.stringify({ tuneDatasets: ['thesession'], autoUpdateTuneData: false, geoTagDetections: false, liveAutoCenter: true }));
        const settings = {}, aliases = {};
        for (let n = 1; n <= 150; n++) {
            aliases[n] = ['fixture tune ' + n];
            settings[1000 + n] = { tune_id: String(n), meter: '4/4', mode: 'Dmajor', dance: 'reel', composer: '', origin: '', abc, contour };
        }
        const raw = JSON.stringify({ settings, aliases });

        const ctx = new AudioContext(); await ctx.resume();
        const out = ctx.createMediaStreamDestination();
        // The recorder does not start until something is feeding it.
        const silence = ctx.createConstantSource(); silence.offset.value = 0; silence.connect(out); silence.start();
        const type = ['audio/mp4', 'audio/webm;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
        const recorder = new MediaRecorder(out.stream, { mimeType: type, audioBitsPerSecond: 64000 });
        const blobs = [];
        recorder.ondataavailable = e => { if (e.data.size) blobs.push(e.data); };
        await new Promise(r => { recorder.onstart = r; recorder.start(1000); });
        const t0 = ctx.currentTime;
        for (let q = 0; q < SECONDS * PACE; q++) {
            const hz = 440 * Math.pow(2, (48 + notes[tune[q % 128]][0] - 69) / 12), from = t0 + q / PACE;
            const g = ctx.createGain(); g.connect(out);
            g.gain.setValueAtTime(0, from); g.gain.linearRampToValueAtTime(0.3, from + 0.01);
            g.gain.setValueAtTime(0.25, from + 0.8 / PACE); g.gain.linearRampToValueAtTime(0, from + 0.98 / PACE);
            [1, 0.5, 0.3, 0.2].forEach((level, h) => { const o = ctx.createOscillator(), p = ctx.createGain();
                o.frequency.value = hz * (h + 1); p.gain.value = level * 0.5; o.connect(p); p.connect(g); o.start(from); o.stop(from + 1 / PACE); });
        }
        await new Promise(r => setTimeout(r, SECONDS * 1000));
        await new Promise(r => { recorder.onstop = r; recorder.stop(); });
        await ctx.close();

        // Stored as the app does: segments of chunks, the first carrying the header.
        const id = 'evening', per = SECONDS / blobs.length, entries = {}, segments = [];
        const init = await blobs[0].arrayBuffer();
        for (let index = 0; index * 15 < blobs.length; index++) {
            const mine = blobs.slice(index * 15, index * 15 + 15), first = index * 15;
            const data = await new Blob(mine).arrayBuffer();
            const segment = { index, trackIndex: 0, startSeconds: first * per, durationSeconds: mine.length * per, bytes: data.byteLength };
            segments.push(segment);
            entries['sessionAudioSeg:' + id + ':' + index] = { sessionId: id, ...segment, mimeType: recorder.mimeType, data,
                chunks: mine.map((b, i) => ({ startSeconds: (first + i) * per, bytes: b.size, init: first + i === 0 })) };
        }
        Object.assign(entries, {
            'ffIndexRaw:thesession': raw,
            'ffIndexManifest:thesession': { schema: 3, dataset: 'thesession', v: 99999, date: '', savedAt: Date.now(), bytes: raw.length },
            liveSessions: [{ id, name: 'Tuesday at the pub', customName: true, startedAt: Date.now() - 1e6, endedAt: Date.now() - 9e5, listenedSeconds: SECONDS,
                tunes: [{ tuneId: '1', settingId: '1001', title: 'Fixture tune 1', startSeconds: 0, endSeconds: SECONDS, audioStartSeconds: 0, audioAnchorSeconds: 0, audioEndSeconds: SECONDS, bestScore: 0.8 }] }],
            ['sessionAudio:' + id]: { schema: 1, sessionId: id, mimeType: recorder.mimeType, startedAt: Date.now(), totalSeconds: SECONDS, bytes: segments.reduce((n, s) => n + s.bytes, 0), segments,
                tracks: [{ index: 0, startSeconds: 0, durationSeconds: SECONDS, init, mimeType: recorder.mimeType }], finalizedAt: Date.now() },
        });
        await new Promise((resolve, reject) => {
            const r = indexedDB.open('keyval-store');
            r.onupgradeneeded = () => r.result.createObjectStore('keyval');
            r.onsuccess = () => { const db = r.result, tx = db.transaction('keyval', 'readwrite');
                for (const [k, value] of Object.entries(entries)) tx.objectStore('keyval').put(value, k);
                tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = reject; };
            r.onerror = reject;
        });
        return { type: recorder.mimeType, segments: segments.length, chunks: blobs.length };
    })()`);
    console.log(`  recorded ${setup.type}: ${setup.chunks} chunks in ${setup.segments} segments`);
    if (!rowOnly) {
        await send('Page.navigate', { url: `${origin}/session-analysis` });
        await until(() => evaluate(`document.body && document.body.textContent.includes('Tuesday at the pub')`), 'the session list');
        await evaluate(`[...document.querySelectorAll('.v-list-item, tr, a, button')].filter(e => e.textContent.includes('Tuesday at the pub')).pop().click()`);
        await until(() => evaluate(`!!document.querySelector('[aria-label="Play recording"]')`), 'the player');
        await evaluate(`document.querySelector('[aria-label="Play recording"]').click()`);
        await until(() => evaluate(`!!document.querySelector('[aria-label="Pause playback"]')`), 'playback');
        await evaluate(`document.querySelector('[aria-label="Open live view"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
        await until(() => evaluate(`!!document.querySelector('.liveScoreOverlay .followBand')`), 'a marked line');

        // The band's line, read from the readout, against the element's position.
        const sample = () => evaluate(`(() => { const m = /line (\\d+)\\/(\\d+)/.exec(document.querySelector('.positionReadout')?.textContent || '');
            return { line: m && +m[1], of: m && +m[2], band: !!document.querySelector('.followBand'), at: document.querySelector('audio').currentTime,
                text: document.querySelector('.positionReadout')?.textContent.trim() || '' }; })()`);
        async function watch(label, seconds, stepMs = 500) {
            let right = 0, close = 0, n = 0; const seen = [];
            for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(stepMs)) {
                const s = await sample(), quaver = (s.at * 7) % 128, truth = Math.floor(quaver / 32) + 1;
                n++; seen.push(`${s.at.toFixed(1)}s ${truth}→${s.line} ${s.text}`);
                if (s.line === truth) right++;
                // Within a second of a line change the neighbour is as good.
                else if (s.line && (Math.min(quaver % 32, 32 - quaver % 32) <= 7)) close++;
            }
            console.log(`  ${label}: right ${right}/${n}, at a line change ${close}`);
            assert.ok(right / n >= 0.7 && (right + close) / n >= 0.85, `${label}\n${seen.join('\n')}`);
        }
        await watch('playing', 10);
        await shot('folkfriend-recording-line.png');
        console.log('✓ The line being played is marked');
        await press('Forward 15 seconds');
        await sleep(1500);
        await watch('after a jump into the middle of the recording', 8);
        console.log('✓ It finds the place again after a jump');
        await evaluate(`document.querySelector('.autoCenterBtn').click()`);
        await until(() => evaluate(`!document.querySelector('.followBand') && !document.querySelector('.positionReadout')`), 'marking off');
        assert.deepEqual(errors, []);
        console.log('✓ Turned off, nothing is marked; no page errors');
    }

    // The same recording from the tune's own page, in the row under its score.
    await send('Page.navigate', { url: `${origin}/tune?tuneID=1&settingID=1001` });
    await until(() => evaluate(`!!document.querySelector('.sourceSwitch')`), 'Score or Recording');
    const click = text => evaluate(`(() => { const b = [...document.querySelectorAll('.playControls button')].find(b => b.textContent.includes('${text}') || (b.getAttribute('aria-label') || '').includes('${text}'));
        if (!b || b.disabled) throw new Error('cannot press ${text}'); b.click(); })()`);
    const at = () => evaluate(`document.querySelector('audio').currentTime`);
    const sounding = () => evaluate(`!document.querySelector('audio').paused`);
    const rowText = () => evaluate(`document.querySelector('.playControls').textContent.replace(/\\s+/g, ' ')`);
    await click('Recording');
    await sleep(300);
    assert.equal(await sounding(), false, 'choosing it plays nothing yet');
    await click('Play');
    await until(async () => await sounding() && await at() > 0.5, 'the recording');
    assert.match(await rowText(), /Pause/);
    assert.ok(!await evaluate(`!!document.querySelector('.sessionMiniPlayer')`), 'no second player on the page');
    console.log('✓ The tune page plays its recording, from the row under the score');

    await sleep(2500);
    await click('Start here');
    const from = await at();
    await sleep(3000);
    await click('End here');
    const heard = [];
    for (let i = 0; i < 24; i++) { await sleep(250); heard.push(await at()); }
    const turns = heard.filter((t, i) => i && t < heard[i - 1] - 1).length;
    assert.ok(turns >= 1 && heard.every(t => t > from - 0.6 && t < from + 3.9), `${from}: ${heard.map(t => t.toFixed(1)).join(' ')}`);
    await shot('folkfriend-recording-row.png');
    const long = async () => +/([\d.]+) s/.exec(await rowText())[1], before = await long();
    await click('End half a second later');
    await click('Start half a second earlier');
    await sleep(100);
    assert.ok(Math.abs(await long() - before - 1) < 0.11, `${before} then ${await long()}`);
    console.log('✓ Start here and End here loop what is between them, and the arrows move them');

    if (!rowOnly) await click('Follow'); // otherwise on from the start
    await until(() => evaluate(`!!document.querySelector('.followBand')`), 'the line on the tune page', 20000);
    await shot('folkfriend-recording-row-follow.png');
    await click('Follow');
    await until(() => evaluate(`!document.querySelector('.followBand')`), 'following off');
    console.log('✓ Follow marks the line of the recording in this score');

    await click('Speed'); await sleep(300); await shot('folkfriend-recording-row-speed.png');
    await click('Sound'); await sleep(300); await shot('folkfriend-recording-row-sound.png');
    await click('Loop');
    assert.match(await rowText(), /Start here/, 'back to the loop, which goes on');
    await click('Loop');
    assert.equal(await evaluate(`[...document.querySelectorAll('.playButtons button')].find(b => b.textContent.includes('Loop')).getAttribute('aria-pressed')`), 'false');
    await evaluate(`(() => { const r = document.querySelector('.recordingTrack input'); r.value = +r.max - 1.5; r.dispatchEvent(new Event('input')); })()`);
    await until(async () => !await sounding(), 'the end of the tune');
    await click('Play');
    await until(async () => await sounding() && await at() < 5, 'from the start again');
    console.log('✓ Loop off: it stops at the end, and Play starts over');

    await click('Score');
    await until(async () => !await sounding(), 'the recording to stop');
    assert.equal(await evaluate(`!!document.querySelector('.recordingTime')`), false);
    await click('Recording'); await click('Play');
    await until(async () => await sounding() && await at() > 0.3, 'the recording again');
    await evaluate(`document.querySelector('#app').__vue__.$router.push('/settings').then(() => true)`);
    await until(() => evaluate(`!!document.querySelector('.sessionMiniPlayer')`), 'the small player on another page');
    assert.ok(await sounding(), 'it plays on');
    await evaluate(`document.querySelector('#app').__vue__.$router.push('/tune?tuneID=1&settingID=1001').then(() => true)`);
    await until(() => evaluate(`!!document.querySelector('.recordingTime')`), 'the recording is still what is played');
    assert.deepEqual(errors, []);
    console.log('✓ Back to the score stops it; on another page it plays on, and coming back finds it');
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
