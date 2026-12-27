import { sendRuntime } from "./runtime.js";

export async function startTabAudio() {
  const response = await sendRuntime({ type: "START_TAB_CAPTURE" });
  return Boolean(response?.ok);
}

export async function stopTabAudio() {
  await sendRuntime({ type: "STOP_TAB_CAPTURE" });
}

export async function setTabPlaybackMuted(muted) {
  await sendRuntime({ type: "TAB_PLAYBACK", muted: Boolean(muted) });
}

export async function snapshotTabAudio(seconds) {
  const response = await sendRuntime({ type: "TAB_SNAPSHOT", seconds });
  if (!response?.ok || !response.samples) {
    return { samples: new Float32Array(0), silent: true, failed: true };
  }
  const samples = new Float32Array(response.samples);
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return { samples, silent: rms < 0.004, failed: false, source: "tab" };
}
