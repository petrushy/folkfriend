<template>
    <!-- Persistent: a tap beside it must not count as having seen it. -->
    <v-dialog :value="visible" persistent no-click-animation max-width="440" content-class="introDialog">
        <v-card v-if="visible" class="intro" @keydown.esc.native="close">
            <v-window v-model="step">
                <v-window-item v-for="s in steps" :key="s.id">
                    <div class="introPicture" aria-hidden="true">
                        <div v-if="s.id === 'search'" class="introMic">
                            <v-icon size="52" class="introOnPrimary">{{ icons.microphone }}</v-icon>
                        </div>

                        <div v-else-if="s.id === 'live'" class="introSheet">
                            <div class="introBar">
                                <v-icon color="primary">{{ icons.menu }}</v-icon>
                                <v-spacer />
                                <span class="introRing"><v-icon color="primary">{{ icons.clef }}</v-icon></span>
                            </div>
                            <svg viewBox="0 0 240 84" class="introScore">
                                <rect x="2" y="44" width="236" height="38" rx="4" class="introPlayed" />
                                <g v-for="(line, l) in score" :key="l">
                                    <line v-for="n in 5" :key="n" x1="8" x2="232" :y1="line.y + n * 5" :y2="line.y + n * 5" class="introStave" />
                                    <g v-for="(note, i) in line.notes" :key="'n' + i">
                                        <ellipse :cx="22 + i * 18" :cy="line.y + note" rx="3.4" ry="2.6" />
                                        <line :x1="25 + i * 18" :x2="25 + i * 18" :y1="line.y + note" :y2="line.y + note - 14" class="introStem" />
                                    </g>
                                </g>
                            </svg>
                        </div>

                        <div v-else-if="s.id === 'playback'" class="introSheet">
                            <svg viewBox="0 0 240 40" class="introScore">
                                <line v-for="n in 5" :key="n" x1="8" x2="232" :y1="6 + n * 5" :y2="6 + n * 5" class="introStave" />
                                <g v-for="(note, i) in score[0].notes" :key="'n' + i" :class="{ introSounding: i === 4 }">
                                    <ellipse :cx="22 + i * 18" :cy="6 + note" rx="3.4" ry="2.6" />
                                    <line :x1="25 + i * 18" :x2="25 + i * 18" :y1="6 + note" :y2="note - 8" class="introStem" />
                                </g>
                            </svg>
                            <div class="introBar">
                                <span class="introRing"><v-icon color="primary">{{ icons.play }}</v-icon></span>
                                <span class="introSpeed"><span /></span>
                                <small>80%</small>
                            </div>
                        </div>

                        <div v-else-if="s.id === 'favourites'" class="introSheet">
                            <div v-for="(tune, i) in tunes" :key="tune.name" class="introRow">
                                <span class="introTune">{{ tune.name }}<small>{{ tune.type }}</small></span>
                                <v-icon :color="i < 2 ? 'amber darken-1' : 'grey'">{{ i < 2 ? icons.star : icons.starOutline }}</v-icon>
                            </div>
                        </div>

                        <div v-else-if="s.id === 'tags'" class="introSheet">
                            <div class="introChips">
                                <v-chip small color="primary">learning</v-chip>
                                <v-chip small outlined>fiddle night</v-chip>
                                <v-chip small outlined>waltzes</v-chip>
                            </div>
                            <div class="introRow">
                                <span class="introTune">{{ tunes[0].name }}<small>{{ tunes[0].type }}</small></span>
                                <span class="introRing"><v-icon color="grey darken-1">{{ icons.tagPlus }}</v-icon></span>
                                <v-icon color="amber darken-1">{{ icons.star }}</v-icon>
                            </div>
                            <div class="introChips"><v-chip x-small>learning</v-chip></div>
                        </div>

                        <div v-else-if="s.id === 'sessions'" class="introSheet">
                            <div v-for="(tune, i) in tunes" :key="tune.name" class="introRow">
                                <span class="introTime">{{ ['20:04', '20:09', '20:15'][i] }}</span>
                                <span class="introTune">{{ tune.name }}</span>
                            </div>
                        </div>

                        <div v-else-if="s.id === 'recordings'" class="introSheet">
                            <div class="introRow">
                                <span class="introTune">{{ tunes[1].name }}<small>Live view</small></span>
                                <span class="introRing"><v-icon color="red darken-2">{{ icons.record }}</v-icon></span>
                            </div>
                            <div class="introRow">
                                <span class="introTune">{{ tunes[1].name }}<small>Favourites</small></span>
                                <v-icon color="primary">{{ icons.play }}</v-icon>
                                <v-icon color="amber darken-1">{{ icons.star }}</v-icon>
                            </div>
                        </div>

                        <div v-else-if="s.id === 'sync'" class="introSheet">
                            <div class="introRow">
                                <v-icon color="primary">{{ icons.google }}</v-icon>
                                <span class="introTune">Favourites, sets, sessions</span>
                            </div>
                            <div class="introRow">
                                <v-icon color="primary">{{ icons.dropbox }}</v-icon>
                                <span class="introTune">Recordings</span>
                            </div>
                        </div>

                        <div v-else class="introSheet">
                            <div v-for="(name, i) in ['The Session', 'Folkwiki']" :key="name" class="introRow">
                                <v-icon :color="i ? 'grey' : 'primary'">{{ i ? icons.unchecked : icons.checked }}</v-icon>
                                <span class="introTune">{{ name }}</span>
                            </div>
                        </div>
                    </div>
                    <div class="introText">
                        <h2>{{ s.title }}</h2>
                        <p>{{ s.text }}</p>
                        <p v-if="s.id === 'databases'">You can open this introduction again from Settings.</p>
                    </div>
                </v-window-item>
            </v-window>

            <div class="introDots" role="img" :aria-label="`Step ${step + 1} of ${steps.length}`">
                <span v-for="(s, i) in steps" :key="s.id" :class="{ on: i === step }" />
            </div>
            <v-card-actions>
                <v-btn v-if="step === 0" text class="introSkip" @click="close">Skip</v-btn>
                <v-btn v-else text class="introBack" @click="step--">Back</v-btn>
                <v-spacer />
                <v-btn v-if="!last" text class="introSkip" :class="{ 'd-none': step === 0 }" @click="close">Skip</v-btn>
                <v-btn color="primary" depressed class="introNext" @click="next">{{ last ? 'Done' : 'Next' }}</v-btn>
            </v-card-actions>
        </v-card>
    </v-dialog>
