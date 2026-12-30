<template>
    <v-card v-if="available" class="pa-5 my-3">
        <h2 class="text-h6 mb-2">
            Live recording tests on this device
        </h2>
        <p class="text--secondary">
            Adds a test recording to Past Sessions with its tune list and a stereo AAC copy of its audio.
            The original recording is kept.
        </p>
        <p v-if="loaded && !takes.length" class="mb-2">
            No finished test recordings.
        </p>
        <div v-for="take in takes" :key="take.id" class="d-flex flex-wrap align-center py-1" style="gap: 12px;">
            <div style="flex: 1 1 180px;">
                {{ formatDateTime(take.startedAt) }}
                <span class="text--secondary">· {{ formatSecondsAsDuration(take.seconds) }}</span>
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
        </div>
        <p v-if="unfinished" class="caption text--secondary mt-2 mb-0">
            {{ unfinished }} {{ unfinished === 1 ? 'recording was' : 'recordings were' }} never finished and cannot be added.
        </p>
        <v-alert v-if="error" type="error" dense text class="mt-3 mb-0">
            {{ error }}
        </v-alert>
    </v-card>
</template>

<script>
import { importNativeTake, listNativeTakes, nativeRecordingsAvailable } from '@/services/nativeRecordings.js';
import { formatDateTime } from '@/js/dateFormat.mjs';
import { formatSecondsAsDuration } from '@/js/sessionAnalysis.js';

// Only in the iOS app's debug build, where the recorder test exists.
export default {
    name: 'NativeTakes',
    data() {
        return { available: nativeRecordingsAvailable(), loaded: false, takes: [], unfinished: 0, busyId: '', error: '' };
    },
    created() {
        if (this.available) this.refresh();
    },
    methods: {
        formatDateTime,
        formatSecondsAsDuration,
        async refresh() {
            try {
                const { takes, unfinished } = await listNativeTakes();
                this.takes = takes;
                this.unfinished = unfinished;
                this.loaded = true;
            } catch (e) {
                this.error = `Could not list the recordings: ${(e && e.message) || e}`;
            }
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
