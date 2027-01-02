<template>
    <v-container class="viewContainerWrapper">
        <div class="d-flex align-center my-2">
            <h1>Favorite Tunes</h1>
            <v-spacer />
            <v-select
                v-model="sortBy"
                :items="sortOptions"
                dense
                hide-details
                style="max-width: 130px;"
                class="mr-2 caption"
                :prepend-icon="icons.sort"
            />
            <v-btn
                v-if="sortBy === 'random'"
                icon
                small
                title="Shuffle again"
                @click="reshuffle"
            >
                <v-icon small>
                    {{ icons.shuffle }}
                </v-icon>
            </v-btn>
            <v-btn
                icon
                small
                :color="groupBy ? 'primary' : ''"
                :title="groupByLabel"
                @click="cycleGroupBy"
            >
                <v-icon small>
                    {{ groupByIcon }}
                </v-icon>
            </v-btn>
            <v-menu
                offset-y
                left
                :disabled="selectedIDs.size === 0"
            >
                <template #activator="{ on }">
                    <v-btn
                        icon
                        small
                        :color="selectedIDs.size > 0 ? 'primary' : ''"
                        :disabled="selectedIDs.size === 0"
                        title="Share selected"
                        v-on="on"
                    >
                        <v-icon small>
                            {{ icons.export }}
                        </v-icon>
                    </v-btn>
                </template>
                <v-list dense>
                    <v-list-item @click="shareFavourites('html')">
                        <v-list-item-title>Share with scores (HTML)</v-list-item-title>
                    </v-list-item>
                    <v-list-item @click="shareFavourites('text')">
                        <v-list-item-title>Share as text</v-list-item-title>
                    </v-list-item>
                </v-list>
            </v-menu>
        </div>

        <!-- Place filter bar. Only appears once geo-tagging has produced places
             that actually contain favourites, so it costs nothing for anyone not
             using the feature. -->
        <div
            v-if="placeFilterOptions.length > 0"
            class="tag-filter-bar mb-3"
        >
            <div
                class="d-flex flex-wrap align-center"
                style="gap:6px"
            >
                <span class="caption grey--text mr-1">
                    <v-icon
                        x-small
                        class="pb-1"
                    >{{ icons.mapMarker }}</v-icon>
                    Heard at:
                </span>
                <v-chip
                    v-for="place in placeFilterOptions"
                    :key="place.id"
                    small
                    :color="activePlaceIDs.includes(place.id) ? 'primary' : undefined"
                    :outlined="!activePlaceIDs.includes(place.id)"
                    @click="toggleActivePlace(place.id)"
                >
                    {{ place.name }} <span class="pl-1 caption">{{ place.matchCount }}</span>
                </v-chip>
                <v-btn
                    v-if="activePlaceIDs.length > 0"
                    x-small
                    text
                    @click="activePlaceIDs = []"
                >
                    Clear
                </v-btn>
                <v-spacer />
                <v-btn
                    x-small
                    text
                    color="grey"
                    to="/places"
                >
                    Manage places
                </v-btn>
            </div>
        </div>

        <!-- Filter bar: tune type, key, source, chords and tags on one row, to keep it short.
             Types and keys are picked from a menu rather than laid out as
             chips — with Swedish tunes in the mix there can be dozens of types,
             and every key besides — so only the ACTIVE ones sit in the bar,
             each as a chip closed to remove it. Tags stay as toggle chips.
             Each menu sits in its own element: Vuetify moves the activator out
             beside the menu, and chips coming and going then shuffled the bar. -->
        <div
            v-if="typeFilterOptions.length > 0 || keyFilterOptions.length > 0 || tagChips.length > 0
                || showSourceFilter || chordsCount > 0 || hasActiveChips"
            class="tag-filter-bar mb-3"
        >
            <div
                class="d-flex flex-wrap align-center"
                style="gap:6px"
            >
                <span class="caption grey--text mr-1">Filter:</span>
                <v-chip
                    v-for="type in activeTypes"
                    :key="'type-' + type"
                    small
                    color="primary"
                    close
                    :close-icon="icons.close"
                    @click:close="toggleActiveType(type)"
                >
                    {{ typeLabelFor(type) }}
                </v-chip>
                <v-chip
                    v-for="source in activeSources"
                    :key="'source-' + source"
                    small
                    color="primary"
                    close
                    :close-icon="icons.close"
                    @click:close="toggleActiveSource(source)"
                >
                    {{ sourceLabelFor(source) }}
                </v-chip>
                <v-chip
                    v-for="key in activeKeys"
                    :key="'key-' + key"
                    small
                    color="primary"
                    close
                    :close-icon="icons.close"
                    @click:close="toggleActiveKey(key)"
                >
                    {{ keyLabelFor(key) }}
                </v-chip>
                <div v-if="typeFilterOptions.length > 0">
                    <v-menu
                        v-model="typeMenu"
                        :close-on-content-click="false"
                        offset-y
                        max-height="360"
                        min-width="180"
                    >
                        <template #activator="{ on }">
                            <v-chip
                                small
                                outlined
                                v-on="on"
                            >
                                <v-icon
                                    x-small
                                    left
                                >
                                    {{ icons.plus }}
                                </v-icon>
                                Type
                            </v-chip>
                        </template>
                        <v-list dense>
                            <v-list-item
                                v-for="option in typeFilterOptions"
                                :key="option.value"
                                @click="toggleActiveType(option.value)"
                            >
                                <v-list-item-action class="my-0 mr-3">
                                    <v-icon
                                        small
                                        :color="activeTypes.includes(option.value) ? 'primary' : undefined"
                                    >
                                        {{ activeTypes.includes(option.value) ? icons.checkboxOn : icons.checkboxOff }}
                                    </v-icon>
                                </v-list-item-action>
                                <v-list-item-title>{{ option.label }}</v-list-item-title>
                                <v-list-item-action-text class="ml-3">
                                    {{ option.count }}
                                </v-list-item-action-text>
                            </v-list-item>
                        </v-list>
                    </v-menu>
                </div>
                <div v-if="keyFilterOptions.length > 0">
                    <v-menu
                        v-model="keyMenu"
                        :close-on-content-click="false"
                        offset-y
                        max-height="360"
                        min-width="180"
                    >
                        <template #activator="{ on }">
                            <v-chip
                                small
                                outlined
                                v-on="on"
                            >
                                <v-icon
                                    x-small
                                    left
                                >
                                    {{ icons.plus }}
                                </v-icon>
                                Key
                            </v-chip>
                        </template>
                        <v-list dense>
                            <v-list-item
                                v-for="option in keyFilterOptions"
                                :key="option.value"
                                @click="toggleActiveKey(option.value)"
                            >
                                <v-list-item-action class="my-0 mr-3">
                                    <v-icon
                                        small
                                        :color="activeKeys.includes(option.value) ? 'primary' : undefined"
                                    >
                                        {{ activeKeys.includes(option.value) ? icons.checkboxOn : icons.checkboxOff }}
                                    </v-icon>
                                </v-list-item-action>
                                <v-list-item-title>{{ option.label }}</v-list-item-title>
                                <v-list-item-action-text class="ml-3">
                                    {{ option.count }}
                                </v-list-item-action-text>
                            </v-list-item>
                        </v-list>
                    </v-menu>
                </div>
                <div v-if="showSourceFilter">
                    <v-menu
                        v-model="sourceMenu"
                        :close-on-content-click="false"
                        offset-y
                        max-height="360"
                        min-width="180"
                    >
                        <template #activator="{ on }">
                            <v-chip
                                small
                                outlined
                                v-on="on"
                            >
                                <v-icon
                                    x-small
                                    left
                                >
                                    {{ icons.plus }}
                                </v-icon>
                                Source
                            </v-chip>
                        </template>
                        <v-list dense>
                            <v-list-item
                                v-for="option in sourceFilterOptions"
                                :key="option.value"
                                @click="toggleActiveSource(option.value)"
                            >
                                <v-list-item-action class="my-0 mr-3">
                                    <v-icon
                                        small
                                        :color="activeSources.includes(option.value) ? 'primary' : undefined"
                                    >
                                        {{ activeSources.includes(option.value) ? icons.checkboxOn : icons.checkboxOff }}
                                    </v-icon>
                                </v-list-item-action>
                                <v-list-item-title>{{ option.label }}</v-list-item-title>
                                <v-list-item-action-text class="ml-3">
                                    {{ option.count }}
                                </v-list-item-action-text>
                            </v-list-item>
                        </v-list>
                    </v-menu>
                </div>
                <v-chip
                    v-if="chordsCount > 0 || chordsOnly"
                    small
                    :color="chordsOnly ? 'primary' : undefined"
                    :outlined="!chordsOnly"
                    :aria-pressed="chordsOnly ? 'true' : 'false'"
                    @click="chordsOnly = !chordsOnly"
                >
                    Has chords <span class="pl-1 caption">{{ chordsCount }}</span>
                </v-chip>
                <v-chip
                    v-for="tag in tagChips"
                    :key="tag"
                    small
                    :color="activeTags.includes(tag) ? 'primary' : undefined"
                    :outlined="!activeTags.includes(tag)"
                    @click="toggleActiveTag(tag)"
                    @click.right.prevent="openTagMenu(tag, $event)"
                >
                    {{ tag }}
                </v-chip>
                <v-btn
                    v-if="hasActiveChips"
                    x-small
                    text
                    @click="clearFilterChips"
                >
                    Clear
                </v-btn>
                <v-spacer />
                <v-btn
                    v-if="tagVocabulary.length > 0"
                    x-small
                    text
                    color="grey"
                    @click="manageTagsDialog = true"
                >
                    Manage tags
                </v-btn>
            </div>
        </div>

        <!-- Select all + name filter bar -->
        <div
            v-if="favouriteItems.length > 0"
            class="d-flex align-center px-2 py-1 select-all-bar flex-wrap"
        >
            <v-checkbox
                :input-value="allVisibleSelected"
                :indeterminate="someVisibleSelected && !allVisibleSelected"
                class="ml-2 mr-1 mt-0 pt-0 flex-grow-0"
                hide-details
                @change="toggleSelectAll"
            />
            <span class="caption grey--text text--darken-1 flex-shrink-0">
                {{ allVisibleSelected ? 'Deselect all' : 'Select all' }}
                <template v-if="selectedIDs.size > 0">({{ selectedIDs.size }})</template>
            </span>
            <v-btn
                v-if="selectedIDs.size > 0"
                small
                text
                color="primary"
                class="ml-2"
                title="Add selected tunes to a set"
                @click="addSelectedToSet"
            >
                <v-icon
                    small
                    left
                >
                    {{ icons.addToSet }}
                </v-icon>
                Add to set ({{ selectedIDs.size }})
            </v-btn>
            <v-btn
                v-if="selectedIDs.size > 0"
                small
                text
                color="primary"
                class="ml-1"
                title="Add selected tunes to a session's plan"
                @click="addSelectedToSession"
            >
                <v-icon
                    small
                    left
                >
                    {{ icons.addToSession }}
                </v-icon>
                Add to session ({{ selectedIDs.size }})
            </v-btn>
            <v-menu
                v-model="bulkTagMenu"
                :close-on-content-click="false"
                offset-y
                :disabled="selectedIDs.size === 0"
            >
                <template #activator="{ on }">
                    <v-btn
                        icon
                        small
                        :color="selectedIDs.size > 0 ? 'primary' : 'grey lighten-1'"
                        :disabled="selectedIDs.size === 0"
                        class="ml-2"
                        title="Add tag to selected"
                        v-on="on"
                    >
                        <v-icon small>
                            {{ icons.tagPlus }}
                        </v-icon>
                    </v-btn>
                </template>
                <v-card
                    width="220"
                    @click.stop
                >
                    <v-combobox
                        v-model="bulkTagInput"
                        :items="tagVocabulary"
                        label="Add tag to selected"
                        dense
                        solo
                        flat
                        hide-details
                        autofocus
                        class="px-2 pt-1 pb-1"
                        @change="onBulkTagSelected"
                        @keydown.esc.stop="bulkTagMenu = false"
                    />
                </v-card>
            </v-menu>
            <v-text-field
                v-model="nameFilter"
                placeholder="Search by name or composer…"
                dense
                hide-details
                class="ml-3"
            >
                <!-- Not `clearable`: its cross shows only on hover or focus, and
                     focuses the field, which opens a phone's keyboard. The
                     events stop here because the field focuses itself on them. -->
                <template
                    v-if="nameFilter"
                    #append
                >
                    <v-btn
                        icon
                        small
                        class="name-filter-clear"
                        aria-label="Clear the search text"
                        @mousedown.stop.prevent
                        @mouseup.stop
                        @click.stop="nameFilter = ''"
                    >
                        <v-icon small>
                            {{ icons.close }}
                        </v-icon>
                    </v-btn>
                </template>
            </v-text-field>
        </div>

        <!-- Flat list view -->
        <template v-if="!groupBy">
            <v-list
                v-if="allRows.length > 0"
                class="resultsTable"
            >
                <FavouriteRow
                    v-for="row in visibleRows"
                    :key="row.settingID"
                    :name="row.name"
                    :descriptor="row.descriptor"
                    :alt-name="row.altName"
                    :setting-i-d="row.settingID"
                    :timestamp="row.timestamp"
                    :selected="selectedIDs.has(row.settingID)"
                    :sets="row.sets"
                    :tags="row.tags"
                    :has-chords="row.hasChords"
                    :all-tags="tagVocabulary"
                    :setting="row.setting"
                    :tune-i-d="row.tuneID"
                    :source-url="row.sourceUrl"
                    :recording-count="recordingCount(row.tuneID)"
                    :recording-playing="isRecordingPlaying(row.tuneID)"
                    @playRecording="playRecording($event, row.name)"
                    @favouriteItemClicked="loadFavouriteItem"
                    @addToSet="addFavouriteToSet"
                    @addToSession="addFavouriteToSession"
                    @unstar="removeFavourite"
                    @toggle="toggleSelected"
                    @addTag="addTag"
                    @removeTag="removeTag"
                />
            </v-list>
            <p
                v-else-if="favouriteItems.length > 0"
                class="mt-4 grey--text"
            >
                No favourites match the current filters.
                <v-btn small text color="primary" class="ml-1" @click="clearAllFilters">
                    Clear filters
                </v-btn>
            </p>
        </template>

        <!-- Grouped by tag -->
        <template v-else-if="groupBy === 'tag'">
            <div
                v-for="group in visibleGroups"
                :key="group.tag || '__untagged__'"
                class="mb-2"
            >
                <v-list class="resultsTable">
                    <div class="tag-group-header d-flex align-center px-2 py-1">
                        <v-checkbox
                            :input-value="groupAllSelected(group.rows)"
                            :indeterminate="groupSomeSelected(group.rows) && !groupAllSelected(group.rows)"
                            class="mt-0 pt-0 mr-0 flex-grow-0"
                            hide-details
                            @click.stop="toggleGroupSelect(group.rows)"
                        />
                        <div
                            class="d-flex align-center flex-grow-1 group-collapse-trigger"
                            @click="toggleTagGroup(group.tag)"
                        >
                            <v-icon
                                small
                                class="mr-1"
                            >
                                {{ collapsedTagGroups.has(group.tag) ? icons.chevronRight : icons.chevronDown }}
                            </v-icon>
                            <span class="tag-group-title">{{ group.tag || 'Untagged' }}</span>
                            <span class="ml-1 caption grey--text">({{ group.rows.length }})</span>
                        </div>
                    </div>
                    <template v-if="!collapsedTagGroups.has(group.tag)">
                        <FavouriteRow
                            v-for="row in group.rows"
                            :key="row.settingID"
                            :name="row.name"
                            :descriptor="row.descriptor"
                            :alt-name="row.altName"
                            :setting-i-d="row.settingID"
                            :timestamp="row.timestamp"
                            :selected="selectedIDs.has(row.settingID)"
                            :sets="row.sets"
                            :tags="row.tags"
                            :has-chords="row.hasChords"
                            :all-tags="tagVocabulary"
                            :tune-i-d="row.tuneID"
                            :source-url="row.sourceUrl"
                            :recording-count="recordingCount(row.tuneID)"
                            :recording-playing="isRecordingPlaying(row.tuneID)"
                            @playRecording="playRecording($event, row.name)"
                            @favouriteItemClicked="loadFavouriteItem"
                            @addToSet="addFavouriteToSet"
                            @addToSession="addFavouriteToSession"
                            @unstar="removeFavourite"
                            @toggle="toggleSelected"
                            @addTag="addTag"
                            @removeTag="removeTag"
                        />
                    </template>
                </v-list>
            </div>
        </template>

        <!-- Grouped by date -->
        <template v-else-if="groupBy === 'date'">
            <div
                v-for="group in visibleGroups"
                :key="group.label"
                class="mb-2"
            >
                <v-list class="resultsTable">
                    <div class="tag-group-header d-flex align-center px-2 py-1">
                        <v-checkbox
                            :input-value="groupAllSelected(group.rows)"
                            :indeterminate="groupSomeSelected(group.rows) && !groupAllSelected(group.rows)"
                            class="mt-0 pt-0 mr-0 flex-grow-0"
                            hide-details
                            @click.stop="toggleGroupSelect(group.rows)"
                        />
                        <div
                            class="d-flex align-center flex-grow-1 group-collapse-trigger"
                            @click="toggleDateGroup(group.label)"
                        >
                            <v-icon
                                small
                                class="mr-1"
                            >
                                {{ collapsedDateGroups.has(group.label) ? icons.chevronRight : icons.chevronDown }}
                            </v-icon>
                            <span class="tag-group-title">{{ group.label }}</span>
                            <span class="ml-1 caption grey--text">({{ group.rows.length }})</span>
                        </div>
                    </div>
                    <template v-if="!collapsedDateGroups.has(group.label)">
                        <FavouriteRow
                            v-for="row in group.rows"
                            :key="row.settingID"
                            :name="row.name"
                            :descriptor="row.descriptor"
                            :alt-name="row.altName"
                            :setting-i-d="row.settingID"
                            :timestamp="row.timestamp"
                            :selected="selectedIDs.has(row.settingID)"
                            :sets="row.sets"
                            :tags="row.tags"
                            :has-chords="row.hasChords"
                            :all-tags="tagVocabulary"
                            :tune-i-d="row.tuneID"
                            :source-url="row.sourceUrl"
                            :recording-count="recordingCount(row.tuneID)"
                            :recording-playing="isRecordingPlaying(row.tuneID)"
                            @playRecording="playRecording($event, row.name)"
                            @favouriteItemClicked="loadFavouriteItem"
                            @addToSet="addFavouriteToSet"
                            @addToSession="addFavouriteToSession"
                            @unstar="removeFavourite"
                            @toggle="toggleSelected"
                            @addTag="addTag"
                            @removeTag="removeTag"
                        />
                    </template>
                </v-list>
            </div>
        </template>

        <!-- Grouped by place. A tune heard at three sessions appears under all
             three: that repetition is the answer to "what do we play here", not
             a bug. Same shape as the tag grouping, where a row appears under
             each of its tags. -->
        <template v-else-if="groupBy === 'place'">
            <div
                v-for="group in visibleGroups"
                :key="group.key"
                class="mb-2"
            >
                <v-list class="resultsTable">
                    <div class="tag-group-header d-flex align-center px-2 py-1">
                        <v-checkbox
                            :input-value="groupAllSelected(group.rows)"
                            :indeterminate="groupSomeSelected(group.rows) && !groupAllSelected(group.rows)"
                            class="mt-0 pt-0 mr-0 flex-grow-0"
                            hide-details
                            @click.stop="toggleGroupSelect(group.rows)"
                        />
                        <div
                            class="d-flex align-center flex-grow-1 group-collapse-trigger"
                            @click="togglePlaceGroup(group.key)"
                        >
                            <v-icon
                                small
                                class="mr-1"
                            >
                                {{ collapsedPlaceGroups.has(group.key) ? icons.chevronRight : icons.chevronDown }}
                            </v-icon>
                            <span class="tag-group-title">{{ group.label }}</span>
                            <span class="ml-1 caption grey--text">({{ group.rows.length }})</span>
                        </div>
                    </div>
                    <template v-if="!collapsedPlaceGroups.has(group.key)">
                        <FavouriteRow
                            v-for="row in group.rows"
                            :key="row.settingID"
                            :name="row.name"
                            :descriptor="row.descriptor"
                            :alt-name="row.altName"
                            :setting-i-d="row.settingID"
                            :timestamp="row.timestamp"
                            :selected="selectedIDs.has(row.settingID)"
                            :sets="row.sets"
                            :tags="row.tags"
                            :has-chords="row.hasChords"
                            :all-tags="tagVocabulary"
                            :tune-i-d="row.tuneID"
                            :source-url="row.sourceUrl"
                            :recording-count="recordingCount(row.tuneID)"
                            :recording-playing="isRecordingPlaying(row.tuneID)"
                            @playRecording="playRecording($event, row.name)"
                            @favouriteItemClicked="loadFavouriteItem"
                            @addToSet="addFavouriteToSet"
                            @addToSession="addFavouriteToSession"
                            @unstar="removeFavourite"
                            @toggle="toggleSelected"
                            @addTag="addTag"
                            @removeTag="removeTag"
                        />
                    </template>
                </v-list>
            </div>
        </template>

        <!-- Growth sentinel. Rendering every favourite in one pass is what made
             this view take seconds to appear on an older iPad, so only a budget
             of rows is rendered and this element — sitting directly below the
             last one — grows the budget whenever it scrolls into view. It keeps
             firing until the viewport is full, so a short list still fills in
             immediately. -->
        <div
            v-if="hasMoreRows"
            ref="rowSentinel"
            class="row-sentinel d-flex justify-center py-3 grey--text caption"
        >
            Loading more…
        </div>

        <p
            v-if="favouriteItems.length === 0"
            class="mt-4 grey--text"
        >
            No favourites yet. Star a tune from the results list to save it here.
        </p>

        <v-snackbar
            v-model="snackbar"
            :timeout="3000"
        >
            {{ snackbarText }}
        </v-snackbar>

        <!-- Which session to play a favourite from, when several recorded it -->
        <v-dialog
            v-model="recordingPicker.open"
            max-width="400"
        >
            <v-card>
                <v-card-title class="text-subtitle-1">
                    Play {{ recordingPicker.name }} from…
                </v-card-title>
                <v-list dense>
                    <v-list-item
                        v-for="entry in recordingPicker.entries"
                        :key="entry.sessionId"
                        @click="playRecordingEntry(entry)"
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
                        @click="recordingPicker.open = false"
                    >
                        Cancel
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- Manage tags dialog -->
        <v-dialog
            v-model="manageTagsDialog"
            max-width="360"
        >
            <v-card>
                <v-card-title>Manage tags</v-card-title>
                <v-list dense>
                    <v-list-item
                        v-for="tag in tagVocabulary"
                        :key="tag"
                    >
                        <v-list-item-content>
                            <v-list-item-title>{{ tag }}</v-list-item-title>
                        </v-list-item-content>
                        <v-list-item-action
                            class="flex-row"
                            style="gap:4px"
                        >
                            <v-btn
                                icon
                                x-small
                                @click="openRenameTag(tag)"
                            >
                                <v-icon x-small>
                                    {{ icons.pencil }}
                                </v-icon>
                            </v-btn>
                            <v-btn
                                icon
                                x-small
                                color="red"
                                @click="confirmDeleteTag(tag)"
                            >
                                <v-icon x-small>
                                    {{ icons.delete }}
                                </v-icon>
                            </v-btn>
                        </v-list-item-action>
                    </v-list-item>
                    <v-list-item v-if="tagVocabulary.length === 0">
                        <v-list-item-content class="grey--text">
                            No tags yet.
                        </v-list-item-content>
                    </v-list-item>
                </v-list>
                <v-card-actions>
                    <v-spacer />
                    <v-btn
                        text
                        @click="manageTagsDialog = false"
                    >
                        Close
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- Rename tag dialog -->
        <v-dialog
            v-model="renameTagDialog"
            max-width="320"
        >
            <v-card>
                <v-card-title>Rename tag</v-card-title>
                <v-card-text>
                    <v-text-field
                        ref="renameTagField"
                        v-model="renameTagNew"
                        label="New name"
                        autofocus
                        @keydown.enter="commitRenameTag"
                        @keydown.esc="renameTagDialog = false"
                    />
                </v-card-text>
                <v-card-actions>
                    <v-spacer />
                    <v-btn
                        text
                        @click="renameTagDialog = false"
                    >
                        Cancel
                    </v-btn>
                    <v-btn
                        color="primary"
                        text
                        :disabled="!renameTagNew.trim()"
                        @click="commitRenameTag"
                    >
                        Rename
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>

        <!-- Delete tag confirm dialog -->
        <v-dialog
            v-model="deleteTagDialog"
            max-width="320"
        >
            <v-card>
                <v-card-title>Delete tag?</v-card-title>
                <v-card-text>
                    "{{ deleteTagTarget }}" will be removed from all favourites.
                </v-card-text>
                <v-card-actions>
                    <v-spacer />
                    <v-btn
                        text
                        @click="deleteTagDialog = false"
                    >
                        Cancel
                    </v-btn>
                    <v-btn
                        color="red"
                        text
                        @click="doDeleteTag"
                    >
                        Delete
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-container>
</template>

