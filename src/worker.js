/* Classic worker: loaded with importScripts(ort.wasm.min.js). */

const SAMPLE_RATE = 16000;
const AASIST_SAMPLES = 64600;
const VAD_WINDOW = 512;
const MIN_VOICED_SAMPLES = Math.floor(SAMPLE_RATE * 0.6);
/** Need a full AASIST window of real audio — zero-pad tails score as fake. */
const MIN_INFER_SAMPLES = AASIST_SAMPLES;

let aasist = null;
let vad = null;
let wavName = "wav";
let logitsName = "logits";

function padFixed(samples) {
  const out = new Float32Array(AASIST_SAMPLES);
  if (!samples.length) return out;
  out.set(samples.subarray(0, Math.min(samples.length, AASIST_SAMPLES)));
  return out;
}

function softmaxBona(spoofLogit, bonaLogit) {
  const m = Math.max(spoofLogit, bonaLogit);
  const ea = Math.exp(spoofLogit - m);
  const eb = Math.exp(bonaLogit - m);
  return eb / (ea + eb);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

async function init({ modelUrl, vadUrl, wasmPaths, ortUrl }) {
  if (typeof importScripts === "function") importScripts(ortUrl);
  if (!self.ort) throw new Error("onnxruntime-web failed to load");
  self.ort.env.wasm.wasmPaths = wasmPaths;
  self.ort.env.wasm.numThreads = 1;

  const [aasistSession, vadSession] = await Promise.all([
    self.ort.InferenceSession.create(modelUrl, { executionProviders: ["wasm"] }),
    self.ort.InferenceSession.create(vadUrl, { executionProviders: ["wasm"] }),
  ]);
  aasist = aasistSession;
  vad = vadSession;
  wavName = aasist.inputNames[0] || "wav";
  logitsName = aasist.outputNames.includes("logits")
    ? "logits"
    : aasist.outputNames[aasist.outputNames.length - 1];
  return { wavName, logitsName, vadInputs: vad.inputNames };
}

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function zeroCrossingRate(samples) {
  if (samples.length < 2) return 0;
  let crosses = 0;
  let prev = samples[0];
  for (let i = 1; i < samples.length; i++) {
    const cur = samples[i];
    if ((prev >= 0 && cur < 0) || (prev < 0 && cur >= 0)) crosses += 1;
    prev = cur;
  }
  return crosses / (samples.length - 1);
}

/** Sustained musical / singing energy with almost no speech-like zero crossings. */
function nonSpeechMusic(samples, vadRatio, vadMaxP, energy) {
  if (vadRatio >= 0.15 || vadMaxP >= 0.35) return false;
  if (energy < 0.04) return false;
  return zeroCrossingRate(samples) < 0.08;
}

function beatHeavy(samples, vadRatio, vadMaxP) {
  if (vadRatio >= 0.2 || vadMaxP >= 0.35) return false;
  const hop = Math.max(1, Math.floor(SAMPLE_RATE * 0.02));
  const n = Math.floor(samples.length / hop);
  if (n < 16) return false;
  const energy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const off = i * hop;
    for (let j = 0; j < hop; j++) sum += samples[off + j] * samples[off + j];
    energy[i] = Math.sqrt(sum / hop);
  }
  let mean = 0;
  for (let i = 0; i < n; i++) mean += energy[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const d = energy[i] - mean;
    variance += d * d;
  }
  const cv = mean > 1e-6 ? Math.sqrt(variance / n) / mean : 0;
  let onsets = 0;
  for (let i = 1; i < n; i++) {
    if (energy[i] > energy[i - 1] * 1.85 && energy[i] > mean * 1.25) onsets += 1;
  }
  const seconds = samples.length / SAMPLE_RATE;
  const onsetRate = seconds > 0 ? onsets / seconds : 0;
  return onsetRate >= 3.2 && cv >= 0.55;
}

function voicedOnly(samples, voicedFlags) {
  let count = 0;
  for (const flag of voicedFlags) if (flag) count += VAD_WINDOW;
  const out = new Float32Array(count);
  let offset = 0;
  for (let i = 0; i < voicedFlags.length; i++) {
    if (!voicedFlags[i]) continue;
    out.set(samples.subarray(i * VAD_WINDOW, i * VAD_WINDOW + VAD_WINDOW), offset);
    offset += VAD_WINDOW;
  }
  return out;
}

