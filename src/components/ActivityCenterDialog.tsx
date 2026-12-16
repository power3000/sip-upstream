/**
 * [INPUT]: depends on nsh primitives (Each, effect, Scroll, signal, Text, View), activity store, SipDialog, SipButton, SipEmptyState, SipArt (SipSpinner), Icons, formatRelativeTime, tokens (SIP_ACCENT)
 * [OUTPUT]: exports ActivityCenterDialog unified background task & "Needs You" inbox modal with active/history grouping, expandable history, stop/cancel for running tasks, and direct folder reveal for completed artifacts
 * [POS]: Global background task center mounted in SipShell and opened from Sidebar footer or Cmd+K
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import {
  activityCenterOpen,
  activityHistoryLoading,
  closeActivityCenter,
  dismissCompletedActivities,
  mergedActivities,
  openActivityOutputs,
  rescanActivityHistory,
  type ActivityEntry,
} from "../store/activity";
import { formatRelativeTime } from "../utils/format";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderOpen,
  Ico,
  Inbox,
  RefreshCw,
  Square,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipEmptyState } from "./SipEmptyState";

const DEFAULT_HISTORY_LIMIT = 3;

function statusLabel(status: ActivityEntry["status"]): string {
  if (status === "running") return "进行中";
  if (status === "error") return "需要处理";
  return "已完成";
}

function ActivityRowCard(props: { item: () => ActivityEntry; compact?: boolean }) {
  const item = props.item;
  const isRunning = () => item().status === "running";
  const isError = () => item().status === "error";
  const hasReveal = () => Boolean(item().onReveal && !isRunning() && !isError());
  const pct = () =>
    typeof item().progress === "number"
      ? Math.max(0, Math.min(100, Math.round(item().progress! * 100)))
      : null;
  const timeHint = () => {
    if (isRunning()) return "";
    return formatRelativeTime(item().updatedAt);
  };

  return (
    <View
      class={`rounded-xl border border-border px-3.5 ${
        props.compact ? "py-2 bg-card/60 gap-1" : "py-2.5 bg-background gap-1.5"
      }`}
    >
      <View class="flex-row items-center gap-2">
        <If
          when={isRunning()}
          else={
            <View
              class={`w-2 h-2 rounded-full ${
                isError() ? "bg-red-500" : "bg-emerald-500"
              }`}
            />
          }
        >
          <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233, 111, 26, 0.22)" />
        </If>
        <Text class="text-[12.5px] font-medium text-foreground flex-1 line-clamp-1">
          {item().title}
        </Text>
        <If when={Boolean(timeHint())}>
          <Text class="text-[11px] text-muted-foreground/75">{timeHint()}</Text>
        </If>
        <Text
          class={`text-[11px] font-medium ${
            isError()
              ? "text-red-600 dark:text-red-400"
              : isRunning()
                ? "text-sip-accent"
                : "text-muted-foreground"
          }`}
        >
          {pct() !== null && isRunning() ? `${pct()}%` : statusLabel(item().status)}
        </Text>
      </View>
      <Text class="text-[11.5px] leading-[17px] text-muted-foreground line-clamp-2">
        {item().message}
      </Text>
      <If when={isRunning() && pct() !== null}>
        <View class="h-1 rounded-full bg-border overflow-hidden mt-0.5">
          <View
            class="h-full rounded-full bg-sip-dot"
            style={{ width: `${Math.max(4, pct() ?? 4)}%` }}
          />
        </View>
      </If>
      <If when={Boolean(item().onOpen || item().onReveal || item().onRetry || item().onCancel)}>
        <View class="flex-row items-center justify-end gap-1.5 pt-1">
          <If when={Boolean(item().onCancel && isRunning())}>
            <SipButton
              label="停止"
              icon={Square}
              variant="danger"
              size="xs"
              onPress={() => item().onCancel?.()}
            />
          </If>
          <If when={Boolean(item().onRetry && isError())}>
            <SipButton
              label="重试"
              icon={RefreshCw}
              variant="secondary"
              size="xs"
              onPress={() => item().onRetry?.()}
            />
          </If>
          <If when={Boolean(item().onOpen)}>
            <SipButton
              label={item().openLabel ?? (isRunning() ? "查看进度" : "前往查看")}
              icon={isRunning() || hasReveal() ? ExternalLink : Check}
              variant={hasReveal() ? "ghost" : "accent"}
              size="xs"
              onPress={() => {
                closeActivityCenter();
                item().onOpen?.();
              }}
            />
          </If>
          <If when={hasReveal()}>
            <SipButton
              label={item().revealLabel ?? "打开文件夹"}
              icon={FolderOpen}
              variant="accent"
              size="xs"
              onPress={() => item().onReveal?.()}
            />
          </If>
        </View>
      </If>
    </View>
  );
}

export function ActivityCenterDialog() {
  const showAllHistory = signal(false);

  effect(() => {
    if (!activityCenterOpen()) {
      showAllHistory.set(false);
    }
  });

  const activeItems = () =>
    mergedActivities().filter((it) => it.status === "running" || it.status === "error");
  const completedItems = () =>
    mergedActivities().filter((it) => it.status === "done");
  const visibleCompleted = () =>
    showAllHistory()
      ? completedItems()
      : completedItems().slice(0, DEFAULT_HISTORY_LIMIT);
  const hiddenHistoryCount = () =>
    Math.max(0, completedItems().length - DEFAULT_HISTORY_LIMIT);
  const hasClearable = () =>
    completedItems().length > 0 || activeItems().some((it) => it.status === "error");

  return (
    <SipDialog
      open={activityCenterOpen}
      onClose={closeActivityCenter}
      title="后台任务与待处理"
      subtitle="进行中的任务可随时停止，已完成产出持久保存，默认展示最近 3 条并支持展开全部历史。"
      titleIcon={Inbox}
      size="lg"
      testID="activity-center-dialog"
      headerExtra={
        <If when={hasClearable()}>
          <SipButton
            label="清理已结束"
            variant="ghost"
            size="xs"
            onPress={() => {
              showAllHistory.set(false);
              dismissCompletedActivities();
            }}
          />
        </If>
      }
      footerLeft={
        <View class="flex-row items-center gap-1.5">
          <SipButton
            label="产出目录"
            icon={FolderOpen}
            variant="ghost"
            size="xs"
            onPress={() => void openActivityOutputs()}
          />
          <SipButton
            label="扫描本地产出"
            icon={RefreshCw}
            variant="ghost"
            size="xs"
            loading={activityHistoryLoading}
            onPress={() => void rescanActivityHistory()}
          />
        </View>
      }
      footerRight={
        <SipButton
          label="关闭"
          variant="ghost"
          size="sm"
          onPress={closeActivityCenter}
        />
      }
    >
      <If
        when={mergedActivities().length > 0}
        else={
          <SipEmptyState
            kind="inbox"
            compact
            title="当前没有后台任务"
            hint="音视频转写、双语翻译、AI 生图与讲解视频任务会自动汇聚并持久保存在这里。"
          />
        }
      >
        <Scroll class="max-h-[440px]" contentClass="p-4 gap-3">
          <If when={activeItems().length > 0}>
            <View class="gap-2">
              <View class="flex-row items-center justify-between px-0.5">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {`当前进行中与待处理 · ${activeItems().length}`}
                </Text>
              </View>
              <Each of={activeItems()} key={(it) => it.id}>
                {(item) => <ActivityRowCard item={item} />}
              </Each>
            </View>
          </If>

          <If when={completedItems().length > 0}>
            <View class="gap-2">
              <View class="flex-row items-center justify-between px-0.5">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {showAllHistory()
                    ? `全部历史记录 · ${completedItems().length}`
                    : `近期完成 · ${completedItems().length}`}
                </Text>
                <If when={!showAllHistory() && hiddenHistoryCount() > 0}>
                  <Text class="text-[11px] text-muted-foreground/75">
                    {`仅显示最近 ${DEFAULT_HISTORY_LIMIT} 条`}
                  </Text>
                </If>
              </View>
              <Each of={visibleCompleted()} key={(it) => it.id}>
                {(item) => <ActivityRowCard item={item} compact />}
              </Each>
              <If when={hiddenHistoryCount() > 0}>
                <View
                  testID="activity-history-toggle"
                  role="button"
                  onPress={() => showAllHistory.update((v) => !v)}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-card/40 hover:bg-accent/60 active:opacity-75 py-2 px-3"
                >
                  <Ico
                    icon={showAllHistory() ? ChevronUp : ChevronDown}
                    size={13}
                    class="text-muted-foreground"
                  />
                  <Text class="text-[12px] font-medium text-muted-foreground">
                    {showAllHistory()
                      ? "收起更早历史"
                      : `查看更多历史（还有 ${hiddenHistoryCount()} 条）`}
                  </Text>
                </View>
              </If>
            </View>
          </If>
        </Scroll>
      </If>
    </SipDialog>
  );
}
