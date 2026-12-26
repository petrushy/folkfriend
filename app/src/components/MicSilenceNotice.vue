<template>
    <v-alert
        v-if="silentInput"
        type="warning"
        dense
        text
        role="status"
        class="micSilenceNotice"
    >
        {{ message }}
    </v-alert>
</template>

<script>
// Says that the open microphone is delivering nothing, and which one it is.
// micService decides when (see silentInput there); this only shows it.
import micService from '@/services/mic.js';
import eventBus from '@/eventBus.js';
import { silentInputMessage } from '@/js/micInput.mjs';

export default {
    name: 'MicSilenceNotice',
    data: () => ({ silentInput: micService.silentInput }),
    computed: {
        message() { return silentInputMessage(this.silentInput); },
    },
    created() {
        this._onSilence = value => { this.silentInput = value; };
        eventBus.$on('micSilence', this._onSilence);
    },
    beforeDestroy() {
        eventBus.$off('micSilence', this._onSilence);
    },
};
</script>

<style scoped>
.micSilenceNotice {
    max-width: 480px;
    margin: 8px auto;
    text-align: left;
}
</style>
