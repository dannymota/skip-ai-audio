import { mergeSettings } from "./defaults.js";

const fields = [
  "enabled",
  "hideX",
  "hideYouTube",
  "hideGeneric",
  "acousticThreshold",
  "uncertainLow",
  "sampleSeconds",
  "jevEnabled",
  "typesafeApiKey",
  "jevThreshold",
];

const settings = mergeSettings(await chrome.storage.sync.get(null));
for (const key of fields) {
  const el = document.getElementById(key);
  if (!el) continue;
  if (el.type === "checkbox") el.checked = Boolean(settings[key]);
  else el.value = settings[key];
}

document.getElementById("save").addEventListener("click", async () => {
  const next = {};
  for (const key of fields) {
    const el = document.getElementById(key);
    if (el.type === "checkbox") next[key] = el.checked;
    else if (el.type === "number") next[key] = Number(el.value);
    else next[key] = el.value.trim();
  }
  await chrome.storage.sync.set(next);
  const toast = document.getElementById("saved");
  toast.hidden = false;
  setTimeout(() => {
    toast.hidden = true;
  }, 1200);
});
