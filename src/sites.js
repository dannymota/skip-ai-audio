const YT = /(^|\.)(youtube\.com|youtu\.be)$/;
const X = /(^|\.)(x|twitter)\.com$/;

const SHORT_REEL = "ytd-reel-video-renderer, reel-video-renderer";

const GENERIC_POST = [
  "article[data-testid='tweet']",
  "article",
  "[role='article']",
  "ytd-reel-video-renderer",
  "ytd-rich-item-renderer",
  "ytd-video-renderer",
  "ytd-compact-video-renderer",
  "ytd-grid-video-renderer",
  "ytd-playlist-video-renderer",
  "ytd-item-section-renderer",
];

export function hostKind(hostname = location.hostname) {
  if (YT.test(hostname)) return "youtube";
  if (X.test(hostname)) return "x";
  return "generic";
}

export function isYouTubeWatch() {
  return hostKind() === "youtube" && location.pathname === "/watch";
}

export function isYouTubeShorts() {
  if (hostKind() !== "youtube") return false;
  return (
    location.pathname.startsWith("/shorts") ||
    Boolean(document.querySelector("ytd-shorts, #shorts-container, #shorts-inner-container"))
  );
}

export function isActiveShortVideo(video) {
  if (!isYouTubeShorts() || !video) return false;
  const reel = video.closest(SHORT_REEL);
  if (reel?.hasAttribute("is-active")) return true;
  const rect = video.getBoundingClientRect();
  const mid = window.innerHeight / 2;
  return rect.height > 200 && rect.top < mid && rect.bottom > mid;
}

export function isMainWatchPlayer(video) {
  if (!isYouTubeWatch()) return false;
  return Boolean(video.closest("#movie_player, ytd-player, ytd-watch-flexy"));
}

export function findPost(video) {
  if (isYouTubeShorts()) {
    const reel = video.closest(SHORT_REEL);
    if (reel && !isPageShell(reel)) return reel;
    const player = video.closest("#shorts-player, #movie_player, ytd-player");
    if (player) {
      const parent = player.closest(SHORT_REEL);
      if (parent && !isPageShell(parent)) return parent;
      return player;
    }
  }

  const kind = hostKind();
  const selectors =
    kind === "x"
      ? [
          "article[data-testid='tweet']",
          "[data-testid='cellInnerDiv'] article",
          "article",
          "[role='article']",
        ]
      : kind === "youtube"
        ? [
            "ytd-reel-video-renderer",
            "reel-video-renderer",
            "ytd-rich-item-renderer",
            "ytd-video-renderer",
            "ytd-compact-video-renderer",
            "ytd-grid-video-renderer",
            "ytd-playlist-video-renderer",
          ]
        : GENERIC_POST;

  for (const sel of selectors) {
    const hit = video.closest(sel);
    if (hit && !isPageShell(hit)) return hit;
  }

  return climbToCard(video);
}

function isPageShell(el) {
  const tag = el.tagName;
  return (
    tag === "BODY" ||
    tag === "HTML" ||
    tag === "YTD-APP" ||
    tag === "YTD-SHORTS" ||
    tag === "YTD-BROWSE" ||
    tag === "YTD-PAGE-MANAGER" ||
    el.id === "content" ||
    el.id === "page-manager" ||
    el.id === "shorts-container" ||
    el.id === "shorts-inner-container"
  );
}

function climbToCard(video) {
  let node = video.parentElement;
  let best = video;
  while (node && node !== document.body) {
    const rect = node.getBoundingClientRect();
    if (rect.height > 80 && rect.height < window.innerHeight * 0.95 && rect.width > 160) {
      best = node;
      if (node.matches("article, li, [role='listitem'], [role='article']")) return node;
    }
    node = node.parentElement;
  }
  return best;
}

export function extractPageText(video) {
  const post = findPost(video);
  const kind = hostKind();

  if (kind === "x") {
    const text =
      post?.querySelector('[data-testid="tweetText"]')?.innerText ||
      post?.querySelector("[lang]")?.innerText ||
      "";
    return {
      title: text.slice(0, 280),
      description: "",
      captions: "",
      url: location.href,
    };
  }

  if (kind === "youtube") {
    const title =
      post?.querySelector(
        "#video-title, #title h1, h1.ytd-watch-metadata, .ytwReelTitleViewModelTitle, #shorts-title"
      )?.innerText ||
      document.querySelector(
        "h1.ytd-watch-metadata yt-formatted-string, #title h1, ytd-reel-player-header-renderer h2, #shorts-title"
      )?.innerText ||
      document.title;
    const description =
      document.querySelector("#description-inline-expander, #description")?.innerText || "";
    const captions = [...document.querySelectorAll(".ytp-caption-segment")]
      .map((n) => n.innerText)
      .join(" ")
      .slice(0, 2000);
    return { title: title || "", description: description.slice(0, 2000), captions, url: location.href };
  }

  const heading = post?.querySelector("h1, h2, h3, [class*='title']")?.innerText || document.title;
  return {
    title: heading || "",
    description: "",
    captions: "",
    url: location.href,
  };
}

export function skipYouTubeShort() {
  const buttons = [
    "#navigation-button-down button",
    "ytd-shorts #navigation-button-down button",
    "#navigation-button-down yt-button-shape button",
    'button[aria-label="Next video"]',
    'button[aria-label="Go to next video"]',
    'button[aria-label="Next short"]',
    'button[aria-label*="Next"]',
  ];
  for (const sel of buttons) {
    const btn = document.querySelector(sel);
    if (btn) {
      btn.click();
      return true;
    }
  }

  const down = document.querySelector("#navigation-button-down");
  const nested = down?.querySelector("button, [role='button']");
  if (nested) {
    nested.click();
    return true;
  }

  const scroller =
    document.querySelector("#shorts-inner-container") ||
    document.querySelector("#shorts-container") ||
    document.querySelector("ytd-reel-video-renderer[is-active]")?.parentElement;
  if (scroller) {
    scroller.scrollBy({ top: Math.max(window.innerHeight, 640), behavior: "instant" });
    return true;
  }

  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowDown",
      code: "ArrowDown",
      bubbles: true,
      cancelable: true,
    })
  );
  return true;
}
