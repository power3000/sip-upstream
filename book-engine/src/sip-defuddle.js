/**
 * [INPUT]: depends on defuddle/full (MIT, Obsidian Web Clipper core extractor)
 * [OUTPUT]: attaches window.__sipDefuddleExtract() returning structured HTML, Markdown, and metadata for Sip's offscreen WKWebView fallback
 * [POS]: Browser-side Defuddle entrypoint bundled into ext/sip-native/assets/sip-defuddle.js.gz
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Defuddle from "defuddle/full";

function hydrateLazyImages(doc) {
  const imgs = doc.querySelectorAll("img");
  for (const img of imgs) {
    const src = (img.getAttribute("src") || "").trim();
    const isPlaceholder =
      !src ||
      src.startsWith("data:image/") ||
      src.includes("placeholder") ||
      src.includes("blank.gif");
    if (!isPlaceholder) continue;
    const candidate =
      img.getAttribute("data-src") ||
      img.getAttribute("data-original") ||
      img.getAttribute("data-lazy-src") ||
      img.getAttribute("data-actualsrc") ||
      img.getAttribute("data-url") ||
      "";
    const trimmed = candidate.trim();
    if (trimmed && !trimmed.startsWith("data:image/")) {
      img.setAttribute("src", trimmed);
    }
  }
}

window.__sipDefuddleExtract = function sipDefuddleExtract() {
  try {
    const textLen = (document.body?.innerText || "").trim().length;
    if (document.readyState !== "complete" && textLen < 200) {
      return JSON.stringify({ ready: false });
    }
    hydrateLazyImages(document);
    const parser = new Defuddle(document, {
      url: window.location.href,
      separateMarkdown: true,
      removeExactSelectors: true,
      removePartialSelectors: true,
    });
    const res = parser.parse();
    const contentHtml = typeof res.content === "string" ? res.content : "";
    const contentMarkdown =
      typeof res.contentMarkdown === "string" ? res.contentMarkdown : "";
    const plainLen = contentHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().length;
    if (plainLen < 80 && textLen < 160) {
      return JSON.stringify({ ready: false });
    }
    return JSON.stringify({
      ready: true,
      url: window.location.href,
      title: res.title || document.title || "",
      description: res.description || "",
      author: res.author || "",
      published: res.published || "",
      site: res.site || "",
      image: res.image || "",
      language: res.language || "",
      wordCount: res.wordCount || 0,
      contentHtml,
      contentMarkdown,
    });
  } catch (err) {
    return JSON.stringify({
      ready: false,
      error: String(err && err.message ? err.message : err),
    });
  }
};
