/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on ArtControls, nsh primitives (Image, openUrl, signal, Text, View), Input from "nsh/base", nsh/updater (checkForPackage, downloadPackage, restartToPackage, checkForUpdate, downloadUpdate, installAndRestart, runningPackage, shellInfo), bundled QR assets (about-wechat-qr.jpg, about-reward-qr.png), sipApi, appStore, Icons
 * [OUTPUT]: 分类查看和清理磁盘缓存。列出阅读与播放快捷键。 关于页提供使用指南入口。exports SettingsGeneralSection (海报偏好, proxy, RSS origin, network check, shortcuts, data paths) and SettingsAboutSection (incremental auto-updater, changelog, WeChat Official Account QR, Coffee Reward QR, author links)
 * [POS]: Network/General and About/Update sections inside standalone SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { effect, Image, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { platform } from "os";
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  restartToPackage,
  runningPackage,
  shellInfo,
} from "nsh/updater";
import rewardQr from "../../assets/about-reward-qr.png";
import wechatQr from "../../assets/about-wechat-qr.jpg";
import { clearWalkPopular } from "../store/walk";
import { sipApi } from "../api/client";
import { notify, openReadingGuide, unifiedSettings } from "../store/appStore";
import type { NetworkCheckItem } from "../types";
import {
  BookOpen,
  Check,
  ExternalLink,
  FolderOpen,
  Globe,
  Heart,
  History,
  Ico,
  Keyboard,
  MessageCircle,
  RefreshCw,
  Wifi,
} from "./Icons";
import { SipBrewLogo } from "./SipArt";
import { SipButton } from "./SipButton";
import { isLabEnabled, LAB_ITEMS, labsUnlocked, setLabEnabled, unlockLabs } from "../utils/labs";

const SHORTCUTS = [
  ["⌘,", "打开设置"],
  ["⌘K", "命令面板"],
  ["⌘V", "剪贴板链接直读或预览"],
  ["⌘F", "字幕内搜索"],
  ["T", "切换双语 / 中文 / 原文"],
  ["j / k", "下一篇 / 上一篇（含漫步）"],
  ["e", "归档并切下一篇"],
  ["s / m", "收藏 / 已读"],
  ["F / Esc", "视频全屏 / 退出全屏"],
  ["J / K / L", "后退 15 秒 / 播放暂停 / 前进 30 秒"],
  ["↑ / ↓", "上一句 / 下一句"],
  ["C / M", "切换字幕 / 静音"],
  ["r / o", "朗读 / 打开原文"],
  ["1 / 2 / 3", "改写 / 翻译 / 原文"],
  ["[ / ]", "切换侧栏 / AI 助手"],
  ["← / →", "图片灯箱 / 卡片翻页 / 漫步上下条"],
  ["= / - / 0", "灯箱缩放 / 还原大小"],
  ["Space / Esc", "播放暂停 / 漫步换条 / 关闭弹层"],
] as const;

