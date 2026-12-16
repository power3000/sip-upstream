/**
 * [INPUT]: depends on rusqlite (Connection, params), serde, serde_json, state::{SipState, TaskStatus}, rss_db::RssDb, subcast_core::db::get_episode_resolved
 * [OUTPUT]: exports ActivityHistoryRecord and CRUD/backfill/output-folder helpers (ensure_schema, list_history, upsert_record, record_backend_task, clear_completed, rescan_disk_artifacts, open_outputs_dir)
 * [POS]: Durable SQLite-backed background task & artifact history store in ext/sip-native, bridging live backend/client jobs with persistent cross-restart history and legacy generated-videos/generated-images discovery
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssDb;
use crate::state::{SipState, TaskStatus};
use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

const MAX_HISTORY_ROWS: usize = 200;
const KV_CLEARED_AT: &str = "activity_history_cleared_at";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActivityHistoryRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub message: String,
    pub status: String,
    #[serde(default)]
    pub target_key: Option<String>,
    #[serde(default)]
    pub open_label: Option<String>,
    #[serde(default)]
    pub artifact_path: Option<String>,
    #[serde(default)]
    pub reveal_label: Option<String>,
    pub updated_at: i64,
}

pub fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS activity_history (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            status TEXT NOT NULL,
            target_key TEXT,
            open_label TEXT,
            artifact_path TEXT,
            reveal_label TEXT,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_activity_history_updated
            ON activity_history(updated_at DESC);
        ",
    )?;
    Ok(())
}

pub fn upsert_in_db(db: &RssDb, record: &ActivityHistoryRecord) -> Result<()> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let id = record.id.trim();
    if id.is_empty() {
        return Err(anyhow!("activity_history id 不能为空"));
    }
    let status = match record.status.as_str() {
        "error" => "error",
        _ => "done",
    };
    let updated_at = if record.updated_at > 0 {
        record.updated_at
    } else {
        chrono::Utc::now().timestamp_millis()
    };
    conn.execute(
        "INSERT INTO activity_history(
            id, kind, title, message, status, target_key, open_label, artifact_path, reveal_label, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
            kind = excluded.kind,
            title = excluded.title,
            message = excluded.message,
            status = excluded.status,
            target_key = COALESCE(excluded.target_key, activity_history.target_key),
            open_label = COALESCE(excluded.open_label, activity_history.open_label),
            artifact_path = COALESCE(excluded.artifact_path, activity_history.artifact_path),
            reveal_label = COALESCE(excluded.reveal_label, activity_history.reveal_label),
            updated_at = excluded.updated_at",
        params![
            id,
            record.kind.trim(),
            record.title.trim(),
            record.message.trim(),
            status,
            clean_opt(record.target_key.as_deref()),
            clean_opt(record.open_label.as_deref()),
            clean_opt(record.artifact_path.as_deref()),
            clean_opt(record.reveal_label.as_deref()),
            updated_at,
        ],
    )?;
    conn.execute(
        "DELETE FROM activity_history
         WHERE id NOT IN (
             SELECT id FROM activity_history ORDER BY updated_at DESC LIMIT ?1
         )",
        params![MAX_HISTORY_ROWS as i64],
    )?;
    Ok(())
}

pub fn query_in_db(db: &RssDb, limit: usize) -> Result<Vec<ActivityHistoryRecord>> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let cap = limit.clamp(1, MAX_HISTORY_ROWS) as i64;
    let mut stmt = conn.prepare(
        "SELECT id, kind, title, message, status, target_key, open_label, artifact_path, reveal_label, updated_at
         FROM activity_history
         ORDER BY updated_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![cap], |r| {
        Ok(ActivityHistoryRecord {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            message: r.get(3)?,
            status: r.get(4)?,
            target_key: r.get(5)?,
            open_label: r.get(6)?,
            artifact_path: r.get(7)?,
            reveal_label: r.get(8)?,
            updated_at: r.get(9)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn clear_completed_in_db(db: &RssDb, now_ms: i64) -> Result<usize> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let deleted = conn.execute("DELETE FROM activity_history", [])?;
    db.set_kv(KV_CLEARED_AT, &now_ms.to_string())?;
    Ok(deleted)
}

pub fn sync_disk_artifacts_in_db(
    db: &RssDb,
    data_dir: &Path,
    include_cleared: bool,
) -> Result<usize> {
    let conn = db.conn();
    ensure_schema(conn)?;

    let cleared_at = if include_cleared {
        0_i64
    } else {
        db.get_kv(KV_CLEARED_AT)
            .and_then(|v| v.trim().parse::<i64>().ok())
            .unwrap_or(0)
    };

    let mut existing_paths: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn.prepare(
            "SELECT artifact_path FROM activity_history WHERE artifact_path IS NOT NULL AND artifact_path != ''",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows.flatten() {
            existing_paths.insert(row);
        }
    }

    let mut added = 0_usize;

    // 1. Scan generated-videos/*/video.mp4 (+ optional meta.json)
    let videos_root = data_dir.join("generated-videos");
    if let Ok(entries) = std::fs::read_dir(&videos_root) {
        for entry in entries.flatten() {
            let dir_path = entry.path();
            if !dir_path.is_dir() {
                continue;
            }
            let mp4_path = dir_path.join("video.mp4");
            if !mp4_path.is_file() {
                continue;
            }
            let mp4_str = mp4_path.to_string_lossy().into_owned();
            if existing_paths.contains(&mp4_str) {
                continue;
            }
            let mtime_ms = file_mtime_ms(&mp4_path);
            if !include_cleared && cleared_at > 0 && mtime_ms <= cleared_at {
                continue;
            }
            let dir_name = entry.file_name().to_string_lossy().into_owned();
            let (title, message) = read_video_meta(&dir_path, &dir_name);
            let rec = ActivityHistoryRecord {
                id: format!("video-disk:{dir_name}"),
                kind: "video".to_string(),
                title,
                message,
                status: "done".to_string(),
                target_key: None,
                open_label: None,
                artifact_path: Some(mp4_str.clone()),
                reveal_label: Some("打开文件夹".to_string()),
                updated_at: mtime_ms,
            };
            if upsert_in_db(db, &rec).is_ok() {
                existing_paths.insert(mp4_str);
                added += 1;
            }
        }
    }

    // 2. Scan generated-images/*.(png|jpg|jpeg|webp)
    let images_root = data_dir.join("generated-images");
    if let Ok(entries) = std::fs::read_dir(&images_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || !is_supported_image(&path) {
                continue;
            }
            let path_str = path.to_string_lossy().into_owned();
            if existing_paths.contains(&path_str) {
                continue;
            }
            let mtime_ms = file_mtime_ms(&path);
            if !include_cleared && cleared_at > 0 && mtime_ms <= cleared_at {
                continue;
            }
            let file_name = entry.file_name().to_string_lossy().into_owned();
            let stem = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_name.clone());
            let rec = ActivityHistoryRecord {
                id: format!("image-disk:{file_name}"),
                kind: "ai".to_string(),
                title: format!("AI 生图 · {stem}"),
                message: "本地已生成的图片文件".to_string(),
                status: "done".to_string(),
                target_key: None,
                open_label: None,
                artifact_path: Some(path_str.clone()),
                reveal_label: Some("打开文件夹".to_string()),
                updated_at: mtime_ms,
            };
            if upsert_in_db(db, &rec).is_ok() {
                existing_paths.insert(path_str);
                added += 1;
            }
        }
    }

    Ok(added)
}

