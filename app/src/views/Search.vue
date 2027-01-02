<template>
    <div class="search">
        <RecorderButton
            v-if="searchState !== 'listening' && searchState !== 'working'"
            ref="recorderButton"
            class="mx-auto my-xl-5 pt-5"
            @clickFileUpload="$refs.fileUpload.click()"
        />

        <!-- Analyze circle — same position/size as RecorderButton, shown during monitor mode -->
        <div
            v-if="searchState === 'listening' || searchState === 'working'"
            class="analyze-circle mx-auto my-xl-5 pt-5"
            @click="analyze"
        >
            <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="-1 -1 26 26"
                class="analyze-svg mx-auto"
                ref="pulse"
            >
                <circle
                    class="analyze-ring"
                    :class="{ 'analyze-ring--active': searchState === 'listening' }"
                    cx="12" cy="12" r="12"
                />
                <path
                    v-if="searchState !== 'working'"
                    class="analyze-icon"
                    d="M2 12 Q5 6 8 12 Q11 18 14 12 Q17 6 20 12 L22 12"
                    stroke-width="1.2"
                    stroke-linecap="round"
                    fill="none"
                />
                <path
                    v-if="searchState === 'working'"
                    class="analyze-icon analyze-spin"
                    d="M12 4a8 8 0 0 1 8 8"
                    stroke-width="1.4"
                    stroke-linecap="round"
                    fill="none"
                />
            </svg>
        </div>

        <v-row
            v-if="searchState === 'recording' || searchState === 'listening'"
            justify="center"
            class="px-4"
            style="margin-top: 8px; min-height: 18px;"
        >
            <VolumeMeter :active="searchState === 'recording' || searchState === 'listening'" />
        </v-row>

        <!-- Not tied to the recording state: it stays after a silent recording
             ends, when the search has just failed because of it. -->
        <MicSilenceNotice class="mx-4 mx-sm-auto" />

        <v-row justify="center" class="monitor-row px-4" style="gap: 4px;">
            <v-btn
                small
                text
                :color="searchState === 'listening' || searchState === 'working' ? 'green' : 'grey darken-1'"
                :disabled="searchState === 'recording' || searchState === 'working'"
                @click="toggleMonitor"
            >
                <v-icon left small>{{ searchState === 'listening' || searchState === 'working' ? icons.microphoneOff : icons.microphone }}</v-icon>
                {{ searchState === 'listening' || searchState === 'working' ? 'Stop monitoring' : 'Monitor' }}
            </v-btn>
            <!-- One tap from here to "show me what is playing": the live view
                 (follow score), opened in place. It only listens — it never
                 starts or resumes a session; Session Capture does that.

                 Never disabled: someone monitoring or recording is exactly who
                 decides they want the dots. -->
            <v-btn
                small
                text
                color="grey darken-1"
                :loading="liveView.starting"
                @click="openLive"
            >
                <v-icon left small>{{ icons.clef }}</v-icon>
                Live view
            </v-btn>
        </v-row>
        <!-- One line, until the News page is opened or this is closed. Hidden
             while the microphone is in use: that is not the time to read. -->
        <div v-if="news.unseen.length && searchState === 'ready'" class="newsLine">
            <router-link to="/news">
                <b>New:</b> {{ news.unseen[0].title }}
            </router-link>
            <v-btn icon small aria-label="Hide this news" @click="hideNews">
                <v-icon small>{{ icons.close }}</v-icon>
            </v-btn>
        </div>
        <input
            id="audio-upload"
            ref="fileUpload"
            type="file"
            accept="audio/*"
            style="display: none"
            @change="audioFileChanged"
        >

        <v-container>
            <v-row
                wrap
                justify="center"
            >
                <v-col
                    class="mx-5 pt-8 pb-0"
                    sm="6"
                    md="8"
                >
                    <v-text-field
                        v-model="textQuery"
                        label="Search By Tune Name"
                        solo
                        @keypress.enter="nameQuery"
                    >
                        <template #append>
                            <v-icon @click="nameQuery">
                                {{
                                    icons.magnify
                                }}
                            </v-icon>
                        </template>
                    </v-text-field>
                </v-col>
            </v-row>
        </v-container>

        <v-container class="tuneProgress">
            <template v-if="!indexError">
                <v-progress-linear
                    :class="{ Transparent: indexLoaded }"
                    :indeterminate="!indexLoaded && downloadPercent === null"
                    :value="downloadPercent || 0"
                    rounded
                />
                <p v-if="indexStatus === 'downloading'" class="indexProgressMsg">
                    Downloading tune database{{ downloadPercent === null ? '' : ` — ${downloadPercent}%` }}…
                    <br>This happens once; afterwards FolkFriend works offline.
                </p>
                <!-- The app is usable but incomplete. This has to be visible
                     HERE, not only in Settings: a user whose norbeck download
                     quietly failed would search a Swedish tune, get nothing,
                     and conclude FolkFriend does not have it. -->
                <p v-else-if="missingDatasetsMsg" class="indexPartialMsg">
                    {{ missingDatasetsMsg }}
                </p>
            </template>
            <p v-else class="indexErrorMsg">
                {{ indexError }}
            </p>
        </v-container>

        <v-snackbar
            v-model="snackbar"
            class="text-center"
            :timeout="3000"
        >
            {{ snackbarText }}
        </v-snackbar>
    </div>
