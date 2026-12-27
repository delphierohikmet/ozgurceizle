//! Offline HLS / MP4 downloader and live IPTV HLS recorder.
//!
//! - Offline downloads are stored in `<app_data_dir>/downloads/`. HLS is
//!   downloaded with the chosen quality, audio renditions (dubs) and
//!   subtitles (see `hlsdl`), then remuxed into one `.mp4` (`remux`); if the
//!   video is not H.264 the `.ts` is kept. Progressive MP4 is downloaded with
//!   resume on dropped connections. Subtitles are saved as `.vtt` alongside.
//! - User IPTV live recordings are stored in `<app_data_dir>/recordings/` as
//!   `.ts` files, polling the live HLS playlist until stopped or `duration_sec`
//!   elapses.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::header::{CONTENT_TYPE, ORIGIN, REFERER};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Mutex, Notify, Semaphore};
use url::Url;

use crate::net;
use crate::sites::SendSite;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const INDEX_FILE: &str = "index.json";
/// How long a new download waits for the cancelled one it replaces.
const REPLACE_WAIT: Duration = Duration::from_secs(30);
/// Reconnects in a row without real progress before an MP4 download gives up.
const MAX_RESUMES: u32 = 6;
/// This much new data counts as progress.
const RESUME_PROGRESS: u64 = 4 * 1024 * 1024;
/// A recording ends when the channel sends nothing new for this long.
const RECORDING_SILENCE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadKind {
    Offline,
    Recording,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    /// TS → MP4 dönüştürülüyor.
    Converting,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub id: String,
    pub title: String,
    pub kind: DownloadKind,
    pub status: DownloadStatus,
    pub file_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_path: Option<String>,
    pub bytes_downloaded: u64,
    pub total_segments: u32,
    pub completed_segments: u32,
    pub progress: f32,
    pub delete_after_watch: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
    /// Every saved subtitle (the first one is also in `subtitle_path`).
    #[serde(default)]
    pub subtitles: Vec<SavedSubtitle>,
    /// Audio tracks inside the file, in order ("Orijinal", "Türkçe Dublaj" …).
    #[serde(default)]
    pub audio_labels: Vec<String>,
    /// Chosen quality ("1080p").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<String>,
    /// Non-fatal remark, e.g. "MP4'e çevrilemedi, .ts olarak kaydedildi".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Current download speed (bytes/s), while downloading.
    #[serde(default)]
    pub speed_bps: u64,
    /// Estimated seconds left, while downloading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eta_sec: Option<u64>,
    /// Yarım kalırsa aynı indirmeyi yeniden başlatmak için (yalnız çevrimdışı indirmeler).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<DownloadRequest>,
}

/// İndirmeyi yeniden başlatmak için gereken her şey (uygulama kapanınca "Devam et").
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub url: String,
    pub referer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub subtitle_url: Option<String>,
    #[serde(default)]
    pub max_mb: Option<u64>,
    #[serde(default)]
    pub choice: crate::hlsdl::DownloadChoice,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSubtitle {
    pub path: String,
    pub label: String,
    pub language: String,
}

/// Stops a running download or recording, and tells when its task is done.
struct CancelToken {
    cancelled: AtomicBool,
    notify: Notify,
    /// Never has a permit; closed when the task has let go of its files.
    running: Semaphore,
}

impl CancelToken {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            notify: Notify::new(),
            running: Semaphore::new(0),
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Resolves once the token is cancelled.
    async fn cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            // Registered before the check, so a cancel in between is not missed.
            notified.as_mut().enable();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }

    fn mark_done(&self) {
        self.running.close();
    }

    async fn done(&self) {
        let _ = self.running.acquire().await;
    }
}

#[derive(Clone, Default)]
pub struct DownloadManager {
    items: Arc<Mutex<HashMap<String, DownloadItem>>>,
    tokens: Arc<Mutex<HashMap<String, Arc<CancelToken>>>>,
    loaded: Arc<Mutex<bool>>,
    /// One writer of the index file at a time.
    index_write: Arc<Mutex<()>>,
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Keeps only safe filename characters so user-supplied IDs cannot escape directories.
pub fn sanitize_id(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        format!("item_{}", now_unix())
    } else {
        trimmed.to_string()
    }
}

