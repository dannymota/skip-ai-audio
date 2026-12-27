import { mergeSettings } from "./defaults.js";

const enabled = document.getElementById("enabled");
const status = document.getElementById("status");
const options = document.getElementById("options");

const settings = mergeSettings(await chrome.storage.sync.get(null));
enabled.checked = settings.enabled;

async function armTabAudio() {
  const response = await chrome.runtime.sendMessage({ type: "START_TAB_CAPTURE" });
  if (response?.ok) {
    status.textContent = "Listening to this tab. Clean video plays; AI audio is muted and skipped.";
    return;
  }
  status.textContent = `Could not tap tab audio${
    response?.error ? ` (${response.error})` : ""
  }.`;
}

async function disarmTabAudio() {
  await chrome.runtime.sendMessage({ type: "STOP_TAB_CAPTURE" }).catch(() => {});
  status.textContent = "Paused — tab audio restored.";
}

if (settings.enabled) {
  status.textContent = "Arming tab audio…";
  armTabAudio().catch(() => {
    status.textContent = "Could not tap tab audio.";
  });
} else {
  status.textContent = "Disabled.";
}

enabled.addEventListener("change", async () => {
  await chrome.storage.sync.set({ enabled: enabled.checked });
  if (enabled.checked) armTabAudio().catch(() => {});
  else disarmTabAudio().catch(() => {});
});

options.addEventListener("click", () => chrome.runtime.openOptionsPage());
