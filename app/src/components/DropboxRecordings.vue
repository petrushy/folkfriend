<template>
    <div class="dropboxRecordings mb-3">
        <h4 class="text-subtitle-2">Recordings in Dropbox</h4>
        <p class="caption text--secondary mb-1">
            Deleting a session keeps its copy in Dropbox. Delete copies you do not need here to free the space.
        </p>
        <v-btn small text :loading="loading" :disabled="!connected || !!deleting" @click="load">
            {{ recordings ? 'Refresh list' : 'Show recordings' }}
        </v-btn>
        <v-alert v-if="error" dense text type="warning" class="mt-2">{{ error }}</v-alert>
        <p v-if="message" class="caption mb-1" role="status">{{ message }}</p>
        <p v-if="recordings && !recordings.length" class="caption">There are no recordings in Dropbox.</p>
        <ul v-if="recordings && recordings.length" class="recordingList pl-0">
            <li v-for="item in recordings" :key="item.id" class="recordingRow py-2">
                <div class="recordingText">
                    <div>{{ title(item) }}</div>
                    <div class="caption text--secondary">{{ details(item) }}</div>
                </div>
                <v-btn
                    small
                    text
                    color="error"
                    :aria-label="`Delete ${title(item)} from Dropbox`"
                    :loading="deleting === item.id"
                    :disabled="!connected || !!deleting || isOpen(item)"
                    @click="remove(item)"
                >
                    Delete
                </v-btn>
            </li>
        </ul>
    </div>
</template>
<script>
import { listDropboxRecordings, deleteDropboxCopy, dropboxState } from '@/services/dropbox.js';
import { formatBytes } from '@/services/sessionAudioStore.js';
import sessionRecorder from '@/services/sessionRecorder.js';
import { formatDateTime } from '@/js/dateFormat.mjs';
export default {
    name: 'DropboxRecordings',
    data: () => ({ state: dropboxState, recordings: null, loading: false, deleting: '', error: '', message: '' }),
    computed: {
        connected() { return this.state.enabled && this.state.connected; },
    },
    watch: {
        // Another account has other recordings.
        connected() { this.recordings = null; this.message = ''; },
    },
    methods: {
        title(item) {
            return [item.startedAt ? formatDateTime(item.startedAt) : '', item.name].filter(Boolean).join(' · ') || 'Unnamed recording';
        },
        where(item) {
            if (!item.complete) return 'upload not finished';
            if (!item.inSessions) return 'not in your sessions on this device';
            return item.onDevice ? 'also on this device' : 'only in Dropbox';
        },
        details(item) { return `${formatBytes(item.bytes)} · ${this.where(item)}`; },
        isOpen(item) { return sessionRecorder.sessionId === item.id; },
        async load() {
            this.loading = true; this.error = ''; this.message = '';
            try { this.recordings = await listDropboxRecordings(); }
            catch (e) { this.error = `Could not list the recordings in Dropbox. ${e.code ? e.message : 'Check the connection.'}`; }
            finally { this.loading = false; }
        },
        question(item) {
            const rest = item.onDevice ? 'The audio on this device is kept, and is no longer backed up.'
                : 'This device has no other copy of the audio.' + (item.inSessions ? ' The tune list is kept.' : '');
            const unfinished = item.complete ? '' : ' Its upload was never finished, or is still going on from another device.';
            return `Delete this recording from Dropbox?\n\n${this.title(item)}, ${formatBytes(item.bytes)}\n\n${rest}${unfinished}`;
        },
        async remove(item) {
            if (this.deleting || !window.confirm(this.question(item))) return;
            this.deleting = item.id; this.error = ''; this.message = '';
            try {
                await deleteDropboxCopy(item.id, { incomplete: !item.complete });
                this.recordings = (this.recordings || []).filter(r => r.id !== item.id);
                this.message = `Deleted. ${formatBytes(item.bytes)} freed in Dropbox.`;
                this.$emit('deleted');
            } catch (e) { this.error = `Could not delete it. ${e.message}`; }
            finally { this.deleting = ''; }
        },
    },
};
</script>
<style scoped>
.recordingList { list-style: none; }
.recordingRow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-top: 1px solid var(--ff-border, rgba(128, 128, 128, 0.3));
}
.recordingText { min-width: 0; overflow-wrap: anywhere; }
</style>
