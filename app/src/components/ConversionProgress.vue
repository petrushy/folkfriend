<template>
    <!-- The one conversion under way (services/mp3Conversion.js, shrinkRecording.js), wherever it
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
            <!-- Until the new audio takes the original's place, which takes a moment
                 and cannot be called back. -->
            <v-btn v-if="conversion.stage !== 'finishing'" x-small text :disabled="conversion.cancelled" @click="cancel">
                {{ conversion.cancelled ? 'Stopping…' : cancelLabel }}
            </v-btn>
        </div>
    </div>
</template>

<script>
import { conversion, cancelConversion } from '@/services/mp3Conversion.js';

const LABELS = {
    storing: 'Saving the recording…',
    preparing: 'Preparing the recording…',
    verifying: 'Checking the MP3…',
    saving: 'Saving the MP3…',
    finishing: 'Finishing…',
};
const SHRINK_LABELS = { ...LABELS, verifying: 'Checking the new recording…', saving: 'Saving the new recording…' };

export default {
    name: 'ConversionProgress',
    data: () => ({ conversion }),
    computed: {
        percent() {
            return this.conversion.total ? Math.round(100 * this.conversion.done / this.conversion.total) : 0;
        },
        // What is left if it is stopped now, not what was hoped for: whether an
        // import's original could be stored is known only once it has been.
        cancelLabel() {
            const { importing, kept } = this.conversion;
            if (!importing) return 'Cancel';
            if (kept === null) return 'Skip the conversion';
            return kept ? 'Stop, keep the original' : 'Stop, save without audio';
        },
        label() {
            const { stage, shrinking } = this.conversion;
            if (shrinking) {
                return SHRINK_LABELS[stage] || `Making the recording smaller (${this.percent}%). Keep the app open.`;
            }
            return LABELS[stage] ||
                `Converting to MP3 (${this.percent}%). This can take a few minutes; keep the app open.`;
        },
    },
    methods: {
        cancel: cancelConversion,
    },
};
</script>
