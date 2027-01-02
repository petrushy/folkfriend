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
    title: 'Play-along, tuner and metronome',
    items: [
        { name: 'Loop', text: 'Loop under a score repeats the whole tune. Choose A or B to repeat that part, or tap the first and last bar in the score to repeat only those.' },
        { name: 'Loop in a recording', text: 'If a saved session has a recording of the tune, choose Recording on the tune\'s page. Tap Start here and End here while it plays to repeat what is between them.' },
        { name: 'Count-in', text: 'Under Sound: one bar of clicks before a tune or set starts. It is not repeated in a loop.' },
        { name: 'Sound is remembered', text: 'The volumes of melody, chords and metronome, and the count-in, now apply to all tunes and sets and are kept until you change them. Speed is still set for each tune, and kept for favourites.' },
        { name: 'New controls', text: 'The controls of a tune are now in one row at the bottom of the screen. Volumes, transposing and your instrument are under Sound, and the speed is under Speed.' },
        { name: 'Play a whole set', to: '/sets', text: 'A set now has the same controls as a tune: play, restart, loop the set or one of its tunes, follow, speed, sound and full screen. Speed applies to the whole set. Play it from the score or, if a saved session has a recording of all its tunes, from that recording.' },
        { name: 'Play a set in a session', to: '/session-analysis', text: 'In a recorded session, the play button on a set\'s heading plays the recording of that set and stops after its last tune.' },
        { name: 'Similar tunes', text: 'On a tune\'s page, find it in the other tune databases you use, by name and by melody in any key. Tunes in its own database with almost the same melody under another name are listed too. Search results now show which database each tune is from.' },
        { name: 'Sets in a session', to: '/session-analysis', text: 'In a session\'s tune list each set now has a frame around it, with its heading at the top. Each tune shows its type and length on one line. A new type of tune after a short pause now starts a new set, and so does a long gap.' },
        { name: 'Play-along', text: 'When the app plays a tune as MIDI and the tune has chords, you can turn down the melody and practise it over the chords.' },
        { name: 'Follow', text: 'Follow under a score now also works when the app plays the tune as MIDI: it marks the line as well as the note.' },
        { name: 'Tuner', to: '/tuner', text: 'In the menu. Equal temperament, pure fifths, just intonation or quarter-comma meantone.' },
        { name: 'Metronome', text: 'Tap its icon at the top of any page. It knows the meters in the tune databases, and can speed up by itself while you practise.' },
        { name: 'Filter by source and chords', to: '/favourites', text: 'Show only the favourites from one tune database, or only those with chords. A chord symbol marks them in the list.' },
        { name: 'Preferred source', to: '/settings', text: 'With more than one tune database turned on, choose which one comes first when two tunes match almost equally well.' },
        { name: 'Back arrow', text: 'Goes to the page you came from, and never out of the app. The menu is now on every page.' },
        { name: 'Favourites', to: '/favourites', text: 'A favourite opens with its own version at the top of the screen, and going back returns to the same place in the list.' },
        { name: 'Dropbox status', to: '/settings', text: 'Settings shows whether you are signed in to Dropbox and how many recordings are backed up. A session shows how far its upload is and when its copy was last checked.' },
        { name: 'Space in Dropbox', to: '/settings', text: 'Settings lists the recordings in your Dropbox with their size, also from sessions you have deleted. Delete those you do not need.' },
        { name: 'Introduction', to: '/settings', text: 'The main features in short steps. Shown on a new device, and opened from Settings.' },
    ],
}, {
    id: 10,
    date: '2026-12-31',
    title: 'Session recordings in the live view',
    items: [
        { name: 'Follow a recording in the score', text: 'Play a recorded session and the live view marks the line being played. Loop a tune or slow it down from there.' },
        { name: 'Long recordings as MP3', text: 'Import a long recording as MP3 to save space and make it possible to follow in the score.' },
        { name: 'Silent microphone', text: 'The app now says when the microphone delivers no sound, and which microphone it is.' },
        { name: 'Quicker live view', text: 'A clear match shows its score sooner.' },
    ],
}, {
    id: 9,
    date: '2026-11-30',
    title: 'Session plans and colour themes',
    items: [
        { name: 'Plan ahead', to: '/session-analysis', text: 'Make a list of tunes and sets before the session. Each one is crossed off once it has been played. You can also continue a session you closed.' },
        { name: 'Colour themes', to: '/settings', text: 'Light, Warm, Dim and Dark, chosen in Settings.' },
        { name: 'Live view from anywhere', text: 'Tap the clef at the top of any page.' },
        { name: 'Your own tune names', text: 'Tap the pencil beside a tune\'s title to give it your own name.' },
    ],
}, {
    id: 8,
    date: '2026-11-15',
    title: 'Sets, and following the score',
    items: [
        { name: 'Sets', to: '/sets', text: 'Put tunes together in order, with the key and version you play, and see all the scores on one page.' },
        { name: 'Played in sets with', text: 'On a tune from The Session, see which tunes others often play with it.' },
        { name: 'Follow', text: 'Tap Follow on a score and play. The app listens and keeps your line in view.' },
        { name: 'A whole session as one MP3', text: 'Export an evening\'s recording as a single file.' },
    ],
}, {
    id: 7,
    date: '2026-10-17',
    title: 'Favourites: filters, recordings and transposing',
    items: [
        { name: 'Filter by type and key', to: '/favourites', text: 'For example, only jigs in D major. Favourites can also be sorted at random.' },
        { name: 'Hear it from the session', text: 'Play a favourite from the session where you recorded it.' },
        { name: 'Transpose', text: 'Move a tune up or down by up to 12 semitones. Both the score and the sound change.' },
    ],
}, {
    id: 6,
    date: '2026-09-25',
    title: 'Session recording',
    items: [
        { name: 'Recording', to: '/session-analysis', text: 'Record the sound of a session and play it from any tune the app recognised. Off by default; turn it on in Settings.' },
        { name: 'Slow it down', text: 'Play a recording slower without changing its pitch.' },
        { name: 'Import a recording', text: 'Open a recording made elsewhere and get its list of tunes.' },
        { name: 'Dropbox', to: '/settings', text: 'Back up your recordings to your own Dropbox.' },
    ],
}, {
    id: 5,
    date: '2026-08-22',
    title: 'Places, background notes and tune databases',
    items: [
        { name: 'Places', to: '/places', text: 'Saves where each tune was heard and shows it on a map. Off by default; turn it on in Settings.' },
        { name: 'Background notes', text: 'A short AI-written note on a tune\'s origin and history. This needs your own Anthropic API key, added in Settings.' },
        { name: 'Choose your databases', to: '/settings', text: 'Decide which tune databases are saved on your device and searched.' },
    ],
}, {
    id: 4,
    date: '2026-07-26',
    title: 'The live view',
    intro: 'Shows the score of the tune being played, and changes when the music moves on to another tune.',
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
    title: 'Sign-in, tags and playback',
    items: [
        { name: 'Sign in with Google', to: '/settings', text: 'Keeps your favourites the same on phone, tablet and computer. Optional.' },
        { name: 'Tags', to: '/favourites', text: 'Sort your favourites with your own tags.' },
        { name: 'See the note being played', text: 'The score marks each note as the app plays it, and you can change the tempo as it plays.' },
        { name: 'Playback without a connection', text: 'The instrument sounds are now part of the app.' },
    ],
}, {
    id: 1,
    date: '2026-03-22',
    title: 'FolkFriend, developed further',
    intro: 'FolkFriend was created by Tom Wyllie: play a tune, and it finds the name and the score. He released it as open source, which is what makes this version possible. It builds on his work and is developed further by Petrus Hyvönen. These were the first additions.',
    items: [
        { name: 'Favourites', to: '/favourites', text: 'Star a tune in a particular version, and share the list.' },
        { name: 'Tempo', text: 'Play a tune slower or faster with a slider.' },
        { name: 'Backup', to: '/settings', text: 'Export your data to a file and import it again.' },
        { name: 'Open source', to: '/help', text: 'This version is open source too, under the same licence (GPL-3.0). Both source codes are linked from About.' },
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
