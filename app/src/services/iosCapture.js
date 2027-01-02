// Puts the iOS app's own recorder (nativeCapture.js) behind the services that
// otherwise use the web view's microphone. Imported by main.js; does nothing
// in a browser.
import { Capacitor, registerPlugin } from '@capacitor/core';
import eventBus from '@/eventBus.js';
import ffBackend from './backend.js';
import liveAnalysisService from './liveAnalysis.js';
import micService from './mic.js';
import sessionRecorder from './sessionRecorder.js';
import store from './store.js';
import { NativeCapture } from './nativeCapture.js';
import { openLiveView } from './liveView.js';
import { useNativeShrinker } from './shrinkRecording.js';

export function startIosCapture() {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('SessionCapture')) return;
    const readFile = async path => (await fetch(Capacitor.convertFileSrc(path))).arrayBuffer();
    const native = new NativeCapture(registerPlugin('SessionCapture'), {
        beforeStart: () => micService.releaseForNative(),
        readFile,
    });
    micService.useNative(native);
    sessionRecorder.useNative(native);
    liveAnalysisService.useNative(native);
    useNativeShrinker({ plugin: registerPlugin('AudioShrink'), readFile, capturing: () => native.held('listen') });

    // For a session or the live view. mic.js does it for what it opens itself.
    let wasListening = false;
    native.on('status', ({ running }) => {
        const listening = !!running && native.held('listen');
        if (listening === wasListening) return;
        wasListening = listening;
        if (listening) store.setSearchState(store.searchStates.LISTENING);
        else if (store.isListening() && !native.held('monitor')) store.setSearchState(store.searchStates.READY);
    });
    native.on('openLiveView', () => openLiveView());
    native.connect().catch(e => console.warn('The recorder is not available:', e && e.message));

    const sync = () => {
        if (!store.state.indexLoaded || store.state.indexStatus !== 'ready') return;
        native.syncIndex(ffBackend).catch(e => console.warn('Could not hand over the tune index:', e && e.message));
    };
    const prefer = () => {
        if (store.state.indexStatus !== 'ready') return;
        native.syncPreferred(ffBackend, store.userSettings.preferredDataset)
            .catch(e => console.warn('Could not hand over the preferred source:', e && e.message));
    };
    eventBus.$on('indexStatusChanged', () => { sync(); prefer(); });
    eventBus.$on('userSettingsChanged', prefer);
    sync();
    prefer();
}
