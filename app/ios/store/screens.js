// The App Store screenshots: ios/store/screenshots.sh runs this in the real app
// through `--page-test` (see ios/test/page-test.js). It fills an empty app with
// traditional tunes, and prints `SHOT <name>` when a screen is ready to be taken.
// Returns JSON: { ok, steps }.

const steps = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const all = selector => [...document.querySelectorAll(selector)];
const shown = element => element.getClientRects().length > 0;
const has = text => element => element.textContent.replace(/\s+/g, ' ').includes(text);
const root = () => document.querySelector('#app').__vue__.$root;
const go = location => root().$router.push(location).catch(() => {});

function component(name, from = root()) {
    if (from.$options.name === name) return from;
    for (const child of from.$children) {
        const hit = component(name, child);
        if (hit) return hit;
    }
    return null;
}
async function until(find, what, seconds = 30) {
    for (const end = Date.now() + seconds * 1000; ;) {
        const found = await find();
        if (found) return found;
        if (Date.now() > end) throw new Error(`timed out: ${what}`);
        await sleep(150);
    }
}
async function press(selector, text, seconds) {
    (await until(() => all(selector).find(b => shown(b) && !b.disabled && (!text || has(text)(b))), text || selector, seconds)).click();
    await sleep(400);
}
async function shot(name) {
    if (document.activeElement) document.activeElement.blur();
    await sleep(2500);
    console.log(`SHOT ${name}`);
    await sleep(6000);
}
async function step(name, run) {
    try { steps.push({ name, ok: true, detail: await run() }); }
    catch (e) { steps.push({ name, ok: false, detail: String((e && e.message) || e) }); }
    console.log(`STEP ${JSON.stringify(steps[steps.length - 1])}`);
}
function storeRecords(key, value) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('keyval-store');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const tx = request.result.transaction('keyval', 'readwrite');
            tx.objectStore('keyval').put(value, key);
            tx.oncomplete = () => { request.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
    });
}

window.confirm = () => true;
await until(() => document.querySelector('#app') && document.querySelector('#app').__vue__, 'the app', 60);

await step('introduction closed', async () => {
    await until(() => all('.introNext').find(shown), 'the introduction');
    for (let i = 0; i < 20 && all('.introNext').some(shown); i++) { all('.introNext').find(shown).click(); await sleep(400); }
});

await go('/news'); // or the menu has a red dot
await sleep(1500);

const found = {};
await step('tunes found', async () => {
    await go('/sets');
    const view = await until(() => component('SetsView'), 'Sets');
    view.create();
    await until(() => view.draft, 'the draft');
    await until(async () => {
        view.query = 'the kesh';
        await view.search();
        return view.results.length;
    }, 'the tune data', 240);
    const wanted = [
        ['kesh', '55'], ['cooley\'s', '1'], ['out on the ocean', '108'], ['drowsy maggie', '27'],
        ['the connaughtman\'s rambles', '19'], ['tripping up the stairs', '111'], ['the musical priest', '73'],
    ];
    for (const [query, id] of wanted) {
        view.query = query;
        await view.search();
        found[id] = view.results.find(r => String(r.setting.tune_id) === id);
    }
    // A set with tags, saved as a user would.
    view.draft.name = 'Three jigs';
    view.draft.tags = ['session'];
    for (const id of ['55', '19', '108']) view.add(found[id]);
    await view.save();
    if (view.error) throw new Error(view.error);
    const tags = { 55: ['session'], 1: ['session'], 108: ['session'], 27: ['learning'], 19: ['session'], 73: ['learning'] };
    const now = Date.now();
    await storeRecords('favouriteItems', Object.keys(tags).filter(id => found[id]).map((id, i) => ({
        timestamp: now - (i + 1) * 86400000, updatedAt: now - (i + 1) * 86400000, tags: tags[id],
        result: { settingID: found[id].setting_id, setting: JSON.parse(JSON.stringify(found[id].setting)), displayName: found[id].display_name },
    })));
    return Object.keys(found).filter(id => found[id]).join(' ');
});

await step('session recorded, with the live view', async () => {
    await go('/session-analysis');
    await press('button', 'New session');
    const name = await until(() => all('.v-dialog--active input[type=text]')[0], 'the name');
    name.value = 'Saturday session';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const audio = await until(() => all('.v-dialog--active input[role=switch]')[0], 'the audio switch');
    if (audio.getAttribute('aria-checked') !== 'true') audio.click();
    await sleep(500);
    await press('.v-dialog--active button', 'Start capturing now');
    const view = component('SessionAnalysisView');
    await until(() => view.activeDetections.length > 0, 'a tune', 90);
    (await until(() => all('[aria-label="Open live view"]').find(shown), 'the clef')).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => document.querySelector('.liveScoreOverlay .liveScoreBody svg'), 'a score', 60);
    // A tune with a longer score than the slip jigs before it.
    await until(() => has('Musical Priest')(document.querySelector('.liveScoreOverlay')), 'The Musical Priest', 180);
    await sleep(3000);
    await shot('live');
    await press('.exitFollowBtn');
    await until(() => view.activeDetections.length > 3, 'four tunes', 260);
    await sleep(12000);
    const id = view.audioSessionId;
    const titles = view.activeDetections.map(d => d.title).join(', ');
    await press('button[aria-label^="Close this session"]');
    await sleep(4000);
    await go({ name: 'session-analysis', query: { session: id } });
    await until(() => view.activeDetections.length > 3 && all('[aria-label="Open tune"]').find(shown), 'the saved session');
    await sleep(1500);
    const first = all('[aria-label="Tune start time"], [aria-label^="Select set "]').find(shown) || all('[aria-label="Open tune"]').find(shown);
    window.scrollTo(0, first.getBoundingClientRect().top + window.scrollY - 260);
    await shot('session');
    return titles;
});

await step('a search by ear', async () => {
    await go('/');
    (await until(() => all('.RecorderButton').find(shown), 'the microphone')).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => root().$route.name === 'results', 'the results', 60);
    await shot('results');
});

await step('a tune', async () => {
    await go({ name: 'tune', query: { tuneID: '108', settingID: String(found['108'].setting_id) } });
    await until(() => document.querySelector('.abcSheetMusic svg') && all('.playButtons button').find(has('Loop')), 'the score');
    await shot('tune');
});

await step('favourites', async () => { await go('/favourites'); await shot('favourites'); });

await step('a set', async () => {
    await go('/sets');
    const view = await until(() => component('SetsView'), 'Sets');
    const set = await until(() => view.sets.find(s => s.name === 'Three jigs'), 'the set');
    await view.openSet(set);
    await until(() => all('.viewContainerWrapper svg path').length > 50, 'the scores');
    await shot('set');
});

return JSON.stringify({ ok: steps.every(s => s.ok), steps });
