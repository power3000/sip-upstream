/**
 * [INPUT]: depends on state::SipState, knowledge::{sqlite_dict, lookup_sqlite_conn}, media::resolve_scenario_provider, subcast_core::{ctx::NoopSink, db, llm, model::short_hash, ops, settings, vocab}, serde_json, rusqlite
 * [OUTPUT]: exports scan_difficult_words (100% offline SQLite dict + FSRS vocab recall scanner), known_words CRUD handlers, analyze_sentence (structured grammar trunk/chunks/obstacles analyzer), and word_memory_tips (anti-hallucination CEFR + etymology/root/collocation helper)
 * [POS]: Dedicated English learning backend powering offline difficult-word highlighting, vocab recall in reading, sentence grammar analysis, and AI word memory tips
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use subcast_core::{ctx::NoopSink, db, llm, model::short_hash, ops, settings, vocab};

// Tag bitmasks matching subcast_core::vocab::TAG_NAMES:
// 0=中考, 1=高考, 2=四级, 3=六级, 4=考研, 5=托福, 6=雅思, 7=GRE
const TAG_ZHONGKAO: u32 = 1 << 0;
const TAG_GAOKAO: u32 = 1 << 1;
const TAG_CET4: u32 = 1 << 2;
const TAG_CET6: u32 = 1 << 3;
const TAG_KAOYAN: u32 = 1 << 4;
const TAG_TOEFL: u32 = 1 << 5;
const TAG_IELTS: u32 = 1 << 6;
const TAG_GRE: u32 = 1 << 7;

fn level_thresholds(level: &str) -> Option<(u32, u32)> {
    // Returns (known_tag_mask, known_rank_cutoff):
    // A word is considered "known" if (entry.tags & known_tag_mask) != 0 OR (entry.rank > 0 && entry.rank <= known_rank_cutoff).
    match level {
        "gaokao" => Some((TAG_ZHONGKAO | TAG_GAOKAO, 2_500)),
        "cet4" => Some((TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4, 4_500)),
        "cet6" => Some((TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4 | TAG_CET6, 7_000)),
        "kaoyan" => Some((
            TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4 | TAG_CET6 | TAG_KAOYAN,
            9_000,
        )),
        "toefl_ielts" => Some((
            TAG_ZHONGKAO
                | TAG_GAOKAO
                | TAG_CET4
                | TAG_CET6
                | TAG_KAOYAN
                | TAG_TOEFL
                | TAG_IELTS,
            13_000,
        )),
        "gre" => Some((
            TAG_ZHONGKAO
                | TAG_GAOKAO
                | TAG_CET4
                | TAG_CET6
                | TAG_KAOYAN
                | TAG_TOEFL
                | TAG_IELTS
                | TAG_GRE,
            18_000,
        )),
        _ => None,
    }
}

pub(crate) fn is_difficult_for_level(entry: &vocab::DictEntry, level: &str) -> bool {
    let Some((known_mask, rank_cutoff)) = level_thresholds(level) else {
        return false;
    };
    if (entry.tags & known_mask) != 0 {
        return false;
    }
    if entry.rank > 0 && entry.rank <= rank_cutoff {
        return false;
    }
    // Require either an exam tag above the user's level or a valid mid-to-low frequency rank (or unranked dictionary word with meaning)
    !entry.meaning.trim().is_empty()
}

fn is_skippable_token(raw: &str) -> bool {
    if raw.len() < 3 || raw.len() > 36 {
        return true;
    }
    // Skip ALL-CAPS acronyms (e.g. HTTP, JSON, API, LLM)
    if raw.chars().all(|c| !c.is_ascii_lowercase()) {
        return true;
    }
    // Skip tokens with digits
    if raw.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    false
}

/// Extracts candidate English word tokens from plain text (preserving original surface casing for first occurrence).
fn extract_english_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphabetic() || ch == '\'' || ch == '’' || ch == '-' {
            cur.push(ch);
        } else if !cur.is_empty() {
            let trimmed = cur.trim_matches(|c| c == '\'' || c == '’' || c == '-');
            if !trimmed.is_empty() && !is_skippable_token(trimmed) {
                let lower = trimmed.to_ascii_lowercase();
                if seen.insert(lower) {
                    out.push(trimmed.to_string());
                }
            }
            cur.clear();
        }
    }
    if !cur.is_empty() {
        let trimmed = cur.trim_matches(|c| c == '\'' || c == '’' || c == '-');
        if !trimmed.is_empty() && !is_skippable_token(trimmed) {
            let lower = trimmed.to_ascii_lowercase();
            if seen.insert(lower) {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

fn concise_meaning(meaning: &str) -> String {
    let first = meaning
        .lines()
        .next()
        .unwrap_or(meaning)
        .split(['；', ';'])
        .next()
        .unwrap_or(meaning)
        .trim();
    first.chars().take(28).collect()
}

/// 100% offline, sub-millisecond scanner detecting both active FSRS vocab-book words (for natural reading recall)
/// and words above the user's selected English proficiency level.
pub fn scan_difficult_words(state: &SipState, payload: &Value) -> Result<Value> {
    let text = payload.get("text").and_then(Value::as_str).unwrap_or("");
    let level = payload
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or("off")
        .trim();

    if text.trim().is_empty() || level == "off" {
        return Ok(json!({ "words": [], "knownCount": 0 }));
    }

    let known_set: HashSet<String> = state
        .rss_read()
        .list_known_words()
        .unwrap_or_default()
        .into_iter()
        .collect();
    let known_count = known_set.len();

    // Load active (non-mastered) vocabulary words from SubCast FSRS vocab book for natural reading recall
    let mut active_vocab: HashMap<String, (String, String)> = HashMap::new();
    if let Ok(book) = vocab::load_book(&state.subcast) {
        for w in book.words.values() {
            if vocab::is_mastered(w) {
                continue;
            }
            let lower = w.word.trim().to_ascii_lowercase();
            if !lower.is_empty() {
                active_vocab.insert(lower, (w.word.clone(), w.meaning.clone()));
            }
        }
    }

    let tokens = extract_english_tokens(text);
    let dict_lock = crate::knowledge::sqlite_dict(&state.subcast.data);
    let dict_guard = dict_lock.map(|m| m.lock());

    let mut vocab_hits: Vec<Value> = Vec::new();
    let mut difficult_hits: Vec<Value> = Vec::new();
    let mut emitted_lemmas: HashSet<String> = HashSet::new();

    for surface in tokens {
        let lower = surface.to_ascii_lowercase();
        let dict_entry = dict_guard
            .as_deref()
            .and_then(|conn| crate::knowledge::lookup_sqlite_conn(conn, &lower));
        let lemma = dict_entry
            .as_ref()
            .map(|e| e.lemma.to_ascii_lowercase())
            .unwrap_or_else(|| lower.clone());

        // 1. Vocab-book natural recall takes highest priority (even if short or common)
        if let Some((orig_word, saved_meaning)) = active_vocab
            .get(&lower)
            .or_else(|| active_vocab.get(&lemma))
        {
            if emitted_lemmas.insert(format!("v:{lower}")) {
                let ipa = dict_entry.as_ref().map(|e| e.ipa.as_str()).unwrap_or("");
                let tag_label = dict_entry
                    .as_ref()
                    .map(|e| e.tag_label.as_str())
                    .unwrap_or("");
                let meaning = if saved_meaning.trim().is_empty() {
                    dict_entry
                        .as_ref()
                        .map(|e| concise_meaning(&e.meaning))
                        .unwrap_or_default()
                } else {
                    concise_meaning(saved_meaning)
                };
                vocab_hits.push(json!({
                    "surface": surface,
                    "lemma": orig_word,
                    "kind": "vocab",
                    "ipa": ipa,
                    "meaning": meaning,
                    "tagLabel": tag_label,
                    "rank": dict_entry.as_ref().map(|e| e.rank).unwrap_or(0),
                }));
            }
            continue;
        }

        if level == "vocab_only" {
            continue;
        }

        // Skip short tokens (< 4 chars) and capitalized proper-noun-like words unless dict has them as regular words
        if lower.len() < 4 {
            continue;
        }
        if known_set.contains(&lower) || known_set.contains(&lemma) {
            continue;
        }

        if let Some(entry) = dict_entry {
            if is_difficult_for_level(&entry, level) && emitted_lemmas.insert(format!("d:{lemma}")) {
                difficult_hits.push(json!({
                    "surface": surface,
                    "lemma": entry.lemma,
                    "kind": "difficult",
                    "ipa": entry.ipa,
                    "meaning": concise_meaning(&entry.meaning),
                    "tagLabel": entry.tag_label,
                    "rank": entry.rank,
                }));
            }
        }
    }

    // Keep reading clean: cap difficult words at 100 unique lemmas per article (vocab recalls are always included)
    difficult_hits.truncate(100);
    vocab_hits.extend(difficult_hits);

    Ok(json!({
        "words": vocab_hits,
        "knownCount": known_count,
    }))
}

pub fn list_known_words(state: &SipState) -> Result<Value> {
    let words = state.rss_read().list_known_words()?;
    Ok(json!({ "words": words, "count": words.len() }))
}

pub fn add_known_word(state: &SipState, word: &str) -> Result<Value> {
    let clean = word.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return Err(anyhow!("单词不能为空"));
    }
    let lemma = crate::knowledge::sqlite_dict(&state.subcast.data)
        .and_then(|m| {
            let conn = m.lock();
            crate::knowledge::lookup_sqlite_conn(&conn, &clean).map(|e| e.lemma.to_ascii_lowercase())
        })
        .unwrap_or_else(|| clean.clone());

    let db = state.rss_db.lock();
    db.add_known_word(&lemma)?;
    if lemma != clean {
        let _ = db.add_known_word(&clean);
    }
    let count = db.list_known_words()?.len();
    Ok(json!({ "ok": true, "lemma": lemma, "count": count }))
}

pub fn remove_known_word(state: &SipState, word: &str) -> Result<Value> {
    let clean = word.trim().to_ascii_lowercase();
    let db = state.rss_db.lock();
    db.remove_known_word(&clean)?;
    let count = db.list_known_words()?.len();
    Ok(json!({ "ok": true, "count": count }))
}

fn resolve_study_provider(state: &SipState) -> Result<settings::ResolvedProvider> {
    crate::media::resolve_scenario_provider(
        &state.subcast,
        "bilingualProvider",
        "bilingualModel",
        None,
        None,
    )
    .ok()
    .filter(settings::provider_ready)
    .or_else(|| {
        settings::resolve_chat_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
    .ok_or_else(|| anyhow!("请先在「设置 › AI 模型与路由」配置可用的 AI 模型"))
}

fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let clean = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .map(str::trim)
        .and_then(|s| s.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);
    if let Ok(v) = serde_json::from_str::<Value>(clean) {
        if v.is_object() {
            return Some(v);
        }
    }
    let start = clean.find('{')?;
    let end = clean.rfind('}')?;
    if end > start {
        serde_json::from_str::<Value>(&clean[start..=end]).ok()
    } else {
        None
    }
}

/// Structured English complex-sentence grammar analyzer inspired by read-frog's Sentence Analysis.
pub async fn analyze_sentence(state: &SipState, payload: &Value) -> Result<Value> {
    let sentence = payload
        .get("sentence")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请先选中需要剖析的英文句子"))?;
    let context = payload
        .get("context")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);

    let cache_key = format!("sentence-analysis-v1|{}", short_hash(sentence, 24));
    if !force {
        let conn = state.subcast.db.lock();
        if let Ok(Some(cached)) = db::tr_get(&conn, &cache_key) {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&cached) {
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("cached".into(), json!(true));
                }
                return Ok(parsed);
            }
        }
    }

    let resolved = resolve_study_provider(state)?;
    let system_prompt = r#"You are an elite English syntax teacher helping Chinese readers dissect complex English sentences at a glance.
Return ONLY a single valid JSON object (no markdown fences, no commentary) with this exact schema:
{
  "translation": "自然流畅、去翻译腔的简体中文译文",
  "trunk": "Core English main clause (Subject + Predicate + Object/Complement only, keeping original wording where possible)",
  "trunkZh": "核心主干的极简中文意思",
  "chunks": [
    {
      "text": "exact contiguous span copied verbatim from the original sentence",
      "role": "主语|谓语|宾语|表语|补语|定语|状语|同位语|连接词|插入语",
      "clause": "empty string if not a clause/non-finite phrase, otherwise one of: 定语从句, 状语从句, 宾语从句, 主语从句, 表语从句, 同位语从句, 不定式, 分词短语, 动名词",
      "isTrunk": true,
      "note": "concise Chinese explanation of this chunk's syntactic role (<= 24 chars)"
    }
  ],
  "obstacles": [
    {
      "span": "exact span from the sentence containing a reading obstacle",
      "kind": "倒装|省略|插入|形式主语|强调句|虚拟|被动|习语|长修饰|拆分",
      "explanation": "简明解释为什么容易读错以及如何理解（<= 45字）",
      "restore": "optional canonical English word order (empty string if not applicable)"
    }
  ],
  "summary": "一句话点破全句结构与阅读抓手（<= 45字）"
}

Hard rules:
1. Concatenating `chunks[i].text` (with spaces/punctuation) MUST cover the original sentence in order without omitting words.
2. Aim for 3 to 9 meaningful syntactic chunks — do not split word-by-word.
3. Mark `isTrunk: true` ONLY on the core main-clause Subject, Predicate, and Object/Complement so toggling "Trunk Only" reveals the skeleton immediately.
4. Only list real reading obstacles in `obstacles` (0 to 3 items); leave empty `[]` if straightforward.
5. All explanations, roles, and translation must be in clear Simplified Chinese."#;

    let mut user_parts = Vec::new();
    if !title.is_empty() {
        user_parts.push(format!("文章/来源标题：{title}"));
    }
    if !context.is_empty() && context != sentence {
        let cut: String = context.chars().take(1200).collect();
        user_parts.push(format!("所在段落语境（仅供消歧参考，不要剖析语境中的其他句子）：\n{cut}"));
    }
    user_parts.push(format!("请剖析以下英文句子：\n{sentence}"));

    let req_id = format!("analyze-sent:{}", short_hash(sentence, 12));
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_parts.join("\n\n"),
        }],
        Some(1800),
        Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)
        .ok_or_else(|| anyhow!("模型返回格式异常，请重试或切换模型"))?;

    let result = json!({
        "sentence": sentence,
        "translation": parsed.get("translation").and_then(Value::as_str).unwrap_or("").trim(),
        "trunk": parsed.get("trunk").and_then(Value::as_str).unwrap_or("").trim(),
        "trunkZh": parsed.get("trunkZh").and_then(Value::as_str).unwrap_or("").trim(),
        "chunks": parsed.get("chunks").and_then(Value::as_array).cloned().unwrap_or_default(),
        "obstacles": parsed.get("obstacles").and_then(Value::as_array).cloned().unwrap_or_default(),
        "summary": parsed.get("summary").and_then(Value::as_str).unwrap_or("").trim(),
        "engineLabel": format!("AI · {}", resolved.provider.model),
        "cached": false,
    });

    if let Ok(serialized) = serde_json::to_string(&result) {
        let conn = state.subcast.db.lock();
        let _ = db::tr_put(&conn, &cache_key, &serialized);
    }

    Ok(result)
}

/// Anti-hallucination AI word memory tips + CEFR level + context sense (inspired by read-frog's dictionary prompt).
pub async fn word_memory_tips(state: &SipState, payload: &Value) -> Result<Value> {
    let word = payload
        .get("word")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少单词"))?;
    let sentence = payload
        .get("sentence")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);

    let norm = word.to_ascii_lowercase();
    let cache_key = format!(
        "word-tips-v1|{}",
        short_hash(&format!("{norm}|{}", &sentence.chars().take(180).collect::<String>()), 24)
    );
    if !force {
        let conn = state.subcast.db.lock();
        if let Ok(Some(cached)) = db::tr_get(&conn, &cache_key) {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&cached) {
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("cached".into(), json!(true));
                }
                return Ok(parsed);
            }
        }
    }

    let resolved = resolve_study_provider(state)?;
    let system_prompt = r#"你是一位严谨的英语词汇老师。针对给定的英文词条（及可选原句），返回唯一合法 JSON 对象（不要代码块、不要多余说明）：
{
  "cefr": "A1|A2|B1|B2|C1|C2",
  "contextMeaning": "若提供原句，用极简中文给出该词在本句中的贴切释义；否则为空字符串",
  "tips": [
    { "kind": "词根词缀|词源|近义辨析|易混词|固定搭配", "content": "具体、准确、真正有助于记住这个词的讲解（<= 60字）" }
  ]
}
严格规则：
1. 最多给 3 条 tips，最有帮助的放前面；宁缺毋滥，不要凑数。
2. 只写你确信的语言学事实：严禁编造伪词源、民间传说（如 sincere 来自无蜡、posh 是首字母缩写），严禁使用任何谐音梗或无关联拆词。
3. 每条必须讲出基础释义之外的增量信息，不要复述词义或原句。"#;

    let user_prompt = if sentence.is_empty() {
        format!("词条：{word}")
    } else {
        format!("词条：{word}\n所在原句：{sentence}")
    };

    let req_id = format!("word-tips:{}", short_hash(&norm, 12));
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_prompt,
        }],
        Some(800),
        Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)
        .ok_or_else(|| anyhow!("记忆技巧生成格式异常，请重试"))?;

    let result = json!({
        "word": word,
        "cefr": parsed.get("cefr").and_then(Value::as_str).unwrap_or("").trim(),
        "contextMeaning": parsed.get("contextMeaning").and_then(Value::as_str).unwrap_or("").trim(),
        "tips": parsed.get("tips").and_then(Value::as_array).cloned().unwrap_or_default(),
        "engineLabel": format!("AI · {}", resolved.provider.model),
        "cached": false,
    });

    if let Ok(serialized) = serde_json::to_string(&result) {
        let conn = state.subcast.db.lock();
        let _ = db::tr_put(&conn, &cache_key, &serialized);
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_tokens_and_skips_acronyms_and_digits() {
        let tokens = extract_english_tokens(
            "Using HTTP/2 and JSON APIs makes ephemeral abstractions remarkably resilient in 2026.",
        );
        assert!(tokens.iter().any(|t| t == "ephemeral"));
        assert!(tokens.iter().any(|t| t == "abstractions"));
        assert!(!tokens.iter().any(|t| t == "HTTP"));
        assert!(!tokens.iter().any(|t| t == "JSON"));
        assert!(!tokens.iter().any(|t| t == "2026"));
    }

    #[test]
    fn difficulty_respects_exam_tags_and_rank() {
        let cet4_word = vocab::DictEntry {
            lemma: "apple".into(),
            ipa: "".into(),
            meaning: "苹果".into(),
            tags: TAG_ZHONGKAO | TAG_CET4,
            tag_label: "中考".into(),
            rank: 1200,
        };
        let gre_word = vocab::DictEntry {
            lemma: "ephemeral".into(),
            ipa: "".into(),
            meaning: "短暂的".into(),
            tags: TAG_GRE,
            tag_label: "GRE".into(),
            rank: 14500,
        };
        assert!(!is_difficult_for_level(&cet4_word, "cet4"));
        assert!(is_difficult_for_level(&gre_word, "cet4"));
        assert!(is_difficult_for_level(&gre_word, "cet6"));
        assert!(is_difficult_for_level(&gre_word, "toefl_ielts"));
        assert!(!is_difficult_for_level(&gre_word, "gre"));
    }
}
