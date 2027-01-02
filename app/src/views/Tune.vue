<template>
    <v-container v-if="name" class="viewContainerWrapper roomForControls">
        <h1 class="my-2 tuneTitle">
            {{ tuneCustomName || name }}
            <!-- Your own name for the tune. It used to be reachable only from
                 the bottom of a starred setting's sets menu, where nobody
                 looked for it. -->
            <v-btn
                v-if="renameTarget"
                icon
                small
                class="renameButton ml-1"
                title="Your name for this tune"
                aria-label="Your name for this tune"
                @click="openRename(renameTarget)"
            >
                <v-icon small color="grey darken-1">{{ icons.pencil }}</v-icon>
            </v-btn>
        </h1>

        <!-- The alternative names are OUTLINED chips on a row of their own:
             filled grey chips are the tappable actions on the row below, and
             the names are not tappable. As filled chips beside the actions
             they looked exactly like them; as plain text they were hard to
             read. -->
        <v-container v-if="displayableAliases.length || tuneCustomName" class="mt-0 mb-0 py-0">
            <span class="akaSpan pl-2 pr-1">Also known as</span>
            <!-- With the user's own name as the title, the database name is
                 the first alternative. -->
            <v-chip v-if="tuneCustomName" class="aliasChip ma-1 px-2" small outlined>
                {{ name }}
            </v-chip>
            <v-chip
                v-for="alias in displayableAliases"
                :key="alias"
                class="aliasChip ma-1 px-2"
                small
                outlined
            >
                {{ alias }}
            </v-chip>
        </v-container>

        <v-container class="tuneActions mt-0 mb-2 py-0">
            <v-chip small class="sourceChip ma-1 px-2" @click="sourceClicked">
                {{ sourceName }}&nbsp;<v-icon small>
                    {{ icons.openInNew }}
                </v-icon>
            </v-chip>
            <TuneBackgroundButton class="ma-1" :tuneID="tuneID" :displayName="name || displayName" :sourceUrl="folkwikiSourceUrl" />
            <SetPartnersButton class="ma-1" chip :tuneID="tuneID" :title="name || displayName" />
            <OtherLibrariesButton
                class="ma-1"
                :tuneID="tuneID"
                :title="name"
                :names="[name, ...displayableAliases, tuneCustomName]"
                :contour="currentSettingForSource ? currentSettingForSource.contour : ''"
                :dataset="ownDataset"
            />
        </v-container>

        <v-container v-if="geoTaggingOn" class="heardAt py-1">
            <span class="heardAtLabel pr-1">
                <v-icon small class="pb-1">{{ icons.mapMarker }}</v-icon>
                {{ heardAt.length ? 'Heard at' : 'Not tagged to a place' }}
            </span>
            <v-chip
                v-for="entry in heardAt"
                :key="entry.key"
                class="ma-1 px-2"
                small
                close
                :close-icon="icons.close"
                :title="`Last heard ${formatDate(entry.lastSeen)} — tap to see it on the map, ✕ to remove`"
                @click="openPlaces"
                @click:close="removePlace(entry)"
            >
                {{ entry.label }}
                <span v-if="entry.count > 1" class="heardAtCount pl-1">×{{ entry.count }}</span>
            </v-chip>
            <v-chip
                class="ma-1 px-2"
                small
                outlined
                title="Record that you heard this tune somewhere"
                @click="placeDialog = true"
            >
                <v-icon x-small left>{{ icons.plus }}</v-icon>
                Add place
            </v-chip>
        </v-container>

        <!-- The user's own name for a starred setting: shown as the title
             here and in Favourites, the database name kept as an alternative. -->
        <v-dialog v-model="renameDialog.open" max-width="440">
            <v-card>
                <v-card-title>Your name for this tune</v-card-title>
                <v-card-text>
                    <p class="caption text--secondary mb-2">
                        Database name: {{ name }}. It stays as the alternative, and searching and
                        session plans know the tune by both.
                    </p>
                    <p v-if="renameDialog.willStar" class="caption text--secondary mb-2">
                        Your name is kept with your favourites, so saving one also stars
                        {{ renameDialog.settingLabel }}.
                    </p>
                    <v-text-field
                        v-model="renameDialog.value"
                        label="Your name"
                        maxlength="200"
                        autofocus
                        clearable
                        hint="Leave empty to use the database name."
                        persistent-hint
                        @keydown.enter="saveRename"
                    />
                </v-card-text>
                <v-card-actions>
                    <v-spacer />
                    <v-btn text @click="renameDialog.open = false">Cancel</v-btn>
                    <v-btn color="primary" depressed :loading="renameDialog.saving" @click="saveRename">Save</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <TunePlaceDialog
            v-model="placeDialog"
            :tuneID="tuneID"
            :settingID="settingID"
            :displayName="name || displayName"
            @added="_loadHeardAt"
        />

        <v-snackbar v-model="placeSnackbar" :timeout="8000">
            {{ placeSnackbarText }}
            <template #action="{ attrs }">
                <v-btn text v-bind="attrs" @click="undoRemovePlace">
                    Undo
                </v-btn>
            </template>
        </v-snackbar>

        <v-alert v-if="offlineFallback" dense text type="info" class="mx-2 my-2">
            {{ fallbackText }}
        </v-alert>

        <v-expansion-panels ref="expansionPanels" v-model="expandedIndex" :class="{ abcFullScreen: abcFullScreen }"
                            multiple>
            <v-expansion-panel v-for="(settingData, i) in settings" :key="settingData.setting_id" class="expansionPanel"
                               :setting="settingData">
                <v-expansion-panel-header>
                    <div class="headerLeft">
                        <h3 class="descriptor font-weight-medium">
                            {{
                                `${settingData.dance} in ${settingData.mode.slice(
                                    0,
                                    4
                                )}`
                            }}
                        </h3>
                        <div
                            v-if="settingTags[settingData.setting_id] && settingTags[settingData.setting_id].length > 0"
                            class="settingTagRow"
                        >
                            <v-chip
                                v-for="tag in settingTags[settingData.setting_id]"
                                :key="tag"
                                x-small
                                outlined
                                @click.stop
                            >{{ tag }}</v-chip>
                        </div>
                    </div>
                    <div class="headerActions">
                        <!-- One set control per setting: which sets hold it, and adding it.
                             Shown on the same rule as the star (expanded, or in use). -->
                        <v-menu
                            v-if="expandedIndex.includes(i) || setsForSetting(settingData.setting_id).length"
                            offset-y
                            left
                        >
                            <template #activator="{ on, attrs }">
                                <v-btn
                                    icon
                                    small
                                    :title="setsForSetting(settingData.setting_id).length ? 'In sets' : 'Add to a set'"
                                    :aria-label="'Sets for setting ' + settingData.setting_id"
                                    v-bind="attrs"
                                    @click.stop
                                    v-on="on"
                                >
                                    <v-icon :color="setsForSetting(settingData.setting_id).length ? 'primary' : 'grey darken-1'">
                                        {{ setsForSetting(settingData.setting_id).length ? icons.set : icons.setAdd }}
                                    </v-icon>
                                </v-btn>
                            </template>
                            <v-list dense>
                                <v-subheader v-if="setsForSetting(settingData.setting_id).length">
                                    In sets
                                </v-subheader>
                                <v-list-item
                                    v-for="set in setsForSetting(settingData.setting_id)"
                                    :key="set.id"
                                    :to="{ name: 'sets', query: { setID: set.id } }"
                                >
                                    <v-list-item-title>{{ set.name }}</v-list-item-title>
                                </v-list-item>
                                <v-divider v-if="setsForSetting(settingData.setting_id).length" />
                                <v-list-item @click="addSettingToSet(settingData)">
                                    <v-list-item-title>Add to a set…</v-list-item-title>
                                </v-list-item>
                                <v-list-item @click="addSettingToSession(settingData)">
                                    <v-list-item-title>Add to a session plan…</v-list-item-title>
                                </v-list-item>
                                <template v-if="favouritedSettings[settingData.setting_id]">
                                    <v-divider />
                                    <v-list-item @click="openRename(settingData)">
                                        <v-list-item-title>Your name for this tune…</v-list-item-title>
                                    </v-list-item>
                                </template>
                            </v-list>
                        </v-menu>
                        <v-menu
                            v-if="expandedIndex.includes(i) && favouritedSettings[settingData.setting_id]"
                            v-model="addTagMenus[settingData.setting_id]"
                            :close-on-content-click="false"
                            offset-y
                            left
                        >
                            <template #activator="{ on }">
                                <v-btn icon small @click.stop v-on="on">
                                    <v-icon color="grey darken-1">{{ icons.tagPlus }}</v-icon>
                                </v-btn>
                            </template>
                            <v-card width="220" @click.stop>
                                <v-combobox
                                    v-model="tagInputValues[settingData.setting_id]"
                                    :items="addableTagsFor(settingData.setting_id)"
                                    label="Add tag"
                                    dense
                                    solo
                                    flat
                                    hide-details
                                    class="px-2 pt-1 pb-1"
                                    @change="onTagSelected(settingData.setting_id, $event)"
                                    @keydown.esc.stop="$set(addTagMenus, settingData.setting_id, false)"
                                />
                            </v-card>
                        </v-menu>
                        <v-icon v-if="expandedIndex.includes(i) || favouritedSettings[settingData.setting_id]" class="settingStarIcon"
                                :color="favouritedSettings[settingData.setting_id] ? 'amber darken-1' : 'grey lighten-1'"
                                @click.stop="toggleFavourite(settingData)">
                            {{ favouritedSettings[settingData.setting_id] ? icons.star : icons.starOutline }}
                        </v-icon>
                        <v-icon v-if="settingData.hasChords" class="tabChordIcon">
                            $vuetify.icons.tabChord
                        </v-icon>
                        <v-chip v-if="expandedIndex.includes(i)" small class="sourceChip settingSourceChip px-2"
                                @click.stop="$openUrl(settingSourceUrl(settingData))">
                            {{ settingSourceName(settingData) }}&nbsp;<v-icon small>{{ icons.openInNew }}</v-icon>
                        </v-chip>
                    </div>
                </v-expansion-panel-header>
                <v-expansion-panel-content>
                    <div v-if="settingData.composer || settingData.origin" class="settingMeta">
                        <span v-if="settingData.composer" class="settingMetaItem">
                            <span class="settingMetaLabel">Composer</span> {{ settingData.composer }}
                        </span>
                        <span v-if="settingData.origin" class="settingMetaItem">
                            <span class="settingMetaLabel">Origin</span> {{ settingData.origin }}
                        </span>
                    </div>
                    <AbcDisplay :abc="settingData.abc" :transpose="transposeFor(settingData)" :instrumentShift="instrumentShift" :mode="settingData.mode" :meter="settingData.meter"
                                :title="name" :settingID="settingData.setting_id"
                                :followLine="recordingEntry ? recordingLine : followSettingId === settingData.setting_id ? followLine : null"
                                :followAutoScroll="!followHeld"
                                :canListen="!!settingData.contour"
                                :listening="followSettingId === settingData.setting_id"
                                :listenStarting="followStarting && followSettingId === settingData.setting_id"
                                :followReadout="followReadout"
                                :soundAdjusted="scoreAdjusted(settingData)"
                                :otherSource="!!recordingEntry"
                                :docked="expandedIndex[0] === i"
                                @listen="toggleFollow(settingData)"
                                :ref="`abcDisplay-${settingData.setting_id}`"
                                @abcGoFullScreen="abcGoFullScreen" @abcExitFullScreen="abcExitFullScreen">
                        <!-- Only when a saved session recorded this tune -->
                        <template v-if="recordingEntries.length" #sources>
                            <div class="sourceSwitch" role="group" aria-label="What to play">
                                <button :aria-pressed="String(!recordingEntry)" @click.stop="playFromScore">Score</button>
                                <button :aria-pressed="String(!!recordingEntry)" @click.stop="chooseRecording(false)">Recording</button>
                                <button v-if="recordingEntry" class="sourceName" :disabled="recordingEntries.length < 2"
                                        :title="recordingEntries.length > 1 ? 'Choose another session' : ''"
                                        @click.stop="chooseRecording(true)">
                                    {{ recordingEntry.sessionName }}{{ recordingEntries.length > 1 ? ' ▾' : '' }}
                                </button>
                            </div>
                        </template>
                        <template #recording="controls">
                            <RecordingControls v-if="recordingEntry && expandedIndex[0] === i" :entry="recordingEntry" :start="playRecordingEntry"
                                               :contour="settingData.contour || ''" v-bind="controls"
                                               @line="recordingLine = $event" />
                        </template>
                        <template #sound>
                            <div class="scoreSettings">
                                <div class="settingMetaLabel">Transpose key</div>
                                <div class="text-caption">Changes the score and the sound.</div>
                                <div class="transposeRow">
                                    <v-btn icon small :disabled="transposeFor(settingData) <= -12"
                                           aria-label="Transpose down one semitone"
                                           @click="changeTranspose(settingData, -1)">
                                        <v-icon small>{{ icons.minus }}</v-icon>
                                    </v-btn>
                                    <span class="transposeValue" aria-live="polite">{{ transposeLabel(settingData) }}</span>
                                    <v-btn icon small :disabled="transposeFor(settingData) >= 12"
                                           aria-label="Transpose up one semitone"
                                           @click="changeTranspose(settingData, 1)">
                                        <v-icon small>{{ icons.plus }}</v-icon>
                                    </v-btn>
                                    <v-btn v-if="transposeFor(settingData) !== 0" text x-small class="px-1"
                                           @click="setTranspose(settingData, 0)">Reset</v-btn>
                                </div>
                                <div class="settingMetaLabel mt-3">My instrument</div>
                                <div class="text-caption">Your instrument's key. Changes the written score only, for all tunes.</div>
                                <v-select :value="instrumentShift" :items="instrumentItems" dense hide-details
                                          class="mt-1" @change="setInstrumentShift" />
                            </div>
                        </template>
                    </AbcDisplay>
                </v-expansion-panel-content>
            </v-expansion-panel>
        </v-expansion-panels>

        <v-dialog v-model="recordingPicker" max-width="400">
            <v-card>
                <v-card-title class="text-subtitle-1">Play {{ name }} from…</v-card-title>
                <v-list dense>
                    <v-list-item v-for="entry in recordingEntries" :key="entry.sessionId"
                                 @click="openRecording(entry)">
                        <v-list-item-content>
                            <v-list-item-title>{{ entry.sessionName }}</v-list-item-title>
                            <v-list-item-subtitle>{{ formatSessionDate(entry.startedAt) }}</v-list-item-subtitle>
                        </v-list-item-content>
                    </v-list-item>
                </v-list>
                <v-card-actions>
                    <v-spacer />
                    <v-btn text @click="recordingPicker = false">Cancel</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
        <v-snackbar v-model="recordingSnackbar" :timeout="3000">{{ recordingSnackbarText }}</v-snackbar>
        <v-snackbar v-model="followSnackbar" :timeout="6000">{{ followSnackbarText }}</v-snackbar>

    </v-container>
    <v-container v-else-if="loadError" class="px-10">
        <p>{{ loadError }}</p>
    </v-container>
    <!-- This actually shouldn't ever happen unless the user manually navigates to /tunes -->
    <v-container v-else-if="!tuneID">
        <p class="px-10">
            No tune loaded. Please search for a tune.
        </p>
    </v-container>
