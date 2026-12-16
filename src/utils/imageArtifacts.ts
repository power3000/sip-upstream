/**
 * [INPUT]: signal and Storage from "nsh"
 * [OUTPUT]: exports ImageAspectRatio, ImageStylePresetId, IMAGE_ASPECT_RATIOS, IMAGE_STYLE_PRESETS, AiImageArtifactData, serializeImageArtifactBlock, parseImageArtifactBlock, extractImageRatioFromText, extractImageStyleFromText, applyImageStyleToPrompt, sharedImageRatio, sharedImageStyle, setSharedImageRatio, setSharedImageStyle, hydrateImagePrefsFromSettings
 * [POS]: Shared frontend contract for conversational AI image generation (5 aspect ratios with platform semantics, live NL ratio/style parsing, sip-image artifact serialization, and cross-reader preference persistence)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage } from "nsh";

export type ImageAspectRatio = "1:1" | "3:4" | "4:3" | "16:9" | "9:16";
export type ImageStylePresetId = "auto" | "infographic" | "editorial" | "minimal" | "whiteboard";

export interface ImageAspectRatioSpec {
  id: ImageAspectRatio;
  label: string;
  shortLabel: string;
  hint: string;
  /** Miniature aspect-frame dimensions (px) for instant visual shape recognition */
  boxW: number;
  boxH: number;
}

export const IMAGE_ASPECT_RATIOS: readonly ImageAspectRatioSpec[] = [
  { id: "1:1", label: "1:1 方图", shortLabel: "1:1", hint: "头像 / 朋友圈 / 概念卡", boxW: 11, boxH: 11 },
  { id: "3:4", label: "3:4 小红书", shortLabel: "3:4", hint: "小红书 / 竖版图解", boxW: 9, boxH: 12 },
  { id: "4:3", label: "4:3 幻灯片", shortLabel: "4:3", hint: "PPT / 课件配图", boxW: 12, boxH: 9 },
  { id: "16:9", label: "16:9 横屏", shortLabel: "16:9", hint: "公众号封面 / B站 / 宽屏", boxW: 14, boxH: 8 },
  { id: "9:16", label: "9:16 竖屏", shortLabel: "9:16", hint: "抖音 / 视频号 / 手机壁纸", boxW: 8, boxH: 14 },
] as const;

export interface ImageStylePresetSpec {
  id: ImageStylePresetId;
  label: string;
  desc: string;
  directive: string;
}

export const IMAGE_STYLE_PRESETS: readonly ImageStylePresetSpec[] = [
  {
    id: "auto",
    label: "智能匹配",
    desc: "按你的描述自由发挥",
    directive: "",
  },
  {
    id: "infographic",
    label: "信息图解",
    desc: "浅米白底色、清晰卡片层级与逻辑箭头",
    directive:
      "视觉风格：现代编辑杂志风中文信息图（Infographic），温润浅米白底色、清晰的模块分区与逻辑箭头、高对比度中文标题与要点，排版克制留白。",
  },
  {
    id: "editorial",
    label: "杂志插画",
    desc: "New Yorker / Monocle 质感叙事插画",
    directive:
      "视觉风格：高级编辑杂志概念插画，细腻纸纹质感、克制的暖色与墨色对比、强烈视觉隐喻与留白构图，无廉价高饱和滤镜。",
  },
  {
    id: "minimal",
    label: "极简概念",
    desc: "几何符号与高反差隐喻，一眼看懂",
    directive:
      "视觉风格：极简主义视觉隐喻图，干净纯色背景、精炼几何图形与单一视觉焦点，构图平衡克制、一眼传达核心思想。",
  },
  {
    id: "whiteboard",
    label: "手绘白板",
    desc: "像老师边讲边画的清晰手绘笔记",
    directive:
      "视觉风格：清晰手绘白板视觉笔记（Sketchnote），马克笔线条、荧光暖橙重点标注、简洁手绘小图标与结构框，中文清晰可读。",
  },
] as const;

export interface AiImageArtifactData {
  id: string;
  title?: string;
  prompt: string;
  rawPrompt?: string;
  revisedPrompt?: string;
  fileUrl: string;
  path?: string;
  aspectRatio: ImageAspectRatio;
  style?: ImageStylePresetId;
  provider?: string;
  model?: string;
  elapsedMs?: number;
}

