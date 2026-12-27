import { SAMPLE_RATE } from "./defaults.js";
import { snapshotTabAudio } from "./tab-audio.js";
import { hostKind } from "./sites.js";

const graphs = new WeakMap();
const workletReady = new WeakMap();

function ensureGraph(video) {
  let graph = graphs.get(video);
  if (graph) return graph;

  const ctx = new AudioContext();
  let source = null;
  try {
    source = ctx.createMediaElementSource(video);
    source.connect(ctx.destination);
  } catch {
    source = null;
  }

  graph = { ctx, source };
  graphs.set(video, graph);
  return graph;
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

async function ensureWorklet(ctx) {
  if (workletReady.get(ctx)) return;
  if (!chrome.runtime?.id) throw new Error("extension-context-invalidated");
  try {
    const code = await (await fetch(chrome.runtime.getURL("src/pcm-worklet.js"))).text();
    const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch (error) {
    if (!chrome.runtime?.id) throw new Error("extension-context-invalidated");
    await ctx.audioWorklet.addModule(chrome.runtime.getURL("src/pcm-worklet.js"));
  }
  workletReady.set(ctx, true);
}

async function collectFromProcessor(ctx, node, seconds) {
  await ensureWorklet(ctx);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let collected = 0;
    const needed = Math.ceil(ctx.sampleRate * seconds);
    const worklet = new AudioWorkletNode(ctx, "pcm-tap", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("capture timeout"));
    }, seconds * 1000 + 1500);

    function cleanup() {
      clearTimeout(timer);
      worklet.port.onmessage = null;
      try {
        worklet.disconnect();
      } catch {
        /* already gone */
      }
      try {
        node.disconnect(worklet);
      } catch {
        /* already gone */
      }
    }

    worklet.port.onmessage = (event) => {
      const data = event.data;
      if (!(data instanceof Float32Array) && !ArrayBuffer.isView(data)) return;
      const copy = data instanceof Float32Array ? data : new Float32Array(data);
      chunks.push(copy);
      collected += copy.length;
      if (collected >= needed) {
        cleanup();
        const merged = new Float32Array(collected);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.length;
        }
        resolve(downsample(merged.subarray(0, needed), ctx.sampleRate, SAMPLE_RATE));
      }
    };

    node.connect(worklet);
    worklet.connect(ctx.destination);
  });
}

export function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function corsLockedHost() {
  const kind = hostKind();
  return kind === "youtube" || kind === "x";
}

/** Probe captureStream briefly — YouTube often exposes silent CORS tracks. */
async function probeElementAudio(video, probeSeconds = 0.35) {
  let stream = null;
  try {
    stream = typeof video.captureStream === "function" ? video.captureStream() : null;
  } catch {
    return { ok: false };
  }
  const audioTracks = stream?.getAudioTracks?.() || [];
  if (!audioTracks.length) return { ok: false };

  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(new MediaStream(audioTracks));
  try {
    if (ctx.state === "suspended") await ctx.resume();
    const samples = await collectFromProcessor(ctx, source, probeSeconds);
    source.disconnect();
    await ctx.close();
    const silent = rms(samples) < 0.004;
    return { ok: !silent, samples, silent };
  } catch {
    source.disconnect();
    await ctx.close().catch(() => {});
    return { ok: false };
  }
}

async function captureElementFull(video, seconds) {
  let stream = null;
  try {
    stream = typeof video.captureStream === "function" ? video.captureStream() : null;
  } catch {
    stream = null;
  }
  const audioTracks = stream?.getAudioTracks?.() || [];
  if (audioTracks.length) {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(new MediaStream(audioTracks));
    try {
      if (ctx.state === "suspended") await ctx.resume();
      const samples = await collectFromProcessor(ctx, source, seconds);
      source.disconnect();
      await ctx.close();
      const silent = rms(samples) < 0.004;
      return { samples, silent, failed: false, source: "element" };
    } catch {
      source.disconnect();
      await ctx.close().catch(() => {});
    }
  }

  const graph = ensureGraph(video);
  if (graph.source) {
    if (graph.ctx.state === "suspended") await graph.ctx.resume();
    const samples = await collectFromProcessor(graph.ctx, graph.source, seconds);
    const silent = rms(samples) < 0.004;
    if (!silent) return { samples, silent, failed: false, source: "element-graph" };
  }
  return { samples: new Float32Array(0), silent: true, failed: true };
}

/**
 * YouTube/X: prefer the warm tab ring (CORS locks element audio).
 * Elsewhere: try the element, with a fast silence probe before a long collect.
 */
export async function captureVideoPcm(video, seconds) {
  if (video.readyState < 2) {
    await new Promise((resolve) => {
      video.addEventListener("loadeddata", resolve, { once: true });
      setTimeout(resolve, 1200);
    });
  }

  if (corsLockedHost()) {
    const tab = await snapshotTabAudio(seconds);
    if (!tab.failed && !tab.silent) return tab;

    // Ring may still be filling after popup arm — wait once, then retry.
    await new Promise((r) => setTimeout(r, Math.min(1200, seconds * 400)));
    const again = await snapshotTabAudio(seconds);
    if (!again.failed && !again.silent) return again;

    // captureStream on YT/X is CORS-silent; probing only trips AudioContext autoplay warnings.
    return { samples: new Float32Array(0), silent: true, failed: true };
  }

  const probe = await probeElementAudio(video);
  if (probe.ok) return captureElementFull(video, seconds);
  if (probe.silent === true) {
    const tab = await snapshotTabAudio(seconds);
    if (!tab.failed && !tab.silent) return tab;
  }

  const full = await captureElementFull(video, seconds);
  if (!full.failed && !full.silent) return full;

  const tab = await snapshotTabAudio(seconds);
  if (!tab.failed && !tab.silent) return tab;
  return { samples: new Float32Array(0), silent: true, failed: true };
}
