<template>
    <!-- Converting an imported recording that has to be played whole. Twice on
         the session page: `suggest` under the player, only where it would turn
         line marking on; and always under Storage and backup. -->
    <div v-if="visible" :class="suggest ? 'mt-3' : 'mb-4'">
        <ConversionProgress v-if="converting && suggest" />
        <template v-else-if="offered && !converting">
            <p class="body-2 mb-1">
                <strong v-if="suggest">Follow the music line by line.</strong>
                <template v-if="elsewhere">
                    The live view can mark the line being played once this recording is converted to MP3.
                    Open this session on the device it was imported on to do that.
                </template>
                <template v-else-if="suggest">
                    Convert this recording to MP3 and the live view can mark the line being played.
                </template>
                <template v-else>
                    This recording is stored as {{ formatName }}. An MP3 starts playing sooner from Dropbox,
                    because other devices need not download all of it first.
                </template>
            </p>
            <v-btn
                v-if="!elsewhere"
                outlined
                small
                color="primary"
                :disabled="!!conversion.sessionId"
                @click="confirming = true"
            >
                Review conversion…
            </v-btn>
        </template>
        <v-alert v-if="note" :type="failed ? 'error' : 'success'" dense text class="mt-2 mb-0">{{ note }}</v-alert>

        <v-dialog v-model="confirming" max-width="480">
            <v-card v-if="manifest">
                <v-card-title class="text-h6">Convert recording to MP3?</v-card-title>
                <v-card-text>
                    <p class="mb-3">
                        Now: {{ formatName }}, {{ formatBytes(manifest.bytes) }}<br>
                        After: MP3, up to {{ formatBytes(largestBytes) }}
                    </p>
                    <ul class="mb-3">
                        <li v-if="gainsMarking">The live view can mark the line being played</li>
                        <li>Starts sooner when played from Dropbox</li>
                    </ul>
                    <p class="mb-0">
                        The recording stored in FolkFriend, and its Dropbox backup if you have one, are
                        replaced. This cannot be undone, and some sound quality is lost. The tune list is
                        not changed.
                    </p>
                    <p v-if="heavy" class="mt-3 mb-0">
                        Converting a recording this long needs a lot of memory and may not work on this
                        device. If it fails, the recording stays as it is.
                    </p>
                    <v-btn small outlined class="mt-4" @click="exportOriginal">Export original first</v-btn>
                </v-card-text>
                <v-card-actions>
                    <v-spacer />
                    <v-btn text @click="confirming = false">Cancel</v-btn>
                    <v-btn text color="primary" @click="convert">Convert</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>

<script>
import eventBus from '@/eventBus.js';
import ConversionProgress from '@/components/ConversionProgress.vue';
import {
    playbackReadManifest, canConvertToMp3, fileExtensionFor, formatBytes, playsWhole, MAX_IMPORT_AUDIO_BYTES,
} from '@/services/sessionAudioStore.js';
import { conversion, convertRecording, isHeavyHere } from '@/services/mp3Conversion.js';
import { sessionPlayer } from '@/services/sessionPlayerHost.js';
import { largestMp3Bytes } from '@/js/mp3Convert.mjs';
import { MAX_WHOLE_SECONDS } from '@/js/recordingPosition.mjs';

export default {
    name: 'ConvertRecording',
    components: { ConversionProgress },
    props: {
        sessionId: { type: String, default: null },
        suggest: { type: Boolean, default: false },
    },
    data() {
        return { conversion, manifest: null, confirming: false, note: '', failed: false };
    },
    computed: {
        // Another device's recording, played from Dropbox.
        elsewhere() { return !!this.manifest && !!this.manifest.cloudSchema; },
        gainsMarking() {
            return !!this.manifest && playsWhole(this.manifest.tracks[0]) &&
                this.manifest.totalSeconds > MAX_WHOLE_SECONDS;
        },
        offered() {
            return this.suggest ? this.gainsMarking : canConvertToMp3(this.manifest);
        },
        converting() { return !!this.sessionId && this.conversion.sessionId === this.sessionId; },
        // Progress is shown under the player, the outcome where it was started.
        visible() {
            return this.offered || !!this.note || (this.suggest && this.converting);
        },
        largestBytes() { return largestMp3Bytes(this.manifest.totalSeconds, MAX_IMPORT_AUDIO_BYTES); },
        heavy() { return isHeavyHere(this.manifest.totalSeconds); },
        formatName() {
            const extension = this.manifest ? fileExtensionFor(this.manifest.tracks[0].mimeType) : 'bin';
            return extension === 'bin' ? 'another format' : extension.toUpperCase();
        },
    },
    watch: {
        sessionId() { this.note = ''; this.confirming = false; this.load(); },
        // Also when it was started from elsewhere: the import form, or the
        // other copy of this component.
        converting(now) { if (!now) this.load(); },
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
        async convert() {
            const id = this.sessionId;
            this.confirming = false;
            this.note = '';
            let note = '';
            let failed = false;
            try {
                note = await convertRecording(id) ? 'Converted to MP3.' : 'Stopped. The recording is unchanged.';
            } catch (e) {
                failed = true;
                note = `Not converted, and the recording is unchanged: ${String((e && e.message) || e).replace(/\.$/, '')}.`;
            }
            if (id !== this.sessionId) return;
            this.failed = failed;
            this.note = note;
        },
        // The player's own export, straight from the tap: sharing a file needs
        // one. It reports there, so the dialog gets out of the way.
        exportOriginal() {
            this.confirming = false;
            const player = sessionPlayer();
            if (player && player.sessionId === this.sessionId && player.exportParts.length) {
                player.exportTrack(player.exportParts[0]);
            }
        },
    },
};
</script>