export function normalizeImageAspectRatio(raw?: string | null): ImageAspectRatio {
  const s = (raw ?? "").trim();
  if (s === "3:4" || s === "4:3" || s === "16:9" || s === "9:16" || s === "1:1") {
    return s;
  }
  return "1:1";
}

export function getImageAspectRatioSpec(ratio: ImageAspectRatio): ImageAspectRatioSpec {
  return IMAGE_ASPECT_RATIOS.find((r) => r.id === ratio) ?? IMAGE_ASPECT_RATIOS[0]!;
}

export function getImageStylePreset(style: ImageStylePresetId): ImageStylePresetSpec {
  return IMAGE_STYLE_PRESETS.find((s) => s.id === style) ?? IMAGE_STYLE_PRESETS[0]!;
}

/**
 * Extract an explicit or platform-implied aspect ratio from natural language text.
 * Returns null if the user didn't mention any size/platform hint (so the remembered ratio applies).
 */
export function extractImageRatioFromText(raw: string): {
  ratio: ImageAspectRatio | null;
  matchedLabel?: string;
} {
  const text = raw.trim();
  if (!text) return { ratio: null };

  // 1. Explicit numeric ratio (e.g. 16:9, 16：9, 3/4, --ar 9:16, 16比9)
  const explicit = text.match(/(?:--ar\s*)?(16|9|4|3|1)\s*[:：/比]\s*(9|16|3|4|1)(?!\d)/i);
  if (explicit) {
    const pair = `${explicit[1]}:${explicit[2]}`;
    if (pair === "16:9" || pair === "9:16" || pair === "3:4" || pair === "4:3" || pair === "1:1") {
      return { ratio: pair, matchedLabel: pair };
    }
  }

  // 2. Platform & orientation semantics (ordered from most specific to general)
  if (/(?:小红书|竖卡|图文流)/i.test(text)) {
    return { ratio: "3:4", matchedLabel: "小红书 3:4" };
  }
  if (/(?:抖音|视频号|快手|reels|shorts|手机壁纸|手机竖屏|竖屏|9比16)/i.test(text)) {
    return { ratio: "9:16", matchedLabel: "竖屏 9:16" };
  }
  if (/(?:公众号封面|文章封面|头图|横屏|宽屏|横图|横版|b站|bilibili|youtube|电脑壁纸|桌面壁纸|landscape)/i.test(text)) {
    return { ratio: "16:9", matchedLabel: "横屏 16:9" };
  }
  if (/(?:幻灯片|课件|ppt配图|ppt图|4比3)/i.test(text)) {
    return { ratio: "4:3", matchedLabel: "幻灯片 4:3" };
  }
  if (/(?:方图|正方形|头像|square|1比1)/i.test(text)) {
    return { ratio: "1:1", matchedLabel: "方图 1:1" };
  }
  if (/(?:竖图|竖版|portrait)/i.test(text)) {
    return { ratio: "3:4", matchedLabel: "竖图 3:4" };
  }

  return { ratio: null };
}

/** Extract an implied visual style preset from natural language text. */
export function extractImageStyleFromText(raw: string): ImageStylePresetId | null {
  const text = raw.trim();
  if (!text) return null;
  if (/(?:手绘|白板|粉笔|涂鸦|sketchnote|草图)/i.test(text)) return "whiteboard";
  if (/(?:信息图|图解|流程图|架构图|示意图|知识卡|infographic)/i.test(text)) return "infographic";
  if (/(?:杂志|插画|绘本|editorial)/i.test(text)) return "editorial";
  if (/(?:极简|概念图|扁平|minimal)/i.test(text)) return "minimal";
  return null;
}

/** Append the selected visual style directive to a prompt without duplicating if already present. */
export function applyImageStyleToPrompt(prompt: string, style: ImageStylePresetId): string {
  const base = prompt.trim();
  if (!base || style === "auto") return base;
  const spec = getImageStylePreset(style);
  if (!spec.directive) return base;
  if (base.includes(spec.directive)) return base;
  return `${base}\n\n${spec.directive}`;
}

