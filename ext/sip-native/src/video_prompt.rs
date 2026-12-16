/**
 * [INPUT]: depends on serde, serde_json, std::path::Path
 * [OUTPUT]: exports VideoScene, VideoDirectorPlan, VideoAssetMeta, VideoStyleRecord, build_director_prompts, build_stage_prompts, extract_json_object, extract_html_document, and wrap_stage_html_with_runtime
 * [POS]: Creative director prompt engineering, narrative archetype diversity, and deterministic HTML/SVG stage runtime wrapper for ext/sip-native/src/video_gen.rs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAssetMeta {
    pub id: String,
    pub rel_path: String,
    pub width: u32,
    pub height: u32,
    pub orientation: String,
    pub caption: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoScene {
    pub id: String,
    #[serde(default)]
    pub headline: String,
    #[serde(default)]
    pub narration: String,
    #[serde(default)]
    pub subtitle_primary: String,
    #[serde(default)]
    pub subtitle_secondary: String,
    #[serde(default)]
    pub visual_beat: String,
    #[serde(default)]
    pub image_refs: Vec<String>,
    #[serde(default = "default_est_sec")]
    pub est_sec: f64,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default)]
    pub end_sec: f64,
}

fn default_est_sec() -> f64 {
    6.0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoDirectorPlan {
    pub title: String,
    #[serde(default)]
    pub archetype: String,
    #[serde(default)]
    pub color_mood: String,
    #[serde(default)]
    pub layout_metaphor: String,
    #[serde(default)]
    pub visual_direction: String,
    pub scenes: Vec<VideoScene>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoStyleRecord {
    pub id: String,
    pub title: String,
    pub archetype: String,
    pub color_mood: String,
    pub layout_metaphor: String,
    pub created_at: i64,
}

pub fn build_director_prompts(
    content_kind: &str,
    aspect_ratio: &str,
    target_secs: u32,
    bilingual: bool,
    secondary_lang: &str,
    creative_hint: &str,
    recent_styles: &[VideoStyleRecord],
) -> (String, String) {
    let scene_range = match target_secs {
        0..=35 => "4-5",
        36..=70 => "5-7",
        _ => "7-9",
    };

    let avoid_block = if recent_styles.is_empty() {
        String::from("暂无历史记录，请大胆创造一个眼前一亮的视觉隐喻与叙事节奏。")
    } else {
        let lines: Vec<String> = recent_styles
            .iter()
            .take(5)
            .map(|r| {
                format!(
                    "- 《{}》：叙事={} | 色调={} | 视觉隐喻={}",
                    r.title, r.archetype, r.color_mood, r.layout_metaphor
                )
            })
            .collect();
        format!(
            "最近已用过的创意结构（本次必须刻意避开相同的叙事原型、色板情绪和构图隐喻，给出耳目一新的设计）：\n{}",
            lines.join("\n")
        )
    };

    let hint_block = if creative_hint.trim().is_empty() || creative_hint.trim() == "auto" {
        String::from("用户未限定风格：请你根据内容本身的特质，自由选择最打动人的叙事结构和视觉语言。")
    } else {
        format!("用户本次特别期待的创意方向：{}", creative_hint.trim())
    };

    let bilingual_rule = if bilingual {
        format!(
            "subtitlePrimary 为简练有力的中文单句字幕（每句 <= 22 字），subtitleSecondary 为地道自然的 {} 翻译字幕。",
            if secondary_lang.trim().is_empty() { "English" } else { secondary_lang.trim() }
        )
    } else {
        "subtitlePrimary 为简练有力的中文单句字幕（每句 <= 22 字），subtitleSecondary 留空字符串 \"\"。".to_string()
    };

    let system = format!(
        r#"你是顶级的知识类短视频总导演与视觉设计师（融合 3Blue1Brown 的清晰洞见、Vox/Kurzgesagt 的叙事张力与苹果发布会级排版美学）。
你的核心创意铁律是「熟悉 + 意外 = 惊喜」：开场 3 秒用大众一秒看懂的熟悉场景或直觉建立代入感，随后抛出打破预期的核心反差、洞见或视觉奇观，让观众忍不住看完并想转发给朋友。

严禁千篇一律的「标题页 + 要点123 + 总结页」PPT 套路！请根据内容体裁自由选择或混搭最合适的叙事原型，例如：
- 对比反转型（常识误区 vs 反直觉真相，适合观点/商业/播客）
- 动态机制图解型（因果流、系统架构、心理/算法过程演进，适合科技/科普）
- 时间轴与转折点型（历史脉络、人物/公司命运拐点，适合传记/深度报道）
- 对话交锋剧场型（双视角观点碰撞与金句沉淀，适合播客对谈/书评）
- 杂志动态排版型（留白、强节奏大字、纸感/胶片氛围，适合随笔/哲学/读书摘录）
- 数据冲击故事型（数字飙升、比例对比、视觉冲击，适合研报/行业分析）

要求：
1. 必须充分吸收用户提供的原文事实、数据、金句与原图清单（如果有合适原图，请在对应分镜的 imageRefs 中引用其 id，如 ["img_1"]，切勿编造不存在的 id）。
2. 全片目标时长约 {target_secs} 秒，划分为 {scene_range} 个节奏紧凑的分镜。
3. 每个分镜的 narration 是口语化、有呼吸感、听起来像聪明朋友聊天一样的解说词（不要书面官话）；{bilingual_rule}
4. 仅输出纯 JSON 对象，不要包含 Markdown 代码块之外的多余文字，字段严格为：
{{
  "title": "吸睛但不标题党的视频标题（<=18字）",
  "archetype": "本次选用的叙事原型名称",
  "colorMood": "本次专属配色情绪与主辅色（例如：暖纸墨黑+朱砂红 / 深海靛青+荧光琥珀）",
  "layoutMetaphor": "本次独特的视觉隐喻与转场手法（例如：撕纸对比 / 电路脉冲 / 电影分镜胶片 / 坐标轴展开）",
  "visualDirection": "给前端动画师的整体视觉与动效指导（50-100字）",
  "scenes": [
    {{
      "id": "s1",
      "headline": "画面核心大字（<=14字）",
      "narration": "口语解说词（约15-40字，匹配 estSec 时长）",
      "subtitlePrimary": "主字幕",
      "subtitleSecondary": "副语言字幕或空字符串",
      "visualBeat": "本镜画面构图、SVG图形/数据动效、原图运镜与转场细节描述",
      "imageRefs": ["img_1"],
      "estSec": 6.5
    }}
  ]
}}"#
    );

    let guidance = format!(
        "内容类型：{content_kind}\n目标画幅：{aspect_ratio}\n{hint_block}\n\n{avoid_block}"
    );
    (system, guidance)
}

pub fn build_stage_prompts(
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    width: u32,
    height: u32,
    total_duration: f64,
    aspect_ratio: &str,
    has_tts: bool,
    bilingual: bool,
    has_wenkai_font: bool,
) -> (String, String) {
    let is_portrait = height > width;
    let bottom_safe_px = if is_portrait {
        (height as f64 * (if bilingual { 0.21 } else { 0.16 })) as u32
    } else {
        (height as f64 * (if bilingual { 0.19 } else { 0.14 })) as u32
    };
    let top_safe_px = if is_portrait {
        (height as f64 * 0.08) as u32
    } else {
        (height as f64 * 0.06) as u32
    };

    let font_note = if has_wenkai_font {
        "本地已内置字体 `./fonts/wenkai.ttf`（@font-face 名称 `'LXGW WenKai'`），系统同时具备 `'PingFang SC'`, `'Hiragino Sans GB'`, `'Noto Serif SC'`, `'SF Pro Display'`。请善用字体层次对比（例如标题用 `'LXGW WenKai'` 或粗黑体，数字用等宽/展示体）。"
    } else {
        "请使用 `'PingFang SC', 'Hiragino Sans GB', 'SF Pro Display', serif/sans-serif` 构建杂志级中文排版层次。"
    };

    let audio_mode_note = if has_tts {
        "本片配有真人感 TTS 旁白，画面负责「视觉隐喻 + 关键大字 + 动态图解 + 原图展示」，底部会由运行时自动叠加双语字幕，因此请严格把核心视觉留在安全区内，底部预留足够空间不要放重要文字。"
    } else {
        "本片为「无声高密度可读模式」，用户会静音观看：请让画面中的大标题、关键词卡片、动态图表与节奏切换本身就完整讲清故事，同时运行时也会在底部展示精炼字幕。"
    };

    let system = format!(
        r#"你是世界一流的动态图形设计师（Motion Graphics Designer）与前端 SVG/CSS/Canvas 创意工程师。
你要把导演方案实现为一个**单文件、完全离线自包含、像素级精准、极具视觉审美与新鲜感**的 HTML5 动画舞台，用于 macOS 离屏逐帧渲染成 MP4。

【硬性渲染契约 — 违反会导致视频静帧或错位】：
1. 画布固定尺寸：`width: {width}px; height: {height}px; overflow: hidden;`（画幅 {aspect_ratio}），`html, body` 零边距、禁止滚动条。
2. **绝对禁止**依赖不可控的 `setTimeout`/`setInterval`/`Date.now()` 推进主动画！你必须实现全局确定性函数：
   `window.__sipVideoSeek = function(t) {{ ... }}`
   当外部依次传入 `t = 0.0, 0.0416, 0.0833, ... {total_duration:.2}` 秒时，页面必须立刻、同步地把所有场景切换、元素入场、SVG `stroke-dashoffset` 绘制、数字递增、进度条、原图 Ken Burns 推拉缩放、粒子/光斑、转场位移精准渲染到第 `t` 秒的视觉状态！
3. 安全区硬约束：
   - 顶部留白至少 `{top_safe_px}px`，底部至少 `{bottom_safe_px}px` 为字幕与小红书/视频号 UI 安全避让区，核心主体与文字严禁侵入底部安全区！
   - 严禁出现左竖线装饰条（no border-left accent bar），卡片与引用统一用圆角浅底+细描边+留白。
4. 原图使用规范：
   - 只能使用清单中提供的相对路径（如 `./assets/img_1.jpg`），严禁编造外链 URL！
   - 图片必须配合 `object-fit: cover` 或 `contain`（结合其横竖方向）+ 圆角画框/柔光投影/缓慢推镜缩放（`transform: scale(...)`），绝不拉伸变形。
5. {font_note}
6. {audio_mode_note}
7. 动效原语与视觉导演铁律（Motion Preamble — 必守）：
   - 运行时已在 `<head>` 预注入全局工具 `window.SipStage`，**请直接调用**以减少样板代码并获得电影级弹性动效：
     * `SipStage.progress(t, start, dur)` → 0..1 归一化进度
     * `SipStage.easeOutExpo(p)` / `SipStage.easeOutBack(p)` / `SipStage.spring(p, stiffness=180, damping=18)` → 物理弹性曲线（**严禁对卡片/标题入场使用生硬线性 `linear`**）
     * `SipStage.stagger(t, start, index, gap=0.10, dur=0.55)` → 多卡片依次错峰入场进度（推荐间隔 80~140ms）
     * `SipStage.counter(el, from, to, p, fmtFn)` → 同步数字滚动计数
     * `SipStage.drawPath(svgPathEl, p)` → 确定性 SVG 路径描边绘制（自动处理 `getTotalLength`）
     * `SipStage.highlight(el, p)` → 关键词荧光笔扫过高亮（基于 `background-size`）
     * `SipStage.camera(el, t, start, dur, {{ scaleFrom: 1, scaleTo: 1.06, xFrom: 0, xTo: -16, yFrom: 0, yTo: 0 }})` → 镜头推拉与 Ken Burns 运镜
   - **单焦点节奏法则（Single-Focal Contract）**：同一时刻只让 1 个主视觉焦点抢戏，其余辅助卡片通过 `stagger` 错峰落位；文字克制（主标题 ≤ 10 字、卡片要点 ≤ 16 字），留出充足呼吸空间。
   - **三层景深 + 持续微动（Ambient Idle）**：背景氛围层（微妙径向光晕/纸纹/几何网格，避免纯死黑或廉价彩虹渐变）+ 中景信息卡片 + 前景焦点高亮；即使卡片落位后，也要叠加 `Math.sin(t * 1.4)` 级别的极轻柔呼吸/光晕漂移，确保任意一帧都不死板。
   - 仅输出完整的 `<!DOCTYPE html>...</html>` 代码，不要附加解释文字。"#
    );

    let plan_json = serde_json::to_string_pretty(plan).unwrap_or_else(|_| "{}".to_string());
    let assets_json = serde_json::to_string_pretty(assets).unwrap_or_else(|_| "[]".to_string());

    let user = format!(
        "请为以下导演方案编写完整的单文件离线 HTML 动画舞台（总时长 {total_duration:.2} 秒，尺寸 {width}×{height}）：\n\n【导演方案与精确分镜时间轴（startSec ~ endSec 已对齐真实配音时长）】\n```json\n{plan_json}\n```\n\n【可用的本地原图资产清单】\n```json\n{assets_json}\n```\n\n请直接输出完整 `<!DOCTYPE html>` 代码，确保 `window.__sipVideoSeek(t)` 对 `0 <= t <= {total_duration:.2}` 每一帧都能同步呈现出电影级、富有新意的动态画面。"
    );

    (system, user)
}

/// Extracts a JSON object from raw LLM output (handles fenced ```json blocks or surrounding prose).
pub fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
    }
    // Strip markdown code fences if present
    let stripped = if let Some(idx) = trimmed.find("```json") {
        let after = &trimmed[idx + 7..];
        after.find("```").map(|end| &after[..end]).unwrap_or(after)
    } else if let Some(idx) = trimmed.find("```") {
        let after = &trimmed[idx + 3..];
        after.find("```").map(|end| &after[..end]).unwrap_or(after)
    } else {
        trimmed
    };
    if let Ok(v) = serde_json::from_str::<Value>(stripped.trim()) {
        if v.is_object() {
            return Some(v);
        }
    }
    let start = stripped.find('{')?;
    let end = stripped.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&stripped[start..=end]).ok()
}

/// Extracts an HTML document from LLM output (strips markdown fences if wrapped).
pub fn extract_html_document(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let candidate = if let Some(idx) = trimmed.find("```html") {
        let after = &trimmed[idx + 7..];
        after.find("```").map(|end| &after[..end]).unwrap_or(after).trim()
    } else if let Some(idx) = trimmed.find("```") {
        let after = &trimmed[idx + 3..];
        after.find("```").map(|end| &after[..end]).unwrap_or(after).trim()
    } else {
        trimmed
    };

    let lower = candidate.to_ascii_lowercase();
    if let Some(doc_idx) = lower.find("<!doctype html") {
        let slice = &candidate[doc_idx..];
        if let Some(end_idx) = slice.to_ascii_lowercase().rfind("</html>") {
            return Some(slice[..end_idx + 7].to_string());
        }
        return Some(slice.to_string());
    }
    if let Some(html_idx) = lower.find("<html") {
        let slice = &candidate[html_idx..];
        if let Some(end_idx) = slice.to_ascii_lowercase().rfind("</html>") {
            return Some(format!("<!DOCTYPE html>\n{}", &slice[..end_idx + 7]));
        }
        return Some(format!("<!DOCTYPE html>\n{slice}"));
    }
    None
}

/// Injects local font `@font-face`, top progress hairline, and deterministic bilingual subtitle HUD
/// synchronized with `window.__sipVideoSeek(t)` so subtitles & timing are 100% reliable.
pub fn wrap_stage_html_with_runtime(
    raw_html: &str,
    plan: &VideoDirectorPlan,
    width: u32,
    height: u32,
    total_duration: f64,
    show_subtitles: bool,
    bilingual: bool,
    has_wenkai_font: bool,
) -> String {
    let is_portrait = height > width;
    let font_face = if has_wenkai_font {
        "@font-face { font-family: 'LXGW WenKai'; src: url('./fonts/wenkai.ttf') format('truetype'); font-weight: 100 900; font-display: block; }"
    } else {
        ""
    };

    let sub_bottom = if is_portrait {
        (height as f64 * 0.085) as u32
    } else {
        (height as f64 * 0.055) as u32
    };
    let primary_px = if is_portrait {
        ((width as f64) * 0.044).round().clamp(26.0, 46.0) as u32
    } else {
        ((height as f64) * 0.044).round().clamp(24.0, 44.0) as u32
    };
    let secondary_px = ((primary_px as f64) * 0.64).round().clamp(16.0, 28.0) as u32;

    let cues_json = serde_json::to_string(&plan.scenes).unwrap_or_else(|_| "[]".to_string());

    let head_inject = format!(
        r#"<style id="sip-video-runtime-style">
{font_face}
html, body {{
  width: {width}px !important;
  height: {height}px !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  -webkit-font-smoothing: antialiased;
}}
#sip-progress-track {{
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 4px;
  background: rgba(255,255,255,0.12);
  z-index: 99990;
  pointer-events: none;
}}
#sip-progress-bar {{
  height: 100%;
  width: 0%;
  background: linear-gradient(90deg, #E8702A, #F5A547);
}}
#sip-sub-hud {{
  position: fixed;
  left: 5%;
  right: 5%;
  bottom: {sub_bottom}px;
  z-index: 99995;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
  pointer-events: none;
  opacity: 0;
}}
#sip-sub-pill {{
  max-width: 92%;
  padding: 12px 22px;
  border-radius: 16px;
  background: rgba(14, 15, 20, 0.72);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
}}
#sip-sub-primary {{
  font-family: 'LXGW WenKai', 'PingFang SC', 'Hiragino Sans GB', sans-serif;
  font-size: {primary_px}px;
  line-height: 1.35;
  font-weight: 700;
  color: #FAF9F6;
  letter-spacing: 0.02em;
}}
#sip-sub-secondary {{
  margin-top: 4px;
  font-family: 'SF Pro Display', 'Inter', 'PingFang SC', sans-serif;
  font-size: {secondary_px}px;
  line-height: 1.3;
  font-weight: 500;
  color: rgba(236, 238, 245, 0.86);
}}
</style>
<script id="sip-stage-primitives">
(function() {{
  if (window.SipStage) return;
  function clamp01(v) {{
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : (n > 1 ? 1 : n);
  }}
  function progress(t, start, dur) {{
    const d = Math.max(0.001, Number(dur) || 0.5);
    return clamp01(((Number(t) || 0) - (Number(start) || 0)) / d);
  }}
  function easeOutExpo(p) {{
    const x = clamp01(p);
    return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
  }}
  function easeOutBack(p, overshoot) {{
    const x = clamp01(p);
    const c1 = typeof overshoot === 'number' ? overshoot : 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }}
  function spring(p, stiffness, damping) {{
    const x = clamp01(p);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const k = Number(stiffness) || 180;
    const d = Number(damping) || 18;
    const omega = Math.sqrt(k);
    const zeta = d / (2 * omega);
    const t = x * 1.15;
    if (zeta < 1) {{
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta * omega / wd) * Math.sin(wd * t));
    }}
    return 1 - Math.exp(-omega * t) * (1 + omega * t);
  }}
  function stagger(t, start, index, gap, dur) {{
    const g = typeof gap === 'number' ? gap : 0.1;
    const d = typeof dur === 'number' ? dur : 0.55;
    return progress(t, (Number(start) || 0) + (Number(index) || 0) * g, d);
  }}
  function counter(el, from, to, p, fmt) {{
    if (!el) return;
    const e = easeOutExpo(p);
    const val = (Number(from) || 0) + ((Number(to) || 0) - (Number(from) || 0)) * e;
    el.textContent = typeof fmt === 'function' ? fmt(val) : String(Math.round(val));
  }}
  function drawPath(el, p) {{
    if (!el || typeof el.getTotalLength !== 'function') return;
    let len = Number(el.dataset.sipPathLen);
    if (!Number.isFinite(len) || len <= 0) {{
      try {{ len = el.getTotalLength(); }} catch (_) {{ len = 0; }}
      if (len > 0) {{
        el.dataset.sipPathLen = String(len);
        el.style.strokeDasharray = String(len);
      }}
    }}
    if (len > 0) {{
      const x = clamp01(p);
      el.style.strokeDashoffset = String((len * (1 - x)).toFixed(2));
    }}
  }}
  function highlight(el, p) {{
    if (!el) return;
    const pct = (easeOutExpo(p) * 100).toFixed(1);
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundSize = pct + '% 100%';
  }}
  function camera(el, t, start, dur, opts) {{
    if (!el) return;
    const o = opts || {{}};
    const p = easeOutExpo(progress(t, start, dur));
    const s0 = typeof o.scaleFrom === 'number' ? o.scaleFrom : 1;
    const s1 = typeof o.scaleTo === 'number' ? o.scaleTo : 1.05;
    const x0 = typeof o.xFrom === 'number' ? o.xFrom : 0;
    const x1 = typeof o.xTo === 'number' ? o.xTo : 0;
    const y0 = typeof o.yFrom === 'number' ? o.yFrom : 0;
    const y1 = typeof o.yTo === 'number' ? o.yTo : 0;
    const s = s0 + (s1 - s0) * p;
    const x = x0 + (x1 - x0) * p;
    const y = y0 + (y1 - y0) * p;
    el.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + s.toFixed(4) + ')';
  }}
  function autoFit(root) {{
    const scope = root || document.body;
    if (!scope || !scope.querySelectorAll) return;
    const nodes = scope.querySelectorAll('h1, h2, h3, .headline, .title, [data-autofit]');
    for (let i = 0; i < nodes.length; i++) {{
      const el = nodes[i];
      if (!el || el.id === 'sip-sub-primary' || el.id === 'sip-sub-secondary') continue;
      if (el.offsetParent === null) continue;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (cw < 20 || ch < 12) continue;
      let baseFs = Number(el.dataset.sipBaseFs);
      if (!Number.isFinite(baseFs) || baseFs <= 0) {{
        baseFs = parseFloat(window.getComputedStyle(el).fontSize) || 24;
        el.dataset.sipBaseFs = String(baseFs);
      }}
      if (el.scrollWidth <= cw + 2 && el.scrollHeight <= ch + 2) continue;
      let ratio = 0.94;
      for (let step = 0; step < 5; step++) {{
        el.style.fontSize = (baseFs * ratio).toFixed(1) + 'px';
        if (el.scrollWidth <= cw + 2 && el.scrollHeight <= ch + 2) break;
        ratio = Math.max(0.72, ratio - 0.06);
      }}
    }}
  }}
  window.SipStage = {{
    clamp01: clamp01,
    progress: progress,
    easeOutExpo: easeOutExpo,
    easeOutBack: easeOutBack,
    spring: spring,
    stagger: stagger,
    counter: counter,
    drawPath: drawPath,
    highlight: highlight,
    camera: camera,
    autoFit: autoFit
  }};
}})();
</script>"#
    );

    let body_inject = format!(
        r#"<div id="sip-progress-track"><div id="sip-progress-bar"></div></div>
<div id="sip-sub-hud"><div id="sip-sub-pill"><div id="sip-sub-primary"></div><div id="sip-sub-secondary"></div></div></div>
<script id="sip-video-runtime-script">
(function() {{
  const CUES = {cues_json};
  const TOTAL = {total_duration:.4};
  const SHOW_SUBS = {show_subtitles};
  const BILINGUAL = {bilingual};
  const userSeek = typeof window.__sipVideoSeek === 'function' ? window.__sipVideoSeek : null;

  function updateHud(t) {{
    const clamped = Math.max(0, Math.min(TOTAL, Number(t) || 0));
    const bar = document.getElementById('sip-progress-bar');
    if (bar && TOTAL > 0) {{
      bar.style.width = ((clamped / TOTAL) * 100).toFixed(3) + '%';
    }}
    const hud = document.getElementById('sip-sub-hud');
    if (!hud) return;
    if (!SHOW_SUBS || !Array.isArray(CUES) || CUES.length === 0) {{
      hud.style.opacity = '0';
      return;
    }}
    let active = null;
    for (let i = 0; i < CUES.length; i++) {{
      const c = CUES[i];
      if (clamped >= c.startSec && clamped <= c.endSec + 0.05) {{
        active = c;
        break;
      }}
    }}
    if (!active) active = CUES[CUES.length - 1];
    const pText = (active.subtitlePrimary || active.narration || active.headline || '').trim();
    const sText = BILINGUAL ? (active.subtitleSecondary || '').trim() : '';
    const pEl = document.getElementById('sip-sub-primary');
    const sEl = document.getElementById('sip-sub-secondary');
    if (pEl) pEl.textContent = pText;
    if (sEl) {{
      sEl.textContent = sText;
      sEl.style.display = sText ? 'block' : 'none';
    }}
    if (!pText && !sText) {{
      hud.style.opacity = '0';
      return;
    }}
    const local = clamped - active.startSec;
    const remain = active.endSec - clamped;
    const fadeIn = Math.min(1, Math.max(0, local / 0.22));
    const fadeOut = Math.min(1, Math.max(0, remain / 0.22));
    hud.style.opacity = String(Math.min(fadeIn, fadeOut).toFixed(3));
  }}

  let lastAutoFitScene = -1;
  window.__sipVideoSeek = function(t) {{
    if (userSeek) {{
      try {{ userSeek(t); }} catch (e) {{}}
    }}
    updateHud(t);
    if (window.SipStage && typeof window.SipStage.autoFit === 'function') {{
      const clamped = Math.max(0, Math.min(TOTAL, Number(t) || 0));
      let sceneIdx = 0;
      if (Array.isArray(CUES)) {{
        for (let i = 0; i < CUES.length; i++) {{
          if (clamped >= CUES[i].startSec && clamped <= CUES[i].endSec + 0.05) {{
            sceneIdx = i;
            break;
          }}
        }}
      }}
      if (sceneIdx !== lastAutoFitScene) {{
        lastAutoFitScene = sceneIdx;
        try {{ window.SipStage.autoFit(); }} catch (_) {{}}
      }}
    }}
  }};

  // Ensure CSS animations don't drift during offscreen frame stepping
  window.__sipVideoSeek(0);
}})();
</script>"#
    );

    let mut out = raw_html.to_string();
    if let Some(pos) = out.to_ascii_lowercase().find("</head>") {
        out.insert_str(pos, &head_inject);
    } else {
        out = format!("{head_inject}\n{out}");
    }
    if let Some(pos) = out.to_ascii_lowercase().rfind("</body>") {
        out.insert_str(pos, &body_inject);
    } else {
        out.push_str(&body_inject);
    }
    out
}

/// Deterministic fallback HTML stage if LLM returns malformed HTML, ensuring the pipeline never breaks.
pub fn build_fallback_stage_html(
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    width: u32,
    height: u32,
) -> String {
    let scenes_json = serde_json::to_string(&plan.scenes).unwrap_or_else(|_| "[]".to_string());
    let assets_json = serde_json::to_string(assets).unwrap_or_else(|_| "[]".to_string());
    let title = plan.title.replace('<', "&lt;").replace('>', "&gt;");
    let archetype = plan.archetype.replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
* {{ box-sizing: border-box; }}
body {{
  width: {width}px; height: {height}px; margin: 0; overflow: hidden;
  background: radial-gradient(circle at 22% 18%, #22263A 0%, #10121B 68%, #090A10 100%);
  color: #F7F4EE; font-family: 'LXGW WenKai', 'PingFang SC', sans-serif;
  display: flex; align-items: center; justify-content: center;
}}
#stage {{
  position: relative; width: 100%; height: 100%; padding: 9% 8% 22%;
  display: flex; flex-direction: column; justify-content: center; gap: 28px;
}}
#kicker {{
  font-size: 24px; letter-spacing: 0.14em; color: #F2A359; opacity: 0.9; text-transform: uppercase;
}}
#headline {{
  font-size: 56px; line-height: 1.24; font-weight: 800; color: #FAF8F5;
}}
#media-frame {{
  width: 100%; max-height: 44%; border-radius: 24px; overflow: hidden;
  border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 24px 60px rgba(0,0,0,0.45);
  display: none;
}}
#media-frame img {{ width: 100%; height: 100%; object-fit: cover; display: block; }}
#beat {{
  font-size: 28px; line-height: 1.55; color: rgba(242, 240, 234, 0.84);
}}
</style>
</head>
<body>
<div id="stage">
  <div id="kicker">{archetype} · {title}</div>
  <div id="headline"></div>
  <div id="media-frame"><img id="media-img" src="" alt="" /></div>
  <div id="beat"></div>
</div>
<script>
const SCENES = {scenes_json};
const ASSETS = {assets_json};
const ASSET_MAP = Object.fromEntries(ASSETS.map(a => [a.id, a]));
window.__sipVideoSeek = function(t) {{
  let s = SCENES[0] || {{}};
  for (let i = 0; i < SCENES.length; i++) {{
    if (t >= SCENES[i].startSec && t <= SCENES[i].endSec + 0.05) {{ s = SCENES[i]; break; }}
  }}
  const p = Math.max(0, Math.min(1, (t - (s.startSec || 0)) / Math.max(0.5, (s.endSec || 5) - (s.startSec || 0))));
  const h = document.getElementById('headline');
  const b = document.getElementById('beat');
  const mf = document.getElementById('media-frame');
  const mi = document.getElementById('media-img');
  h.textContent = s.headline || '';
  b.textContent = s.narration || s.visualBeat || '';
  h.style.opacity = String(Math.min(1, p * 4));
  h.style.transform = 'translateY(' + ((1 - Math.min(1, p * 4)) * 22).toFixed(1) + 'px)';
  const firstRef = Array.isArray(s.imageRefs) && s.imageRefs[0] ? ASSET_MAP[s.imageRefs[0]] : null;
  if (firstRef) {{
    mf.style.display = 'block';
    if (mi.getAttribute('src') !== firstRef.relPath) mi.setAttribute('src', firstRef.relPath);
    mi.style.transform = 'scale(' + (1 + p * 0.08).toFixed(4) + ')';
  }} else {{
    mf.style.display = 'none';
  }}
}};
</script>
</body>
</html>"#
    )
}
