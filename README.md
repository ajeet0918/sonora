# Sonora 🎵

**Your music, everywhere. No account, no ads, no limits.**

A fast, dark-and-glossy music player with 320 kbps streaming, lyrics, playlists and
a library that lives on your device. Runs on Android, Windows, Linux and macOS.

![Sonora home](docs/screenshot.png)

## Download

| Platform | Get it |
|---|---|
| **Android** | **[Sonora-v1.7.apk](https://github.com/ajeet0918/sonora/raw/main/Sonora-v1.7.apk)** — tap, install, done (allow "unknown sources"). Fully standalone, nothing else to set up. |
| **Windows** | [Download ZIP](https://github.com/ajeet0918/sonora/archive/refs/heads/main.zip) → unzip → double-click `sonora.bat` |
| **Linux** | `git clone https://github.com/ajeet0918/sonora.git && cd sonora && ./sonora.sh` |
| **macOS** | `git clone https://github.com/ajeet0918/sonora.git && cd sonora && npm start` → open http://localhost:8569 |

Desktop requires [Node.js](https://nodejs.org) ≥ 18.

## What's inside

- 🔍 **Search** with live suggestions across millions of tracks
- 🎧 **320 kbps audio** with instant seek
- 📖 **Lyrics** panel in the fullscreen player
- 🎨 Ambient colours pulled from the album art
- 🏠 Home shelves, quick picks, artist circles, genre & language browse
- 📚 **Your library** — likes, playlists, history, all stored locally on your device
- 📱 **Android APK with everything built in** — no server, no PC required

## Build the Android app yourself

```bash
cd android
./gradlew assembleDebug   # APK → app/build/outputs/apk/debug/
```

## License

MIT. Streams come from the free JioSaavn service; Sonora is not affiliated with or
endorsed by them.