pub fn record_backend_task(state: &SipState, task: &TaskStatus) {
    if !task.done {
        return;
    }
    let (title, target_key, open_label) = match task.kind.as_str() {
        "transcribe" => {
            let ep_id = task.id.strip_prefix("transcribe:").unwrap_or("").trim();
            let ep_title = lookup_episode_title(state, ep_id);
            let title = match ep_title {
                Some(t) => format!("音视频转写 · {t}"),
                None => "音视频转写".to_string(),
            };
            let key = (!ep_id.is_empty()).then(|| format!("media:{ep_id}"));
            (title, key, Some("前往查看".to_string()))
        }
        "translate" => {
            let ep_id = task.id.strip_prefix("translate:").unwrap_or("").trim();
            let ep_title = lookup_episode_title(state, ep_id);
            let title = match ep_title {
                Some(t) => format!("字幕双语翻译 · {t}"),
                None => "字幕双语翻译".to_string(),
            };
            let key = (!ep_id.is_empty()).then(|| format!("media:{ep_id}"));
            (title, key, Some("前往查看".to_string()))
        }
        "model" => ("离线模型下载".to_string(), None, None),
        _ => ("后台任务".to_string(), None, None),
    };
    let status = if task.error.is_some() { "error" } else { "done" }.to_string();
    let message = task
        .error
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if task.message.trim().is_empty() {
                "已完成".to_string()
            } else {
                task.message.clone()
            }
        });
    let rec = ActivityHistoryRecord {
        id: format!("backend:{}", task.id),
        kind: task.kind.clone(),
        title,
        message,
        status,
        target_key,
        open_label,
        artifact_path: None,
        reveal_label: None,
        updated_at: task.updated_at,
    };
    let db = state.rss_db.lock();
    let _ = upsert_in_db(&db, &rec);
}

