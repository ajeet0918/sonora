# Sonora 🎵

A dark, glossy music player — Spotify-style UI powered by the free JioSaavn API,
with a YouTube (yt-dlp) fallback on desktop. No accounts, no ads, no npm dependencies.

![Sonora home](docs/screenshot.png)

## Download

| Platform | Get it |
|---|---|
| **Android** | **[Download Sonora-v1.0.apk](https://github.com/ajeet0918/sonora/raw/main/Sonora-v1.0.apk)** — tap the link on the phone, install directly (allow "unknown sources"). No server, no PC needed. |
| **Windows** | [Download ZIP](https://github.com/ajeet0918/sonora/archive/refs/heads/main.zip), unzip, double-click `sonora.bat` |
| **Linux** | `git clone https://github.com/ajeet0918/sonora.git && cd sonora && ./sonora.sh` |
| **macOS** | `git clone https://github.com/ajeet0918/sonora.git && cd sonora && npm start`, then open http://localhost:8569 |

Desktop needs [Node.js](https://nodejs.org) ≥ 18; the APK is fully standalone.

## Features
- Spotify-style home shelves, quick-pick tiles, artist circles, genre & language browse
- Search with live suggestions, likes, playlists, queue, fullscreen now-playing
- Lyrics panel in the fullscreen player (lyrics.ovh)
- Artwork-driven ambient colours, 320 kbps streams, range/seek support
- Data (likes, playlists, history) stored locally in the browser

## Run on Linux / Windows / macOS
Requires [Node.js](https://nodejs.org) ≥ 18 (and `yt-dlp` for the YouTube fallback).

```bash
npm start                 # or: node --openssl-legacy-provider server.js
# open http://localhost:8569
```

Desktop launchers:
- **Linux:** `./sonora.sh` (auto-starts the server, opens a chromeless app window; installs an app-menu entry from `sonora.desktop`)
- **Windows:** double-click `sonora.bat` (needs Node.js; opens Edge app window)

## Android
[`Sonora-v1.0.apk`](https://github.com/ajeet0918/sonora/raw/main/Sonora-v1.0.apk) in the repo root (source in `android/`).
The APK embeds the whole backend natively (NanoHTTPD + JioSaavn + lyrics), so it
works standalone on the phone — no server needed. Install directly (allow "unknown sources").

Build it yourself:

```bash
cd android
gradle wrapper            # once
./gradlew assembleDebug   # APK → app/build/outputs/apk/debug/
```

## How it works
| Route | Source |
|---|---|
| `/api/search`, `/api/suggest` | `jiosaavn.com/api.php` (`search.getResults`, `autocomplete.get`) |
| `/api/stream/:id?e=` | DES-ECB-decrypted `encrypted_media_url` upgraded to `_320.mp4`, proxied with Range support |
| `/api/lyrics?t=&a=` | `api.lyrics.ovh` (free lyrics database) |
| fallback | `yt-dlp` resolves YouTube audio (desktop only) |

Licensed under MIT. Not affiliated with Spotify, JioSaavn or YouTube.
