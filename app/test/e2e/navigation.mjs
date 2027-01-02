// Back, on every page, in a real browser: the arrow stays inside the app, the
// menu is always there, scroll positions are right, and a tune opens with the
// version asked for at the top.
//
// Needs `npm run build`. Serves its own copy of dist with a small tune index,
// and a second "other site" the visit starts from.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
const CDN = 'https://folkfriend-data.web.app/';
const APP_PORT = 3941;
const APP = `http://127.0.0.1:${APP_PORT}`;
const OTHER = 'http://127.0.0.1:3942/';
const work = mkdtempSync(path.join(tmpdir(), 'ff-nav-'));
const root = path.join(work, 'dist');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- a small index: one tune with eight versions, and enough others for a
// list that has to be scrolled ------------------------------------------------
const abc = 'GABc dedB|dedB dedB|c2ec B2dB|c2A2 A2BA|\r\nGABc dedB|dedB dedB|c2ec B2dB|A2F2 G4||';
const setting = tune => ({ tune_id: String(tune), meter: '4/4', mode: 'Gmajor', abc, composer: '', origin: '',
    dance: 'reel', contour: 'tuvwxzzvxzzvxzzvwwAwvvxvwwuuuuvu' });
const index = { settings: {}, aliases: {} };
for (let i = 0; i < 8; i++) index.settings[String(100 + i)] = setting(1);
index.aliases['1'] = ['the test reel', ...Array.from({ length: 12 }, (_, i) => `another name ${i}`)];
for (let t = 2; t < 150; t++) { index.settings[String(1000 + t)] = setting(t); index.aliases[String(t)] = [`tune ${t}`]; }
const indexBody = JSON.stringify(index);
const manifest = JSON.stringify({ manifestVersion: 1, generated: '2026-01-01', datasets: [{
    id: 'thesession', filename: 'thesession.json', v: 1, date: '2026-01-01', size: indexBody.length, settings: 156, tunes: 149 }] });

cpSync(DIST, root, { recursive: true });
(function repoint(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { repoint(full); continue; }
        if (!e.name.endsWith('.js')) continue;
        const text = readFileSync(full, 'utf8');
        if (text.includes(CDN)) writeFileSync(full, text.split(CDN).join(`${APP}/data/`));
    }
})(root);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const appServer = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url.startsWith('/data/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(url.endsWith('datasets.json') ? manifest : indexBody);
        return;
    }
    let file = path.join(root, url);
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = path.join(root, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
}).listen(APP_PORT, '127.0.0.1');
const otherServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>Other site</title>other site');
}).listen(3942, '127.0.0.1');

