// Actual MediaRecorder -> recorder -> IndexedDB -> clips -> Vue player.
// Generated tones only. Shorten the segment interval, not container chunks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, BASE_ARGS } from './chrome.mjs';

const app = fileURLToPath(new URL('../../', import.meta.url));
const read = name => readFileSync(path.join(app, name), 'utf8');
const sfc = read('src/components/SessionAudioPlayer.vue');
const template = sfc.slice(sfc.indexOf('<template>') + 10, sfc.lastIndexOf('</template>'));
let player = sfc.split('<script>')[1].split('</script>')[0]
    // Every icon the player imports, whatever they are: a fixed list here broke
    // this test each time the player gained a button.
    .replace(/import \{([^}]+)\} from '@mdi\/js';/, (_, names) =>
        `const ${names.split(',').map(n => n.trim()).filter(Boolean).map(n => `${n}=''`).join(',')};`)
    .replace("import eventBus from '@/eventBus.js';", 'const eventBus = window.testBus;')
    .replace("import { formatSecondsAsDuration } from '@/js/sessionAnalysis.js';", 'const formatSecondsAsDuration = s => String(Math.round(s));')
    .replace("from '@/services/sessionAudioStore.js'", "from '/store.js'")
    .replace("from '@/js/recordingCheck.mjs'", "from '/recordingCheck.js'")
    .replace("from '@/js/mediaSession.mjs'", "from '/mediaSession.js'")
    .replace("from '@/js/playbackLevel.mjs'", "from '/playbackLevel.js'")
    .replace("from '@/js/mutedAudio.mjs'", "from '/mutedAudio.js'")
    .replace("import { removeMuted } from '@/services/removeMuted.js';", 'const removeMuted = async () => {};')
    .replace("from '@/js/clipWindow.mjs'", "from '/clipWindow.js'")
    .replace("from '@/services/sessionExport.js'", "from '/sessionExport.js'")
    .replace("import ffConfig from '@/ffConfig.js';", "const ffConfig = { FRONTEND_VERSION: 'e2e' };")
    .replace('export default {', 'const component = {');
player += `\ncomponent.template = ${JSON.stringify(template)}; export default component;`;
const store = read('src/services/sessionAudioStore.js')
    .replace("from 'idb-keyval'", "from '/idb.js'")
    .replace("from '@/js/clipWindow.mjs'", "from '/clipWindow.js'")
    .replace(/SEGMENT_SECONDS = \d+;/, 'SEGMENT_SECONDS = 3;');
// A replace that matches nothing would silently run the test at full segment
// length — check it took.
assert.ok(store.includes('SEGMENT_SECONDS = 3;'), 'the segment interval was not shortened');
const recorder = read('src/services/sessionRecorder.js')
    .replace("from './sessionAudioStore.js'", "from '/store.js'")
    .replace("from '@/js/audioKeep.mjs'", "from '/audioKeep.js'")
    .replace("import eventBus from '@/eventBus.js';", 'const eventBus = window.testBus;')
    .replace("import micService from './mic.js';", `const micService = {
        get recordingStream() { return window.testStream; }, streamGeneration: 1,
        recordingChannelCount: 2, recordingMuted: false, recordingMuteSupported: false,
        setRecordingMuted() { return false; },
    };`);
// The whole-session export, with its real worker as a module worker (the
// bundler turns `new URL(..., import.meta.url)` into a classic one).
const sessionExport = read('src/services/sessionExport.js')
    .replace("from '@/services/sessionAudioStore.js'", "from '/store.js'")
    .split("'@/js/sessionExport.mjs'").join("'/sessionExportCore.js'")
    .replace("import('@breezystack/lamejs')", "import('/lame.js')")
    .replace("import('@/js/mp3Encoder.mjs')", "import('/mp3Encoder.js')")
    .replace("new Worker(new URL('./mp3Worker.js', import.meta.url))", "new Worker('/mp3Worker.js', { type: 'module' })");