<script>
import { mdiPlaylistPlus, mdiChevronRight, mdiChevronDown, mdiExport, mdiPencil, mdiDelete, mdiTagMultipleOutline, mdiTagPlusOutline, mdiSort, mdiCalendarMonth, mdiMapMarker, mdiMapMarkerMultipleOutline, mdiClose, mdiPlus, mdiCheckboxMarked, mdiCheckboxBlankOutline, mdiShuffleVariant, mdiCalendarPlus } from '@mdi/js';
import ABCJS from 'abcjs';
import eventBus from '@/eventBus';
import store from '@/services/store';
import { indexSetsBySetting } from '@/js/setMembership.mjs';
import FavouriteRow from '@/components/FavouriteRow';
import utils from '@/js/utils';
import { settingSourceUrl, datasetDisplayName } from '@/js/source.mjs';
import {
    typeOptions, keyOptions, sourceOptions, keyLabel, typeLabel, tuneHasChords, matchesFacets, scopedOptions, shuffleKey,
} from '@/js/favouriteFacets.mjs';
import { windowRows, windowGroups, INITIAL_ROW_BUDGET, ROW_BUDGET_STEP } from '@/js/rowWindow.mjs';
import router from '@/router/index.js';
import { hasSoundIn } from '@/js/mutedAudio.mjs';
import { indexRecordingsByTune, sessionDetections, formatSessionDate } from '@/js/tuneRecordings.mjs';
import { listManifests } from '@/services/sessionAudioStore.js';
import { dropboxState } from '@/services/dropbox.js';
import { playSessionTuneLooped, playerHost, sessionPlayer } from '@/services/sessionPlayerHost.js';
import liveAnalysisService from '@/services/liveAnalysis.js';
import { formatDate } from '@/js/dateFormat.mjs';

