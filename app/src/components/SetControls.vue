<template>
    <div
        class="playControls setControls"
        :class="{ fullScreenControls: fullscreen }"
        :style="fullscreen ? null : { left: `${$vuetify.application.left}px` }"
    >
        <div
            v-if="recordings.length || recording"
            class="sourceSwitch"
        >
            <button
                :aria-pressed="String(!recording)"
                @click="$emit('source', null)"
            >
                Score
            </button>
            <button
                :aria-pressed="String(!!recording)"
                @click="recording || choose()"
            >
                Recording
            </button>
            <button
                v-if="recording"
                class="sourceName"
                :disabled="recordings.length < 2"
                @click="choose"
            >
                {{ recording.sessionName }}{{ recordings.length > 1 ? ' ▾' : '' }}
            </button>
        </div>
        <div
            v-if="loop && !panel"
            class="playPanel"
        >
            <div
                class="loopChoices"
                role="group"
                aria-label="What to loop"
            >
                <button
                    :aria-pressed="String(loop === 'set')"
                    @click="$emit('loop', 'set')"
                >
                    Whole set
                </button>
                <button
                    :aria-pressed="String(loop === 'tune')"
                    @click="$emit('loop', 'tune')"
                >
                    This tune
                </button>
            </div>
        </div>
        <div
            v-if="panel === 'speed'"
            class="playPanel"
        >
            <!-- Keyed: a speed the browser refuses puts the thumb back. -->
            <v-slider
                :key="speed.key"
                :value="speed.percent"
                :min="speed.min"
                :max="speed.max"
                step="5"
                label="Speed"
                aria-label="Speed"
                hide-details
                @input="$emit('speed', $event)"
                @change="$emit('sound-changed')"
            />
        </div>
        <div
            v-if="panel === 'sound'"
            class="playPanel"
        >
            <v-slider
                v-for="part in volumes"
                :key="part.id"
                :value="part.percent"
                :min="part.min || 0"
                :max="part.max || 100"
                step="5"
                :label="part.name"
                :aria-label="`${part.name} volume`"
                hide-details
                class="partSlider"
                @input="$emit('volume', part.id, $event)"
                @change="$emit('sound-changed')"
            >
                <template #append>
                    <span class="partVolume">{{ part.percent ? `${part.percent}%` : 'Off' }}</span>
                </template>
            </v-slider>
            <slot name="sound" />
        </div>
        <div
            v-if="status"
            class="setStatus"
            aria-live="polite"
        >
            <span>{{ status }}</span>
            <slot name="status" />
        </div>
        <div class="playButtons">
            <button
                :disabled="disabled"
                :aria-busy="String(preparing)"
                :aria-label="playing ? 'Pause set' : 'Play set'"
                @click="$emit('play')"
            >
                <v-icon>{{ playing ? icons.pause : icons.play }}</v-icon>
                {{ playing ? 'Pause' : 'Play' }}
            </button>
            <button
                title="Back to the start"
                :disabled="disabled"
                @click="$emit('restart')"
            >
                <v-icon>{{ icons.restart }}</v-icon>
                Restart
            </button>
            <button
                aria-label="Next tune"
                title="Next tune"
                :disabled="!canNext"
                @click="$emit('next')"
            >
                <v-icon>{{ icons.next }}</v-icon>
                Next
            </button>
            <button
                :aria-pressed="String(!!loop)"
                :title="loop ? 'Loop on' : 'Loop off'"
                @click="toggleLoop"
            >
                <v-icon>{{ icons.repeat }}</v-icon>
                Loop
            </button>
            <button
                :disabled="disabled"
                :aria-pressed="String(following)"
                :aria-busy="String(followStarting)"
                :title="followTitle"
                @click="$emit('follow')"
            >
                <v-icon>{{ icons.follow }}</v-icon>
                Follow
            </button>
            <button
                :aria-expanded="String(panel === 'speed')"
                @click="togglePanel('speed')"
            >
                <b>{{ speed.percent }}%</b>
                Speed
            </button>
            <button
                :aria-expanded="String(panel === 'sound')"
                :class="{ changed: soundAdjusted }"
                title="Volumes and more"
                @click="togglePanel('sound')"
            >
                <v-icon>{{ icons.volumes }}</v-icon>
                Sound
            </button>
            <button
                :title="fullscreen ? 'Leave full screen' : 'Full screen'"
                @click="$emit('fullscreen')"
            >
                <v-icon>{{ fullscreen ? icons.fullscreenExit : icons.fullscreen }}</v-icon>
                {{ fullscreen ? 'Exit' : 'Full' }}
            </button>
        </div>
        <v-dialog
            v-model="picker"
            max-width="400"
        >
            <v-card>
                <v-card-title class="text-h6">
                    Recording from…
                </v-card-title>
                <v-list>
                    <v-list-item
                        v-for="entry in recordings"
                        :key="entry.sessionId"
                        @click="pick(entry)"
                    >
                        <v-list-item-content>
                            <v-list-item-title>{{ entry.sessionName }}</v-list-item-title>
                            <v-list-item-subtitle>{{ formatSessionDate(entry.startedAt) }}</v-list-item-subtitle>
                        </v-list-item-content>
                    </v-list-item>
                </v-list>
                <v-card-actions>
                    <v-spacer />
                    <v-btn
                        text
                        @click="picker = false"
                    >
                        Cancel
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </div>
</template>
<script>
// The row of controls at the bottom of a set: the same as a tune's, and for its
// score and its recordings alike. It only shows and asks; SetScoreView plays.
import { mdiArrowCollapse, mdiArrowExpand, mdiCrosshairsGps, mdiPause, mdiPlay, mdiRepeat, mdiSkipNext, mdiSkipPrevious, mdiTuneVertical } from '@mdi/js';
import { formatSessionDate } from '@/js/tuneRecordings.mjs';

