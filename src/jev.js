import { sendRuntime } from "./runtime.js";

export function requestJev(state) {
  return sendRuntime({ type: "JEV_EVAL", state });
}

export function shouldHideWithJev(acoustic, jev, settings) {
  if (!settings.jevEnabled || !jev?.ok) return false;
  const tts = jev.answers?.tts_script ?? 0;
  const disclose = jev.answers?.discloses_ai_voice ?? 0;
  const maxNoul = Math.max(tts, disclose);
  return acoustic.pSynthetic >= settings.uncertainLow && maxNoul >= settings.jevThreshold;
}
