(async () => {
  try {
    if (!chrome.runtime?.id) return;
    await import(chrome.runtime.getURL("src/app.js"));
  } catch (error) {
    const text = String(error?.message || error || "");
    if (/Extension context invalidated|context invalidated/i.test(text)) return;
    console.warn("Skip AI Audio failed to start", error);
  }
})();
