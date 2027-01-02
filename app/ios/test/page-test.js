// What is tried in the real iPhone app, in a simulator: ios/test/run-simulator.sh.
// The body of an async function that the Debug app runs in its own page
// (`--page-test`, SessionCapturePlugin.swift), so the web view, the Swift
// recorder and the detector are the real ones. The microphone is a file.
// Returns JSON: { ok, steps: [{ name, ok, detail, seconds }] }.

const steps = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const all = selector => [...document.querySelectorAll(selector)];
const has = text => element => element.textContent.replace(/\s+/g, ' ').includes(text);
const label = text => `[aria-label="${text}"]`;
const root = () => document.querySelector('#app').__vue__.$root;
const shown = element => element.getClientRects().length > 0;

async function until(find, what, seconds = 20) {
    for (const end = Date.now() + seconds * 1000; ;) {
        const found = find();
        if (found) return found;
        if (Date.now() > end) throw new Error(`timed out: ${what}`);
        await sleep(100);
    }
}
async function step(name, run) {
    const began = Date.now();
    let detail;
    let ok = true;
    try { detail = await run(); } catch (e) { ok = false; detail = String((e && e.message) || e); }
    steps.push({ name, ok, detail, seconds: Math.round((Date.now() - began) / 100) / 10 });
}
async function press(selector, text, seconds) {
    const button = await until(() => all(selector).find(b => shown(b) && !b.disabled && (!text || has(text)(b))), `${text || selector} to press`, seconds);
    button.click();
    await sleep(300);
}
const go = location => root().$router.push(location).catch(() => {});
function component(name, from = root()) {
    if (from.$options.name === name) return from;
    for (const child of from.$children) {
        const hit = component(name, child);
        if (hit) return hit;
    }
    return null;
}

window.confirm = () => true; // nobody is there to answer
await until(() => document.querySelector('#app') && document.querySelector('#app').__vue__, 'the app', 60);

await step('The introduction is shown on the first launch', async () => {
    await until(() => all('.introNext').find(shown), 'the introduction');
    for (let i = 0; i < 20 && all('.introNext').some(shown); i++) { all('.introNext').find(shown).click(); await sleep(400); }
    if (all('.introNext').some(shown)) throw new Error('it does not close');
});

await step('The tune data is downloaded and handed to the recorder', async () => {
    const plugin = window.Capacitor.Plugins.SessionCapture;
    let signature = '';
    for (let i = 0; i < 240 && !signature; i++) {
        await sleep(1000);
        signature = (await plugin.status()).indexSignature || '';
    }
    if (!signature) throw new Error('no index after four minutes');
    return signature;
});

await step('News opens from the menu', async () => {
    await go('/news');
    await until(() => all('.viewContainerWrapper').find(has('Loop')), 'the posts');
});

let tune = null;
let sessionID = null;
await step('A recorded session lists the two tunes that are played', async () => {
    await go('/session-analysis');
    await press('button', 'New session');
    const audio = await until(() => all('.v-dialog--active input[role=switch]')[0], 'the audio switch');
    if (audio.getAttribute('aria-checked') !== 'true') audio.click();
    await sleep(500);
    await press('.v-dialog--active button', 'Start capturing now');
    const view = () => component('SessionAnalysisView');
    tune = await until(() => view() && view().activeDetections[0], 'a tune', 60);
    await until(() => view().activeDetections.length > 1, 'the second tune', 90);
    await sleep(15000);
    sessionID = view().audioSessionId;
    const titles = view().activeDetections.map(d => d.title).join(', ');
    await press('button[aria-label^="Close this session"]');
    await sleep(5000);
    return titles;
});

await step('The set plays from the recording, and goes on to its next tune', async () => {
    await go({ name: 'session-analysis', query: { session: sessionID } });
    await press(label('Listen to this set in the recording'), '', 30);
    const player = component('SessionAudioPlayer');
    await until(() => player.playing && player.currentSeconds > 0, 'the recording', 30);
    const second = player.detections[1];
    const change = player.audioSpan(second).from;
    await player.playFrom(change - 3, { autoplay: true });
    await until(() => player.currentSeconds > change + 3, 'the next tune', 20);
    const playing = player.playing;
    if (playing) await press(label('Pause the set'));
    if (!playing) throw new Error(player.error || 'it stopped at the next tune');
    return `went on past ${change.toFixed(1)} s`;
});

await step('The set is saved and plays as MIDI, one tune after the other', async () => {
    await press('.runHeader button', 'Save as set');
    await press('.v-dialog--active button', 'Add to set');
    await sleep(1000);
    await go('/sets');
    await press('.set-row button[title="Play set"]');
    // Its session has a recording of it, so it asks which to play.
    await press('.v-dialog--active .v-list-item', 'Score (MIDI)');
    const view = await until(() => component('SetScoreView'), 'the scores');
    await until(() => view.error || view.midiStatus === 'playing', 'the sound', 60);
    if (view.error) throw new Error(view.error);
    await press(label('Next tune'));
    await until(() => view.error || (view.midiStatus === 'playing' && view.midiIndex === 1), 'the second tune', 40);
    await press(label('Pause set'));
    if (view.error) throw new Error(view.error);
});