</template>

<script>
import {
    mdiCheckboxBlankOutline, mdiCheckboxMarked, mdiDropbox, mdiGoogle, mdiMenu, mdiMicrophone, mdiMusicClefTreble,
    mdiPlay, mdiRecordCircleOutline, mdiStar, mdiStarOutline, mdiTagPlusOutline,
} from '@mdi/js';
import { INTRO_STEPS } from '@/js/intro.mjs';
import { closeIntro, introState } from '@/services/intro.js';

export default {
    name: 'IntroDialog',
    data: () => ({
        intro: introState,
        steps: INTRO_STEPS,
        step: 0,
        tunes: [
            { name: 'The Kesh', type: 'Jig' },
            { name: 'Cooley\'s', type: 'Reel' },
            { name: 'Gärdebylåten', type: 'Gånglåt' },
        ],
        // Note heights within each line of the drawn score.
        score: [
            { y: 6, notes: [20, 17, 15, 12, 15, 17, 20, 15, 10, 12, 15, 17] },
            { y: 48, notes: [12, 10, 7, 10, 12, 15, 12, 17, 15, 12, 17, 20] },
        ],
        icons: {
            checked: mdiCheckboxMarked,
            unchecked: mdiCheckboxBlankOutline,
            google: mdiGoogle,
            dropbox: mdiDropbox,
            menu: mdiMenu,
            microphone: mdiMicrophone,
            clef: mdiMusicClefTreble,
            play: mdiPlay,
            record: mdiRecordCircleOutline,
            star: mdiStar,
            starOutline: mdiStarOutline,
            tagPlus: mdiTagPlusOutline,
        },
    }),
    computed: {
        // By itself only on the Search page: someone who opens the app from a
        // link to a tune came for the tune, and gets it when they go to Search.
        visible() { return this.intro.open || (this.intro.due && this.$route.name === 'search'); },
        last() { return this.step === this.steps.length - 1; },
    },
    watch: {
        visible(shown) { if (shown) this.step = 0; },
    },
    methods: {
        next() { if (this.last) this.close(); else this.step++; },
        close() { closeIntro(); },
    },
};
</script>

<style scoped>
.introPicture {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 180px;
    padding: 16px 24px;
    background: var(--ff-surface2);
}

.introMic {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 112px;
    height: 112px;
    border-radius: 50%;
    background: var(--v-primary-base);
}

.introMic .introOnPrimary {
    color: #fff;
}

.introSheet {
    width: 100%;
    max-width: 300px;
    padding: 8px 12px;
    border: 1px solid var(--ff-border);
    border-radius: 8px;
    background: var(--ff-surface);
    color: var(--ff-text);
}

.introBar,
.introRow {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
}

.introRow + .introRow {
    border-top: 1px solid var(--ff-border);
}

.introTune {
    flex: 1;
    min-width: 0;
}

.introTune small {
    margin-left: 8px;
}

.introTune small,
.introTime {
    color: var(--ff-text-muted);
}

.introTime {
    font-variant-numeric: tabular-nums;
}

.introChips {
    display: flex;
    gap: 6px;
}

/* What the text asks the reader to tap. */
.introRing {
    display: inline-flex;
    padding: 4px;
    border-radius: 50%;
    box-shadow: 0 0 0 2px var(--v-secondary-base);
}

.introScore {
    display: block;
    width: 100%;
    fill: currentColor;
}

.introStave,
.introStem {
    stroke: currentColor;
    stroke-width: 0.7;
}

.introStave {
    opacity: 0.5;
}

.introSounding {
    fill: var(--v-secondary-base);
    stroke: var(--v-secondary-base);
}

.introSounding .introStem {
    stroke: inherit;
}

/* A speed slider, set below full speed. */
.introSpeed {
    flex: 1;
    height: 3px;
    border-radius: 2px;
    background: var(--ff-border);
}

.introSpeed span {
    display: block;
    position: relative;
    width: 40%;
    height: 100%;
    background: var(--v-primary-base);
}

.introSpeed span::after {
    content: '';
    position: absolute;
    right: -6px;
    top: -5px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: inherit;
}

.introPlayed {
    fill: var(--v-primary-base);
    opacity: 0.18;
}

.introText {
    /* The longest step's, so that the buttons stay put from step to step. */
    min-height: 244px;
    padding: 20px 24px 0;
}

@media (min-width: 400px) {
    .introText {
        min-height: 196px;
    }
}

.introText h2 {
    margin-bottom: 8px;
    font-size: 1.25rem;
    font-weight: 500;
}

.introText p {
    margin-bottom: 8px;
}

.introDots {
    display: flex;
    justify-content: center;
    gap: 8px;
    padding: 8px 0 4px;
}

.introDots span {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ff-border);
}

.introDots .on {
    background: var(--v-primary-base);
}
</style>
