import { classifySpeech, startDetector } from "./detector.js";
import { hideNode, isHidden, showWatchOverlay, ensureStyles } from "./hide.js";
import { findPost, skipYouTubeShort } from "./sites.js";

function report(results) {
  document.documentElement.setAttribute("data-skip-ai-selftest", JSON.stringify(results));
}

async function playSpeechVideo(container) {
  const response = await fetch(chrome.runtime.getURL("models/hello.wav"));
  if (!response.ok) throw new Error(`hello.wav ${response.status}`);
  const bytes = await response.arrayBuffer();
  const audioCtx = new AudioContext();
  const buffer = await audioCtx.decodeAudioData(bytes.slice(0));
  const dest = audioCtx.createMediaStreamDestination();
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(dest);
  source.loop = true;
  source.start();

  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, 320, 180);
  const mixed = new MediaStream([
    ...canvas.captureStream(12).getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const video = document.createElement("video");
  video.srcObject = mixed;
  video.autoplay = true;
  video.muted = false;
  video.volume = 1;
  video.playsInline = true;
  video.setAttribute("data-skip-ai-selftest-video", "1");
  container.appendChild(video);
  await video.play();
  return video;
}

export async function runSelftest() {
  const results = { ok: false, checks: {} };
  try {
    await ensureStyles();
    await startDetector();

    const silence = await classifySpeech(new Float32Array(16000));
    results.checks.silenceIsNotSpeech = silence.speech === false;

    const host = document.createElement("div");
    host.id = "skip-ai-selftest-root";
    host.style.cssText = "position:fixed;left:0;top:0;width:360px;height:420px;z-index:2147483000;";
    host.innerHTML = `
      <article data-testid="tweet" id="skip-ai-tweet"><p>mock tweet</p></article>
      <ytd-reel-video-renderer id="skip-ai-short"></ytd-reel-video-renderer>
      <div id="movie_player"><video id="skip-ai-watch"></video></div>
      <article id="skip-ai-generic"><h2>generic post</h2></article>
      <button id="navigation-button-down" type="button"></button>
    `;
    const down = host.querySelector("#navigation-button-down");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.addEventListener("click", () => {
      down.dataset.skipped = "1";
    });
    down.appendChild(btn);
    document.documentElement.appendChild(host);

    const generic = host.querySelector("#skip-ai-generic");
    const tweet = host.querySelector("#skip-ai-tweet");
    const short = host.querySelector("#skip-ai-short");
    const video = await playSpeechVideo(generic);
    generic.appendChild(video);

    await hideNode(tweet);
    await hideNode(generic);
    results.checks.tweetHidden = isHidden(tweet);
    results.checks.genericHidden = isHidden(generic);
    results.checks.tweetDisplayNone = getComputedStyle(tweet).display === "none";
    results.checks.genericDisplayNone = getComputedStyle(generic).display === "none";
    results.checks.findTweet = findPost(tweet.querySelector("p") || tweet) === tweet;
    results.checks.findShort = findPost(short) === short;

    skipYouTubeShort();
    results.checks.shortSkipClicked = down.dataset.skipped === "1";

    await showWatchOverlay(host.querySelector("#skip-ai-watch"), "selftest", () => {});
    results.checks.watchOverlay =
      Boolean(host.querySelector(".skip-ai-audio-overlay button")) &&
      host.querySelector("#skip-ai-watch").paused;

    results.ok = Object.values(results.checks).every(Boolean);
  } catch (error) {
    results.error = String(error?.message || error);
  }
  report(results);
  return results;
}

export function shouldSelftest() {
  const params = new URLSearchParams(location.search);
  return params.has("skip-ai-selftest") || location.hash === "#skip-ai-selftest";
}
