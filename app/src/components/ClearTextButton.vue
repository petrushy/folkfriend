<template>
    <!-- The cross for a text field's `append` slot, in place of `clearable`:
         that one shows only on hover or focus, and focuses the field, which
         opens a phone's keyboard. The events stop here because the field
         focuses itself on them. Render it while there is text. -->
    <v-btn
        icon
        small
        class="clear-text"
        aria-label="Clear the search text"
        @mousedown.stop.prevent
        @mouseup.stop
        @click.stop="$emit('clear')"
    >
        <v-icon small>
            {{ icon }}
        </v-icon>
    </v-btn>
</template>

<script>
import { mdiClose } from '@mdi/js';

export default {
    name: 'ClearTextButton',
    data: () => ({ icon: mdiClose }),
};
</script>