const CHANGELOG_ITEMS = [
  {
    ver: "v0.3.6",
    date: "2026-12-15",
    notes: [
      "全新三层网页正文提取引擎：站点特化提取器（微信/GitHub/Substack/arXiv）+ 纯 Rust HTML5 DOM 解析（dom_smoothie）+ macOS 离屏 WKWebView 内嵌 Defuddle 兜底，彻底告别正文提取乱码与属性泄漏。",
      "文章外链右键新增「抓取」：一键将任意外部链接保存为本地图文 Markdown（自动下载配图），侧栏呼吸高亮 +1 动画标出落点并支持「立即查看」。",
      "设置拆分「订阅管理」与「本地文件夹」独立 Tab；支持浏览修改已有本地文件夹路径与自定义网页剪藏位置，本地剪藏在侧栏靠前展示。",
      "全新 4 步交互式欢迎引导（Onboarding）：支持实时试切 5 套主题与明暗模式、查看 AI 与离线转写就绪态及高频快捷键。",
      "英文精读支持难词高亮标注与长难句解析；新增 AntV Infographic 信息图卡片、对话生图与活动中心历史记录。",
    ],
  },
  {
    ver: "v0.3.5",
    date: "2026-12-15",
    notes: [
      "纯客户端 AI 讲解视频生成（HTML/SVG 自由舞台 + TTS 配音 + 双语字幕 + VideoToolbox 硬件封装 MP4）。",
      "对话内直接生图与 AI Artifact 交互卡片、Magpie 模型选择器、统一 TTS 朗读控制条与词光（Word Atlas）富媒体词典。",
    ],
  },
  {
    ver: "v0.3.4",
    date: "2026-12-14",
    notes: [
      "卡片工具栏与小红书知识卡片 AI 提炼引擎升级，支持流式容错解析与防盗链图片加载。",
      "优化本机字体检索、中英文字体分离与阅读排版细节。",
    ],
  },
  {
    ver: "v0.3.2",
    date: "2026-12",
    notes: [
      "全新「知识本」统一工作台：金句与海报、生词与闪卡、跨模态学习统计与 24 小时生物钟整合于一处。",
      "全应用 5 套主题色系深度校准、零悬停/选中抖动体验优化与 Cmd+K 跨模态即时搜索升级。",
      "支持 X / 微博 / 即刻 / 知乎原生登录与关注批量导入、Hacker News 双轨加速与 iCloud / 坚果云 / WebDAV 书库双向云同步。",
    ],
  },
  {
    ver: "v0.2.0",
    date: "2026-12",
    notes: [
      "随机漫步一次遇见一条书摘、文章、播客或生词。英文内容可切换原文和译文。",
      "本地书架和微信读书并排切换。拖动分栏看书摘，点击复制或制作金句海报。",
      "在「频道与播客」查看全部音视频。双击视频全屏，按频道记住倍速，精读支持朗读。",
      "在字幕区切换引擎重新识别。支持停止识别，Cohere 识别时还可暂停和继续。",
      "在「网络与通用」清理图片和微信读书缓存。",
    ],
  },
  {
    ver: "v0.1.0",
    date: "2026-12",
    notes: [
      "原生 NSH 0.9 + Rust 架构，整合乔木 RSS 精选、个人 RSS/OPML、1,342 独立博客、视频/播客精听与本地电子书（EPUB / PDF / MOBI / AZW3 / MD / TXT）阅读引擎。",
      "全量电子书能力：Foliate/PDF.js 离线引擎、12 套纸张主题、霞鹜文楷/思源/朱雀仿宋字体、AI 伴读 Markdown 流式问答、句级 TTS 高亮跟随、Finder 拖入导入、Calibre 与 Kindle 无线传书。",
      "原生 macOS 视觉打磨：NSVisualEffectView 毛玻璃侧栏与浮层、统一 48px 顶栏基准线、红绿灯安全区适配与极简三段式侧边栏。",
      "新增「为你推荐」纯本地隐私算法栏目（跨文章/视听/电子书 TF-IDF + MMR 多样性 + 15% 探索）及 GitHub Releases 双轨增量在线更新通道。",
    ],
  },
];

function ReadingCache(){
  const sizes=signal<{images:number;books:number}|null>(null);
  const busy=signal("loading");
  async function refresh(kind?:"images"|"books"){
    busy.set(kind??"loading");
    try {
      sizes.set(await sipApi.readingCache(kind));
      if(kind==="books")clearWalkPopular();
      if(kind)notify("已清理缓存");
    }catch{notify(kind?"清理失败，请重试":"无法读取缓存大小","error");}
    finally{busy.set("");}
  }
  void refresh();
  function row(kind:"images"|"books",title:string,detail:string){
    const bytes=()=>sizes()?.[kind]??0;
    return <View class="flex-row items-center gap-3">
      <View class="flex-1 min-w-0 gap-1">
        <Text class="text-[13px] font-medium text-foreground">{title}</Text>
        <Text class="text-[11.5px] text-muted-foreground">{detail}</Text>
      </View>
      <Text class="text-[12px] tabular-nums text-muted-foreground">{!sizes()?"—":bytes()>=1048576?(bytes()/1048576).toFixed(1)+" MB":Math.ceil(bytes()/1024)+" KB"}</Text>
      <SipButton size="xs" testID={"clear-"+kind} label="清理" loading={()=>busy()===kind} loadingLabel="清理中"
        disabled={()=>!!busy()||!bytes()} onPress={()=>refresh(kind)}/>
    </View>
  }
  return <View class="rounded-2xl border border-border bg-card p-5 gap-3">
    <View class="flex-row items-center justify-between">
      <Text class="text-[14px] font-semibold text-foreground">本地缓存</Text>
      <SipButton label="刷新" size="xs" variant="ghost" icon={RefreshCw} disabled={()=>!!busy()} onPress={()=>refresh()}/>
    </View>
    {row("images","图片","频道头像、书籍封面和文章配图，按来源更新。")}
    {row("books","微信读书","简介和目录每 7 天按需更新，热门划线每 3 天更新。")}
    <Text class="text-[11.5px] text-muted-foreground">清理后按需重新加载。已下载的书、字幕和个人笔记会保留。</Text>
  </View>
}

