<template>
    <v-alert
        v-if="message"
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
// Says that the open microphone is delivering nothing, and which one it is, or
// that too much of its sound is lost to recognise tunes. micService decides
// when (silentInput, soundLost); this only shows it.
import micService from '@/services/mic.js';
import eventBus from '@/eventBus.js';
import { silentInputMessage } from '@/js/micInput.mjs';

export default {
    name: 'MicSilenceNotice',
    data: () => ({ silentInput: micService.silentInput, soundLost: micService.soundLost }),
    computed: {
        message() {
            if (this.silentInput) return silentInputMessage(this.silentInput);
            if (!this.soundLost) return '';
            return 'This device is too busy to hear everything: sound is being lost, ' +
                'so tunes are not looked up right now. Recording off and other apps closed can help.';
        },
    },
    created() {
        this._onSilence = value => { this.silentInput = value; };
        this._onSoundLost = value => { this.soundLost = value; };
        eventBus.$on('micSilence', this._onSilence);
        eventBus.$on('micSoundLost', this._onSoundLost);
    },
    beforeDestroy() {
        eventBus.$off('micSilence', this._onSilence);
        eventBus.$off('micSoundLost', this._onSoundLost);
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
