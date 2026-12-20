# RecordCollection

A small offline player for albums, EPs and audiobooks. Plain HTML, CSS and JavaScript with no libraries and no build step.

- A record is a set of tracks: add a folder (it becomes one record) or pick several files at once. On a laptop you can also drop folders or files anywhere on the collection; each dropped folder becomes its own record.
- Home screen views (grid button, top right): sleeves with the vinyl peeking out (the default), spines on a shelf (thickness from playing time), and a crate to flip through one at a time. Sleeves and shelf come in Small, Medium and Large.
- Drag to move records: mouse drag on a laptop, press and hold then drag on a phone.
- Record menu: right-click a record, or press and hold without moving on a phone. Play or continue, play from the start, edit details, choose or restore the cover, find files, keep a copy on this device, export, import or clear that record's listening data, or remove it.
- Tap a record to play it on the turntable. The label spins with the music (faster at higher speeds) and the tone arm moves in through each track.
- Playback: play and pause, previous and next, back 15 seconds and forward 30, scrubbing, shuffle, repeat (record or track), speed from 0.5x to 3x with pitch kept, a sleep timer (minutes, end of chapter or end of track, with a short fade), and volume on a laptop. Lock screen, headphone and keyboard media keys work through the system's media controls.
- Chapters: audiobooks with chapter marks (M4B and M4A chapter tracks, Nero chapters, MP3 ID3 CHAP frames, Vorbis CHAPTER tags) show their chapters under the track. Previous and next move by chapter inside such a file.
- Bookmarks: per record, with an optional note. The list in the Tracks and Bookmarks panel jumps straight to each one.
- Where you left off: every record keeps its own track, position and speed. The last record is ready in the mini player the next time the app opens.
- Covers: taken from the files' own artwork, or a cover.jpg, folder.jpg or front.jpg in the folder. Tap Edit, then tap a record to choose any image instead; the record menu can restore the original.

## Keyboard

| Key | Action |
| --- | --- |
| Space | Play or pause |
| Right, L | Forward 30 seconds |
| Left, J | Back 15 seconds |
| Shift+Right, N | Next track or chapter |
| Shift+Left, P | Previous track or chapter |
| B | Bookmark this spot |
| T / M | Tracks / bookmarks |
| [ and ] | Slower / faster |
| Up and Down | Volume |
| S / R | Shuffle / repeat |
| Esc | Close panel, then back to the collection |

## Audio formats

Whatever the browser can play: MP3, AAC and ALAC in M4A, M4B, FLAC, WAV, AIFF, Ogg Vorbis, Opus and WebM. Safari plays AIFF, CAF and ALAC; Chrome plays Ogg and Opus everywhere. A track the browser cannot play is skipped with a message.

## Where things are stored

Your audio files are not copied. The collection stores only the details: titles, track list, playing times, a small cover image, positions, speeds and bookmarks.

How a record finds its files again depends on the browser:

- Chrome and Edge on a laptop keep a link to the folder or files. After the app is reopened the browser may ask once for permission to read the folder again (choose "Allow on every visit" to stop it asking).
- Safari (Mac and iPhone) and Firefox cannot keep links to files after the app closes; no web page can. After reopening, a bar on the home screen offers Reconnect: pick the folder that holds all your records (for example your Music folder) and every record inside it is found again in one go. Playing a record that is not connected asks the same way, and picking the top folder there reconnects the others too. Tracks are matched by folder and name, then by name and size. Keep your records in one top-level folder to make this a single tap per launch.
- To skip that step for a record, choose "Keep a copy on this device" from its menu. That copies its audio into the app's own storage so it always plays offline; "Remove the copy on this device" frees the space again.

Removing a record deletes only its details, listening data and any copy kept on the device. Each device (and each browser) has its own separate collection.

There is no syncing. To carry positions and bookmarks between phone and laptop, export on one device and import on the other. The "..." menu exports and imports every record; a record's own menu exports and imports just that record. Positions keep whichever is newest; bookmarks are merged. Records are matched by ID, or by title and artist. The exported file holds listening data only, never audio.

## Running it

### Laptop

1. Use the hosted copy (below), then in Chrome choose Install, or in Safari choose File > Add to Dock. It then opens as its own app window and works offline.
2. Or serve the folder locally: `python3 -m http.server 8792 -d RecordCollection` and open http://localhost:8792.

Folder links need Chrome or Edge, and an http(s) address rather than a file opened from Finder.

### iPhone

1. Put this folder on any static HTTPS host such as GitHub Pages. It contains only the app code, no audio and no personal data.
2. Open the address in Safari, tap Share, then Add to Home Screen.
3. Launch it from the Home Screen icon and tap + to add a record. On iOS 18.4 and later you can pick a whole folder; on earlier versions, choose Add files and select all of the record's files. Audio files must be downloaded to the iPhone (On My iPhone, or downloaded in iCloud Drive) to play offline.

## Updates

With each change, bump `RC.VERSION` in `js/util.js` and `CACHE` in `sw.js`; devices only download a new version when `sw.js` changes. The next launch with a connection downloads it in the background, and the launch after that uses it. The collection and listening data are kept through updates.

## Files

| Path | Contents |
| --- | --- |
| `index.html` | Page structure |
| `css/app.css` | Collection views, vinyl, turntable, panels |
| `js/util.js` | Helpers, icons, settings, menus |
| `js/db.js` | IndexedDB storage |
| `js/tags.js` | Reads tags, cover art and chapters from audio files |
| `js/files.js` | Picking, linking and finding files; copies kept on the device |
| `js/library.js` | Home screen views and drag to reorder |
| `js/player.js` | Playback, turntable view, mini player, bookmarks, sleep timer |
| `js/app.js` | Start-up, adding records, covers, export and import |
| `sw.js` | Offline cache for the app files |
| `tools/make_icons.py` | Regenerates the PNG icons in `icons/` |
