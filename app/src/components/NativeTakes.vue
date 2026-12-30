<template>
    <v-card v-if="available" class="pa-5 my-3">
        <h2 class="text-h6 mb-2">
            Live recording tests on this device
        </h2>
        <p class="text--secondary">
            Adds a test recording to Past Sessions with its tune list and a stereo AAC copy of its audio.
            The original recording is kept until you delete it.
            <template v-if="totalBytes">The originals use {{ formatBytes(totalBytes) }}.</template>
        </p>
        <p v-if="loaded && !takes.length" class="mb-2">
            No finished test recordings.
        </p>
        <div v-for="take in takes" :key="take.id" class="d-flex flex-wrap align-center py-1" style="gap: 12px;">
            <div style="flex: 1 1 180px;">
                {{ formatDateTime(take.startedAt) }}
                <span class="text--secondary">· {{ formatSecondsAsDuration(take.seconds) }} · {{ formatBytes(take.bytes) }}</span>
            </div>
            <v-btn
                v-if="!take.imported || !take.hasAudio"
                small
                color="primary"
                :loading="busyId === take.id"
                :disabled="!!busyId"
                @click="add(take)"
            >
                {{ take.imported ? 'Add audio' : 'Add to Past Sessions' }}
            </v-btn>
            <v-btn v-if="take.imported" small text color="primary" @click="$emit('open', take.sessionId)">
                Open session
            </v-btn>
            <v-btn small text color="error" :disabled="!!busyId" @click="remove(take)">
                Delete original
            </v-btn>
        </div>
        <div v-for="take in unfinished" :key="take.id" class="d-flex flex-wrap align-center py-1" style="gap: 12px;">
            <div style="flex: 1 1 180px;">
                {{ formatDateTime(take.startedAt) }}
                <span class="text--secondary">· {{ formatBytes(take.bytes) }} · never finished, cannot be added</span>
            </div>
            <v-btn small text color="error" :disabled="!!busyId" @click="remove(take)">
                Delete
            </v-btn>
        </div>
        <v-alert v-if="error" type="error" dense text class="mt-3 mb-0">
            {{ error }}
        </v-alert>
    </v-card>
</template>

<script>
import {
    deletionQuestion, importNativeTake, listNativeTakes, nativeRecordingsAvailable, removeNativeTake,
} from '@/services/nativeRecordings.js';
import { formatBytes } from '@/services/sessionAudioStore.js';
import { formatDateTime } from '@/js/dateFormat.mjs';
import { formatSecondsAsDuration } from '@/js/sessionAnalysis.js';

// Only in the iOS app's debug build, where the recorder test exists.
export default {
    name: 'NativeTakes',
    data() {
        return { available: nativeRecordingsAvailable(), loaded: false, takes: [], unfinished: [], busyId: '', error: '' };
    },
    computed: {
        totalBytes() { return [...this.takes, ...this.unfinished].reduce((sum, take) => sum + take.bytes, 0); },
    },
    created() {
        if (this.available) this.refresh();
    },
    methods: {
        formatBytes,
        formatDateTime,
        formatSecondsAsDuration,
        async refresh() {
            try {
                const { takes, unfinished } = await listNativeTakes();
                this.takes = takes;
                this.unfinished = unfinished;
                this.loaded = true;
                return true;
            } catch (e) {
                this.error = `Could not list the recordings: ${(e && e.message) || e}`;
                return false;
            }
        },
        async remove({ id }) {
            if (this.busyId) return;
            this.busyId = id;
            this.error = '';
            // Its session may have been deleted since the list was made, and
            // the question has to be about what is true now.
            if (await this.refresh()) {
                const take = [...this.takes, ...this.unfinished].find(t => t.id === id);
                if (take && window.confirm(deletionQuestion(take))) {
                    try {
                        await removeNativeTake(take);
                    } catch (e) {
                        this.error = `Could not delete the recording: ${(e && e.message) || e}`;
                    }
                    await this.refresh();
                }
            }
            this.busyId = '';
        },
        async add(take) {
            if (this.busyId) return;
            this.busyId = take.id;
            this.error = '';
            try {
                const { audioError } = await importNativeTake(take);
                if (audioError) this.error = `The tune list was saved without its audio: ${audioError}`;
            } catch (e) {
                this.error = `Could not save the session: ${(e && e.message) || e}`;
            }
            await this.refresh();
            this.busyId = '';
        },
    },
};
</script>