</template>

<script>
import utils from '@/js/utils.js';
import { sourceNameForTuneID, settingSourceUrl, tuneSourceUrl, datasetForTuneID, datasetDisplayName } from '@/js/source.mjs';
import { placesForTune } from '@/js/places.mjs';
import { instrumentItems } from '@/js/instruments.mjs';
import TunePlaceDialog from '@/components/TunePlaceDialog.vue';
import AbcDisplay from '@/components/AbcDisplay';
import ffBackend from '@/services/backend.js';
import eventBus from '@/eventBus';
import { navigation } from '@/router';

import {
    mdiOpenInNew,
    mdiStar,
    mdiStarOutline,
    mdiCloseCircle,
    mdiMapMarker,
    mdiPlus,
    mdiMinus,
    mdiTagPlusOutline,
    mdiPencilOutline,
    mdiPlaylistMusic,
    mdiPlaylistPlus,
} from '@mdi/js';
import practiceFollow from '@/services/practiceFollow.js';
import { ScoreFollower } from '@/js/scoreFollower.mjs';
import { transposeContour } from '@/js/scorePosition.mjs';

// How long the opened version is held at the top while the page fills in.
const REVEAL_HOLD_MS = 2000;
// How long a touch or scroll of the page holds the practice follow's
// auto-scroll, as in the live view; the band keeps moving meanwhile.
const FOLLOW_MANUAL_HOLD_MS = 8000;
import store, { clampTranspose } from '@/services/store.js';
import { indexRecordingsByTune, sessionDetections, formatSessionDate } from '@/js/tuneRecordings.mjs';
import { listManifests } from '@/services/sessionAudioStore.js';
import { dropboxState } from '@/services/dropbox.js';
import { hasSoundIn } from '@/js/mutedAudio.mjs';
import RecordingControls from '@/components/RecordingControls.vue';
import { playSessionTuneLooped, playerHost, sessionPlayer } from '@/services/sessionPlayerHost.js';
import liveAnalysisService from '@/services/liveAnalysis.js';
import TuneBackgroundButton from '@/components/TuneBackgroundButton.vue';
import { indexSetsBySetting } from '@/js/setMembership.mjs';
import SetPartnersButton from '@/components/SetPartnersButton.vue';
import OtherLibrariesButton from '@/components/OtherLibrariesButton.vue';
import { formatDate } from '@/js/dateFormat.mjs';
import { fallbackReason } from '@/js/fallbackReason.mjs';
import { hasChords, preferChordedVersion } from '@/js/chordVersion.mjs';