pub fn list_history(state: &SipState, limit: usize) -> Result<Value> {
    let db = state.rss_db.lock();
    let _ = sync_disk_artifacts_in_db(&db, &state.data_dir, false);
    let items = query_in_db(&db, limit)?;
    let has_videos_dir = dir_has_files(&state.data_dir.join("generated-videos"));
    let has_images_dir = dir_has_files(&state.data_dir.join("generated-images"));
    Ok(json!({
        "items": items,
        "hasOutputFiles": has_videos_dir || has_images_dir,
    }))
}

pub fn rescan_disk_artifacts(state: &SipState, limit: usize) -> Result<Value> {
    let db = state.rss_db.lock();
    let added = sync_disk_artifacts_in_db(&db, &state.data_dir, true)?;
    let items = query_in_db(&db, limit)?;
    Ok(json!({
        "added": added,
        "items": items,
    }))
}

pub fn upsert_from_payload(state: &SipState, payload: &Value) -> Result<Value> {
    let rec: ActivityHistoryRecord =
        serde_json::from_value(payload.clone()).context("解析任务历史记录失败")?;
    let db = state.rss_db.lock();
    upsert_in_db(&db, &rec)?;
    Ok(json!({ "ok": true }))
}

pub fn clear_completed(state: &SipState) -> Result<Value> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let db = state.rss_db.lock();
    let deleted = clear_completed_in_db(&db, now_ms)?;
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub fn open_outputs_dir(state: &SipState, kind: Option<&str>) -> Result<Value> {
    let videos_dir = state.data_dir.join("generated-videos");
    let images_dir = state.data_dir.join("generated-images");
    let target: PathBuf = match kind {
        Some("video") | Some("videos") => {
            std::fs::create_dir_all(&videos_dir)?;
            videos_dir
        }
        Some("image") | Some("images") => {
            std::fs::create_dir_all(&images_dir)?;
            images_dir
        }
        _ => {
            let has_v = dir_has_files(&videos_dir);
            let has_i = dir_has_files(&images_dir);
            if has_v && !has_i {
                videos_dir
            } else if has_i && !has_v {
                images_dir
            } else {
                std::fs::create_dir_all(&state.data_dir)?;
                state.data_dir.clone()
            }
        }
    };
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .context("无法在 Finder 中打开产出目录")?;
    }
    Ok(json!({ "ok": true, "path": target.to_string_lossy() }))
}

fn clean_opt(s: Option<&str>) -> Option<String> {
    s.map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

fn lookup_episode_title(state: &SipState, ep_id: &str) -> Option<String> {
    if ep_id.is_empty() {
        return None;
    }
    let conn = state.subcast.db.lock();
    subcast_core::db::get_episode_resolved(&conn, ep_id)
        .ok()
        .flatten()
        .map(|ep| ep.title.trim().to_string())
        .filter(|t| !t.is_empty())
}

fn file_mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn is_supported_image(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp")
    )
}

