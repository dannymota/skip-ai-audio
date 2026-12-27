# Skip AI Audio

Chrome extension that hides posts whose video audio uses synthetic (AI-generated) speech. It runs on X, YouTube Shorts, YouTube watch pages, and any other site with an HTML5 `<video>`.

All audio detection runs locally on your device. An optional TypeSafe Jev check never hears audio; it only reads the title, description, and captions when the local audio score is uncertain.

## How It Works

1. Watches `<video>` elements playing on the page.
2. Captures about `1.6` seconds of audio from the active video.
3. Drops silence and non-speech locally using **Silero VAD** (voice activity detector).
4. Scores the speech locally using **AASIST-L** (anti-spoofing neural network running on ONNX Runtime Web) to estimate `P(synthetic)`.
5. If the score crosses your threshold, hides the post with extension CSS (`scripting.insertCSS`), skips the YouTube Short cleanly, or overlays the YouTube watch player.
6. If the score lands in the uncertain band and you enabled Jev, sends one text-only metadata check (`discloses_ai_voice`, `tts_script`).

On generic sites, the extension tries direct `<video>` element capture first. On YouTube and X, it uses a tab-audio ring buffer because those sites CORS-lock `captureStream()`. Open the extension popup once to arm tab audio capture for open and future tabs.

### YouTube Implementation Notes

- YouTube Shorts reuses one `<video>` element across the feed, so the extension tracks state by Short ID rather than DOM node.
- Single-page navigations (`yt-navigate-finish`) trigger a rescan, with a debounced mutation observer.
- Ads and inactive reels stay untouched; only the active Short or watch player gets scored.
- Scoring waits until about `4` seconds of playback so the audio ring holds a full AASIST-L window (short zero-padded buffers cause false positives).
- If both audio capture paths return empty buffers, the post stays visible.

## Build and Load in Chrome

First install dependencies and copy the ONNX Runtime Web bundle into `vendor/ort/` (`models/aasist-l.onnx` and `models/silero_vad.onnx` already sit in the repository):

```bash
npm install
npm run vendor
```

Then load the unpacked extension following Chrome's official guide ([Hello World](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)):

1. Open a new tab and go to `chrome://extensions`.
2. Turn **Developer mode** on in the top-right corner and leave it on (starting in [Chrome 134](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/cTdMVtxxooY), turning Developer mode off disables unpacked extensions).
3. Click **Load unpacked**.
4. Select the repository root folder containing `manifest.json` (for example `<path-to-skip-ai-audio>`). Do not pick `src/`, `icons/`, or a zip file.
5. Pin **Skip AI Audio** from the Chrome puzzle-piece menu.
6. Reload any already-open X or YouTube tab so the content script attaches.
7. Click the **Skip AI Audio** toolbar icon once to arm tab audio capture for open and future tabs.

Note: Branded Chrome 137+ ignores `--load-extension` on the command line. Use **Load unpacked** (or Chromium / Chrome for Testing if you need CLI flags).

## Repository Layout

| Path | What it holds |
| :--- | :--- |
| [`manifest.json`](manifest.json) | Chrome Extension Manifest V3 configuration |
| [`src/`](src) | Content script, service worker, offscreen ONNX audio worker, popup, and options UI |
| [`models/`](models) | Bundled Silero VAD and AASIST-L ONNX weights plus attribution notices |
| [`scripts/`](scripts) | Build helper to copy ONNX Runtime Web assets into `vendor/ort/` |

## Settings

- **Acoustic threshold:** Hides a post when `P(synthetic)` meets or exceeds this value (default `0.78`).
- **Uncertain band:** Runs the optional Jev metadata check between `uncertainLow` (default `0.48`) and the acoustic threshold. Jev is disabled by default (`jevEnabled: false`, hide threshold `0.72`).
- **TypeSafe API key:** Stored locally in `chrome.storage.sync`. Never commit API keys.

## Known Limits

AASIST-L performs strongly on ASVspoof 2019 benchmarks and less consistently on noisy real-world audio. This extension hides posts locally in your browser rather than reporting or removing content. Some sites block extension audio capture.

## License

MIT. See [LICENSE](LICENSE) and [models/NOTICE.md](models/NOTICE.md).
