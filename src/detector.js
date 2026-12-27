import { sendRuntime } from "./runtime.js";

export async function startDetector() {
  const response = await sendRuntime({ type: "ENSURE_OFFSCREEN" });
  if (!response?.ok && response?.error === "extension-context-invalidated") return;
  if (!response?.ok) throw new Error(response?.error || "offscreen failed");
}

export async function classifySpeech(samples) {
  await startDetector();
  const copy = Float32Array.from(samples);
  const response = await sendRuntime({
    type: "INFER",
    samples: Array.from(copy),
  });
  if (response?.error === "extension-context-invalidated") {
    throw new Error("extension-context-invalidated");
  }
  if (!response?.ok) throw new Error(response?.error || "inference failed");
  return response.result;
}
