<template>
    <span class="otherLibrariesButton">
        <v-chip
            small
            class="px-2"
            title="Find this tune in other tune databases, or under another name"
            @click.stop="show"
        >
            <v-icon
                small
                left
            >{{ icons.library }}</v-icon>
            Similar tunes
        </v-chip>

        <v-dialog
            v-model="open"
            max-width="520"
            scrollable
        >
            <v-card>
                <v-card-title class="otherTitle">Similar to {{ title }}</v-card-title>
                <v-card-subtitle
                    v-if="!loading && searched.length"
                    class="pb-1"
                >
                    {{ searchedText }}
                </v-card-subtitle>
                <v-card-text class="px-2">
                    <div
                        v-if="loading"
                        class="d-flex align-center pa-3"
                    >
                        <v-progress-circular
                            indeterminate
                            size="22"
                            width="2"
                            class="mr-3"
                        />
                        <span>Comparing melodies…</span>
                    </div>
                    <p
                        v-else-if="failed"
                        class="pa-3 mb-0"
                    >
                        The search did not work. Please close this and try again.
                    </p>
                    <p
                        v-else-if="!searched.length"
                        class="pa-3 mb-0"
                    >
                        No tune database is in use on this device.
                        You can turn them on in Settings.
                    </p>
                    <p
                        v-else-if="!matches.length"
                        class="pa-3 mb-0"
                    >
                        Nothing similar found.
                    </p>
                    <v-list
                        v-else
                        dense
                        class="py-0"
                    >
                        <v-list-item
                            v-for="match in matches"
                            :key="match.tuneID"
                            class="px-2 otherRow"
                            @click="openTune(match)"
                        >
                            <v-list-item-content>
                                <v-list-item-title class="otherName">{{ displayName(match.name) }}</v-list-item-title>
                                <v-list-item-subtitle class="otherDetail">
                                    <span v-if="match.dance">{{ match.dance }} in {{ String(match.mode || '').slice(0, 4) }} · </span>{{ describeMatch(match) }}
                                </v-list-item-subtitle>
                            </v-list-item-content>
                            <v-list-item-action class="otherSource ml-2">
                                <v-icon
                                    v-if="match.hasChords"
                                    small
                                    class="mr-2"
                                    title="Has chords"
                                >$vuetify.icons.tabChord</v-icon>
                                <span class="caption">{{ datasetName(match.dataset) }}</span>
                            </v-list-item-action>
                        </v-list-item>
                    </v-list>
                </v-card-text>
                <v-card-actions>
                    <v-btn
                        v-if="!loading"
                        text
                        small
                        :to="{ name: 'settings' }"
                    >
                        Tune databases
                    </v-btn>
                    <v-spacer />
                    <v-btn
                        text
                        @click="open = false"
                    >
                        Close
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </span>
</template>

<script>
// "Similar tunes": the tune on screen, as the other tune databases have it
// (another setting, one with chords, or just its name there), and under another
// name in its own. The rules are js/otherLibraries.mjs.
//
// Looked up when asked, not when the tune opens: it compares the melody with
// every tune in the databases.
import ffBackend from '@/services/backend.js';
import utils from '@/js/utils.js';
import { hasChords } from '@/js/chordVersion.mjs';
import { datasetDisplayName } from '@/js/source.mjs';
import { describeMatch } from '@/js/otherLibraries.mjs';
import { mdiBookSearchOutline } from '@mdi/js';

export default {
    name: 'OtherLibrariesButton',
    props: {
        title: { type: String, default: '' },
        names: { type: Array, default: () => [] },
        // The tune and setting on screen, and the database the tune is from.
        tuneID: { type: String, default: '' },
        contour: { type: String, default: '' },
        dataset: { type: String, default: '' },
    },
    data: () => ({
        open: false,
        loading: false,
        failed: false,
        searched: [],
        matches: [],
        // Stored manifests: an imported database carries its own name there.
        manifests: {},
        icons: { library: mdiBookSearchOutline },
    }),
    computed: {
        // Says what was looked for where, so that an empty list is not read as
        // "no database has it". The tune's own is held to a stricter rule.
        searchedText() {
            const others = this.searched.filter(id => id !== this.dataset).map(id => this.datasetName(id));
            const parts = [];
            if (others.length) parts.push(`Searched ${others.join(' and ')} by name and by melody, in any key.`);
            if (this.searched.includes(this.dataset)) {
                parts.push(`In ${this.datasetName(this.dataset)}, only other tunes with a very similar melody are listed.`);
            }
            return parts.join(' ');
        },
    },
    methods: {
        describeMatch,
        displayName(raw) {
            return raw ? utils.parseDisplayableName(String(raw)) : '';
        },
        datasetName(id) {
            return datasetDisplayName(id, this.manifests[id]);
        },
        async show() {
            // Asked again each time: another setting may be open, or another
            // database turned on. Only the latest question is answered.
            const generation = (this._generation || 0) + 1;
            this._generation = generation;
            this.open = true;
            this.loading = true;
            this.failed = false;
            this.searched = [];
            this.matches = [];
            try {
                const { searched, matches } = await ffBackend.otherLibraryMatches({
                    tuneID: this.tuneID,
                    dataset: this.dataset,
                    contour: this.contour || '',
                    names: this.names.filter(Boolean),
                });
                // Names only, so failing to read them must not hide the list.
                const inventory = searched.length
                    ? await ffBackend.getDatasetInventory(searched).catch(() => null)
                    : null;
                if (generation !== this._generation) return;
                this.manifests = (inventory && inventory.datasets) || {};
                this.searched = searched;
                this.matches = matches.map(({ abc, ...match }) => ({ ...match, hasChords: hasChords(abc) }));
            } catch (e) {
                console.error('Could not search the other libraries', e);
                if (generation !== this._generation) return;
                this.failed = true;
            }
            this.loading = false;
        },
        openTune(match) {
            this.open = false;
            this.$router.push({
                name: 'tune',
                query: { tuneID: match.tuneID, settingID: match.settingID, displayName: match.name },
            }).catch(() => {});
        },
    },
};
</script>

<style scoped>
.otherLibrariesButton {
    display: inline-block;
}

.otherTitle {
    word-break: normal;
}

.otherName {
    font-weight: 500;
}

/* The reason for the match is the last thing on the line: wrap, don't cut. */
.otherDetail,
.otherName {
    white-space: normal;
}

.otherSource {
    flex-direction: row;
    align-items: center;
}
</style>
