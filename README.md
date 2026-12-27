# Skip AI Audio

Chrome extension that hides posts whose **video audio is synthetic speech**. It works on X, YouTube Shorts, YouTube watch pages, and — by default — any other site with an HTML5 `<video>`.

Jev (TypeSafe) is optional. It never hears audio. It only judges title, description, and captions when the waveform score is uncertain.

## What it does

1. Watches `<video>` elements on the page.
2. Captures ~1.6s of audio from the playing video.
3. Drops silence / non-speech with **Silero VAD** on-device.
4. Runs **AASIST-L** on-device with ONNX Runtime Web (`P(synthetic)`).
5. High score → hide the post with extension-origin CSS (`scripting.insertCSS`, same path as uBlock Origin Lite), **skip a Short** (YouTube recycles `ytd-reel-video-renderer`, so we do not `display:none` it), or overlay the YouTube watch player.
6. Mid score + Jev enabled → one TypeSafe request with two Nouls (`discloses_ai_voice`, `tts_script`).

Element capture is tried first on generic sites. On **YouTube and X**, the tab-audio
ring is preferred: those sites CORS-lock `captureStream()`, so a long silent collect
would waste the Shorts window. Open the popup once to arm tab taps for open tabs
(and new ones afterward).

### YouTube production notes

- Shorts **reuse one** `<video>` across the feed — we key state by short id, not the element.
- SPA navigations (`yt-navigate-finish`, etc.) rescan; mutation observer is debounced.
- Ads / inactive reels are ignored; only the active short or main watch player is scored.
- Classification waits until ~4s of playback so the tab ring holds a full AASIST window
  (zero-padded short buffers falsely score as synthetic). Mid-clip retries follow.
- If both captures are empty, the post stays visible.

## Load in Chrome

Chrome’s official unpacked flow ([Hello World](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)):

1. Open a new tab and go to `chrome://extensions` (the URL is not clickable on purpose).
2. Turn **Developer mode** on (top-right). **Leave it on.** From [Chrome 134](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/cTdMVtxxooY), unpacked extensions are disabled the moment this switch is off — Chrome shows *“Turn on developer mode to use this extension, which can't be reviewed by the Chrome Web Store.”*
3. Click **Load unpacked**.
4. Select **this folder** (the directory containing `manifest.json`), for example `<path-to-skip-ai-audio>`.
   Do not pick `src/`, `icons/`, a parent folder, or a zip.
5. Pin **Skip AI Audio** from the puzzle-piece menu.
6. Reload any already-open X / YouTube tab so the content script injects.

`--load-extension` on the command line does nothing in branded Chrome 137+ (`--load-extension is not allowed in Google Chrome, ignoring.`). Use Load unpacked, or Chrome for Testing / Chromium if you need the flag.

Need `vendor/ort/` (from `npm install`) and `models/aasist-l.onnx` (already in the repo).

```bash
npm install
npm run vendor
```

## Settings

- **Acoustic threshold** — hide when `P(synthetic)` is at least this (default 0.78).
- **Uncertain band** — Jev may run between this and the acoustic threshold.
- **TypeSafe API key** — stored in `chrome.storage.sync`. Never commit it.

## Limits

AASIST-L is strong on ASVspoof 2019 and weaker in the wild. This is a local hide, not a platform takedown. Some sites will not yield decodable audio to an extension.