const button = name => all('.playButtons button').find(b => shown(b) && has(name)(b));
await step('The score opens, with its row of controls inside the window', async () => {
    await go({ name: 'tune', query: { tuneID: String(tune ? tune.tuneId : 36) } });
    await until(() => document.querySelector('.abcSheetMusic svg') && button('Loop'), 'the score', 30);
    const row = button('Loop').parentElement.getBoundingClientRect();
    if (row.left < 0 || row.right > innerWidth + 1) throw new Error(`the row is ${row.left} to ${row.right} of ${innerWidth}`);
    return all('.playButtons button').filter(shown).map(b => b.textContent.trim()).join(', ');
});

await step('Two bars of the score loop, each time exactly when the last one ends', async () => {
    const score = component('AbcDisplay');
    if (!score.looping) await press('.playButtons button', 'Loop');
    score.setMark({ from: 1, to: 2 });
    await press('.playButtons button', 'Play');
    await until(() => score.playError || (score.midiBuffer && score.midiBuffer.startTimeSec), 'the sound', 40);
    if (score.playError) throw new Error(score.playError);
    const length = score._tuneLoop.passSeconds;
    const starts = [];
    for (const end = Date.now() + length * 4000 + 2000; Date.now() < end && starts.length < 4; await sleep(20)) {
        const at = score.midiBuffer && score.midiBuffer.startTimeSec;
        if (at && at !== starts[starts.length - 1]) starts.push(at);
    }
    await press('.playButtons button', 'Pause');
    score.setMark(null);
    if (starts.length < 4) throw new Error(`went round ${starts.length} times`);
    const gaps = starts.slice(1).map((at, i) => Math.round((at - starts[i] - length) * 1000));
    if (gaps.some(ms => Math.abs(ms) > 2)) throw new Error(`gaps of ${gaps} ms`);
    return `${starts.length - 1} repeats of ${length.toFixed(2)} s, gaps ${gaps.join(', ')} ms`;
});

await step('The tune loops in the session\'s recording', async () => {
    await press('.sourceSwitch button', 'Recording');
    const player = component('SessionAudioPlayer');
    await sleep(500);
    // The player is still near this tune, and would go on from there, unlooped.
    if (button('Loop').getAttribute('aria-pressed') !== 'true') await press('.playButtons button', 'Loop');
    if (!button('Restart').disabled) await press('.playButtons button', 'Restart');
    await press('.playButtons button', 'Play');
    await until(() => player.playing && player.currentSeconds > 0 && player.loop, 'the recording', 30);
    await sleep(1500);
    await press('.loopChoices button', 'Start here');
    await sleep(3000);
    await press('.loopChoices button', 'End here');
    const { from, to } = player.loop;
    let turns = 0;
    let before = player.exactSeconds();
    for (const end = Date.now() + (to - from) * 3500 + 3000; Date.now() < end && turns < 2; await sleep(50)) {
        const now = player.exactSeconds();
        if (now > to + 1) throw new Error(`played on to ${now}, past ${to}`);
        if (now < before - 1) turns++;
        before = now;
    }
    if (player.playing) await press('.playButtons button', 'Pause');
    if (turns < 2) throw new Error(`went round ${turns} times, ${player.error || 'no error shown'}`);
    return `${from.toFixed(1)} to ${to.toFixed(1)} s`;
});

await step('Similar tunes answers', async () => {
    all('.otherLibrariesButton .v-chip').find(shown).click();
    const text = await until(() => {
        const card = all('.v-dialog--active .v-card').find(has('Similar to'));
        return card && !has('Comparing')(card) && card.textContent.replace(/\s+/g, ' ').trim();
    }, 'an answer', 60);
    await press('.v-dialog--active button', 'Close');
    if (/did not work|No tune database/.test(text)) throw new Error(text);
    return text.slice(0, 100);
});

await step('The back arrow returns to the page before', async () => {
    await go('/favourites');
    await go({ name: 'tune', query: { tuneID: '1' } });
    (await until(() => all('.appBack').find(shown), 'the arrow')).click();
    await until(() => root().$route.name === 'favourites', 'Favourites');
});

await step('The live view shows the score of what is played', async () => {
    await go('/');
    (await until(() => all(label('Open live view')).find(shown), 'the clef')).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => document.querySelector('.liveScoreOverlay .liveScoreBody svg'), 'a score', 60);
});

return JSON.stringify({ ok: steps.every(s => s.ok), steps });
