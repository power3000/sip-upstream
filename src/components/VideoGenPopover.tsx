/**
 * [INPUT]: SIP_ACCENT from "../utils/tokens", nsh primitives, Input from "nsh/base", videoArtifacts presets (VIDEO_ASPECT_RATIOS, VIDEO_DURATION_PRESETS, VIDEO_CREATIVE_STYLES, VideoGenOptions), Icons, SipButton
 * [OUTPUT]: exports VideoGenPopover (compact inline configuration panel for AI chat video generation) and VideoGenProgressBar (live rendering progress bar with cancel)
 * [POS]: Shared frontend quick-config popover and progress bar mounted above AI chat composers in ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { SIP_ACCENT } from "../utils/tokens";
import {
  VIDEO_ASPECT_RATIOS,
  VIDEO_CREATIVE_STYLES,
  VIDEO_DURATION_PRESETS,
  type VideoGenOptions,
} from "../utils/videoArtifacts";
import { Clapperboard, Ico, Play, X } from "./Icons";
import { SipButton } from "./SipButton";

export interface VideoGenPopoverProps {
  options: () => VideoGenOptions;
  onChange: (patch: Partial<VideoGenOptions>) => void;
  onGenerate: () => void;
  onClose: () => void;
  busy?: () => boolean;
}

export function VideoGenPopover(props: VideoGenPopoverProps) {
  return (
    <View class="mx-3 mb-1 rounded-xl border border-border bg-card p-3 gap-2.5 shadow-sm">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5">
          <Ico icon={Clapperboard} size={13} class={SIP_ACCENT.icon} />
          <Text class="text-[12px] font-semibold text-foreground">生成讲解视频（快速配置）</Text>
        </View>
        <View
          role="button"
          style={{ cursor: "pointer" }}
          class="p-1 rounded-md hover:bg-secondary/70 active:opacity-75"
          onPress={() => props.onClose()}
        >
          <Ico icon={X} size={13} class="text-muted-foreground" />
        </View>
      </View>

      {/* 画幅比例 */}
      <View class="gap-1">
        <Text class="text-[11px] text-muted-foreground">画幅比例</Text>
        <View class="flex-row flex-wrap gap-1">
          {VIDEO_ASPECT_RATIOS.map((r) => (
            <View
              role="button"
              style={{ cursor: "pointer" }}
              class={
                props.options().aspectRatio === r.id
                  ? "px-2 py-1 rounded-md border border-primary/50 bg-primary/10 active:opacity-75"
                  : "px-2 py-1 rounded-md border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
              }
              onPress={() => props.onChange({ aspectRatio: r.id })}
            >
              <Text class="text-[11px] font-medium text-foreground">{r.label}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 时长 + 配音/双语开关 */}
      <View class="flex-row flex-wrap items-center gap-1.5">
        {VIDEO_DURATION_PRESETS.map((d) => (
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              props.options().durationSec === d.sec
                ? "px-2 py-1 rounded-md border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-2 py-1 rounded-md border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => props.onChange({ durationSec: d.sec })}
          >
            <Text class="text-[11px] font-medium text-foreground">{d.label}</Text>
          </View>
        ))}
        <View
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.options().enableTts
              ? "px-2 py-1 rounded-md border border-primary/50 bg-primary/10 active:opacity-75"
              : "px-2 py-1 rounded-md border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
          }
          onPress={() => props.onChange({ enableTts: !props.options().enableTts })}
        >
          <Text class="text-[11px] font-medium text-foreground">
            {props.options().enableTts ? "✓ 配音" : "静音"}
          </Text>
        </View>
        <View
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.options().bilingualSubtitles
              ? "px-2 py-1 rounded-md border border-primary/50 bg-primary/10 active:opacity-75"
              : "px-2 py-1 rounded-md border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
          }
          onPress={() =>
            props.onChange({
              showSubtitles: true,
              bilingualSubtitles: !props.options().bilingualSubtitles,
            })
          }
        >
          <Text class="text-[11px] font-medium text-foreground">
            {props.options().bilingualSubtitles ? "✓ 双语字幕" : "单语字幕"}
          </Text>
        </View>
      </View>

      {/* 创意方向 */}
      <View class="gap-1.5">
        <View class="flex-row flex-wrap gap-1">
          {VIDEO_CREATIVE_STYLES.slice(0, 4).map((st) => (
            <View
              role="button"
              style={{ cursor: "pointer" }}
              class={
                props.options().creativeHint === st.id
                  ? "px-2 py-0.5 rounded-md border border-primary/50 bg-primary/10 active:opacity-75"
                  : "px-2 py-0.5 rounded-md border border-border/60 bg-secondary/25 hover:bg-secondary/50 active:opacity-75"
              }
              onPress={() => props.onChange({ creativeHint: st.id })}
            >
              <Text class="text-[10px] text-foreground">{st.label}</Text>
            </View>
          ))}
        </View>
        <View class="rounded-lg border border-border bg-background px-2.5 py-1">
          <Input
            value={props.options().creativeHint === "auto" ? "" : props.options().creativeHint}
            onChange={(e) => props.onChange({ creativeHint: e.value.trim() || "auto" })}
            placeholder="可选：一句话创意想法（留空由模型自由发挥）"
            class="text-[11px] text-foreground"
          />
        </View>
      </View>

      <View class="flex-row items-center justify-between pt-0.5">
        <Text class="text-[10px] text-muted-foreground">
          自动融合原文事实与原图 · 输出标准 MP4
        </Text>
        <SipButton
          label="开始生成"
          loadingLabel="生成中…"
          icon={Play}
          variant="primary"
          size="xs"
          loading={() => Boolean(props.busy?.())}
          onPress={() => props.onGenerate()}
        />
      </View>
    </View>
  );
}

export interface VideoGenProgressBarProps {
  message: () => string;
  progress: () => number;
  onCancel: () => void;
}

export function VideoGenProgressBar(props: VideoGenProgressBarProps) {
  const pct = () => Math.max(4, Math.min(100, Math.round(props.progress() * 100)));
  return (
    <View class="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 gap-2 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          <Ico icon={Clapperboard} size={13} class={SIP_ACCENT.icon} />
          <Text class="flex-1 min-w-0 text-[12px] font-medium text-foreground line-clamp-1">
            {props.message() || "正在生成讲解视频…"}
          </Text>
        </View>
        <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
          <Text class="text-[11px] font-medium text-muted-foreground">{`${pct()}%`}</Text>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class="px-2 py-0.5 rounded-md bg-secondary/70 hover:bg-secondary active:opacity-75"
            onPress={() => props.onCancel()}
          >
            <Text class="text-[11px] text-foreground">取消</Text>
          </View>
        </View>
      </View>
      <View class="w-full h-1.5 rounded-full bg-secondary/70 overflow-hidden">
        <View
          class="h-full rounded-full"
          style={{
            width: `${pct()}%`,
            backgroundColor: SIP_ACCENT.mark,
          }}
        />
      </View>
      <Text class="text-[10.5px] text-muted-foreground">
        后台独立制片中，可继续提问或切换其他文章，完成后自动回写本对话
      </Text>
    </View>
  );
}

export function VideoGenErrorCard(props: {
  message: () => string;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <View class="rounded-xl border border-red-300/60 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/35 px-3 py-2.5 gap-2 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="flex-1 min-w-0 text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
          {props.message()}
        </Text>
        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => props.onRetry()}
            class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
          >
            <Text class="text-[11px] font-medium text-primary-foreground">重试</Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => props.onDismiss()}
            class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
          >
            <Text class="text-[11px] text-foreground">关闭</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
