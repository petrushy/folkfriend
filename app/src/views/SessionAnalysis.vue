<template>
    <v-container class="viewContainerWrapper session-analysis">
        <h1 class="my-2">
            Sessions
        </h1>

        <!-- One row of actions, most used first. A session is one thing
             whether it starts with a plan or with capturing, so there is one
             way to make one: New session, which then asks which. Import is a
             different page, reached and left like one. Wraps on a phone. -->
        <div class="d-flex flex-wrap align-center mb-4 session-actions" style="gap: 8px;">
            <v-btn v-if="viewMode === 'file'" outlined color="primary" @click="viewMode = lastSessionView">
                <v-icon left small>{{ icons.back }}</v-icon>
                Back to sessions
            </v-btn>
            <template v-else>
                <v-btn :small="$vuetify.breakpoint.xsOnly" color="primary" depressed @click="openNewSession">
                    <v-icon left small>{{ icons.plus }}</v-icon>
                    New session
                </v-btn>
                <v-btn :small="$vuetify.breakpoint.xsOnly" outlined color="primary" @click="openSessionPicker">
                    <v-icon left small>{{ icons.open }}</v-icon>
                    Open a session
                </v-btn>
                <v-btn :small="$vuetify.breakpoint.xsOnly" outlined color="primary" @click="viewMode = 'file'">
                    <v-icon left small>{{ icons.import }}</v-icon>
                    Import recording
                </v-btn>
            </template>
        </div>

        <v-dialog v-model="newSession.open" max-width="480" :persistent="newSession.busy">
            <v-card>
                <v-card-title>New session</v-card-title>
                <v-card-text>
                    <v-text-field
                        v-model="newSession.name"
                        label="Name"
                        :placeholder="'e.g. Thursday at The Crown'"
                        maxlength="160"
                        autofocus
                        :disabled="newSession.busy"
                        hint="Optional if you start now — it is named by its date and place."
                        persistent-hint
                    />
                    <p class="caption text--secondary mt-4 mb-1">
                        <strong>Start capturing now</strong> logs every tune recognised from here on.
                        <strong>Plan first</strong> keeps it for later: build its plan, and start it when the music starts.
                    </p>
                    <p v-if="live.hasSession" class="caption warning--text mb-1">
                        Starting now closes {{ live.sessionName || 'the current session' }} first. It is saved in Past Sessions.
                    </p>
                    <p v-if="!indexLoaded" class="caption text--secondary mb-1">
                        Turn on Record audio to start now. Tune detection begins when the index is ready.
                    </p>
                    <!-- Chosen as the session is made: whether to keep its audio,
                         and (rarely) how finely to scan. -->
                    <v-switch
                        :input-value="recordAudio"
                        :disabled="!audioRecordingAvailable"
                        inset
                        dense
                        hide-details
                        class="mt-3 mb-1"
                        :label="recordAudioLabel"
                        @change="setRecordAudio"
                    />
                    <v-expansion-panels flat class="mt-2 analysis-settings">
                        <v-expansion-panel>
                            <v-expansion-panel-header class="px-0">Analysis settings (advanced)</v-expansion-panel-header>
                            <v-expansion-panel-content>
                                <div class="d-flex flex-wrap align-center" style="gap: 16px;">
                                    <v-switch
                                        v-model="customAnalysisSettings"
                                        inset
                                        hide-details
                                        class="mt-0 pt-0"
                                        label="Custom analysis settings"
                                    />
                                    <v-text-field
                                        v-model.number="analysisSettings.windowSeconds"
                                        :disabled="!customAnalysisSettings"
                                        type="number"
                                        min="3"
                                        step="1"
                                        dense
                                        hide-details
                                        label="Window (sec)"
                                        style="max-width: 150px;"
                                    />
                                    <v-text-field
                                        v-model.number="analysisSettings.stepSeconds"
                                        :disabled="!customAnalysisSettings"
                                        type="number"
                                        min="1"
                                        step="1"
                                        dense
                                        hide-details
                                        label="Step (sec)"
                                        style="max-width: 150px;"
                                    />
                                </div>

                                <p class="mt-2 mb-0 text--secondary">
                                    Leave this off for automatic defaults. Turn it on when you want finer or coarser scanning,
                                    including sparse non-continuous sampling.
                                </p>
                                <p class="mt-2 mb-0 text--secondary">
                                    A tune heard for less than {{ minPastDetectionSeconds }}s drops off the list once the next
                                    tune starts — brief mis-matches aren't kept.
                                </p>
                            </v-expansion-panel-content>
                        </v-expansion-panel>
                    </v-expansion-panels>
                    <v-alert v-if="newSession.error" type="error" dense text class="mt-2 mb-0">
                        {{ newSession.error }}
                    </v-alert>
                </v-card-text>
                <v-card-actions class="flex-wrap">
                    <v-btn text :disabled="newSession.busy" @click="newSession.open = false">Cancel</v-btn>
                    <v-spacer />
                    <v-btn
                        outlined
                        color="primary"
                        :disabled="newSession.busy || !newSession.name.trim()"
                        :title="newSession.name.trim() ? '' : 'A plan needs a name — it is all it has to go by until it starts'"
                        @click="createNewSession(false)"
                    >
                        Plan first
                    </v-btn>
                    <v-btn
                        color="primary"
                        depressed
                        :disabled="newSession.busy || !canStartLive"
                        :loading="newSession.busy"
                        @click="createNewSession(true)"
                    >
                        <v-icon left small>{{ icons.record }}</v-icon>
                        Start capturing now
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <v-dialog v-model="sessionPicker" max-width="640">
            <v-card class="pa-5">
                <h2 class="text-h6 mb-3">Open a session</h2>
                <v-autocomplete v-if="sessionPicker"
                                :items="pastSessions" item-value="id" :item-text="pickerLabel" :filter="filterSession"
                                label="Search by name, date or place" clearable autofocus
                                :loading="pickerLoading" :menu-props="{ maxHeight: 320 }"
                                no-data-text="No saved sessions" @change="selectSession"
                />
                <p class="caption text--secondary">Opening a saved session keeps current listening running.</p>
                <v-btn text @click="sessionPicker = false">Close</v-btn>
            </v-card>
        </v-dialog>

        <!-- The open session, right under the actions: which session this
             page is showing, what state it is in, and its controls. One
             strip for live, planned and past sessions alike, so "which
             session am I looking at" is never a question. Capture controls
             (Pause / Resume / Close / Start) belong to the session they act
             on and appear only on it. -->
        <v-card v-if="viewMode !== 'file'" class="pa-4 my-3 session-strip">
            <template v-if="activeSession">
                <div class="d-flex align-center" style="gap: 8px;">
                    <v-text-field
                        :value="activeSession.name || sessionLabel(activeSession)"
                        aria-label="Session name"
                        maxlength="160"
                        hide-details
                        dense
                        class="session-name mt-0 pt-0"
                        :disabled="workspaceBusy"
                        @change="renameSession"
                    />
                    <v-chip small :color="sessionStatus.color" text-color="white" class="capture-status flex-shrink-0">
                        <v-icon left small>{{ sessionStatus.icon }}</v-icon>
                        {{ sessionStatus.label }}
                    </v-chip>
                    <v-menu offset-y left>
                        <template #activator="{ on, attrs }">
                            <v-btn icon small aria-label="Session actions" v-bind="attrs" v-on="on">
                                <v-icon>{{ icons.more }}</v-icon>
                            </v-btn>
                        </template>
                        <v-list dense>
                            <v-list-item role="menuitem" :disabled="!activeDetections.length || workspaceBusy" @click="clearSessionTunes">
                                <v-list-item-title>Clear tune list</v-list-item-title>
                            </v-list-item>
                            <v-list-item role="menuitem" :disabled="workspaceBusy" @click="deleteSelectedSession">
                                <v-list-item-title class="error--text">Delete session</v-list-item-title>
                            </v-list-item>
                        </v-list>
                    </v-menu>
                    <!-- Two states only: a session open, or none (the list).
                         This leaves the first for the second. -->
                    <v-btn
                        icon
                        small
                        :aria-label="viewMode === 'live' ? 'Close this session (stops capturing)' : 'Close this session'"
                        :title="viewMode === 'live' ? 'Close this session (stops capturing; it is saved)' : 'Close this session'"
                        :disabled="workspaceBusy || live.starting"
                        :loading="closingSession"
                        @click="closeViewer"
                    >
                        <v-icon>{{ icons.close }}</v-icon>
                    </v-btn>
                </div>
                <p class="caption text--secondary mt-1 mb-2">
                    <template v-if="activeSession.planned">
                        Planned. It gets its date, time and place when you start capturing it.
                    </template>
                    <template v-else>
                        {{ formatSessionDate(activeSession.startedAt) }} · {{ formatSecondsAsDuration(activeListenedSeconds) }} captured
                        · {{ activeDetections.length }} {{ activeDetections.length === 1 ? 'tune' : 'tunes' }}
                    </template>
                </p>
                <div class="d-flex flex-wrap align-center" style="gap: 8px;">
                    <template v-if="viewMode === 'live'">
                        <v-btn v-if="live.capturing" color="secondary" @click="pauseLive">
                            <v-icon left small>{{ icons.pause }}</v-icon>
                            Pause
                        </v-btn>
                        <v-btn
                            v-else
                            color="primary"
                            :disabled="!live.canResume || (!indexLoaded && !recordAudio) || live.starting"
                            :loading="live.starting"
                            @click="resumeLive"
                        >
                            <v-icon left small>{{ icons.play }}</v-icon>
                            Resume
                        </v-btn>
                        <VolumeMeter v-if="live.capturing" :active="live.micHealthy" />
                    </template>
                    <v-btn
                        v-else-if="activeSession.planned && !live.hasSession"
                        color="primary"
                        :disabled="!canStartLive"
                        :loading="live.starting"
                        @click="startPlannedSession(activeSession)"
                    >
                        <v-icon left small>{{ icons.record }}</v-icon>
                        Start this session
                    </v-btn>
                    <!-- Closed is not final: an evening stopped too early, or
                         closed by mistake, carries on in the same record. -->
                    <v-btn
                        v-else-if="viewMode === 'history' && !live.hasSession && !activeSession.source"
                        color="primary"
                        :disabled="!canStartLive || !!pendingSessionPatch"
                        :loading="live.starting"
                        @click="continueStoredSession(activeSession)"
                    >
                        <v-icon left small>{{ icons.record }}</v-icon>
                        Continue this session
                    </v-btn>
                    <v-btn v-if="viewMode === 'history' && live.hasSession" text color="primary" @click="viewMode = 'live'">
                        Back to {{ live.sessionName || 'the current session' }}
                        <span class="ml-1 text--secondary">({{ live.capturing ? 'capturing' : 'paused' }})</span>
                    </v-btn>
                </div>
            </template>
            <template v-else>
                <!-- Cold start: most visits are to open a recent session, so
                     they are listed here rather than behind a picker. -->
                <p v-if="!recentSessions.length" class="text--secondary mb-0">
                    No sessions yet.
                </p>
                <template v-for="group in recentGroups">
                    <div :key="group.key + '-h'" class="text-subtitle-2 mt-2 mb-1">
                        {{ group.label }}
                    </div>
                    <v-list :key="group.key" dense class="recent-sessions py-0">
                        <v-list-item
                            v-for="s in group.sessions"
                            :key="s.id"
                            class="px-1"
                            @click="selectSession(s.id)"
                        >
                            <v-list-item-content>
                                <v-list-item-title>{{ sessionLabel(s) }}</v-list-item-title>
                                <v-list-item-subtitle>{{ recentSessionDetail(s) }}</v-list-item-subtitle>
                            </v-list-item-content>
                            <v-list-item-icon class="my-auto">
                                <v-icon small>{{ icons.chevronRight }}</v-icon>
                            </v-list-item-icon>
                        </v-list-item>
                    </v-list>
                </template>
                <p class="caption text--secondary mt-2 mb-0">
                    <strong>New session</strong> starts capturing now, or makes a plan for later.
                    <template v-if="pastSessions.length > recentSessions.length">
                        Older ones are under <strong>Open a session</strong>.
                    </template>
                </p>
            </template>
            <template v-if="activeSession && (viewMode === 'live' || activeSession.planned)">
                <v-switch
                    :input-value="recordAudio"
                    :disabled="!audioRecordingAvailable"
                    inset
                    dense
                    hide-details
                    class="mt-3 mb-0"
                    :label="recordAudioLabel"
                    @change="setRecordAudio"
                />
                <p v-if="!audioRecordingAvailable" class="caption text--secondary mt-1 mb-0">
                    This browser cannot record audio.
                </p>
            </template>
            <p v-if="!indexLoaded && activeSession" class="caption text--secondary mt-2 mb-0">
                Tune index: {{ indexStatusText }}
            </p>
        </v-card>

        <!-- Plan and Played: the two halves of a session, one tap apart. Kept
             mounted (v-show), so the recording player's slot survives a
             switch and playback is not interrupted. -->
        <v-tabs
            v-if="viewMode !== 'file' && activeSession"
            v-model="sessionTab"
            grow
            class="session-tabs mb-1"
        >
            <v-tab href="#plan">
                Plan<span v-if="planCounts.total" class="ml-1">({{ planCounts.done }}/{{ planCounts.total }})</span>
            </v-tab>
            <v-tab href="#played">
                Played<span class="ml-1">({{ activeDetections.length }})</span>
            </v-tab>
        </v-tabs>
        <SessionPlan
            v-if="viewMode !== 'file' && activeSession && activeSession.id"
            v-show="sessionTab === 'plan'"
            :key="activeSession.id"
            :session-id="activeSession.id"
            :played="activeDetections"
            @progress="planCounts = $event"
        />
        <v-alert v-if="workspaceError" type="error" dense text>
            {{ workspaceError }}
            <v-btn v-if="pendingSessionPatch" small text @click="retrySessionEdit">Retry save</v-btn>
        </v-alert>

        <!--
            The session's own status and controls live in SessionStatusBar,
            rendered by App.vue so they follow the user off this page. What
            stays here is the detail that only makes sense beside the tune
            list — the restore notice and the reduced-capability warning.
        -->
        <v-alert
            v-if="live.restoreError"
            type="warning"
            dense
            text
            class="my-3"
        >
            {{ live.restoreError }}
        </v-alert>

        <v-alert
            v-if="live.hasSession && !live.canResume"
            type="info"
            dense
            text
            class="my-3"
        >
            This session was restored after the app was reopened. Its tune list is complete and can be
            viewed and edited. Close it to start another capture.
        </v-alert>

        <v-alert v-if="live.micError && viewMode === 'live'" type="error" dense text>{{ live.micError }}</v-alert>

        <v-card v-if="viewMode === 'file'" class="pa-5 my-3">
            <h2 class="text-h6 mb-3">
                Import a recording
            </h2>
            <p class="mb-4">
                Drop a recording of a session to find the tunes in it. Once it is analysed you can save it
                to Past Sessions with its audio, so it plays back from the tune list and is backed up to
                Dropbox like a session recorded here. Add a Transcribe! <code>.xsc</code> file if you also
                want to export updated markers.
            </p>

            <div
                class="drop-zone mb-4"
                :class="{ 'drop-zone--active': dragActive }"
                @dragenter.prevent="dragActive = true"
                @dragover.prevent="dragActive = true"
                @dragleave.prevent="dragActive = false"
                @drop.prevent="handleDrop"
            >
                <p class="mb-2">
                    Drag and drop files here
                </p>
                <div class="d-flex flex-wrap" style="gap: 12px;">
                    <v-btn color="primary" @click="$refs.audioInput.click()">
                        Choose Audio
                    </v-btn>
                    <v-btn text color="primary" @click="$refs.xscInput.click()">
                        Choose .xsc
                    </v-btn>
                </div>
                <input
                    ref="audioInput"
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                    style="display:none"
                    @change="handleAudioInput"
                >
                <input
                    ref="xscInput"
                    type="file"
                    accept=".xsc,text/plain"
                    style="display:none"
                    @change="handleXscInput"
                >
            </div>

            <v-row>
                <v-col cols="12" md="6">
                    <div class="file-summary">
                        <div class="summary-label">
                            Audio
                        </div>
                        <div v-if="audioFile">
                            <strong>{{ audioFile.name }}</strong><br>
                            {{ formatFileSize(audioFile.size) }}
                        </div>
                        <div v-else class="text--secondary">
                            No audio file selected yet.
                        </div>
                    </div>
                </v-col>
                <v-col cols="12" md="6">
                    <div class="file-summary">
                        <div class="summary-label">
                            Transcribe! File
                        </div>
                        <div v-if="xscFile">
                            <strong>{{ xscFile.name }}</strong><br>
                            <span v-if="xscMetadata.linkedAudioFileName">
                                Links to: {{ xscMetadata.linkedAudioFileName }}
                            </span>
                            <span v-else class="text--secondary">
                                No linked audio filename found.
                            </span>
                        </div>
                        <div v-else class="text--secondary">
                            Optional.
                        </div>
                    </div>
                </v-col>
            </v-row>

            <v-alert
                v-if="fileWarning"
                type="warning"
                dense
                text
                class="mt-3 mb-0"
            >
                {{ fileWarning }}
            </v-alert>

            <v-alert
                type="info"
                dense
                text
                class="mt-3 mb-0"
            >
                This MVP decodes the uploaded audio inside the browser. Very large recordings can still be memory-heavy, especially compressed files such as big MP3 session captures.
            </v-alert>
        </v-card>

        <NativeTakes v-if="viewMode === 'file'" @open="openSavedSession" />

        <!-- Analysis settings for the next capture. Only before one starts:
             a session keeps the window it was captured with. -->
        <!-- File controls, entirely independent of the live session. -->
        <v-card v-if="viewMode === 'file'" class="pa-5 my-3">
            <div class="d-flex flex-wrap align-center" style="gap: 12px;">
                <v-btn
                    color="secondary"
                    :disabled="!canAnalyzeFile"
                    @click="runFileAnalysis"
                >
                    Analyze Recording
                </v-btn>
                <v-btn
                    v-if="isFileAnalyzing"
                    text
                    color="secondary"
                    @click="cancelFileAnalysis"
                >
                    Stop
                </v-btn>
                <div class="text--secondary">
                    Tune index: {{ indexStatusText }}
                </div>
            </div>

            <v-divider class="my-4" />

            <div class="d-flex flex-wrap align-center" style="gap: 16px;">
                <v-switch
                    v-model="customAnalysisSettings"
                    inset
                    hide-details
                    class="mt-0 pt-0"
                    label="Custom analysis settings"
                />
                <v-text-field
                    v-model.number="analysisSettings.windowSeconds"
                    :disabled="!customAnalysisSettings"
                    type="number"
                    min="3"
                    step="1"
                    dense
                    hide-details
                    label="Window (sec)"
                    style="max-width: 150px;"
                />
                <v-text-field
                    v-model.number="analysisSettings.stepSeconds"
                    :disabled="!customAnalysisSettings"
                    type="number"
                    min="1"
                    step="1"
                    dense
                    hide-details
                    label="Step (sec)"
                    style="max-width: 150px;"
                />
            </div>

            <div v-if="file.stage !== 'idle'" class="mt-4">
                <div class="mb-2">
                    <strong>{{ fileStageLabel }}</strong>
                    <span v-if="file.progress.total > 0">
                        &middot; {{ file.progress.current }}/{{ file.progress.total }}
                    </span>
                </div>
                <v-progress-linear
                    :indeterminate="file.stage === 'decoding'"
                    :value="fileProgressPercent"
                    rounded
                />
                <p v-if="fileProgressLabel" class="mt-2 mb-0 text--secondary">
                    {{ fileProgressLabel }}
                </p>
            </div>

            <v-alert
                v-if="file.error"
                type="error"
                dense
                text
                class="mt-4 mb-0"
            >
                {{ file.error }}
            </v-alert>
        </v-card>

        <!-- The session recording, when there IS one. Above the table because
             the timeline strip is what makes the list navigable.
             This used to appear for every session, recording or not — a
             full-height card of backup explanation and Delete buttons about
             audio that did not exist, which at phone width pushed the tune
             list off the first screen of every session ever saved. -->
        <v-card v-if="viewMode !== 'file' && hasSessionRecording" v-show="sessionTab === 'played'" class="pa-5 my-3">
            <h2 class="text-h6 mb-2">
                Session recording
            </h2>
            <!-- Transport and timeline FIRST. Backup is housekeeping; playing
                 the evening back is what the card is for. -->
            <!-- The player itself lives in App.vue so that playback survives
                 leaving this page (opening a tune's score is a route change).
                 This is where it is shown while the page is on screen; see
                 sessionPlayerHost.js. -->
            <div ref="playerSlot" />
            <ConvertRecording :session-id="audioSessionId" suggest />
            <v-expansion-panels v-model="storagePanel" flat class="mt-3">
                <v-expansion-panel>
                    <!-- Collapsed, but never silent: the backup state travels
                         in the header, so closing the panel cannot hide the
                         fact that a session is not backed up. -->
                    <v-expansion-panel-header class="px-0">
                        Storage and backup
                        <span class="text--secondary caption ml-2">{{ sessionBackupLabel }}</span>
                    </v-expansion-panel-header>
                    <v-expansion-panel-content>
                        <ConvertRecording :session-id="audioSessionId" />
                        <ShrinkRecording v-if="!isOpenSession(activeSession)" :session-id="audioSessionId" />
                        <DropboxBackup :session-id="audioSessionId" :active="isOpenSession(activeSession)" />
                    </v-expansion-panel-content>
                </v-expansion-panel>
            </v-expansion-panels>
        </v-card>

        <!-- Results. One table, but the two modes keep their own list. -->
        <v-card v-if="activeDetections.length" v-show="viewMode === 'file' || sessionTab === 'played'" class="pa-5 my-3">
            <div class="d-flex flex-wrap justify-space-between align-center" style="gap: 12px;">
                <div>
                    <h2 class="text-h6 mb-1">
                        Detected Tune Starts
                    </h2>
                    <p class="mb-0 text--secondary">
                        {{ activeDetections.length }} {{ activeDetections.length === 1 ? 'tune' : 'tunes' }}<span v-if="activeAcceptedWindows"> from {{ activeAcceptedWindows }} matched windows</span>.
                    </p>
                </div>
                <div class="d-flex flex-wrap" style="gap: 12px;">
                    <v-btn text color="primary" @click="downloadTuneList">
                        Download Tune List
                    </v-btn>
                    <v-btn
                        v-if="xscFile && viewMode === 'file'"
                        color="primary"
                        @click="downloadUpdatedXsc"
                    >
                        Export Updated .xsc
                    </v-btn>
                </div>
            </div>

            <!-- Making sets: tick tunes (or take a whole run below) and add
                 them to a set in played order. Same dialog, and the same
                 rules, as Favourites' "Add to set". -->
            <div class="d-flex flex-wrap align-center mt-3 setSelectBar" style="gap: 4px 8px;">
                <v-simple-checkbox
                    :value="allSelectableSelected"
                    :indeterminate="someSelected && !allSelectableSelected"
                    :disabled="!selectableRows.length"
                    aria-label="Select every tune for a set"
                    @input="toggleSelectAllRows"
                />
                <span class="caption text--secondary">
                    {{ allSelectableSelected ? 'Deselect all' : 'Select all' }}<template v-if="selectedRows.length"> ({{ selectedRows.length }})</template>
                </span>
                <v-btn
                    v-if="selectedRows.length"
                    small
                    text
                    color="primary"
                    title="Make a set from the selected tunes, in the order they were played"
                    @click="makeSetFromSelection"
                >
                    <v-icon small left>
                        {{ icons.addToSet }}
                    </v-icon>
                    Make set ({{ selectedRows.length }})
                </v-btn>
            </div>

            <v-simple-table class="mt-2 session-results">
                <template #default>
                    <thead>
                        <tr>
                            <th v-if="viewMode === 'file'" class="text-left">
                                Start
                            </th>
                            <th class="text-left">
                                Tune
                            </th>
                            <th class="text-left">
                                Type
                            </th>
                            <th class="text-left">
                                Duration
                            </th>
                            <th class="text-left">
                                Actions
                            </th>
                        </tr>
                    </thead>
                    <!-- One tbody per run, so that a set can be drawn as one block:
                         heading and tunes inside it, anything else outside. -->
                    <tbody
                        v-for="run in detectionRuns"
                        :key="'run-' + run.key"
                        class="run"
                        :class="{ 'run--set': run.rows.length > 1 }"
                    >
                        <!-- A run of tunes played back to back is a set the
                                 session already suggests (sessionSets.mjs). -->
                        <tr v-if="run.rows.length > 1" class="runHeader">
                            <td :colspan="viewMode === 'file' ? 5 : 4">
                                <div class="d-flex align-start">
                                    <v-simple-checkbox
                                        :value="runSelectionState(run) === 'all'"
                                        :indeterminate="runSelectionState(run) === 'some'"
                                        :disabled="!run.rows.some(canUseInSet)"
                                        :aria-label="'Select set ' + run.number + ' for a set'"
                                        class="mr-2"
                                        @input="toggleRunSelected(run)"
                                    />
                                    <!-- Its own box, so that what wraps stays
                                             beside the checkbox, not under it. -->
                                    <div class="runHeader__text">
                                        <!-- A run already saved as a set is shown
                                             with that set's name(s) alone. -->
                                        <template v-if="run.savedAs.length">
                                            <router-link
                                                v-for="set in run.savedAs"
                                                :key="set.id"
                                                class="runHeader__name"
                                                :title="'Open the set ' + set.name"
                                                :to="{ name: 'sets', query: { setID: set.id } }"
                                            >{{ set.name }}<v-icon
                                                small
                                                class="ml-1"
                                            >{{ icons.openInNew }}</v-icon></router-link>
                                        </template>
                                        <span v-else class="runHeader__title">Set {{ run.number }} · {{ run.rows.length }} tunes</span>
                                        <!-- Hidden once saved: saving again would
                                             only make a second copy of the set. -->
                                        <v-btn
                                            v-if="!run.savedAs.length"
                                            x-small
                                            text
                                            color="primary"
                                            :disabled="!run.rows.some(canUseInSet)"
                                            @click="makeSetFromRun(run)"
                                        >
                                            <v-icon x-small left>
                                                {{ icons.addToSet }}
                                            </v-icon>
                                            Save as set
                                        </v-btn>
                                        <template v-if="run.includes.length">
                                            <span class="caption text--secondary">Includes:</span>
                                            <router-link
                                                v-for="set in run.includes"
                                                :key="set.id"
                                                class="caption runHeader__included"
                                                :to="{ name: 'sets', query: { setID: set.id } }"
                                            >{{ set.name }}<v-icon
                                                small
                                                class="ml-1"
                                            >{{ icons.openInNew }}</v-icon></router-link>
                                        </template>
                                    </div>
                                    <v-btn
                                        v-if="run.rows.some(hasAudioFor)"
                                        icon
                                        small
                                        class="ml-auto"
                                        :aria-label="isPlayingRun(run) ? 'Pause the set' : 'Listen to this set in the recording'"
                                        :title="isPlayingRun(run) ? 'Pause the set' : 'Listen to this set in the recording'"
                                        :color="isCurrentRun(run) ? 'primary' : undefined"
                                        @click="playRun(run)"
                                    >
                                        <v-icon>{{ isPlayingRun(run) ? icons.pause : icons.play }}</v-icon>
                                    </v-btn>
                                </div>
                            </td>
                        </tr>
                        <tr
                            v-for="detection in run.rows"
                            :key="detection.id"
                        >
                            <td v-if="viewMode === 'file'" class="start-cell">
                                <v-text-field
                                    v-model="detection.editableTime"
                                    aria-label="Tune start time"
                                    dense
                                    hide-details
                                    solo
                                    :disabled="isFileAnalyzing"
                                />
                            </td>
                            <td class="tune-cell">
                                <div class="d-flex align-center">
                                    <v-simple-checkbox
                                        :value="isRowSelected(detection)"
                                        :disabled="!canUseInSet(detection)"
                                        :aria-label="'Select ' + (detection.selectedTitle || detection.title) + ' for a set'"
                                        :title="canUseInSet(detection) ? 'Select for a set' : 'No score for this tune yet: load the tune database or star a setting of it'"
                                        class="mr-1"
                                        @input="toggleRowSelected(detection)"
                                    />
                                    <v-select
                                        v-model="detection.selectedTuneKey"
                                        aria-label="Tune"
                                        class="tuneSelect"
                                        :items="detection.tuneOptions"
                                        item-text="text"
                                        item-value="value"
                                        dense
                                        hide-details
                                        solo
                                        :disabled="workspaceBusy || (viewMode === 'file' && isFileAnalyzing)"
                                        @change="onTuneChange(detection)"
                                    />
                                </div>
                                <!-- A near-twin the search rated almost as
                                         highly (closeRivalOf); one tap picks it,
                                         exactly as the dropdown would. -->
                                <button
                                    v-if="rivalOptionFor(detection)"
                                    class="rivalHint"
                                    :disabled="workspaceBusy || (viewMode === 'file' && isFileAnalyzing)"
                                    @click="takeRival(detection)"
                                >
                                    or: {{ rivalOptionFor(detection).title }}
                                </button>
                            </td>
                            <td class="type-cell">
                                <span v-if="tuneTypeFor(detection)" class="tuneType">{{ tuneTypeFor(detection) }}</span>
                            </td>
                            <td class="duration-cell">
                                {{ formatSecondsAsDuration(detection.endSeconds - detection.startSeconds) }}
                            </td>
                            <td>
                                <div class="d-flex align-center" style="gap: 8px;">
                                    <v-btn
                                        v-if="hasAudioFor(detection)"
                                        icon
                                        small
                                        :aria-label="isPlayingDetection(detection) ? 'Pause the recording' : 'Listen to this tune in the recording'"
                                        :color="isCurrentDetection(detection) ? 'primary' : undefined"
                                        @click="playDetection(detection)"
                                    >
                                        <v-icon small>
                                            {{ isPlayingDetection(detection) ? icons.pause : icons.play }}
                                        </v-icon>
                                    </v-btn>
                                    <v-btn icon small :aria-label="isTuneFavourited(detection) ? 'Remove favourite' : 'Add favourite'"
                                           @click="toggleFavourite(detection)">
                                        <v-icon small :color="isTuneFavourited(detection) ? 'amber darken-2' : 'grey'">
                                            {{ isTuneFavourited(detection) ? icons.star : icons.starOutline }}
                                        </v-icon>
                                    </v-btn>
                                    <v-btn
                                        icon
                                        small
                                        :to="tuneLinkForDetection(detection)"
                                        aria-label="Open tune"
                                    >
                                        <v-icon small>
                                            {{ icons.openInNew }}
                                        </v-icon>
                                    </v-btn>
                                    <v-btn
                                        icon
                                        small
                                        :disabled="workspaceBusy"
                                        aria-label="Remove from the tune list"
                                        title="Remove from the tune list"
                                        @click="removeDetection(detection.id)"
                                    >
                                        <v-icon small>
                                            {{ icons.close }}
                                        </v-icon>
                                    </v-btn>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </template>
            </v-simple-table>

            <v-alert
                v-if="file.exportError && viewMode === 'file'"
                type="error"
                dense
                text
                class="mt-4 mb-0"
            >
                {{ file.exportError }}
            </v-alert>
        </v-card>

        <v-card
            v-else-if="viewMode === 'file' && file.stage === 'done'"
            class="pa-5 my-3"
        >
            <h2 class="text-h6 mb-2">
                No tune starts detected
            </h2>
            <p class="mb-0">
                The recording was analyzed, but no window produced a stable enough match to keep. This can happen with noisy starts, low melody prominence, or thresholds that are still too strict for the material.
            </p>
        </v-card>

        <!-- An analysed file becomes a Past Session here. Below the tune list
             because the list is what is being saved: corrections made in it
             (a different tune chosen, a start time edited) are saved with it. -->
        <v-card v-if="canOfferImportSave" class="pa-5 my-3">
            <h2 class="text-h6 mb-2">
                Save to Past Sessions
            </h2>
            <template v-if="!importSave.savedSessionId">
                <p class="text--secondary">
                    Saves this tune list as a session, alongside the ones recorded live. Check the tune
                    list first — your corrections are saved with it, and it can be edited later too.
                </p>
                <div class="d-flex flex-wrap" style="gap: 16px;">
                    <v-text-field
                        v-model="importSave.name"
                        label="Session name"
                        maxlength="160"
                        hint="Leave empty to name it by date"
                        persistent-hint
                        :disabled="importSave.saving"
                        style="min-width: 240px; flex: 2 1 240px;"
                    />
                    <v-text-field
                        v-model="importSave.recordedAt"
                        label="Recorded"
                        type="datetime-local"
                        hint="Guessed from the file's date"
                        persistent-hint
                        :disabled="importSave.saving"
                        style="min-width: 200px; flex: 1 1 200px;"
                    />
                </div>
                <v-switch
                    v-model="importSave.keepAudio"
                    inset
                    dense
                    hide-details
                    class="mt-4"
                    :disabled="importSave.saving"
                    :label="`Keep the audio (${formatFileSize(audioFile.size)})`"
                />
                <p class="caption text--secondary mt-1">
                    Stored on this device so the session plays back from its tune list, and backed up to
                    Dropbox if backup is on. It records whoever was in the room, like a live recording.
                </p>
                <!-- Only where the choice matters: a long recording in a format
                     line marking cannot read. -->
                <v-radio-group
                    v-if="importOffersMp3"
                    :value="importFormat"
                    class="mt-0 mb-3"
                    hide-details
                    :disabled="importSave.saving"
                    label="Recording format"
                    @change="importSave.format = $event"
                >
                    <v-radio value="mp3">
                        <template #label>
                            <div>
                                MP3{{ importHeavy ? '' : ' (recommended)' }}, up to {{ formatFileSize(importMp3Bytes) }}
                                <div class="caption text--secondary">
                                    The live view can mark the line being played, and it starts sooner from Dropbox.
                                    Some sound quality is lost. Takes a few minutes.
                                    <template v-if="importHeavy">
                                        A recording this long needs a lot of memory to convert and may not
                                        work on this device; importing it on a computer is safer.
                                    </template>
                                </div>
                            </div>
                        </template>
                    </v-radio>
                    <v-radio value="original" :disabled="importOriginalTooLarge">
                        <template #label>
                            <div>
                                Original{{ importHeavy && !importOriginalTooLarge ? ' (recommended)' : '' }}, {{ formatFileSize(audioFile.size) }}
                                <div class="caption text--secondary">
                                    {{ importOriginalTooLarge ? 'Too large to keep in the app.'
                                        : 'Keeps the sound as it is. No line marking, unless you convert it later.' }}
                                </div>
                            </div>
                        </template>
                    </v-radio>
                    <p class="caption text--secondary mt-2 mb-0">Your own file is not changed.</p>
                </v-radio-group>
                <ConversionProgress
                    v-if="importSave.saving && conversion.importing"
                    class="mb-3"
                />
                <v-btn
                    color="primary"
                    :loading="importSave.saving"
                    :disabled="importSave.saving || !importRecordedAtValid"
                    @click="saveImportToSessions"
                >
                    Save to Past Sessions
                </v-btn>
            </template>
            <template v-else>
                <p class="mb-3">
                    Saved as <strong>{{ importSave.savedName }}</strong><span v-if="importSave.audioKept"> with its audio</span>.
                </p>
                <v-btn color="primary" @click="openImportedSession">
                    Open session
                </v-btn>
            </template>
            <v-alert v-if="importSave.audioNote" type="warning" dense text class="mt-4 mb-0">
                {{ importSave.audioNote }}
            </v-alert>
            <v-alert v-if="importSave.error" type="error" dense text class="mt-4 mb-0">
                {{ importSave.error }}
            </v-alert>
        </v-card>

        <v-card v-if="viewMode !== 'file' && activeSession && !activeDetections.length" v-show="sessionTab === 'played'" class="pa-5 my-3">
            <h2 class="text-h6">No tunes in this session yet</h2>
            <p class="mb-0 text--secondary">{{ viewMode === 'live' ? 'The session is saved. Recognised tunes will appear here while listening.' : 'The session is saved with an empty tune list.' }}</p>
        </v-card>
    </v-container>
</template>

<script>
import store from '@/services/store.js';
import eventBus from '@/eventBus.js';
import {
    mdiOpenInNew, mdiMicrophone, mdiClose, mdiPlaylistPlus, mdiMusicClefTreble, mdiStar, mdiStarOutline, mdiPlay, mdiPause,
    mdiRecordCircleOutline, mdiStop, mdiAlertCircleOutline, mdiCalendarPlus, mdiPlus, mdiFolderOpenOutline,
    mdiFileUploadOutline, mdiArrowLeft, mdiDotsVertical, mdiChevronRight,
} from '@mdi/js';
import ffBackend from '@/services/backend.js';
import liveAnalysisService from '@/services/liveAnalysis.js';
import fileSessionAnalysisService from '@/services/fileSessionAnalysis.js';
import VolumeMeter from '@/components/VolumeMeter.vue';
import DropboxBackup from '@/components/DropboxBackup.vue';
import ConvertRecording from '@/components/ConvertRecording.vue';
import ShrinkRecording from '@/components/ShrinkRecording.vue';
import ConversionProgress from '@/components/ConversionProgress.vue';
import SessionPlan from '@/components/SessionPlan.vue';
import NativeTakes from '@/components/NativeTakes.vue';
import { playerHost, sessionPlayer, showPlayerIn, parkPlayer } from '@/services/sessionPlayerHost.js';
import { backupStatus, sessionConflictMessage } from '@/services/dropbox.js';
import sessionRecorder from '@/services/sessionRecorder.js';
import {
    listManifests, playbackReadManifest, reclaimOrphans, importedMimeType, isSliceable,
    MAX_IMPORT_AUDIO_BYTES,
} from '@/services/sessionAudioStore.js';
import { openLiveView } from '@/services/liveView.js';
import { saveImportedSession } from '@/services/sessionImport.js';
import { largestMp3Bytes } from '@/js/mp3Convert.mjs';
import { conversion, isHeavyHere } from '@/services/mp3Conversion.js';
import { hasSound } from '@/js/mutedAudio.mjs';
import { groupIntoRuns, selectionKey, setNameFromSession } from '@/js/sessionSets.mjs';
import { setsPlayedInRun, setTuneIDs } from '@/js/setMembership.mjs';
import {
    defaultImportStart, fromDateTimeLocal, nameFromFileName, shouldImportAsMp3, toDateTimeLocal,
} from '@/js/sessionImport.mjs';
import {
    buildDetectionRow,
    buildTuneListText,
    buildUpdatedXsc,
    formatSecondsAsClock,
    formatSecondsAsDuration,
    parseClockTime,
    parseXscMetadata,
    MIN_PAST_DETECTION_SECONDS,
} from '@/js/sessionAnalysis.js';
import { formatDateTime, formatTime } from '@/js/dateFormat.mjs';
import { planTunes } from '@/js/sessionPlan.mjs';

const planTuneCount = plan => planTunes(plan).length;

const SESSION_ANALYSIS_STATE_VERSION = 3;

const emptyFileState = () => ({
    detections: [],
    stage: 'idle',
    error: '',
    exportError: '',
    summary: { acceptedWindows: 0, durationSeconds: 0, options: null },
    progress: { current: 0, total: 0, currentTimeSeconds: 0 },
});

// The "Save to Past Sessions" form for an analysed file. Per file: choosing
// another recording starts it again.
const emptyImportSave = () => ({
    name: '',
    recordedAt: '',
    keepAudio: true,
    format: '',   // '' until chosen: see importFormat
    saving: false,
    savedSessionId: null,
    savedName: '',
    audioKept: false,
    audioNote: '',
    error: '',
});

const emptyLiveState = () => ({
    detections: [],
    summary: { acceptedWindows: 0 },
    elapsedSeconds: 0,
    // A session exists (running or paused). Mirrors liveAnalysisService.sessionId.
    hasSession: false,
    sessionId: null,
    sessionName: '',
    startedAt: null,
    // The microphone is open and the loop is running.
    capturing: false,
    // A restored session with no stored analysis options can be read and
    // finished but not extended — see liveAnalysisService.canResume().
    canResume: true,
    micHealthy: true,
    micMessage: '',
    micError: '',
    restoreError: '',
    saveState: 'idle',
    saveError: null,
    starting: false,
    retryingMic: false,
    retryingSave: false,
});

export default {
    name: 'SessionAnalysisView',
    components: { VolumeMeter, DropboxBackup, ConvertRecording, ShrinkRecording, ConversionProgress, SessionPlan, NativeTakes },
    data() {
        return {
            dragActive: false,
            indexLoaded: store.state.indexLoaded,
            audioFile: null,
            xscFile: null,
            xscText: '',
            xscMetadata: {
                linkedAudioFileName: '',
            },
            fileWarning: '',
            customAnalysisSettings: false,
            analysisSettings: {
                windowSeconds: 10,
                stepSeconds: 5,
            },
            // Live microphone is the default: the overwhelmingly common use is
            // pointing the phone at a session that is happening now. Importing a
            // file is the deliberate, occasional case, and restoreSavedState()
            // below switches back to it when there are saved file results.
            viewMode: 'live', // 'file' | 'live' | 'history'
            lastSessionView: 'live',
            newSession: { open: false, name: '', busy: false, error: '' },
            sessionTab: 'played',
            planCounts: { done: 0, total: 0 },
            // The two analyses keep their own results, progress and errors.
            // They used to share one set of fields, so starting one wiped the
            // other's results and the "stage" of whichever ran last decided
            // what BOTH panels displayed.
            file: emptyFileState(),
            importSave: emptyImportSave(),
            conversion,
            live: emptyLiveState(),
            pastSessions: [],
            selectedSession: null,
            savedDetections: [],
            sessionPicker: false,
            pickerLoading: false,
            workspaceBusy: false,
            workspaceError: '',
            pendingSessionPatch: null,
            // settingIDs of favourited tunes, for the stars in Past Sessions.
            favouriteSettingIDs: [],
            // Tune ids with a starred setting: such a tune can go into a set
            // even with no index loaded, since the favourite carries its ABC.
            favouriteTuneIDs: [],
            // Rows ticked for a set, by selectionKey — which survives a live
            // re-cluster, where a row's id does not.
            selectedRowKeys: [],
            tuneSets: [],
            // tune id -> reel, jig, polska… as the source labels it, or '' once
            // asked for and not known. Shown on the rows, and splits the list
            // by type. Looked up, never stored with the session.
            tuneTypeLabels: {},
            icons: {
                plan: mdiCalendarPlus,
                more: mdiDotsVertical,
                chevronRight: mdiChevronRight,
                plus: mdiPlus,
                open: mdiFolderOpenOutline,
                import: mdiFileUploadOutline,
                back: mdiArrowLeft,
                close: mdiClose,
                addToSet: mdiPlaylistPlus,
                openInNew: mdiOpenInNew,
                microphone: mdiMicrophone,
                clef: mdiMusicClefTreble,
                star: mdiStar,
                starOutline: mdiStarOutline,
                play: mdiPlay,
                pause: mdiPause,
                record: mdiRecordCircleOutline,
                stop: mdiStop,
                alert: mdiAlertCircleOutline,
            },
            closingSession: false,
            // What the recording player reports: whether it is playing, and
            // which tune the playhead is in. Drives the per-row ▶/⏸.
            // Session ids known to have a recording, so the picker can mark
            // them and the player is only mounted when there is something to
            // play. Read from the audio manifests rather than from the session
            // records: a playable recording needs a local or Dropbox manifest,
            // not just a tune list synced from another device.
            audioSessionIDs: [],
            // Which expansion panel is open, i.e. undefined for none. Storage
            // is collapsed by default and opened only when something in it
            // needs a decision.
            storagePanel: undefined,
            // Which stretches of the active session's audio are on disk.
            // See _rangesFor() — a recording can have holes.
            audioRanges: [],
            // Where it was muted: audio is on disk there, but silent.
            audioMuted: [],
            // Whether this session's audio is being kept.
            //
            // Deliberately local state refreshed from _recordAudioState(), NOT
            // a computed over store.userSettings: that object is a plain object
            // assigned in the store's constructor, so a computed reading it has
            // no reactive dependency at all and Vue caches the first value for
            // the life of the component. The switch then showed a stale
            // position for ever — claiming to be recording while nothing was —
            // and only appeared to work if Settings had been opened first,
            // because Settings.vue puts the same object in its own data() and
            // Vue deep-observes it there.
            recordAudio: false,
        };
    },
    watch: {
        // A planned session opens on its plan; anything captured on what was
        // played. Decided per session, not on every update.
        'activeSession.id': {
            immediate: true,
            handler() {
                this.selectedRowKeys = [];
                const s = this.activeSession;
                // Starting a planned session keeps its id, so the tab does not
                // jump away from the plan the leader is reading.
                this.sessionTab = s && s.planned ? 'plan' : 'played';
                this.planCounts = { done: 0, total: 0 };
            },
        },
        // A `?session=` link followed while this page is already open (the
        // "Open" on the add-to-session notice): the view is not remounted.
        '$route.query.session'(id) {
            if (id && !this._destroyed) this.openSessionById(String(id));
        },
        // Switching tabs is navigation, not a lifecycle event. It never stops
        // the microphone and never touches either set of results — the live
        // session carries on exactly as it does when the user navigates to a
        // different route entirely.
        '$route.query.live'(value) {
            if (value === '1') this.viewMode = 'live';
        },
        // Which session is on screen decides which manifest answers "is this
        // moment on disk", so the coverage has to be recomputed when it
        // changes — otherwise opening a past session inherits the live one's
        // figure and offers ▶ on rows whose audio is not there.
        audioSessionId() { this.refreshAudioSessions(); this.storagePanel = undefined; },
        sessionNeedsReview(value) { if (value) this.storagePanel = 0; },
        detectedTuneIDs() { this.loadTuneTypes(); },
        // A ticked row that has gone (removed, merged into its neighbour by a
        // re-cluster) is dropped rather than resurfacing later.
        activeDetections(rows) {
            if (!this.selectedRowKeys.length) return;
            const present = new Set(rows.map(selectionKey));
            const kept = this.selectedRowKeys.filter(key => present.has(key));
            if (kept.length !== this.selectedRowKeys.length) this.selectedRowKeys = kept;
        },
        viewMode(newVal) {
            this.selectedRowKeys = [];
            if (newVal !== 'file') this.lastSessionView = newVal;
            if (newVal === 'history') this.refreshPastSessions();
        },
    },
    computed: {
        minPastDetectionSeconds() {
            return MIN_PAST_DETECTION_SECONDS;
        },
        activeDetections() {
            if (this.viewMode === 'history') return this.savedDetections;
            return this.viewMode === 'file' ? this.file.detections : this.live.detections;
        },
        // As one string, so that the watcher fires when a tune is new or
        // corrected and not on every live update.
        detectedTuneIDs() {
            return [...new Set(this.activeDetections.map(r => r.selectedTuneId || r.tuneId).filter(Boolean))].join(',');
        },
        // The list split into the sets it was played in. Runs of one tune
        // get no header and no number.
        detectionRuns() {
            const rows = this.activeDetections;
            const windowSeconds = this.viewMode === 'history' ? 10 : (Number(this.analysisSettings.windowSeconds) || 10);
            let number = 0;
            return groupIntoRuns(rows, {
                windowSeconds,
                typeOf: r => this.tuneTypeLabels[r.selectedTuneId || r.tuneId],
                savedSets: this.tuneSets.map(setTuneIDs).filter(Boolean),
            }).map(run => {
                const runRows = rows.slice(run.start, run.end + 1);
                const played = setsPlayedInRun(this.tuneSets, runRows.map(r => r.selectedTuneId || r.tuneId));
                // A run that IS a saved set is called by its name; one that
                // holds a saved set and more keeps its number and says so.
                const savedAs = played.filter(set => set.exact);
                const includes = played.filter(set => !set.exact);
                // Only unnamed runs are numbered, so the numbers have no gaps.
                return { key: selectionKey(runRows[0]), rows: runRows, savedAs, includes,
                         number: runRows.length > 1 && !savedAs.length ? ++number : null };
            });
        },
        selectableRows() { return this.activeDetections.filter(this.canUseInSet); },
        selectedRows() {
            const keys = new Set(this.selectedRowKeys);
            return this.activeDetections.filter(row => keys.has(selectionKey(row)));
        },
        someSelected() { return this.selectedRows.length > 0; },
        allSelectableSelected() {
            const keys = new Set(this.selectedRowKeys);
            return this.selectableRows.length > 0 && this.selectableRows.every(row => keys.has(selectionKey(row)));
        },
        activeSession() {
            if (this.viewMode === 'history') return this.selectedSession;
            if (!this.live.hasSession) return null;
            return {
                id: this.live.sessionId, name: this.live.sessionName,
                startedAt: this.live.startedAt, listenedSeconds: this.live.elapsedSeconds,
            };
        },
        // Planned sessions the capture card offers to start: the one open on
        // screen, else the two planned most recently. A plan has no date of
        // its own (it gets one when started), so recency is all there is.
        // The cold-start list: the most recent ten, planned ones included
        // (a plan made this afternoon is what tonight opens).
        recentSessions() {
            return this.pastSessions.slice()
                .sort((x, y) => (y.lastActiveAt || y.startedAt || 0) - (x.lastActiveAt || x.startedAt || 0))
                .slice(0, 10);
        },
        // The same list split for reading: plans still to come, then what was
        // played. Empty groups are left out.
        recentGroups() {
            const planned = this.recentSessions.filter(x => x.planned);
            const past = this.recentSessions.filter(x => !x.planned);
            return [
                { key: 'planned', label: 'Planned', sessions: planned },
                { key: 'past', label: 'Past', sessions: past },
            ].filter(g => g.sessions.length);
        },
        plannedToStart() {
            if (this.live.hasSession) return [];
            if (this.viewMode === 'history') {
                return this.selectedSession && this.selectedSession.planned ? [this.selectedSession] : [];
            }
            return this.pastSessions.filter(p => p.planned)
                .sort((a, b) => b.startedAt - a.startedAt).slice(0, 2);
        },
        activeListenedSeconds() {
            return this.activeSession ? this.listenedSeconds(this.activeSession) : 0;
        },
        audioRecordingAvailable() {
            return sessionRecorder.available;
        },
        // Deliberately neutral, and never "Recording…".
        //
        // A session merely existing is not recording: it can be paused, its
        // storage can have run out, its encoder can have failed. This is a
        // CONTROL, and what is actually happening is reported in one place —
        // the session bar's REC/MUTED chip, which is on every route. Two places
        // claiming it is how they come to disagree.
        recordAudioLabel() {
            return this.audioRecordingAvailable
                ? 'Record this session\'s audio'
                : 'Record this session\'s audio (unavailable)';
        },
        // The player resolves local audio first, then the connected Dropbox copy.
        // What the shared player reports, for the ▶/⏸ on each row.
        playback() {
            return playerHost.playback;
        },
        audioSessionId() {
            const session = this.activeSession;
            if (!session || !session.id) return '';
            return session.id;
        },
        // Whether there is audio for this session, or audio on its way.
        //
        // audioSessionIDs covers both: refreshAudioSessions() falls back to the
        // cloud manifest for a session whose local copy has gone. The recording
        // switch is the second half — a session recording right now has nothing
        // on disk for its first three minutes, and a card that appeared part
        // way through would be its own kind of surprise.
        hasSessionRecording() {
            if (!this.audioSessionId) return false;
            if (this.audioSessionIDs.includes(this.audioSessionId)) return true;
            return this.viewMode === 'live' && this.recordAudio && this.isOpenSession(this.activeSession);
        },
        sessionBackupLabel() {
            return this.audioSessionId ? backupStatus(this.audioSessionId) : '';
        },
        // A conflict is the one backup state that is waiting on the user, so
        // it is also the one that may open the panel by itself. Everything
        // else retries on its own and says so in the header.
        sessionNeedsReview() {
            return this.audioSessionId ? !!sessionConflictMessage(this.audioSessionId) : false;
        },
        activeAcceptedWindows() {
            if (this.viewMode === 'history') return 0;
            return this.viewMode === 'file'
                ? this.file.summary.acceptedWindows
                : this.live.summary.acceptedWindows;
        },
        // The Session Capture card's chip: what the capture is doing, never
        // what the live view is doing — the two are independent.
        // The strip's chip: what the session on screen IS. Only the open
        // session can be capturing; a stored one is planned or past.
        sessionStatus() {
            if (this.viewMode === 'live') return this.captureStatus;
            if (this.activeSession && this.activeSession.planned) return { label: 'Planned', color: 'primary', icon: this.icons.plan };
            return { label: 'Past', color: 'grey', icon: this.icons.open };
        },
        captureStatus() {
            if (!this.live.hasSession) return { label: 'Not capturing', color: 'grey', icon: this.icons.record };
            if (this.live.capturing && !this.live.micHealthy) {
                return { label: 'Mic unavailable', color: 'warning', icon: this.icons.alert };
            }
            if (this.live.capturing) return { label: 'Capturing', color: 'red darken-1', icon: this.icons.record };
            return { label: 'Paused', color: 'grey darken-1', icon: this.icons.pause };
        },
        canStartLive() {
            return !this.live.hasSession && !this.live.starting && (this.indexLoaded || (this.recordAudio && this.audioRecordingAvailable));
        },
        canAnalyzeFile() {
            return !!this.audioFile && !this.isFileAnalyzing && this.indexLoaded;
        },
        // Only once the scan is complete: a partial list saved mid-scan would
        // be a session missing its second half, with nothing saying so.
        canOfferImportSave() {
            return this.viewMode === 'file' && !!this.audioFile && this.file.stage === 'done' &&
                (this.file.detections.length > 0 || !!this.importSave.savedSessionId);
        },
        importOffersMp3() {
            return !!this.audioFile && this.importSave.keepAudio &&
                shouldImportAsMp3(isSliceable(importedMimeType(this.audioFile)), this.file.summary.durationSeconds);
        },
        importOriginalTooLarge() {
            return !!this.audioFile && this.audioFile.size > MAX_IMPORT_AUDIO_BYTES;
        },
        importHeavy() { return isHeavyHere(this.file.summary.durationSeconds); },
        // MP3 unless this device may not manage it. The original cannot be
        // chosen where it would be refused.
        importFormat() {
            if (!this.importOffersMp3) return 'original';
            if (this.importOriginalTooLarge) return 'mp3';
            return this.importSave.format || (this.importHeavy ? 'original' : 'mp3');
        },
        importMp3Bytes() { return largestMp3Bytes(this.file.summary.durationSeconds, MAX_IMPORT_AUDIO_BYTES); },
        importRecordedAtValid() {
            return Number.isFinite(fromDateTimeLocal(this.importSave.recordedAt));
        },
        isFileAnalyzing() {
            return this.file.stage === 'decoding' || this.file.stage === 'analyzing';
        },
        indexStatusText() {
            return this.indexLoaded ? 'ready' : 'loading…';
        },
        fileStageLabel() {
            if (this.file.stage === 'decoding') return 'Decoding audio';
            if (this.file.stage === 'analyzing') return 'Scanning windows';
            if (this.file.stage === 'done') return 'Analysis complete';
            return '';
        },
        fileProgressPercent() {
            if (!this.file.progress.total) return 0;
            return (this.file.progress.current / this.file.progress.total) * 100;
        },
        fileProgressLabel() {
            if (this.file.stage === 'analyzing') {
                return `Around ${formatSecondsAsClock(this.file.progress.currentTimeSeconds)} of the recording`;
            }
            if (this.file.stage === 'decoding' && this.audioFile) {
                return `Preparing ${this.audioFile.name}`;
            }
            return '';
        },
    },
    created() {
        this._pcm = null;
        // Set by beforeDestroy so an in-flight restore cannot act on a view
        // the user has already left.
        this._destroyed = false;

        // Index
        // The auto-start below cannot run before the tune index is usable
        // (canStartLive is false), and arriving from a cold start it usually is
        // not — so this is also the retry point, not just a flag flip.
        this._onOpenCurrent = () => { this.viewMode = 'live'; this._syncLiveFromService(); };
        eventBus.$on('openCurrentSession', this._onOpenCurrent);
        this._onIndexLoaded = () => {
            this.indexLoaded = true;
            this.loadTuneTypes({ again: true });
        };

        // Live analysis events
        this._onLiveUpdate = (detections) => {
            this.live.detections = detections.map(d => this._buildDetectionRow(d));
            this.live.summary.acceptedWindows = liveAnalysisService._windowMatches.length;
        };
        this._onLiveTimerTick = (secs) => { this.live.elapsedSeconds = secs; };
        this._onLiveStopped = () => {
            this.live.capturing = false;
            this.live.hasSession = !!liveAnalysisService.sessionId;
        };
        this._onLiveFinished = () => {
            this.live = emptyLiveState();
        };
        this._onLiveRestored = (detections) => {
            this._syncLiveFromService();
            this.live.detections = detections.map(d => this._buildDetectionRow(d));
        };
        this._onLiveMicState = ({ healthy, reason }) => {
            this.live.micHealthy = healthy;
            this.live.micMessage = healthy ? '' : (reason || this.live.micMessage);
        };
        this._onLiveSaveState = ({ state, error }) => {
            this.live.sessionName = liveAnalysisService.sessionName;
            this.live.saveState = state;
            this.live.saveError = error;
        };
        // Past Sessions
        this._onLiveSessionsChanged = () => {
            // With no capture running, too: a session planned elsewhere has
            // to appear on the Start card. Not during a capture, whose every
            // checkpoint is a change.
            if (this.viewMode === 'history' || !this.live.hasSession) this.refreshPastSessions();
        };
        this._onPlanSaved = ({ sessionID, created }) => {
            if (created && !this._destroyed) this.openSessionById(sessionID);
        };
        eventBus.$on('sessionPlanSaved', this._onPlanSaved);

        // A live session's recording becomes playable once its first segment is
        // on disk (three minutes in), and then grows: EVERY segment extends how
        // much of it a ▶ can seek into.
        //
        // This used to skip a session already in audioSessionIDs, which was
        // right when the handler's only job was to make the player appear —
        // and silently wrong once it also tracked coverage, because the
        // coverage then froze at the first segment and no tune after the first
        // three minutes ever gained a button until the view was reloaded.
        // Cheap to re-run: this fires once per segment, not once per cycle.
        this._onAudioState = (payload) => {
            // The switch tracks the recorder, so every state change it
            // announces has to reach it — including one nothing on this page
            // asked for, such as recording stopping because storage ran out.
            this.recordAudio = this._recordAudioState();
            if (!payload || !payload.sessionId) return;
            this.refreshAudioSessions();
        };

        // File analysis events
        this._onFileStage = (stage) => {
            this.file.stage = stage;
            if (stage === 'done') this._prefillImportSave();
            if (stage === 'done' || stage === 'idle') this.persistState();
        };
        this._onFileOptions = ({ windowSeconds, stepSeconds, durationSeconds }) => {
            this.analysisSettings.windowSeconds = windowSeconds;
            this.analysisSettings.stepSeconds = stepSeconds;
            this.file.summary.durationSeconds = durationSeconds;
        };
        this._onFileProgress = ({ current, total, currentTimeSeconds, acceptedWindows }) => {
            this.file.progress = { current, total, currentTimeSeconds };
            this.file.summary.acceptedWindows = acceptedWindows;
        };
        this._onFileUpdate = (detections, acceptedWindows) => {
            this.file.detections = detections.map(d => this._buildDetectionRow(d));
            this.file.summary.acceptedWindows = acceptedWindows;
        };
        this._onFileError = (message) => { this.file.error = message; };

        eventBus.$on('indexLoaded', this._onIndexLoaded);
        eventBus.$on('liveAnalysisUpdate', this._onLiveUpdate);
        eventBus.$on('liveAnalysisTimerTick', this._onLiveTimerTick);
        // A capture started anywhere — this card, or the session bar's Resume.
        this._onLiveStarted = () => this._syncLiveFromService();
        eventBus.$on('liveAnalysisStarted', this._onLiveStarted);
        eventBus.$on('liveAnalysisStopped', this._onLiveStopped);
        eventBus.$on('liveAnalysisFinished', this._onLiveFinished);
        eventBus.$on('liveAnalysisRestored', this._onLiveRestored);
        eventBus.$on('liveAnalysisMicState', this._onLiveMicState);
        eventBus.$on('liveAnalysisSaveState', this._onLiveSaveState);
        eventBus.$on('liveSessionsChanged', this._onLiveSessionsChanged);
        eventBus.$on('tuneSetsChanged', this.loadTuneSets);
        this.loadTuneSets();
        eventBus.$on('sessionAudioState', this._onAudioState);
        eventBus.$on('sessionAudioReplaced', this.refreshAudioSessions);
        eventBus.$on('fileAnalysisStage', this._onFileStage);
        eventBus.$on('fileAnalysisOptions', this._onFileOptions);
        eventBus.$on('fileAnalysisProgress', this._onFileProgress);
        eventBus.$on('fileAnalysisUpdate', this._onFileUpdate);
        eventBus.$on('fileAnalysisError', this._onFileError);

        // Set before the first render and not left to _syncLiveFromService():
        // the fresh-start branch of _initialise() never calls it, and a switch
        // that renders from a stale default is the whole failure this replaced.
        this.recordAudio = this._recordAudioState();

        if (store.state.sessionWorkspace) {
            const saved = store.state.sessionWorkspace;
            this.selectedSession = saved.session;
            // No rows means a session handed over from elsewhere (a
            // favourite's ▶), to be built exactly as selectSession() does.
            this.savedDetections = saved.detections
                || (saved.session.tunes || []).map((tune, index) =>
                    this._buildDetectionRow({ ...tune, id: `saved-${index}` }));
            this.pendingSessionPatch = saved.pending;
        }
        this.refreshPastSessions();
        this._initialise();
    },
    mounted() {
        this._placePlayer();
    },
    // After every render, because the recording card is conditional: when it
    // appears the player moves in, and when it goes the player has to be
    // taken out again before it is lost with the card's DOM.
    updated() {
        this._placePlayer();
    },
    beforeDestroy() {
        // Parked, never stopped: leaving this page is not a request to stop
        // listening to the recording.
        parkPlayer();
        this._pcm = null;
        this._destroyed = true;
        store.state.sessionWorkspace = this.selectedSession && (this.viewMode === 'history' || this.pendingSessionPatch) ? {
            session: this.selectedSession, detections: this.savedDetections,
            pending: this.pendingSessionPatch,
        } : null;
        // File analysis is cancelled on navigation (unlike live, which continues in background)
        if (fileSessionAnalysisService.isRunning) {
            fileSessionAnalysisService.cancel();
        }
        eventBus.$off('openCurrentSession', this._onOpenCurrent);
        eventBus.$off('indexLoaded', this._onIndexLoaded);
        eventBus.$off('liveAnalysisUpdate', this._onLiveUpdate);
        eventBus.$off('liveAnalysisTimerTick', this._onLiveTimerTick);
        eventBus.$off('liveAnalysisStarted', this._onLiveStarted);
        eventBus.$off('liveAnalysisStopped', this._onLiveStopped);
        eventBus.$off('liveAnalysisFinished', this._onLiveFinished);
        eventBus.$off('liveAnalysisRestored', this._onLiveRestored);
        eventBus.$off('liveAnalysisMicState', this._onLiveMicState);
        eventBus.$off('liveAnalysisSaveState', this._onLiveSaveState);
        eventBus.$off('liveSessionsChanged', this._onLiveSessionsChanged);
        eventBus.$off('sessionPlanSaved', this._onPlanSaved);
        eventBus.$off('tuneSetsChanged', this.loadTuneSets);
        eventBus.$off('sessionAudioState', this._onAudioState);
        eventBus.$off('sessionAudioReplaced', this.refreshAudioSessions);
        eventBus.$off('fileAnalysisStage', this._onFileStage);
        eventBus.$off('fileAnalysisOptions', this._onFileOptions);
        eventBus.$off('fileAnalysisProgress', this._onFileProgress);
        eventBus.$off('fileAnalysisUpdate', this._onFileUpdate);
        eventBus.$off('fileAnalysisError', this._onFileError);
        this.persistState();
    },
    methods: {
        // Decides what the view opens on, in priority order: a live session
        // that is already running, an explicit ?live/?follow request, a session
        // left unfinished by a previous run of the app, then saved file work.
        async _initialise() {
            // ?follow=1 opens the live view (follow score). It only listens:
            // it never starts or resumes a session, so it needs nothing from
            // the rest of this method. Deferred one tick so the page is on
            // screen before the microphone is asked for — a refusal has to
            // land on a rendered page.
            if (this._routeWantsFollow()) {
                this.$nextTick(() => { if (!this._destroyed) openLiveView(); });
            }

            const wanted = this.$route && this.$route.query.session;
            if (wanted && !this._routeWantsLive()) {
                this._syncLiveFromService();
                if (await this.openSessionById(String(wanted))) return;
            }
            if (this.selectedSession && !this._routeWantsLive()) {
                this.viewMode = 'history';
                this._syncLiveFromService();
                return;
            }
            if (liveAnalysisService.sessionId) {
                this.viewMode = 'live';
                this._syncLiveFromService();
                return;
            }

            // An unfinished session left by a previous run of the app is
            // brought back PAUSED, so the Session Capture card offers Resume
            // and Close. Never resumed on its own: capturing again is always a
            // deliberate act.
            let restored = false;
            try {
                restored = await liveAnalysisService.restoreOpenSession();
            } catch (e) {
                // A failed read is not "no session" — say so rather than
                // starting a second session on top of one we cannot see.
                console.warn('Could not check for an unfinished session:', e && e.message);
                this.live.restoreError =
                    'Could not check for an unfinished session. Starting a new one may leave it behind.';
            }

            // The view may have been left, or a session started, while that
            // read was in flight.
            if (this._destroyed) return;
            if (restored) {
                this.viewMode = 'live';
                this._syncLiveFromService();
                return;
            }

            if (this._routeWantsLive()) {
                this.viewMode = 'live';
                return;
            }

            // Saved file results outrank the live default — landing on an empty
            // microphone panel having previously analysed a recording reads as
            // the results having been lost.
            const saved = store.state.sessionAnalysis;
            if (saved && (saved.audioFile || (saved.detections && saved.detections.length))) {
                this.viewMode = 'file';
                this.restoreSavedState();
            }
        },
        // Mirrors liveAnalysisService's state into this component. Called on
        // mount and after any lifecycle change that the events do not fully
        // describe.
        // What the switch shows.
        //
        // During capture this is the RECORDER's own state, not the stored
        // preference: the switch must never claim to be recording something
        // that is not being recorded. So a start that fails — no storage, an
        // unreadable manifest — snaps it back off, with the reason in the
        // session bar, rather than leaving the user believing the evening is
        // being kept. While paused or before starting, show what the next
        // Start or Resume will do, even after a page reload.
        _recordAudioState() {
            if (liveAnalysisService.sessionId && liveAnalysisService.isRunning) return sessionRecorder.isActive;
            return !!store.userSettings.recordSessionAudio;
        },

        _syncLiveFromService() {
            const svc = liveAnalysisService;
            this.recordAudio = this._recordAudioState();
            this.live.hasSession = !!svc.sessionId;
            this.live.sessionId = svc.sessionId;
            this.live.sessionName = svc.sessionName;
            this.live.startedAt = svc._sessionStartedAt;
            if (!svc.sessionId) return;
            this.live.capturing = svc.isRunning;
            this.live.canResume = svc.canResume();
            this.live.elapsedSeconds = svc.elapsedSeconds;
            this.live.micHealthy = svc.micHealthy;
            this.live.saveState = svc.saveState;
            this.live.saveError = svc.saveError;
            this.live.detections = svc.detections.map(d => this._buildDetectionRow(d));
            this.live.summary.acceptedWindows = svc._windowMatches.length;
        },
        restoreSavedState() {
            const saved = store.state.sessionAnalysis;
            if (!saved) return;
            if (saved.version !== SESSION_ANALYSIS_STATE_VERSION) {
                store.clearSessionAnalysisState();
                this.file.error = 'Saved Sessions results were from an older format and have been cleared. Please run the analysis again.';
                return;
            }

            this.audioFile = saved.audioFile || null;
            this.xscFile = saved.xscFile || null;
            this.xscText = saved.xscText || '';
            this.xscMetadata = saved.xscMetadata || { linkedAudioFileName: '' };
            this.fileWarning = saved.fileWarning || '';
            this.customAnalysisSettings = !!saved.customAnalysisSettings;
            this.analysisSettings = saved.analysisSettings || {
                windowSeconds: 10,
                stepSeconds: 5,
            };
            this.file.stage = saved.analysisStage || 'idle';
            this.file.error = saved.analysisError || '';
            this.file.exportError = saved.exportError || '';
            this.file.detections = saved.detections || [];
            this.file.summary = saved.analysisSummary || {
                acceptedWindows: 0,
                durationSeconds: 0,
                options: null,
            };
            this.file.progress = saved.progress || {
                current: 0,
                total: 0,
                currentTimeSeconds: 0,
            };

            this.importSave = { ...emptyImportSave(), ...(saved.importSave || {}), saving: false };

            if (this.file.stage === 'decoding' || this.file.stage === 'analyzing') {
                this.file.stage = this.file.detections.length ? 'done' : 'idle';
                if (!this.file.error && !this.file.detections.length) {
                    this.file.error = 'Analysis was interrupted. Please run it again if needed.';
                }
            }
        },
        persistState() {
            store.setSessionAnalysisState({
                version: SESSION_ANALYSIS_STATE_VERSION,
                audioFile: this.audioFile,
                xscFile: this.xscFile,
                xscText: this.xscText,
                xscMetadata: this.xscMetadata,
                fileWarning: this.fileWarning,
                analysisStage: this.file.stage,
                analysisError: this.file.error,
                exportError: this.file.exportError,
                customAnalysisSettings: this.customAnalysisSettings,
                analysisSettings: { ...this.analysisSettings },
                detections: this.file.detections.map(detection => ({ ...detection })),
                analysisSummary: { ...this.file.summary },
                progress: { ...this.file.progress },
                // Additive, so no version bump: an older saved state simply
                // has no form, and gets a fresh one.
                importSave: { ...this.importSave, saving: false },
            });
        },
        formatFileSize(bytes) {
            if (!bytes) return '0 MB';
            const mb = bytes / (1024 * 1024);
            return `${mb.toFixed(1)} MB`;
        },
        handleAudioInput(event) {
            const [file] = event.target.files || [];
            if (file) {
                this.setAudioFile(file);
            }
            event.target.value = '';
        },
        async handleXscInput(event) {
            const [file] = event.target.files || [];
            if (file) {
                await this.setXscFile(file);
            }
            event.target.value = '';
        },
        async handleDrop(event) {
            this.dragActive = false;
            const files = Array.from(event.dataTransfer.files || []);
            const audioFile = files.find(file => this.isAudioFile(file));
            const xscFile = files.find(file => /\.xsc$/i.test(file.name));

            if (audioFile) {
                this.setAudioFile(audioFile);
            }
            if (xscFile) {
                await this.setXscFile(xscFile);
            }
        },
        isAudioFile(file) {
            return !!file && (
                (file.type && file.type.startsWith('audio/')) ||
                /\.(mp3|wav|m4a|aac|ogg)$/i.test(file.name)
            );
        },
        setAudioFile(file) {
            if (fileSessionAnalysisService.isRunning) fileSessionAnalysisService.cancel();
            this.audioFile = file;
            this.resetFileResults();
            this.updateFileWarning();
            this.persistState();
        },
        async setXscFile(file) {
            this.xscFile = file;
            this.xscText = await file.text();
            this.xscMetadata = parseXscMetadata(this.xscText);
            this.resetFileResults();
            this.updateFileWarning();
            this.persistState();
        },
        updateFileWarning() {
            if (this.audioFile && this.xscMetadata.linkedAudioFileName && this.audioFile.name !== this.xscMetadata.linkedAudioFileName) {
                this.fileWarning = `The .xsc links to ${this.xscMetadata.linkedAudioFileName}, but the selected audio file is ${this.audioFile.name}. You can still analyze, but marker export may target the wrong recording.`;
                return;
            }
            this.fileWarning = '';
        },
        resetFileResults() {
            this.file = emptyFileState();
            this.importSave = emptyImportSave();
        },

        // ---- saving an imported file as a session ---------------------------

        // Fills in what can be guessed, never over what the user has typed.
        _prefillImportSave() {
            if (!this.audioFile || this.importSave.savedSessionId) return;
            if (!this.importSave.name) this.importSave.name = nameFromFileName(this.audioFile.name);
            if (!this.importSave.recordedAt) {
                this.importSave.recordedAt = toDateTimeLocal(
                    defaultImportStart(this.audioFile, this.file.summary.durationSeconds));
            }
        },
        async saveImportToSessions() {
            if (this.importSave.saving || this.importSave.savedSessionId || !this.audioFile) return;
            const form = this.importSave;
            form.error = '';
            form.audioNote = '';
            form.saving = true;
            try {
                const { session, audio } = await saveImportedSession({
                    file: this.audioFile,
                    rows: this.file.detections,
                    durationSeconds: this.file.summary.durationSeconds,
                    startedAt: fromDateTimeLocal(form.recordedAt),
                    name: form.name,
                    keepAudio: form.keepAudio,
                    format: this.importFormat,
                });
                form.savedSessionId = session.id;
                form.savedName = session.name || this.sessionLabel(session);
                form.audioKept = audio.kept;
                // The session IS saved; only the recording is missing. Said
                // as a warning beside the success, not as a failure of the
                // save — the tune list was the part worth keeping.
                if (form.keepAudio && !audio.kept) {
                    form.audioNote = `Saved without its audio: ${audio.conversionError ? `the MP3 could not be made (${audio.conversionError})` : audio.error}`;
                } else if (audio.conversionError) {
                    form.audioNote = `Saved in its original format, because it could not be converted to MP3: ${audio.conversionError}.`;
                }
                await this.refreshPastSessions();
            } catch (e) {
                form.error = `Could not save the session: ${(e && e.message) || e}`;
            } finally {
                form.saving = false;
                this.persistState();
            }
        },
        async openImportedSession() {
            await this.openSavedSession(this.importSave.savedSessionId);
        },
        async openSavedSession(id) {
            if (!id) return;
            if (!this.pastSessions.some(s => s.id === id)) await this.refreshPastSessions();
            if (!this.pastSessions.some(s => s.id === id)) {
                this.importSave.error = 'That session is no longer in Past Sessions.';
                return;
            }
            this.selectSession(id);
        },

        // ---- live session controls ----------------------------------------

        async startLiveAnalysis() {
            this.live.micError = '';
            const resuming = !!liveAnalysisService.sessionId;
            if (!resuming) this.live = emptyLiveState();
            this.live.starting = true;

            const windowSeconds = Number(this.analysisSettings.windowSeconds) || 10;
            const stepSeconds = Number(this.analysisSettings.stepSeconds) || 5;

            try {
                await liveAnalysisService.start(windowSeconds, stepSeconds);
            } catch (e) {
                this.live.micError = `Could not access microphone: ${e.message || 'please check permissions'}. Your session is kept; use Resume to retry.`;
            } finally {
                this.live.starting = false;
                this._syncLiveFromService();
            }
        },
        openLive() {
            return openLiveView();
        },
        // Close session: the capture's final save, after which the card is
        // back to Start. Refused (and said so) when the save fails — the
        // in-memory copy is then the only one, and the service keeps it.
        async closeSession() {
            if (this.pendingSessionPatch) {
                this.workspaceError = 'Save your pending changes before closing the session.';
                return;
            }
            this.closingSession = true;
            try {
                const result = await liveAnalysisService.finish();
                if (!result.ok) {
                    this.workspaceError = `Could not close the session${result.error ? `: ${result.error}` : ''}. It is kept; try again.`;
                }
            } finally {
                this.closingSession = false;
                this._syncLiveFromService();
            }
        },
        resumeLive() {
            return this.startLiveAnalysis();
        },
        async pauseLive() {
            await liveAnalysisService.pause();
            this._syncLiveFromService();
        },
        async retryMicrophone() {
            this.live.retryingMic = true;
            try {
                await liveAnalysisService.retryMicrophone();
            } finally {
                this.live.retryingMic = false;
                this._syncLiveFromService();
            }
        },
        async retrySave() {
            this.live.retryingSave = true;
            try {
                await liveAnalysisService._persistSession();
            } finally {
                this.live.retryingSave = false;
                this._syncLiveFromService();
            }
        },

        // ---- file analysis controls ---------------------------------------

        async runFileAnalysis() {
            if (!this.audioFile) return;
            this.file.error = '';
            this.file.exportError = '';
            this.file.detections = [];
            this.file.summary.acceptedWindows = 0;
            this.file.progress = { current: 0, total: 0, currentTimeSeconds: 0 };
            await fileSessionAnalysisService.start(this.audioFile, {
                customAnalysisSettings: this.customAnalysisSettings,
                windowSeconds: this.analysisSettings.windowSeconds,
                stepSeconds: this.analysisSettings.stepSeconds,
            });
        },
        cancelFileAnalysis() {
            fileSessionAnalysisService.cancel();
        },

        // ---- shared detection table ---------------------------------------

        _buildDetectionRow(detection) {
            return buildDetectionRow(detection);
        },
        _routeWantsLive() {
            if (!this.$route) return false;
            return this.$route.query.live === '1' || this.$route.query.follow === '1';
        },
        _routeWantsFollow() {
            return !!this.$route && this.$route.query.follow === '1';
        },
        removeDetection(id) {
            // Route through the service so the underlying window matches are
            // dropped — otherwise the next re-cluster (live every stepSeconds,
            // file during a still-running analysis) brings the row back.
            if (this.viewMode === 'file') {
                fileSessionAnalysisService.removeDetection(id);
                this.file.detections = this.file.detections.filter(d => d.id !== id);
                this.persistState();
                return;
            }
            if (this.viewMode === 'history') {
                const removed = this.savedDetections.find(d => d.id === id);
                this.savedDetections = this.savedDetections.filter(d => d.id !== id);
                // A marker as well as the shorter list: the device capturing
                // this session rebuilds its list from its own matches, and only
                // the marker stops it putting the tune back (store.js,
                // "Tunes removed from a session on another device").
                return this.saveSessionEdit({ tunes: this.savedTunes(), removedTunes: this._removalsFor(removed ? [removed] : []) });
            }
            liveAnalysisService.removeDetection(id);
            this._syncLiveFromService();
        },
        selectedOptionForDetection(detection) {
            return detection.tuneOptions.find(option => option.value === detection.selectedTuneKey) || detection.tuneOptions[0] || null;
        },
        tuneLinkForDetection(detection) {
            const selected = this.selectedOptionForDetection(detection);
            return {
                name: 'tune',
                query: {
                    tuneID: String((selected && selected.tuneId) || detection.tuneId || ''),
                    settingID: String((selected && selected.settingId) || detection.settingId || ''),
                    displayName: (selected && selected.title) || detection.title,
                },
            };
        },
        syncSelectedTune(detection) {
            const selected = this.selectedOptionForDetection(detection);
            if (!selected) return;
            detection.selectedTuneId = selected.tuneId;
            detection.selectedSettingId = selected.settingId;
            detection.selectedSourceUrl = selected.sourceUrl || '';
            detection.selectedTitle = selected.title;
        },
        // The row's close rival as one of its own dropdown options, or null
        // when there is none, it is already the one selected, or it is not
        // among the options (a selection the dropdown cannot show).
        rivalOptionFor(detection) {
            const rival = detection.closeRival;
            if (!rival) return null;
            const option = (detection.tuneOptions || []).find(o => String(o.tuneId) === String(rival.tuneId));
            if (!option || option.value === detection.selectedTuneKey) return null;
            return option;
        },
        takeRival(detection) {
            const option = this.rivalOptionFor(detection);
            if (!option) return;
            detection.selectedTuneKey = option.value;
            this.onTuneChange(detection);
        },
        onTuneChange(detection) {
            this.syncSelectedTune(detection);
            if (this.viewMode === 'file') {
                this.persistState();
                return;
            }
            if (this.viewMode === 'history') {
                return this.saveSessionEdit({ tunes: this.savedTunes() });
            }
            // A live correction has to reach the SERVICE, which owns the list
            // that gets saved. Left in the component it was overwritten by the
            // next detection update and never reached Past Sessions at all.
            liveAnalysisService.applyCorrection(detection.id, {
                tuneId: detection.selectedTuneId,
                settingId: detection.selectedSettingId,
                title: detection.selectedTitle,
                sourceUrl: detection.selectedSourceUrl,
                dataset: detection.dataset,
            });
        },

        recentSessionDetail(session) {
            const planned = Array.isArray(session.plan) ? planTuneCount(session.plan) : 0;
            const planText = planned ? ` · ${planned} planned` : '';
            if (session.planned) return planned ? `${planned} in the plan` : 'Nothing planned yet';
            const n = (session.tunes || []).length;
            return `${this.formatSessionDate(session.startedAt)} · ${n} ${n === 1 ? 'tune' : 'tunes'}${planText}`;
        },
        // The strip's ×. A stored session just closes (the list comes back);
        // the session being captured is closed for real — capture stops and
        // it is filed — after asking, if it is still capturing.
        async closeViewer() {
            if (this.viewMode === 'history') {
                if (this.pendingSessionPatch) {
                    this.workspaceError = 'Save your pending changes before closing the session.';
                    return;
                }
                this.selectedSession = null;
                this.savedDetections = [];
                store.state.sessionWorkspace = null;
                this.viewMode = 'live';
                if (this.$route && this.$route.query.session) {
                    const query = { ...this.$route.query };
                    delete query.session;
                    this.$router.replace({ query }).catch(() => {});
                }
                this.refreshPastSessions();
                return;
            }
            if (this.live.capturing
                && !window.confirm('Stop capturing and close this session? It is saved, and can be continued later.')) return;
            await this.closeSession();
            this.refreshPastSessions();
        },
        pickerLabel(session) {
            return session.planned ? `Planned · ${this.sessionLabel(session)}` : this.sessionLabel(session);
        },
        openNewSession() {
            if (this.pendingSessionPatch) {
                this.workspaceError = 'Save your pending changes before starting another session.';
                return;
            }
            this.newSession = { open: true, name: '', busy: false, error: '' };
        },
        // One way to make a session, two ways for it to begin. Planning
        // creates the record and opens it; starting now captures straight
        // away — into a named record when a name was given, so the name sticks.
        async createNewSession(startNow) {
            const form = this.newSession;
            if (form.busy) return;
            const name = form.name.trim();
            form.busy = true;
            form.error = '';
            try {
                if (!startNow) {
                    const created = await store.createPlannedSession({ name });
                    form.open = false;
                    await this.openSessionById(created.id);
                    return;
                }
                if (liveAnalysisService.sessionId) {
                    const result = await liveAnalysisService.finish();
                    this._syncLiveFromService();
                    if (!result.ok) {
                        throw new Error(`Could not close the current session${result.error ? `: ${result.error}` : ''}. It is kept; nothing new was started.`);
                    }
                }
                form.open = false;
                this.selectedSession = null;
                this.viewMode = 'live';
                if (name) await this.startPlannedSession(await store.createPlannedSession({ name }));
                else await this.startLiveAnalysis();
            } catch (e) {
                form.error = e.message || String(e);
                form.open = true;
            } finally {
                form.busy = false;
            }
        },
        // Opens a session by id (a `?session=` link, or a session just
        // planned), once the list it is picked from is fresh.
        async openSessionById(id) {
            if (!id) return false;
            await this.refreshPastSessions();
            if (this._destroyed || !this.pastSessions.some(p => p.id === id)) return false;
            this.selectSession(id);
            return true;
        },
        async continueStoredSession(session) {
            if (this.pendingSessionPatch) {
                this.workspaceError = 'Save your pending changes before continuing the session.';
                return;
            }
            this.live.micError = '';
            this.workspaceError = '';
            this.live.starting = true;
            const windowSeconds = Number(this.analysisSettings.windowSeconds) || 10;
            const stepSeconds = Number(this.analysisSettings.stepSeconds) || 5;
            try {
                await liveAnalysisService.continueSession(session, windowSeconds, stepSeconds);
                this.selectedSession = null;
                this.savedDetections = [];
                this.viewMode = 'live';
                this.refreshPastSessions();
            } catch (e) {
                if (liveAnalysisService.sessionId === session.id) {
                    this.viewMode = 'live';
                    this.live.micError = `Could not access microphone: ${e.message || 'please check permissions'}. Your session is kept; use Resume to retry.`;
                } else {
                    this.workspaceError = e.message || String(e);
                }
            } finally {
                this.live.starting = false;
                this._syncLiveFromService();
            }
        },
        async startPlannedSession(session) {
            if (this.pendingSessionPatch) {
                this.workspaceError = 'Save your pending changes before starting the session.';
                return;
            }
            this.live.micError = '';
            this.workspaceError = '';
            this.live.starting = true;
            const windowSeconds = Number(this.analysisSettings.windowSeconds) || 10;
            const stepSeconds = Number(this.analysisSettings.stepSeconds) || 5;
            try {
                await liveAnalysisService.start(windowSeconds, stepSeconds, { plannedSession: session });
                this.selectedSession = null;
                this.savedDetections = [];
                this.viewMode = 'live';
                this.refreshPastSessions();
            } catch (e) {
                if (liveAnalysisService.sessionId === session.id) {
                    this.viewMode = 'live';
                    this.live.micError = `Could not access microphone: ${e.message || 'please check permissions'}. Your session is kept; use Resume to retry.`;
                } else {
                    this.workspaceError = e.message || String(e);
                }
            } finally {
                this.live.starting = false;
                this._syncLiveFromService();
            }
        },
        sessionLabel(session) {
            const date = this.formatSessionDate(session.startedAt);
            return session.name || (session.placeName ? `${date} · ${session.placeName}` : date);
        },
        filterSession(session, query) {
            return [this.sessionLabel(session), this.formatSessionDate(session.startedAt), session.placeName || '']
                .join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase());
        },
        async openSessionPicker() {
            this.sessionPicker = true;
            this.pickerLoading = true;
            try { await this.refreshPastSessions(); }
            finally { this.pickerLoading = false; }
        },
        selectSession(id) {
            if (!id || this.workspaceBusy) return;
            if (this.pendingSessionPatch) {
                this.workspaceError = 'Save your pending changes before opening another session.';
                return;
            }
            const session = this.pastSessions.find(s => s.id === id);
            if (!session) return;
            this.sessionPicker = false;
            this.workspaceError = '';
            if (this.isOpenSession(session)) {
                this.viewMode = 'live';
                this._syncLiveFromService();
                return;
            }
            this.selectedSession = { ...session };
            this.savedDetections = (session.tunes || []).map((tune, index) =>
                this._buildDetectionRow({ ...tune, id: `saved-${index}` }));
            this.viewMode = 'history';
        },
        // Re-serialises the whole stored tune list after an edit, so every
        // field a row carries has to be listed here. The audio offsets are the
        // easy ones to forget: they are not rendered as text anywhere, so
        // dropping them looks like nothing until every ▶ and every block on the
        // timeline quietly disappears — and the loss then syncs to the user's
        // other devices, where the recording never existed to re-derive them
        // from.
        savedTunes() {
            return this.savedDetections.map(d => ({
                tuneId: d.selectedTuneId, settingId: d.selectedSettingId,
                title: d.selectedTitle, sourceUrl: d.selectedSourceUrl,
                dataset: d.dataset || '', startSeconds: d.startSeconds,
                endSeconds: d.endSeconds, bestScore: d.bestScore || 0,
                audioStartSeconds: typeof d.audioStartSeconds === 'number' ? d.audioStartSeconds : null,
                audioEndSeconds: typeof d.audioEndSeconds === 'number' ? d.audioEndSeconds : null,
                audioAnchorSeconds: typeof d.audioAnchorSeconds === 'number' ? d.audioAnchorSeconds : null,
                startedAtMs: typeof d.startedAtMs === 'number' ? d.startedAtMs : null,
                endedAtMs: typeof d.endedAtMs === 'number' ? d.endedAtMs : null,
                alternatives: d.alternatives || [],
            }));
        },
        // Each removed row as a marker, under the tune id it is STORED with.
        _removalsFor(detections) {
            return (detections || []).filter(d => d && (d.selectedTuneId ?? d.tuneId) != null).map(d => ({
                tuneId: d.selectedTuneId ?? d.tuneId,
                startSeconds: Number(d.startSeconds) || 0,
                endSeconds: Number.isFinite(Number(d.endSeconds)) ? Number(d.endSeconds) : Number(d.startSeconds) || 0,
            }));
        },
        async saveSessionEdit(patch) {
            const id = this.selectedSession.id;
            const previous = this.pendingSessionPatch && this.pendingSessionPatch.id === id ? this.pendingSessionPatch.patch : {};
            const merged = { ...previous, ...patch };
            // Two removals before the first save lands: keep both markers.
            if (previous.removedTunes || patch.removedTunes) {
                merged.removedTunes = [...(previous.removedTunes || []), ...(patch.removedTunes || [])];
            }
            this.pendingSessionPatch = { id, patch: merged };
            return this.retrySessionEdit();
        },
        async retrySessionEdit() {
            if (!this.pendingSessionPatch || this.workspaceBusy) return;
            this.workspaceBusy = true;
            this.workspaceError = '';
            const pending = this.pendingSessionPatch;
            try {
                const saved = await store.updateLiveSession(pending.id, pending.patch);
                if (this.selectedSession && this.selectedSession.id === pending.id) this.selectedSession = saved;
                if (this.pendingSessionPatch === pending) this.pendingSessionPatch = null;
                if (store.state.sessionWorkspace && store.state.sessionWorkspace.session.id === pending.id) {
                    store.state.sessionWorkspace.session = saved;
                    store.state.sessionWorkspace.pending = this.pendingSessionPatch;
                }
                await this.refreshPastSessions();
            } catch (e) {
                this.workspaceError = `Changes have not been saved: ${e.message}`;
            } finally { this.workspaceBusy = false; }
            if (!this.workspaceError && this.pendingSessionPatch) return this.retrySessionEdit();
        },
        async renameSession(name) {
            if (this.viewMode === 'history') {
                const value = name.trim() || this.sessionLabel({ ...this.selectedSession, name: '' });
                this.selectedSession = { ...this.selectedSession, name: value };
                return this.saveSessionEdit({ name: value, customName: !!name.trim() });
            }
            await liveAnalysisService.rename(name);
            this._syncLiveFromService();
        },
        async clearSessionTunes() {
            if (!window.confirm('Remove all tunes from this session? The session and its name will be kept.')) return;
            if (this.viewMode === 'history') {
                const removedTunes = this._removalsFor(this.savedDetections);
                this.savedDetections = [];
                return this.saveSessionEdit({ tunes: [], removedTunes });
            }
            await liveAnalysisService.clearTunes();
            this._syncLiveFromService();
        },
        async deleteSelectedSession() {
            if (this.workspaceBusy) return;
            if (!this.activeSession || !window.confirm('Delete this session, its tune list and local audio? A Dropbox copy is kept: restore it, or delete it to free the space, in Settings.')) return;
            this.workspaceBusy = true;
            try {
                if (this.viewMode === 'history') await store.deleteLiveSession(this.selectedSession.id);
                else await liveAnalysisService.deleteSession();
                this.selectedSession = null;
                store.state.sessionWorkspace = null;
                this.savedDetections = [];
                this.pendingSessionPatch = null;
                this.workspaceError = '';
                this.viewMode = 'live';
                this._syncLiveFromService();
                await this.refreshPastSessions();
            } catch (e) { this.workspaceError = `Could not delete session: ${e.message}`; }
            finally { this.workspaceBusy = false; }
        },
        // ---- Past Sessions --------------------------------------------------

        // A ▶ is offered only when the audio for that moment is actually on
        // disk. Segments are written every few minutes, so a tune recognised
        // just now is real, stamped and NOT yet playable — and a button that
        // silently plays audio from minutes earlier is worse than no button.
        // It appears on its own once the segment lands.
        // Applies to the session that is running, not just to the next one.
        // Settings is a different route and a session keeps listening while the
        // user is on it, which is exactly why this control belongs here.
        async setRecordAudio(value) {
            store.userSettings.recordSessionAudio = !!value;
            store.updateUserSettings(store.userSettings);
            try {
                await liveAnalysisService.syncAudioRecording();
            } catch (e) {
                this.workspaceError = `Could not change audio recording: ${e.message}`;
            }
            // Read back rather than trusting the tap: if recording could not
            // start, the switch returns to off instead of lying about it.
            this.recordAudio = this._recordAudioState();
            this.refreshAudioSessions();
        },

        hasAudioFor(detection) {
            return !!this.audioSessionId && hasSound(detection, this.audioRanges, this.audioMuted);
        },

        // The row under the playhead acts as the transport: ⏸ while playing,
        // and ▶ after a pause RESUMES where it stopped rather than jumping
        // back to the tune's start. Any other row starts that tune.
        isCurrentDetection(detection) {
            return this.playback.detectionId !== null && this.playback.detectionId === detection.id;
        },
        isPlayingDetection(detection) {
            return this.playback.playing && this.isCurrentDetection(detection);
        },
        playDetection(detection) {
            const player = sessionPlayer();
            if (!player) return;
            if (this.isCurrentDetection(detection)) player.togglePlay();
            else player.playTune(detection);
        },

        // The ▶ on a set's heading, by the same rule: once the set is playing, or
        // paused, it is that set's transport.
        isCurrentRun(run) {
            return !!this.playback.set && run.rows.some(this.isCurrentDetection);
        },
        isPlayingRun(run) { return this.playback.playing && this.isCurrentRun(run); },
        playRun(run) {
            const player = sessionPlayer();
            if (!player) return;
            if (this.isCurrentRun(run)) player.togglePlay();
            else player.playSet(run.rows.map(row => row.id), { setID: run.savedAs.length ? run.savedAs[0].id : '' });
        },

        // Hands the shared player what this page shows, and puts it on screen.
        //
        // The session is only ever SET here, never cleared on the way out: a
        // player whose session is blanked when the page goes away is exactly
        // the stop this replaced. A different session on screen does replace
        // it, as it did when the player lived in this page.
        _placePlayer() {
            const slot = this.$refs && this.$refs.playerSlot;
            if (slot) {
                playerHost.sessionId = this.audioSessionId;
                playerHost.detections = this.activeDetections;
                playerHost.sessionName = this.activeSession
                    ? (this.activeSession.name || this.sessionLabel(this.activeSession)) : '';
                playerHost.listening = this.viewMode === 'live' && this.live.capturing;
                showPlayerIn(slot);
            } else if (playerHost.shown) {
                parkPlayer();
            }
        },

        async refreshAudioSessions() {
            try {
                const manifests = await listManifests();
                if (this.activeSession && !manifests.some(m => m.sessionId === this.activeSession.id)) {
                    const remote = await playbackReadManifest(this.activeSession.id);
                    if (remote) manifests.push(remote);
                }
                this.audioSessionIDs = manifests
                    .filter(m => m.segments && m.segments.length)
                    .map(m => m.sessionId);
                // WHICH parts of the active session's audio are committed —
                // ranges, not a single maximum. Recomputed on every segment
                // write, so the buttons appear as the audio lands.
                this.audioRanges = this._rangesFor(manifests);
                const own = this.activeSession && manifests.find(m => m.sessionId === this.activeSession.id);
                this.audioMuted = (own && own.mutedRanges) || [];
            } catch (e) { /* no player, rather than a broken view */ }
        },

        // The stretches of the active session's audio that are actually on
        // disk, contiguous runs merged.
        //
        // Ranges rather than one "covered up to" figure, because a recording
        // can have real HOLES in it: a segment that failed to store (a full
        // disk) is skipped, and the clock deliberately steps past it so the
        // next track does not overwrite what came before. A single maximum
        // says every moment before the last segment is playable, so a tune
        // inside the hole gets a ▶ that finds nothing and fails — which the
        // user reads as a broken button rather than as missing audio.
        _rangesFor(manifests) {
            const session = this.activeSession;
            if (!session || !session.id) return [];
            const manifest = manifests.find(m => m.sessionId === session.id);
            if (!manifest || !manifest.segments.length) return [];

            const sorted = manifest.segments.slice()
                .sort((a, b) => a.startSeconds - b.startSeconds);
            const ranges = [];
            for (const segment of sorted) {
                const from = segment.startSeconds;
                const to = segment.startSeconds + segment.durationSeconds;
                const last = ranges[ranges.length - 1];
                // A hair of tolerance: segment ends are wall-clock measurements,
                // so consecutive ones meet within microseconds rather than
                // exactly, and treating that as a gap would fragment the whole
                // recording.
                if (last && from - last.to <= 0.25) last.to = Math.max(last.to, to);
                else ranges.push({ from, to });
            }
            return ranges;
        },

        async refreshPastSessions() {
            // Segment records that no manifest claims: what an interrupted
            // append or delete leaves behind. Swept here because it is the one
            // place the user is looking at the list of recordings anyway, and
            // an orphan is pure wasted quota.
            reclaimOrphans().catch(() => {});
            this.refreshAudioSessions();
            try {
                const [sessions, favourites] = await Promise.all([
                    store.getNamedLiveSessions(),
                    store.getFavourites(),
                ]);
                this.pastSessions = sessions.slice().sort((a, b) => b.startedAt - a.startedAt);
                this.favouriteSettingIDs = favourites.map(f => String(f.result.settingID));
                this.favouriteTuneIDs = this._favouriteTuneIDs(favourites);
            } catch (e) { this.workspaceError = `Could not load sessions: ${e.message}`; }
        },
        isOpenSession(session) {
            return !!liveAnalysisService.sessionId && session.id === liveAnalysisService.sessionId;
        },
        // How long the microphone was actually listening. Older records have no
        // listenedSeconds, so fall back to where the last tune ended — which is
        // the same clock the tune times are on, unlike endedAt - startedAt,
        // which also counts the time a session spent paused.
        listenedSeconds(session) {
            if (typeof session.listenedSeconds === 'number') return session.listenedSeconds;
            const last = session.tunes[session.tunes.length - 1];
            return last ? Math.round(last.endSeconds) : 0;
        },
        sessionTimeRange(session) {
            const start = this.formatSessionTime(session.startedAt);
            if (!session.endedAt) return `Started ${start}`;
            return `${start} – ${this.formatSessionTime(session.endedAt)}`;
        },
        formatSessionDate(ms) {
            return formatDateTime(ms);
        },
        formatSessionTime(ms) {
            return formatTime(ms);
        },
        tuneLinkForSessionTune(tune) {
            return {
                name: 'tune',
                query: {
                    tuneID: String(tune.tuneId || ''),
                    settingID: String(tune.settingId || ''),
                    displayName: tune.title,
                },
            };
        },
        isTuneFavourited(tune) {
            const id = tune.selectedSettingId || tune.settingId;
            return !!id && this.favouriteSettingIDs.includes(String(id));
        },
        async toggleFavourite(tune) {
            tune = { ...tune,
                     tuneId: tune.selectedTuneId || tune.tuneId,
                     settingId: tune.selectedSettingId || tune.settingId,
                     title: tune.selectedTitle || tune.title,
            };
            if (!tune.settingId) return;
            const settingID = String(tune.settingId);
            if (this.isTuneFavourited(tune)) {
                await store.removeFavourite(settingID);
            } else {
                // Same shape as every other star in the app: fetch the full
                // setting so the favourite carries its ABC and renders a score
                // preview, rather than a title-only stub.
                let setting = null;
                try {
                    const settings = await ffBackend.settingsFromTuneID(tune.tuneId);
                    setting = (settings || []).find(s => String(s.setting_id) === settingID) || null;
                } catch (e) {
                    console.warn('Could not fetch full setting, starring with what we have', e);
                }
                await store.addFavourite({
                    settingID,
                    setting: setting || {
                        setting_id: settingID,
                        tune_id: tune.tuneId,
                        name: tune.title,
                        dataset: tune.dataset || '',
                        source_url: tune.sourceUrl || '',
                    },
                    displayName: tune.title,
                });
            }
            const favourites = await store.getFavourites();
            this.favouriteSettingIDs = favourites.map(f => String(f.result.settingID));
            this.favouriteTuneIDs = this._favouriteTuneIDs(favourites);
        },
        _favouriteTuneIDs(favourites) {
            return favourites
                .filter(f => f.result && f.result.setting && f.result.setting.abc && f.result.setting.tune_id != null)
                .map(f => String(f.result.setting.tune_id));
        },

        // ---- the kind of tune ---------------------------------------------

        tuneTypeFor(row) { return this.tuneTypeLabels[row.selectedTuneId || row.tuneId] || ''; },
        // The types of the tunes in the list: from the loaded index, else from
        // a favourite, which carries its own. `again` asks for all of
        // them, when an index has been loaded: what it says wins.
        async loadTuneTypes({ again = false } = {}) {
            const ids = this.detectedTuneIDs.split(',')
                .filter(id => id && (again || this.tuneTypeLabels[id] === undefined));
            if (!ids.length) return;
            let found = {};
            try { found = await ffBackend.dancesFromTuneIDs(ids); }
            catch (e) { console.warn('Tune types not available', e); }
            const favourites = await store.getFavourites();
            for (const { result } of favourites) {
                const setting = result && result.setting;
                if (setting && setting.dance && !found[setting.tune_id]) found[setting.tune_id] = setting.dance;
            }
            const labels = { ...this.tuneTypeLabels };
            for (const id of ids) labels[id] = found[id] || labels[id] || '';
            this.tuneTypeLabels = labels;
        },

        // ---- making sets from the tune list -------------------------------

        // A set entry has to carry its score, which comes from the loaded
        // index or from a starred setting. The dialog checks properly and
        // names anything it had to leave out; this only greys out the rows
        // that certainly cannot go in.
        canUseInSet(row) {
            const tuneID = row.selectedTuneId || row.tuneId;
            if (!tuneID) return false;
            return this.indexLoaded || this.favouriteTuneIDs.includes(String(tuneID));
        },
        isRowSelected(row) { return this.selectedRowKeys.includes(selectionKey(row)); },
        toggleRowSelected(row) {
            const key = selectionKey(row);
            this.selectedRowKeys = this.selectedRowKeys.includes(key)
                ? this.selectedRowKeys.filter(k => k !== key)
                : [...this.selectedRowKeys, key];
        },
        toggleSelectAllRows() {
            this.selectedRowKeys = this.allSelectableSelected ? [] : this.selectableRows.map(selectionKey);
        },
        runSelectionState(run) {
            const usable = run.rows.filter(this.canUseInSet);
            const picked = usable.filter(this.isRowSelected).length;
            if (!usable.length || !picked) return 'none';
            return picked === usable.length ? 'all' : 'some';
        },
        toggleRunSelected(run) {
            const keys = run.rows.filter(this.canUseInSet).map(selectionKey);
            const rest = this.selectedRowKeys.filter(k => !keys.includes(k));
            this.selectedRowKeys = this.runSelectionState(run) === 'all' ? rest : [...rest, ...keys];
        },
        async loadTuneSets() {
            try { this.tuneSets = await store.getTuneSets(); }
            catch (e) { this.tuneSets = []; }
        },
        _setSourceLabel() {
            if (this.viewMode === 'file') {
                const name = (this.audioFile && this.audioFile.name) || '';
                return name.replace(/\.[^.]+$/, '') || 'Recording';
            }
            return this.activeSession ? this.sessionLabel(this.activeSession) : 'Session';
        },
        makeSetFromSelection() { this._openMakeSet(this.selectedRows, null); },
        makeSetFromRun(run) { this._openMakeSet(run.rows, run.number); },
        // Opens the shared Add-to-set dialog with the rows in played order.
        // The rows name TUNES; the dialog picks each one's setting (a starred
        // one first) and lets it be changed.
        _openMakeSet(rows, runNumber) {
            const usable = rows.filter(this.canUseInSet);
            if (!usable.length) return;
            const label = this._setSourceLabel();
            eventBus.$emit('showAddToSet', {
                title: usable.length === 1 ? (usable[0].selectedTitle || usable[0].title) : `${usable.length} tunes`,
                tunes: usable.map(row => ({
                    tuneID: row.selectedTuneId || row.tuneId,
                    title: row.selectedTitle || row.title,
                    settingID: row.selectedSettingId || row.settingId || null,
                })),
                name: setNameFromSession(label, runNumber),
                notes: this.viewMode === 'file' ? `From the recording ${label}.` : `From the session ${label}.`,
            });
        },
        // ---- file export ----------------------------------------------------

        normalisedDetectionsForExport() {
            this.file.exportError = '';

            const normalised = this.activeDetections.map(detection => {
                const startSeconds = parseClockTime(detection.editableTime);
                if (Number.isNaN(startSeconds)) {
                    throw new Error(`Invalid time: ${detection.editableTime}`);
                }
                return {
                    ...detection,
                    title: detection.selectedTitle || detection.title,
                    tuneId: detection.selectedTuneId || detection.tuneId,
                    settingId: detection.selectedSettingId || detection.settingId,
                    sourceUrl: detection.selectedSourceUrl || detection.sourceUrl || '',
                    // Preserve cluster duration from original endSeconds - startSeconds;
                    // the user's editable time only changes startSeconds, not the span.
                    durationSeconds: detection.endSeconds - detection.startSeconds,
                    startSeconds,
                };
            });

            return normalised.sort((a, b) => a.startSeconds - b.startSeconds);
        },
        downloadText(filename, text) {
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.click();
            URL.revokeObjectURL(url);
        },
        downloadTuneList() {
            try {
                const detections = this.normalisedDetectionsForExport();
                const title = this.viewMode === 'file'
                    ? (this.audioFile ? this.audioFile.name.replace(/\.[^.]+$/, '') : 'session-analysis')
                    : (this.activeSession ? this.sessionLabel(this.activeSession) : 'session');
                const stem = title.replace(/[\\/:*?"<>|]/g, '-');
                this.downloadText(`${stem}-tunes.txt`, buildTuneListText(detections));
            } catch (e) {
                if (this.viewMode === 'file') this.file.exportError = e.message;
                else this.workspaceError = e.message;
            }
        },
        downloadUpdatedXsc() {
            if (!this.xscText || !this.xscFile) return;
            try {
                const detections = this.normalisedDetectionsForExport();
                const updated = buildUpdatedXsc(this.xscText, detections);
                const stem = this.xscFile.name.replace(/\.xsc$/i, '');
                this.downloadText(`${stem}-session-analysis.xsc`, updated);
            } catch (e) {
                if (this.viewMode === 'file') this.file.exportError = e.message;
                else this.workspaceError = e.message;
            }
        },
        formatSecondsAsDuration,
        formatSecondsAsClock,
    },
};
</script>

<style scoped>
@media (max-width: 599px) {
    .session-results ::v-deep table,
    .session-results ::v-deep tbody,
    .session-results ::v-deep tr,
    .session-results ::v-deep td { display: block; width: 100%; }
    .session-results ::v-deep thead { display: none; }
    .session-results ::v-deep tr { display: flex; flex-wrap: wrap; align-items: center; padding: 8px; }
    .session-results ::v-deep td { height: auto !important; padding: 4px 0 !important; border: 0 !important; }
    .session-results ::v-deep tr + tr { border-top: 1px solid var(--ff-border, #e0e0e0); }
    /* Type, time and buttons share the line under the name, level with it. */
    .session-results .type-cell { flex: none; width: auto; padding-left: 36px !important; }
    .session-results .tuneType::after { content: '\00a0·\00a0'; }
    .session-results .duration-cell { flex: 1 1 0; width: auto; }
    .session-results .duration-cell + td { flex: none; width: auto; }

    /* A set is a card with its heading as the top. A tune played on its own
       stays outside, without a frame. */
    .session-results .run { margin: 16px 0; border: 1px solid transparent; }
    .session-results .run--set {
        border-color: var(--v-primary-base);
        border-radius: 10px;
        overflow: hidden;
    }
    .session-results .runHeader { background: var(--ff-surface3, #efefef); }
}

/* Wide screens keep the table: a bar down the side joins a set's heading to its
   tunes, and a gap separates it from what comes before and after. */
@media (min-width: 600px) {
    .session-results .run td:first-child { border-left: 3px solid transparent; }
    .session-results .run--set td:first-child { border-left-color: var(--v-primary-base); }
    .session-results .runHeader td { background: var(--ff-surface3, #efefef); }
    .session-results .run--set + .run::before,
    .session-results .run + .run--set::before {
        content: '';
        display: table-row;
        height: 20px;
    }
}

/* A tap leaves the hover colour on the row, which reads as a group of its own. */
@media (hover: none) {
    .session-results ::v-deep tbody tr:hover:not(.runHeader) { background: transparent !important; }
}

.tuneType { text-transform: capitalize; }

/* Without this a long name pushes the box past the edge of the list. */
.tuneSelect { min-width: 0; }

.drop-zone {
    border: 2px dashed rgba(5, 85, 129, 0.35);
    border-radius: 14px;
    padding: 28px;
    background: linear-gradient(180deg, rgba(5, 85, 129, 0.04), var(--ff-surface, rgba(255, 255, 255, 0.9)));
}

.drop-zone--active {
    border-color: var(--v-primary-base);
    background: linear-gradient(180deg, rgba(5, 85, 129, 0.1), var(--ff-surface, rgba(255, 255, 255, 0.95)));
}

.file-summary {
    border-radius: 12px;
    background: var(--ff-surface2, #f5f7fa);
    padding: 16px;
    min-height: 96px;
}

.summary-label {
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #5f6b77;
    margin-bottom: 8px;
}

.runHeader td {
    height: auto !important;
    padding-top: 6px !important;
    padding-bottom: 6px !important;
}

.runHeader__text {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    flex: 1;
    gap: 4px 8px;
    min-width: 0;
}

/* A name each on its own line: names have dots and commas in them. */
.runHeader__name {
    flex: 1 0 100%;
    padding: 4px 0;
    font-size: 1rem;
    font-weight: 600;
    line-height: 1.3;
    overflow-wrap: anywhere;
}

.runHeader__name, .runHeader__included { color: var(--ff-text) !important; }
.runHeader__name { text-decoration: none; }

.runHeader__title {
    font-size: 0.875rem;
    white-space: nowrap;
}

.rivalHint {
    margin-top: 2px;
    font-size: 0.8rem;
    color: #1565c0;
    background: transparent;
    border: none;
    padding: 0 4px;
    text-align: left;
}

.start-cell {
    min-width: 120px;
}

.mode-toggle {
    flex-wrap: wrap;
    height: auto;
}

@media (max-width: 959px) {
    .drop-zone {
        padding: 20px;
    }
}

</style>
