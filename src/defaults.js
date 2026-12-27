export const SAMPLE_RATE = 16000;
export const AASIST_SAMPLES = 64600;

export const DEFAULTS = {
  enabled: true,
  acousticThreshold: 0.78,
  uncertainLow: 0.48,
  jevEnabled: false,
  typesafeApiKey: "",
  jevThreshold: 0.72,
  sampleSeconds: 8.1,
  hideGeneric: true,
  hideX: true,
  hideYouTube: true,
};

export function mergeSettings(stored) {
  return { ...DEFAULTS, ...(stored || {}) };
}