export function serializeImageArtifactBlock(data: AiImageArtifactData): string {
  const json = JSON.stringify(data);
  const caption = data.revisedPrompt?.trim() ? `\n\n${data.revisedPrompt.trim()}` : "";
  return `\`\`\`sip-image\n${json}\n\`\`\`${caption}`;
}

export function parseImageArtifactBlock(rawCode: string): AiImageArtifactData | null {
  try {
    const parsed = JSON.parse(rawCode.trim()) as Partial<AiImageArtifactData>;
    if (!parsed || typeof parsed !== "object" || !parsed.fileUrl) return null;
    const styleRaw = parsed.style;
    const style: ImageStylePresetId | undefined =
      styleRaw === "auto" ||
      styleRaw === "infographic" ||
      styleRaw === "editorial" ||
      styleRaw === "minimal" ||
      styleRaw === "whiteboard"
        ? styleRaw
        : undefined;
    return {
      id: String(parsed.id || `img-${Date.now()}`),
      title: typeof parsed.title === "string" ? parsed.title : undefined,
      prompt: String(parsed.prompt || ""),
      rawPrompt: typeof parsed.rawPrompt === "string" ? parsed.rawPrompt : undefined,
      revisedPrompt: typeof parsed.revisedPrompt === "string" ? parsed.revisedPrompt : undefined,
      fileUrl: String(parsed.fileUrl),
      path: typeof parsed.path === "string" ? parsed.path : undefined,
      aspectRatio: normalizeImageAspectRatio(parsed.aspectRatio),
      style,
      provider: typeof parsed.provider === "string" ? parsed.provider : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
      elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : undefined,
    };
  } catch {
    return null;
  }
}

// ── Shared Cross-Reader Preference Persistence ───────────────────────────────
const IMAGE_PREFS_STORAGE_KEY = "sip.chat.imagePrefs.v1";

interface StoredImagePrefs {
  aspectRatio: ImageAspectRatio;
  style: ImageStylePresetId;
}

export const sharedImageRatio = signal<ImageAspectRatio>("3:4");
export const sharedImageStyle = signal<ImageStylePresetId>("auto");

let hasLoadedStoredPrefs = false;
let userHasStoredOverride = false;

void Storage.getItem(IMAGE_PREFS_STORAGE_KEY)
  .then((raw) => {
    hasLoadedStoredPrefs = true;
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<StoredImagePrefs>;
    if (parsed.aspectRatio) {
      sharedImageRatio.set(normalizeImageAspectRatio(parsed.aspectRatio));
      userHasStoredOverride = true;
    }
    if (
      parsed.style === "auto" ||
      parsed.style === "infographic" ||
      parsed.style === "editorial" ||
      parsed.style === "minimal" ||
      parsed.style === "whiteboard"
    ) {
      sharedImageStyle.set(parsed.style);
    }
  })
  .catch(() => {
    hasLoadedStoredPrefs = true;
  });

function persistImagePrefs() {
  const payload: StoredImagePrefs = {
    aspectRatio: sharedImageRatio(),
    style: sharedImageStyle(),
  };
  void Storage.setItem(IMAGE_PREFS_STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
}

export function setSharedImageRatio(ratio: ImageAspectRatio) {
  userHasStoredOverride = true;
  sharedImageRatio.set(normalizeImageAspectRatio(ratio));
  persistImagePrefs();
}

export function setSharedImageStyle(style: ImageStylePresetId) {
  sharedImageStyle.set(style);
  persistImagePrefs();
}

/** Hydrate initial ratio from Settings › ImageGen default if user hasn't picked one in chat yet. */
export function hydrateImagePrefsFromSettings(subcast?: Record<string, unknown> | null) {
  if (userHasStoredOverride) return;
  const rawSize = typeof subcast?.imageSize === "string" ? subcast.imageSize.trim() : "";
  if (rawSize && hasLoadedStoredPrefs) {
    sharedImageRatio.set(normalizeImageAspectRatio(rawSize));
  } else if (rawSize && !userHasStoredOverride) {
    sharedImageRatio.set(normalizeImageAspectRatio(rawSize));
  }
}
