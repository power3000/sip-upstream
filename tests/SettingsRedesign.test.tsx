/**
 * [INPUT]: depends on expect, open, test from "nsh/test"
 * [OUTPUT]: verifies collapsible searchable AgentModelSelector, searchable ScenarioPicker, and left-rail instant Settings Search navigation
 * [POS]: Regression suite for redesigned Sip Settings architecture & large model catalog UX
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { detectImageIntent } from "../src/components/AiChatPrimitives";
import { resolveProviderEfforts } from "../src/components/BrandIcon";
import {
  DEFAULT_QUICK_PROMPTS,
  expandSlashQuickPrompt,
  filterQuickPrompts,
  listQuickPromptCategories,
} from "../src/utils/quickPrompts";

test("resolveProviderEfforts 确保 Codex CLI 即使未拉取远端模型或使用自定义模型也始终可设推理强度", () => {
  const fallback = resolveProviderEfforts({}, [], "cli-codex", "");
  expect(fallback).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  const customMdl = resolveProviderEfforts({}, [], "cli-codex", "gpt-5.6-codex");
  expect(customMdl).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  const claudeNone = resolveProviderEfforts({}, [], "cli-claude", "sonnet");
  expect(claudeNone).toEqual([]);
});

test("quickPrompts 默认不强制分类，支持用户自定义分类筛选与 /slash 展开，且不干扰 /画图", () => {
  expect(DEFAULT_QUICK_PROMPTS.length).toBeGreaterThanOrEqual(8);
  expect(listQuickPromptCategories(DEFAULT_QUICK_PROMPTS)).toEqual([]);
  const custom = [
    { id: "c1", title: "拆商业模式", category: "商业", scope: "all" as const, body: "分析商业模式" },
    { id: "c2", title: "润色标题", category: "写作", scope: "all" as const, body: "优化标题" },
  ];
  expect(listQuickPromptCategories(custom)).toEqual(["商业", "写作"]);
  expect(filterQuickPrompts(custom, { category: "写作" }).map((x) => x.id)).toEqual(["c2"]);
  expect(expandSlashQuickPrompt("/feynman")).toContain("费曼学习法");
  expect(expandSlashQuickPrompt("/redteam 重点看商业模式")).toContain("补充要求：重点看商业模式");
  expect(expandSlashQuickPrompt("/画图 一只小狗")).toBeNull();
});

test("detectImageIntent 精准识别自然语言生图、图文并茂配图，并排除文本总结与原理提问", () => {
  expect(detectImageIntent("生成一个小狗")).toEqual({ mode: "direct", prompt: "生成一个小狗" });
  expect(detectImageIntent("调用图片模型生成一个小狗")).toEqual({
    mode: "direct",
    prompt: "调用图片模型生成一个小狗",
  });
  expect(detectImageIntent("/画图 一只柴犬在草地奔跑")).toEqual({
    mode: "direct",
    prompt: "一只柴犬在草地奔跑",
  });
  expect(detectImageIntent("帮我画一张极简信息图")).toEqual({
    mode: "direct",
    prompt: "帮我画一张极简信息图",
  });
  expect(detectImageIntent("生成漂亮信息图")).toEqual({
    mode: "direct",
    prompt: "生成漂亮信息图",
  });
  expect(detectImageIntent("生成 SVG 信息图")).toEqual({ mode: "none" });
  expect(detectImageIntent("解释一下量子纠缠原理并配一张图")).toEqual({
    mode: "with_answer",
    promptHint: "解释一下量子纠缠原理并配一张图",
  });
  expect(detectImageIntent("生成一个总结")).toEqual({ mode: "none" });
  expect(detectImageIntent("为什么 AI 对话不能生成图片")).toEqual({ mode: "none" });
  expect(detectImageIntent("如何用 Codex 生图？")).toEqual({ mode: "none" });
});

test("大量模型默认折叠并支持关键词搜索选型、场景路由搜索与全局设置搜索跳转", async () => {
  using app = await open("./SettingsRedesign.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-ai");

  // 1. Magpie 风格本机 Agent 胶囊：Claude Code 无推理档时不显示 effort 胶囊
  await app.waitFor("text:Claude Code");
  await app.waitFor("id:agent-models-toggle-cli-claude");
  expect(app.shows("id:agent-effort-chip-cli-claude-trigger")).toBe(false);

  // 1b. 带原生推理档的 Agent（Codex CLI）按需显露 Magpie 同行 effort 下拉胶囊（low / medium / high / xhigh）
  await app.waitFor("text:Codex CLI");
  await app.waitFor("id:agent-effort-chip-cli-codex-trigger");
  await app.press("id:agent-effort-chip-cli-codex-trigger");
  await app.waitFor("id:agent-effort-chip-cli-codex-xhigh");
  await app.press("id:agent-effort-chip-cli-codex-xhigh");
  await app.waitFor("text:已设 Codex CLI 推理档：xhigh");

  // 2. 大体量 Agent（OpenCode 30 个模型）默认折叠在 Magpie 胶囊中，绝不平铺刷屏
  await app.waitFor("text:OpenCode");
  await app.waitFor("id:agent-models-toggle-cli-opencode");
  expect(app.shows("text:(30)")).toBe(true);
  expect(app.shows("text:glm-5.1-high")).toBe(false);

  // 3. 展开 OpenCode Magpie 双栏模型弹层并搜索 "glm 5.1"，选中 glm-5.1-high 后自动收起并更新当前胶囊
  await app.press("id:agent-models-toggle-cli-opencode");
  await app.waitFor("id:agent-model-search-cli-opencode");
  await app.type("id:agent-model-search-cli-opencode", "glm 5.1");
  await app.waitFor("text:glm-5.1-high");
  expect(app.shows("text:deepseek-v4-pro-0813-max")).toBe(false);
  expect(app.shows("text:claude-sonnet-4-5")).toBe(false);
  await app.press("text:glm-5.1-high");
  await app.waitFor("text:glm-5.1-high");
  expect(app.shows("id:agent-model-search-cli-opencode")).toBe(false);

  // 重新打开并点选 Default 恢复 Agent 自带默认
  await app.press("id:agent-models-toggle-cli-opencode");
  await app.waitFor("text:使用 OpenCode 自带默认模型");
  await app.press("text:使用 OpenCode 自带默认模型");
  await app.waitFor("text:(30)");

  // 4. 按场景分配模型：将全局默认切到 OpenCode 后，打开模型选择器应带搜索框并可过滤，且下拉弹层不能高度塌陷
  await app.press("id:settings-tab-scenarios");
  await app.waitFor("id:scenario-provider-default");
  await app.press("id:scenario-provider-default");
  await app.waitFor("text:OpenCode");
  const provPopupBox = app.layout("id:popup-content");
  expect(provPopupBox?.height ?? 0).toBeGreaterThan(120);
  await app.press("text:OpenCode");
  await app.waitFor("id:scenario-model-default");
  await app.press("id:scenario-model-default");
  await app.waitFor("id:scenario-model-search-default");
  const modelPopupBox = app.layout("id:popup-content");
  expect(modelPopupBox?.height ?? 0).toBeGreaterThan(160);
  await app.type("id:scenario-model-search-default", "glm-5.1-high");
  await app.waitFor("text:1/31");
  await app.waitFor("id:scenario-model-opt-default-0");
  await app.press("id:scenario-model-opt-default-0");
  await app.waitFor("text:已更新「全局默认」模型配置");

  // 4b. 验证新增「知识卡片生成」与「双语对照与划词翻译」场景路由可独立分配本机 CLI Agent，且原生推理档渐进显露
  await app.waitFor("id:scenario-provider-cards");
  await app.waitFor("id:scenario-provider-bilingual");
  await app.press("id:scenario-provider-bilingual");
  await app.waitFor("id:scenario-provider-search-bilingual");
  await app.waitFor("id:scenario-provider-opt-bilingual-0");
  const bilingualProvPopupBox = app.layout("id:popup-content");
  const bilingualProvOptBox = app.layout("id:scenario-provider-opt-bilingual-0");
  expect(bilingualProvPopupBox?.height ?? 0).toBeGreaterThan(200);
  expect(bilingualProvPopupBox?.height ?? 0).toBeLessThanOrEqual(325);
  expect(bilingualProvOptBox?.height ?? 0).toBeGreaterThan(20);
  await app.press("id:popup-dismiss");

  await app.press("id:scenario-provider-cards");
  await app.waitFor("id:scenario-provider-opt-cards-0");
  const cardsProvPopupBox = app.layout("id:popup-content");
  const cardsProvOptBox = app.layout("id:scenario-provider-opt-cards-0");
  expect(cardsProvPopupBox?.height ?? 0).toBeGreaterThan(200);
  expect(cardsProvPopupBox?.height ?? 0).toBeLessThanOrEqual(325);
  expect(cardsProvOptBox?.height ?? 0).toBeGreaterThan(20);
  await app.waitFor("text:Claude Code");
  await app.press("text:Claude Code");
  await app.waitFor("text:已更新「知识卡片生成」模型配置");
  expect(app.shows("id:scenario-effort-cards")).toBe(false);

  await app.press("id:scenario-provider-cards");
  await app.waitFor("text:Codex CLI");
  await app.press("text:Codex CLI");
  await app.waitFor("id:scenario-effort-cards");
  await app.press("id:scenario-effort-cards");
  await app.waitFor("id:scenario-effort-opt-cards-4");
  await app.press("id:scenario-effort-opt-cards-4");
  await app.waitFor("text:已更新「知识卡片生成」模型配置");

  // 5. 左栏设置搜索：搜 Anki -> 外部连接；搜 海报 -> 阅读、双语与输出；搜 微信读书 -> 书库与同步(微信读书)；搜 朗读 -> 语音与朗读(TTS)
  await app.type("id:settings-search-input", "Anki");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:同步生词到 Anki");

  await app.type("id:settings-search-input", "海报");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:金句海报与卡片导出");

  await app.type("id:settings-search-input", "微信读书");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("id:weread-options");

  await app.type("id:settings-search-input", "朗读");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:朗读引擎");
});
