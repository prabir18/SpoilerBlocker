/**
 * YouTube Spoiler Blocker — content script
 *
 * Monitors feed/search/sidebar video renderers, matches title + channel text against
 * stored keywords (case-insensitive substring), then blurs or hides matches.
 *
 * Automating YouTube's "Not interested" menu is brittle (selectors/flows change often);
 * this extension uses CSS blur/hide only. See plan for rationale.
 */

(function () {
  "use strict";

  const STORAGE_KEYS = {
    keywords: "keywords",
    action: "action",
  };

  /** Video tile roots: home, search, sidebar, grids, Shorts shelf */
  const RENDERER_SELECTOR = [
    "ytd-rich-item-renderer",
    "ytd-video-renderer",
    "ytd-compact-video-renderer",
    "ytd-grid-video-renderer",
    "ytd-reel-item-renderer",
  ].join(", ");

  const STYLE_ID = "yt-spoiler-blocker-styles";
  const CLS_BLUR = "yt-spoiler-blocker-blurred";
  const CLS_HIDE = "yt-spoiler-blocker-hidden";
  const CLS_OVERLAY = "yt-spoiler-blocker-overlay";
  const ATTR_REVEALED = "data-yt-spoiler-revealed";

  let keywords = [];
  let action = "blur";
  let debounceTimer = null;

  // ---------------------------------------------------------------------------
  // Injected page styles (popup uses styles.css; these rules apply on youtube.com)
  // ---------------------------------------------------------------------------

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${CLS_BLUR} ytd-thumbnail,
      .${CLS_BLUR} #thumbnail,
      .${CLS_BLUR} #video-title,
      .${CLS_BLUR} ytd-channel-name,
      .${CLS_BLUR} #channel-name {
        filter: blur(15px) !important;
      }
      .${CLS_HIDE} {
        display: none !important;
      }
      .${CLS_BLUR} {
        position: relative;
      }
      .${CLS_OVERLAY} {
        position: absolute;
        inset: 0;
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 12px;
        background: rgba(15, 15, 18, 0.55);
        color: #fff;
        font: 600 13px/1.35 system-ui, -apple-system, sans-serif;
        text-align: center;
        cursor: pointer;
        border-radius: inherit;
        box-sizing: border-box;
        pointer-events: auto;
      }
      .${CLS_OVERLAY}:hover {
        background: rgba(15, 15, 18, 0.7);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM: find nodes inside open shadow roots
  // ---------------------------------------------------------------------------

  /**
   * Depth-first querySelector within `root` and nested open shadow roots.
   * @param {ParentNode} root
   * @param {string} selector
   * @returns {Element|null}
   */
  function querySelectorDeep(root, selector) {
    if (!root) return null;
    try {
      if (root.querySelector) {
        const hit = root.querySelector(selector);
        if (hit) return hit;
      }
    } catch (_) {
      /* invalid selector on some roots */
    }
    const elements = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of elements) {
      if (el.shadowRoot) {
        const hit = querySelectorDeep(el.shadowRoot, selector);
        if (hit) return hit;
      }
    }
    return null;
  }

  /**
   * Collect visible text for title + channel from a video renderer.
   * @param {Element} renderer
   * @returns {string}
   */
  function getVideoContextText(renderer) {
    const parts = [];
    const titleEl = querySelectorDeep(renderer, "#video-title");
    if (titleEl) parts.push(titleEl.textContent || "");

    let channelEl = querySelectorDeep(renderer, "#channel-name");
    if (!channelEl) {
      const host = querySelectorDeep(renderer, "ytd-channel-name");
      if (host) {
        channelEl =
          host.querySelector("#text") || host.querySelector("a");
      }
    }
    if (!channelEl) channelEl = querySelectorDeep(renderer, "ytd-channel-name a");
    if (channelEl) parts.push(channelEl.textContent || "");
    const joined = parts.join(" ").replace(/\s+/g, " ").trim();
    if (joined.length > 0) return joined;
    return (renderer.innerText || "").replace(/\s+/g, " ").trim();
  }

  function matchesKeywords(text) {
    if (!text || !keywords.length) return false;
    const lower = text.toLowerCase();
    return keywords.some((k) => {
      const n = (k || "").trim().toLowerCase();
      return n.length > 0 && lower.includes(n);
    });
  }

  function removeOverlay(renderer) {
    renderer.querySelectorAll(`.${CLS_OVERLAY}`).forEach((n) => n.remove());
  }

  function clearSpoilerState(renderer) {
    renderer.classList.remove(CLS_BLUR, CLS_HIDE);
    removeOverlay(renderer);
  }

  /**
   * Reset all applied states so a full re-scan can run (e.g. after storage change).
   */
  function resetPageState() {
    document.querySelectorAll(`.${CLS_OVERLAY}`).forEach((n) => n.remove());
    document.querySelectorAll(`.${CLS_BLUR}, .${CLS_HIDE}`).forEach((el) => {
      el.classList.remove(CLS_BLUR, CLS_HIDE);
    });
    document.querySelectorAll(`[${ATTR_REVEALED}]`).forEach((el) => {
      el.removeAttribute(ATTR_REVEALED);
    });
  }

  function ensureOverlay(renderer) {
    if (renderer.querySelector(`.${CLS_OVERLAY}`)) return;
    const overlay = document.createElement("div");
    overlay.className = CLS_OVERLAY;
    overlay.setAttribute("role", "button");
    overlay.setAttribute("tabindex", "0");
    overlay.setAttribute("aria-label", "Potential spoiler: click to reveal");
    const span = document.createElement("span");
    span.textContent = "Potential Spoiler: Click to reveal";
    overlay.appendChild(span);

    function reveal() {
      renderer.classList.remove(CLS_BLUR);
      removeOverlay(renderer);
      renderer.setAttribute(ATTR_REVEALED, "true");
    }

    overlay.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      reveal();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        reveal();
      }
    });

    renderer.appendChild(overlay);
  }

  /**
   * Apply or clear spoiler UI for one renderer.
   * @param {Element} renderer
   */
  function processRenderer(renderer) {
    if (renderer.hasAttribute(ATTR_REVEALED)) return;

    const text = getVideoContextText(renderer);
    const hit = matchesKeywords(text);

    if (!hit) {
      clearSpoilerState(renderer);
      return;
    }

    if (action === "hide") {
      renderer.classList.remove(CLS_BLUR);
      removeOverlay(renderer);
      renderer.classList.add(CLS_HIDE);
      return;
    }

    // blur
    renderer.classList.remove(CLS_HIDE);
    renderer.classList.add(CLS_BLUR);
    ensureOverlay(renderer);
  }

  function scan() {
    const nodes = document.querySelectorAll(RENDERER_SELECTOR);
    nodes.forEach(processRenderer);
  }

  function scheduleScan() {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      requestAnimationFrame(scan);
    }, 120);
  }

  function loadStorageAndScan() {
    chrome.storage.sync.get(
      {
        [STORAGE_KEYS.keywords]: [],
        [STORAGE_KEYS.action]: "blur",
      },
      (data) => {
        keywords = Array.isArray(data[STORAGE_KEYS.keywords])
          ? data[STORAGE_KEYS.keywords]
          : [];
        action = data[STORAGE_KEYS.action] === "hide" ? "hide" : "blur";
        resetPageState();
        scan();
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Init: styles, observer, storage listener
  // ---------------------------------------------------------------------------

  injectStyles();
  loadStorageAndScan();

  const observer = new MutationObserver(() => {
    scheduleScan();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync") return;
    if (!changes[STORAGE_KEYS.keywords] && !changes[STORAGE_KEYS.action]) return;
    loadStorageAndScan();
  });
})();