export default {
    name: 'SetControls',
    props: {
        // [{ sessionId, sessionName, startedAt }], and the one chosen, or null
        // for the score.
        recordings: { type: Array, default: () => [] },
        recording: { type: Object, default: null },
        playing: { type: Boolean, default: false },
        preparing: { type: Boolean, default: false },
        disabled: { type: Boolean, default: false },
        canNext: { type: Boolean, default: false },
        // 'set', 'tune' or ''.
        loop: { type: String, default: '' },
        following: { type: Boolean, default: false },
        followStarting: { type: Boolean, default: false },
        followTitle: { type: String, default: '' },
        speed: { type: Object, required: true },
        // [{ id, name, percent, min, max }]
        volumes: { type: Array, default: () => [] },
        soundAdjusted: { type: Boolean, default: false },
        status: { type: String, default: '' },
        fullscreen: { type: Boolean, default: false },
    },
    data: () => ({
        panel: null,
        picker: false,
        icons: {
            follow: mdiCrosshairsGps, fullscreen: mdiArrowExpand, fullscreenExit: mdiArrowCollapse, next: mdiSkipNext,
            pause: mdiPause, play: mdiPlay, repeat: mdiRepeat, restart: mdiSkipPrevious, volumes: mdiTuneVertical,
        },
    }),
    // At the top of the app, as a tune's are: fixed inside the page they were
    // not shown in every browser.
    mounted() {
        const app = document.querySelector('[data-app]');
        if (app) app.appendChild(this.$el);
    },
    beforeDestroy() { this.$el.remove(); },
    methods: {
        formatSessionDate,
        togglePanel(name) { this.panel = this.panel === name ? null : name; },
        toggleLoop() {
            // Behind another panel it is asked for, not switched off.
            if (this.loop && this.panel) { this.panel = null; return; }
            this.panel = null;
            this.$emit('loop', this.loop ? '' : 'set');
        },
        choose() {
            if (this.recordings.length > 1) this.picker = true;
            else if (this.recordings.length) this.pick(this.recordings[0]);
        },
        pick(entry) { this.picker = false; this.$emit('source', entry); },
    },
};
</script>
<style scoped src="@/styles/playControls.css"></style>
<style scoped>
.setControls {
    position: fixed;
    right: 0;
    bottom: var(--ff-mini-player, 0px);
    left: 0;
    z-index: 4;
    padding: 0 env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    background: var(--ff-surface, #fff);
    border-top: 1px solid var(--ff-border, rgba(0, 0, 0, 0.12));
}
.setControls.fullScreenControls { bottom: 0; z-index: 11; }
.playButtons { grid-template-columns: repeat(8, 1fr); }
.playButtons button:disabled { opacity: 0.35; }
.setStatus {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 8px;
    max-width: 560px;
    margin: 0 auto;
    padding: 6px 12px 0;
    font-size: 14px;
}
.sourceSwitch {
    display: flex;
    align-items: center;
    max-width: 560px;
    margin: 0 auto;
    padding: 6px 8px 2px;
}
.sourceSwitch button {
    height: 40px;
    padding: 0 16px;
    border: 1px solid var(--ff-border, rgba(0, 0, 0, 0.2));
    font-weight: 500;
}
.sourceSwitch button:first-child { border-radius: 20px 0 0 20px; border-right: 0; }
.sourceSwitch button:nth-child(2) { border-radius: 0 20px 20px 0; }
.sourceSwitch [aria-pressed=true] { background: var(--v-primary-base); color: var(--ff-bg, #fff); }
.sourceSwitch .sourceName {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    padding: 0 8px;
    border: 0;
    font-size: 14px;
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.partSlider ::v-deep .v-label { min-width: 5.5em; }
.partVolume { min-width: 3em; text-align: right; font-size: 0.85em; line-height: 24px; }
</style>