fn dir_has_files(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .ok()
        .map(|mut it| it.next().is_some())
        .unwrap_or(false)
}

fn read_video_meta(dir_path: &Path, dir_name: &str) -> (String, String) {
    let meta_path = dir_path.join("meta.json");
    if let Ok(raw) = std::fs::read_to_string(&meta_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let title = v["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(dir_name);
            let archetype = v["archetype"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("AI 讲解");
            let dur = v["durationSec"].as_f64();
            let msg = match dur {
                Some(d) if d > 0.0 => format!("已完成（{archetype} · {d:.1}s）"),
                _ => format!("已完成（{archetype}）"),
            };
            return (format!("讲解视频 · {title}"), msg);
        }
    }
    (
        format!("讲解视频 · {dir_name}"),
        "本地已生成的讲解视频".to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sip-activity-history-test-{}-{}",
            name,
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn persists_upserts_and_orders_history() {
        let dir = temp_dir("upsert");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        upsert_in_db(
            &db,
            &ActivityHistoryRecord {
                id: "job-1".into(),
                kind: "ai".into(),
                title: "AI 生图 · 第一张".into(),
                message: "16:9 图解已生成".into(),
                status: "done".into(),
                target_key: Some("article:a1".into()),
                open_label: Some("查看原对话".into()),
                artifact_path: Some("/tmp/a.png".into()),
                reveal_label: Some("打开文件夹".into()),
                updated_at: 1000,
            },
        )
        .unwrap();
        upsert_in_db(
            &db,
            &ActivityHistoryRecord {
                id: "job-2".into(),
                kind: "transcribe".into(),
                title: "音视频转写 · Ep 1".into(),
                message: "转写完成".into(),
                status: "done".into(),
                target_key: Some("media:ep1".into()),
                open_label: Some("前往查看".into()),
                artifact_path: None,
                reveal_label: None,
                updated_at: 2000,
            },
        )
        .unwrap();

        let rows = query_in_db(&db, 50).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "job-2");
        assert_eq!(rows[1].id, "job-1");
        assert_eq!(rows[1].artifact_path.as_deref(), Some("/tmp/a.png"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backfills_legacy_disk_artifacts_and_respects_clear_watermark() {
        let dir = temp_dir("backfill");
        let db = RssDb::open(&dir.join("rss.sqlite")).unwrap();

        let vid_dir = dir.join("generated-videos").join("v-abc");
        std::fs::create_dir_all(&vid_dir).unwrap();
        let mp4 = vid_dir.join("video.mp4");
        std::fs::write(&mp4, b"fake-mp4").unwrap();
        std::fs::write(
            vid_dir.join("meta.json"),
            r#"{"title":"深度解读","archetype":"概念拆解","durationSec":32.5}"#,
        )
        .unwrap();

        let img_dir = dir.join("generated-images");
        std::fs::create_dir_all(&img_dir).unwrap();
        let png = img_dir.join("chart-01.png");
        std::fs::write(&png, b"fake-png").unwrap();

        let added = sync_disk_artifacts_in_db(&db, &dir, false).unwrap();
        assert_eq!(added, 2);

        // Second sync does not duplicate existing paths
        let added_again = sync_disk_artifacts_in_db(&db, &dir, false).unwrap();
        assert_eq!(added_again, 0);

        let rows = query_in_db(&db, 50).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().any(|r| r.title == "讲解视频 · 深度解读" && r.message.contains("32.5s")));
        assert!(rows.iter().any(|r| r.title == "AI 生图 · chart-01"));

        // Clearing sets watermark so old files do not immediately reappear
        let future_ms = chrono::Utc::now().timestamp_millis() + 60_000;
        clear_completed_in_db(&db, future_ms).unwrap();
        assert_eq!(sync_disk_artifacts_in_db(&db, &dir, false).unwrap(), 0);
        assert_eq!(query_in_db(&db, 50).unwrap().len(), 0);

        // Manual rescan restores them
        assert_eq!(sync_disk_artifacts_in_db(&db, &dir, true).unwrap(), 2);
        assert_eq!(query_in_db(&db, 50).unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
