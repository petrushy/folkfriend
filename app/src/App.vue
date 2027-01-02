<template>
    <v-app>
        <v-navigation-drawer
            v-model="drawer"
            app
        >
            <!-- By the way the @click="0" thing adds the ripple animation.
                  Guess otherwise vuetify thinks it's not clickable?
                  The 0 is insignificant I just needed any valid javascript-->
            <v-list dense>
                <!-- An action, not a page: the live view opens over whatever
                     page is showing (the same as the app-bar button). -->
                <v-list-item class="navLiveView" @click="drawer = false; openLiveView()">
                    <v-list-item-action>
                        <v-icon medium>
                            {{ icons.clef }}
                        </v-icon>
                    </v-list-item-action>
                    <v-list-item-content>
                        <v-list-item-title class="navBarEntry">
                            Live view
                        </v-list-item-title>
                    </v-list-item-content>
                </v-list-item>

                <router-link to="/">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.magnify }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Search
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/favourites">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.star }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Favourites
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/sets">
                    <v-list-item @click="0">
                        <v-list-item-action><v-icon medium>{{ icons.formatListBulleted }}</v-icon></v-list-item-action>
                        <v-list-item-content><v-list-item-title class="navBarEntry">Sets</v-list-item-title></v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/session-analysis">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.waveform }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Sessions
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/places">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.mapMarker }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Places
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/tuner">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.gauge }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Tuner
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/settings">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.cog }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Settings
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/news" class="navNews">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.news }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                News
                                <v-chip v-if="news.unseen.length" x-small color="primary" class="ml-2">New</v-chip>
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/help">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.help }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                About
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <router-link to="/donate">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium>
                                {{ icons.heart }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Donate to original FolkFriend
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
                <!-- Only until the app is installed: once it runs from the
                     Home Screen the instructions are noise. -->
                <router-link v-if="!installState.installed" to="/install" class="navInstall">
                    <v-list-item @click="0">
                        <v-list-item-action>
                            <v-icon medium color="primary">
                                {{ icons.cellphoneArrowDown }}
                            </v-icon>
                        </v-list-item-action>
                        <v-list-item-content>
                            <v-list-item-title class="navBarEntry">
                                Install the app
                            </v-list-item-title>
                        </v-list-item-content>
                    </v-list-item>
                </router-link>
            </v-list>
        </v-navigation-drawer>

        <v-app-bar
            app
            :color="$vuetify.theme.dark ? undefined : 'white'"
            elevate-on-scroll
        >
            <!-- The dot: there is a News post this device has not seen. -->
            <v-badge
                v-if="hamburgerState === hamburgerStates.hamburger"
                :value="news.unseen.length > 0"
                dot
                overlap
                color="secondary"
            >
                <v-icon
                    color="primary"
                    :aria-label="news.unseen.length ? 'Menu, with news' : 'Menu'"
                    @click.stop="drawer = !drawer"
                >
                    {{ icons.menu }}
                </v-icon>
            </v-badge>
            <v-icon
                v-else-if="hamburgerState === hamburgerStates.back"
                color="primary"
                @click="hamburgerBack"
            >
                {{ icons.chevronLeft }}
            </v-icon>
            <v-icon
                v-else-if="hamburgerState === hamburgerStates.cancel"
                color="primary"
                @click="hamburgerCancel"
            >
                {{ icons.close }}
            </v-icon>

            <!-- The chip marks this as a fork of the original app, centred
                 under the logo. -->
            <div class="mx-auto MainLogoWrap">
                <img
                    src="@/assets/logo.svg"
                    class="MainLogo"
                    alt="FolkFriend"
                >
                <span
                    class="ForkChip"
                    title="A fork of FolkFriend by Tom Wyllie"
                >fork</span>
            </div>
            <MetronomeButton class="mr-4" />
            <!-- The live view, one tap from any page. Opening it only listens;
                 it never starts or resumes a session (services/liveView.js). -->
            <v-progress-circular
                v-if="liveView.starting"
                indeterminate
                size="20"
                width="2"
                color="primary"
                class="mr-4"
            />
            <v-icon
                v-else
                color="primary"
                class="mr-4"
                aria-label="Open live view"
                title="Live view"
                @click="openLiveView"
            >
                {{ icons.clef }}
            </v-icon>
            <v-icon
                color="primary"
                @click="clickSearch($event)"
            >
                {{ icons.magnify }}
            </v-icon>
        </v-app-bar>

        <v-main>
            <!-- Follows the user everywhere: a session survives navigating
                 away from Session Analysis, so its status and controls have to
                 as well. -->
            <SessionStatusBar />
            <!-- Keyed for the Tune view only: it loads in created(), so a
                 jump from one tune to another (a set partner) must remount it
                 rather than leave the previous tune on screen. Every other
                 view keeps Vue's default reuse. -->
            <router-view :key="$route.name === 'tune' ? $route.fullPath : undefined" />
            <!-- The session recording keeps playing on other pages (e.g. a
                 tune's score), so it needs a way to be paused from them. -->
            <div v-if="miniPlayerOpen && !playerHost.shown" class="sessionMiniPlayer">
                <v-btn icon small :aria-label="playerHost.playback.playing ? 'Pause recording' : 'Play recording'"
                       @click="toggleSessionPlayback">
                    <v-icon>{{ playerHost.playback.playing ? icons.pause : icons.play }}</v-icon>
                </v-btn>
                <span class="sessionMiniPlayerLabel" @click="openSessionPlayer">
                    Session recording · {{ playerHost.playback.loading ? 'Loading…' : playerHost.playback.label || 'Playing' }}
                </span>
                <v-btn icon small aria-label="Stop recording playback" @click="closeSessionPlayer">
                    <v-icon small>{{ icons.close }}</v-icon>
                </v-btn>
            </div>
            <!-- The ONE session-audio player. It is shown inside the Session
                 Analysis page while that page is open, and parked here the
                 rest of the time so playback carries on. -->
            <div ref="playerHome" class="d-none">
                <SessionAudioPlayer
                    ref="sessionPlayer"
                    :session-id="playerHost.sessionId"
                    :detections="playerHost.detections"
                    :session-name="playerHost.sessionName"
                    :listening="playerHost.listening"
                    @playback="playerHost.playback = $event"
                />
            </div>
        </v-main>

        <!-- Persistent banner when a new app version is available -->
        <v-snackbar v-model="updateBanner" :timeout="-1" bottom>
            A new version is available.
            <template #action="{ attrs }">
                <v-btn text small v-bind="attrs" @click="reloadApp">Reload</v-btn>
            </template>
        </v-snackbar>

        <!-- Session Capture picked back up (or not) after the app reloaded:
             the microphone reopening by itself must never go unannounced. -->
        <v-snackbar v-model="captureRestoreSnackbar" :timeout="8000" bottom>
            {{ captureRestoreText }}
        </v-snackbar>

        <!-- Transient banner for Firestore sync errors -->
        <v-snackbar v-model="syncErrorSnackbar" :timeout="5000" bottom>
            {{ syncErrorText }}
        </v-snackbar>

        <!-- One dialog for the whole app, opened from any (i) button via the
             event bus. Mounted here so a list of favourites does not create one
             dialog per row. -->
        <TuneBackgroundDialog />
        <!-- Same pattern: "Often played with…", opened from any tune. -->
        <SetPartnersDialog />
        <AddToSetDialog />
        <AddToSessionDialog />
        <!-- The live view (follow score), openable from any page. -->
        <LiveViewHost />
        <!-- On the first launch, and from Settings. -->
        <IntroDialog />
    </v-app>
</template>


<script>
import { getAnalytics } from 'firebase/analytics';
import { onAuthStateChanged } from 'firebase/auth';
import firebaseApp, { firebaseAuth } from '@/services/firebase.js';


import ffBackend from '@/services/backend.js';
import store from '@/services/store.js';
import eventBus from '@/eventBus.js';
import router from '@/router/index.js';
import {
    mdiCellphoneArrowDown,
    mdiChevronLeft,
    mdiCog,
    mdiClose,
    mdiDownload,
    mdiFormatListBulleted,
    mdiGauge,
    mdiHelpCircleOutline,
    mdiHistory,
    mdiHeart,
    mdiMagnify,
    mdiMapMarker,
    mdiMenu,
    mdiMicrophone,
    mdiMusicClefTreble,
    mdiMusicNote,
    mdiNewspaperVariantOutline,
    mdiPause,
    mdiPlay,
    mdiStar,
    mdiWaveform,
    // mdiShareVariant,
} from '@mdi/js';
import utils from '@/js/utils.js';
import TuneBackgroundDialog from '@/components/TuneBackgroundDialog.vue';
import AddToSetDialog from '@/components/AddToSetDialog.vue';
import AddToSessionDialog from '@/components/AddToSessionDialog.vue';
import SetPartnersDialog from '@/components/SetPartnersDialog.vue';
import SessionStatusBar from '@/components/SessionStatusBar.vue';
import liveAnalysisService from '@/services/liveAnalysis.js';
import LiveViewHost from '@/components/LiveViewHost.vue';
import IntroDialog from '@/components/IntroDialog.vue';
import { checkIntro } from '@/services/intro.js';
import { liveView, openLiveView } from '@/services/liveView.js';
import { newsState } from '@/services/news.js';
import { installState } from '@/services/installPrompt.js';
import MetronomeButton from '@/components/MetronomeButton.vue';
import SessionAudioPlayer from '@/components/SessionAudioPlayer.vue';
import { playerHost, registerPlayer } from '@/services/sessionPlayerHost.js';

export default {
    name: 'App',
    components: { TuneBackgroundDialog, SetPartnersDialog, AddToSetDialog, AddToSessionDialog, SessionStatusBar, SessionAudioPlayer, LiveViewHost, IntroDialog, MetronomeButton },
    data: () => ({
        drawer: null,
        menu: null,
        hamburgerStates: {
            hamburger: 'hamburger',
            back: 'back',
            cancel: 'cancel',
        },
        hamburgerState: 'hamburger',
        updateBanner: false,
        // ServiceWorkerRegistration carrying the waiting worker, so Reload can
        // actually apply the update (see reloadApp).
        swRegistration: null,
        syncErrorSnackbar: false,
        captureRestoreSnackbar: false,
        captureRestoreText: '',
        syncErrorText: '',
        playerHost,
        liveView,
        installState,
        news: newsState,
        // The mini player appears once something has played, and stays
        // (paused or not) until closed, so a pause is never a dead end.
        miniPlayerOpen: false,
        icons: {
            cellphoneArrowDown: mdiCellphoneArrowDown,
            chevronLeft: mdiChevronLeft,
            clef: mdiMusicClefTreble,
            cog: mdiCog,
            close: mdiClose,
            download: mdiDownload,
            formatListBulleted: mdiFormatListBulleted,
            gauge: mdiGauge,
            heart: mdiHeart,
            help: mdiHelpCircleOutline,
            history: mdiHistory,
            magnify: mdiMagnify,
            mapMarker: mdiMapMarker,
            menu: mdiMenu,
            microphone: mdiMicrophone,
            musicNote: mdiMusicNote,
            news: mdiNewspaperVariantOutline,
            pause: mdiPause,
            play: mdiPlay,
            star: mdiStar,
            waveform: mdiWaveform,
            // shareVariant: mdiShareVariant,
        },
        isPWA: utils.checkStandalone(),
    }),
    watch: {
        'playerHost.playback.playing'(playing) {
            if (!playing) return;
            this.miniPlayerOpen = true;
            this.playerHost.engaged = true;
        },
        // Another session's recording has not been played yet.
        'playerHost.sessionId'() { this.playerHost.engaged = false; },
    },
    created() {
        // First of all: it asks whether the app has stored anything here yet.
        checkIntro();
    },
    mounted: function () {
        registerPlayer(this.$refs.sessionPlayer, this.$refs.playerHome);
        initSetup().then();
        this.restoreSessionCapture();

        // We cannot interrupt long running queries in WASM so we prevent the
        //  user from navigating to different pages in the app whilst recording
        //  or working. Otherwise they could navigate back to the search page
        //  and trigger multiple concurrent requests to the worker backend.
        //  This could happen accidentally on slow devices. Instead we nudge
        //  the user towards sitting tight and waiting if it's taking a while
        //  by having the nice gears animation and disabling the navigation
        //  hamburger. As a fallback, the navigation hamburger becomes a cross
        //  which refreshes the page in case recording / working hangs completely.
        eventBus.$on('setSearchState', () => {
            if (store.isReady() || store.isListening()) {
                if (this.hamburgerState === this.hamburgerStates.cancel) {
                    this.hamburgerState = this.hamburgerStates.hamburger;
                }
            } else {
                this.hamburgerState = this.hamburgerStates.cancel;
            }
        });

        // When clicking on a link in a table, which is
        //  1.  Results table from audio query
        //  2.  Results table from name query
        //  3.  History of transcriptions / viewed tunes
        //  we navigate the user to a new page, without them having used
        //  the navbar directly. In these cases we smooth UX by having the
        //  hamburger convert to a back arrow which returns to the previous
        //  screen. For example when looking through tune results the user
        //  wants to check if an entry is the right tune, and if not then
        //  return to the results and try the next one down. This introduces
        //  a hierarchy for which hamburger navigation on its own becomes
        //  unintuitive and cumbersome.
        eventBus.$on('childViewActivated', () => {
            this.hamburgerState = this.hamburgerStates.back;
        });

        // Make sure hamburger is in the right state if we navigate back
        //  from a child view WITHOUT pressing the back button in app
        //  (e.g. physical back button on phone, alt + left shortcut on PC)
        eventBus.$on('parentViewActivated', () => {
            this.hamburgerState = this.hamburgerStates.hamburger;
        });

        // NB: store.state.indexLoaded / indexStatus are maintained centrally by
        // ffBackend._onIndexStatus — do not mirror index state here as well.

        eventBus.$on('swUpdated', (registration) => {
            this.swRegistration = registration || null;
            this.updateBanner = true;
        });

        eventBus.$on('syncError', (msg) => {
            this.syncErrorText = msg;
            this.syncErrorSnackbar = true;
        });
    },
    methods: {
        openLiveView() { return openLiveView(); },
        // An unfinished session is restored at launch, not only when Session
        // Tools opens, so the session bar offers it on whatever page the app
        // reopens on. If iOS discarded the app mid-capture (a phone left
        // asleep in a session), it is resumed — see restoreOnLaunch().
        async restoreSessionCapture() {
            const result = await liveAnalysisService.restoreOnLaunch({
                indexReady: () => ffBackend.indexReady(),
            });
            if (result.resumed) {
                this.captureRestoreText = 'Session Capture resumed after the app restarted.';
                this.captureRestoreSnackbar = true;
            } else if (result.restored && result.error) {
                this.captureRestoreText = 'Your session is paused — the microphone could not reopen by itself. Tap Resume.';
                this.captureRestoreSnackbar = true;
            }
        },
        toggleSessionPlayback() {
            const player = this.$refs.sessionPlayer;
            if (player) player.togglePlay();
        },
        closeSessionPlayer() {
            const player = this.$refs.sessionPlayer;
            if (player && player.playing) player.pause();
            this.miniPlayerOpen = false;
            this.playerHost.engaged = false;
        },
        openSessionPlayer() {
            if (this.$route.name !== 'session-analysis') this.$router.push({ name: 'session-analysis' });
        },
        reloadApp() {
            // A new service worker installs into the "waiting" state and will
            // not take control while the old one still controls a client.
            // window.location.reload() does NOT release control — the page
            // reloads and the OLD worker still serves it — so tapping Reload
            // appeared to do nothing and the only way to pick up a deploy was
            // to fully close the app. Tell the waiting worker to activate
            // (it already listens for SKIP_WAITING), then reload once it has
            // actually taken over.
            const waiting = this.swRegistration && this.swRegistration.waiting;
            if (!waiting) {
                window.location.reload();
                return;
            }

            let reloaded = false;
            const reloadOnce = () => {
                if (reloaded) return;
                reloaded = true;
                window.location.reload();
            };
            navigator.serviceWorker.addEventListener(
                'controllerchange', reloadOnce, { once: true });
            // Safety net: if controllerchange never fires (an edge case rather
            // than the norm), reload anyway rather than leaving a dead button.
            setTimeout(reloadOnce, 3000);
            waiting.postMessage({ type: 'SKIP_WAITING' });
        },
        hamburgerBack() {
            router.back();
        },
        hamburgerCancel() {
            let result = window.confirm('Cancel this search?');
            if (result) {
                window.location.reload(false);
            }
        },
        clickSearch(e) {
            if (e && e.currentTarget) e.currentTarget.blur();
            if (this.$route.name !== 'search') {
                router.push({ name: 'search' });
                eventBus.$emit('parentViewActivated');
            }
        },
        clickSettings() {
            if(this.$route.name != 'settings') {
                // User can shortcut back to search if they tap the settings from there.
                //  If tapped from anywhere else just goes back to a normal hamburger state.
                if(this.$route.name == 'search') {
                    eventBus.$emit('childViewActivated');
                }

                router.push({ name: 'settings' });
            }
        },
    },
};

async function initAnalytics() {
    const analytics = getAnalytics(firebaseApp);
    store.loadAnalytics(analytics);
    store.logAnalyticsEvent('running_standalone', {'value': utils.checkStandalone()}).then();

    store.loadAuth(firebaseAuth);
    onAuthStateChanged(firebaseAuth, user => {
        if (user) {
            store.onSignedIn(user);
        } else {
            store.onSignedOut();
        }
    });
}

async function initSetup() {
    ffBackend.version().then((version) => {
        store.state.backendVersion = version;
        console.info('Loaded folkfriend backend version', version);
    });

    // Request durable (persistent) storage so the browser does not evict
    // IndexedDB under storage pressure. Especially important on iOS Safari,
    // which can clear site data for PWAs that haven't been opened recently.
    // Fire-and-forget — denial is silent and the app still works; it just
    // means the tune index could be evicted, requiring a re-download.
    if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().then(granted => {
            console.info('Persistent storage:', granted ? 'granted' : 'not granted');
        });
    }

    // Auth must be initialised immediately — do not wait for tune index setup,
    // which can take seconds. A user tapping "Sign in" before auth is ready
    // would hit store.signIn() with this.auth === null and crash.
    await initAnalytics();
    await ffBackend.setupTuneIndex();
}
</script>

<style>
/* ---- Colour themes (js/theme.mjs, services/theme.js) ----
   Dim and Dark run Vuetify's dark mode and Warm its light mode; these rules
   swap Vuetify's fixed greys and whites for the theme's own grounds, so Dim
   can be a soft charcoal, Dark true black and Warm cream paper. Light, the
   original, is left to Vuetify. The score follows `color`, since abcjs draws
   in currentColor. */
.v-application.theme--dark,
html[data-theme="warm"] .v-application.theme--light {
    background: var(--ff-bg) !important;
    color: var(--ff-text);
}
.theme--dark.v-card,
html[data-theme="warm"] .theme--light.v-card,
.theme--dark.v-sheet,
html[data-theme="warm"] .theme--light.v-sheet,
.theme--dark.v-navigation-drawer,
html[data-theme="warm"] .theme--light.v-navigation-drawer,
.theme--dark.v-list,
html[data-theme="warm"] .theme--light.v-list,
.theme--dark.v-expansion-panels .v-expansion-panel,
html[data-theme="warm"] .theme--light.v-expansion-panels .v-expansion-panel,
.theme--dark.v-tabs-items,
html[data-theme="warm"] .theme--light.v-tabs-items,
.theme--dark.v-tabs > .v-tabs-bar,
html[data-theme="warm"] .theme--light.v-tabs > .v-tabs-bar,
.theme--dark.v-data-table,
html[data-theme="warm"] .theme--light.v-data-table,
.theme--dark.v-stepper,
html[data-theme="warm"] .theme--light.v-stepper,
.theme--dark.v-toolbar.v-sheet,
html[data-theme="warm"] .theme--light.v-toolbar.v-sheet {
    background-color: var(--ff-surface) !important;
}
.theme--dark.v-card,
html[data-theme="warm"] .theme--light.v-card,
.theme--dark.v-list-item:not(.v-list-item--active):not(.v-list-item--disabled),
html[data-theme="warm"] .theme--light.v-list-item:not(.v-list-item--active):not(.v-list-item--disabled),
.theme--dark.v-expansion-panels .v-expansion-panel,
html[data-theme="warm"] .theme--light.v-expansion-panels .v-expansion-panel,
.theme--dark.v-label,
html[data-theme="warm"] .theme--light.v-label,
.theme--dark.v-input input,
html[data-theme="warm"] .theme--light.v-input input,
.theme--dark.v-input textarea,
html[data-theme="warm"] .theme--light.v-input textarea,
.theme--dark.v-select .v-select__selection--comma,
html[data-theme="warm"] .theme--light.v-select .v-select__selection--comma,
.theme--dark.v-icon,
html[data-theme="warm"] .theme--light.v-icon {
    color: var(--ff-text);
}
.theme--dark.v-card > .v-card__text,
html[data-theme="warm"] .theme--light.v-card > .v-card__text,
.theme--dark.v-card > .v-card__subtitle,
html[data-theme="warm"] .theme--light.v-card > .v-card__subtitle,
.theme--dark.v-list-item .v-list-item__subtitle,
html[data-theme="warm"] .theme--light.v-list-item .v-list-item__subtitle {
    color: var(--ff-text-muted);
}
.theme--dark.v-text-field--solo > .v-input__control > .v-input__slot,
html[data-theme="warm"] .theme--light.v-text-field--solo > .v-input__control > .v-input__slot {
    background: var(--ff-surface2) !important;
}
.theme--dark.v-divider,
html[data-theme="warm"] .theme--light.v-divider {
    border-color: var(--ff-border) !important;
}
/* Snackbars (the "new version — Reload" banner, sync errors…) are always
   a dark v-sheet in Vuetify, so the surface rule above caught them too:
   white-on-white in Light, and the page's own ground in Dim and Dark. A
   snackbar must stand out from the page, so it is inverted against it:
   Vuetify's dark grey on the light themes, the theme's text colour as its
   ground on the dark ones. */
.v-snack__wrapper.theme--dark.v-sheet {
    background-color: #333333 !important;
    color: #ffffff;
}
html[data-theme="dim"] .v-snack__wrapper.theme--dark.v-sheet,
html[data-theme="dark"] .v-snack__wrapper.theme--dark.v-sheet {
    background-color: var(--ff-text) !important;
    color: var(--ff-bg);
}
.v-snack__wrapper .v-snack__content,
.v-snack__wrapper .v-snack__action .v-btn,
.v-snack__wrapper .v-icon {
    color: inherit !important;
}
.v-snack__wrapper .v-snack__action .v-btn {
    font-weight: 700;
}
.MainLogoWrap {
    position: relative;
    height: 90%;
    max-width: 75%;
    min-width: 0;
}
.MainLogoWrap .MainLogo {
    display: block;
    height: 100%;
    max-width: 100%;
    margin: 0 auto;
    object-fit: contain;
}
/* Centred under the logo, overlapping its bottom edge. The background is
   the app bar's own, so the chip reads cleanly over the lettering. */
.ForkChip {
    position: absolute;
    left: 50%;
    bottom: -3px;
    transform: translateX(-50%);
    padding: 0 4px;
    border: 1px solid var(--v-primary-base);
    border-radius: 6px;
    background: var(--ff-surface, #fff);
    color: var(--v-primary-base);
    font-size: 7px;
    font-weight: 500;
    line-height: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    user-select: none;
}
/* The logo is dark blue artwork; on a dark ground it takes the text colour. */
.MainLogo {
    filter: var(--ff-logo-filter, none);
}

.v-list > a {
    text-decoration: none;
}

h1 {
    color: var(--v-secondary-base);
}

html, body {
    overscroll-behavior-y: contain;  
}

.viewContainerWrapper {
    display: block;
    max-width: 90vw;
    padding-left: 0;
    padding-right: 0;
    margin-left: auto;
    margin-right: auto;
}
.sessionMiniPlayer {
    position: fixed;
    left: 8px;
    right: 8px;
    bottom: calc(8px + env(safe-area-inset-bottom, 0px));
    z-index: 6;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border-radius: 24px;
    background: var(--ff-surface, #fff);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
    max-width: 560px;
    margin: 0 auto;
}
.sessionMiniPlayerLabel {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    font-size: 14px;
}
</style>