</template>

<script>
import RecorderButton from '@/components/RecorderButton';
import VolumeMeter from '@/components/VolumeMeter';
import MicSilenceNotice from '@/components/MicSilenceNotice';
import ffBackend from '@/services/backend';
import audioService from '@/services/audio';
import store from '@/services/store';
import eventBus from '@/eventBus';
import { markNewsSeen, newsState } from '@/services/news.js';
import { mdiClose, mdiMagnify, mdiMicrophone, mdiMicrophoneOff, mdiWaveform, mdiMusicClefTreble } from '@mdi/js';
import micService from '@/services/mic';
import liveAnalysisService from '@/services/liveAnalysis.js';
import { liveView, openLiveView } from '@/services/liveView.js';
import { datasetDisplayName } from '@/js/source.mjs';

export default {
    name: 'SearchView',
    components: {
        RecorderButton,
        VolumeMeter,
        MicSilenceNotice,
    },
    data: function () {
        return {
            liveView,
            news: newsState,
            snackbar: null,
            snackbarText: null,

            textQuery: '',
            offlineButton: true,
            indexLoaded: store.state.indexLoaded,
            indexStatus: store.state.indexStatus,
            downloadProgress: null,
            indexError: null,
            searchState: store.searchState,

            missingDatasets: [],
            // Stored manifests of the missing datasets — an imported one is
            // named by its own file, which this build may know nothing about.
            datasetManifests: {},

            icons: {
                close: mdiClose,
                magnify: mdiMagnify,
                microphone: mdiMicrophone,
                microphoneOff: mdiMicrophoneOff,
                waveform: mdiWaveform,
                clef: mdiMusicClefTreble,
            },
        };
    },
    computed: {
        missingDatasetsMsg() {
            if (!this.indexLoaded) return null;
            const missing = this.missingDatasets;
            if (!missing.length) return null;
            const names = missing
                .map(id => datasetDisplayName(id, this.datasetManifests[id]))
                .join(', ');
            return `${names} ${missing.length === 1 ? 'is' : 'are'} not saved on `
                + 'this device yet, so its tunes will not be found. See Settings.';
        },
        downloadPercent() {
            // store.state is a plain (non-reactive) object, so progress is
            // pushed in from the indexStatusChanged handler rather than read
            // from the store here.
            const p = this.downloadProgress;
            if (!p || !p.total) return null;
            return Math.min(100, Math.round((p.received / p.total) * 100));
        },
    },
    created: function () {
        eventBus.$emit('parentViewActivated');

        this._onIndexLoaded = () => { this.indexLoaded = true; };
        this._onIndexError = (msg) => { this.indexError = msg; };
        this._onIndexStatus = (detail) => {
            this.indexStatus = detail.status;
            this.missingDatasets = detail.datasetsMissing || [];
            this._loadDatasetManifests(this.missingDatasets);
            this.downloadProgress = detail.status === 'downloading'
                ? { received: detail.received || 0, total: detail.total || 0 }
                : null;
            if (detail.status !== 'unavailable') this.indexError = null;
        };
        this._onSearchError = (errorMsg) => {
            this.snackbar = true;
            this.snackbarText = errorMsg || 'An error ocurred 😟';
        };
        this._onSetSearchState = () => {
            this.searchState = store.searchState;
            if (store.isListening()) {
                this._startPulse();
            }
        };
        // The mic can be taken away by another app (or by iOS backgrounding
        // us). micService retries in the background; say so rather than
        // leaving a listening session that silently hears nothing.
        // While it is silent, MicSilenceNotice says so; a rebuild that brought
        // back a silent microphone must not be announced as "reconnected".
        this._onMicLost = () => {
            if (micService.silentInput) return;
            this.snackbar = true;
            this.snackbarText = 'Lost access to the microphone — retrying…';
        };
        this._onMicRecovered = () => {
            if (micService.silentInput) return;
            this.snackbar = true;
            this.snackbarText = 'Microphone reconnected';
        };

        if (!this.indexLoaded) {
            eventBus.$on('indexLoaded', this._onIndexLoaded);
        }
        eventBus.$on('tuneIndexError', this._onIndexError);
        eventBus.$on('indexStatusChanged', this._onIndexStatus);
        eventBus.$on('searchError', this._onSearchError);
        eventBus.$on('setSearchState', this._onSetSearchState);
        eventBus.$on('micLost', this._onMicLost);
        eventBus.$on('micRecovered', this._onMicRecovered);

        if (store.isListening()) {
            this._startPulse();
        }
    },
    beforeDestroy() {
        this._destroyed = true;
        this._stopPulse();
        eventBus.$off('indexLoaded', this._onIndexLoaded);
        eventBus.$off('tuneIndexError', this._onIndexError);
        eventBus.$off('indexStatusChanged', this._onIndexStatus);
        eventBus.$off('searchError', this._onSearchError);
        eventBus.$off('setSearchState', this._onSetSearchState);
        eventBus.$off('micLost', this._onMicLost);
        eventBus.$off('micRecovered', this._onMicRecovered);
    },
    methods: {
        hideNews() { markNewsSeen(); },
        openLive() {
            return openLiveView();
        },
        async _loadDatasetManifests(ids) {
            const unknown = ids.filter(id => !(id in this.datasetManifests));
            if (!unknown.length) return;
            try {
                const inventory = await ffBackend.getDatasetInventory(unknown);
                this.datasetManifests = {
                    ...this.datasetManifests,
                    ...((inventory && inventory.datasets) || {}),
                };
            } catch (e) {
                // Names fall back to the raw id; the note still appears.
            }
        },
        // Shows that the microphone is on. Once a second, on the element
        // itself and never through data: as a reactive value set every frame it
        // re-rendered this whole page 60 times a second for as long as anything
        // listened — under the live view too — and kept an older tablet too
        // busy to collect sound.
        _startPulse() {
            if (this._pulseTimer) return;
            this._pulseTimer = setInterval(() => {
                if (!store.isListening()) {
                    this._stopPulse();
                    return;
                }
                const ring = this.$refs.pulse;
                if (!ring || liveView.open || document.hidden) return;
                ring.style.setProperty('--analyze-scale', (0.85 + 0.15 * Math.random()).toFixed(3));
            }, 1000);
        },
        _stopPulse() {
            clearInterval(this._pulseTimer);
            this._pulseTimer = null;
        },
        async toggleMonitor() {
            // A live session OWNS the capture. Closing it here left the session
            // still believing it was listening, with the microphone shut — the
            // list silently stopped growing and the session bar said
            // "Listening". Route through the session's own lifecycle so the two
            // cannot disagree.
            if (liveAnalysisService.sessionId) {
                if (liveAnalysisService.isRunning) {
                    await liveAnalysisService.pause();
                } else {
                    await liveAnalysisService.start(
                        liveAnalysisService.options ? liveAnalysisService.options.windowSeconds : 10,
                        liveAnalysisService.options ? liveAnalysisService.options.stepSeconds : 5,
                    );
                }
                return;
            }

            if (store.isListening()) {
                await micService.stopContinuous();
            } else {
                await micService.startContinuous();
            }
        },
        async analyze() {
            if (!store.isListening()) return;
            const { pcm, sampleRate } = await micService.recentAudio();
            if (pcm.length === 0) {
                this.snackbar = true;
                this.snackbarText = 'No audio captured yet';
                return;
            }
            // analyzeRingBuffer sets state to WORKING then READY when done.
            // We re-enter LISTENING after WORKING completes, but only if we're still on this view.
            const restoreListening = () => {
                if (store.isReady()) {
                    eventBus.$off('setSearchState', restoreListening);
                    if (!this._destroyed) {
                        store.setSearchState(store.searchStates.LISTENING);
                    }
                }
            };
            eventBus.$on('setSearchState', restoreListening);
            await ffBackend.analyzeRingBuffer(pcm, sampleRate);
        },
        nameQuery() {
            if(this.textQuery.length < 2) {
                this.snackbar = true;
                this.snackbarText = 'Search query too short';
                return;
            }

            ffBackend.runNameQuery(this.textQuery).then((results) => {
                store.state.lastResults = results;
                this.$router.push({ name: 'results' });
                eventBus.$emit('childViewActivated');
            });
        },
        placeholderMethod() {
            console.debug('placeholder action');
        },
        advancedMode(mode) {
            store.userSettings.advancedMode = mode;
        },
        async audioFileChanged(e) {
            try {
                store.setSearchState(store.searchStates.WORKING);
    
                // Uploaded audio isn't a mic recording — clear any retained mic
                // PCM so the Results "save clip" button can't export a stale one.
                store.state.lastRecordedPcm = null;
                console.time('file-upload');
                const file = e.target.files[0];
                const url = URL.createObjectURL(file);
                const audioData = await audioService.urlToTimeDomainData(url);
                console.timeEnd('file-upload');
                
                console.time('feed-pcm-signal');
                await ffBackend.feedEntirePCMSignal(audioData);
                console.timeEnd('feed-pcm-signal');
                
                await ffBackend.submitFilledBuffer(false, micService.sampleRate);
            } catch(e) {
                console.error(e);
            } finally {
                store.setSearchState(store.searchStates.READY);
            }
        },
    },
};
</script>

