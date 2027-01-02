# GlowFlow v2

An ESP32 that plays pixel animations on a 16x16 WS2812B panel and serves the web app that manages them. No SD card, no server, no cloud.

Open http://glowflow.local. If the board can't join WiFi for 45 seconds after power-up, it opens a network called `GlowFlow-Setup`: join it and use Settings.

## Games
Snake, Blocks, Breakout and two-player Pong run on the board, with a phone as the controller: open the Games tab. Arrow keys work on a computer.

## Screens
A clock and a verse of the day (King James Version, stored on the board; `tools/verses.py` regenerates the list). Add them to playlists, or use Cycle everything to play every playlist with the screens in between.

## Pins
LED data 16, power relay 2, button 4 (to ground), button LED 13. Estimated LED current is capped at 5.5 A; set it to about half of your supply's rating in Settings.

## Build
    python3 -m venv .venv && .venv/bin/pip install platformio
    cd firmware && ../.venv/bin/pio run -t upload
The web app in `firmware/web` is inlined into the firmware. After the first flash you can also install `.pio/build/glowflow/firmware.bin` from Settings.

## Tests
    .venv/bin/pip install pillow && .venv/bin/python test/mkgif.py && node --test test/core.test.js
    clang++ -std=c++17 -o test/tmp/host test/host.cpp && test/tmp/host
    clang++ -std=c++17 -o test/tmp/games test/games.cpp && test/tmp/games
    clang++ -std=c++17 -o test/tmp/widgets test/widgets.cpp && test/tmp/widgets
    HOST=<board-ip> node --test test/device.test.js      # needs the board
`node test/starters.js <host>` loads the sample animations and a "Pixel art" playlist.

## License
MIT
