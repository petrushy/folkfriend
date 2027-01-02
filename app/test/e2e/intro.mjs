// The introduction in the built app: shown once on a device the app has never
// been used on, and again from Settings. Run after building the app:
// npm run test:intro
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';
import { INTRO_STEPS } from '../../src/js/intro.mjs';

const dist = process.env.DIST || fileURLToPath(new URL('../../dist/', import.meta.url));
assert.ok(existsSync(path.join(dist, 'index.html')), 'Build the app first');
const work = mkdtempSync(path.join(tmpdir(), 'ff-intro-'));
const profile = path.join(work, 'profile');
const shots = process.env.SHOTS || tmpdir();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const types = { '.js': 'application/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const files = new Map(readdirSync(dist, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => path.join(f.parentPath, f.name)).map(f => ['/' + path.relative(dist, f).split(path.sep).join('/'), f]));
const server = createServer((req, res) => {
    if (req.url === '/__seed') { res.end('<html><body>Test setup</body></html>'); return; }
    const file = files.get(decodeURIComponent(req.url.split('?')[0])) || path.join(dist, 'index.html');
    res.setHeader('Content-Type', types[path.extname(file)] || 'text/html');
    res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
// The tune database stays out of reach: this is about the first minute.
const chrome = spawn(CHROME, [...BASE_ARGS, '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' });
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
async function shot(name) {
    writeFileSync(path.join(shots, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
}
async function until(fn, label, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await fn()) return; await sleep(100); }
    await shot('folkfriend-intro-failure.png');
    throw new Error(`Timed out: ${label}`);
}
const shown = () => evaluate(`!!document.querySelector('.introDialog.v-dialog--active .intro')`);
const title = () => evaluate(`document.querySelector('.intro .v-window-item--active h2')?.textContent || ''`);
const click = selector => evaluate(`(e => { if (!e) throw new Error('missing: ' + ${JSON.stringify(selector)}); e.click(); })(document.querySelector(${JSON.stringify(selector)}))`);
async function open(url) {
    await evaluate('window.__old = true');
    await send('Page.navigate', { url: origin + url });
    await until(() => evaluate(`!window.__old && !!document.querySelector('.v-app-bar')`), 'the app at ' + url);
}
async function staysAway(label) {
    await sleep(1500);
    assert.equal(await shown(), false, label);
}
// A device as another person would have it, with only what `script` puts there.
async function fresh(script = '') {
    await send('Page.navigate', { url: `${origin}/__seed` });
    await until(() => evaluate(`location.pathname === '/__seed' && document.body.textContent === 'Test setup'`), 'seed page');
    await send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    await evaluate(`(async () => { ${script} })()`);
}
try {
    while (!existsSync(path.join(profile, 'DevToolsActivePort'))) await sleep(100);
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
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    // The smallest phone still about: every step has to fit without scrolling.
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true });

    await fresh();
    await open('/');
    await until(shown, 'the introduction on a new device');
    await click('.introNext');
    await until(async () => await title() === INTRO_STEPS[1].title, 'the second step');
    await open('/');
    await until(shown, 'the introduction again, since it was not finished');
    const tops = new Set();
    for (const [i, step] of INTRO_STEPS.entries()) {
        await until(async () => await title() === step.title, step.title);
        await sleep(500);
        const fits = await evaluate(`(e => e.scrollHeight <= e.clientHeight + 1)(document.querySelector('.introDialog'))`);
        await shot(`folkfriend-intro-${i + 1}.png`);
        tops.add(await evaluate(`Math.round(document.querySelector('.introNext').getBoundingClientRect().top)`));
        assert.ok(fits, `${step.title} fits a small phone`);
        await click('.introNext');
    }
    assert.equal(tops.size, 1, `Next stays in one place: ${[...tops]}`);
    await until(async () => !(await shown()), 'Done closes it');
    await open('/');
    await staysAway('finished, so it does not come back');
    console.log('✓ A new device gets it until it is finished, then no more');

    await open('/settings');
    await staysAway('Settings does not open it unasked');
    await click('.showIntro');
    await until(shown, 'the introduction from Settings');
    assert.equal(await title(), INTRO_STEPS[0].title, 'from the start');
    await sleep(400);
    await click('.introSkip');
    await until(async () => !(await shown()), 'Skip closes it');
    console.log('✓ Settings opens it again, from the start');

    await fresh();
    await open('/tune?tuneID=1&displayName=x');
    await staysAway('a link to a tune shows the tune');
    await evaluate(`document.querySelector('.v-navigation-drawer a[href="/"]').click()`);
    await until(shown, 'the introduction on reaching Search');
    console.log('✓ A link to a tune comes first');

    for (const [what, script] of [
        ['a saved setting', `localStorage.setItem('userSettings', '{}')`],
        ['a saved tune database', `await new Promise((resolve, reject) => {
            const r = indexedDB.open('keyval-store');
            r.onupgradeneeded = () => r.result.createObjectStore('keyval');
            r.onerror = reject;
            r.onsuccess = () => { const db = r.result, tx = db.transaction('keyval', 'readwrite');
                tx.objectStore('keyval').put([], 'historyItems');
                tx.oncomplete = () => { db.close(); resolve(); }; }; })`],
    ]) {
        await fresh(script);
        await open('/');
        await staysAway(`a device with ${what} is not new`);
    }
    console.log('✓ A device already in use does not get it');

    assert.deepEqual(errors.filter(e => !/fetch|network|offline/i.test(e)), []);
    console.log('\nAll passed');
} finally {
    if (ws) ws.close();
    chrome.kill();
    server.close();
    await sleep(300);
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
