/**
 * [INPUT]: depends on dom_smoothie, dom_query, htmd, flate2, reqwest, regex, chrono, serde_json, state::SipState, wk_cookies::fetch_page_via_wkwebview_with_script
 * [OUTPUT]: exports ExtractedArticle, extract_from_html, fetch_and_extract_article, html_to_markdown, and build_obsidian_clipper_markdown
 * [POS]: Unified 3-layer web content extraction engine in ext/sip-native (Layer 0 site-specific extractors -> Layer 1 pure-Rust HTML5 dom_smoothie -> Layer 2 macOS offscreen WKWebView + embedded Defuddle) shared by RSS fulltext, HN original reader, social clip-url, X bookmark link archiver, and right-click link clipper
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use crate::wk_cookies::fetch_page_via_wkwebview_with_script;
use anyhow::{anyhow, Result};
use dom_query::Document;
use dom_smoothie::{Config, Readability};
use flate2::read::GzDecoder;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::Url;
use std::io::Read;
use std::sync::OnceLock;

const DEFUDDLE_JS_GZ: &[u8] = include_bytes!("../assets/sip-defuddle.js.gz");
static DEFUDDLE_JS: OnceLock<String> = OnceLock::new();

const DESKTOP_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

#[derive(Clone, Debug)]
pub struct ExtractedArticle {
    pub url: String,
    pub title: String,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub published_time: Option<String>,
    pub lead_image: Option<String>,
    pub content_html: String,
    pub content_markdown: String,
    pub text_content: String,
    pub engine: String,
}

fn defuddle_bundle_js() -> &'static str {
    DEFUDDLE_JS
        .get_or_init(|| {
            let mut dec = GzDecoder::new(DEFUDDLE_JS_GZ);
            let mut out = String::new();
            let _ = dec.read_to_string(&mut out);
            out
        })
        .as_str()
}

fn resolve_url(base: Option<&Url>, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("mailto:")
        || trimmed.starts_with('#')
    {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        let scheme = base.map(|u| u.scheme()).unwrap_or("https");
        return format!("{scheme}:{trimmed}");
    }
    if let Some(b) = base {
        if let Ok(joined) = b.join(trimmed) {
            return joined.to_string();
        }
    }
    trimmed.to_string()
}

fn first_srcset_url(srcset: &str) -> Option<String> {
    srcset
        .split(',')
        .filter_map(|part| part.split_whitespace().next())
        .map(str::trim)
        .find(|u| !u.is_empty() && !u.starts_with("data:image/"))
        .map(ToString::to_string)
}

fn is_placeholder_src(src: &str) -> bool {
    let s = src.trim().to_ascii_lowercase();
    s.is_empty()
        || s.starts_with("data:image/")
        || s.contains("placeholder")
        || s.contains("blank.gif")
        || s.contains("spacer.gif")
        || s.ends_with("/pixel.png")
}

/// Normalizes a parsed DOM in place: hydrates lazy images, resolves relative URLs,
/// removes script/style/chrome noise, and strips analytics attributes.
fn preprocess_document(doc: &Document, base: Option<&Url>) {
    // 1. Hydrate lazy-loaded images before Readability / site extractors run
    for img in doc.select("img").iter() {
        let current = img.attr("src").map(|v| v.to_string()).unwrap_or_default();
        if is_placeholder_src(&current) {
            let candidate = ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "data-url"]
                .iter()
                .find_map(|attr| {
                    img.attr(attr)
                        .map(|v| v.trim().to_string())
                        .filter(|s| !is_placeholder_src(s))
                })
                .or_else(|| {
                    img.attr("data-srcset")
                        .or_else(|| img.attr("srcset"))
                        .and_then(|v| first_srcset_url(&v))
                });
            if let Some(best) = candidate {
                img.set_attr("src", &resolve_url(base, &best));
            }
        } else {
            img.set_attr("src", &resolve_url(base, &current));
        }
        img.remove_attr("srcset");
        img.remove_attr("data-srcset");
        img.remove_attr("loading");
    }

    // 2. Resolve relative href on links
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let resolved = resolve_url(base, &href);
            if !resolved.is_empty() {
                a.set_attr("href", &resolved);
            }
        }
    }

    // 3. Remove pure boilerplate/invisible chrome elements
    for sel in [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "[aria-hidden=\"true\"]",
        "[hidden]",
        ".uni-breadcrumb",
        "[class*=\"breadcrumb\"]",
        "[class*=\"cookie-banner\"]",
        "[id*=\"cookie-banner\"]",
        "[class*=\"share-buttons\"]",
    ] {
        doc.select(sel).remove();
    }
}

/// Cleans extracted fragment HTML: resolves URLs, removes empty containers and noisy data-* attrs.
fn postprocess_fragment_html(fragment: &str, base: Option<&Url>) -> String {
    let doc = Document::from(fragment);
    for img in doc.select("img").iter() {
        if let Some(src) = img.attr("src") {
            let resolved = resolve_url(base, &src);
            if is_placeholder_src(&resolved) {
                img.remove();
            } else {
                img.set_attr("src", &resolved);
            }
        } else {
            img.remove();
        }
    }
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let resolved = resolve_url(base, &href);
            a.set_attr("href", &resolved);
        }
    }
    doc.select("script, style, noscript, iframe, form, button").remove();
    let body = doc.select("body");
    if body.exists() {
        body.inner_html().to_string().trim().to_string()
    } else {
        doc.html().to_string().trim().to_string()
    }
}

fn plain_text_from_html(html: &str) -> String {
    let doc = Document::from(html);
    doc.select("script, style, noscript").remove();
    let raw = doc.text().to_string();
    static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    WS_RE.replace_all(raw.trim(), " ").into_owned()
}

fn meta_content(doc: &Document, selectors: &[&str]) -> Option<String> {
    for sel in selectors {
        let el = doc.select(sel);
        if let Some(val) = el.attr("content") {
            let t = val.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

/// Layer 0: Site-specific DOM extractors inspired by Defuddle's extractor registry.
fn try_site_specific_extractor(doc: &Document, url: &str, base: Option<&Url>) -> Option<ExtractedArticle> {
    let host = base
        .and_then(|u| u.host_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (selector, title_sel, author_sel): (&str, Option<&str>, Option<&str>) =
        if host.contains("mp.weixin.qq.com") {
            ("#js_content", Some("#activity-name"), Some("#js_name"))
        } else if host == "github.com" || host.ends_with(".github.com") {
            ("article.markdown-body, .comment-body.markdown-body", Some("h1, title"), None)
        } else if host.ends_with(".substack.com") || host == "substack.com" {
            (".available-content .body.markup, .body.markup", Some("h1.post-title"), None)
        } else if host == "arxiv.org" {
            ("article.ltx_document, blockquote.abstract", Some("h1.title"), Some(".authors"))
        } else {
            return None;
        };

    let node = doc.select(selector);
    if !node.exists() {
        return None;
    }
    let raw_inner = node.inner_html().to_string();
    let content_html = postprocess_fragment_html(&raw_inner, base);
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 80 {
        return None;
    }

    let title = title_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[property=\"og:title\"]", "meta[name=\"twitter:title\"]"]))
        .or_else(|| {
            let t = doc.select("title").text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .unwrap_or_else(|| url.to_string());

    let byline = author_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[name=\"author\"]", "meta[property=\"article:author\"]"]));

    let excerpt = meta_content(
        doc,
        &["meta[property=\"og:description\"]", "meta[name=\"description\"]"],
    );
    let lead_image = meta_content(
        doc,
        &["meta[property=\"og:image\"]", "meta[name=\"twitter:image\"]"],
    )
    .map(|u| resolve_url(base, &u));
    let site_name = meta_content(doc, &["meta[property=\"og:site_name\"]"])
        .or_else(|| if !host.is_empty() { Some(host) } else { None });
    let published_time = meta_content(
        doc,
        &[
            "meta[property=\"article:published_time\"]",
            "meta[name=\"pubdate\"]",
            "meta[name=\"date\"]",
        ],
    );
    let content_markdown = html_to_markdown(&content_html);

    Some(ExtractedArticle {
        url: url.to_string(),
        title,
        byline,
        site_name,
        excerpt,
        published_time,
        lead_image,
        content_html,
        content_markdown,
        text_content,
        engine: "site-extractor".to_string(),
    })
}

/// Converts cleaned article HTML into readable Markdown (Turndown-style via `htmd`).
pub fn html_to_markdown(html: &str) -> String {
    static CONVERTER: Lazy<htmd::HtmlToMarkdown> = Lazy::new(|| {
        htmd::HtmlToMarkdown::builder()
            .skip_tags(vec!["script", "style", "noscript", "svg", "iframe", "form", "button"])
            .build()
    });
    let md = CONVERTER
        .convert(html)
        .unwrap_or_else(|_| plain_text_from_html(html));
    static MULTI_NL: Lazy<Regex> = Lazy::new(|| Regex::new(r"\n{3,}").unwrap());
    MULTI_NL.replace_all(md.trim(), "\n\n").into_owned()
}

/// Pure-Rust HTML5 DOM extraction (Layer 0 site-specific -> Layer 1 dom_smoothie).
pub fn extract_from_html(raw_html: &str, url: &str) -> Result<ExtractedArticle> {
    let base = Url::parse(url).ok();
    let doc = Document::from(raw_html);
    preprocess_document(&doc, base.as_ref());

    // Layer 0: Site-specific extractor
    if let Some(extracted) = try_site_specific_extractor(&doc, url, base.as_ref()) {
        return Ok(extracted);
    }

    // Layer 1: dom_smoothie (Mozilla Readability port on html5ever + dom_query)
    let normalized_html = doc.html().to_string();
    let cfg = Config {
        strict_visibility: true,
        ..Default::default()
    };
    let mut readability = Readability::new(normalized_html.as_str(), Some(url), Some(cfg))
        .map_err(|e| anyhow!("DOM 解析失败：{e}"))?;
    let article = readability
        .parse()
        .map_err(|e| anyhow!("未能提取正文：{e}"))?;

    let content_html = postprocess_fragment_html(article.content.as_ref(), base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 30 {
        return Err(anyhow!("未能从原文页提取到有效正文"));
    }

    let content_markdown = html_to_markdown(&content_html);
    let title = if article.title.trim().is_empty() {
        url.to_string()
    } else {
        article.title.trim().to_string()
    };

    Ok(ExtractedArticle {
        url: article.url.unwrap_or_else(|| url.to_string()),
        title,
        byline: article.byline.filter(|s| !s.trim().is_empty()),
        site_name: article
            .site_name
            .filter(|s| !s.trim().is_empty())
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: article.excerpt.filter(|s| !s.trim().is_empty()),
        published_time: article.published_time.filter(|s| !s.trim().is_empty()),
        lead_image: article
            .image
            .filter(|s| !s.trim().is_empty())
            .map(|u| resolve_url(base.as_ref(), &u)),
        content_html,
        content_markdown,
        text_content,
        engine: "dom-smoothie".to_string(),
    })
}

fn looks_like_weak_or_js_shell(art: &ExtractedArticle) -> bool {
    let char_count = art.text_content.chars().count();
    if char_count < 140 {
        return true;
    }
    let lower = art.text_content.to_ascii_lowercase();
    let shell_signals = [
        "enable javascript",
        "javascript is disabled",
        "please enable cookies",
        "just a moment",
        "checking your browser",
        "access denied",
        "verify you are human",
    ];
    char_count < 600 && shell_signals.iter().any(|sig| lower.contains(sig))
}

/// Layer 2: macOS offscreen WKWebView + embedded Obsidian Web Clipper Defuddle engine.
async fn extract_via_wkwebview_defuddle(url: &str) -> Result<ExtractedArticle> {
    let target = url.to_string();
    let val = tokio::task::spawn_blocking(move || {
        let bundle = defuddle_bundle_js();
        if bundle.is_empty() {
            return None;
        }
        fetch_page_via_wkwebview_with_script(
            &target,
            bundle,
            "window.__sipDefuddleExtract ? window.__sipDefuddleExtract() : '{\"ready\":false}'",
            14_000,
        )
    })
    .await
    .map_err(|e| anyhow!("离屏渲染线程异常：{e}"))?
    .ok_or_else(|| anyhow!("离屏 WKWebView 未返回内容"))?;

    if !val.get("ready").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("页面未就绪");
        return Err(anyhow!("Defuddle 提取未完成：{err}"));
    }

    let final_url = val
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(url)
        .to_string();
    let base = Url::parse(&final_url).ok();
    let raw_html = val.get("contentHtml").and_then(|v| v.as_str()).unwrap_or("");
    let content_html = postprocess_fragment_html(raw_html, base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 40 {
        return Err(anyhow!("Defuddle 未能提取到足够正文"));
    }

    let raw_md = val
        .get("contentMarkdown")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let content_markdown = if raw_md.len() >= 40 {
        raw_md.to_string()
    } else {
        html_to_markdown(&content_html)
    };

    let str_opt = |k: &str| -> Option<String> {
        val.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    };

    Ok(ExtractedArticle {
        url: final_url.clone(),
        title: str_opt("title").unwrap_or(final_url),
        byline: str_opt("author"),
        site_name: str_opt("site")
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: str_opt("description"),
        published_time: str_opt("published"),
        lead_image: str_opt("image").map(|u| resolve_url(base.as_ref(), &u)),
        content_html,
        content_markdown,
        text_content,
        engine: "wkwebview-defuddle".to_string(),
    })
}

/// Full 3-layer extraction pipeline:
/// HTTP fetch -> Layer 0 (site-specific) / Layer 1 (dom_smoothie) -> Layer 2 (WKWebView + Defuddle) fallback.
pub async fn fetch_and_extract_article(
    state: &SipState,
    url: &str,
    allow_wkwebview_fallback: bool,
) -> Result<ExtractedArticle> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("无效的文章链接"));
    }

    let http_attempt: Result<ExtractedArticle> = async {
        let resp = state
            .http()
            .get(trimmed)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .header(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .send()
            .await?
            .error_for_status()?;
        let final_url = resp.url().to_string();
        let bytes = resp.bytes().await?;
        if bytes.len() > 6 * 1024 * 1024 {
            return Err(anyhow!("页面内容过大"));
        }
        let html = String::from_utf8_lossy(&bytes).into_owned();
        extract_from_html(&html, &final_url)
    }
    .await;

    match http_attempt {
        Ok(art) if !allow_wkwebview_fallback || !looks_like_weak_or_js_shell(&art) => Ok(art),
        Ok(weak_art) => {
            // Try Layer 2 WKWebView + Defuddle and keep whichever extracted more meaningful text
            if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                if wk_art.text_content.chars().count() > weak_art.text_content.chars().count() {
                    return Ok(wk_art);
                }
            }
            Ok(weak_art)
        }
        Err(http_err) => {
            if allow_wkwebview_fallback {
                if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                    return Ok(wk_art);
                }
            }
            Err(http_err)
        }
    }
}

fn yaml_escape(s: &str) -> String {
    let clean = s.replace(['\r', '\n'], " ").trim().to_string();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Builds an Obsidian Web Clipper-compatible Markdown document with YAML frontmatter.
pub fn build_obsidian_clipper_markdown(
    article: &ExtractedArticle,
    body_md: &str,
    extra_tags: &[&str],
) -> String {
    let created = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut fm = String::from("---\n");
    fm.push_str(&format!("title: {}\n", yaml_escape(&article.title)));
    fm.push_str(&format!("source: {}\n", yaml_escape(&article.url)));
    if let Some(ref author) = article.byline {
        fm.push_str(&format!("author:\n  - {}\n", yaml_escape(author)));
    }
    if let Some(ref published) = article.published_time {
        fm.push_str(&format!("published: {}\n", yaml_escape(published)));
    }
    fm.push_str(&format!("created: {created}\n"));
    if let Some(ref desc) = article.excerpt {
        let short: String = desc.chars().take(240).collect();
        fm.push_str(&format!("description: {}\n", yaml_escape(&short)));
    }
    if let Some(ref site) = article.site_name {
        fm.push_str(&format!("site: {}\n", yaml_escape(site)));
    }
    fm.push_str("tags:\n");
    if extra_tags.is_empty() {
        fm.push_str("  - clippings\n");
    } else {
        for tag in extra_tags {
            let t = tag.trim().trim_start_matches('#');
            if !t.is_empty() {
                fm.push_str(&format!("  - {t}\n"));
            }
        }
    }
    fm.push_str("---\n\n");
    format!("{fm}{}\n", body_md.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blog_google_hero_json_attributes_never_leak_into_body() {
        let sample = r#"<!doctype html>
        <html>
          <head>
            <title>Gemini Decision 2: A frontier decision model</title>
            <meta property="og:description" content="Introducing Gemini Decision 2" />
          </head>
          <body>
            <header class="uni-header">
              <nav><a href="/home">Home</a><svg><path d="M0 0"/></svg></nav>
            </header>
            <main>
              <div class="uni-hero"
                   data-hero-type="standard"
                   data-gradient-overlay="none"
                   data-content-position="middle-center"
                   data-abstract-text-size="large"
                   data-enable-abstract-animation="true"
                   data-analytics-module='{
                     "module_name": "Hero Menu",
                     "section_header": "Gemini Decision 2: A frontier decision model"
                   }'>
                <a class="uni-breadcrumb__button font-body-s"
                   data-ga4-analytics-landing-lead='{
                     "event": "landing_page_lead",
                     "link_text": "Innovation \u0026 AI"
                   }' href="/innovation">Innovation &amp; AI</a>
                <h1>Gemini Decision 2: A frontier decision model</h1>
              </div>
              <article class="uni-article-body">
                <p>Today we are introducing Gemini Decision 2, our most capable model for complex multi-step reasoning and real-world decision making across engineering, science, and everyday workflows.</p>
                <p>Unlike earlier systems that only optimize single-turn accuracy, Gemini Decision 2 evaluates tradeoffs, verifies constraints, and adapts dynamically when new evidence arrives.</p>
                <img data-src="/images/hero-chart.png" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" alt="Benchmark Chart" />
                <p>Developers can try the model starting today through the API and Google AI Studio with full support for structured outputs and long-horizon tool use.</p>
              </article>
            </main>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://blog.google/technology/ai/gemini-decision-2/").unwrap();
        assert!(!extracted.text_content.contains("data-hero-type"), "leaked attribute in text: {}", extracted.text_content);
        assert!(!extracted.text_content.contains("data-analytics-module"));
        assert!(!extracted.text_content.contains("uni-breadcrumb__button"));
        assert!(extracted.text_content.contains("most capable model for complex multi-step reasoning"));
        assert!(extracted.content_html.contains("https://blog.google/images/hero-chart.png"));
        assert!(extracted.content_markdown.contains("https://blog.google/images/hero-chart.png"));
    }

    #[test]
    fn wechat_site_extractor_hydrates_data_src_images() {
        let sample = r#"<!doctype html>
        <html>
          <head><title>Ignored</title></head>
          <body>
            <h1 id="activity-name">深度实测：本地优先阅读器</h1>
            <a id="js_name">向阳乔木</a>
            <div id="js_content">
              <p>这是一篇来自微信公众号的完整长文，测试站点特化提取器是否能够精准抓出正文并还原所有懒加载图片。</p>
              <p>第二段继续展开技术细节，确保字数超过阈值并且完整保留图片和排版结构。</p>
              <img data-src="https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png" alt="配图" />
            </div>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://mp.weixin.qq.com/s/abcdef12345").unwrap();
        assert_eq!(extracted.engine, "site-extractor");
        assert_eq!(extracted.title, "深度实测：本地优先阅读器");
        assert_eq!(extracted.byline.as_deref(), Some("向阳乔木"));
        assert!(extracted.content_html.contains("https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png"));
    }
}