/// Removes everything a download left in `dir`: `<safe_id>.mp4`, parts, subtitles.
/// A safe id has no dot in it, so no other download's files match.
async fn remove_files_of(dir: &Path, safe_id: &str) {
    let prefix = format!("{safe_id}.");
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

/// Download speed over the last ~8 s: data lands in bursts of several MB, so
/// a per-tick rate swings between a few bytes and several MB/s.
#[derive(Default)]
struct SpeedMeter {
    samples: VecDeque<(Instant, u64)>,
}

impl SpeedMeter {
    /// Bytes per second, given the total so far.
    fn add(&mut self, now: Instant, bytes: u64) -> f64 {
        self.samples.push_back((now, bytes));
        while self.samples.len() > 2
            && now.duration_since(self.samples[0].0) > Duration::from_secs(8)
        {
            self.samples.pop_front();
        }
        let (t0, b0) = self.samples[0];
        let dt = now.duration_since(t0).as_secs_f64();
        if dt > 0.0 {
            bytes.saturating_sub(b0) as f64 / dt
        } else {
            0.0
        }
    }
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

fn with_referer(req: reqwest::RequestBuilder, referer: &str) -> reqwest::RequestBuilder {
    let req = net::apply_user_agent(req);
    if referer.trim().is_empty() {
        return req;
    }
    let mut req = req.header(REFERER, referer);
    if let Ok(r) = Url::parse(referer) {
        let origin = r.origin().ascii_serialization();
        if origin != "null" {
            req = req.header(ORIGIN, origin);
        }
    }
    req
}

/// Parses a master HLS playlist and picks the highest-bandwidth variant URL.
pub fn pick_best_hls_variant(playlist: &str, base_url: &Url) -> Option<Url> {
    let mut best: Option<(u64, Url)> = None;
    let mut pending_bw: Option<u64> = None;

    for raw in playlist.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = rest
                .split(',')
                .find_map(|part| {
                    let p = part.trim();
                    p.strip_prefix("BANDWIDTH=")
                        .and_then(|v| v.trim_matches('"').parse::<u64>().ok())
                })
                .unwrap_or(0);
            pending_bw = Some(bw);
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Some(bw) = pending_bw.take() {
            if let Ok(resolved) = base_url.join(line) {
                if best.as_ref().map(|(b, _)| bw > *b).unwrap_or(true) {
                    best = Some((bw, resolved));
                }
            }
        }
    }
    best.map(|(_, u)| u)
}

fn parse_target_duration(playlist: &str) -> u64 {
    for line in playlist.lines() {
        if let Some(rest) = line.trim().strip_prefix("#EXT-X-TARGETDURATION:") {
            if let Ok(v) = rest.trim().parse::<u64>() {
                return v.clamp(2, 12);
            }
        }
    }
    4
}

/// Converts SRT subtitles to WebVTT if not already WebVTT.
pub fn srt_to_vtt(raw: &str) -> String {
    let trimmed = raw.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("WEBVTT") {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len() + 16);
    out.push_str("WEBVTT\n\n");
    for line in trimmed.replace("\r\n", "\n").lines() {
        if line.contains("-->") {
            out.push_str(&line.replace(',', "."));
        } else {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

async fn fetch_text(url: &Url, referer: &str) -> Result<(Url, String), String> {
    let resp = with_referer(net::client().get(url.clone()), referer)
        .timeout(DOWNLOAD_TIMEOUT)
        .send_site()
        .await
        .map_err(|e| format!("istek başarısız: {}", net::error_text(e)))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let text = resp.text().await.map_err(net::error_text)?;
    Ok((final_url, text))
}

async fn resolve_media_playlist(start_url: &Url, referer: &str) -> Result<(Url, String), String> {
    let (mut final_url, mut body) = fetch_text(start_url, referer).await?;
    for _ in 0..3 {
        if !body.contains("#EXT-X-STREAM-INF") {
            break;
        }
        let next = pick_best_hls_variant(&body, &final_url)
            .ok_or_else(|| "HLS varyantı bulunamadı".to_string())?;
        let (u2, b2) = fetch_text(&next, referer).await?;
        final_url = u2;
        body = b2;
    }
    if !body
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        return Err("geçerli bir HLS listesi değil".into());
    }
    Ok((final_url, body))
}

impl DownloadManager {
    async fn ensure_loaded(&self, base_dir: &Path) {
        // Held while reading: a second caller must not write the index before
        // the saved list is in memory.
        let mut loaded = self.loaded.lock().await;
        if std::mem::replace(&mut *loaded, true) {
            return;
        }
        let index_path = base_dir.join("downloads").join(INDEX_FILE);
        let Ok(raw) = tokio::fs::read_to_string(&index_path).await else {
            return;
        };
        let Ok(saved) = serde_json::from_str::<Vec<DownloadItem>>(&raw) else {
            // Kept for a look; the next save would write over it.
            let _ = tokio::fs::rename(&index_path, index_path.with_extension("bad.json")).await;
            return;
        };
        let mut map = self.items.lock().await;
        for mut item in saved {
            // Still running when the app was closed or crashed.
            if matches!(
                item.status,
                DownloadStatus::Downloading | DownloadStatus::Queued | DownloadStatus::Converting
            ) {
                item.speed_bps = 0;
                item.eta_sec = None;
                let saved_bytes = std::fs::metadata(&item.file_path).map_or(0, |m| m.len());
                if item.kind == DownloadKind::Recording && saved_bytes > 0 {
                    // What was recorded until then plays.
                    item.status = DownloadStatus::Completed;
                    item.progress = 100.0;
                    item.bytes_downloaded = saved_bytes;
                    item.note = Some("Uygulama kapanınca kayıt durdu.".into());
                } else {
                    item.status = DownloadStatus::Failed;
                    item.error = Some("Önceki oturumda yarım kaldı".into());
                }
            }
            map.entry(item.id.clone()).or_insert(item);
        }
    }

    async fn persist(&self, base_dir: &Path) {
        let _writing = self.index_write.lock().await;
        let dir = base_dir.join("downloads");
        let _ = tokio::fs::create_dir_all(&dir).await;
        let list: Vec<DownloadItem> = {
            let map = self.items.lock().await;
            map.values().cloned().collect()
        };
        if let Ok(json) = serde_json::to_string_pretty(&list) {
            // Written aside and moved into place, so a crash cannot leave half a list.
            let tmp = dir.join("index.json.tmp");
            if tokio::fs::write(&tmp, json).await.is_ok() {
                let _ = tokio::fs::rename(&tmp, dir.join(INDEX_FILE)).await;
            }
        }
    }

    /// Süren indirmeler: (adet, ortalama yüzde). Menü çubuğu göstergesi için.
    pub async fn active_summary(&self) -> (usize, f32) {
        let map = self.items.lock().await;
        let active: Vec<f32> = map
            .values()
            .filter(|i| {
                matches!(
                    i.status,
                    DownloadStatus::Queued
                        | DownloadStatus::Downloading
                        | DownloadStatus::Converting
                )
            })
            .map(|i| i.progress.clamp(0.0, 100.0))
            .collect();
        let avg = if active.is_empty() {
            0.0
        } else {
            active.iter().sum::<f32>() / active.len() as f32
        };
        (active.len(), avg)
    }

    pub async fn list(&self, base_dir: Option<PathBuf>) -> Vec<DownloadItem> {
        if let Some(dir) = base_dir.as_deref() {
            self.ensure_loaded(dir).await;
        }
        let map = self.items.lock().await;
        let mut out: Vec<DownloadItem> = map.values().cloned().collect();
        out.sort_by_key(|a| std::cmp::Reverse(a.created_at));
        out
    }

    /// Yarım kalan / iptal edilen / başarısız indirmeyi aynı ayarlarla baştan başlatır.
    pub async fn retry(&self, base_dir: PathBuf, id: &str) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let (title, delete_after_watch, req) = {
            let map = self.items.lock().await;
            let item = map.get(id).ok_or("indirme bulunamadı")?;
            if !matches!(
                item.status,
                DownloadStatus::Failed | DownloadStatus::Cancelled
            ) {
                return Err("bu indirme zaten sürüyor ya da tamamlandı".into());
            }
            let req = item
                .request
                .clone()
                .ok_or("bu indirme eski bir sürümle başlatılmış; oynatıcıdan yeniden indirin")?;
            (item.title.clone(), item.delete_after_watch, req)
        };
        self.start_download(
            base_dir,
            id.to_string(),
            title,
            req.url,
            req.referer,
            req.user_agent,
            req.subtitle_url,
            req.max_mb,
            delete_after_watch,
            req.choice,
        )
        .await
    }

    /// Makes a token for `id`. A task already running under that id is
    /// cancelled first and waited for: it would delete the files of the new
    /// one and overwrite its state.
    async fn take_over(&self, id: &str) -> Result<Arc<CancelToken>, String> {
        let deadline = tokio::time::Instant::now() + REPLACE_WAIT;
        loop {
            let running = {
                let mut tokens = self.tokens.lock().await;
                match tokens.get(id) {
                    Some(t) => Arc::clone(t),
                    None => {
                        let token = Arc::new(CancelToken::new());
                        tokens.insert(id.to_string(), Arc::clone(&token));
                        return Ok(token);
                    }
                }
            };
            running.cancel();
            tokio::time::timeout_at(deadline, running.done())
                .await
                .map_err(|_| "önceki indirme henüz kapanmadı, birazdan yeniden dene")?;
        }
    }

    /// Last step of a task: from here on `id` can be started again.
    async fn release(&self, id: &str, token: &CancelToken) {
        self.tokens.lock().await.remove(id);
        token.mark_done();
    }

    pub async fn cancel(&self, id: &str) -> bool {
        let token = self.tokens.lock().await.get(id).cloned();
        if let Some(tok) = token {
            tok.cancel();
            if let Some(item) = self.items.lock().await.get_mut(id) {
                if matches!(
                    item.status,
                    DownloadStatus::Queued | DownloadStatus::Downloading
                ) {
                    item.status = DownloadStatus::Cancelled;
                }
            }
            true
        } else {
            false
        }
    }

    pub async fn stop_recording(&self, id: &str) -> bool {
        let token = self.tokens.lock().await.get(id).cloned();
        if let Some(tok) = token {
            tok.cancel();
            true
        } else {
            false
        }
    }

    pub async fn delete(&self, base_dir: Option<PathBuf>, id: &str) -> bool {
        if let Some(dir) = base_dir.as_deref() {
            self.ensure_loaded(dir).await;
        }
        // A running task notices that its item is gone and removes its files itself.
        self.cancel(id).await;
        let removed = self.items.lock().await.remove(id);
        if let Some(item) = removed {
            if !item.file_path.is_empty() {
                let _ = tokio::fs::remove_file(&item.file_path).await;
            }
            if let Some(sub) = item.subtitle_path {
                let _ = tokio::fs::remove_file(sub).await;
            }
            for sub in item.subtitles {
                let _ = tokio::fs::remove_file(sub.path).await;
            }
            if let Some(dir) = base_dir.as_deref() {
                self.persist(dir).await;
            }
            true
        } else {
            false
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_download(
        &self,
        base_dir: PathBuf,
        id: String,
        title: String,
        url: String,
        referer: String,
        user_agent: Option<String>,
        subtitle_url: Option<String>,
        max_mb: Option<u64>,
        delete_after_watch: bool,
        choice: crate::hlsdl::DownloadChoice,
    ) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let parsed_url = Url::parse(url.trim()).map_err(|_| "geçersiz akış adresi".to_string())?;
        let dl_dir = base_dir.join("downloads");
        tokio::fs::create_dir_all(&dl_dir)
            .await
            .map_err(|e| format!("indirme klasörü oluşturulamadı: {e}"))?;

        let safe = sanitize_id(&id);
        let is_hls_hint = parsed_url.path().to_ascii_lowercase().ends_with(".m3u8")
            || parsed_url.path().to_ascii_lowercase().ends_with(".m3u");
        let ext = if is_hls_hint { "ts" } else { "mp4" };
        let file_path = dl_dir.join(format!("{safe}.{ext}"));

        let token = self.take_over(&id).await?;

        let item = DownloadItem {
            id: id.clone(),
            title: title.clone(),
            kind: DownloadKind::Offline,
            status: DownloadStatus::Queued,
            file_path: file_path.display().to_string(),
            subtitle_path: None,
            bytes_downloaded: 0,
            total_segments: 0,
            completed_segments: 0,
            progress: 0.0,
            delete_after_watch,
            error: None,
            created_at: now_unix(),
            subtitles: Vec::new(),
            audio_labels: Vec::new(),
            quality: None,
            note: None,
            speed_bps: 0,
            eta_sec: None,
            request: Some(DownloadRequest {
                url: url.clone(),
                referer: referer.clone(),
                user_agent: user_agent.clone(),
                subtitle_url: subtitle_url.clone(),
                max_mb,
                choice: choice.clone(),
            }),
        };

        self.items.lock().await.insert(id.clone(), item.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        let cap_bytes = max_mb
            .filter(|&m| m > 0)
            .map(|m| m.saturating_mul(1024 * 1024));
        tokio::spawn(async move {
            let work = run_offline_download(
                &mgr,
                &base_dir,
                &dl_dir,
                &id,
                &safe,
                parsed_url,
                &referer,
                subtitle_url.as_deref(),
                cap_bytes,
                &token,
                &choice,
            );
            let res = net::with_user_agent(user_agent, work).await;

            let is_kept = {
                let mut map = mgr.items.lock().await;
                match map.get_mut(&id) {
                    None => false,
                    Some(entry) => {
                        entry.speed_bps = 0;
                        entry.eta_sec = None;
                        if token.is_cancelled() {
                            entry.status = DownloadStatus::Cancelled;
                        } else if let Err(err) = res {
                            entry.status = DownloadStatus::Failed;
                            entry.error = Some(err);
                        } else {
                            entry.status = DownloadStatus::Completed;
                            entry.progress = 100.0;
                        }
                        let is_complete = entry.status == DownloadStatus::Completed;
                        if !is_complete {
                            entry.subtitle_path = None;
                            entry.subtitles.clear();
                        }
                        is_complete
                    }
                }
            };
            if !is_kept {
                remove_files_of(&dl_dir, &safe).await;
            }
            mgr.persist(&base_dir).await;
            mgr.release(&id, &token).await;
        });

        Ok(item)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_recording(
        &self,
        base_dir: PathBuf,
        id: String,
        title: String,
        url: String,
        referer: String,
        user_agent: Option<String>,
        duration_sec: Option<u64>,
    ) -> Result<DownloadItem, String> {
        self.ensure_loaded(&base_dir).await;
        let parsed_url = Url::parse(url.trim()).map_err(|_| "geçersiz yayın adresi".to_string())?;
        let rec_dir = base_dir.join("recordings");
        tokio::fs::create_dir_all(&rec_dir)
            .await
            .map_err(|e| format!("kayıt klasörü oluşturulamadı: {e}"))?;

        let safe = sanitize_id(&id);
        let file_path = rec_dir.join(format!("{safe}.ts"));

        let token = self.take_over(&id).await?;

        let item = DownloadItem {
            id: id.clone(),
            title,
            kind: DownloadKind::Recording,
            status: DownloadStatus::Downloading,
            file_path: file_path.display().to_string(),
            subtitle_path: None,
            bytes_downloaded: 0,
            total_segments: 0,
            completed_segments: 0,
            progress: 0.0,
            delete_after_watch: false,
            error: None,
            created_at: now_unix(),
            subtitles: Vec::new(),
            audio_labels: Vec::new(),
            quality: None,
            note: None,
            speed_bps: 0,
            eta_sec: None,
            request: None,
        };

        self.items.lock().await.insert(id.clone(), item.clone());
        self.persist(&base_dir).await;

        let mgr = self.clone();
        tokio::spawn(async move {
            let work = run_iptv_recording(
                &mgr,
                &id,
                parsed_url,
                &referer,
                &file_path,
                duration_sec.filter(|&d| d > 0),
                &token,
            );
            let res = net::with_user_agent(user_agent, work).await;

            {
                let mut map = mgr.items.lock().await;
                if !map.contains_key(&id) {
                    let _ = tokio::fs::remove_file(&file_path).await;
                }
                if let Some(entry) = map.get_mut(&id) {
                    match res {
                        Ok(bytes) => {
                            if bytes > 0 {
                                entry.status = DownloadStatus::Completed;
                                entry.progress = 100.0;
                            } else {
                                entry.status = DownloadStatus::Cancelled;
                            }
                        }
                        Err(err) => {
                            if entry.bytes_downloaded > 0 && token.is_cancelled() {
                                entry.status = DownloadStatus::Completed;
                                entry.progress = 100.0;
                            } else {
                                entry.status = DownloadStatus::Failed;
                                entry.error = Some(err);
                            }
                        }
                    }
                }
            }
            mgr.persist(&base_dir).await;
            mgr.release(&id, &token).await;
        });

        Ok(item)
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_offline_download(
    mgr: &DownloadManager,
    _base_dir: &Path,
    dl_dir: &Path,
    id: &str,
    safe_id: &str,
    start_url: Url,
    referer: &str,
    subtitle_url: Option<&str>,
    cap_bytes: Option<u64>,
    token: &Arc<CancelToken>,
    choice: &crate::hlsdl::DownloadChoice,
) -> Result<(), String> {
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.status = DownloadStatus::Downloading;
    }

    let existing_bytes = dir_size_bytes(dl_dir);
    if let Some(cap) = cap_bytes {
        if existing_bytes >= cap {
            return Err("Depolama sınırı dolu".into());
        }
    }

    // Subtitles first (small): every chosen one, or the stream's default.
    let mut subs: Vec<crate::hlsdl::TrackChoice> = choice.subtitles.clone();
    if subs.is_empty() {
        if let Some(raw) = subtitle_url.map(str::trim).filter(|s| !s.is_empty()) {
            subs.push(crate::hlsdl::TrackChoice {
                url: raw.to_string(),
                name: "Altyazı".into(),
                language: String::new(),
            });
        }
    }
    let mut saved = Vec::new();
    for (i, sub) in subs.iter().enumerate() {
        let Ok(sub_url) = Url::parse(sub.url.trim()) else {
            continue;
        };
        let sub_path = dl_dir.join(format!("{safe_id}.sub{i}.vtt"));
        if crate::hlsdl::fetch_subtitle(&sub_url, referer, &sub_path, &token.cancelled)
            .await
            .is_ok()
        {
            saved.push(SavedSubtitle {
                path: sub_path.display().to_string(),
                label: if sub.name.trim().is_empty() {
                    format!("Altyazı {}", i + 1)
                } else {
                    sub.name.clone()
                },
                language: sub.language.clone(),
            });
        }
    }
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.subtitle_path = saved.first().map(|s| s.path.clone());
        entry.subtitles = saved;
    }

    // Probe initial response to distinguish HLS playlist from direct MP4.
    // Whole film body: stream_client limits silence only, not total time.
    let mut resp = with_referer(net::stream_client().get(start_url.clone()), referer)
        .send_site()
        .await
        .map_err(|e| format!("akış açılamadı: {}", net::error_text(e)))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let ct = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let first_chunk = resp
        .chunk()
        .await
        .map_err(|e| format!("veri okunamadı: {}", net::error_text(e)))?
        .unwrap_or_default();

    let looks_hls = ct.contains("mpegurl")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || String::from_utf8_lossy(&first_chunk)
            .trim_start_matches('\u{feff}')
            .trim_start()
            .starts_with("#EXTM3U");

    if looks_hls {
        drop(resp);
        let remaining = cap_bytes.map(|cap| cap.saturating_sub(existing_bytes));
        return run_hls_download(
            mgr, dl_dir, id, safe_id, &final_url, referer, remaining, token, choice,
        )
        .await;
    } else {
        run_mp4_download(
            mgr,
            dl_dir,
            id,
            safe_id,
            &start_url,
            referer,
            cap_bytes.map(|cap| cap.saturating_sub(existing_bytes)),
            token,
            resp,
            first_chunk,
        )
        .await
    }
}

/// One file (MP4), resumed where it stopped when the connection drops.
#[allow(clippy::too_many_arguments)]
async fn run_mp4_download(
    mgr: &DownloadManager,
    dl_dir: &Path,
    id: &str,
    safe_id: &str,
    url: &Url,
    referer: &str,
    max_bytes: Option<u64>,
    token: &CancelToken,
    mut resp: reqwest::Response,
    first_chunk: bytes::Bytes,
) -> Result<(), String> {
    let out_path = dl_dir.join(format!("{safe_id}.mp4"));
    let create = || async {
        tokio::fs::File::create(&out_path)
            .await
            .map_err(|e| format!("dosya oluşturulamadı: {e}"))
    };
    let mut file = create().await?;
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.file_path = out_path.display().to_string();
        entry.total_segments = 1;
    }
    let mut total = resp.content_length().filter(|&n| n > 0);
    let mut meter = SpeedMeter::default();
    let mut metered_at = Instant::now();
    meter.add(metered_at, 0);
    let mut written: u64 = 0;
    let mut resumes = 0u32;
    let mut resumed_at = 0u64;
    let mut next = Some(first_chunk).filter(|c| !c.is_empty());
    loop {
        let read = match next.take() {
            Some(chunk) => Ok(Some(chunk)),
            None => tokio::select! {
                read = resp.chunk() => read.map_err(net::error_text),
                _ = token.cancelled() => return Ok(()),
            },
        };
        let problem = match read {
            Ok(Some(chunk)) => {
                written += chunk.len() as u64;
                if max_bytes.is_some_and(|max| written > max) {
                    drop(file);
                    let _ = tokio::fs::remove_file(&out_path).await;
                    return Err("Depolama sınırı aşıldı".into());
                }
                file.write_all(&chunk)
                    .await
                    .map_err(|e| format!("diske yazılamadı: {e}"))?;
                let now = Instant::now();
                if now.duration_since(metered_at) >= Duration::from_millis(500) {
                    metered_at = now;
                    let speed = meter.add(now, written);
                    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                        entry.bytes_downloaded = written;
                        entry.speed_bps = speed as u64;
                        if let Some(total) = total {
                            entry.progress =
                                (written as f64 / total as f64 * 100.0).min(99.9) as f32;
                            entry.eta_sec = (speed > 1.0)
                                .then(|| (total.saturating_sub(written) as f64 / speed) as u64);
                        }
                    }
                }
                continue;
            }
            Ok(None) if total.is_none_or(|t| written >= t) => break,
            // The end came before the size the server gave.
            Ok(None) => "bağlantı erken kapandı".to_string(),
            Err(e) => e,
        };
        if written >= resumed_at + RESUME_PROGRESS {
            resumes = 0;
        }
        resumed_at = written;
        // Go on from the byte it stopped at.
        resp = loop {
            resumes += 1;
            if resumes > MAX_RESUMES {
                return Err(format!("indirme kesildi: {problem}"));
            }
            let request = with_referer(net::stream_client().get(url.clone()), referer)
                .header(reqwest::header::RANGE, format!("bytes={written}-"));
            let answer = tokio::select! {
                answer = async {
                    tokio::time::sleep(Duration::from_millis(800 * u64::from(resumes))).await;
                    request.send_site().await
                } => answer,
                _ = token.cancelled() => return Ok(()),
            };
            match answer {
                Ok(r) if r.status() == reqwest::StatusCode::PARTIAL_CONTENT => break r,
                Ok(r) if r.status().is_success() => {
                    // No Range support: write it again from the start.
                    file = create().await?;
                    written = 0;
                    resumed_at = 0;
                    total = r.content_length().filter(|&n| n > 0);
                    break r;
                }
                _ => {}
            }
        };
    }
    file.flush()
        .await
        .map_err(|e| format!("dosya kapatılamadı: {e}"))?;
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.completed_segments = 1;
        entry.bytes_downloaded = written;
    }
    Ok(())
}

async fn run_iptv_recording(
    mgr: &DownloadManager,
    id: &str,
    start_url: Url,
    referer: &str,
    out_path: &Path,
    duration_sec: Option<u64>,
    token: &CancelToken,
) -> Result<u64, String> {
    use crate::hlsdl;
    let (media_url, mut text) = resolve_media_playlist(&start_url, referer).await?;
    let mut file = tokio::fs::File::create(out_path)
        .await
        .map_err(|e| format!("kayıt dosyası oluşturulamadı: {e}"))?;

    let started = Instant::now();
    let is_over = || {
        token.is_cancelled()
            || duration_sec.is_some_and(|s| started.elapsed() >= Duration::from_secs(s))
    };
    // Segments already taken, by address and place in the file.
    let mut seen: VecDeque<(Url, Option<hlsdl::ByteRange>)> = VecDeque::new();
    let mut keys = hlsdl::Keys::new();
    let mut written: u64 = 0;
    let mut seg_count: u32 = 0;
    let mut last_new = Instant::now();

    'recording: loop {
        let playlist = hlsdl::parse_media_playlist(&text, &media_url);
        if playlist.unsupported_key {
            return Err("bu yayın DRM / SAMPLE-AES ile korunuyor, kaydedilemez".into());
        }
        if written == 0 {
            if let Some(init) = hlsdl::fetch_init(&playlist, referer, &token.cancelled).await? {
                file.write_all(&init)
                    .await
                    .map_err(|e| format!("kayıt yazılamadı: {e}"))?;
            }
        }
        for seg in &playlist.segments {
            if is_over() {
                break 'recording;
            }
            let key = (seg.url.clone(), seg.range);
            if seen.contains(&key) {
                continue;
            }
            seen.push_back(key);
            if seen.len() > 256 {
                seen.pop_front();
            }
            let data = tokio::select! {
                data = hlsdl::fetch_segment(seg, &mut keys, referer, &token.cancelled) => data,
                _ = token.cancelled() => break 'recording,
            };
            // One lost segment is a short jump; the recording goes on.
            let Ok(data) = data else { continue };
            file.write_all(&data)
                .await
                .map_err(|e| format!("kayıt yazılamadı: {e}"))?;
            last_new = Instant::now();
            written += data.len() as u64;
            seg_count = seg_count.saturating_add(1);
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.bytes_downloaded = written;
                entry.completed_segments = seg_count;
                if let Some(total) = duration_sec {
                    let part = started.elapsed().as_secs_f32() / total as f32;
                    entry.progress = (part * 100.0).min(99.9);
                }
            }
        }

        if text.contains("#EXT-X-ENDLIST") || is_over() {
            break;
        }
        if last_new.elapsed() > RECORDING_SILENCE {
            if written == 0 {
                return Err("yayından görüntü gelmedi".into());
            }
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.note = Some("Yayın kesildiği için kayıt durdu.".into());
            }
            break;
        }

        let mut wait = Duration::from_secs((parse_target_duration(&text) / 2).clamp(1, 5));
        if let Some(s) = duration_sec {
            wait = wait.min(Duration::from_secs(s).saturating_sub(started.elapsed()));
        }
        tokio::select! {
            _ = token.cancelled() => break,
            _ = tokio::time::sleep(wait) => {}
        }
        if let Ok((_, next)) = fetch_text(&media_url, referer).await {
            text = next;
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("kayıt yazılamadı: {e}"))?;
    Ok(written)
}

