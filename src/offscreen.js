const SAMPLE_RATE = 16000;
const RING_SECONDS = 10;
const WORKLET_URL = chrome.runtime.getURL("src/pcm-worklet.js");

const worker = new Worker(chrome.runtime.getURL("src/worker.js"));
const pending = new Map();
const taps = new Map();
let nextId = 1;
let booted = null;
let workletSource = null;

function call(type, payload, transfer) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload }, transfer || []);
  });
}

worker.onmessage = (event) => {
  const { id, ok, result, info, error } = event.data || {};
  const waiter = pending.get(id);
  if (!waiter) return;
  pending.delete(id);
  if (ok) waiter.resolve(result || info);
  else waiter.reject(new Error(error || "worker error"));
};

function boot() {
  if (booted) return booted;
  booted = call("init", {
    modelUrl: chrome.runtime.getURL("models/aasist-l.onnx"),
    vadUrl: chrome.runtime.getURL("models/silero_vad.onnx"),
    wasmPaths: chrome.runtime.getURL("vendor/ort/"),
    ortUrl: chrome.runtime.getURL("vendor/ort/ort.wasm.min.js"),
  }).catch((error) => {
    booted = null;
    throw error;
  });
  return booted;
}

function downsample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const t = pos - i0;
    out[i] = input[i0] * (1 - t) + input[i1] * t;
  }
  return out;
}

function writeRing(tap, samples) {
  for (let i = 0; i < samples.length; i++) {
    tap.ring[tap.ringWrite] = samples[i];
    tap.ringWrite = (tap.ringWrite + 1) % tap.ring.length;
    if (tap.ringFilled < tap.ring.length) tap.ringFilled += 1;
  }
}

function readRing(tabId, seconds) {
  const tap = taps.get(tabId);
  if (!tap || !tap.ringFilled) return new Float32Array(0);
  const need = Math.min(tap.ringFilled, Math.floor(SAMPLE_RATE * seconds));
  const out = new Float32Array(need);
  const start = (tap.ringWrite - need + tap.ring.length) % tap.ring.length;
  for (let i = 0; i < need; i++) out[i] = tap.ring[(start + i) % tap.ring.length];
  return out;
}

async function workletModuleUrl() {
  if (workletSource) return workletSource;
  const code = await (await fetch(WORKLET_URL)).text();
  workletSource = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  return workletSource;
}

async function ensureWorklet(ctx) {
  if (ctx._skipAiWorklet) return;
  await ctx.audioWorklet.addModule(await workletModuleUrl());
  ctx._skipAiWorklet = true;
}

function setPlaybackMuted(tabId, muted) {
  const tap = tabId == null ? [...taps.values()].at(-1) : taps.get(tabId);
  if (!tap?.playback) return false;
  tap.playback.gain.value = muted ? 0 : 1;
  tap.playbackMuted = Boolean(muted);
  return true;
}

async function stopTab(tabId) {
  const tap = taps.get(tabId);
  if (!tap) return;
  tap.stream?.getTracks().forEach((track) => track.stop());
  try {
    tap.worklet?.port?.close?.();
  } catch {
    /* already gone */
  }
  try {
    tap.worklet?.disconnect();
  } catch {
    /* already gone */
  }
  try {
    tap.silent?.disconnect();
  } catch {
    /* already gone */
  }
  try {
    tap.playback?.disconnect();
  } catch {
    /* already gone */
  }
  try {
    tap.source?.disconnect();
  } catch {
    /* already gone */
  }
  await tap.ctx?.close().catch(() => {});
  taps.delete(tabId);
}

async function stopAllTabs() {
  await Promise.all([...taps.keys()].map((id) => stopTab(id)));
}

async function startTab(tabId, streamId) {
  if (tabId == null || !streamId) throw new Error("tab-start-missing");
  // Only one tab at a time — Chrome mutes every captured tab.
  await stopAllTabs();

  let media;
  try {
    media = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });

    const ctx = new AudioContext();
    const resume = () => {
      if (ctx.state === "suspended") return ctx.resume().catch(() => {});
    };
    await resume();
    ctx.addEventListener("statechange", resume);
    await ensureWorklet(ctx);
    await resume();

    const source = ctx.createMediaStreamSource(media);
    // Tab capture mutes the tab — play back here so clean video still has sound.
    const playback = ctx.createGain();
    playback.gain.value = 1;
    source.connect(playback);
    playback.connect(ctx.destination);

    const worklet = new AudioWorkletNode(ctx, "pcm-tap", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    const silent = ctx.createGain();
    silent.gain.value = 0;
    source.connect(worklet);
    worklet.connect(silent);
    silent.connect(ctx.destination);

    const tap = {
      stream: media,
      ctx,
      source,
      worklet,
      silent,
      playback,
      playbackMuted: false,
      ring: new Float32Array(SAMPLE_RATE * RING_SECONDS),
      ringWrite: 0,
      ringFilled: 0,
    };
    worklet.port.onmessage = (event) => {
      const data = event.data;
      if (!(data instanceof Float32Array) && !ArrayBuffer.isView(data)) return;
      writeRing(tap, downsample(data, ctx.sampleRate, SAMPLE_RATE));
    };
    taps.set(tabId, tap);
  } catch (error) {
    media?.getTracks().forEach((track) => track.stop());
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "INFER") {
    boot()
      .then(() => call("infer", { samples: message.samples }))
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_START") {
    startTab(message.tabId, message.streamId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_STOP") {
    stopTab(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_STOP_ALL") {
    stopAllTabs()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "TAB_PLAYBACK") {
    const ok = setPlaybackMuted(message.tabId, Boolean(message.muted));
    sendResponse({ ok });
    return false;
  }
  if (message?.type === "TAB_RING") {
    const samples = readRing(message.tabId, message.seconds || 1.6);
    sendResponse({ ok: samples.length > 0, samples: Array.from(samples) });
    return false;
  }
  return false;
});
