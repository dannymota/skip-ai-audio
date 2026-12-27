import { mergeSettings } from "./defaults.js";
import { captureVideoPcm } from "./capture.js";
import { startDetector, classifySpeech } from "./detector.js";
import { requestJev, shouldHideWithJev } from "./jev.js";
import {
  extractPageText,
  findPost,
  hostKind,
  isActiveShortVideo,
  isMainWatchPlayer,
  isYouTubeShorts,
  skipYouTubeShort,
} from "./sites.js";
import { ensureStyles, hideNode, showWatchOverlay } from "./hide.js";
import { runSelftest, shouldSelftest } from "./selftest.js";
import { isInvalidated } from "./runtime.js";
import { setTabPlaybackMuted, startTabAudio, stopTabAudio } from "./tab-audio.js";

/** Shorts recycle one <video>; key inspections by short id, not the element. */
const seenVideos = new WeakSet();
const seenShorts = new Set();
const allow = new WeakSet();
const allowShorts = new Set();
const hideVotes = new Map();
const skippedShorts = new Set();
const inspecting = new Set();

let settings = mergeSettings();
let hiddenCount = 0;
let lastPath = location.pathname + location.search;
let scanTimer = 0;

function shortId(url = location.pathname) {
  return url.match(/\/shorts\/([^/?]+)/)?.[1] || "";
}

function inspectKey(video) {
  if (isYouTubeShorts()) {
    const id = shortId();
    if (id) return `short:${id}`;
  }
  return video;
}

function siteEnabled() {
  const kind = hostKind();
  if (kind === "youtube") return settings.hideYouTube;
  if (kind === "x") return settings.hideX;
  return settings.hideGeneric;
}

async function refreshSettings() {
  const stored = await chrome.storage.sync.get(null);
  settings = mergeSettings(stored);
  if (!settings.enabled) await stopTabAudio().catch(() => {});
}

function bumpHidden() {
  hiddenCount += 1;
  chrome.runtime.sendMessage({ type: "HIDDEN", count: hiddenCount }).catch(() => {});
}

function isAdVideo(video) {
  return Boolean(
    video.closest(".ad-showing, .ytp-ad-player-overlay, ytd-ad-slot-renderer, .ytp-ad-module")
  );
}

function sampleBudget() {
  // Prefer enough audio for ≥2 AASIST hops from the warm tab ring.
  if (isYouTubeShorts()) return Math.max(settings.sampleSeconds, 8.1);
  return Math.max(settings.sampleSeconds, 4.05);
}

function votesNeeded(pSynthetic) {
  if (pSynthetic >= 0.92) return 1;
  return 2;
}

function markSeen(video, key) {
  if (typeof key === "string") seenShorts.add(key);
  else seenVideos.add(video);
}

function clearSeen(video, key) {
  if (typeof key === "string") seenShorts.delete(key);
  else seenVideos.delete(video);
}

function wasSeen(video, key) {
  if (typeof key === "string") return seenShorts.has(key);
  return seenVideos.has(video);
}

function isAllowed(video, key) {
  if (typeof key === "string") return allowShorts.has(key);
  return allow.has(video);
}

async function muteAiAudio(video) {
  try {
    video.muted = true;
    video.pause();
  } catch {
    /* element may be gone */
  }
  await setTabPlaybackMuted(true).catch(() => {});
}

async function restorePlayback(video) {
  try {
    if (video) video.muted = false;
  } catch {
    /* element may be gone */
  }
  await setTabPlaybackMuted(false).catch(() => {});
}

function actOnDetection(video, acoustic, jev, key) {
  const hideAcoustic = acoustic.pSynthetic >= settings.acousticThreshold;
  const hideJev = shouldHideWithJev(acoustic, jev, settings);
  if (!hideAcoustic && !hideJev) return false;

  const detail = `${Math.round(acoustic.pSynthetic * 100)}% synth${
    acoustic.ms ? ` · ${Math.round(acoustic.ms)}ms` : ""
  }`;

  // Mute AI audio immediately, then skip / overlay / hide by surface.
  muteAiAudio(video).catch(() => {});

  if (isYouTubeShorts()) {
    const id = shortId();
    if (id) skippedShorts.add(id);
    skipYouTubeShort();
    window.setTimeout(() => {
      if (!isYouTubeShorts() || (id && shortId() !== id)) {
        // Moved on — unmute playthrough for the next clip.
        setTabPlaybackMuted(false).catch(() => {});
        return;
      }
      showWatchOverlay(video, detail, () => {
        allow.add(video);
        if (id) {
          allowShorts.add(`short:${id}`);
          skippedShorts.delete(id);
        }
        restorePlayback(video).catch(() => {});
        video.play().catch(() => {});
      }).catch((error) => {
        if (!isInvalidated(error)) console.warn("Skip AI Audio overlay", error);
      });
    }, 350);
    bumpHidden();
    return true;
  }

  if (isMainWatchPlayer(video)) {
    showWatchOverlay(video, detail, () => {
      allow.add(video);
      if (typeof key === "string") allowShorts.add(key);
      restorePlayback(video).catch(() => {});
    }).catch((error) => {
      if (!isInvalidated(error)) console.warn("Skip AI Audio overlay", error);
    });
    bumpHidden();
    return true;
  }

  // Feed / timeline / home: hide the card; keep the rest of the tab audible.
  const post = findPost(video);
  hideNode(post || video).catch((error) => {
    if (!isInvalidated(error)) console.warn("Skip AI Audio hide", error);
  });
  setTabPlaybackMuted(false).catch(() => {});
  bumpHidden();
  return true;
}