// --- Chrome -------------------------------------------------------------------
const chrome = spawn(CHROME, [...BASE_ARGS, '--mute-audio', '--remote-debugging-port=9714',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--user-data-dir=${path.join(work, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
let ws, session, msgId = 0, failed = 0;
const pending = new Map();
const send = (method, params = {}, sessionId = session) => new Promise((res, rej) => {
    pending.set(++msgId, { res, rej });
    ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
});
function check(name, ok, detail = '') {
    if (!ok) failed++;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${detail}`}`);
}
async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
}
async function until(expression, label, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
        try { if (await evaluate(`!!(${expression})`)) return; } catch (e) { /* navigating */ }
    }
    throw new Error(`timed out: ${label} (at ${await evaluate('location.href')})`);
}
const ROUTER = `document.querySelector('#app').__vue__.$router`;
const at = () => evaluate('location.pathname + location.search');
const arrived = where => until(`location.pathname + location.search === ${JSON.stringify(where)}`, `arriving at ${where}`);
const open = async where => { await evaluate(`${ROUTER}.push(${JSON.stringify(where)}).then(() => true)`); await sleep(150); };
const arrow = () => evaluate(`!!document.querySelector('.appBack')`);
const tapBack = async () => { await evaluate(`document.querySelector('.appBack').click()`); await sleep(250); };
const menuThere = () => evaluate(`!!document.querySelector('.v-app-bar [aria-label^="Menu"]')`);
const menu = async to => { await evaluate(`document.querySelector('.v-navigation-drawer a[href="${to}"] .v-list-item').click()`); await sleep(200); };
const visit = async url => {
    await send('Page.navigate', { url });
    await until(`document.readyState === 'complete' && (location.port === '3942' || document.querySelector('#app')?.__vue__ || document.querySelector('.v-application'))`, url);
    await sleep(300);
};
// How far the version's row is below whatever covers the top of the page.
const gap = id => evaluate(`(() => {
    const star = [...document.querySelectorAll('.expansionPanel')][${id - 100}].getBoundingClientRect().top;
    const covers = ['.v-app-bar', '.session-status-bar'].reduce((h, s) => h + (document.querySelector(s)?.offsetHeight || 0), 0);
    return Math.round(star - covers);
})()`);

try {
    for (let i = 0; ; i++) {
        try {
            const v = await (await fetch('http://127.0.0.1:9714/json/version')).json();
            ws = new WebSocket(v.webSocketDebuggerUrl); break;
        } catch (e) { if (i > 80) throw e; await sleep(250); }
    }
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
        if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false });
    };
    const { targetInfos } = await send('Target.getTargets', {}, undefined);
    ({ sessionId: session } = await send('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page').targetId, flatten: true }, undefined));
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

    console.log('\nArriving from another site');
    await visit(OTHER);
    await visit(`${APP}/tune?tuneID=1`);
    check('a tune from a link has the arrow and the menu', await arrow() && await menuThere());
    await tapBack();
    check('its arrow leads to Search, not to the other site', await at() === '/' && await evaluate(`location.port`) === String(APP_PORT), await at());
    check('Search has the menu and no arrow', !(await arrow()) && await menuThere());

    console.log('\nSteps inside the app');
    await menu('/favourites');
    check('a page from the menu has no arrow', await at() === '/favourites' && !(await arrow()));
    await open('/tune?tuneID=1');
    await open('/sets?setID=x');
    await open('/places');
    check('a menu page opened from another page has the arrow', await arrow());
    await tapBack(); await tapBack();
    check('the arrow retraces each step', await at() === '/tune?tuneID=1', await at());
    await send('Page.reload'); await sleep(300);
    await until(`document.querySelector('.appBack')`, 'the arrow after a reload');
    await tapBack();
    check('also after a reload', await at() === '/favourites' && !(await arrow()), await at());

    console.log('\nSets');
    await menu('/sets');
    await open('/sets?setID=x');
    const before = await evaluate('history.length');
    await evaluate(`(() => { const f = vm => vm.$options.name === 'SetsView' ? vm : vm.$children.map(f).find(Boolean); return f(document.querySelector('#app').__vue__ || document.querySelector('.v-application').__vue__).showList(); })()`);
    await arrived('/sets');
    await sleep(100);
    check('"All sets" goes back to the list instead of stacking it', !(await arrow()) && await evaluate('history.length') === before);
    await visit(`${APP}/sets?setID=x`);
    await tapBack();
    check('a set from a link leads to the list', await at() === '/sets' && !(await arrow()), await at());
    await evaluate(`[...document.querySelectorAll('.sets-toolbar button')].find(b => /New set/.test(b.textContent)).click()`);
    await until(`document.querySelector('.sets-toolbar-editing input, .sets-page input')`, 'the editor');
    await evaluate(`(() => { const i = document.querySelector('.sets-page .v-card input'); i.value = 'Mine'; i.dispatchEvent(new Event('input')); })()`);
    await sleep(100);
    await tapBack();
    check('unsaved changes are kept when leaving is refused', await at() === '/sets?edit=new' && await arrow(), await at());
    check('and the entry is still marked', await evaluate('Number.isInteger(history.state.ffDepth)'));

    console.log('\nScroll');
    await visit(`${APP}/favourites`);
    await until(`document.body.innerText.length > 50`, 'favourites');
    await evaluate(`(async () => {
        const settings = ${JSON.stringify(Object.entries(index.settings).filter(([id]) => +id > 1000).slice(0, 120))};
        const db = await new Promise((res, rej) => { const r = indexedDB.open('keyval-store'); r.onsuccess = () => res(r.result); r.onerror = rej; });
        await new Promise((res, rej) => {
            const tx = db.transaction('keyval', 'readwrite');
            tx.objectStore('keyval').put(settings.map(([id, s], i) => ({ timestamp: Date.now() - i, tags: [], result: {
                settingID: id, setting: s, displayName: 'tune ' + s.tune_id } })), 'favouriteItems');
            tx.oncomplete = res; tx.onerror = rej;
        });
    })()`);
    await visit(`${APP}/favourites`);
    await until(`document.documentElement.scrollHeight > 1500`, 'the list');
    for (let i = 0; i < 12; i++) { await evaluate('window.scrollTo(0, 3500)'); await sleep(50); }
    const left = await evaluate('scrollY');
    await open('/tune?tuneID=1&settingID=100');
    await until(`document.querySelector('.expansionPanel')`, 'the tune', 30000);
    await sleep(400);
    check('the first version: the page starts at its top', await evaluate('scrollY') === 0, `scrollY ${await evaluate('scrollY')}`);
    await tapBack(); await sleep(800);
    check('back in the list, where it was left', left > 3000 && Math.abs(await evaluate('scrollY') - left) < 5, `${left} became ${await evaluate('scrollY')}`);
    for (const id of [101, 104, 107]) {
        await open(`/tune?tuneID=1&settingID=${id}`);
        await until(`document.querySelector('.v-expansion-panel--active svg path')`, 'the score');
        await sleep(700);
        const g = await gap(id);
        const bottom = await evaluate('Math.round(document.documentElement.scrollHeight - innerHeight - scrollY)');
        check(`version ${id - 99} opens at the top of the screen`, Math.abs(g) <= 1 || (g > 0 && bottom <= 1), `${g} px off, ${bottom} px left to scroll`);
        await tapBack();
    }

    console.log('\nLive view');
    await open('/tune?tuneID=1');
    await until(`document.querySelector('.expansionPanel')`, 'the tune');
    await evaluate(`document.querySelector('[aria-label="Open live view"]').click()`);
    await until(`document.querySelector('.live-follow, [class*="live-score"], [class*="follow-overlay"]') || [...document.querySelectorAll('#app *, .v-application *')].some(e => e.__vue__?.$options.name === 'LiveScoreFollow')`, 'the live view');
    await evaluate('history.back()'); await sleep(500);
    check('the browser\'s Back closes the live view and keeps the page', await at() === '/tune?tuneID=1'
        && !(await evaluate(`[...document.querySelectorAll('.v-application *')].some(e => e.__vue__?.$options.name === 'LiveScoreFollow')`)), await at());
    await evaluate('history.back()'); await sleep(300);
    check('and the next one leaves the page', await at() === '/favourites', await at());
} catch (e) {
    failed++;
    console.error(e);
} finally {
    try { ws.close(); } catch (e) { /* never opened */ }
    chrome.kill();
    appServer.close(); otherServer.close();
    appServer.closeAllConnections(); otherServer.closeAllConnections();
    await sleep(500);
    try { rmSync(work, { recursive: true, force: true }); } catch (e) { /* still in use */ }
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
