# Sonora 🎵

**Your music, everywhere. No account, no ads, no limits.**

A fast, dark-and-glossy music player with 320 kbps streaming, lyrics, playlists and
a library that lives on your device. Runs on Android, Windows, Linux and macOS.

![Sonora home](docs/screenshot.png)

## Download

| Platform | Get it |
|---|---|
| **Android** | **[Sonora-v1.10.apk](https://github.com/ajeet0918/sonora/raw/main/Sonora-v1.10.apk)** — tap, install, done (allow "unknown sources"). Fully standalone, nothing else to set up. |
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

## Cut a release

```bash
node scripts/make-keystore.js              # once: creates the local signing key + git-ignored android/keystore.properties
node scripts/release.js 1.9 --notes "What's new"
```

The release script bumps the app version, `version.json`, the README APK link and Gradle's
`versionName`/`versionCode`, syncs `web/` into the Android assets, runs the tests, builds a
signed release APK and copies it to the repo root as `Sonora-vX.Y.apk`. Nothing is committed
or pushed for you.

## License

MIT. Streams come from the free JioSaavn service; Sonora is not affiliated with or
endorsed by them.