<style scoped>
.newsLine {
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 8px 16px 0;
    font-size: 0.875rem;
}

.newsLine a {
    text-decoration: none;
}

.tuneProgress {
    max-width: 50%;
    opacity: 1;
}

.Transparent {
    opacity: 0;
}

.indexPartialMsg {
    text-align: center;
    font-size: 0.8rem;
    opacity: 0.75;
    margin-top: 0.3rem;
}

.indexErrorMsg {
    text-align: center;
    color: #c62828;
    font-size: 0.9em;
    margin: 4px 0 0;
}

.noFlexGrow {
    flex-grow: 0;
}

.monitor-row {
    margin-top: 8px;
    margin-bottom: 0;
    min-height: 36px;
}

.analyze-circle {
    cursor: pointer;
    display: block;
}

.analyze-svg {
    display: block;
    max-width: min(35vh, 45vw);
    user-select: none;
}

.analyze-ring {
    stroke: var(--v-secondary-base);
    fill: var(--ff-surface, white);
    stroke-width: 1px;
    transform-origin: 12px 12px;
    transition: transform 200ms ease-out;
}

.analyze-ring--active {
    transform: scale(var(--analyze-scale, 1));
}

.analyze-circle:active .analyze-ring {
    fill: var(--ff-surface2, #f5f5f5);
}

.analyze-icon {
    stroke: var(--v-secondary-base);
}

.analyze-spin {
    transform-origin: 12px 12px;
    animation: spin-once 1s linear infinite;
}

@keyframes spin-once {
    from { transform: rotate(0deg); }
    to   { transform: rotate(360deg); }
}
</style>