const FILTER_STATE_KEY = 'favouritesFilterState';

// How far below the fold the sentinel counts as reached. One screen of
// lookahead, so rows are built before the user scrolls onto them.
const SENTINEL_MARGIN_PX = 600;

function loadPersistedFilterState() {
    try {
        const raw = sessionStorage.getItem(FILTER_STATE_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch (e) {
        return null;
    }
}

export default {
    name: 'FavouritesView',
    components: { FavouriteRow },
    data() {
        const persisted = loadPersistedFilterState() || {};
        return {
            favouriteItems: [],
            selectedIDs: new Set(),
            tuneSets: [],
            activeTags: Array.isArray(persisted.activeTags) ? persisted.activeTags : [],
            activePlaceIDs: Array.isArray(persisted.activePlaceIDs) ? persisted.activePlaceIDs : [],
            activeTypes: Array.isArray(persisted.activeTypes) ? persisted.activeTypes : [],
            activeKeys: Array.isArray(persisted.activeKeys) ? persisted.activeKeys : [],
            activeSources: Array.isArray(persisted.activeSources) ? persisted.activeSources : [],
            chordsOnly: persisted.chordsOnly === true,
            typeMenu: false,
            keyMenu: false,
            sourceMenu: false,
            // Sightings and places, loaded once and refreshed on the event —
            // filtering must not hit IndexedDB per row.
            sightings: [],
            places: [],
            // tuneId → saved sessions with a playable recording of it. Built
            // once per load (tuneRecordings.mjs), never scanned per row.
            recordingsByTune: new Map(),
            // "Which session?" when more than one recorded the tune.
            recordingPicker: { open: false, name: '', entries: [] },
            nameFilter: typeof persisted.nameFilter === 'string' ? persisted.nameFilter : '',
            groupBy: ['tag', 'date', 'place'].includes(persisted.groupBy) ? persisted.groupBy : null,
            collapsedTagGroups: new Set(Array.isArray(persisted.collapsedTagGroups) ? persisted.collapsedTagGroups : []),
            collapsedDateGroups: new Set(Array.isArray(persisted.collapsedDateGroups) ? persisted.collapsedDateGroups : []),
            collapsedPlaceGroups: new Set(Array.isArray(persisted.collapsedPlaceGroups) ? persisted.collapsedPlaceGroups : []),
            manageTagsDialog: false,
            renameTagDialog: false,
            renameTagOld: '',
            renameTagNew: '',
            deleteTagDialog: false,
            deleteTagTarget: null,
            bulkTagMenu: false,
            bulkTagInput: null,
            snackbar: false,
            snackbarText: '',
            sortBy: typeof persisted.sortBy === 'string' ? persisted.sortBy : 'date',
            // How many rows are actually rendered. Grown as the sentinel below
            // the list scrolls into view; see rowWindow.mjs for why.
            rowBudget: INITIAL_ROW_BUDGET,
            sortOptions: [
                { text: 'Date', value: 'date' },
                { text: 'Name', value: 'name' },
                { text: 'Tune type', value: 'type' },
                { text: 'Key', value: 'key' },
                { text: 'Tags', value: 'tags' },
                { text: 'Random', value: 'random' },
            ],
            shuffleSeed: Math.floor(Math.random() * 2 ** 31),
            icons: {
                addToSet: mdiPlaylistPlus,
                addToSession: mdiCalendarPlus,
                export: mdiExport,
                pencil: mdiPencil,
                delete: mdiDelete,
                chevronRight: mdiChevronRight,
                chevronDown: mdiChevronDown,
                groupTag: mdiTagMultipleOutline,
                tagPlus: mdiTagPlusOutline,
                groupDate: mdiCalendarMonth,
                sort: mdiSort,
                shuffle: mdiShuffleVariant,
                mapMarker: mdiMapMarker,
                groupPlace: mdiMapMarkerMultipleOutline,
                close: mdiClose,
                plus: mdiPlus,
                checkboxOn: mdiCheckboxMarked,
                checkboxOff: mdiCheckboxBlankOutline,
            },
        };
    },
    computed: {
        setMemberships() { return indexSetsBySetting(this.tuneSets); },
        // The tune the shared session player is sounding right now, whoever
        // started it — its row shows a pause instead of the ▶.
        playingRecordingTuneID() {
            const playback = playerHost.playback;
            if (!playback || !playback.playing || !playback.detectionId) return null;
            const detection = (playerHost.detections || []).find(d => d.id === playback.detectionId);
            return detection && detection.tuneId !== undefined && detection.tuneId !== null
                ? String(detection.tuneId) : null;
        },
        groupByLabel() {
            if (this.groupBy === 'tag') return 'Grouped by tag';
            if (this.groupBy === 'date') return 'Grouped by date';
            if (this.groupBy === 'place') return 'Grouped by place';
            return 'No grouping';
        },
        groupByIcon() {
            if (this.groupBy === 'date') return this.icons.groupDate;
            if (this.groupBy === 'place') return this.icons.groupPlace;
            return this.icons.groupTag;
        },
        filteredItems() {
            const filtered = this._filterItems();
            const sorted = [...filtered];
            switch (this.sortBy) {
            case 'random':
                sorted.sort((a, b) =>
                    shuffleKey(a.result.settingID, this.shuffleSeed) - shuffleKey(b.result.settingID, this.shuffleSeed));
                break;
            case 'name':
                sorted.sort((a, b) => this.favName(a).localeCompare(this.favName(b)));
                break;
            case 'type':
                sorted.sort((a, b) => {
                    const da = utils.parseDisplayableDescription(a.result.setting) || '';
                    const db = utils.parseDisplayableDescription(b.result.setting) || '';
                    return da.localeCompare(db);
                });
                break;
            case 'key':
                sorted.sort((a, b) => {
                    const ka = (a.result.setting && a.result.setting.mode) || '';
                    const kb = (b.result.setting && b.result.setting.mode) || '';
                    return ka.localeCompare(kb);
                });
                break;
            case 'tags':
                sorted.sort((a, b) => {
                    const ta = (a.tags || []).join(',');
                    const tb = (b.tags || []).join(',');
                    return ta.localeCompare(tb);
                });
                break;
            case 'date':
            default:
                sorted.sort((a, b) => b.timestamp - a.timestamp);
                break;
            }
            return sorted;
        },
        // tuneID -> Set(placeID). Built once per sightings change rather than
        // per row: a favourites list of 200 against a few thousand sightings is
        // otherwise a nested scan on every keystroke in the name filter.
        placeIDsByTune() {
            const map = new Map();
            for (const sighting of this.sightings) {
                if (!sighting.placeID) continue;
                const key = String(sighting.tuneID);
                if (!map.has(key)) map.set(key, new Set());
                map.get(key).add(sighting.placeID);
            }
            return map;
        },
        // Only places that actually contain a favourite, with the count, so the
        // bar never offers a chip that filters to nothing.
        placeFilterOptions() {
            const counts = new Map();
            for (const item of this.favouriteItems) {
                const tuneID = item.result.setting && item.result.setting.tune_id;
                if (!tuneID) continue;
                const placeIDs = this.placeIDsByTune.get(String(tuneID));
                if (!placeIDs) continue;
                for (const placeID of placeIDs) {
                    counts.set(placeID, (counts.get(placeID) || 0) + 1);
                }
            }
            return this.places
                .filter(place => counts.has(place.id))
                .map(place => ({ ...place, matchCount: counts.get(place.id) }))
                .sort((a, b) => b.matchCount - a.matchCount || a.name.localeCompare(b.name));
        },
        // Counted over the current view (all filters but the facet's own).
        typeFilterOptions() {
            return scopedOptions(this._filterItems({ types: [] }), typeOptions, this.activeTypes, this.favouriteItems);
        },
        keyFilterOptions() {
            return scopedOptions(this._filterItems({ keys: [] }), keyOptions, this.activeKeys, this.favouriteItems);
        },
        sourceFilterOptions() {
            return scopedOptions(this._filterItems({ sources: [] }), sourceOptions, this.activeSources, this.favouriteItems);
        },
        // With every favourite from one source there is nothing to choose.
        showSourceFilter() {
            return this.activeSources.length > 0 || sourceOptions(this.favouriteItems).length > 1;
        },
        // How many of the current view have chords, whether or not the filter is on.
        chordsCount() {
            return this._filterItems({ chordsOnly: false }).filter(tuneHasChords).length;
        },
        hasActiveChips() {
            return this.activeTypes.length > 0 || this.activeKeys.length > 0
                || this.activeSources.length > 0 || this.chordsOnly || this.activeTags.length > 0;
        },
        // Tags on the favourites in the current view: the filter chips and
        // tag grouping, which describe what is on screen.
        allTags() {
            const tags = new Set();
            this.filteredItems.forEach(item => (item.tags || []).forEach(t => tags.add(t)));
            return [...tags].sort();
        },
        // The tag chips: those on screen, plus every ACTIVE one even when
        // nothing matches — a filter that is on must always be visible and
        // removable, or an empty list has no explanation.
        tagChips() {
            return [...new Set([...this.allTags, ...this.activeTags])].sort();
        },
        // Every tag in use, whatever is filtered: what can be ADDED to a
        // favourite, renamed or deleted. Reading this from the filtered view
        // emptied the add-tag dropdown whenever the name filter was in use.
        tagVocabulary() {
            const tags = new Set();
            this.favouriteItems.forEach(item => (item.tags || []).forEach(t => tags.add(t)));
            return [...tags].sort();
        },
        allRows() {
            return this.filteredItems.map(item => this._toRow(item));
        },
        // Only a budget of rows is actually rendered; the budget grows as the
        // sentinel below the list scrolls into view. Everything else in this
        // view — selection, select-all, sharing, export — still runs off the
        // full lists above, so an unrendered row is never an excluded one.
        visibleWindow() {
            if (!this.groupBy) return windowRows(this.allRows, this.rowBudget);
            let source;
            if (this.groupBy === 'tag') {
                source = this.tagGroups.map(g => ({ ...g, collapsed: this.collapsedTagGroups.has(g.tag) }));
            } else if (this.groupBy === 'date') {
                source = this.dateGroups.map(g => ({ ...g, collapsed: this.collapsedDateGroups.has(g.label) }));
            } else {
                source = this.placeGroups.map(g => ({ ...g, collapsed: this.collapsedPlaceGroups.has(g.key) }));
            }
            return windowGroups(source, this.rowBudget);
        },
        visibleRows() {
            return this.visibleWindow.rows || [];
        },
        visibleGroups() {
            return this.visibleWindow.groups || [];
        },
        hasMoreRows() {
            return this.visibleWindow.hasMore;
        },
        allVisibleSelected() {
            return this.allRows.length > 0 && this.allRows.every(r => this.selectedIDs.has(r.settingID));
        },
        someVisibleSelected() {
            return this.allRows.some(r => this.selectedIDs.has(r.settingID));
        },
        dateGroups() {
            const byMonth = new Map();
            for (const item of this.filteredItems) {
                const d = new Date(item.timestamp);
                const label = formatDate(d.getTime());
                if (!byMonth.has(label)) byMonth.set(label, []);
                byMonth.get(label).push(item);
            }
            return [...byMonth.entries()].map(([label, items]) => ({
                label,
                rows: items.map(i => this._toRow(i)),
            }));
        },
        // One group per place, ordered by most recently heard there — last
        // night's session first, which is the order someone actually wants when
        // they open this after a session.
        placeGroups() {
            const lastSeenByPlace = new Map();
            for (const sighting of this.sightings) {
                if (!sighting.placeID) continue;
                const seen = lastSeenByPlace.get(sighting.placeID) || 0;
                if ((sighting.timestamp || 0) > seen) lastSeenByPlace.set(sighting.placeID, sighting.timestamp || 0);
            }

            const groups = [];
            // When places are being filtered, group only by those — otherwise
            // selecting one place and grouping by place would still show every
            // other place's (now empty) heading.
            const placesToShow = this.activePlaceIDs.length > 0
                ? this.places.filter(p => this.activePlaceIDs.includes(p.id))
                : this.places;

            for (const place of placesToShow) {
                const items = this.filteredItems.filter(item => {
                    const tuneID = item.result.setting && item.result.setting.tune_id;
                    const placeIDs = tuneID ? this.placeIDsByTune.get(String(tuneID)) : null;
                    return !!placeIDs && placeIDs.has(place.id);
                });
                if (items.length === 0) continue;
                groups.push({
                    key: place.id,
                    label: place.name,
                    lastSeen: lastSeenByPlace.get(place.id) || 0,
                    rows: items.map(i => this._toRow(i)),
                });
            }
            groups.sort((a, b) => b.lastSeen - a.lastSeen);

            // Favourites with no sighting anywhere go last, and only when no
            // place filter is active — under a filter they are precisely what
            // the user asked to exclude.
            if (this.activePlaceIDs.length === 0) {
                const unplaced = this.filteredItems.filter(item => {
                    const tuneID = item.result.setting && item.result.setting.tune_id;
                    const placeIDs = tuneID ? this.placeIDsByTune.get(String(tuneID)) : null;
                    return !placeIDs || placeIDs.size === 0;
                });
                if (unplaced.length > 0) {
                    groups.push({
                        key: '__unplaced__',
                        label: 'Not heard anywhere yet',
                        lastSeen: 0,
                        rows: unplaced.map(i => this._toRow(i)),
                    });
                }
            }
            return groups;
        },
        tagGroups() {
            const tagsToShow = this.activeTags.length > 0 ? this.activeTags : this.allTags;
            const groups = [];
            for (const tag of tagsToShow) {
                const items = this.filteredItems.filter(item => (item.tags || []).includes(tag));
                if (items.length > 0) groups.push({ tag, rows: items.map(i => this._toRow(i)) });
            }
            if (this.activeTags.length === 0) {
                const untagged = this.filteredItems.filter(item => !(item.tags && item.tags.length > 0));
                if (untagged.length > 0) groups.push({ tag: null, rows: untagged.map(i => this._toRow(i)) });
            }
            return groups;
        },
    },
    watch: {
        // Changing the filter, grouping or sort changes what is at the TOP of
        // the list, so the render budget starts again — otherwise a user who
        // had scrolled to row 200 and then typed a name filter would keep
        // paying to render 200 rows of a list that now has three.
        activeTags: { handler() { this._persistFilterState(); this._resetRowBudget(); }, deep: true },
        activePlaceIDs: { handler() { this._persistFilterState(); this._resetRowBudget(); }, deep: true },
        activeTypes: { handler() { this._persistFilterState(); this._resetRowBudget(); }, deep: true },
        activeKeys: { handler() { this._persistFilterState(); this._resetRowBudget(); }, deep: true },
        activeSources: { handler() { this._persistFilterState(); this._resetRowBudget(); }, deep: true },
        chordsOnly() { this._persistFilterState(); this._resetRowBudget(); },
        nameFilter() { this._persistFilterState(); this._resetRowBudget(); },
        groupBy() { this._persistFilterState(); this._resetRowBudget(); },
        sortBy(value) {
            if (value === 'random') this.shuffleSeed = Math.floor(Math.random() * 2 ** 31);
            this._persistFilterState();
            this._resetRowBudget();
        },
        collapsedTagGroups() { this._persistFilterState(); },
        collapsedDateGroups() { this._persistFilterState(); },
        collapsedPlaceGroups() { this._persistFilterState(); },
    },
    created() {
        eventBus.$emit('parentViewActivated');
        this.loadFavourites();
        this.loadTuneSets();
        eventBus.$on('tuneSetsChanged', this.loadTuneSets);
        this.loadPlaces();
        this.loadRecordings();
        eventBus.$on('syncComplete', this.loadFavourites);
        eventBus.$on('sightingsChanged', this.loadPlaces);
        eventBus.$on('liveSessionsChanged', this.loadRecordings);
        eventBus.$on('sessionAudioReplaced', this.loadRecordings);
    },
    mounted() {
        // No IntersectionObserver (a genuinely old browser) means no way to
        // know when the sentinel is reached, so render everything as before —
        // slow, but never a list the user cannot scroll to the end of.
        if (typeof IntersectionObserver === 'undefined') {
            this.rowBudget = Infinity;
            return;
        }
        this._rowObserver = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting)) this._growRowBudget();
        }, { rootMargin: `${SENTINEL_MARGIN_PX}px 0px` });
        this.$nextTick(() => {
            this._observeSentinel();
            this._fillViewport();
        });
    },
    updated() {
        // v-if recreates the sentinel as the budget grows, and the observer
        // only fires on a threshold crossing — a sentinel that stays on screen
        // never crosses anything — so re-observe and top the viewport up.
        this._observeSentinel();
        this._fillViewport();
    },
    beforeDestroy() {
        eventBus.$off('tuneSetsChanged', this.loadTuneSets);
        eventBus.$off('syncComplete', this.loadFavourites);
        eventBus.$off('sightingsChanged', this.loadPlaces);
        eventBus.$off('liveSessionsChanged', this.loadRecordings);
        eventBus.$off('sessionAudioReplaced', this.loadRecordings);
        if (this._rowObserver) this._rowObserver.disconnect();
        this._rowObserver = null;
        this._observedSentinel = null;
    },
    methods: {
        async loadTuneSets() {
            try { this.tuneSets = await store.getTuneSets(); }
            catch (e) { eventBus.$emit('syncError', 'Could not read set membership on this device.'); }
        },
        _resetRowBudget() {
            if (Number.isFinite(this.rowBudget)) this.rowBudget = INITIAL_ROW_BUDGET;
        },
        _observeSentinel() {
            if (!this._rowObserver) return;
            const el = this.$refs.rowSentinel || null;
            if (el === this._observedSentinel) return;
            if (this._observedSentinel) this._rowObserver.unobserve(this._observedSentinel);
            this._observedSentinel = el;
            if (el) this._rowObserver.observe(el);
        },
        // One step per animation frame, so the rows already rendered get painted
        // before the next batch is built. Growing in a tight loop would just
        // reproduce the freeze this exists to remove.
        _growRowBudget() {
            if (this._growScheduled || !this.hasMoreRows || !Number.isFinite(this.rowBudget)) return;
            this._growScheduled = true;
            const raf = (typeof window !== 'undefined' && window.requestAnimationFrame)
                ? window.requestAnimationFrame.bind(window)
                : (cb => setTimeout(cb, 16));
            raf(() => {
                this._growScheduled = false;
                this.rowBudget += ROW_BUDGET_STEP;
            });
        },
        _fillViewport() {
            if (!this.hasMoreRows) return;
            const el = this.$refs.rowSentinel;
            if (!el || !el.getBoundingClientRect) return;
            const viewportHeight = (typeof window !== 'undefined' && window.innerHeight) || 0;
            if (el.getBoundingClientRect().top < viewportHeight + SENTINEL_MARGIN_PX) {
                this._growRowBudget();
            }
        },
        _persistFilterState() {
            try {
                sessionStorage.setItem(FILTER_STATE_KEY, JSON.stringify({
                    activeTags: this.activeTags,
                    activePlaceIDs: this.activePlaceIDs,
                    activeTypes: this.activeTypes,
                    activeKeys: this.activeKeys,
                    activeSources: this.activeSources,
                    chordsOnly: this.chordsOnly,
                    nameFilter: this.nameFilter,
                    groupBy: this.groupBy,
                    sortBy: this.sortBy,
                    collapsedTagGroups: [...this.collapsedTagGroups],
                    collapsedDateGroups: [...this.collapsedDateGroups],
                    collapsedPlaceGroups: [...this.collapsedPlaceGroups],
                }));
            } catch (e) {
                // sessionStorage may be unavailable (private mode, quota); ignore.
            }
        },
        _toRow(item) {
            return {
                name: this.favName(item),
                altName: item.customName ? utils.parseDisplayableName(item.result.displayName) : '',
                descriptor: utils.parseDisplayableDescription(item.result.setting),
                settingID: item.result.settingID,
                timestamp: item.timestamp,
                sets: this.setMemberships[String(item.result.settingID)] || [],
                tags: item.tags || [],
                hasChords: tuneHasChords(item),
                setting: item.result.setting || null,
                // Lifted out of `setting` so the tag-grouped list — which does
                // not bind `setting` (it has no ABC preview) — can still offer
                // the tune-background button.
                tuneID: (item.result.setting && item.result.setting.tune_id) || '',
                sourceUrl: (item.result.setting && item.result.setting.source_url) || '',
            };
        },
        // What the user calls the tune: their own name when they gave one.
        favName(item) {
            return (item.customName && item.customName.trim()) || utils.parseDisplayableName(item.result.displayName);
        },
        loadFavourites() {
            store.getFavourites().then(items => {
                this.favouriteItems = items;
                const existingIDs = new Set(items.map(i => i.result.settingID));
                this.selectedIDs = new Set([...this.selectedIDs].filter(id => existingIDs.has(id)));
                // Drop any activeTags that no longer exist
                const tagSet = new Set();
                items.forEach(i => (i.tags || []).forEach(t => tagSet.add(t)));
                this.activeTags = this.activeTags.filter(t => tagSet.has(t));
                // Same for a type, key or source whose last favourite was removed —
                // it would filter the list with no chip left to clear it.
                const types = new Set(typeOptions(items).map(o => o.value));
                const keys = new Set(keyOptions(items).map(o => o.value));
                if (this.activeTypes.some(t => !types.has(t))) this.activeTypes = this.activeTypes.filter(t => types.has(t));
                if (this.activeKeys.some(k => !keys.has(k))) this.activeKeys = this.activeKeys.filter(k => keys.has(k));
                const sources = new Set(sourceOptions(items).map(o => o.value));
                if (this.activeSources.some(s => !sources.has(s))) this.activeSources = this.activeSources.filter(s => sources.has(s));
                if (this.chordsOnly && !items.some(tuneHasChords)) this.chordsOnly = false;
            });
        },
        cycleGroupBy() {
            // 'place' is skipped entirely when there is nothing to group by —
            // otherwise anyone not using geo-tagging cycles through a mode that
            // can only ever show one "Not heard anywhere yet" heading.
            if (this.groupBy === null) this.groupBy = 'tag';
            else if (this.groupBy === 'tag') this.groupBy = 'date';
            else if (this.groupBy === 'date') this.groupBy = this.placeFilterOptions.length > 0 ? 'place' : null;
            else this.groupBy = null;
        },
        groupAllSelected(rows) {
            return rows.length > 0 && rows.every(r => this.selectedIDs.has(r.settingID));
        },
        groupSomeSelected(rows) {
            return rows.some(r => this.selectedIDs.has(r.settingID));
        },
        toggleGroupSelect(rows) {
            const next = new Set(this.selectedIDs);
            if (this.groupAllSelected(rows)) {
                rows.forEach(r => next.delete(r.settingID));
            } else {
                rows.forEach(r => next.add(r.settingID));
            }
            this.selectedIDs = next;
        },
        toggleSelectAll() {
            const next = new Set(this.selectedIDs);
            if (this.allVisibleSelected) {
                this.allRows.forEach(r => next.delete(r.settingID));
            } else {
                this.allRows.forEach(r => next.add(r.settingID));
            }
            this.selectedIDs = next;
        },
        // Which saved sessions can play each tune, for the ▶ on a row.
        //
        // Playable means this device holds the audio, or Dropbox is connected
        // and may hold it (a session recorded on another device). The offsets
        // on a saved tune only say a recording existed SOMEWHERE, and a ▶ that
        // can only fail is worse than none. Nothing here touches the network.
        async loadRecordings() {
            try {
                const [sessions, manifests] = await Promise.all([
                    store.getLiveSessions(),
                    listManifests(),
                ]);
                const local = new Map(manifests
                    .filter(m => m.segments && m.segments.length)
                    .map(m => [m.sessionId, m]));
                const cloud = dropboxState.enabled && dropboxState.connected;
                this._sessionsById = new Map(sessions.map(s => [s.id, s]));
                this.recordingsByTune = indexRecordingsByTune(sessions,
                                                              id => local.has(id) || cloud,
                                                              (id, tune) => !local.has(id) || hasSoundIn(local.get(id), tune));
            } catch (e) {
                // No ▶ rather than a broken list.
                this.recordingsByTune = new Map();
            }
        },
        recordingCount(tuneID) {
            if (!tuneID) return 0;
            const entries = this.recordingsByTune.get(String(tuneID));
            return entries ? entries.length : 0;
        },
        isRecordingPlaying(tuneID) {
            return !!tuneID && this.playingRecordingTuneID === String(tuneID);
        },
        playRecording(tuneID, name) {
            // The same button stops it: a tap on a playing row pauses, and the
            // tune stays loaded, so the mini player can resume it.
            if (this.isRecordingPlaying(tuneID)) {
                const player = sessionPlayer();
                if (player && player.playing) player.togglePlay();
                return;
            }
            const entries = this.recordingsByTune.get(String(tuneID)) || [];
            if (entries.length === 1) {
                this.playRecordingEntry(entries[0]);
            } else if (entries.length > 1) {
                this.recordingPicker = { open: true, name: name || '', entries };
            }
        },
        // Plays the tune looped, HERE. Opening Session Tools on every tap made
        // listening jumpy — often one just wants to hear it and carry on. The
        // mini player carries it on every page, and Session Tools is handed
        // this session, so opening it (the mini player's label, or the menu)
        // shows the session being played with its speed and volume controls.
        //
        // Playback starts from the tap, so the player can prepare audio while
        // that still counts as a user gesture.
        async playRecordingEntry(entry) {
            this.recordingPicker.open = false;
            const session = this._sessionsById && this._sessionsById.get(entry.sessionId);
            if (!session) return this.showMessage('That session is no longer saved.');

            // Session Tools may be holding an edit to another session that
            // failed to save. Replacing its workspace would lose that edit, so
            // it is left alone — the tune still plays here.
            const workspace = store.state.sessionWorkspace;
            const sameSession = workspace && workspace.session && workspace.session.id === session.id;
            const blocked = workspace && workspace.pending && !sameSession;

            const playing = playSessionTuneLooped({
                sessionId: session.id,
                sessionName: entry.sessionName,
                detections: sessionDetections(session),
                detectionId: entry.detectionId,
            }, { onError: message => this.showMessage(message) });

            if (!blocked) {
                // The session being listened to right now is shown live, never
                // as a stored copy (Session Tools refuses that too: its autosave
                // would write over the edit). Any other session opens as a
                // past session.
                if (session.id === liveAnalysisService.sessionId) store.state.sessionWorkspace = null;
                else if (!sameSession) store.state.sessionWorkspace = { session: { ...session }, detections: null, pending: null };
            }
            const result = await playing;
            if (!result.ok) this.showMessage(result.error);
        },
        showMessage(text) {
            this.snackbarText = text;
            this.snackbar = true;
        },
        formatSessionDate,
        async loadPlaces() {
            if (!store.userSettings.geoTagDetections) {
                this.sightings = [];
                this.places = [];
                return;
            }
            const [sightings, places] = await Promise.all([
                store.getSightings(),
                store.getPlaces(),
            ]);
            this.sightings = sightings;
            this.places = places;
            // A place the user has since deleted must not stay silently active,
            // filtering the list against something no chip can clear.
            const known = new Set(places.map(p => p.id));
            const stillValid = this.activePlaceIDs.filter(id => known.has(id));
            if (stillValid.length !== this.activePlaceIDs.length) this.activePlaceIDs = stillValid;
        },
        toggleActivePlace(placeID) {
            const i = this.activePlaceIDs.indexOf(placeID);
            if (i >= 0) this.activePlaceIDs.splice(i, 1);
            else this.activePlaceIDs.push(placeID);
        },
        // Every filter that is on. The facet menus count with their OWN facet
        // left out, so the caller can replace any of the facet selections.
        _filterItems({
            types = this.activeTypes, keys = this.activeKeys,
            sources = this.activeSources, chordsOnly = this.chordsOnly,
        } = {}) {
            const needle = (this.nameFilter || '').trim().toLowerCase();
            return this.favouriteItems.filter(item => {
                if (this.activeTags.length > 0 && !this.activeTags.every(t => (item.tags || []).includes(t))) return false;
                // OR within type, key and source (a setting has only one of
                // each), AND between them — see favouriteFacets.mjs.
                if (!matchesFacets(item, types, keys, sources, chordsOnly)) return false;
                // OR across places, unlike tags which are AND. Selecting two
                // places means "heard at either" — the useful reading, since a
                // tune heard at *both* of two named pubs is a rare thing to ask
                // for and would usually filter to nothing.
                if (this.activePlaceIDs.length > 0) {
                    const tuneID = item.result.setting && item.result.setting.tune_id;
                    const placeIDs = tuneID ? this.placeIDsByTune.get(String(tuneID)) : null;
                    if (!placeIDs || !this.activePlaceIDs.some(id => placeIDs.has(id))) return false;
                }
                if (needle) {
                    // Name or composer. The composer lives on the saved setting
                    // snapshot; favourites saved before it was indexed have none.
                    const composer = item.result.setting && item.result.setting.composer;
                    // Either name: the user's own, or the database's.
                    const inName = utils.parseDisplayableName(item.result.displayName).toLowerCase().includes(needle)
                        || (item.customName || '').toLowerCase().includes(needle);
                    const inComposer = typeof composer === 'string' && composer.toLowerCase().includes(needle);
                    if (!inName && !inComposer) return false;
                }
                return true;
            });
        },
        reshuffle() {
            this.shuffleSeed = Math.floor(Math.random() * 2 ** 31);
            this._resetRowBudget();
        },
        toggleActiveType(type) {
            const i = this.activeTypes.indexOf(type);
            if (i >= 0) this.activeTypes.splice(i, 1);
            else this.activeTypes.push(type);
        },
        toggleActiveKey(key) {
            const i = this.activeKeys.indexOf(key);
            if (i >= 0) this.activeKeys.splice(i, 1);
            else this.activeKeys.push(key);
        },
        toggleActiveSource(source) {
            const i = this.activeSources.indexOf(source);
            if (i >= 0) this.activeSources.splice(i, 1);
            else this.activeSources.push(source);
        },
        sourceLabelFor(source) {
            return datasetDisplayName(source);
        },
        keyLabelFor(key) {
            return keyLabel(key);
        },
        clearAllFilters() {
            this.clearFilterChips();
            this.activePlaceIDs = [];
            this.nameFilter = '';
        },
        clearFilterChips() {
            this.activeTypes = [];
            this.activeKeys = [];
            this.activeSources = [];
            this.chordsOnly = false;
            this.activeTags = [];
        },
        typeLabelFor(type) {
            return typeLabel(type);
        },
        toggleActiveTag(tag) {
            const i = this.activeTags.indexOf(tag);
            if (i >= 0) this.activeTags.splice(i, 1);
            else this.activeTags.push(tag);
        },
        toggleTagGroup(tag) {
            const next = new Set(this.collapsedTagGroups);
            if (next.has(tag)) next.delete(tag);
            else next.add(tag);
            this.collapsedTagGroups = next;
        },
        togglePlaceGroup(key) {
            const next = new Set(this.collapsedPlaceGroups);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            this.collapsedPlaceGroups = next;
        },
        toggleDateGroup(label) {
            const next = new Set(this.collapsedDateGroups);
            if (next.has(label)) next.delete(label);
            else next.add(label);
            this.collapsedDateGroups = next;
        },
        toggleSelected(settingID) {
            const next = new Set(this.selectedIDs);
            if (next.has(settingID)) next.delete(settingID);
            else next.add(settingID);
            this.selectedIDs = next;
        },
        loadFavouriteItem(settingID) {
            const item = this.favouriteItems.find(f => f.result.settingID === settingID);
            if (item) {
                router.push({
                    name: 'tune',
                    query: {
                        tuneID: item.result.setting.tune_id,
                        settingID: item.result.settingID,
                        displayName: item.result.displayName,
                    }
                });
                eventBus.$emit('childViewActivated');
            }
        },
        removeFavourite(settingID) {
            store.removeFavourite(settingID).then(() => this.loadFavourites());
        },
        async onBulkTagSelected(val) {
            const tag = typeof val === 'string' ? val.trim() : '';
            if (!tag) { this.bulkTagMenu = false; return; }
            for (const id of this.selectedIDs) {
                await store.addTagToFavourite(id, tag);
            }
            this.bulkTagInput = null;
            this.bulkTagMenu = false;
            this.loadFavourites();
        },
        addTag({ settingID, tag }) {
            store.addTagToFavourite(settingID, tag).then(() => this.loadFavourites());
        },
        removeTag({ settingID, tag }) {
            store.removeTagFromFavourite(settingID, tag).then(() => this.loadFavourites());
        },
        openTagMenu(tag) {
            // Right-click on filter chip — quick rename shortcut
            this.openRenameTag(tag);
        },
        openRenameTag(tag) {
            this.renameTagOld = tag;
            this.renameTagNew = tag;
            this.manageTagsDialog = false;
            this.renameTagDialog = true;
        },
        commitRenameTag() {
            if (!this.renameTagNew.trim()) { this.renameTagDialog = false; return; }
            store.renameTag(this.renameTagOld, this.renameTagNew.trim()).then(() => {
                const i = this.activeTags.indexOf(this.renameTagOld);
                if (i >= 0) this.activeTags.splice(i, 1, this.renameTagNew.trim());
                this.renameTagDialog = false;
                this.loadFavourites();
            });
        },
        confirmDeleteTag(tag) {
            this.deleteTagTarget = tag;
            this.manageTagsDialog = false;
            this.deleteTagDialog = true;
        },
        doDeleteTag() {
            store.deleteTag(this.deleteTagTarget).then(() => {
                const i = this.activeTags.indexOf(this.deleteTagTarget);
                if (i >= 0) this.activeTags.splice(i, 1);
                this.deleteTagDialog = false;
                this.deleteTagTarget = null;
                this.loadFavourites();
            });
        },
        addFavouriteToSet(settingID) {
            const item = this.favouriteItems.find(f => String(f.result.settingID) === String(settingID));
            if (item) this.showSetDestination([item]);
        },
        // Same order and same selection as Add to set: the list as sorted on
        // screen, which is the order the plan gets.
        addFavouriteToSession(settingID) {
            const item = this.favouriteItems.find(f => String(f.result.settingID) === String(settingID));
            if (item) eventBus.$emit('showAddToSession', { tunes: [this._sessionTune(item)] });
        },
        _sessionTune(item) {
            return {
                tuneID: item.result.setting && item.result.setting.tune_id,
                settingID: item.result.settingID,
                title: this.favName(item),
                // The database name too, so a detection by it crosses the
                // plan item off.
                aliases: [item.result.displayName],
                dataset: item.result.setting && item.result.setting.dataset,
                setting: item.result.setting,
            };
        },
        addSelectedToSession() {
            const selected = new Set([...this.selectedIDs].map(String));
            const seen = new Set();
            const items = [...this.filteredItems, ...this.favouriteItems].filter(item => {
                const id = String(item.result.settingID);
                if (!selected.has(id) || seen.has(id)) return false;
                seen.add(id); return true;
            });
            if (!items.length) return;
            eventBus.$emit('showAddToSession', { tunes: items.map(item => this._sessionTune(item)) });
        },
        addSelectedToSet() {
            const selected = new Set([...this.selectedIDs].map(String));
            const seen = new Set();
            // Current sort first; include selected items hidden by filters too.
            const items = [...this.filteredItems, ...this.favouriteItems].filter(item => {
                const id = String(item.result.settingID);
                if (!selected.has(id) || seen.has(id)) return false;
                seen.add(id); return true;
            });
            if (items.length) this.showSetDestination(items);
        },
        showSetDestination(items) {
            eventBus.$emit('showAddToSet', { title: items.length === 1 ? items[0].result.displayName : `${items.length} tunes`,
                                             entries: items.map(item => ({ setting_id: item.result.settingID,
                                                                           setting: item.result.setting, display_name: item.result.displayName })),
            });
        },
        shareFavourites(format = 'html') {
            const selected = this.favouriteItems.filter(item => this.selectedIDs.has(item.result.settingID));
            if (selected.length === 0) return;

            const plainText = selected.map((item) => {
                const name = this.favName(item);
                const descriptor = utils.parseDisplayableDescription(item.result.setting);
                const url = settingSourceUrl({
                    tuneID: item.result.setting.tune_id,
                    settingID: item.result.settingID,
                    displayName: item.result.displayName,
                    sourceUrl: item.result.setting.source_url,
                    dataset: item.result.setting.dataset || '',
                });
                return `${name} — ${descriptor}\n${url}`;
            }).join('\n\n');

            if (format === 'text') {
                if (navigator.share) {
                    navigator.share({ title: 'FolkFriend — Shared Tunes', text: plainText });
                } else {
                    const blob = new Blob([plainText], { type: 'text/plain' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'folkfriend-shared-tunes.txt';
                    a.click();
                    URL.revokeObjectURL(url);
                }
                return;
            }

            const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

            const renderItem = (item) => {
                const name = escapeHtml(this.favName(item));
                const descriptor = escapeHtml(utils.parseDisplayableDescription(item.result.setting));
                // Escaped like every other interpolation here. source.mjs
                // already refuses anything but http(s), but this string is a
                // dataset's, and a dataset can be one the user imported — an
                // unescaped href is markup injection into a document they then
                // share with other people.
                const url = escapeHtml(settingSourceUrl({
                    tuneID: item.result.setting.tune_id,
                    settingID: item.result.settingID,
                    displayName: item.result.displayName,
                    sourceUrl: item.result.setting.source_url,
                    dataset: item.result.setting.dataset || '',
                }));
                const svg = this._renderAbcSvg(item.result.setting);
                const tagsHtml = (item.tags && item.tags.length > 0)
                    ? `<p class="tags">${item.tags.map(t => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</p>`
                    : '';
                return `  <div class="tune">
    <h2><a href="${url}">${name}</a></h2>
    ${tagsHtml}<p class="descriptor">${descriptor}</p>
    ${svg}
  </div>`;
            };

            const sections = selected.map(renderItem).join('\n');
            const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>FolkFriend — Shared Tunes</title>
  <style>
    body { font-family: sans-serif; max-width: 600px; margin: 2em auto; }
    .tune { margin: 1.5em 0 1.5em 0; border-top: 1px solid #eee; padding-top: 1em; }
    h2 a { color: #1565C0; text-decoration: none; }
    h2 a:hover { text-decoration: underline; }
    .tags { margin: 0.2em 0 0.5em; display: flex; flex-wrap: wrap; gap: 4px; }
    .tag { background: #e8f0fe; color: #1a56a0; border-radius: 12px; padding: 1px 8px; font-size: 0.8em; }
    .descriptor { margin: 0 0 0.8em; font-style: italic; color: #555; }
    svg { width: 100%; height: auto; }
  </style>
</head>
<body>
  <h1>FolkFriend — Shared Tunes</h1>
${sections}
</body>
</html>`;

            const htmlFile = new File([html], 'folkfriend-shared-tunes.html', { type: 'text/html' });

            // Share as HTML file via native sheet (Web Share API Level 2: macOS PWA / iOS Safari).
            // Falls through to download if the platform doesn't support file sharing.
            if (navigator.canShare && navigator.canShare({ files: [htmlFile] })) {
                navigator.share({ title: 'FolkFriend — Shared Tunes', files: [htmlFile] });
                return;
            }

            // Download fallback for browsers / platforms without file share support.
            const blob = new Blob([html], { type: 'text/html' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'folkfriend-shared-tunes.html';
            a.click();
            URL.revokeObjectURL(url);
        },
        _buildAbcText(setting) {
            const lines = [];
            if (setting.mode) lines.push(`K:${setting.mode}`);
            if (setting.meter) lines.push(`M:${setting.meter}`);
            if (!/^L:/m.test(setting.abc)) lines.push('L:1/8');
            const isPolka = setting.meter === '2/4' || /^M:2\/4/m.test(setting.abc);
            if (isPolka && !/^Q:/m.test(setting.abc)) lines.push('Q:1/4=120');
            lines.push(setting.abc);
            return lines.join('\n');
        },
        _renderAbcSvg(setting) {
            const div = document.createElement('div');
            ABCJS.renderAbc(div, this._buildAbcText(setting), { staffwidth: 540 });
            return div.innerHTML;
        },
    }
};
</script>

<style scoped>
.resultsTable > div:nth-child(odd) {
    background: var(--ff-surface3, #efefef);
}

.tag-group-header {
    background: var(--ff-surface2, #e8e8e8);
    border-radius: 4px 4px 0 0;
    min-height: 36px;
}

.group-collapse-trigger {
    cursor: pointer;
}

.tag-group-title {
    font-weight: 600;
    font-size: 0.95rem;
}

.tag-filter-bar {
    border-bottom: 1px solid var(--ff-border, #e0e0e0);
    padding-bottom: 10px;
}

.select-all-bar {
    border-bottom: 1px solid var(--ff-border, #e0e0e0);
    min-height: 36px;
}
</style>