// Absolute last-resort cap on waiting for the tune index. This should never
// fire: ffBackend.indexReady() resolves as soon as the worker's state machine
// settles, and the worker's network calls are themselves bounded. It exists
// only so that a bug in that chain degrades to the offline copy rather than a
// blank screen.
const TUNE_INDEX_WAIT_MS = 20000;

export default {
    name: 'TuneView',
    components: { AbcDisplay, TuneBackgroundButton, SetPartnersButton, OtherLibrariesButton, TunePlaceDialog, RecordingControls },
    props: {
        tuneID: {
            type: String,
            required: false,
            default: ''
        },
        displayName: {
            type: String,
            required: false,
            default: ''
        },
        settingID: {
            type: String,
            required: false,
            default: ''
        },
        // Opened from a search result: settingID is the version that happened
        // to match, not one the user chose, so "prefer versions with chords"
        // may open another. A favourite or a set names its version exactly.
        fromSearch: {
            type: Boolean,
            required: false,
            default: false
        },
    },
    data: function () {
        return {
            settings: null,
            // The version opened instead of the matched one, for its chords.
            chordSettingID: '',
            tuneSets: [],
            name: null,
            displayableAliases: [],
            abcFullScreen: false,
            loadError: null,
            // True when the tune index was unavailable and we rendered from the
            // user's saved (favourite) copy instead — shown as a banner.
            offlineFallback: false,
            fallbackText: '',

            // Where this tune has been heard — several places for one tune is
            // the normal case, which is why sightings are a log rather than a
            // field on history or favourites.
            heardAt: [],
            geoTaggingOn: false,
            placeDialog: false,
            placeSnackbar: false,
            placeSnackbarText: '',
            // Records pulled out by the last removal, kept only so Undo can put
            // them back with their original timestamps. Sightings cannot be
            // recreated after the fact, so a mis-tap must not be final.
            removedSightings: [],

            // Saved sessions with a playable recording of this tune.
            recordingEntries: [],
            // The one being played in place of the score, or null.
            recordingEntry: null,
            recordingLine: null,
            recordingPicker: false,
            recordingSnackbar: false,
            recordingSnackbarText: '',

            expandedIndex: [],
            favouritedSettings: {},
            // settingID -> the user's own name for that favourite.
            customNames: {},
            renameDialog: { open: false, settingID: null, value: '', saving: false, setting: null, willStar: false, settingLabel: '' },
            // setting_id -> semitones. Saved with the favourite (and so synced);
            // for a tune that is not starred it is simply this visit's choice.
            transposeBySetting: {},
            // Global, not per tune: how this player's instrument is written
            // relative to concert pitch. Score only; never affects the sound.
            instrumentShift: clampTranspose(store.userSettings.instrumentShift),
            settingTags: {},
            allTags: [],
            addTagMenus: {},
            tagInputValues: {},

            // Practice follow (services/practiceFollow.js): which setting is
            // being followed, the line to mark, and what the follower thinks.
            followSettingId: null,
            followStarting: false,
            followLine: null,
            followReadout: '',
            followHeld: false,
            followSnackbar: false,
            followSnackbarText: '',

            icons: {
                openInNew: mdiOpenInNew,
                star: mdiStar,
                starOutline: mdiStarOutline,
                tagPlus: mdiTagPlusOutline,
                set: mdiPlaylistMusic,
                setAdd: mdiPlaylistPlus,
                mapMarker: mdiMapMarker,
                close: mdiCloseCircle,
                plus: mdiPlus,
                minus: mdiMinus,
                pencil: mdiPencilOutline,
            },
        };
    },
    computed: {
        // The user's name for the tune: from the setting asked for, else from
        // any starred setting that has one.
        tuneCustomName() {
            const wanted = this.settingID && this.customNames[String(this.settingID)];
            if (wanted) return wanted;
            const any = this.settings.find(s => this.customNames[String(s.setting_id)]);
            return any ? this.customNames[String(any.setting_id)] : '';
        },
        // The setting the title's pencil renames. The name lives on a starred
        // setting, so: the one whose name is shown; else the one opened, if
        // starred; else any starred one; else the one opened (or the first),
        // which saving a name will star.
        renameTarget() {
            if (!this.settings.length) return null;
            const byID = id => this.settings.find(s => String(s.setting_id) === String(id));
            const named = (this.settingID && this.customNames[String(this.settingID)] && byID(this.settingID)) ||
                this.settings.find(s => this.customNames[String(s.setting_id)]);
            if (named) return named;
            const openedID = this.chordSettingID || this.settingID;
            const opened = openedID ? byID(openedID) : null;
            if (opened && this.favouritedSettings[opened.setting_id]) return opened;
            const starred = this.settings.find(s => this.favouritedSettings[s.setting_id]);
            return starred || opened || this.settings[0];
        },
        setMemberships() { return indexSetsBySetting(this.tuneSets); },
        instrumentItems() {
            return instrumentItems(this.instrumentShift);
        },
        // Which dataset this tune came from, as labelled by the worker. Falls
        // back to the ID range only for a tune with no label (an old favourite).
        dataset() {
            const selectedSetting = this.currentSettingForSource;
            return (selectedSetting && selectedSetting.dataset) || '';
        },
        ownDataset() {
            return datasetForTuneID(this.tuneID, this.dataset);
        },
        sourceName() {
            return sourceNameForTuneID(this.tuneID, this.dataset);
        },
        sourceUrl() {
            const selectedSetting = this.currentSettingForSource;
            return tuneSourceUrl({
                tuneID: this.tuneID,
                displayName: this.name || this.displayName,
                sourceUrl: selectedSetting ? selectedSetting.source_url : '',
                dataset: this.dataset,
            });
        },
        // The raw `source_url` off the index, not the derived link. Folkwiki
        // and norbeck tunes carry it, and it is the only way to reconstruct
        // their page URL — thesession tunes derive theirs from the tune ID, so
        // passing '' for them is correct rather than lossy.
        folkwikiSourceUrl() {
            const selectedSetting = this.currentSettingForSource;
            return (selectedSetting && selectedSetting.source_url) || '';
        },
        currentSettingForSource() {
            if (!this.settings || this.settings.length === 0) {
                return null;
            }

            const expandedIndex = this.expandedIndex[0];
            if (typeof expandedIndex === 'number' && this.settings[expandedIndex]) {
                return this.settings[expandedIndex];
            }

            return this.settings[0];
        },
    },
    watch: {
        // One setting open at a time: the row of controls at the bottom of the
        // screen belongs to it. What closes falls silent, as nothing would
        // show which setting is heard. A recording is the tune's, and goes on.
        expandedIndex(open, before) {
            if (open.length > 1) { this.expandedIndex = [open[open.length - 1]]; return; }
            (this.settings || []).forEach((setting, i) => {
                if (i === open[0]) return;
                const [display] = [].concat(this.$refs[`abcDisplay-${setting.setting_id}`] || []);
                if (display) display.stopPlaying();
                if (this.followSettingId === setting.setting_id) {
                    this._clearFollow();
                    practiceFollow.stop();
                }
            });
            clearTimeout(this._openedTimer);
            if (open.length && before.length) this._openedTimer = setTimeout(() => this._showOpened(open[0]), 350);
        },
    },
    created: async function () {
        this.loadTuneSets();
        eventBus.$on('tuneSetsChanged', this.loadTuneSets);

        if (this.tuneID === '') {
            return;
        }

        // Independent of the tune index: sightings are local, so this strip
        // renders even when the tune itself falls back to an offline copy.
        this._loadHeardAt();
        this._onSightingsChanged = () => this._loadHeardAt();
        eventBus.$on('sightingsChanged', this._onSightingsChanged);
        this._loadRecordings();
        eventBus.$on('liveSessionsChanged', this._loadRecordings);

        try {
            const loaded = await this._loadSettingsAndAliases();
            if (!loaded) {
                this.loadError = navigator.onLine
                    ? 'Could not load tune. Please go back and try again.'
                    : "This tune isn't saved for offline use. Open it once while online, or favourite it, to view it without a connection.";
                return;
            }
            this.settings = loaded.settings;
            let aliases = loaded.aliases;

            this.settings = this.settings.map((settingData) => {
                settingData.hasChords = hasChords(settingData.abc);
                return settingData;
            });

            let primaryAliasIndex = 0;

            if (typeof this.displayName !== 'undefined') {
                primaryAliasIndex = aliases.indexOf(this.displayName);
                if (primaryAliasIndex == -1) {
                    console.warn('Display name was not found in aliases!');
                    primaryAliasIndex = 0;
                }
            }

            this.displayableAliases = aliases.map((a) =>
                utils.parseDisplayableName(a)
            );
            this.name = this.displayableAliases.splice(primaryAliasIndex, 1)[0];

            // Load favourite state and tags for all settings, then decide which panel to open
            // Pre-declare per-setting menu/input keys so Vue 2 reactivity tracks them from the start.
            this.settings.forEach(s => {
                this.$set(this.addTagMenus, s.setting_id, false);
                this.$set(this.tagInputValues, s.setting_id, null);
            });

            [this.allTags] = await Promise.all([
                store.getAllTags(),
                ...this.settings.map(async s => {
                    const [v, tags] = await Promise.all([
                        store.isFavourite(s.setting_id),
                        store.getTagsForSetting(s.setting_id),
                    ]);
                    this.$set(this.favouritedSettings, s.setting_id, v);
                    this.$set(this.settingTags, s.setting_id, tags);
                    if (v) {
                        this.$set(this.transposeBySetting, s.setting_id,
                                  await store.getFavouriteTranspose(s.setting_id));
                    }
                }),
            ]);

            this.loadCustomNames();

            // Auto-pop open the matched setting:
            // 1. If a specific settingID was passed (e.g. from audio results or favourites list), use it
            // 2. Else if any setting is favourited, open the first favourited one
            // 3. Otherwise open the first setting
            if (this.settingID) {
                const requestedSettingID = String(this.settingID);
                for (const [i, setting] of this.settings.entries()) {
                    if (String(setting.setting_id) === requestedSettingID) {
                        this.expandedIndex = [i];
                        break;
                    }
                }
            } else {
                let favouritedIndex = this.settings.findIndex(s => this.favouritedSettings[s.setting_id]);
                this.expandedIndex = [favouritedIndex >= 0 ? favouritedIndex : 0];
            }
            this._preferChords();
            this.$nextTick(() => this._revealOpened());
        } catch (e) {
            console.error('Failed to load tune', e);
            this.loadError = 'Could not load tune. Please go back and try again.';
        }
    },
    mounted: function () {
        // If we rendered from the offline fallback (or failed outright) and the
        // index later becomes available — connectivity returns and the
        // background download finishes — upgrade the view in place rather than
        // leaving the user on a partial copy.
        this._onIndexStatus = (detail) => {
            if (this.offlineFallback) this._updateFallbackText();
            if (detail.status !== 'ready') return;
            if (!this.offlineFallback && !this.loadError) return;
            this._reloadFromIndex();
        };
        eventBus.$on('indexStatusChanged', this._onIndexStatus);

        this._onPracticePosition = () => this._updateFollow();
        eventBus.$on('practiceFollowPosition', this._onPracticePosition);
        // A follow ended elsewhere — another Tune view, or a refused microphone.
        this._onPracticeState = (state) => {
            if (!state.active && this.followSettingId !== null && !this.followStarting) this._clearFollow();
        };
        eventBus.$on('practiceFollowState', this._onPracticeState);
    },
    beforeDestroy: function () {
        clearTimeout(this._openedTimer);
        if (this._stopReveal) this._stopReveal();
        // Practising this tune ends with the page.
        if (this.followSettingId !== null) {
            this._clearFollow();
            practiceFollow.stop();
        }
        eventBus.$off('tuneSetsChanged', this.loadTuneSets);
        eventBus.$off('practiceFollowPosition', this._onPracticePosition);
        eventBus.$off('practiceFollowState', this._onPracticeState);
        eventBus.$off('indexStatusChanged', this._onIndexStatus);
        if (this._onSightingsChanged) eventBus.$off('sightingsChanged', this._onSightingsChanged);
        eventBus.$off('liveSessionsChanged', this._loadRecordings);
    },
    beforeRouteLeave: function (_to, _from, next) {
        eventBus.$emit('stopSynthPlayback');
        next();
    },
    methods: {
        async loadTuneSets() {
            try { this.tuneSets = await store.getTuneSets(); }
            catch (e) { eventBus.$emit('syncError', 'Could not read set membership on this device.'); }
        },
        setsForSetting(id) { return this.setMemberships[String(id)] || []; },
        // The exact setting on screen, so the dialog does not ask for a key.
        async loadCustomNames() {
            try {
                const favourites = await store.getFavourites();
                const names = {};
                for (const f of favourites) {
                    if (f.customName && f.result) names[String(f.result.settingID)] = f.customName;
                }
                this.customNames = names;
            } catch (e) { /* the database name stands */ }
        },
        openRename(settingData) {
            this.renameDialog = {
                open: true, settingID: settingData.setting_id, saving: false,
                value: this.customNames[String(settingData.setting_id)] || '',
                setting: settingData,
                willStar: !this.favouritedSettings[settingData.setting_id],
                settingLabel: `the ${settingData.dance} in ${String(settingData.mode || '').slice(0, 4)}`,
            };
        },
        async saveRename() {
            if (this.renameDialog.saving) return;
            this.renameDialog.saving = true;
            try {
                const value = String(this.renameDialog.value || '').trim();
                if (!this.favouritedSettings[this.renameDialog.settingID]) {
                    // Nothing to clear on a setting that is not starred, and
                    // a name needs the favourite to live on: star it first.
                    if (!value) { this.renameDialog.open = false; return; }
                    await this._star(this.renameDialog.setting);
                }
                await store.setFavouriteCustomName(this.renameDialog.settingID, value);
                this.renameDialog.open = false;
                await this.loadCustomNames();
            } finally {
                this.renameDialog.saving = false;
            }
        },
        addSettingToSession(settingData) {
            eventBus.$emit('showAddToSession', { tunes: [{
                tuneID: this.tuneID, settingID: settingData.setting_id,
                title: this.customNames[String(settingData.setting_id)] || this.displayName || this.name,
                aliases: [this.name, ...this.displayableAliases],
                dataset: settingData.dataset, setting: settingData,
            }] });
        },
        addSettingToSet(settingData) {
            const displayName = this.name || this.displayName;
            const entry = { setting_id: settingData.setting_id, setting: settingData, display_name: this.displayName || displayName };
            eventBus.$emit('showAddToSet', { tuneID: this.tuneID, title: displayName, entries: [entry] });
        },
        formatSessionDate,
        async toggleFollow(settingData) {
            if (this.followSettingId === settingData.setting_id) {
                this._clearFollow();
                await practiceFollow.stop();
                return;
            }
            // The synth would be heard by the microphone it is listening on.
            eventBus.$emit('stopSynthPlayback');
            this._clearFollow();
            this.followSettingId = settingData.setting_id;
            this.followStarting = true;
            this._follower = new ScoreFollower();
            try {
                await practiceFollow.start(settingData.setting_id);
            } catch (e) {
                if (this.followSettingId === settingData.setting_id) this._clearFollow();
                this.followSnackbarText = `Could not listen: ${(e && e.message) || 'the microphone could not be opened'}`;
                this.followSnackbar = true;
                return;
            } finally {
                this.followStarting = false;
            }
            if (this.followSettingId !== settingData.setting_id) return;
            // Stopped while the microphone was opening.
            if (practiceFollow.settingId !== settingData.setting_id) { this._clearFollow(); return; }
            // Re-projected every second between windows, as in the live view.
            this._followTimer = setInterval(() => this._updateFollow(), 1000);
            this._onFollowManualScroll = () => {
                this.followHeld = true;
                clearTimeout(this._followHoldTimer);
                this._followHoldTimer = setTimeout(() => { this.followHeld = false; }, FOLLOW_MANUAL_HOLD_MS);
            };
            window.addEventListener('touchstart', this._onFollowManualScroll, { passive: true });
            window.addEventListener('wheel', this._onFollowManualScroll, { passive: true });
        },
        _clearFollow() {
            clearInterval(this._followTimer);
            this._followTimer = null;
            clearTimeout(this._followHoldTimer);
            if (this._onFollowManualScroll) {
                window.removeEventListener('touchstart', this._onFollowManualScroll);
                window.removeEventListener('wheel', this._onFollowManualScroll);
                this._onFollowManualScroll = null;
            }
            this.followSettingId = null;
            this.followLine = null;
            this.followReadout = '';
            this.followHeld = false;
            this._follower = null;
        },
        _updateFollow() {
            if (this.followSettingId === null || !this._follower) return;
            const setting = this.settings.find(s => s.setting_id === this.followSettingId);
            const ref = this.$refs[`abcDisplay-${this.followSettingId}`];
            const display = Array.isArray(ref) ? ref[0] : ref;
            if (!setting || !display || typeof display.followTimeline !== 'function') {
                // Its panel is closed: nothing on screen to follow.
                this.followLine = null;
                this.followReadout = 'open the setting to follow it';
                return;
            }
            const { line, readout } = this._follower.update({
                position: practiceFollow.position,
                // What is played is what is shown: a transposed setting is
                // listened for in its new key.
                storedContour: transposeContour(setting.contour, this.transposeFor(setting)),
                timeline: display.followTimeline(),
                nowMs: Date.now(),
            });
            this.followLine = line;
            this.followReadout = readout;
        },
        // Saved sessions that recorded this tune and whose audio this device
        // holds (or Dropbox may). Same rule as the ▶ on a favourite.
        async _loadRecordings() {
            try {
                const [sessions, manifests] = await Promise.all([
                    store.getLiveSessions(),
                    listManifests(),
                ]);
                const local = new Map(manifests
                    .filter(m => m.segments && m.segments.length)
                    .map(m => [m.sessionId, m]));
                const cloud = dropboxState.enabled && dropboxState.connected;
                this._sessionsById = new Map(sessions.map(s => [s.id, s]));
                const index = indexRecordingsByTune(sessions, id => local.has(id) || cloud,
                                                    (id, tune) => !local.has(id) || hasSoundIn(local.get(id), tune));
                this.recordingEntries = index.get(String(this.tuneID)) || [];
                this._joinRecording();
            } catch (e) {
                this.recordingEntries = [];
            }
        },
        // The tune is heard from a recording already, started on another page:
        // the controls belong to that.
        _joinRecording() {
            const { sessionId, playback, detections } = playerHost;
            if (this.recordingEntry || !playback.playing) return;
            const heard = (detections || []).find(d => d.id === playback.detectionId);
            const entry = heard && String(heard.tuneId) === String(this.tuneID) &&
                this.recordingEntries.find(e => e.sessionId === sessionId);
            if (entry) this.openRecording({ ...entry, detectionId: heard.id });
        },
        playFromScore() {
            const player = sessionPlayer();
            if (player && player.playing) player.pause();
            this.recordingEntry = this.recordingLine = null;
        },
        chooseRecording(another) {
            if (this.recordingEntry && !another) return;
            if (this.recordingEntries.length > 1) this.recordingPicker = true;
            else this.openRecording(this.recordingEntries[0]);
        },
        // Does not play yet: that is the ▶ in the row.
        openRecording(entry) {
            this.recordingPicker = false;
            const player = sessionPlayer();
            if (this.recordingEntry && player && player.playing) player.pause();
            this.recordingLine = null;
            this.recordingEntry = entry;
            // It would listen to the recording.
            if (this.followSettingId !== null) {
                this._clearFollow();
                practiceFollow.stop();
            }
        },
        // Resolves true once it plays. Called straight from the tap.
        async playRecordingEntry(entry) {
            const session = this._sessionsById && this._sessionsById.get(entry.sessionId);
            if (!session) { this._recordingMessage('That session is no longer saved.'); return false; }

            // Same guards as the favourites list: never replace a workspace
            // holding an unsaved edit to another session.
            const workspace = store.state.sessionWorkspace;
            const sameSession = workspace && workspace.session && workspace.session.id === session.id;
            const blocked = workspace && workspace.pending && !sameSession;

            const playing = playSessionTuneLooped({
                sessionId: session.id,
                sessionName: entry.sessionName,
                detections: sessionDetections(session),
                detectionId: entry.detectionId,
            }, { onError: message => this._recordingMessage(message) });

            if (!blocked) {
                if (session.id === liveAnalysisService.sessionId) store.state.sessionWorkspace = null;
                else if (!sameSession) store.state.sessionWorkspace = { session: { ...session }, detections: null, pending: null };
            }
            const result = await playing;
            if (!result.ok) this._recordingMessage(result.error);
            return result.ok;
        },
        _recordingMessage(text) {
            this.recordingSnackbarText = text;
            this.recordingSnackbar = true;
        },
        async _loadHeardAt() {
            this.geoTaggingOn = !!store.userSettings.geoTagDetections;
            if (!this.geoTaggingOn) {
                this.heardAt = [];
                return;
            }
            const [sightings, places] = await Promise.all([
                store.getSightings(),
                store.getPlaces(),
            ]);
            this.heardAt = placesForTune(sightings, places, this.tuneID).map(entry => ({
                key: entry.place ? entry.place.id : 'unnamed',
                // null is the unnamed bucket, which removeTuneFromPlace targets
                // directly — not "no place selected".
                placeID: entry.place ? entry.place.id : null,
                label: entry.place ? entry.place.name : 'an unnamed place',
                count: entry.count,
                lastSeen: entry.lastSeen,
            }));
        },
        async removePlace(entry) {
            const removed = await store.removeTuneFromPlace(this.tuneID, entry.placeID);
            if (!removed.length) return;
            this.removedSightings = removed;
            const times = removed.length === 1 ? 'hearing' : 'hearings';
            this.placeSnackbarText = `Removed ${removed.length} ${times} at ${entry.label}.`;
            this.placeSnackbar = true;
            await this._loadHeardAt();
        },
        async undoRemovePlace() {
            if (!this.removedSightings.length) return;
            await store.restoreSightings(this.removedSightings);
            this.removedSightings = [];
            this.placeSnackbar = false;
            await this._loadHeardAt();
        },
        formatDate(millis) {
            if (!millis) return 'at an unknown time';
            return formatDate(millis);
        },
        openPlaces() {
            this.$router.push({ name: 'places' });
        },
        // Swap the opened version for a very similar one with chords, when the
        // user asked for that and did not pick this version themselves.
        _preferChords() {
            if (!this.fromSearch || !store.userSettings.preferChords) return;
            const opened = this.settings[this.expandedIndex[0]];
            if (!opened) return;
            // No version was matched (a name search): a starred one is the
            // user's own choice.
            if (!this.settingID && this.favouritedSettings[opened.setting_id]) return;
            const preferred = preferChordedVersion(this.settings, opened);
            if (preferred === opened) return;
            this.expandedIndex = [this.settings.indexOf(preferred)];
            this.chordSettingID = String(preferred.setting_id);
        },
        async _reloadFromIndex() {
            if (!this.tuneID || this._reloading) return;
            this._reloading = true;
            try {
                const [settings, aliases] = await Promise.all([
                    ffBackend.settingsFromTuneID(this.tuneID),
                    ffBackend.aliasesFromTuneID(this.tuneID),
                ]);
                if (!settings || !settings.length) return;
                this.settings = settings.map(s => ({ ...s, hasChords: hasChords(s.abc) }));
                if (aliases && aliases.length) {
                    const displayable = aliases.map(a => utils.parseDisplayableName(a));
                    let primary = this.displayName ? aliases.indexOf(this.displayName) : 0;
                    if (primary === -1) primary = 0;
                    this.displayableAliases = displayable;
                    this.name = this.displayableAliases.splice(primary, 1)[0];
                }
                this.offlineFallback = false;
                this.loadError = null;
            } catch (e) {
                console.warn('Could not upgrade tune view from index', e);
            } finally {
                this._reloading = false;
            }
        },
        // Load this tune's settings + aliases from the WASM index, or — if the
        // index is unavailable (offline before an offline copy was saved) —
        // from the self-contained copy stored in the user's favourites.
        async _loadSettingsAndAliases() {
            const status = await this._waitForIndex(TUNE_INDEX_WAIT_MS);

            if (status === 'ready') {
                try {
                    const [settings, aliases] = await Promise.all([
                        ffBackend.settingsFromTuneID(this.tuneID),
                        ffBackend.aliasesFromTuneID(this.tuneID),
                    ]);
                    if (settings && settings.length) {
                        return { settings, aliases };
                    }
                } catch (e) { console.warn('Using saved settings after an index lookup failed', e); }
            }

            const fallback = await this._settingsFromFavourites();
            if (fallback) {
                this.offlineFallback = true;
                this._updateFallbackText(fallback.settings);
                // The index may have become ready while the saved copy was
                // being read (the 20 s wait timed out on a slow cold start).
                // Its 'ready' event then landed before offlineFallback was
                // set and was ignored, leaving the banner up for good. Look
                // once more, after the view has rendered the saved copy.
                if (store.state.indexLoaded) {
                    this.$nextTick(() => this._reloadFromIndex());
                }
                return fallback;
            }
            return null;
        },
        // Say WHY the saved copy is shown. See js/fallbackReason.mjs.
        _updateFallbackText(settings = this.settings) {
            const first = (settings || []).find(s => s && s.dataset);
            const dataset = datasetForTuneID(this.tuneID, first ? first.dataset : '');
            const datasets = store.state.indexDatasets || {};
            const detail = store.state.indexStatusDetail || {};
            const reason = fallbackReason({
                dataset,
                label: datasetDisplayName(dataset),
                loaded: datasets.loaded || [],
                missing: datasets.missing || [],
                errors: datasets.errors || {},
                usable: !!store.state.indexLoaded,
                status: store.state.indexStatus || detail.status || '',
                offline: typeof navigator !== 'undefined' && navigator.onLine === false,
            });
            this.fallbackText = reason.text;
            console.info('Tune view showing the saved copy:', reason.kind, {
                tuneID: this.tuneID, dataset, status: store.state.indexStatus,
                loaded: datasets.loaded, missing: datasets.missing, errors: datasets.errors,
            });
        },
        // Resolve as soon as the index is usable or definitively unavailable.
        // ffBackend.indexReady() reads the worker's state machine, which always
        // reaches a terminal state, so the common offline case returns
        // immediately instead of burning a timeout per tune.
        _waitForIndex(timeoutMs) {
            let timer = null;
            const timeout = new Promise((resolve) => {
                timer = setTimeout(() => resolve('timeout'), timeoutMs);
            });
            return Promise.race([
                ffBackend.indexReady().then(ok => (ok ? 'ready' : 'error')),
                timeout,
            ]).finally(() => clearTimeout(timer));
        },
        // Reconstruct settings from saved favourites and sets, so set-only tunes
        // also remain fully viewable without their database.
        async _settingsFromFavourites() {
            let favourites;
            try {
                favourites = await store.getFavourites();
                // A set-only tune has its own durable score snapshot too.
                // Failure to read sets must not hide an available favourite.
                try {
                    const sets = await store.getTuneSets();
                    favourites = favourites.concat(sets.flatMap(set => set.entries.map(entry => ({ result: entry.result }))));
                } catch (e) { console.warn('Could not read set snapshots for offline fallback', e); }
            } catch (e) {
                console.warn('Could not read favourites for offline fallback', e);
                return null;
            }

            const tuneID = String(this.tuneID);
            const seen = new Set();
            const settings = [];
            const aliases = [];
            for (const fav of favourites) {
                const setting = fav.result && fav.result.setting;
                if (!setting || String(setting.tune_id) !== tuneID) continue;

                const settingID = String(fav.result.settingID ?? setting.setting_id);
                if (seen.has(settingID)) continue;
                seen.add(settingID);

                // Clone so we never mutate the cached favourite object.
                settings.push({
                    ...setting,
                    setting_id: fav.result.settingID ?? setting.setting_id,
                });

                if (fav.result.displayName && !aliases.includes(fav.result.displayName)) {
                    aliases.push(fav.result.displayName);
                }
            }

            if (settings.length === 0) return null;
            if (this.displayName && !aliases.includes(this.displayName)) {
                aliases.unshift(this.displayName);
            }
            return { settings, aliases };
        },
        descriptor: function (setting) {
            return utils.parseDisplayableDescription(setting);
        },
        abcGoFullScreen: function () {
            this.abcFullScreen = true;
        },
        abcExitFullScreen: function () {
            this.abcFullScreen = false;
        },
        // A taller one closing above moves the one just opened off the top.
        _showOpened(index) {
            const panel = this.$refs.expansionPanels && this.$refs.expansionPanels.$children[index];
            const hidden = panel ? this._coveredTop() - panel.$el.getBoundingClientRect().top : 0;
            if (hidden > 0) window.scrollBy(0, -hidden);
        },
        // What stays on top of the page: the app bar, and the session bar while
        // there is a session.
        _coveredTop() {
            return ['.v-app-bar', '.session-status-bar']
                .map(selector => document.querySelector(selector))
                .reduce((sum, el) => sum + (el ? el.offsetHeight : 0), 0);
        },
        // Opens the page with the version asked for at the top of the screen.
        // The first version is there already, under the tune's name.
        //
        // The names, places and scores above it arrive one by one and push it
        // down, so it is held in place for a moment, until the user touches
        // the page. Returning to the page restores its own scroll instead.
        _revealOpened() {
            const index = this.expandedIndex[0];
            if (!index || this._destroyed || navigation.wasReturnedTo()) return;
            const align = () => {
                const panel = this.$refs.expansionPanels && this.$refs.expansionPanels.$children[index];
                if (!panel) return;
                window.scrollTo(0, window.scrollY + panel.$el.getBoundingClientRect().top - this._coveredTop());
            };
            const touches = ['wheel', 'touchstart', 'mousedown', 'keydown'];
            const observer = new ResizeObserver(align);
            const timer = setTimeout(() => this._stopReveal(), REVEAL_HOLD_MS);
            this._stopReveal = () => {
                clearTimeout(timer);
                observer.disconnect();
                touches.forEach(t => window.removeEventListener(t, this._stopReveal));
                this._stopReveal = null;
            };
            touches.forEach(t => window.addEventListener(t, this._stopReveal, { passive: true }));
            observer.observe(this.$el);
            align();
        },
        toggleFavourite: function (settingData) {
            const sid = settingData.setting_id;
            if (this.favouritedSettings[sid]) {
                store.removeFavourite(sid);
                this.$set(this.favouritedSettings, sid, false);
                this.$set(this.settingTags, sid, []);
            } else {
                this._star(settingData);
            }
        },
        // Resolves once the favourite is stored, for a caller (the rename)
        // that must write to it next.
        _star(settingData) {
            const sid = settingData.setting_id;
            const pending = this.transposeFor(settingData);
            this.$set(this.favouritedSettings, sid, true);
            store.getTagsForSetting(sid).then(tags => this.$set(this.settingTags, sid, tags));
            return store.addFavourite({
                settingID: sid,
                setting: settingData,
                displayName: this.displayName,
            }).then(() => {
                // Keep a transposition chosen before starring.
                if (pending) store.setFavouriteTranspose(sid, pending);
            });
        },
        scoreAdjusted(settingData) {
            return this.transposeFor(settingData) !== 0 || this.instrumentShift !== 0;
        },
        setInstrumentShift(value) {
            this.instrumentShift = clampTranspose(value);
            store.userSettings.instrumentShift = this.instrumentShift;
            store.updateUserSettings(store.userSettings);
        },
        transposeFor(settingData) {
            return clampTranspose(this.transposeBySetting[settingData.setting_id]);
        },
        transposeLabel(settingData) {
            const n = this.transposeFor(settingData);
            return n > 0 ? `+${n}` : String(n);
        },
        changeTranspose(settingData, delta) {
            this.setTranspose(settingData, this.transposeFor(settingData) + delta);
        },
        setTranspose(settingData, semitones) {
            const sid = settingData.setting_id;
            const value = clampTranspose(semitones);
            this.$set(this.transposeBySetting, sid, value);
            if (this.favouritedSettings[sid]) store.setFavouriteTranspose(sid, value);
        },
        addableTagsFor(settingID) {
            const current = this.settingTags[settingID] || [];
            return this.allTags.filter(t => !current.includes(t));
        },
        async onTagSelected(settingID, val) {
            const tag = typeof val === 'string' ? val.trim() : '';
            if (tag && !(this.settingTags[settingID] || []).includes(tag)) {
                await store.addTagToFavourite(settingID, tag);
                if (!this.allTags.includes(tag)) this.allTags = [...this.allTags, tag].sort();
                const tags = await store.getTagsForSetting(settingID);
                this.$set(this.settingTags, settingID, tags);
            }
            this.$nextTick(() => {
                this.$set(this.tagInputValues, settingID, null);
                this.$set(this.addTagMenus, settingID, false);
            });
        },
        sourceClicked: function () {
            window.open(this.sourceUrl);
        },
        settingSourceName: function (settingData) {
            return sourceNameForTuneID(this.tuneID, settingData.dataset || '');
        },
        settingSourceUrl: function (settingData) {
            return settingSourceUrl({
                tuneID: this.tuneID,
                settingID: settingData.setting_id,
                displayName: this.name || this.displayName,
                sourceUrl: settingData.source_url,
                dataset: settingData.dataset || '',
            });
        },
        $openUrl: function (url) {
            window.open(url);
        },
    },
};
</script>