/// HLS: chosen quality + audio renditions → `.ts` parts → `.mp4` (remux).
#[allow(clippy::too_many_arguments)]
async fn run_hls_download(
    mgr: &DownloadManager,
    dl_dir: &Path,
    id: &str,
    safe_id: &str,
    url: &Url,
    referer: &str,
    max_bytes: Option<u64>,
    token: &Arc<CancelToken>,
    choice: &crate::hlsdl::DownloadChoice,
) -> Result<(), String> {
    use crate::hlsdl;
    let cancelled = &token.cancelled;
    let (_, main) =
        hlsdl::resolve_media(url, referer, choice.variant_url.as_deref(), cancelled).await?;
    if main.segments.is_empty() {
        return Err("HLS listesinde parça bulunamadı".into());
    }
    let quality = choice.quality.clone();

    // Audio renditions (dubs), each as its own media playlist.
    let mut audio_lists = Vec::new();
    for track in &choice.audio {
        let Ok(u) = Url::parse(track.url.trim()) else {
            continue;
        };
        let (_, pl) = hlsdl::resolve_media(&u, referer, None, cancelled).await?;
        if !pl.segments.is_empty() {
            audio_lists.push((track.clone(), pl));
        }
    }
    let fmp4 = main.is_fmp4();
    let total = main.segments.len()
        + audio_lists
            .iter()
            .map(|(_, pl)| pl.segments.len())
            .sum::<usize>();
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.total_segments = total as u32;
        entry.quality = quality;
    }

    // Progress reporter.
    let progress = Arc::new(hlsdl::Progress::default());
    let finished = Arc::new(AtomicBool::new(false));
    {
        let (mgr, id, progress, finished) = (
            mgr.clone(),
            id.to_string(),
            Arc::clone(&progress),
            Arc::clone(&finished),
        );
        tokio::spawn(async move {
            let mut meter = SpeedMeter::default();
            while !finished.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if finished.load(Ordering::Relaxed) {
                    break;
                }
                let bytes = progress.bytes.load(Ordering::Relaxed);
                let speed = meter.add(Instant::now(), bytes);
                if let Some(entry) = mgr.items.lock().await.get_mut(&id) {
                    let done = progress.done.load(Ordering::Relaxed) as u32;
                    entry.completed_segments = done;
                    entry.bytes_downloaded = bytes;
                    entry.progress = (done as f32 / total.max(1) as f32 * 100.0).min(99.0);
                    entry.speed_bps = speed as u64;
                    // Parça başına ortalama boyuttan toplam tahmini → kalan süre.
                    entry.eta_sec = (done > 0 && speed > 1.0).then(|| {
                        let est_total = bytes as f64 / done as f64 * total as f64;
                        ((est_total - bytes as f64).max(0.0) / speed) as u64
                    });
                }
            }
        });
    }

    let main_part = dl_dir.join(format!(
        "{safe_id}.part.{}",
        if fmp4 { "mp4" } else { "ts" }
    ));
    let mut parts = vec![main_part.clone()];
    let result: Result<(), String> = async {
        hlsdl::fetch_track(&main, referer, &main_part, &progress, max_bytes, cancelled).await?;
        for (i, (_, pl)) in audio_lists.iter().enumerate() {
            let part = dl_dir.join(format!("{safe_id}.audio{i}.part"));
            parts.push(part.clone());
            hlsdl::fetch_track(pl, referer, &part, &progress, max_bytes, cancelled).await?;
        }
        Ok(())
    }
    .await;
    finished.store(true, Ordering::Relaxed);
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.completed_segments = progress.done.load(Ordering::Relaxed) as u32;
        entry.bytes_downloaded = progress.bytes.load(Ordering::Relaxed);
        entry.speed_bps = 0;
        entry.eta_sec = None;
    }
    if let Err(e) = result {
        for p in &parts {
            let _ = tokio::fs::remove_file(p).await;
        }
        return Err(e);
    }

    let final_mp4 = dl_dir.join(format!("{safe_id}.mp4"));
    let language = |track: &hlsdl::TrackChoice| {
        crate::remux::mp4_language(if track.language.is_empty() {
            &track.name
        } else {
            &track.language
        })
    };
    let extra_labels: Vec<String> = audio_lists
        .iter()
        .map(|(t, _)| {
            if t.name.is_empty() {
                t.language.clone()
            } else {
                t.name.clone()
            }
        })
        .collect();
    if fmp4 {
        // Fragmented MP4: the picture and each audio rendition are separate files.
        let mut labels = vec!["Orijinal".to_string()];
        let mut joined = false;
        if !audio_lists.is_empty() {
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.status = DownloadStatus::Converting;
                entry.progress = 99.0;
            }
            let audio: Vec<crate::fmp4::AudioInput> = audio_lists
                .iter()
                .zip(parts.iter().skip(1))
                .map(|((track, _), path)| crate::fmp4::AudioInput {
                    path: path.clone(),
                    language: language(track),
                })
                .collect();
            let (src, out) = (main_part.clone(), final_mp4.clone());
            let result = tokio::task::spawn_blocking(move || crate::fmp4::join(&src, &audio, &out))
                .await
                .map_err(|e| e.to_string())?;
            joined = result.is_ok();
            if joined {
                labels = extra_labels;
            } else if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.note = Some(
                    "Bu yayında ayrı ses parçaları birleştirilemedi; yalnızca ana ses indirildi."
                        .into(),
                );
            }
        }
        if !joined {
            tokio::fs::rename(&main_part, &final_mp4)
                .await
                .map_err(|e| e.to_string())?;
        }
        for p in parts.iter().skip(usize::from(!joined)) {
            let _ = tokio::fs::remove_file(p).await;
        }
        if let Some(entry) = mgr.items.lock().await.get_mut(id) {
            entry.file_path = final_mp4.display().to_string();
            entry.audio_labels = labels;
        }
        return Ok(());
    }

    // TS → MP4 (stream copy, no re-encoding).
    if let Some(entry) = mgr.items.lock().await.get_mut(id) {
        entry.status = DownloadStatus::Converting;
        entry.progress = 99.0;
    }
    let extra: Vec<crate::remux::AudioInput> = audio_lists
        .iter()
        .zip(parts.iter().skip(1))
        .map(|((track, _), path)| crate::remux::AudioInput {
            path: path.clone(),
            language: language(track),
        })
        .collect();
    let labels: Vec<String> = std::iter::once("Orijinal".to_string())
        .chain(extra_labels)
        .collect();
    let (src, out) = (main_part.clone(), final_mp4.clone());
    let remuxed =
        tokio::task::spawn_blocking(move || crate::remux::remux_to_mp4(&src, "und", &extra, &out))
            .await
            .map_err(|e| e.to_string())?;
    match remuxed {
        Ok(info) => {
            for p in &parts {
                let _ = tokio::fs::remove_file(p).await;
            }
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.file_path = final_mp4.display().to_string();
                entry.quality = entry
                    .quality
                    .clone()
                    .or_else(|| (info.height > 0).then(|| format!("{}p", info.height)));
                let tracks = info.audio_tracks as usize;
                entry.audio_labels = labels
                    .into_iter()
                    .skip(usize::from(tracks <= audio_lists.len()))
                    .take(tracks)
                    .collect();
            }
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&final_mp4).await;
            let ts = dl_dir.join(format!("{safe_id}.ts"));
            tokio::fs::rename(&main_part, &ts)
                .await
                .map_err(|e| e.to_string())?;
            for p in parts.iter().skip(1) {
                let _ = tokio::fs::remove_file(p).await;
            }
            if let Some(entry) = mgr.items.lock().await.get_mut(id) {
                entry.file_path = ts.display().to_string();
                entry.note = Some(format!(
                    "MP4'e çevrilemedi ({e}); .ts olarak kaydedildi, uygulamada oynatılabilir."
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn master_playlist_picks_highest_bandwidth() {
        let base = Url::parse("https://cdn.example.com/hls/master.m3u8").unwrap();
        let master = "#EXTM3U\n\
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n\
low/index.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080\n\
hd/index.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720\n\
mid/index.m3u8\n";
        let picked = pick_best_hls_variant(master, &base).unwrap();
        assert_eq!(picked.as_str(), "https://cdn.example.com/hls/hd/index.m3u8");
    }

    #[test]
    fn srt_to_vtt_converts_commas() {
        let srt = "1\r\n00:00:01,500 --> 00:00:03,200\r\nMerhaba dünya\r\n";
        let vtt = srt_to_vtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.500 --> 00:00:03.200"));
        assert!(vtt.contains("Merhaba dünya"));
    }

    #[test]
    fn sanitize_id_blocks_path_traversal() {
        assert_eq!(sanitize_id("../etc/passwd"), "etc_passwd");
        assert_eq!(sanitize_id("movie-123_hd"), "movie-123_hd");
    }
}

/// Whole downloads and recordings against a small local server.
#[cfg(test)]
mod run_tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    use axum::body::Body;
    use axum::http::{header, HeaderMap, StatusCode};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use axum::Router;
    use futures::StreamExt;

    fn film() -> Vec<u8> {
        (0..200_000u32).map(|i| (i % 251) as u8).collect()
    }

    fn range_start(headers: &HeaderMap) -> Option<usize> {
        let spec = headers.get(header::RANGE)?.to_str().ok()?;
        spec.strip_prefix("bytes=")?.split('-').next()?.parse().ok()
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        origin
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oz-dl-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn start(mgr: &DownloadManager, dir: &Path, url: &str) -> DownloadItem {
        mgr.start_download(
            dir.to_path_buf(),
            "film-1".into(),
            "Film".into(),
            url.into(),
            String::new(),
            None,
            None,
            None,
            false,
            Default::default(),
        )
        .await
        .unwrap()
    }

    async fn until(mgr: &DownloadManager, wanted: impl Fn(&DownloadItem) -> bool) -> DownloadItem {
        for _ in 0..1000 {
            if let Some(item) = mgr.list(None).await.into_iter().find(&wanted) {
                return item;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("beklenen duruma gelmedi: {:?}", mgr.list(None).await);
    }

    #[tokio::test]
    async fn dropped_connection_is_resumed_where_it_stopped() {
        let hits = Arc::new(AtomicUsize::new(0));
        let app = Router::new().route(
            "/film.mp4",
            get(move |headers: HeaderMap| {
                let hits = Arc::clone(&hits);
                async move {
                    let film = film();
                    let start = range_start(&headers).unwrap_or(0);
                    let status = match hits.fetch_add(1, Ordering::SeqCst) {
                        0 => StatusCode::OK,
                        // The first try to go on fails; it must not count as the end.
                        1 => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
                        _ => StatusCode::PARTIAL_CONTENT,
                    };
                    let rest = film[start..].to_vec();
                    let sent = if status == StatusCode::OK {
                        70_000
                    } else {
                        rest.len()
                    };
                    let broken = status == StatusCode::OK;
                    let len = rest.len();
                    let piece = rest[..sent].to_vec();
                    let body = futures::stream::iter([Some(piece), None]).filter_map(
                        move |piece| async move {
                            match piece {
                                Some(p) => Some(Ok(p)),
                                None if broken => {
                                    // The first part must get out before the cut.
                                    tokio::time::sleep(Duration::from_millis(100)).await;
                                    Some(Err(std::io::Error::other("koptu")))
                                }
                                None => None,
                            }
                        },
                    );
                    Response::builder()
                        .status(status)
                        .header(header::CONTENT_LENGTH, len)
                        .body(Body::from_stream(body))
                        .unwrap()
                }
            }),
        );
        let origin = serve(app).await;
        let dir = temp_dir("resume");
        let mgr = DownloadManager::default();
        start(&mgr, &dir, &format!("{origin}/film.mp4")).await;
        let item = until(&mgr, |i| {
            matches!(i.status, DownloadStatus::Completed | DownloadStatus::Failed)
        })
        .await;
        assert_eq!(item.status, DownloadStatus::Completed, "{:?}", item.error);
        assert!(std::fs::read(&item.file_path).unwrap() == film());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn restart_right_after_cancel_keeps_the_new_download() {
        // Endless at first, a small file afterwards.
        let hits = Arc::new(AtomicUsize::new(0));
        let app = Router::new().route(
            "/film.mp4",
            get(move || {
                let first = hits.fetch_add(1, Ordering::SeqCst) == 0;
                async move {
                    if !first {
                        return film().into_response();
                    }
                    let drip = futures::stream::repeat(()).then(|_| async {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        Ok::<_, std::io::Error>(vec![0u8; 100])
                    });
                    Body::from_stream(drip).into_response()
                }
            }),
        );
        let origin = serve(app).await;
        let dir = temp_dir("restart");
        let mgr = DownloadManager::default();
        start(&mgr, &dir, &format!("{origin}/film.mp4")).await;
        until(&mgr, |i| !i.file_path.is_empty() && i.total_segments == 1).await;
        assert!(mgr.cancel("film-1").await);
        mgr.retry(dir.clone(), "film-1").await.unwrap();
        let item = until(&mgr, |i| i.status == DownloadStatus::Completed).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(std::fs::read(&item.file_path).unwrap() == film());

        // Deleting removes the file, and the list on disk is up to date.
        assert!(mgr.delete(Some(dir.clone()), "film-1").await);
        assert!(!Path::new(&item.file_path).exists());
        let index = std::fs::read_to_string(dir.join("downloads").join(INDEX_FILE)).unwrap();
        assert_eq!(index.trim(), "[]");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Picture and dub as separate fragmented MP4 renditions end up in one file.
    #[tokio::test]
    async fn separate_fmp4_audio_is_joined() {
        use crate::fmp4::tests::sample;
        const PLAYLIST: &str = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4,\n1.m4s\n#EXT-X-ENDLIST\n";
        let track = |payload: &'static [u8]| {
            let init = sample(1, &[]);
            let segment = sample(1, &[(0, payload)])[init.len()..].to_vec();
            Router::new()
                .route("/list.m3u8", get(|| async { PLAYLIST }))
                .route("/init.mp4", get(move || async move { init }))
                .route("/1.m4s", get(move || async move { segment }))
        };
        let app = Router::new()
            .nest("/video", track(b"PICTURE"))
            .nest("/dub", track(b"SOUND"));
        let origin = serve(app).await;
        let dir = temp_dir("fmp4");
        let mgr = DownloadManager::default();
        let choice = serde_json::from_value(serde_json::json!({
            "audio": [{"url": format!("{origin}/dub/list.m3u8"), "name": "Türkçe", "language": "tr"}],
        }))
        .unwrap();
        mgr.start_download(
            dir.clone(),
            "film-1".into(),
            "Film".into(),
            format!("{origin}/video/list.m3u8"),
            String::new(),
            None,
            None,
            None,
            false,
            choice,
        )
        .await
        .unwrap();
        let item = until(&mgr, |i| {
            matches!(i.status, DownloadStatus::Completed | DownloadStatus::Failed)
        })
        .await;
        assert_eq!(item.status, DownloadStatus::Completed, "{:?}", item.error);
        assert_eq!(item.audio_labels, ["Türkçe"]);
        assert_eq!(item.note, None);
        let file = std::fs::read(&item.file_path).unwrap();
        let has = |text: &[u8]| file.windows(text.len()).any(|w| w == text);
        assert!(has(b"PICTURE") && has(b"SOUND"));
        let left: Vec<String> = std::fs::read_dir(dir.join("downloads"))
            .unwrap()
            .map(|f| f.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("part"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn recording_takes_each_segment_once() {
        let polls = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route(
                "/live.m3u8",
                get(move || {
                    let n = polls.fetch_add(1, Ordering::SeqCst);
                    async move {
                        let head = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n";
                        if n == 0 {
                            format!("{head}#EXTINF:2,\na.ts\n#EXTINF:2,\nb.ts\n")
                        } else {
                            format!("{head}#EXTINF:2,\nb.ts\n#EXTINF:2,\nc.ts\n#EXT-X-ENDLIST\n")
                        }
                    }
                }),
            )
            // Some servers only answer the player their playlist names.
            .route(
                "/a.ts",
                get(|headers: HeaderMap| async move {
                    match headers.get(header::USER_AGENT) {
                        Some(ua) if ua == "Kanal/1.0" => "AAA".into_response(),
                        _ => StatusCode::FORBIDDEN.into_response(),
                    }
                }),
            )
            .route("/b.ts", get(|| async { "BBB" }))
            .route("/c.ts", get(|| async { "CCC" }));
        let origin = serve(app).await;
        let dir = temp_dir("record");
        let mgr = DownloadManager::default();
        mgr.start_recording(
            dir.clone(),
            "rec-1".into(),
            "Kanal".into(),
            format!("{origin}/live.m3u8"),
            String::new(),
            Some("Kanal/1.0".into()),
            None,
        )
        .await
        .unwrap();
        let item = until(&mgr, |i| i.status != DownloadStatus::Downloading).await;
        assert_eq!(item.status, DownloadStatus::Completed, "{:?}", item.error);
        assert_eq!(
            std::fs::read_to_string(&item.file_path).unwrap(),
            "AAABBBCCC"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn work_cut_short_by_a_crash_can_be_retried() {
        let dir = temp_dir("crash");
        let downloads = dir.join("downloads");
        std::fs::create_dir_all(&downloads).unwrap();
        let rec = dir.join("rec.ts");
        std::fs::write(&rec, b"video").unwrap();
        let item = |id: &str, kind: &str, status: &str, path: &str| {
            serde_json::json!({
                "id": id, "title": id, "kind": kind, "status": status, "filePath": path,
                "bytesDownloaded": 1, "totalSegments": 1, "completedSegments": 1,
                "progress": 99.0, "deleteAfterWatch": false, "createdAt": 1,
            })
        };
        let saved = serde_json::json!([
            item("film", "offline", "converting", "/yok.mp4"),
            item("rec", "recording", "downloading", rec.to_str().unwrap()),
        ]);
        std::fs::write(downloads.join(INDEX_FILE), saved.to_string()).unwrap();
        let list = DownloadManager::default().list(Some(dir.clone())).await;
        let status = |id: &str| list.iter().find(|i| i.id == id).unwrap().status;
        assert_eq!(status("film"), DownloadStatus::Failed);
        assert_eq!(status("rec"), DownloadStatus::Completed);

        // A damaged list is set aside, not written over.
        std::fs::write(downloads.join(INDEX_FILE), "{bozuk").unwrap();
        assert!(DownloadManager::default()
            .list(Some(dir.clone()))
            .await
            .is_empty());
        assert!(downloads.join("index.bad.json").exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