assert.ok(sessionExport.includes("'/mp3Worker.js', { type: 'module' }"), 'the worker was not rewired');
const mp3Worker = read('src/services/mp3Worker.js')
    .replace("from '@breezystack/lamejs'", "from '/lame.js'")
    .replace("from '@/js/mp3Encoder.mjs'", "from '/mp3Encoder.js'");
// Converting an imported recording, through the same worker.
const mp3Conversion = read('src/services/mp3Conversion.js')
    .replace("import Vue from 'vue';", 'const Vue = window.Vue;')
    .replace("import eventBus from '@/eventBus.js';", 'const eventBus = window.testBus;')
    .replace("from '@/js/mp3Convert.mjs'", "from '/mp3Convert.js'")
    .replace("from '@/js/installPlatform.mjs'", "from '/installPlatform.js'")
    .replace("from '@/services/sessionExport.js'", "from '/sessionExport.js'")
    .replace("from '@/services/sessionAudioStore.js'", "from '/store.js'")
    .replace("import { syncDropbox } from '@/services/dropbox.js';", 'const syncDropbox = async () => {};');
const routes = new Map([
    ['/install.js', read('src/js/installPlatform.mjs')],
    ['/mp3Conversion.js', mp3Conversion.replace('@/js/installPlatform.mjs', '/install.js')],
    ['/mp3Convert.js', read('src/js/mp3Convert.mjs').replace("from './sessionExport.mjs'", "from '/sessionExportCore.js'")],
    ['/installPlatform.js', read('src/js/installPlatform.mjs')],
    ['/sessionExport.js', sessionExport], ['/mp3Worker.js', mp3Worker],
    ['/sessionExportCore.js', read('src/js/sessionExport.mjs').replace("from './clipWindow.mjs'", "from '/clipWindow.js'")],
    ['/mp3Encoder.js', read('src/js/mp3Encoder.mjs')],
    ['/lame.js', read('node_modules/@breezystack/lamejs/dist/lamejs.js')],
    ['/store.js', store], ['/recorder.js', recorder], ['/player.js', player],
    ['/recordingCheck.js', read('src/js/recordingCheck.mjs')],
    ['/mediaSession.js', read('src/js/mediaSession.mjs')],
    ['/playbackLevel.js', read('src/js/playbackLevel.mjs')],
    ['/clipWindow.js', read('src/js/clipWindow.mjs')],
    ['/mutedAudio.js', read('src/js/mutedAudio.mjs')],
    ['/audioKeep.js', read('src/js/audioKeep.mjs')],
    ['/vue.js', read('node_modules/vue/dist/vue.js')],
    ['/idb.js', read('node_modules/idb-keyval/dist/index.js')],
]);
const work = mkdtempSync(path.join(tmpdir(), 'ff-audio-chain-'));
const profile = path.join(work, 'profile');
const server = createServer((req, res) => {
    const body = routes.get(req.url.split('?')[0]);
    res.setHeader('Content-Type', body ? 'application/javascript' : 'text/html');
    res.end(body || '<!doctype html><html><body><script src="/vue.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(CHROME, [...BASE_ARGS, '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let ws, session, sequence = 0;
const pending = new Map();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) { if (await fn()) return; await sleep(100); }
    throw new Error('Browser startup timed out');
}
function send(method, params = {}, sessionId = session) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
}
async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
}
try {
    await until(() => existsSync(path.join(profile, 'DevToolsActivePort')));
    const port = readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    ws.onmessage = ({ data }) => {
        const message = JSON.parse(data), waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(JSON.stringify(message.error))); else waiter.resolve(message.result);
    };
    const { targetInfos } = await send('Target.getTargets', {}, undefined);
    ({ sessionId: session } = await send('Target.attachToTarget', {
        targetId: targetInfos.find(t => t.type === 'page').targetId, flatten: true,
    }, undefined));
    await send('Page.navigate', { url: origin });
    await until(() => evaluate('!!window.Vue'));
    // Lose the page without calling stop. Compare the stored prefix with
    // the actual encoded chunks, then resume on a new track after reload.
    const saved = await evaluate(`(async () => {
        window.testBus = new Vue();
        const ctx = new AudioContext();
        await ctx.resume();
        const tone = ctx.createOscillator(), dest = ctx.createMediaStreamDestination();
        tone.connect(dest); tone.start(); window.testStream = dest.stream;
        const r = (await import('/recorder.js')).default;
        const store = await import('/store.js');
        await r.begin('interrupted'); await r.ensureRecording();
        const chunks = [], handler = r._recorder.ondataavailable;
        r._recorder.ondataavailable = e => { chunks.push(e.data); handler(e); };
        for (let i = 0; i < 100; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            const m = await store.readManifest('interrupted');
            if (m.segments[0]?.writer) {
                const bytes = await new Blob(chunks).slice(0, m.bytes).arrayBuffer();
                return { bytes: m.bytes, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))] };
            }
        }
        throw new Error('No live checkpoint committed');
    })()`);
    await send('Page.navigate', { url: origin + '/reloaded' });
    await until(() => evaluate("location.pathname === '/reloaded' && !!window.Vue"));
    const recovered = await evaluate(`(async () => {
        window.testBus = new Vue();
        const store = await import('/store.js');
        const r = (await import('/recorder.js?reload')).default;
        await r.end('interrupted'); // Finish without ever reopening the microphone.
        const finished = await store.readManifest('interrupted');
        if (!finished.finalizedAt || finished.segments[0].writer) throw new Error('Unsealed recovered tail');
        if (!await r.resume('interrupted')) throw new Error('Could not resume after reload');
        const segment = await store.readSegment('interrupted', 0);
        const bytes = await segment.blob.slice(0, ${saved.bytes}).arrayBuffer();
        await r.end();
        return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))];
    })()`);
    assert.deepEqual(recovered, saved.hash, 'the checkpoint survived page loss byte for byte');
    console.log('✓ Unfinished recording recovered after reload');
    const results = await evaluate(`(async () => {
        Vue.config.ignoredElements = [/^v-/];
        window.testBus = new Vue();
        const store = await import('/store.js');
        const reports = [];
        const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitFor = async fn => {
            for (let i = 0; i < 100; i++) { if (fn()) return; await delay(30); }
            throw new Error('Player did not reach expected state');
        };
        for (const mime of ['audio/webm;codecs=opus', 'audio/mp4']) {
            if (!MediaRecorder.isTypeSupported(mime)) continue;
            const id = mime.includes('webm') ? 'webm' : 'mp4';
            const ctx = new AudioContext(); await ctx.resume();
            const oscillator = ctx.createOscillator(), merger = ctx.createChannelMerger(2);
            const destination = ctx.createMediaStreamDestination();
            oscillator.connect(merger, 0, 0); merger.connect(destination); oscillator.start();
            window.testStream = destination.stream;
            const recording = (await import('/recorder.js?format=' + id)).default;
            await recording.begin(id); recording.mimeType = mime; await recording.ensureRecording();
            const original = [], handler = recording._recorder.ondataavailable;
            recording._recorder.ondataavailable = event => { original.push(event.data); handler(event); };
            await delay(7300); await recording.end(); oscillator.stop(); await ctx.close();
            const manifest = await store.readManifest(id);
            const clipReports = [];
            const decoder = new OfflineAudioContext(2, 1, 44100);
            for (const segment of manifest.segments) {
                const clip = await store.buildClip(id, segment.startSeconds,
                    segment.startSeconds + segment.durationSeconds, manifest);
                const pcm = await decoder.decodeAudioData(await clip.blob.arrayBuffer());
                clipReports.push({ bytes: clip.blob.size, seconds: pcm.duration });
            }
            const full = await store.buildClip(id, 0, manifest.totalSeconds, manifest, { requireComplete: true });
            const sourceBytes = new Uint8Array(await new Blob(original).arrayBuffer());
            const exportBytes = new Uint8Array(await full.blob.arrayBuffer());
            const identical = sourceBytes.length === exportBytes.length && sourceBytes.every((b,i) => b === exportBytes[i]);
            // What the player now loads after the first clip: several
            // segments from mid-track as ONE file (header + their chunks).
            const later = manifest.segments.slice(1);
            const windowClip = await store.buildClip(id, later[0].startSeconds,
                later[later.length - 1].startSeconds + later[later.length - 1].durationSeconds, manifest);
            const windowPcm = await decoder.decodeAudioData(await windowClip.blob.arrayBuffer());
            const windowReport = { segments: later.length, seconds: windowPcm.duration,
                span: windowClip.endSeconds - windowClip.startSeconds };
            // The whole-session MP3, decoded windows of ONE segment so every
            // window after the first is a mid-track clip, then a copy with
            // its middle segment pruned so it is two parts joined.
            const { exportWholeSessionMp3 } = await import('/sessionExport.js');
            const measure = async (sessionId, m) => {
                const { file, seconds } = await exportWholeSessionMp3(sessionId, m, { maxWindowSeconds: 1 });
                const pcm = await decoder.decodeAudioData(await file.arrayBuffer());
                const data = pcm.getChannelData(0);
                let sum = 0;
                for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
                // A 440 Hz sine at full scale moves at most ~0.063 per sample
                // at 44.1 kHz. A window join that drops or repeats audio is a
                // phase jump far above that.
                let jumps = 0;
                for (let i = 1; i < data.length; i++) if (Math.abs(data[i] - data[i - 1]) > 0.3) jumps++;
                return { type: file.type, name: file.name, bytes: file.size, encodedSeconds: seconds,
                    decodedSeconds: pcm.duration, rms: Math.sqrt(sum / data.length), jumps,
                    expectedSeconds: m.segments.reduce((n, s) => n + s.durationSeconds, 0) };
            };
            const whole = await measure(id, manifest);
            const prunedId = id + '-pruned';
            await store.putManifest(prunedId, store.createManifest({ sessionId: prunedId, mimeType: manifest.mimeType }));
            for (const segment of manifest.segments) {
                await store.appendSegment(prunedId, await store.readSegment(id, segment.index), manifest.tracks[0]);
            }
            const middle = manifest.segments[Math.floor(manifest.segments.length / 2)].index;
            await store.pruneSegments(prunedId, [middle]);
            const prunedManifest = await store.readManifest(prunedId);
            const pruned = await measure(prunedId, prunedManifest);
            pruned.parts = store.recordingParts(prunedManifest).length;
            reports.push({ id, segments: manifest.segments.length, finalized: !!manifest.finalizedAt, identical, clipReports, windowReport, whole, pruned });
        }
        // An imported stereo WAV, converted where it is stored. A rising tone
        // on the left and a steady one on the right, so a piece from the
        // middle says both which second it is and that stereo survived.
        const converted = await (async () => {
            const rate = 44100, seconds = 660, frames = rate * seconds;
            const view = new DataView(new ArrayBuffer(44 + frames * 4));
            const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
            text(0, 'RIFF'); view.setUint32(4, 36 + frames * 4, true); text(8, 'WAVEfmt ');
            view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
            view.setUint32(24, rate, true); view.setUint32(28, rate * 4, true);
            view.setUint16(32, 4, true); view.setUint16(34, 16, true);
            text(36, 'data'); view.setUint32(40, frames * 4, true);
            const samples = new Int16Array(view.buffer, 44);
            let phase = 0;
            for (let i = 0; i < frames; i++) {
                phase += 2 * Math.PI * (300 + 5 * Math.floor(i / rate)) / rate;
                samples[2 * i] = 12000 * Math.sin(phase);
                samples[2 * i + 1] = 12000 * Math.sin(2 * Math.PI * 200 * i / rate);
            }
            await store.importAudioFile('imported', new File([view.buffer], 'evening.wav', { type: 'audio/wav' }), { durationSeconds: seconds });
            const { conversion, convertRecording, cancelConversion } = await import('/mp3Conversion.js');
            // Stopped while the finished MP3 is being checked: at 100 %.
            const stop = new Vue({ data: { conversion } });
            stop.$watch('conversion.stage', (stage) => { if (stage === 'verifying') cancelConversion(); }, { sync: true });
            const stopped = await convertRecording('imported');
            stop.$destroy();
            const afterStop = await store.readManifest('imported');
            const announced = [];
            window.testBus.$on('sessionAudioReplaced', e => announced.push(e.sessionId));
            const ok = await convertRecording('imported');
            const m = await store.readManifest('imported');
            const piece = m.segments[1];
            const clip = await store.buildClip('imported', piece.startSeconds, piece.startSeconds + 1, m);
            const pcm = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await clip.blob.arrayBuffer());
            const hz = data => {
                let n = 0;
                for (let i = rate; i < 2 * rate; i++) if (data[i - 1] < 0 && data[i] >= 0) n++;
                return n;
            };
            return { ok, stopped, afterStop: [afterStop.mimeType, afterStop.segments.length], announced, mime: m.mimeType, seconds: m.totalSeconds, bytes: m.bytes, indices: m.segments.map(s => s.index),
                replaced: m.replaced.length, clipBytes: clip.blob.size, pieceStart: piece.startSeconds,
                heardSecond: (hz(pcm.getChannelData(0)) - 300) / 5 - 1, right: hz(pcm.getChannelData(1)) };
        })();
        const component = (await import('/player.js')).default;
        const root = new Vue({ data: { id: reports[0].id }, render(h) {
            return h(component, { ref: 'player', props: { sessionId: this.id } });
        } }).$mount(); document.body.append(root.$el);
        const vm = root.$refs.player;
        await waitFor(() => vm.channelProbe?.oneSided);
        // A real handover: play from the start and let the element run off
        // the end of its first clip. The button must never read "paused" on
        // the way, and what loads next is the prefetched multi-segment window.
        const handover = await (async () => {
            const segs = vm.manifest.segments.slice().sort((a, b) => a.index - b.index);
            const boundary = segs[0].startSeconds + segs[0].durationSeconds;
            const flips = [];
            const unwatch = vm.$watch('playing', p => { if (!p) flips.push(vm.currentSeconds); });
            await vm.playFrom(0);
            await waitFor(() => vm.playing);
            const firstClipEnd = vm._clipEndSeconds;
            const deadline = Date.now() + 15000;
            while (!(vm.segmentIndex !== segs[0].index && vm.currentSeconds > boundary + 0.5 && vm.playing)) {
                if (Date.now() > deadline) break;
                await delay(50);
            }
            const result = { boundary, firstClipEnd, flips, segmentIndex: vm.segmentIndex,
                seconds: vm.currentSeconds, clipEnd: vm._clipEndSeconds,
                recordingEnd: segs[segs.length - 1].startSeconds + segs[segs.length - 1].durationSeconds,
                error: vm.error };
            unwatch();
            vm.$refs.audio.pause();
            return result;
        })();
        vm._prepareAudioGraph(); const element = vm.$refs.audio;
        const oldId = root.id, newId = oldId + '-copy';
        const first = await store.readManifest(oldId);
        await store.putManifest(newId, store.createManifest({ sessionId: newId, mimeType: first.mimeType }));
        for (const segment of first.segments) {
            await store.appendSegment(newId, await store.readSegment(oldId, segment.index), first.tracks[0]);
        }
        root.id = newId;
        await waitFor(() => vm.manifest?.sessionId === newId && vm.channelProbe?.oneSided);
        vm._prepareAudioGraph();
        const graph = { sameElement: element === vm.$refs.audio,
            attached: vm._sourceNode.mediaElement === vm.$refs.audio, corrected: vm.channelRepair };
        root.$destroy(); return { reports, graph, handover, converted };
    })()`);
    assert.ok(results.reports.length, 'at least one native container supported');
    for (const report of results.reports) {
        assert.ok(report.segments >= 2, JSON.stringify(report));
        assert.ok(report.finalized && report.identical, JSON.stringify(report));
        assert.ok(report.clipReports.every(c => c.seconds > 0), JSON.stringify(report));
    }
    for (const { whole, pruned, id } of results.reports) {
        for (const e of [whole, pruned]) {
            assert.equal(e.type, 'audio/mpeg', JSON.stringify(e));
            assert.match(e.name, /\.mp3$/);
            // The file is as long as what was kept. Decoded MP3 carries the
            // encoder's delay and padding, a few frames; manifest seconds are
            // wall-clock measurements of the recording.
            assert.ok(Math.abs(e.decodedSeconds - e.encodedSeconds) < 0.15, `${id}: ${JSON.stringify(e)}`);
            assert.ok(Math.abs(e.encodedSeconds - e.expectedSeconds) < 0.6, `${id}: ${JSON.stringify(e)}`);
            // The tone is on the LEFT channel only: a mono mix that averaged
            // in the dead right channel would read ~0.35.
            assert.ok(e.rms > 0.55, `${id}: one-sided audio exported at full level: ${JSON.stringify(e)}`);
        }
        assert.equal(pruned.parts, 2, `${id}: ${JSON.stringify(pruned)}`);
        assert.ok(pruned.decodedSeconds < whole.decodedSeconds - 1, `${id}: the pruned stretch is left out, not silenced`);
    }
    const c = results.converted;
    assert.deepEqual([c.stopped, ...c.afterStop], [false, 'audio/wav', c.replaced], 'Cancel at 100 % keeps the original');
    assert.ok(c.ok && c.mime === 'audio/mpeg', JSON.stringify(c));
    assert.deepEqual(c.announced, ['imported']);
    assert.ok(Math.abs(c.seconds - 660) < 0.1, JSON.stringify(c));
    assert.equal(c.indices[0], c.replaced, `new pieces after the ${c.replaced} old ones: ${JSON.stringify(c)}`);
    assert.ok(c.clipBytes < c.bytes, 'a piece from the middle is a file of its own');
    assert.ok(Math.abs(c.heardSecond - c.pieceStart) < 1.5, `the piece holds the audio of its own time: ${JSON.stringify(c)}`);
    assert.ok(Math.abs(c.right - 200) <= 2, `the right channel is still its own: ${JSON.stringify(c)}`);
    assert.deepEqual(results.graph, { sameElement: true, attached: true, corrected: true });
    for (const report of results.reports) {
        const w = report.windowReport;
        // Decodes as one file, carrying more than any single segment does.
        assert.ok(w.seconds > Math.max(...report.clipReports.map(c => c.seconds)) - 0.25 &&
            w.seconds >= w.span - 0.5, JSON.stringify(report));
    }
    const h = results.handover;
    assert.ok(!h.error, JSON.stringify(h));
    assert.ok(h.seconds > h.boundary + 0.5, `playback crossed the first boundary: ${JSON.stringify(h)}`);
    assert.deepEqual(h.flips, [], `the button never read paused at the handover: ${JSON.stringify(h)}`);
    assert.ok(Math.abs(h.clipEnd - h.recordingEnd) < 0.5, `the next clip is the whole remaining window: ${JSON.stringify(h)}`);
    console.log('Native recording/storage/export and Vue graph lifecycle passed:', JSON.stringify(results));
} finally {
    if (ws) ws.close();
    chrome.kill(); server.close();
    await sleep(300); try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { /* Chrome still exiting */ }
}