async function speechRatio(samples) {
  let state = new Float32Array(2 * 1 * 128);
  let voiced = 0;
  let frames = 0;
  let maxP = 0;
  const voicedFlags = [];
  const sr = new self.ort.Tensor("int64", BigInt64Array.from([BigInt(SAMPLE_RATE)]), []);
  for (let i = 0; i + VAD_WINDOW <= samples.length; i += VAD_WINDOW) {
    const window = samples.subarray(i, i + VAD_WINDOW);
    const input = new self.ort.Tensor("float32", window, [1, VAD_WINDOW]);
    const stateT = new self.ort.Tensor("float32", state, [2, 1, 128]);
    const out = await vad.run({ input, state: stateT, sr });
    const p = out.output.data[0];
    state = Float32Array.from(out.stateN.data);
    frames += 1;
    if (p > maxP) maxP = p;
    const flag = p >= 0.35;
    voicedFlags.push(flag);
    if (flag) voiced += 1;
  }
  const ratio = frames ? voiced / frames : 0;
  return {
    speech: ratio >= 0.12 || maxP >= 0.5,
    ratio,
    frames,
    maxP,
    voicedFlags,
  };
}

async function aasistOnce(wav) {
  const tensor = new self.ort.Tensor("float32", wav, [1, AASIST_SAMPLES]);
  const results = await aasist.run({ [wavName]: tensor });
  const data = (results[logitsName] || results[aasist.outputNames[0]]).data;
  if (data.length >= 2) return 1 - softmaxBona(data[0], data[1]);
  if (data.length === 1) return 1 - 1 / (1 + Math.exp(-data[0]));
  return 0.5;
}

async function scoreWindows(samples) {
  const scores = [];
  if (samples.length < AASIST_SAMPLES) {
    scores.push(await aasistOnce(padFixed(samples)));
    return scores;
  }
  const hop = SAMPLE_RATE;
  for (let i = 0; i + AASIST_SAMPLES <= samples.length && scores.length < 3; i += hop) {
    scores.push(await aasistOnce(samples.subarray(i, i + AASIST_SAMPLES)));
  }
  if (!scores.length) scores.push(await aasistOnce(padFixed(samples)));
  return scores;
}

async function infer(samples) {
  if (!aasist || !vad) throw new Error("detector not ready");
  const energy = rms(samples);
  const vadResult = await speechRatio(samples);
  const music =
    beatHeavy(samples, vadResult.ratio, vadResult.maxP) ||
    nonSpeechMusic(samples, vadResult.ratio, vadResult.maxP, energy);

  // Music / singing with no speech → never hide.
  if (music) {
    return {
      speech: false,
      pSynthetic: 0,
      pBonafide: 1,
      ms: 0,
      vad: { ratio: vadResult.ratio, frames: vadResult.frames, maxP: vadResult.maxP },
      energy,
      music: true,
      zcr: zeroCrossingRate(samples),
    };
  }

  // TTS often barely registers on Silero; still classify on energy.
  const worth = energy >= 0.015 || vadResult.speech;
  if (!worth) {
    return {
      speech: false,
      pSynthetic: 0,
      pBonafide: 1,
      ms: 0,
      vad: { ratio: vadResult.ratio, frames: vadResult.frames, maxP: vadResult.maxP },
      energy,
      music: false,
      zcr: zeroCrossingRate(samples),
    };
  }

  // Zero-padded short windows are unreliable (AASIST scores them as synthetic).
  if (samples.length < MIN_INFER_SAMPLES) {
    return {
      speech: false,
      pSynthetic: 0,
      pBonafide: 1,
      ms: 0,
      vad: { ratio: vadResult.ratio, frames: vadResult.frames, maxP: vadResult.maxP },
      energy,
      music: false,
      zcr: zeroCrossingRate(samples),
      tooShort: true,
    };
  }

  let target = samples;
  const voiced = voicedOnly(samples, vadResult.voicedFlags);
  if (voiced.length >= MIN_VOICED_SAMPLES) target = voiced;

  const started = performance.now();
  const windows = await scoreWindows(target);
  const elapsed = performance.now() - started;
  // Prefer the strongest window — TTS intros are often weak for the first seconds.
  const pMax = Math.max(...windows);
  const pMed = median(windows);
  const above = windows.filter((score) => score >= 0.78).length;
  const score = above >= 1 ? pMax : pMed;
  return {
    speech: true,
    pSynthetic: score,
    pBonafide: 1 - score,
    ms: elapsed,
    sampleRate: SAMPLE_RATE,
    vad: { ratio: vadResult.ratio, frames: vadResult.frames, maxP: vadResult.maxP },
    energy,
    music: false,
    zcr: zeroCrossingRate(samples),
    windows,
  };
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data || {};
  try {
    if (type === "init") {
      const info = await init(payload);
      self.postMessage({ id, ok: true, info });
      return;
    }
    if (type === "infer") {
      const result = await infer(new Float32Array(payload.samples));
      self.postMessage({ id, ok: true, result });
      return;
    }
    throw new Error(`unknown message ${type}`);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.message || error) });
  }
};