<style scoped>
/* The controls of the open score cover the bottom of the screen. */
.roomForControls {
    padding-bottom: calc(280px + var(--ff-mini-player, 0px));
}

.sourceSwitch {
    display: flex;
    align-items: center;
    max-width: 560px;
    margin: 0 auto;
    padding: 6px 8px 2px;
}

.sourceSwitch button {
    height: 40px;
    padding: 0 16px;
    border: 1px solid var(--ff-border, rgba(0, 0, 0, 0.2));
    font-weight: 500;
    touch-action: manipulation;
}

.sourceSwitch button:first-child { border-radius: 20px 0 0 20px; border-right: 0; }
.sourceSwitch button:nth-child(2) { border-radius: 0 20px 20px 0; }

.sourceSwitch [aria-pressed=true] {
    border-color: #00796b;
    background: #00796b;
    color: #fff;
}

.sourceSwitch .sourceName {
    flex: 1;
    min-width: 0;
    border: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    font-size: 14px;
    font-weight: 400;
    color: var(--ff-text-muted, rgba(0, 0, 0, 0.6));
}

.descriptor::first-letter {
    text-transform: uppercase;
    display: inline-block;
}

.abcFullScreen {
    z-index: 8;
}

h1 {
    font-size: x-large;
}

.sourceChip {
    font-style: italic;
}

