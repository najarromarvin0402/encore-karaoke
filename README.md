# MJN KaraOK

A home karaoke player that runs in the browser and installs as an app on a PC, phone or tablet.

**Open it:** https://najarromarvin0402.github.io/encore-karaoke/

## What it does

- Plays your own songs: MIDI and KAR files, MP3 and other music files (with `.lrc` lyrics), and video files.
- Gives every song a five-digit number. Type the number, use the number pad, or search, then reserve songs into a queue.
- Shows the lyrics and colours them as they are sung, with key and tempo controls, bass and treble.
- Plays YouTube karaoke videos on the stage through YouTube's own player.
- Looks up timed lyrics for your music files from [LRCLIB](https://lrclib.net).
- Includes a song maker: paste the lyrics, then tap them in time with the music.
- Keeps favorites, a history of what you sang, and playlists.
- Has a mixer for MIDI and KAR songs: bass guitar, drums, melody guide and the rest of the band, echo, and a fader with mute and solo for every instrument.
- Shows a score after each song: for fun, or a real one from your microphone that checks your pitch against the melody of MIDI and KAR songs.
- Microphone level and echo, your voice on the speakers, and replays of the last three songs you sang.
- Turns a phone, tablet or laptop into the remote: scan the code on the screen to search, reserve, skip, change key, tempo and volume, add a YouTube link, or send a message to the screen.
- Reads your songs from a Google Drive folder, so every device shows the same songbook (see below).
- Songbook built for big collections: search ignores accents and capitals and takes words in any order, best matches first; browse by first letter, sort by number, title or artist, or open the Artists list.
- Full screen with the F key or the button (also from the phone remote); optionally goes full screen by itself while singing (on by default on TVs).
- Shows the remote's QR code and code in a corner of the stage, so a disconnected phone can scan again at any time.
- Says each number aloud as it is typed, plays a clap after each song, and builds suspense with a drum roll before the score.
- Remembers each song's key, tempo and lyric timing (the Lyrics control, or [ and ]) and uses them the next time it is sung.
- A full Mixer: vertical faders for bass, drums, melody and others; bass boost, treble and echo; a fader with mute and solo for every instrument channel of the song; two microphones, each with its own device, left/right input, level, echo and mute, and a switch to put the mics on the speakers.
- Two instrument banks to choose from: Standard (GeneralUser GS, 8 MB) and Rich (MuseScore General / MS Basic, 51 MB, downloaded the first time it is chosen).
- Shows a suggested song to sing next (number, title and artist) on the waiting screen and near the end of a song when nobody has reserved one.
- Phone remote for guests: search, reserve and add YouTube songs. Play, pause, skip, key, tempo, volume, the queue and messages need the admin password set on the screen (Phone remote → Admin password).
- Voices that sing along: the melody guide can be sung by a voice ("aah" or "ooh"); a song can have a singer's vocal track (⋯ menu → Add a vocal track, or a file named like `Song (vocal).mp3` beside `Song.mid`, also in the Drive folder); and the voice from a replay can be kept as a duet partner that sings along next time. Vocals and Duet have their own faders in the Mixer. They follow the song's time and tempo but not a key change.
- The songbook opens on Popular: favourite Filipino videoke songs found in your songbook. Pinoy, International and Others sort every song by its artist and the language of its title (on the phone remote too).
- Song drive (Android TV app): a USB drive with a `songs` folder (and `bgv.mp4`) fills the songbook and plays straight from the drive, with no key and no internet. Format the drive as exFAT.
- Nicknames: each phone gives a nickname once; the screen shows who reserved the song being sung (top) and the next three reservations with their names (bottom).
- A Vocal button (and the V key, and on the remote for admins): turns the song's vocal track on and off, or, for a MIDI/KAR song without one, has a voice sing the melody.
- Voice effects for each microphone: Echo, Big echo, Studio, Hall and Stadium.
- Lets you choose the lyric font, size and colours, the count-in, the app colours, and your own pictures or videos behind the lyrics.

Songs you add stay on your device. Nothing is uploaded.

## Install

Open the link above in Chrome or Edge and choose **Install as app** in the app's header, or use the browser's install button in the address bar. On an Android phone or tablet, choose **Add to Home screen** from the browser menu.

## Songs from Google Drive

Keep your song files in one Google Drive folder and the app lists them on every device. A song is copied to the device the first time it is sung, so it plays without the internet after that.

1. **Make the folder.** Put your songs in a folder in Google Drive (folders inside it are read too). Open Share, set General access to "Anyone with the link", and copy the link. People can only open the folder if they have that link.
2. **Make a free Google key.** Go to [console.cloud.google.com](https://console.cloud.google.com), sign in, and create a project (any name; no billing is needed for this).
3. In "APIs & Services", open the Library, find **Google Drive API** and press Enable.
4. In "APIs & Services" → Credentials, choose Create credentials → **API key**, and copy the key.
5. **Lock the key to this app** (recommended): edit the key, set the website restriction to `https://najarromarvin0402.github.io/*`, and the API restriction to Google Drive API.
6. In MJN KaraOK, open **Add songs → Set up Google Drive**, paste the folder link and the key, and press "Save and check for songs". Do this once on each device.

**On a TV, skip the typing.** Set up Google Drive on your phone first (or paste the link and key into the phone remote's Add tab). Then open Phone remote on the TV, connect the phone, and press "Send my Drive setup to the screen". Press Allow on the TV.

Google's menu names change now and then; look for the nearest match.

File names:

- `Artist - Title.mid` (or `.kar`, `.mp3`, `.mp4` and so on) fills in the artist and title.
- A `.lrc` lyrics file with the same name as a music file, in the same folder, is attached to it.
- Start a name with five digits, such as `20015 - Artist - Title.kar`, and the song keeps that number on every device.

- Name a video `bgv.mp4` and it plays behind the lyrics of every song, and on the waiting screen, on every device. It is not listed as a song.

The app checks the folder each time it opens. Deleting a Drive song from the songbook hides it on that device only; it does not touch your Drive.

## Find karaoke videos on YouTube

Type a title in the songbook search (or under Add songs, or on the phone remote) and choose "Find … karaoke on YouTube". Pick a video and it is added to the songbook and reserved. It plays in YouTube's own player and needs the internet.

This uses the same Google key as the Drive folder. Switch it on once:

1. In Google Cloud, with your project selected, open **APIs & Services → Library**, find **YouTube Data API v3** and press Enable.
2. Open **APIs & Services → Credentials**, edit your key, and under API restrictions tick **YouTube Data API v3** as well as Google Drive API. Save.

Google gives each project a daily allowance of searches. When it runs out, searching stops until the next day; songs already added keep working.

## Credits

- Instrument sounds: GeneralUser GS by S. Christian Collins (`LICENSE-GeneralUserGS.txt`).
- MIDI playback: SpessaSynth by Spessasus, Apache-2.0 (`LICENSE-spessasynth.txt`).
- When a remote cannot open a direct line to the screen, it talks through a public message service instead (`relay.js`; the free public MQTT brokers run by EMQX, HiveMQ and Mosquitto). Messages are encrypted with a key made from the remote code.
- Rich instruments: MS Basic (MuseScore_General) by S. Christian Collins, from FluidR3 by Frank Wen and FluidR3Mono by Michael Cowgill, MIT (`vendor/LICENSE-MSBasic-soundfont.md`).
- Phone remote connection: PeerJS, MIT (`vendor/LICENSE-peerjs.txt`); QR code: qrcode-generator by Kazuhiko Arase, MIT.
- Fallback synth: webaudio-tinysynth by g200kg, Apache-2.0 (`vendor/LICENSE-webaudio-tinysynth.txt`).
- The two practice songs are traditional tunes, arranged for this app.
