/**
 * [INPUT]: WordCard 提供单词和例句点查。walkTranslation 提供双语切换，walk 提供抽取与回看，ShelfQuote 提供金句操作，appStore 打开阅读器与节目。
 * [OUTPUT]: WalkView 渲染一条内容，底栏提供 ← / →、J / K 与空格切换及双向历史态提示。两组选项共用 WalkTab。isFromWalk 判断漫步来源，WalkReturn 作为内嵌返回按钮供文章与节目顶栏复用。
 * [POS]: SipShell 挂载的随机漫步页。底部切换区独立于长文滚动区。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { englishTerm, LookupSentence, openWordCard, wordCardsEnabled } from "./WordCard";
import { Scroll, signal, Text, View } from "nsh";
import {
  activeChannel,
  episodes,
  openArticle,
  openEpisode,
  selectChannel,
  sidebarVisible,
  sipSettings,
} from "../store/appStore";
import { walk, kinds, type Filter, type Encounter } from "../store/walk";
import { createWalkTranslation, walkLanguages } from "../store/walkTranslation";
import { formatDuration } from "../utils/format";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { ArrowLeft, Ico, PanelLeftClose, PanelLeftOpen, Shuffle } from "./Icons";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfQuote } from "./ShelfQuote";
import { FeatureTipBanner } from "./FeatureTipBanner";
import { openAiMemoryModal } from "../store/aiMemory";

const labels = { all: "混合", quote: "书摘", article: "文章", podcast: "播客", word: "生词" };
const hints = {
  all: "先读一篇文章、划一句书摘，或收藏一个生词。",
  quote: "阅读时划一句喜欢的话，或在书架关联微信读书。",
  article: "先同步文章或添加订阅。",
  podcast: "订阅播客后，这里会出现可收听的单集。",
  word: "阅读或听播客时，查词后就能加入生词本。",
};
const modes: Filter[] = ["all", ...kinds];
const accent = "text-[14px] font-medium text-sip-accent";
const heading = "text-[27px] leading-[40px] font-semibold text-[#211F1C] dark:text-[#F6F5F0]";
const body = "text-[18px] leading-[32px] text-[#47443E] dark:text-[#D6D2CB]";
const source = "text-[14px] leading-[22px] text-[#77716B] dark:text-[#ABA69F]";
const bar = "flex-row items-center gap-3 pr-6 border-b border-border";
const barStyle = () => ({
  height: SIP_LAYOUT.TOP_BAR_H,
  paddingLeft: sidebarVisible() ? 18 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
});

// 固定点击区域，用同一行框居中两种字重，切换时不改变布局。
function WalkTab(p:{id:string; label:string; selected:()=>boolean; choose:()=>void; compact?:boolean}) {
  return (
    <View role="button" testID={"walk-"+p.id} onPress={p.choose}
      style={{cursor:"pointer",width:p.compact?44:48,height:24}}
      class={p.selected()
        ? "items-center justify-center rounded-md bg-white dark:bg-[#47433D]"
        : "items-center justify-center rounded-md hover:bg-black/[0.04]"}>
      <Text class={p.selected()
        ? "text-center text-[12px] font-medium text-foreground"
        : "text-center text-[12px] text-[#736F68] dark:text-[#BBB6AD]"}>{p.label}</Text>
    </View>
  );
}

export function isFromWalk() {
  const ch = activeChannel();
  return "fromWalk" in ch && !!ch.fromWalk;
}

export function WalkReturn() {
  return (
    <View
      testID="walk-return"
      role="button"
      onPress={() => selectChannel({ mode: "walk", label: "随机漫步" })}
      style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, flexShrink: 0 }}
      class="flex-row items-center gap-1 rounded-md px-2 hover:bg-accent active:opacity-75"
    >
      <Ico icon={ArrowLeft} size={13.5} class="text-muted-foreground" />
      <Text class="text-[12.5px] font-medium text-muted-foreground">随机漫步</Text>
    </View>
  );
}

function Content(p: { entry: Encounter }) {
  const e = p.entry;
  if (e.kind === "quote") {
    const saved = signal(e.saved);
    return (
      <View class="gap-3">
        <ShelfQuote
          standalone
          book={e.book}
          item={e.item}
          index={0}
          collected={saved()}
          onSaved={() => {
            e.saved = true;
            saved.set(true);
          }}
          prefs={{
            fontFamily: "Noto Serif SC",
            fontSize: 24,
            lineHeight: 1.85,
            maxWidth: 740,
            articleLetterSpacing: 0.3,
            articlePaper: "default",
            articleParaSpacing: 1,
          }}
        />
      </View>
    );
  }
  if (e.kind === "word") {
    const revealed = signal(false);
    const w=e.word;
    const sentence=w.sentence?.trim() || w.ctx?.trim() || "";
    const origin={
      sentence:sentence||w.word, sentenceZh:w.sentenceZh||undefined,
      episodeId:w.episodeId, episodeTitle:w.episodeTitle, showTitle:w.showTitle||undefined,
      start:w.start, end:w.end, local:w.episodeId?.startsWith("article:obsdoc:"),
    };
    const clickable=()=>wordCardsEnabled() && !!englishTerm(w.word);

    return (
      <View class="gap-4">
        <Text class={accent}>收藏生词</Text>
        <View class="flex-row">
          <View testID="walk-headword" role={clickable()?"button":undefined}
            style={{cursor:clickable()?"pointer":"default",maxWidth:"100%"}}
            onPress={()=>{if(clickable())openWordCard(origin,w.word);}}>
            <Text class="text-[38px] font-semibold text-[#211F1C] dark:text-[#F6F5F0]">{w.word}</Text>
          </View>
        </View>
        <If when={!!e.word.ipa}>
          <Text class={source}>{e.word.ipa}</Text>
        </If>
        <If when={!!sentence}>
          <If when={wordCardsEnabled() && /[a-z]/i.test(sentence)} else={<Text class={body}>{sentence}</Text>}>
            <LookupSentence text={sentence} source={origin} focus={w.word}/>
          </If>
        </If>
        <If when={revealed()}>
          <Text class={body}>{e.word.meaning}</Text>
          <If when={!!e.word.sentenceZh}>
            <Text class={source}>{e.word.sentenceZh || ""}</Text>
          </If>
        </If>
        <View class="flex-row">
          <SipButton
            testID="walk-reveal"
            variant="secondary"
            label={() => (revealed() ? "收起释义" : "查看释义")}
            onPress={() => revealed.update((v) => !v)}
          />
        </View>
      </View>
    );
  }
  const article = e.kind === "article";
  const tr = createWalkTranslation(e);
  const s = () => sipSettings();
  const origFirst = () => (s().bilingualOrder ?? "orig-first") === "orig-first";
  const bStyle = () => s().bilingualStyle ?? "subtle";
  const zhFont = () => resolveFontFamily(s().fontFamily);
  const enFont = () => resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily);
  const baseFs = () => s().fontSize || 17;
  const enFs = () => resolveEnglishFontSize(baseFs(), s().englishFontSizeOffset);
  const zhSubFs = () => Math.max(13, Math.round(baseFs() * 0.92));
  const blurRevealed = signal(false);
  const zhSecondaryCls = () =>
    bStyle() === "tint"
      ? SIP_ACCENT.text
      : "text-[#79736C] dark:text-[#BBB6AD]";
  const duration = article ? "" : formatDuration(e.episode.duration);
  return (
    <View class="gap-4">
      <View class="flex-row items-center justify-between gap-2 flex-wrap">
        <Text class={accent}>{article ? "推荐文章" : "播客单集" + (duration ? "　·　" + duration : "")}</Text>
        <If when={tr.foreign}>
          <View class="flex-row rounded-lg p-0.5 bg-[#F3F1EB] dark:bg-[#292824]">
            <Each of={walkLanguages}>{(option) => (
              <WalkTab id={option().id} label={option().label} compact
                selected={()=>tr.language()===option().id} choose={()=>tr.select(option().id)}/>
            )}</Each>
          </View>
        </If>
      </View>
      <View class="gap-1">
        <Text
          class={heading}
          style={{
            fontFamily: origFirst() && tr.titleOriginal() ? enFont() : zhFont(),
          }}
        >
          {origFirst() && tr.titleOriginal() ? tr.titleOriginal() : tr.title()}
        </Text>
        <If when={!!tr.titleOriginal()}>
          <Text
            style={{
              fontFamily: origFirst() ? zhFont() : enFont(),
            }}
            class={
              origFirst()
                ? `text-[15.5px] font-medium leading-[23px] ${zhSecondaryCls()}`
                : "text-[15.5px] font-medium leading-[23px] text-[#79736C] dark:text-[#BBB6AD]"
            }
          >
            {origFirst() ? tr.title() : tr.titleOriginal()}
          </Text>
        </If>
      </View>
      <If when={!!tr.summary()}>
        <View class="gap-1">
          <Text
            class={body}
            style={{
              fontFamily: origFirst() && tr.summaryOriginal() ? enFont() : zhFont(),
              fontSize: origFirst() && tr.summaryOriginal() ? enFs() : baseFs(),
              lineHeight: Math.round((origFirst() && tr.summaryOriginal() ? enFs() : baseFs()) * 1.65),
            }}
          >
            {origFirst() && tr.summaryOriginal() ? tr.summaryOriginal() : tr.summary()}
          </Text>
          <If when={!!tr.summaryOriginal()}>
            {(() => {
              if (origFirst() && bStyle() === "blur" && !blurRevealed()) {
                return (
                  <View
                    onPress={() => blurRevealed.set(true)}
                    role="button"
                    style={{ cursor: "pointer", alignSelf: "flex-start" }}
                    class="rounded-lg bg-secondary hover:bg-accent px-3 py-1.5 active:opacity-75 mt-0.5"
                  >
                    <Text class="text-[12px] text-muted-foreground">点击显现中文对照</Text>
                  </View>
                );
              }
              const subNode = (
                <Text
                  onPress={origFirst() && bStyle() === "blur" ? () => blurRevealed.set(false) : undefined}
                  style={{
                    fontFamily: origFirst() ? zhFont() : enFont(),
                    fontSize: origFirst() ? zhSubFs() : Math.max(13, Math.round(enFs() * 0.92)),
                    lineHeight: Math.round(
                      (origFirst() ? zhSubFs() : Math.max(13, Math.round(enFs() * 0.92))) * 1.58,
                    ),
                  }}
                  class={origFirst() ? zhSecondaryCls() : "text-[#79736C] dark:text-[#BBB6AD]"}
                >
                  {origFirst() ? tr.summary() : tr.summaryOriginal()}
                </Text>
              );
              if (origFirst() && bStyle() === "paper") {
                return (
                  <View class="rounded-lg border border-border/70 bg-card/80 px-3 py-2 mt-0.5">
                    {subNode}
                  </View>
                );
              }
              return subNode;
            })()}
          </If>
        </View>
      </If>
      <Text class={source}>{article ? e.source : e.episode.showTitle || ""}</Text>
      <View class="flex-row items-center gap-2">
        <SipButton
          label={article ? "阅读文章" : "打开单集"}
          testID="walk-open"
          variant="secondary"
          onPress={() => {
            if (article) {
              activeChannel.set({ mode: "qiaomu", label: "随机漫步", fromWalk: true });
              void openArticle(e.articleId);
            } else {
              episodes.set([e.episode]);
              activeChannel.set({ mode: "media", label: "随机漫步", fromWalk: true });
              void openEpisode(e.episode.id);
            }
          }}
        />
        <If when={wordCardsEnabled() && tr.foreign && (tr.language()!=="zh" || tr.missing())}>
          <SipButton label="查词" testID="walk-lookup" variant="ghost" onPress={()=>openWordCard({
            sentence:tr.originalText, episodeId:article?"article:"+e.articleId:e.episode.id,
            episodeTitle:article?e.title:e.episode.title, showTitle:article?e.source:e.episode.showTitle||"",
            start:0,end:0,local:article&&e.articleId.startsWith("obsdoc:"),
          })}/>
        </If>
        <If when={tr.missing() && !tr.original()}>
          <SipButton testID="walk-translate" variant="ghost" onPress={tr.translate}
            loading={tr.busy} loadingLabel="翻译中…" label={() => tr.tried() ? "重试翻译" : "翻译成中文"} />
        </If>
      </View>
    </View>
  );
}

export function WalkView() {
  if ((!walk.current() || walk.error()) && !walk.busy()) void walk.next();
  const empty = () => !!walk.error();
  return (
    <View class="flex-1 min-w-0" testID="walk-view">
      <View desktop={{ windowDrag: true }} style={barStyle()} class={bar}>
        <View
          role="button"
          class="p-1.5 rounded-md hover:bg-black/[0.04]"
          style={{ cursor: "pointer" }}
          onPress={() => sidebarVisible.update((v) => !v)}
        >
          <Ico icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen} size={15} class={source} />
        </View>
        <Text class="text-[15px] font-semibold flex-1 text-[#211F1C] dark:text-[#F6F5F0]">随机漫步</Text>
        <View class="flex-row p-0.5 rounded-lg bg-muted">
          {modes.map((mode) => (
            <WalkTab id={mode} label={labels[mode]}
              selected={()=>walk.filter()===mode} choose={()=>void walk.next(mode)}/>
          ))}
        </View>
      </View>
      <Scroll class="flex-1" contentClass="grow items-center justify-center px-9 py-10">
        <View class="w-full gap-5" style={{ maxWidth: 600 }}>
          <If when={!empty() && Boolean(walk.current())}>
            <FeatureTipBanner
              tipId="walk-keyboard-and-memory"
              text="可用 ← / →、J / K 或空格快速漫步；也可在 MEMORY.md 中定制你的 AI 伴读风格。"
              actionLabel="编辑 AI 记忆"
              onAction={() => openAiMemoryModal()}
            />
          </If>
          <If when={walk.busy() && !walk.current()}>
            <Text class="text-[14px] text-center text-[#77716B] dark:text-[#ABA69F]">正在挑选内容…</Text>
          </If>
          <If when={!walk.busy() && empty()}>
            <SipEmptyState kind="compass" title={walk.error()} hint={hints[walk.filter()]}>
              <If when={walk.filter() !== "all"}>
                <SipButton label="回到混合" variant="secondary" onPress={() => walk.next("all")} />
              </If>
            </SipEmptyState>
          </If>
          <Each of={!empty() && walk.current() ? [walk.current()!] : []}>
            {(entry) => <Content entry={entry()} />}
          </Each>
        </View>
      </Scroll>
      <View class="items-center px-9 pb-8">
        <View
          class="w-full pt-5 border-t border-border flex-row items-center justify-between"
          style={{ maxWidth: 600 }}
        >
          <SipButton
            testID="walk-prev"
            label="上一条"
            icon={ArrowLeft}
            variant="ghost"
            onPress={walk.previous}
            disabled={() => !walk.canPrevious()}
            tooltip="上一条"
            tooltipShortcut="← / K"
          />
          <Text class={source}>{empty() ? "" : walk.only() ? "目前只有这一条" : "← → / J K / 空格 切换"}</Text>
          <SipButton
            testID="walk-next"
            label={() => (empty() ? "再试一次" : walk.canForward() ? "下一条" : "换一条")}
            icon={Shuffle}
            variant="primary"
            loading={walk.busy}
            loadingLabel="正在找…"
            onPress={() => walk.next()}
            tooltip={() => (empty() ? "再试一次" : walk.canForward() ? "下一条" : "换一条")}
            tooltipShortcut="→ / J / Space"
          />
        </View>
      </View>
    </View>
  );
}
