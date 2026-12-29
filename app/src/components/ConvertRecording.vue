<template>
    <!-- Only for an imported recording in a format that has to be played whole. -->
    <div v-if="eligible || converting || note" class="mt-2">
        <template v-if="converting">
            <v-progress-linear :value="percent" :indeterminate="!conversion.total" height="6" rounded />
            <div class="d-flex align-center caption text--secondary mt-1" style="gap: 8px;">
                <span>
                    Converting to MP3<span v-if="conversion.total"> ({{ percent }}%)</span>.
                    This can take a few minutes; keep the app open.
                </span>
                <v-btn x-small text @click="cancel">Cancel</v-btn>
            </div>
        </template>
        <template v-else-if="eligible">
            <v-btn text small color="primary" :disabled="!!conversion.sessionId" @click="confirming = true">
                Convert to MP3…
            </v-btn>
            <p class="caption text--secondary mb-0">
                This recording is {{ formatName }}. As MP3 the live view can mark the line being played in
                long recordings, and other devices need not download all of it before it plays.
            </p>
        </template>
        <v-alert v-if="note" :type="failed ? 'error' : 'success'" dense text class="mt-2 mb-0">{{ note }}</v-alert>

        <v-dialog v-model="confirming" max-width="480">
            <v-card>
                <v-card-title class="text-h6">Convert to MP3?</v-card-title>
                <v-card-text>
                    <p>
                        The MP3 replaces the {{ formatName }} recording stored in FolkFriend, and its Dropbox
                        backup if you have one. This cannot be undone, and MP3 loses a little sound quality.
                    </p>
                    <p class="mb-0">
                        If you no longer have the original file, export it first with
                        <strong>Export audio</strong>. The tune list is not changed.
                    </p>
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
import { readManifest, canConvertToMp3, fileExtensionFor } from '@/services/sessionAudioStore.js';
import { conversion, convertRecording, cancelConversion } from '@/services/mp3Conversion.js';

export default {
    name: 'ConvertRecording',
    props: { sessionId: { type: String, default: null } },
    data() {
        return { conversion, manifest: null, confirming: false, note: '', failed: false };
    },
    computed: {
        eligible() { return canConvertToMp3(this.manifest); },
        converting() { return !!this.sessionId && this.conversion.sessionId === this.sessionId; },
        percent() {
            return this.conversion.total ? Math.round(100 * this.conversion.done / this.conversion.total) : 0;
        },
        formatName() {
            const extension = this.manifest ? fileExtensionFor(this.manifest.tracks[0].mimeType) : 'bin';
            return extension === 'bin' ? 'in another format' : extension.toUpperCase();
        },
    },
    watch: {
        sessionId() { this.note = ''; this.confirming = false; this.load(); },
        // Also when it was started before this page was opened.
        converting(now) { if (!now) this.load(); },
    },
    created() { this.load(); },
    methods: {
        async load() {
            const id = this.sessionId;
            this.manifest = null;
            const manifest = id ? await readManifest(id) : null;
            if (id === this.sessionId) this.manifest = manifest;
        },
        async convert() {
            const id = this.sessionId;
            this.confirming = false;
            this.note = '';
            let note = '';
            let failed = false;
            try {
                if (await convertRecording(id)) note = 'Converted to MP3.';
            } catch (e) {
                failed = true;
                note = `Not converted, and the recording is unchanged: ${(e && e.message) || e}`;
            }
            if (id !== this.sessionId) return;
            this.failed = failed;
            this.note = note;
            await this.load();
        },
        cancel() { cancelConversion(); },
    },
};
</script>
