import { mergeSettings } from "./defaults.js";

const JEV_QUESTIONS = {
  discloses_ai_voice: {
    type: "noul",
    instructions:
      "Do `title` or `description` disclose that the voice is AI-generated, TTS, cloned, or synthetic?",
    criteria: {
      true: "The copy says the voice is AI, text-to-speech, cloned, or not a real person.",
      false: "No disclosure that the spoken voice is synthetic.",
    },
  },
  tts_script: {
    type: "noul",
    instructions:
      "If `captions` or `title` contain spoken words, do they read as a TTS explainer script rather than conversational human speech?",
    criteria: {
      true: "Stiff, generic, ad-like narration typical of generated voiceover scripts.",
      false: "Conversational, messy, or clearly human phrasing — or not enough text to tell.",
    },
  },
};

const HIDE_FRAMES = new Set();
const capturing = new Set();
const pendingCapture = new Set();
let captureArmed = false;
let activeCaptureTabId = null;

const BUILD = chrome.runtime.getManifest().version;

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.sync.get(null);
  await chrome.storage.sync.set(mergeSettings(current));
  await ensureOffscreen({ force: true }).catch(() => {});
});

chrome.storage.session.get("captureArmed").then((stored) => {
  captureArmed = Boolean(stored.captureArmed);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  capturing.delete(tabId);
  pendingCapture.delete(tabId);
  if (activeCaptureTabId === tabId) activeCaptureTabId = null;
  chrome.runtime.sendMessage({ type: "TAB_STOP", tabId }).catch(() => {});
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (!captureArmed) return;
  switchCaptureToTab(tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!captureArmed || changeInfo.status !== "complete") return;
  chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([active]) => {
    if (active?.id === tabId && isCapturableTab(tab)) {
      switchCaptureToTab(tabId).catch(() => {});
    }
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ENSURE_OFFSCREEN") {
    ensureOffscreen().then(() => sendResponse({ ok: true })).catch((error) => {
      sendResponse({ ok: false, error: String(error?.message || error) });
    });
    return true;
  }
  if (message?.type === "INSERT_CSS") {
    insertHideCss(sender, message.css).then(() => sendResponse({ ok: true })).catch((error) => {
      sendResponse({ ok: false, error: String(error?.message || error) });
    });
    return true;
  }
  if (message?.type === "START_TAB_CAPTURE_ALL" || message?.type === "START_TAB_CAPTURE") {
    startActiveTabCapture(message.tabId ?? sender.tab?.id)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({ ok: false, error: String(error?.message || error) });
      });
    return true;
  }
  if (message?.type === "STOP_TAB_CAPTURE") {
    stopAllCaptures()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_PLAYBACK") {
    const tabId = sender.tab?.id ?? message.tabId ?? activeCaptureTabId;
    chrome.runtime
      .sendMessage({ type: "TAB_PLAYBACK", tabId, muted: Boolean(message.muted) })
      .then((response) => sendResponse(response || { ok: false }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_SNAPSHOT") {
    const tabId = sender.tab?.id ?? message.tabId;
    (async () => {
      if (tabId != null && captureArmed) {
        await switchCaptureToTab(tabId);
      }
      sendResponse(await snapshotTab(message.seconds, tabId));
    })().catch((error) => {
      sendResponse({ ok: false, error: String(error?.message || error) });
    });
    return true;
  }
  if (message?.type === "JEV_EVAL") {
    evaluateJev(message.state).then(sendResponse);
    return true;
  }
  if (message?.type === "HIDDEN") {
    chrome.action.setBadgeBackgroundColor({ color: "#18181b" });
    chrome.action.setBadgeText({ text: String(message.count || "") });
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

function isCapturableTab(tab) {
  const url = tab?.url || tab?.pendingUrl || "";
  return /^(https?|ftp):/i.test(url);
}

async function markArmed() {
  captureArmed = true;
  await chrome.storage.session.set({ captureArmed: true });
}

async function insertHideCss(sender, css) {
  const tabId = sender.tab?.id;
  if (tabId == null) throw new Error("insertCSS needs a tab");
  if (!css) throw new Error("insertCSS missing css");
  const frameId = sender.frameId ?? 0;
  const key = `${tabId}:${frameId}`;
  if (HIDE_FRAMES.has(key)) return;
  await chrome.scripting.insertCSS({
    css,
    origin: "USER",
    target: { tabId, frameIds: [frameId] },
  });
  HIDE_FRAMES.add(key);
}

async function ensureOffscreen({ force = false } = {}) {
  const { offscreenBuild } = await chrome.storage.session.get("offscreenBuild");
  const has = await chrome.offscreen.hasDocument();
  if (!force && has && offscreenBuild === BUILD) return;

  if (has) {
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      /* already closed */
    }
  }

  capturing.clear();
  pendingCapture.clear();
  activeCaptureTabId = null;
  await chrome.offscreen.createDocument({
    url: "src/offscreen.html",
    reasons: ["WORKERS", "USER_MEDIA", "AUDIO_PLAYBACK"],
    justification: "On-device AASIST-L inference and tab audio capture",
  });
  await chrome.storage.session.set({ offscreenBuild: BUILD });
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function stopTabCapture(tabId) {
  capturing.delete(tabId);
  pendingCapture.delete(tabId);
  if (activeCaptureTabId === tabId) activeCaptureTabId = null;
  await chrome.runtime.sendMessage({ type: "TAB_STOP", tabId }).catch(() => {});
}

async function stopAllCaptures() {
  const ids = [...capturing];
  capturing.clear();
  pendingCapture.clear();
  activeCaptureTabId = null;
  await chrome.runtime.sendMessage({ type: "TAB_STOP_ALL" }).catch(() => {});
  for (const tabId of ids) {
    await chrome.runtime.sendMessage({ type: "TAB_STOP", tabId }).catch(() => {});
  }
}

async function startActiveTabCapture(preferredTabId) {
  await markArmed();
  let tabId = Number.isInteger(preferredTabId) ? preferredTabId : null;
  if (tabId == null) {
    const [tab] = (await chrome.tabs.query({ active: true, lastFocusedWindow: true })) || [];
    tabId = tab?.id;
  }
  if (tabId == null) return { ok: false, error: "no-tab" };
  const result = await switchCaptureToTab(tabId);
  return { ...result, armed: result.ok ? 1 : 0 };
}

async function switchCaptureToTab(tabId) {
  if (!Number.isInteger(tabId)) return { ok: false, error: "no-tab" };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!isCapturableTab(tab)) return { ok: false, error: "restricted" };

  for (const id of [...capturing]) {
    if (id !== tabId) await stopTabCapture(id);
  }

  if (capturing.has(tabId)) {
    activeCaptureTabId = tabId;
    // Ensure clean videos stay audible after a prior AI mute.
    await chrome.runtime
      .sendMessage({ type: "TAB_PLAYBACK", tabId, muted: false })
      .catch(() => {});
    return { ok: true, already: true };
  }

  return startTabCapture(tabId);
}

async function startTabCapture(tabId) {
  await ensureOffscreen();
  if (tabId == null) return { ok: false, error: "no-tab" };
  if (capturing.has(tabId)) return { ok: true, already: true };
  if (pendingCapture.has(tabId)) return { ok: false, error: "pending" };

  pendingCapture.add(tabId);
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    return attachTabStream(tabId, streamId);
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    pendingCapture.delete(tabId);
  }
}

async function attachTabStream(tabId, streamId) {
  const response = await chrome.runtime.sendMessage({
    type: "TAB_START",
    tabId,
    streamId,
  });
  if (response?.ok) {
    capturing.add(tabId);
    activeCaptureTabId = tabId;
    return { ok: true };
  }
  return { ok: false, error: response?.error || "offscreen-start" };
}

async function snapshotTab(seconds, tabId) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ type: "TAB_RING", seconds, tabId });
}

async function evaluateJev(state) {
  const settings = mergeSettings(await chrome.storage.sync.get(null));
  if (!settings.jevEnabled || !settings.typesafeApiKey) {
    return { ok: false, reason: "jev-disabled" };
  }

  try {
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${settings.typesafeApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "jev-latest",
        state: {
          title: state?.title || "",
          description: state?.description || "",
          captions: state?.captions || "",
          url: state?.url || "",
        },
        questions: JEV_QUESTIONS,
      }),
    });

    if (!response.ok) {
      return { ok: false, reason: `http-${response.status}` };
    }

    const body = await response.json();
    const answers = body.answers || {};
    return {
      ok: true,
      answers: {
        discloses_ai_voice: answers.discloses_ai_voice?.noul ?? 0,
        tts_script: answers.tts_script?.noul ?? 0,
      },
    };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  }
}
