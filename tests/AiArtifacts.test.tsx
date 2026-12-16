/**
 * [INPUT]: depends on expect, test from "nsh/test", aiArtifacts from ../src/utils/aiArtifacts, SIP_THEMES from ../src/utils/tokens
 * [OUTPUT]: verifies mindmap Markdown outline parsing (headings + bullets + podcast timestamps), streaming/closed AI Artifact fence splitting, HTML vs plain code snippet disambiguation, and self-contained offline canvas HTML generation
 * [POS]: Automated regression suite for Sip built-in AI Artifacts engine (mindmap / svg / html)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  buildArtifactCanvasHtml,
  buildMindMapPrompt,
  buildVisualArtifactPrompt,
  parseMindMapMarkdown,
  splitAiArtifactSegments,
} from "../src/utils/aiArtifacts";
import {
  detectVideoIntent,
  serializeVideoArtifactBlock,
  shouldSuggestVideoForAnswer,
} from "../src/utils/videoArtifacts";
import {
  applyImageStyleToPrompt,
  extractImageRatioFromText,
  extractImageStyleFromText,
  serializeImageArtifactBlock,
} from "../src/utils/imageArtifacts";
import {
  DEFAULT_QUICK_PROMPTS,
  filterSlashMenuItems,
  parseSlashMenuQuery,
} from "../src/utils/quickPrompts";
import { SIP_THEMES } from "../src/utils/tokens";

test("parseMindMapMarkdown 解析层级标题、无序列表与播客时间戳", () => {
  const md = [
    "# 深度工作方法论",
    "## 核心原则",
    "### 减少浅层切换 [04:15]",
    "- 每次切换损耗 20 分钟注意力",
    "## 实践工具",
    "### 时间块规划 [[18:30]](sip-cue://1110)",
  ].join("\n");

  const parsed = parseMindMapMarkdown(md);
  expect(parsed.root.text).toBe("深度工作方法论");
  expect(parsed.branchCount).toBe(2);
  expect(parsed.nodeCount).toBe(6);
  expect(parsed.root.children[0].children[0].timeLabel).toBe("04:15");
  expect(parsed.root.children[0].children[0].timeSec).toBe(255);
  expect(parsed.root.children[1].children[0].timeLabel).toBe("18:30");
  expect(parsed.root.children[1].children[0].timeSec).toBe(1110);
});

test("splitAiArtifactSegments 区分 mindmap / artifact 与普通代码片段，并平滑处理流式未闭合代码块", () => {
  const full = [
    "先看核心结构：",
    "```mindmap",
    "# AI 读书工作流",
    "## 输入",
    "### RSS 与播客",
    "## 输出",
    "### 思维导图与卡片",
    "```",
    "普通代码保持原样：",
    "```html",
    "<div>hello</div>",
    "```",
    "```artifact",
    "<style>.card{padding:12px}</style><div class='card'><h1>交互对比</h1></div>",
    "```",
  ].join("\n");

  const segs = splitAiArtifactSegments(full, false);
  const artifacts = segs.filter((s) => s.kind === "artifact");
  expect(artifacts.length).toBe(2);
  if (artifacts[0].kind === "artifact") {
    expect(artifacts[0].artifact.kind).toBe("mindmap");
    expect(artifacts[0].artifact.title).toBe("AI 读书工作流");
    expect(artifacts[0].artifact.streaming).toBe(false);
  }
  if (artifacts[1].kind === "artifact") {
    expect(artifacts[1].artifact.kind).toBe("html");
    expect(artifacts[1].artifact.title).toBe("交互对比");
  }

  // Unclosed streaming mindmap fence should render as streaming artifact card
  const streamingMd = "正在整理：\n```mindmap\n# 流式主题\n## 分支一\n";
  const streamSegs = splitAiArtifactSegments(streamingMd, true);
  const streamArt = streamSegs.find((s) => s.kind === "artifact");
  expect(Boolean(streamArt)).toBe(true);
  if (streamArt && streamArt.kind === "artifact") {
    expect(streamArt.artifact.streaming).toBe(true);
    expect(streamArt.artifact.mindmap?.nodeCount).toBe(2);
  }
});

test("buildArtifactCanvasHtml 与提示词模板生成自包含离线画布", () => {
  expect(buildMindMapPrompt("article")).toContain("```mindmap");
  expect(buildVisualArtifactPrompt("media")).toContain("```artifact");

  const segs = splitAiArtifactSegments("```mindmap\n# 测试导图\n## 一级\n### 二级\n```", false);
  const art = segs.find((s) => s.kind === "artifact");
  expect(Boolean(art)).toBe(true);
  if (art && art.kind === "artifact") {
    const html = buildArtifactCanvasHtml(art.artifact, SIP_THEMES[0].light, false);
    expect(html).toContain("LXGW WenKai");
    expect(html).toContain("exportPng");
    expect(html).toContain("测试导图");
  }

  const infoSegs = splitAiArtifactSegments(
    "```infographic\ninfographic list-row-simple-horizontal-arrow\ndata\n  title 三步精读法\n  items\n    - label 速览\n      desc 抓骨架\n```",
    false
  );
  const infoArt = infoSegs.find((s) => s.kind === "artifact");
  expect(Boolean(infoArt)).toBe(true);
  if (infoArt && infoArt.kind === "artifact") {
    expect(infoArt.artifact.kind).toBe("infographic");
    expect(infoArt.artifact.title).toBe("三步精读法");
    const html = buildArtifactCanvasHtml(
      infoArt.artifact,
      SIP_THEMES[0].light,
      false,
      "http://127.0.0.1:43210"
    );
    expect(html).toContain("/engine/infographic.min.js");
    expect(html).toContain("AntVInfographic");
    expect(html).toContain("三步精读法");
  }
});

test("sip-video 围栏块解析、意图识别与主动推荐芯片判定", () => {
  const md = serializeVideoArtifactBlock({
    id: "vid-test-1",
    title: "注意力机制精讲",
    archetype: "动态机制图解",
    layoutMetaphor: "矩阵光束汇聚",
    mp4Path: "/tmp/video.mp4",
    mp4Url: "file:///tmp/video.mp4",
    posterUrl: "file:///tmp/poster.jpg",
    aspectRatio: "9:16",
    width: 720,
    height: 1280,
    fps: 24,
    durationSec: 42,
    hasAudio: true,
    bilingual: true,
  });

  const segs = splitAiArtifactSegments(md, false);
  const vidArt = segs.find((s) => s.kind === "artifact");
  expect(Boolean(vidArt)).toBe(true);
  if (vidArt && vidArt.kind === "artifact") {
    expect(vidArt.artifact.kind).toBe("video");
    expect(vidArt.artifact.title).toBe("注意力机制精讲");
    expect(vidArt.artifact.video?.mp4Url).toBe("file:///tmp/video.mp4");
    expect(vidArt.artifact.video?.bilingual).toBe(true);
  }

  expect(detectVideoIntent("/视频 把这篇文章做成反转科普").mode).toBe("direct");
  expect(detectVideoIntent("帮我生成一个讲解视频").mode).toBe("direct");
  expect(detectVideoIntent("这篇文章的核心观点是什么？").mode).toBe("none");

  expect(shouldSuggestVideoForAnswer("太短了")).toBe(false);
  expect(
    shouldSuggestVideoForAnswer(
      "## 核心原理拆解\n1. 第一步先建立直觉模型，理解输入如何转化为向量表示。\n2. 第二步通过对比机制找出关键注意力权重，放大重要信息。\n3. 第三步综合全局上下文输出结论，从而在复杂长文中保持精准推理与高信息密度。这套机制不仅解释了模型为何擅长总结，也揭示了它在多模态任务中的本质优势。"
    )
  ).toBe(true);
});

test("obsidianmd/pele 同步渲染 mermaid 围栏块为 Sip 主题化 SVG 与可导出画布", () => {
  const md = "结构如下：\n```mermaid\nflowchart LR\n  A[阅读原文] --> B[提炼框架]\n  B --> C[输出卡片]\n```\n";
  const segs = splitAiArtifactSegments(md, false);
  const mmd = segs.find((s) => s.kind === "artifact");
  expect(Boolean(mmd)).toBe(true);
  if (mmd && mmd.kind === "artifact") {
    expect(mmd.artifact.kind).toBe("mermaid");
    expect(mmd.artifact.mermaid?.svg).toContain("<svg");
    const html = buildArtifactCanvasHtml(mmd.artifact, SIP_THEMES[0].light, false);
    expect(html).toContain("--pele-accent");
    expect(html).toContain("exportPng");
    expect(html).toContain("阅读原文");
  }
});

test("imageArtifacts 自动识别显式比例、平台语义与视觉风格", () => {
  expect(extractImageRatioFromText("帮我画一张 16:9 的系统架构图").ratio).toBe("16:9");
  expect(extractImageRatioFromText("/画图 小红书知识卡片").ratio).toBe("3:4");
  expect(extractImageRatioFromText("做一张抖音竖屏封面").ratio).toBe("9:16");
  expect(extractImageRatioFromText("生成一个幻灯片配图").ratio).toBe("4:3");
  expect(extractImageRatioFromText("画一个方图头像").ratio).toBe("1:1");
  expect(extractImageRatioFromText("画一只可爱的柴犬").ratio).toBe(null);

  expect(extractImageStyleFromText("画一张信息图解说明这个原理")).toBe("infographic");
  expect(extractImageStyleFromText("手绘白板笔记风")).toBe("whiteboard");
  expect(extractImageStyleFromText("高级杂志插画")).toBe("editorial");

  const styled = applyImageStyleToPrompt("解释 Transformer 注意力机制", "infographic");
  expect(styled).toContain("Infographic");
});

test("sip-image 围栏块可完整序列化并被 splitAiArtifactSegments 解析为 image artifact", () => {
  const md = serializeImageArtifactBlock({
    id: "img-test-1",
    title: "核心概念图解",
    prompt: "画一张 3:4 小红书信息图",
    rawPrompt: "画一张 3:4 小红书信息图",
    revisedPrompt: "现代编辑杂志风中文信息图",
    fileUrl: "file:///tmp/sip-img-test.png",
    path: "/tmp/sip-img-test.png",
    aspectRatio: "3:4",
    style: "infographic",
    provider: "doubao",
    model: "seedream-4.5",
    elapsedMs: 3200,
  });
  const segs = splitAiArtifactSegments(md, false);
  const imgSeg = segs.find((s) => s.kind === "artifact");
  expect(Boolean(imgSeg)).toBe(true);
  if (imgSeg && imgSeg.kind === "artifact") {
    expect(imgSeg.artifact.kind).toBe("image");
    expect(imgSeg.artifact.image?.aspectRatio).toBe("3:4");
    expect(imgSeg.artifact.image?.style).toBe("infographic");
    expect(imgSeg.artifact.image?.fileUrl).toBe("file:///tmp/sip-img-test.png");
    expect(imgSeg.artifact.image?.rawPrompt).toBe("画一张 3:4 小红书信息图");
  }
});

test("parseSlashMenuQuery 与 filterSlashMenuItems 精准触发并模糊匹配创作模式与快捷指令", () => {
  expect(parseSlashMenuQuery("/")).toBe("");
  expect(parseSlashMenuQuery("/画")).toBe("画");
  expect(parseSlashMenuQuery("/fey")).toBe("fey");
  // 输入空格后关闭菜单进入参数输入态，且句中斜杠不误触
  expect(parseSlashMenuQuery("/画图 一只猫")).toBe(null);
  expect(parseSlashMenuQuery("https://example.com/a")).toBe(null);
  expect(parseSlashMenuQuery("对比 A/B 方案")).toBe(null);

  const all = filterSlashMenuItems("", {
    scope: "article",
    hasVideoMode: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(all[0]?.kind).toBe("mode");
  expect(all.some((i) => i.kind === "mode" && i.slash === "小红书" && i.ratio === "3:4")).toBe(true);
  expect(all.some((i) => i.kind === "prompt" && i.slash === "feynman")).toBe(true);

  const fuzzy = filterSlashMenuItems("fyn", {
    scope: "all",
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(fuzzy.some((i) => i.kind === "prompt" && i.slash === "feynman")).toBe(true);

  const xhs = filterSlashMenuItems("xhs", {
    scope: "all",
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(xhs[0]?.kind).toBe("mode");
  if (xhs[0]?.kind === "mode") {
    expect(xhs[0].ratio).toBe("3:4");
  }
});
