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

export function startIosCapture() {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('SessionCapture')) return;
    const native = new NativeCapture(registerPlugin('SessionCapture'), {
        beforeStart: () => micService.releaseForNative(),
        readFile: async path => (await fetch(Capacitor.convertFileSrc(path))).arrayBuffer(),
    });
    micService.useNative(native);
    sessionRecorder.useNative(native);
    liveAnalysisService.useNative(native);

    let wasRunning = false;
    native.on('status', ({ running }) => {
        if (!!running === wasRunning) return;
        wasRunning = !!running;
        store.setSearchState(running ? store.searchStates.LISTENING : store.searchStates.READY);
    });
    native.connect().catch(e => console.warn('The recorder is not available:', e && e.message));

    const sync = () => {
        if (!store.state.indexLoaded || store.state.indexStatus !== 'ready') return;
        native.syncIndex(ffBackend).catch(e => console.warn('Could not hand over the tune index:', e && e.message));
    };
    eventBus.$on('indexStatusChanged', sync);
    sync();
}