async function inspect(video) {
  if (!settings.enabled || !siteEnabled()) return;
  if (!(video instanceof HTMLVideoElement)) return;
  if (isAdVideo(video)) return;

  const key = inspectKey(video);
  const lock = typeof key === "string" ? key : video;
  if (inspecting.has(lock) || wasSeen(video, key) || isAllowed(video, key)) return;

  if (isYouTubeShorts()) {
    const id = shortId();
    if (id && skippedShorts.has(id)) {
      skipYouTubeShort();
      return;
    }
    if (!isActiveShortVideo(video)) return;
  }

  // YouTube often parks adjacent reels as paused; only the active one matters.
  if (video.readyState < 2 || video.paused) return;

  // Shorts: need ≥1 full AASIST window in the tab ring, then keep retrying
  // until a mid-clip window scores (early intros are often weak / musical).
  if (isYouTubeShorts() && Number.isFinite(video.currentTime) && video.currentTime < 4) {
    return;
  }
  if (
    isMainWatchPlayer(video) &&
    Number.isFinite(video.currentTime) &&
    video.currentTime < 4
  ) {
    return;
  }

  inspecting.add(lock);
  markSeen(video, key);

  try {
    const seconds = sampleBudget();
    const { samples, silent, failed } = await captureVideoPcm(video, seconds);

    // Navigation may have moved on during capture (Shorts swipe / SPA).
    if (typeof key === "string" && key !== inspectKey(video)) {
      clearSeen(video, key);
      return;
    }

    if (failed || silent) {
      clearSeen(video, key);
      return;
    }

    const acoustic = await classifySpeech(samples);
    document.documentElement.setAttribute(
      "data-skip-ai-last",
      JSON.stringify({
        silent: false,
        speech: acoustic.speech,
        pSynthetic: acoustic.pSynthetic,
        ms: acoustic.ms,
        energy: acoustic.energy,
        vad: acoustic.vad,
        music: acoustic.music,
        zcr: acoustic.zcr,
        n: acoustic.vad?.frames,
        surface: isYouTubeShorts()
          ? "shorts"
          : isMainWatchPlayer(video)
            ? "watch"
            : hostKind(),
        sampleSeconds: seconds,
      })
    );

    if (!acoustic.speech || acoustic.music) {
      clearSeen(video, key);
      hideVotes.delete(typeof key === "string" ? key : video);
      await restorePlayback(video);
      return;
    }

    let jev = null;
    if (
      settings.jevEnabled &&
      acoustic.pSynthetic >= settings.uncertainLow &&
      acoustic.pSynthetic < settings.acousticThreshold
    ) {
      jev = await requestJev(extractPageText(video));
    }

    const voteKey = typeof key === "string" ? key : video;
    const wouldHide =
      acoustic.pSynthetic >= settings.acousticThreshold ||
      shouldHideWithJev(acoustic, jev, settings);

    if (wouldHide) {
      const votes = (hideVotes.get(voteKey) || 0) + 1;
      hideVotes.set(voteKey, votes);
      if (votes < votesNeeded(acoustic.pSynthetic)) {
        clearSeen(video, key);
        await restorePlayback(video);
        return;
      }
    } else {
      hideVotes.delete(voteKey);
    }

    if (!actOnDetection(video, acoustic, jev, key)) {
      clearSeen(video, key);
      await restorePlayback(video);
    }
  } catch (error) {
    if (!isInvalidated(error)) console.warn("Skip AI Audio", error);
    clearSeen(video, key);
  } finally {
    inspecting.delete(lock);
  }
}

function scan() {
  if (!settings.enabled || !siteEnabled()) return;
  if (document.visibilityState === "hidden") return;

  const path = location.pathname + location.search;
  if (path !== lastPath) {
    lastPath = path;
    // SPA navigation reuses the same <video>; drop element-keyed state.
    hideVotes.clear();
    if (isYouTubeShorts()) {
      const id = shortId();
      if (id && skippedShorts.has(id)) skipYouTubeShort();
    }
  }

  for (const video of document.querySelectorAll("video")) {
    inspect(video);
  }
}

function scheduleScan() {
  if (scanTimer) return;
  scanTimer = window.setTimeout(() => {
    scanTimer = 0;
    scan();
  }, 200);
}

async function boot() {
  if (shouldSelftest()) {
    await refreshSettings();
    await runSelftest();
    return;
  }

  try {
    await ensureStyles();
  } catch (error) {
    if (!isInvalidated(error)) console.warn("Skip AI Audio CSS", error);
  }
  await refreshSettings();
  chrome.storage.onChanged.addListener(() => {
    refreshSettings();
  });
  startDetector().catch((error) => {
    if (!isInvalidated(error)) console.warn("Skip AI Audio model", error);
  });
  // Keep this tab's capture warm with playthrough so clean video stays audible.
  startTabAudio().catch(() => {});

  const observer = new MutationObserver(() => scheduleScan());
  observer.observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener(
    "play",
    (event) => {
      if (event.target instanceof HTMLVideoElement) inspect(event.target);
    },
    true
  );

  // YouTube SPA + Shorts feed
  window.addEventListener("yt-navigate-finish", () => {
    lastPath = "";
    scheduleScan();
  });
  window.addEventListener("yt-page-data-updated", () => scheduleScan());
  document.addEventListener("yt-action", () => scheduleScan());
  window.addEventListener("popstate", () => {
    lastPath = "";
    scheduleScan();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleScan();
  });

  scan();
  // Faster than 2.5s — Shorts move quickly; tab ring is already warm.
  setInterval(scan, 1200);
}

boot();
