<template>
    <!-- Encoding a recording again at a lower bitrate. In the iOS app only. -->
    <div v-if="choices.length || shrinking || note" class="mb-4">
        <ConversionProgress v-if="shrinking" />
        <template v-else-if="choices.length">
            <p class="body-2 mb-1">
                This recording is {{ formatBytes(manifest.bytes) }} at about {{ nowKbps }} kbps.
            </p>
            <v-btn outlined small color="primary" :disabled="!!conversion.sessionId" @click="ask">
                Make smaller…
            </v-btn>
        </template>
        <v-alert v-if="note" :type="failed ? 'error' : 'success'" dense text class="mt-2 mb-0">{{ note }}</v-alert>

        <v-dialog v-model="confirming" max-width="480">
            <v-card v-if="manifest">
                <v-card-title class="text-h6">Make recording smaller?</v-card-title>
                <v-card-text>
                    <p class="mb-3">Now: about {{ nowKbps }} kbps, {{ formatBytes(manifest.bytes) }}</p>
                    <v-select v-model="kbps" :items="items" label="New bitrate" />
                    <p class="mb-0">
                        The recording stored in FolkFriend, and its Dropbox backup if you have one, are
                        replaced. This cannot be undone, and some sound quality is lost. The tune list and
                        the times are not changed. Keep the app open until it is done.
                    </p>
                </v-card-text>
                <v-card-actions>
                    <v-spacer />
                    <v-btn text @click="confirming = false">Cancel</v-btn>
                    <v-btn text color="primary" @click="shrink">Make smaller</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script>
import eventBus from '@/eventBus.js';
import ConversionProgress from '@/components/ConversionProgress.vue';
import { formatBytes, playbackReadManifest } from '@/services/sessionAudioStore.js';
import { conversion } from '@/services/mp3Conversion.js';
import { currentKbps, shrinkChoices, shrinkRecording, sizeAt } from '@/services/shrinkRecording.js';

const USUAL_KBPS = 128;

export default {
    name: 'ShrinkRecording',
    components: { ConversionProgress },
    props: { sessionId: { type: String, default: null } },
    data() {
        return { conversion, manifest: null, confirming: false, kbps: USUAL_KBPS, note: '', failed: false };
    },
    computed: {
        choices() { return this.manifest ? shrinkChoices(this.manifest) : []; },
        nowKbps() { return Math.round(currentKbps(this.manifest)); },
        items() {
            return this.choices.map(value => ({
                value, text: `${value} kbps — about ${formatBytes(sizeAt(this.manifest, value))}`,
            }));
        },
        shrinking() {
            return !!this.sessionId && this.conversion.shrinking && this.conversion.sessionId === this.sessionId;
        },
    },
    watch: {
        sessionId() { this.note = ''; this.confirming = false; this.load(); },
        shrinking(now) { if (!now) this.load(); },
    },
    created() {
        this._onReplaced = ({ sessionId }) => { if (sessionId === this.sessionId) this.load(); };
        eventBus.$on('sessionAudioReplaced', this._onReplaced);
        this.load();
    },
    beforeDestroy() { eventBus.$off('sessionAudioReplaced', this._onReplaced); },
    methods: {
        formatBytes,
        async load() {
            const id = this.sessionId;
            let manifest = null;
            try { manifest = id ? await playbackReadManifest(id) : null; } catch (e) { /* the player says so */ }
            if (id === this.sessionId) this.manifest = manifest || null;
        },
        ask() {
            this.note = '';
            this.kbps = this.choices.includes(USUAL_KBPS) ? USUAL_KBPS : this.choices[this.choices.length - 1];
            this.confirming = true;
        },
        async shrink() {
            const id = this.sessionId;
            const before = this.manifest.bytes;
            this.confirming = false;
            let note = 'Stopped. The recording is unchanged.';
            let failed = false;
            try {
                if (await shrinkRecording(id, this.kbps)) {
                    const now = await playbackReadManifest(id);
                    note = `Done: ${formatBytes(before)} is now ${formatBytes(now.bytes)}.`;
                }
            } catch (e) {
                failed = true;
                note = `Not done, and the recording is unchanged: ${String((e && e.message) || e).replace(/\.$/, '')}.`;
            }
            if (id !== this.sessionId) return;
            this.failed = failed;
            this.note = note;
        },
    },
};
</script>
