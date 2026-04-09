# Stream Watch Party

A lightweight local web app for watch-party layouts with:

- one main stream plus multiple reaction streams
- crop via zoom and pan on every tile
- per-stream volume sliders and quick mute for YouTube, Twitch, and direct video files
- dark mode by default, with a light mode toggle and frosted-glass styling
- saved room layout and settings in local browser storage

## Run it

1. Open a terminal in `D:\Projects\Stream watch`
2. Run `node server.js`
3. Open `http://127.0.0.1:4173`

## Easiest Windows launch

Double-click `start-watch-party.bat`

That starts the local server and opens the app in your browser on the correct `http://127.0.0.1:4173` address.

## Supported links

- YouTube video and live links
- Twitch channel and VOD links
- direct media URLs like `.mp4`, `.webm`, `.ogg`, `.mov`
- other URLs as generic embeds when the source allows framing

## Notes

- Twitch embeds need a real local origin like `http://127.0.0.1:4173`, so opening `index.html` directly is not enough.
- Opening `index.html` as `file:///...` will fail because browsers block the app script and embeds under the `file:` origin.
- Browsers may block autoplay with sound until you interact with the page once.
- Generic embedded pages can be cropped visually, but their volume usually cannot be controlled from this app.
- I did not add ad-block bypassing or anti-detection behavior.
