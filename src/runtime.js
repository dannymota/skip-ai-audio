export function extensionAlive() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

export function isInvalidated(error) {
  return /Extension context invalidated|context invalidated/i.test(String(error?.message || error || ""));
}

export async function sendRuntime(message) {
  if (!extensionAlive()) return { ok: false, error: "extension-context-invalidated" };
  try {
    const response = await chrome.runtime.sendMessage(message);
    return response ?? { ok: false, error: "no-response" };
  } catch (error) {
    if (isInvalidated(error)) return { ok: false, error: "extension-context-invalidated" };
    throw error;
  }
}