.settingSourceChip {
    flex: 0 0 auto;
}

.headerLeft {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
}

.settingTagRow {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 4px;
}

.headerActions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    flex: 0 0 auto;
}

.settingStarIcon {
    cursor: pointer;
}

.akaSpan {
    font-size: smaller;
    font-style: italic;
}

/* Not tappable: an outline on a white ground, never the filled grey of the
   action chips. `outlined` already gives the border; this pins the ground and
   keeps the hover/press tint from suggesting it does something. */
.aliasChip.v-chip {
    background-color: var(--ff-surface, #fff) !important;
    border-color: var(--ff-border, rgba(0, 0, 0, 0.25)) !important;
    cursor: default;
}

.aliasChip.v-chip::before {
    display: none;
}

.heardAt {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
}

.heardAtLabel {
    font-size: 0.85rem;
    opacity: 0.7;
}

.heardAtCount {
    opacity: 0.65;
    font-size: 0.78rem;
}

.settingMeta {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    padding: 8px 0 4px;
    font-size: 0.85em;
    color: rgba(0, 0, 0, 0.6);
}

.transposeRow {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 0;
    font-size: 0.85em;
}

.transposeValue {
    min-width: 2.2em;
    text-align: center;
    font-variant-numeric: tabular-nums;
}

.settingMetaLabel {
    font-weight: 600;
    margin-right: 4px;
}
</style>
