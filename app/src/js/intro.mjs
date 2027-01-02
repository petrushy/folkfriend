// The introduction shown the first time the app is opened, and again from
// Settings. Pure, tested by test/intro.test.mjs. The steps are text here and a
// small drawing each in components/IntroDialog.vue, chosen by `id`. They are
// drawings, not screenshots, so a changed page does not make them wrong.

export const INTRO_STEPS = Object.freeze([{
    id: 'search',
    title: 'Find a tune',
    text: 'On the Search page, tap the microphone and play for about ten seconds. FolkFriend lists the tunes that match, with their scores. You can also search by name.',
}, {
    id: 'live',
    title: 'Live view',
    text: 'Shows the score of the tune being played, and changes when the music moves on to another. Tap the clef at the top of any page.',
}, {
    id: 'playback',
    title: 'Hear a tune',
    text: 'Open a tune and press play under the score to hear it as MIDI. You can change the speed, transpose it, and turn down the melody to play along with the chords, if it has any.',
}, {
    id: 'favourites',
    title: 'Favourites',
    text: 'Tap the star on a version of a tune to save it. Under Favourites in the menu you can filter your tunes by type and key.',
}, {
    id: 'tags',
    title: 'Tags',
    text: 'Sort your favourites with tags of your own. Tap the tag symbol beside the star to add one, and tap a tag at the top of Favourites to see only those tunes.',
}, {
    id: 'sessions',
    title: 'Sessions',
    text: 'Under Sessions in the menu, start a session and the app lists the tunes it recognises during the evening. You can also plan the tunes beforehand.',
}, {
    id: 'recordings',
    title: 'Recordings',
    text: 'Turn on Record audio to keep the sound of a session. To keep only one tune, tap the record button in the live view during the session. Play it later from the tune or from Favourites.',
}, {
    id: 'sync',
    title: 'Several devices',
    text: 'Sign in with Google in Settings to have the same favourites, tags, sets and sessions on every device. Recordings are not included: for those, connect your own Dropbox on each device. Both are optional.',
}, {
    id: 'databases',
    title: 'Tune databases',
    text: 'The app starts with tunes from The Session. For Swedish tunes, turn on Folkwiki in Settings. Downloaded databases work without a connection.',
}]);

/**
 * What to remember about the introduction as the app opens: 'due' until it has
 * been finished or skipped, then 'seen'.
 *
 * Only a device the app has never been used on gets it unasked. One that holds
 * anything of the app's was in use before the introduction existed.
 *
 * @param {string|null} stored    the value remembered, if any
 * @param {boolean} usedBefore    the device already holds data of the app's
 */
export function introStatus(stored, usedBefore) {
    if (stored === 'due' || stored === 'seen') return stored;
    return usedBefore ? 'seen' : 'due';
}