export function SettingsGeneralSection() {
  const proxyInput = signal(
    typeof unifiedSettings()?.subcast?.proxy === "string"
      ? String(unifiedSettings()!.subcast.proxy)
      : ""
  );
  const rssOriginInput = signal(unifiedSettings()?.sip.rssOrigin || "https://rss.qiaomu.ai");
  const saving = signal(false);
  const savedDone = signal(false);
  const checkingNet = signal(false);
  const netResults = signal<NetworkCheckItem[]>([]);
  let hydratedGeneral = Boolean(unifiedSettings());

  effect(() => {
    const u = unifiedSettings();
    if (!u || hydratedGeneral) return;
    hydratedGeneral = true;
    if (!proxyInput()) {
      proxyInput.set(typeof u.subcast?.proxy === "string" ? String(u.subcast.proxy) : "");
    }
    if (rssOriginInput() === "https://rss.qiaomu.ai" && u.sip.rssOrigin) {
      rssOriginInput.set(u.sip.rssOrigin);
    }
  });

  async function saveGeneral() {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const saved = await sipApi.saveSettings({
        sip: { ...u.sip, rssOrigin: rssOriginInput().trim() || "https://rss.qiaomu.ai" },
        subcast: {
          ...u.subcast,
          proxy: proxyInput().trim(),
        },
      });
      unifiedSettings.set(saved);
      savedDone.set(true);
      setTimeout(() => savedDone.set(false), 2400);
      notify("网络与服务设置已保存");
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function runNetworkDiag() {
    if (checkingNet()) return;
    checkingNet.set(true);
    try {
      const { checks } = await sipApi.networkCheck();
      netResults.set(checks);
    } catch (e) {
      notify(`网络诊断失败：${String(e)}`, "error");
    } finally {
      checkingNet.set(false);
    }
  }

  function labelForCheck(id: string): string {
    switch (id) {
      case "qiaomuRss":
        return "乔木精选 RSS (rss.qiaomu.ai)";
      case "proxy":
        return "当前代理通道";
      case "youtube":
        return "YouTube 访问";
      case "video":
        return "YouTube 视频流 (googlevideo)";
      case "ytdlpSource":
        return "yt-dlp 下载源";
      case "ytdlp":
        return "本机 yt-dlp 组件";
      default:
        return id;
    }
  }

  return (
    <View class="gap-5">
      {/* Proxy & RSS Origin */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        <View class="flex-row items-center gap-2">
          <Ico icon={Globe} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">
            网络与代理
          </Text>
        </View>
        <View class="gap-1.5">
          <Text class="text-[11.5px] font-medium text-muted-foreground">
            代理（留空跟随系统）
          </Text>
          <View class="rounded-xl border border-border bg-sidebar px-3 py-2">
            <Input
              value={proxyInput()}
              placeholder="例如 http://127.0.0.1:7890"
              onChange={(e) => proxyInput.set(e.value)}
              class="text-[13px] text-foreground"
            />
          </View>
        </View>
        <View class="gap-1.5">
          <Text class="text-[11.5px] font-medium text-muted-foreground">乔木 RSS 服务地址</Text>
          <View class="rounded-xl border border-border bg-sidebar px-3 py-2">
            <Input
              value={rssOriginInput()}
              placeholder="https://rss.qiaomu.ai"
              onChange={(e) => rssOriginInput.set(e.value)}
              class="text-[13px] text-foreground"
            />
          </View>
        </View>
        <View class="flex-row items-center justify-between">
          <SipButton
            label="一键网络诊断"
            loadingLabel="诊断测速中…"
            icon={Wifi}
            size="md"
            variant="secondary"
            loading={checkingNet}
            onPress={runNetworkDiag}
          />
          <SipButton
            testID="general-save" label="保存网络设置"
            loadingLabel="保存中…"
            doneLabel="已保存"
            size="md"
            variant="primary"
            loading={saving}
            done={savedDone}
            onPress={saveGeneral}
          />
        </View>

        <If when={netResults().length > 0}>
          <View class="rounded-xl border border-border bg-sidebar p-3.5 gap-2">
            <Each of={netResults()}>
              {(c) => (
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1">
                    <View
                      class={
                        c().ok
                          ? "w-2 h-2 rounded-full bg-emerald-500"
                          : "w-2 h-2 rounded-full bg-red-500"
                      }
                    />
                    <Text class="text-[12px] text-foreground">
                      {labelForCheck(c().id)}
                    </Text>
                  </View>
                  <Text class="text-[11px] font-mono text-muted-foreground">
                    {[c().ms != null ? `${c().ms}ms` : "", c().detail].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      {/* Keyboard Shortcuts Reference (compact 2-column grid) */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View class="flex-row items-center gap-2">
          <Ico icon={Keyboard} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">
            快捷键
          </Text>
        </View>
        <View class="flex-row flex-wrap gap-x-6 gap-y-1">
          <Each of={[...SHORTCUTS]}>
            {(row) => (
              <View
                class="flex-row items-center justify-between py-1.5 border-b border-[#F2EFE8] dark:border-[#22201C]"
                style={{ width: "47%" }}
              >
                <Text class="text-[12px] text-muted-foreground">{row()[1]}</Text>
                <View class="rounded-md bg-muted px-2 py-0.5">
                  <Text class="text-[11px] font-mono text-foreground">
                    {row()[0]}
                  </Text>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>

      <ReadingCache/>
      <View class="rounded-2xl border border-border bg-card p-5 gap-2.5">
        <View class="flex-row items-center gap-2">
          <Ico icon={FolderOpen} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">
            本机数据存储位置
          </Text>
        </View>
        <View class="flex-row items-center justify-between gap-3">
          <Text class="flex-1 min-w-0 line-clamp-1 text-[11px] font-mono text-muted-foreground">
            Sip 数据与 RSS 库：{unifiedSettings()?.dataDir || "~/Library/Application Support/ai.qiaomu.sip"}
          </Text>
          <View
            onPress={() =>
              void sipApi.openSystemPath(
                unifiedSettings()?.dataDir || "~/Library/Application Support/ai.qiaomu.sip"
              )
            }
            role="button"
            style={{ cursor: "pointer", flexShrink: 0 }}
            class="rounded-md px-2 py-0.5 hover:bg-accent"
          >
            <Text class="text-[11px] font-medium text-sip-accent">在访达中打开</Text>
          </View>
        </View>
        <View class="flex-row items-center justify-between gap-3">
          <Text class="flex-1 min-w-0 line-clamp-1 text-[11px] font-mono text-muted-foreground">
            SubCast 共享媒体与模型库：{unifiedSettings()?.subcastDataDir || "~/Library/Application Support/ai.qiaomu.subcast"}
          </Text>
          <View
            onPress={() =>
              void sipApi.openSystemPath(
                unifiedSettings()?.subcastDataDir || "~/Library/Application Support/ai.qiaomu.subcast"
              )
            }
            role="button"
            style={{ cursor: "pointer", flexShrink: 0 }}
            class="rounded-md px-2 py-0.5 hover:bg-accent"
          >
            <Text class="text-[11px] font-medium text-sip-accent">在访达中打开</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

export function SettingsAboutSection() {
  const checking = signal(false);
  const updateState = signal<
    | { kind: "idle" }
    | { kind: "latest"; msg: string }
    | { kind: "pkg"; version: string; build: number; notes?: string | null; downloading?: boolean; pct?: number; ready?: boolean }
    | { kind: "app"; version: string; notes?: string | null; url: string; canInstall: boolean; downloading?: boolean; pct?: number; ready?: boolean }
    | { kind: "error"; msg: string }
  >({ kind: "idle" });
  const changelogOpen = signal(false);

  const shell = (() => {
    try {
      return shellInfo();
    } catch {
      return { version: "0.2.0", build: 4, nshVersion: "0.9.0", packages: false };
    }
  })();

  const pkg = (() => {
    try {
      return runningPackage();
    } catch {
      return null;
    }
  })();

  async function handleCheckIncrementalUpdate() {
    if (checking()) return;
    if (platform() === "windows") {
      updateState.set({
        kind: "latest",
        msg: "当前为 Windows 本地构建版，暂不支持在线增量更新。",
      });
      return;
    }
    checking.set(true);
    updateState.set({ kind: "idle" });
    try {
      // 1. Prefer NSH signed incremental hot-package update (seconds to download, no full DMG!)
      const pkgUpdate = await checkForPackage({ locale: "zh-CN" }).catch(() => null);
      if (pkgUpdate) {
        updateState.set({
          kind: "pkg",
          version: pkgUpdate.version,
          build: pkgUpdate.build,
          notes: pkgUpdate.notes,
        });
        return;
      }
      // 2. Fall back to full desktop shell update
      const appUpdate = await checkForUpdate({ locale: "zh-CN" }).catch(() => null);
      if (appUpdate) {
        updateState.set({
          kind: "app",
          version: appUpdate.version,
          notes: appUpdate.notes,
          url: appUpdate.url,
          canInstall: appUpdate.canInstall,
        });
        return;
      }
      updateState.set({
        kind: "latest",
        msg: shell.packages
          ? "当前已是最新版本。"
          : "本地开发模式下请使用安装版检查更新。",
      });
    } catch (e) {
      updateState.set({ kind: "error", msg: String(e) });
    } finally {
      checking.set(false);
    }
  }

  async function applyUpdate() {
    const st = updateState();
    if (st.kind === "pkg") {
      if (st.ready) {
        await restartToPackage();
        return;
      }
      updateState.set({ ...st, downloading: true, pct: 0 });
      try {
        await downloadPackage((p) => {
          const pct = p.total ? Math.round((p.received / p.total) * 100) : 50;
          updateState.set({ ...st, downloading: true, pct });
        });
        updateState.set({ ...st, downloading: false, pct: 100, ready: true });
        notify("增量更新包已下载并校验签名，点击「立即重启」即刻生效");
      } catch (e) {
        updateState.set({ kind: "error", msg: `下载增量包失败：${String(e)}` });
      }
    } else if (st.kind === "app") {
      if (!st.canInstall) {
        void openUrl(st.url);
        return;
      }
      if (st.ready) {
        await installAndRestart();
        return;
      }
      updateState.set({ ...st, downloading: true, pct: 0 });
      try {
        await downloadUpdate((p) => {
          const pct = p.total ? Math.round((p.received / p.total) * 100) : 50;
          updateState.set({ ...st, downloading: true, pct });
        });
        updateState.set({ ...st, downloading: false, pct: 100, ready: true });
        notify("新版安装包已就绪，点击「更新并重启」完成升级");
      } catch (e) {
        updateState.set({ kind: "error", msg: `下载更新失败：${String(e)}` });
      }
    }
  }

  const AUTHOR_LINKS = [
    { label: "qiaomu.ai", url: "https://qiaomu.ai" },
    { label: "乔木博客", url: "https://blog.qiaomu.ai" },
    { label: "Next Token 播客", url: "https://nexttoken.tv" },
    { label: "X (@vista8)", url: "https://x.com/vista8" },
    { label: "GitHub", url: "https://github.com/joeseesun" },
  ] as const;

  let tapCount = 0;
  let tapResetAt = 0;
  function handleLogoTap() {
    const now = Date.now();
    if (now > tapResetAt) tapCount = 0;
    tapResetAt = now + 3000;
    tapCount += 1;
    if (tapCount >= 5) {
      tapCount = 0;
      if (!labsUnlocked()) {
        unlockLabs();
        notify("已开启实验功能（Labs）");
      } else {
        notify("实验功能已处于开启状态");
      }
    }
  }

  return (
    <View class="gap-5">
      {/* Brand + Incremental Auto-Updater Hero Card */}
      <View class="rounded-2xl border border-border bg-card p-6 gap-4">
        <View class="flex-row items-center gap-4">
          <View
            testID="about-logo-tap"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={handleLogoTap}
            class="active:opacity-80"
          >
            <SipBrewLogo size={54} />
          </View>
          <View class="flex-1 gap-1">
            <View class="flex-row items-center gap-2">
              <Text class="text-[20px] font-semibold text-foreground">
                Sip · 细品
              </Text>
              <View class="rounded-full bg-muted px-2.5 py-0.5">
                <Text class="text-[11px] font-mono text-sip-accent">
                  v{pkg?.version || shell.version || "0.2.0"}
                  {pkg ? ` · 增量包 #${pkg.build}` : ` · NSH ${shell.nshVersion}`}
                </Text>
              </View>
            </View>
            <Text class="text-[12.5px] text-muted-foreground">
              RSS 精读、视频播客、电子书与 AI 伴读合一。
            </Text>
          </View>
        </View>

        {/* Incremental Auto-Update Action Bar */}
        <View class="flex-row flex-wrap items-center gap-2 pt-1">
          <SipButton
            label="检查增量更新"
            loadingLabel="检查增量更新中…"
            icon={RefreshCw}
            size="md"
            variant="primary"
            loading={checking}
            onPress={handleCheckIncrementalUpdate}
          />
          <SipButton
            label={() => (changelogOpen() ? "收起更新日志" : "更新日志")}
            icon={History}
            size="md"
            variant="secondary"
            onPress={() => changelogOpen.update((v) => !v)}
          />
          <SipButton
            label="乔木博客"
            icon={ExternalLink}
            size="md"
            variant="secondary"
            onPress={() => openUrl("https://blog.qiaomu.ai")}
          />
          <SipButton
            testID="about-replay-onboarding-btn"
            label="使用指南"
            icon={BookOpen}
            size="md"
            variant="secondary"
            onPress={() => void openReadingGuide()}
          />
        </View>

        {/* Update Status Banner */}
        <If when={updateState().kind === "latest"}>
          <View class="flex-row items-center gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3.5 py-2.5">
            <Ico icon={Check} size={13} class="text-emerald-700 dark:text-emerald-400" />
            <Text class="text-[12px] text-emerald-800 dark:text-emerald-300 flex-1">
              {(updateState() as { kind: "latest"; msg: string }).msg}
            </Text>
          </View>
        </If>

        <If when={updateState().kind === "pkg" || updateState().kind === "app"}>
          <View class="rounded-xl bg-sip-dot/10 border border-[#E5D6C0] dark:border-[#3D3124] px-4 py-3 gap-2.5">
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-[13px] font-semibold text-foreground">
                  发现新版本 v{(updateState() as { version: string }).version}
                  {updateState().kind === "pkg" ? "（轻量增量热更新）" : "（支持 zstd 差分增量更新）"}
                </Text>
                <If when={Boolean((updateState() as { downloading?: boolean; ready?: boolean }).downloading || (updateState() as { ready?: boolean }).ready)}>
                  <Text class="text-[11.5px] text-muted-foreground">
                    {(updateState() as { downloading?: boolean }).downloading
                      ? `正在下载并验证签名… ${(updateState() as { pct?: number }).pct ?? 0}%`
                      : "已准备就绪，重启后立即生效"}
                  </Text>
                </If>
              </View>
              <SipButton
                size="sm"
                variant="primary"
                loading={() => Boolean((updateState() as { downloading?: boolean }).downloading)}
                loadingLabel="下载更新中…"
                label={() => ((updateState() as { ready?: boolean }).ready ? "立即重启生效" : "下载并更新")}
                onPress={() => void applyUpdate()}
              />
            </View>
            <If when={Boolean((updateState() as { notes?: string | null }).notes)}>
              <View class="rounded-lg bg-card/80 border border-border/70 px-3 py-2 gap-1">
                <Text class="text-[11px] font-semibold text-muted-foreground">本次更新日志</Text>
                <Text class="text-[11.5px] leading-[18px] text-foreground">
                  {String((updateState() as { notes?: string | null }).notes || "").trim()}
                </Text>
              </View>
            </If>
          </View>
        </If>

        <If when={updateState().kind === "error"}>
          <View class="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-3.5 py-2.5">
            <Text class="text-[12px] text-red-700 dark:text-red-300">
              检查更新失败：{(updateState() as { kind: "error"; msg: string }).msg}
            </Text>
          </View>
        </If>

        {/* Collapsible Changelog */}
        <If when={changelogOpen()}>
          <View class="rounded-xl bg-sidebar border border-border p-4 gap-2.5">
            <Each of={CHANGELOG_ITEMS}>
              {(item) => (
                <View class="gap-1.5">
                  <Text class="text-[12px] font-semibold text-foreground">
                    {item().ver} · {item().date}
                  </Text>
                  <Each of={item().notes}>
                    {(n) => (
                      <Text class="text-[12px] text-muted-foreground">• {n()}</Text>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      {/* Experimental Labs Card (unlocked by tapping the logo 5 times) */}
      <If when={labsUnlocked()}>
        <View testID="about-labs-card" class="rounded-2xl border border-border bg-card p-5 gap-3">
          <View class="flex-row items-center justify-between">
            <Text class="text-[14px] font-semibold text-foreground">实验功能（Labs）</Text>
            <View class="rounded-full bg-sip-dot/10 px-2.5 py-0.5">
              <Text class="text-[11px] font-medium text-sip-accent">已解锁</Text>
            </View>
          </View>
          <View class="gap-2.5">
            {LAB_ITEMS.map((item) => {
              const on = () => isLabEnabled(item.id);
              return (
                <View class="flex-row items-center justify-between gap-3 pt-2 border-t border-border/70">
                  <View class="flex-1 gap-0.5">
                    <Text class="text-[13px] font-medium text-foreground">{item.title}</Text>
                    <Text class="text-[11.5px] text-muted-foreground">{item.desc}</Text>
                  </View>
                  <SipButton
                    size="xs"
                    variant={() => (on() ? "primary" : "secondary")}
                    label={() => (on() ? "已开启" : "已关闭")}
                    onPress={() => {
                      const next = !on();
                      setLabEnabled(item.id, next);
                      notify(`${item.title}已${next ? "开启" : "关闭"}`);
                    }}
                  />
                </View>
              );
            })}
          </View>
        </View>
      </If>

      {/* SubCast-Style Dual QR Cards: WeChat Official Account + Buy Me a Coffee Reward */}
      <View class="flex-row gap-4">
        <View class="flex-1 rounded-2xl border border-border bg-card p-5 flex-row items-center gap-4">
          <View class="rounded-xl overflow-hidden border border-border bg-white p-1.5">
            <Image src={wechatQr} style={{ width: 98, height: 98 }} class="object-cover rounded-lg" />
          </View>
          <View class="flex-1 gap-1.5">
            <View class="flex-row items-center gap-1.5">
              <Ico icon={MessageCircle} size={14} class="text-emerald-600" />
              <Text class="text-[14px] font-semibold text-foreground">
                关注公众号
              </Text>
            </View>
            <Text class="text-[12px] text-muted-foreground leading-relaxed">
              搜索「向阳乔木推荐看」，获取 AI 工具实测与 Sip 更新。
            </Text>
          </View>
        </View>

        <View class="flex-1 rounded-2xl border border-border bg-card p-5 flex-row items-center gap-4">
          <View class="rounded-xl overflow-hidden border border-border bg-white p-1.5">
            <Image src={rewardQr} style={{ width: 98, height: 98 }} class="object-cover rounded-lg" />
          </View>
          <View class="flex-1 gap-1.5">
            <View class="flex-row items-center gap-1.5">
              <Ico icon={Heart} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">
                请我喝杯咖啡
              </Text>
            </View>
            <Text class="text-[12px] text-muted-foreground leading-relaxed">
              如果 Sip 帮到了你，欢迎扫码赞赏支持持续更新。
            </Text>
          </View>
        </View>
      </View>

      {/* Author Footer Links */}
      <View class="flex-row flex-wrap items-center justify-between px-1 pt-1 gap-3">
        <View class="flex-row flex-wrap items-center gap-4">
          <Each of={[...AUTHOR_LINKS]}>
            {(lnk) => (
              <View
                onPress={() => void openUrl(lnk().url)}
                role="button"
                style={{ cursor: "pointer" }}
                class="active:opacity-75"
              >
                <Text class="text-[12px] text-muted-foreground hover:text-sip-accent">
                  {lnk().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
        <Text class="text-[11px] text-muted-foreground">© 2026 向阳乔木 · Sip 细品</Text>
      </View>
    </View>
  );
}
