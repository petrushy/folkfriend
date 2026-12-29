<template>
    <!-- The one conversion under way (services/mp3Conversion.js), wherever it
         was started. Shown by whoever knows it is about their recording. -->
    <div>
        <v-progress-linear
            :value="percent"
            :indeterminate="conversion.stage !== 'encoding' || !conversion.total"
            height="6"
            rounded
        />
        <div class="d-flex align-center caption text--secondary mt-1" style="gap: 8px;">
            <span>{{ label }}</span>
            <!-- Until the MP3 takes the original's place, which takes a moment
                 and cannot be called back. -->
            <v-btn v-if="conversion.stage !== 'finishing'" x-small text :disabled="cancelling" @click="cancel">
                {{ cancelling ? 'Stopping…' : cancelLabel }}
            </v-btn>
        </div>
    </div>
</template>

<script>
import { conversion, cancelConversion } from '@/services/mp3Conversion.js';

const LABELS = {
    preparing: 'Preparing the recording…',
    verifying: 'Checking the MP3…',
    saving: 'Saving the MP3…',
    finishing: 'Finishing…',
};

export default {
    name: 'ConversionProgress',
    props: { cancelLabel: { type: String, default: 'Cancel' } },
    data: () => ({ conversion, cancelling: false }),
    computed: {
        percent() {
            return this.conversion.total ? Math.round(100 * this.conversion.done / this.conversion.total) : 0;
        },
        label() {
            return LABELS[this.conversion.stage] ||
                `Converting to MP3 (${this.percent}%). This can take a few minutes; keep the app open.`;
        },
    },
    methods: {
        cancel() { this.cancelling = true; cancelConversion(); },
    },
};
</script>
