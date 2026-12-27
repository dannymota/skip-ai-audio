import { sendRuntime } from "./runtime.js";

const HIDDEN = "skip-ai-audio-hidden";
const OVERLAY = "skip-ai-audio-overlay";

export const HIDE_CSS = `
[data-skip-ai-audio="hidden"] { display: none !important; }
.${OVERLAY} {
  position: absolute;
  inset: 0;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(8, 10, 14, 0.82);
  color: #f4f4f5;
  font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  pointer-events: auto;
}
.${OVERLAY} .skip-ai-audio-card {
  display: flex;
  flex-direction: column;
  margin: 16px;
  padding: 16px;
  min-height: 120px;
  border-radius: 12px;
  background: #18181b;
}
.${OVERLAY} p { margin: 0 0 12px; }
.${OVERLAY} button {
  margin-top: auto;
  align-self: stretch;
  border: 0;
  border-radius: 8px;
  padding: 10px 14px;
  background: #e4e4e7;
  color: #18181b;
  font-weight: 600;
  cursor: pointer;
}
`;

let stylesReady = null;

export function ensureStyles() {
  if (stylesReady) return stylesReady;
  stylesReady = sendRuntime({ type: "INSERT_CSS", css: HIDE_CSS })
    .then((response) => {
      if (response?.error === "extension-context-invalidated") return;
      if (!response?.ok) throw new Error(response?.error || "insertCSS failed");
    })
    .catch((error) => {
      stylesReady = null;
      throw error;
    });
  return stylesReady;
}

export async function hideNode(node) {
  if (!node) return;
  await ensureStyles();
  node.classList.add(HIDDEN);
  node.setAttribute("data-skip-ai-audio", "hidden");
}

export async function showWatchOverlay(video, detail, onPlayAnyway) {
  await ensureStyles();
  const host =
    video.closest("#shorts-player, .html5-video-player, #movie_player, ytd-player") ||
    video.parentElement;
  if (!host) return;
  const prev = host.querySelector(`.${OVERLAY}`);
  if (prev) prev.remove();

  const overlay = document.createElement("div");
  overlay.className = OVERLAY;
  overlay.setAttribute("data-skip-ai-audio", "overlay");
  overlay.innerHTML = `
    <div class="skip-ai-audio-card">
      <p>Skipped — this video’s audio looks synthetic (${detail}).</p>
      <button type="button">Play anyway</button>
    </div>
  `;
  const button = overlay.querySelector("button");
  button.addEventListener("click", () => {
    overlay.remove();
    onPlayAnyway?.();
    try {
      video.muted = false;
    } catch {
      /* gone */
    }
    video.play().catch(() => {});
  });
  const style = getComputedStyle(host);
  if (style.position === "static") host.style.position = "relative";
  host.appendChild(overlay);
  video.pause();
}

export function isHidden(node) {
  return node?.getAttribute("data-skip-ai-audio") === "hidden";
}
