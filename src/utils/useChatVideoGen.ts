/**
 * [INPUT]: depends on nsh (computed, effect, signal), sipApi, appStore (unifiedSettings, notify), activity store (upsertClientActivity), videoArtifacts (VideoGenOptions, readVideoDefaultsFromSettings, serializeVideoArtifactBlock)
 * [OUTPUT]: exports ChatVideoJobState, StartChatVideoInput, videoJobsByTarget, activeBackgroundVideoCount, useChatVideoGen hook scoped by targetKey with non-blocking background execution, Activity Center sync, and inline retry
 * [POS]: Shared per-target asynchronous background video-generation controller for Article, Media, and Book AI chat panels (never leaks progress across unrelated articles or blocks chat input)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal } from "nsh";
import { sipApi } from "../api/client";
import { upsertClientActivity } from "../store/activity";
import { notify, unifiedSettings } from "../store/appStore";
import {
  readVideoDefaultsFromSettings,
  serializeVideoArtifactBlock,
  type VideoGenOptions,
} from "./videoArtifacts";

export interface StartChatVideoInput {
  /** Stable per-item scope key, e.g. "article:<id>", "media:<id>", "book:<id>". */
  targetKey?: string;
  prompt: string;
  title?: string;
  sourceText?: string;
  sourceHtml?: string;
  contentKind: "article" | "media" | "book";
  images?: Array<{ url: string; caption?: string }>;
  onOpen?: () => void;
  onSuccess: (markdown: string, modelLabel: string, targetKey: string) => void;
  onError: (errorMarkdown: string, targetKey: string) => void;
}

export interface ChatVideoJobState {
  targetKey: string;
  activityId: string;
  jobId: string | null;
  title: string;
  prompt: string;
  stageMessage: string;
  progress: number;
  status: "running" | "error";
  error?: string;
  retryInput?: StartChatVideoInput;
}

// Module-level registry so background jobs survive view/article switches and never bleed across targets
export const videoJobsByTarget = signal<Record<string, ChatVideoJobState>>({});
const activePollers = new Map<string, ReturnType<typeof setInterval>>();

export const activeBackgroundVideoCount = computed(() =>
  Object.values(videoJobsByTarget()).filter((j) => j.status === "running").length
);

function setJobForTarget(targetKey: string, next: ChatVideoJobState | null) {
  videoJobsByTarget.update((prev) => {
    const copy = { ...prev };
    if (next) copy[targetKey] = next;
    else delete copy[targetKey];
    return copy;
  });
}

function stopPollerFor(targetKey: string) {
  const t = activePollers.get(targetKey);
  if (t) {
    clearInterval(t);
    activePollers.delete(targetKey);
  }
}

