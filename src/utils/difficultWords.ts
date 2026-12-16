/**
 * [INPUT]: depends on signal from "nsh", TextViewBlock/TextViewDocument/TextViewInline from "nsh/base", EnglishLevel/ScannedWordItem from "../types"
 * [OUTPUT]: exports ENGLISH_LEVEL_OPTIONS, knownWordsTick, bumpKnownWordsTick, and applyDifficultWordsToDocument (pure AST decorator marking vocab-book recalls & difficult words without overwriting user highlights or code)
 * [POS]: Pure TextViewDocument AST utility shared by BilingualArticleBody and ArticleReader for 100% offline difficult-word highlighting and vocab recall
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import type { EnglishLevel, ScannedWordItem } from "../types";

export const knownWordsTick = signal(0);

export function bumpKnownWordsTick(): void {
  knownWordsTick.set(knownWordsTick() + 1);
}

export const ENGLISH_LEVEL_OPTIONS: ReadonlyArray<{
  id: EnglishLevel;
  label: string;
  desc: string;
}> = [
  { id: "off", label: "关闭", desc: "不在英文正文中自动标词" },
  { id: "vocab_only", label: "仅回显生词本", desc: "只标出你生词本中尚未掌握的词" },
  { id: "gaokao", label: "高考", desc: "标出四级及以上难词 + 生词本回显" },
  { id: "cet4", label: "四级", desc: "标出六级及以上难词 + 生词本回显" },
  { id: "cet6", label: "六级", desc: "标出考研/托福/雅思/GRE + 生词本" },
  { id: "kaoyan", label: "考研", desc: "标出托福/雅思/GRE + 生词本" },
  { id: "toefl_ielts", label: "托福/雅思", desc: "标出 GRE 及罕见词 + 生词本" },
  { id: "gre", label: "GRE", desc: "仅标极罕见词 + 生词本" },
] as const;

const WORD_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

function decorateTextNode(
  text: string,
  lookup: Map<string, ScannedWordItem>,
  isDark: boolean
): TextViewInline[] | null {
  if (!text || lookup.size === 0) return null;
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let lastIdx = 0;
  let changed = false;
  const out: TextViewInline[] = [];

  const vocabBg = isDark ? "#433114" : "#FEF3C7";
  const difficultBg = isDark ? "#1B2A40" : "#EFF6FF";
  const difficultInk = isDark ? "#93C5FD" : "#1E40AF";
  const vocabInk = isDark ? "#FCD34D" : "#92400E";

  while ((match = WORD_RE.exec(text)) !== null) {
    const raw = match[0];
    const hit = lookup.get(raw.toLowerCase());
    if (!hit) continue;

    changed = true;
    if (match.index > lastIdx) {
      out.push({ type: "text", text: text.slice(lastIdx, match.index) });
    }
    const isVocab = hit.kind === "vocab";
    out.push({
      type: "highlight",
      color: isVocab ? vocabBg : difficultBg,
      content: [
        {
          type: "underline",
          content: [
            {
              type: "textStyle",
              color: isVocab ? vocabInk : difficultInk,
              content: [{ type: "text", text: raw }],
            },
          ],
        },
      ],
    });
    lastIdx = match.index + raw.length;
  }

  if (!changed) return null;
  if (lastIdx < text.length) {
    out.push({ type: "text", text: text.slice(lastIdx) });
  }
  return out;
}

function mapInlines(
  inlines: TextViewInline[],
  lookup: Map<string, ScannedWordItem>,
  isDark: boolean
): TextViewInline[] {
  let changed = false;
  const result: TextViewInline[] = [];

  for (const node of inlines) {
    if (node.type === "text") {
      const decorated = decorateTextNode(node.text, lookup, isDark);
      if (decorated) {
        result.push(...decorated);
        changed = true;
      } else {
        result.push(node);
      }
    } else if (
      node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "strikethrough" ||
      node.type === "underline" ||
      node.type === "superscript" ||
      node.type === "subscript" ||
      node.type === "small" ||
      node.type === "textStyle"
    ) {
      // Skip `highlight` (user manual highlights) and `link` / `code` to keep links and user annotations untouched
      const nextContent = mapInlines(node.content, lookup, isDark);
      if (nextContent !== node.content) {
        changed = true;
        result.push({ ...node, content: nextContent });
      } else {
        result.push(node);
      }
    } else {
      result.push(node);
    }
  }

  return changed ? result : inlines;
}

function mapBlocks(
  blocks: TextViewBlock[],
  lookup: Map<string, ScannedWordItem>,
  isDark: boolean
): TextViewBlock[] {
  let changed = false;
  const result = blocks.map((block): TextViewBlock => {
    if (block.type === "paragraph") {
      const next = mapInlines(block.content, lookup, isDark);
      if (next !== block.content) {
        changed = true;
        return { ...block, content: next };
      }
      return block;
    }
    if (block.type === "heading") {
      const next = mapInlines(block.content, lookup, isDark);
      if (next !== block.content) {
        changed = true;
        return { ...block, content: next };
      }
      return block;
    }
    if (block.type === "blockquote") {
      const next = mapBlocks(block.children, lookup, isDark);
      if (next !== block.children) {
        changed = true;
        return { ...block, children: next };
      }
      return block;
    }
    if (block.type === "list") {
      let listChanged = false;
      const nextItems = block.items.map((item) => {
        const nextChildren = mapBlocks(item.children, lookup, isDark);
        if (nextChildren !== item.children) {
          listChanged = true;
          return { ...item, children: nextChildren };
        }
        return item;
      });
      if (listChanged) {
        changed = true;
        return { ...block, items: nextItems };
      }
      return block;
    }
    return block;
  });
  return changed ? result : blocks;
}

/**
 * Injects offline difficult-word and vocab-recall underlines/tints into a TextViewDocument AST.
 * Always runs AFTER user manual highlights so user highlights take visual precedence.
 */
export function applyDifficultWordsToDocument(
  doc: TextViewDocument,
  words: ScannedWordItem[],
  scheme: "light" | "dark" = "light"
): TextViewDocument {
  if (!words || words.length === 0 || !doc.blocks || doc.blocks.length === 0) {
    return doc;
  }
  const lookup = new Map<string, ScannedWordItem>();
  for (const w of words) {
    const s = w.surface.trim().toLowerCase();
    const l = w.lemma.trim().toLowerCase();
    if (s && (!lookup.has(s) || w.kind === "vocab")) lookup.set(s, w);
    if (l && (!lookup.has(l) || w.kind === "vocab")) lookup.set(l, w);
  }
  const nextBlocks = mapBlocks(doc.blocks, lookup, scheme === "dark");
  return nextBlocks === doc.blocks ? doc : { ...doc, blocks: nextBlocks };
}
