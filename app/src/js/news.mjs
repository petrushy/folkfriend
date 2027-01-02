// The posts on the News page, newest first. Pure, tested by test/news.test.mjs.
//
// They are part of the build, not fetched: they are there offline, and a post
// reaches a device together with the feature it describes.
//
// To add one, put it at the top with the next number as its `id`. The number
// decides what a device has not seen yet, so never reuse or change one.
//   date:  YYYY-MM-DD, the day the feature went live
//   items: { name, text, to }, where `to` is the app page to open, if it has one

export const NEWS = Object.freeze([{
    id: 11,
    date: '2027-01-02',
    title: 'Play along, keep time, stay in tune',
    items: [
        { name: 'Play-along', text: 'When the app plays a tune, turn the melody down to nothing and play it yourself over the metronome, and over the chords where the tune has them. Each part has its own volume.' },
        { name: 'Tuner', to: '/tuner', text: 'Shows how far off you are, and plays the note of each string. It knows fiddle, nyckelharpa, mandolin, bouzouki and more, and offers four temperaments.' },
        { name: 'Metronome', text: 'Tap its icon at the top of any page. It knows the meters in the tune databases, and can speed up by itself while you practise.' },
    ],
}, {
    id: 10,
    date: '2026-12-31',
    title: 'Learn from your session recordings',
    items: [
        { name: 'Follow a recording in the score', text: 'Play a recorded session and the live view marks the line being played. Loop a tune or slow it down from there.' },
        { name: 'Long recordings as MP3', text: 'Import a long recording as MP3 to save space and make it possible to follow in the score.' },
        { name: 'Silent microphone', text: 'The app now says when the microphone delivers no sound, and which microphone it is.' },
        { name: 'Quicker live view', text: 'A clear match shows its score sooner.' },
    ],
}, {
    id: 9,
    date: '2026-11-30',
    title: 'Plan a session, and play in the dark',
    items: [
        { name: 'Plan ahead', to: '/session-analysis', text: 'Make a list of tunes and sets before the session. Each one is crossed off once it has been played. You can also continue a session you closed.' },
        { name: 'Colour themes', to: '/settings', text: 'Warm, Dim and Dark join the original Light look.' },
        { name: 'Live view from anywhere', text: 'Tap the clef at the top of any page.' },
        { name: 'Your own tune names', text: 'Tap the pencil beside a tune\'s title to call it what you call it.' },
    ],
}, {
    id: 8,
    date: '2026-11-15',
    title: 'Sets, and a score that follows you',
    items: [
        { name: 'Sets', to: '/sets', text: 'Put tunes together in order, with the key and version you play, and see all the scores on one page.' },
        { name: 'Played in sets with', text: 'On a tune from The Session, see which tunes others often play with it.' },
        { name: 'Follow', text: 'Tap Follow on a score and play. The app listens and keeps your line in view.' },
        { name: 'A whole session as one MP3', text: 'Export an evening\'s recording as a single file.' },
    ],
}, {
    id: 7,
    date: '2026-10-17',
    title: 'More from your favourites',
    items: [
        { name: 'Filter by type and key', to: '/favourites', text: 'Show only your jigs in D major, for example, or sort at random to choose what to practise.' },
        { name: 'Hear it from the session', text: 'Play a favourite from the session where you recorded it.' },
        { name: 'Transpose', text: 'Move a tune up or down by up to 12 semitones. Both the score and the sound change.' },
    ],
}, {
    id: 6,
    date: '2026-09-25',
    title: 'Record your sessions',
    items: [
        { name: 'Recording', to: '/session-analysis', text: 'Keep the sound of a session and jump straight to any tune the app recognised. It is off until you turn it on in Settings.' },
        { name: 'Slow it down', text: 'Play a recording slower without changing its pitch.' },
        { name: 'Import a recording', text: 'Open a recording made elsewhere and get its list of tunes.' },
        { name: 'Dropbox', to: '/settings', text: 'Back up your recordings to your own Dropbox.' },
    ],
}, {
    id: 5,
    date: '2026-08-22',
    title: 'Where you heard it, and the story behind it',
    items: [
        { name: 'Places', to: '/places', text: 'Remember where each tune was heard, and see it on a map. It is off until you turn it on in Settings.' },
        { name: 'Background notes', text: 'A short AI-written note on a tune\'s origin and history. This needs your own Anthropic API key, added in Settings.' },
        { name: 'Choose your databases', to: '/settings', text: 'Decide which tune databases are saved on your device and searched.' },
    ],
}, {
    id: 4,
    date: '2026-07-26',
    title: 'The live view',
    intro: 'Put the phone on the table and see the score of the tune being played. When the music moves on to another tune, so does the score.',
    items: [],
}, {
    id: 3,
    date: '2026-04-16',
    title: 'Swedish tunes from Folkwiki',
    intro: 'FolkFriend can now search Folkwiki as well as The Session. Tunes show their composer and origin where these are known, and link back to their source. On a new device, turn Folkwiki on in Settings first.',
    items: [],
}, {
    id: 2,
    date: '2026-04-14',
    title: 'Your tunes on every device',
    items: [
        { name: 'Sign in with Google', to: '/settings', text: 'Your favourites follow you between phone, tablet and computer. Signing in is optional.' },
        { name: 'Tags', to: '/favourites', text: 'Sort your favourites with your own tags.' },
        { name: 'See the note being played', text: 'The score marks each note as the app plays it, and you can change the tempo as it plays.' },
        { name: 'Playback without a connection', text: 'The instrument sounds are now part of the app.' },
    ],
}, {
    id: 1,
    date: '2026-03-22',
    title: 'A new branch of FolkFriend',
    intro: 'FolkFriend was created by Tom Wyllie: play a tune, and it finds the name and the score. This version builds on that and is developed separately, by Petrus Hyvönen. These were the first additions.',
    items: [
        { name: 'Favourites', to: '/favourites', text: 'Star a tune, in the version you like, and share your list.' },
        { name: 'Tempo', text: 'Play a tune slower or faster with a slider.' },
        { name: 'Backup', to: '/settings', text: 'Export your data to a file and import it again.' },
    ],
}]);

/** What a stored value says was the last post seen, or null if it says nothing. */
export function parseSeen(raw) {
    return /^\d+$/.test(raw || '') ? Number(raw) : null;
}

/**
 * The posts this device has not shown. A device that has never opened the page
 * gets only the newest: the older ones are history, not news.
 */
export function unseenPosts(posts, seen) {
    return seen === null ? posts.slice(0, 1) : posts.filter(p => p.id > seen);
}