export function useChatVideoGen(getTargetKey?: () => string) {
  const resolveTargetKey = () => {
    const raw = getTargetKey?.().trim();
    return raw || "global";
  };

  const popoverOpen = signal(false);
  const options = signal<VideoGenOptions>(
    readVideoDefaultsFromSettings(
      (unifiedSettings()?.subcast ?? null) as Record<string, unknown> | null
    )
  );

  let hydratedFromSettings = false;
  effect(() => {
    const sub = unifiedSettings()?.subcast as Record<string, unknown> | undefined;
    if (!sub || hydratedFromSettings) return;
    hydratedFromSettings = true;
    options.set(readVideoDefaultsFromSettings(sub));
  });

  const currentJob = computed<ChatVideoJobState | null>(
    () => videoJobsByTarget()[resolveTargetKey()] ?? null
  );
  const busy = computed(() => currentJob()?.status === "running");
  const jobId = computed(() => currentJob()?.jobId ?? null);
  const stageMessage = computed(() => currentJob()?.stageMessage ?? "");
  const progress = computed(() => currentJob()?.progress ?? 0);
  const failedJob = computed(() => {
    const j = currentJob();
    return j?.status === "error" ? j : null;
  });

  function updateOptions(patch: Partial<VideoGenOptions>) {
    options.update((prev) => ({ ...prev, ...patch }));
  }

  function dismissError(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = videoJobsByTarget()[key];
    if (cur?.status === "error") {
      setJobForTarget(key, null);
    }
  }

  async function cancel(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = videoJobsByTarget()[key];
    stopPollerFor(key);
    setJobForTarget(key, null);
    if (cur?.jobId) {
      try {
        await sipApi.cancelChatVideo(cur.jobId);
      } catch {
        // best-effort cancel
      }
      upsertClientActivity({
        id: cur.activityId,
        kind: "video",
        title: `讲解视频 · ${cur.title || "当前内容"}`,
        message: "已取消视频生成",
        status: "done",
        progress: 0,
        targetKey: key,
        openLabel: "查看原对话",
        onOpen: cur.retryInput?.onOpen,
      });
      notify("已取消视频生成");
    }
  }

  async function start(input: StartChatVideoInput) {
    const key = input.targetKey?.trim() || resolveTargetKey();
    if (videoJobsByTarget()[key]?.status === "running") {
      notify("当前内容正在后台制片中，无需重复发起");
      return;
    }

    popoverOpen.set(false);
    const displayTitle = input.title?.trim() || "当前内容";
    const activityId = `video:${key}:${Date.now().toString(36)}`;
    const opts = options();

    setJobForTarget(key, {
      targetKey: key,
      activityId,
      jobId: null,
      title: displayTitle,
      prompt: input.prompt,
      stageMessage: "正在后台启动创意导演与素材打包…",
      progress: 0.04,
      status: "running",
      retryInput: input,
    });

    upsertClientActivity({
      id: activityId,
      kind: "video",
      title: `讲解视频 · ${displayTitle}`,
      message: "正在后台启动创意导演与素材打包…",
      status: "running",
      progress: 0.04,
      targetKey: key,
      openLabel: "查看原对话",
      onOpen: input.onOpen,
      onCancel: () => void cancel(key),
    });

    try {
      const started = await sipApi.startChatVideo({
        prompt: input.prompt,
        title: input.title,
        sourceText: input.sourceText,
        sourceHtml: input.sourceHtml,
        contentKind: input.contentKind,
        images: input.images,
        aspectRatio: opts.aspectRatio,
        quality: opts.quality,
        fps: opts.fps,
        durationSec: opts.durationSec,
        enableTts: opts.enableTts,
        showSubtitles: opts.showSubtitles,
        bilingualSubtitles: opts.bilingualSubtitles,
        secondaryLang: opts.secondaryLang,
        creativeHint: opts.creativeHint,
        providerId: opts.providerId,
        model: opts.model,
      });

      const id = started.jobId;
      setJobForTarget(key, {
        targetKey: key,
        activityId,
        jobId: id,
        title: displayTitle,
        prompt: input.prompt,
        stageMessage: "正在构思视频分镜与解说脚本…",
        progress: 0.08,
        status: "running",
        retryInput: input,
      });

      stopPollerFor(key);
      const timer = setInterval(async () => {
        try {
          const st = await sipApi.getChatVideoStatus(id);
          const msg = st.message || "正在后台生成讲解视频…";
          const prog = typeof st.progress === "number" ? st.progress : 0.2;

          if (st.status === "running") {
            setJobForTarget(key, {
              targetKey: key,
              activityId,
              jobId: id,
              title: displayTitle,
              prompt: input.prompt,
              stageMessage: msg,
              progress: prog,
              status: "running",
              retryInput: input,
            });
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: msg,
              status: "running",
              progress: prog,
              targetKey: key,
              openLabel: "查看原对话",
              onOpen: input.onOpen,
              onCancel: () => void cancel(key),
            });
            return;
          }

          if (st.status === "done" && st.result) {
            stopPollerFor(key);
            setJobForTarget(key, null);
            const md = serializeVideoArtifactBlock({
              ...st.result,
              prompt: input.prompt,
            });
            const sec = (st.result.elapsedMs / 1000).toFixed(1);
            const label = `${st.result.provider} · ${st.result.model} (${sec}s)`;
            input.onSuccess(md, label, key);
            const mp4Path = st.result.mp4Path;
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: `已完成（${st.result.archetype || "AI 讲解"} · ${sec}s）`,
              status: "done",
              progress: 1,
              targetKey: key,
              artifactPath: mp4Path || undefined,
              openLabel: "查看文章与对话",
              revealLabel: "打开文件夹",
              onOpen: input.onOpen,
              onReveal: mp4Path
                ? () => {
                    void sipApi.revealChatVideo(mp4Path).catch((e) => {
                      notify(`打开文件夹失败：${String(e)}`, "error");
                    });
                  }
                : undefined,
            });
            notify(`《${displayTitle}》讲解视频已生成，可随时播放或放大转发`);
          } else if (st.status === "error" || st.status === "cancelled") {
            stopPollerFor(key);
            const errMsg =
              st.error || (st.status === "cancelled" ? "已取消视频生成" : "视频生成失败");
            if (st.status === "cancelled") {
              setJobForTarget(key, null);
              return;
            }
            setJobForTarget(key, {
              targetKey: key,
              activityId,
              jobId: null,
              title: displayTitle,
              prompt: input.prompt,
              stageMessage: "",
              progress: 0,
              status: "error",
              error: errMsg,
              retryInput: input,
            });
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: errMsg,
              status: "error",
              targetKey: key,
              openLabel: "查看原对话",
              onOpen: input.onOpen,
              onRetry: () => void start(input),
            });
            input.onError(
              `视频生成失败：${errMsg}\n\n你可以在「设置 → AI 模型 → AI 讲解视频生成」中调整模型、清晰度或 TTS 配置。`,
              key
            );
            notify(`《${displayTitle}》视频生成失败：${errMsg}`, "error");
          }
        } catch (e) {
          stopPollerFor(key);
          const msg = String(e).replace(/^Error:\s*/, "");
          setJobForTarget(key, {
            targetKey: key,
            activityId,
            jobId: null,
            title: displayTitle,
            prompt: input.prompt,
            stageMessage: "",
            progress: 0,
            status: "error",
            error: msg,
            retryInput: input,
          });
          upsertClientActivity({
            id: activityId,
            kind: "video",
            title: `讲解视频 · ${displayTitle}`,
            message: msg,
            status: "error",
            targetKey: key,
            openLabel: "查看原对话",
            onOpen: input.onOpen,
            onRetry: () => void start(input),
          });
          input.onError(`查询视频进度失败：${msg}`, key);
          notify(`视频生成中断：${msg}`, "error");
        }
      }, 650);
      activePollers.set(key, timer);
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/, "");
      setJobForTarget(key, {
        targetKey: key,
        activityId,
        jobId: null,
        title: displayTitle,
        prompt: input.prompt,
        stageMessage: "",
        progress: 0,
        status: "error",
        error: msg,
        retryInput: input,
      });
      upsertClientActivity({
        id: activityId,
        kind: "video",
        title: `讲解视频 · ${displayTitle}`,
        message: msg,
        status: "error",
        targetKey: key,
        openLabel: "查看原对话",
        onOpen: input.onOpen,
        onRetry: () => void start(input),
      });
      input.onError(
        `视频生成启动失败：${msg}\n\n你可以在「设置 → AI 模型 → AI 讲解视频生成」中检查模型配置。`,
        key
      );
      notify(`视频生成失败：${msg}`, "error");
    }
  }

  async function retry(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const job = videoJobsByTarget()[key];
    if (job?.retryInput) {
      await start(job.retryInput);
    }
  }

  return {
    busy,
    jobId,
    stageMessage,
    progress,
    failedJob,
    popoverOpen,
    options,
    updateOptions,
    start,
    cancel,
    retry,
    dismissError,
  };
}
