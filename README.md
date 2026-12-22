# RecordCollection

A small offline player for albums, EPs and audiobooks. Plain HTML, CSS and JavaScript with no libraries and no build step.

- The collection is one music folder. Each folder of audio inside it becomes a record (disc folders such as "CD 1" and "CD 2" join their parent), and each audio file at the top level is a record of its own. Records are not added or removed by hand: the app shows what is in the folder.
- Connect: every time the app opens it shows Connect your collection until the music folder is connected. Nothing is shown before that.
- Refresh (top right) reads the folder again: new folders appear, changed ones are updated, and records whose folder has gone are hidden (their listening data is kept in case the folder comes back).
- Media server (optional, instead of a folder): the collection can live on a private server. The app opens straight on the shelf with every record and its cover. Open a record to play it from the server, or choose Download in its menu to store its tracks on the device and play it with no connection. A download mark shows on records that are not fully on the device; they fade when the server cannot be reached. Downloads run one record at a time while the app is open, and Stop downloading keeps the finished tracks. Remove download frees the space and keeps the record on the shelf. Mixes download the same way and share tracks with the records they came from.
- Mixes: records you put together from tracks anywhere in the collection, for example "SummerJamz". Make one from the "..." menu, then add to it with + next to any track in a record's track list, "Add to a mix" in a record's menu, or, with a music folder, "Add tracks from files" in the mix's own menu. In a mix's track list, Edit moves and removes tracks. A mix is marked Mix on the home screen; Edit shows a delete button on mixes only. Mixes hold only where each track is, so they play from the collection.
- Home screen views (grid button, top right): sleeves with the vinyl peeking out (the default), spines on a shelf (thickness from playing time), and a crate to flip through one at a time. Sleeves and shelf come in Small, Medium and Large.
- Font: Sans (the default) or Serif, in the grid button's menu. It applies to titles and track lists.
- Drag to move records: mouse drag on a laptop, press and hold then drag on a phone. In sleeves and on the shelf a record can go on any row and in any spot along it, gaps included; dropping on another sleeve swaps the two, and an empty row appears below the last one while dragging. Each of these views keeps its own arrangement. The crate keeps them in one line.
- Record menu: right-click a record, or press and hold without moving on a phone. Play or continue, play from the start, edit details (kept through a refresh), choose or restore the cover, add to a mix, and export, import or clear that record's listening data. Mixes also have Rename, Add tracks from files and Delete mix.
- Tap a record to open it on the turntable, paused where you left off; Play in its menu starts it straight away. Opening another record stops the one playing. The mini player on the home screen has previous, play and next. Spin while playing, in the grid button's menu, turns the label with the music (faster at higher speeds); it is off to start with.
- Playback: play and pause, previous and next, back 15 seconds and forward 30, scrubbing, shuffle, repeat (record or track), speed from 0.5x to 3x with pitch kept, a sleep timer (minutes, end of chapter or end of track, with a short fade), and volume on a laptop. Lock screen, headphone and keyboard media keys work through the system's media controls.
- On an iPhone, iOS freezes a paused home-screen app within seconds, and Play on the lock screen may then make no sound ([WebKit bug 243258](https://bugs.webkit.org/show_bug.cgi?id=243258)). Opening the app within two minutes of that Play starts the sound again.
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

With a music folder, your audio files are not copied. With a media server, only the records you download are copied to the device. Besides those, the collection stores only the details: titles, track list, playing times, a small cover image, positions, speeds and bookmarks.

How the music folder is reached again depends on the browser:

- Chrome and Edge on a laptop remember the folder. When the app opens, Connect asks the browser for permission to read it again with one tap (choose "Allow on every visit" to connect straight away). Refresh reads it again; "Choose a different music folder" in the "..." menu changes it.
- Safari (Mac and iPhone) and Firefox cannot remember a folder after the app closes; no web page can. Connect asks you to choose the music folder each time the app opens, and Refresh chooses it again. Records, positions, bookmarks and mixes are kept: choosing the folder only gives the app the audio again.

With a media server, choose Use a media server on the Connect screen and type its address once. The address is stored on that device only. The app checks the server each time it opens and when you tap Refresh. New records show straight away under their folder names. Their titles and covers follow from one track each, then the rest of the tracks are read in the background while the app is open, starting with any record you open. The "..." menu shows how many records are left. Reading can take several minutes for a large collection on a slow server; if it is interrupted, it carries on from the last finished record. Until a record has been read, its tracks show their file names and no lengths. A download stays when its files change or go from the server; when they have changed, the record's menu offers the newer version. If the connection drops while a track is playing from the server, it pauses and Play carries on from the same spot.

Mix tracks are found by their place in the folder, then by name and size, so a mix keeps working when the collection is reorganised. A track that cannot be found is skipped with a message and shown faded in the track list.

Each device (and each browser) has its own separate collection.

There is no syncing. To carry positions and bookmarks between phone and laptop, export on one device and import on the other. The "..." menu exports and imports every record; a record's own menu exports and imports just that record. Positions keep whichever is newest; bookmarks are merged. Records are matched by ID, or by title and artist. Mixes are exported too, and importing on another device adds any mix it does not have yet. Exporting everything also saves where each record sits on the shelf and the settings in the grid button's menu (view, size, titles, font and spin). Importing puts it all back, and asks first if this device already has a layout or settings of its own. A layout made on a wide screen is fitted to a narrow one. The file never holds audio.

## Running it

### Laptop

1. Use the hosted copy (below), then in Chrome choose Install, or in Safari choose File > Add to Dock. It then opens as its own app window and works offline.
2. Or serve the folder locally: `python3 -m http.server 8792 -d RecordCollection` and open http://localhost:8792.

Folder links need Chrome or Edge, and an http(s) address rather than a file opened from Finder.

### iPhone

1. Put this folder on any static HTTPS host such as GitHub Pages. It contains only the app code, no audio and no personal data.
2. Open the address in Safari, tap Share, then Add to Home Screen.
3. Launch it from the Home Screen icon and choose your music folder, or use a media server. Choosing a folder needs iOS 18.4 or later. Audio files must be downloaded to the iPhone (On My iPhone, or downloaded in iCloud Drive) to play offline.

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
| `js/files.js` | Connecting the music folder and finding tracks in it |
| `js/server.js` | Listing, playing and downloading tracks from a media server |
| `js/scan.js` | Turns the collection into records and keeps them up to date |
| `js/mixes.js` | Making and editing mixes |
| `js/library.js` | Home screen views and drag to reorder |
| `js/player.js` | Playback, turntable view, mini player, bookmarks, sleep timer |
| `js/app.js` | Start-up, connecting, refresh, covers, export and import |
| `sw.js` | Offline cache for the app files |
| `tools/make_icons.py` | Regenerates the PNG icons in `icons/` |

## Known issues

Both happen on an iPhone when Bookcase, hosted at the same address, is also on the Home Screen. Neither is fixed.

- Tapping the player on the lock screen opens Bookcase instead of this app. It matches [WebKit bug 267810](https://bugs.webkit.org/show_bug.cgi?id=267810).
- Closing Bookcase stops the music playing here. The cause is not known; iOS may be treating the sound as Bookcase's. Leaving Bookcase open in the background should avoid it.

Tried without success: the workaround from that bug report, a bare `id` in `manifest.webmanifest` with the app deleted and added to the Home Screen again (2.17 here, 2.8 in Bookcase).

Still to try:

- Hosting this app at a separate address. Someone in the bug report saw the lock screen problem with apps on different subdomains, so this may not be enough.
- A native iOS wrapper around the same code. It would be an app of its own to iOS, which should fix both, and possibly the lock screen Play problem above.

## Media server

Any server works if it answers over HTTPS (a page served over HTTPS cannot read from plain HTTP), allows this app's address with CORS, and provides:

- `GET /recordcollection`: `{"files": [{"path": "My Album/01 First Song.mp3", "size": 123, "modified": 1700000000000}]}`, with `modified` in milliseconds. Audio and cover images are both listed.
- `GET /recordcollection/<path>`: the file, with `Range` requests supported and `Content-Range` exposed.
