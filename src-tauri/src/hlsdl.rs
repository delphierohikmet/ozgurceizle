//! HLS download engine for offline downloads.
//!
//! * `options()` reads a master playlist: qualities, audio renditions (dubs)
//!   and subtitle renditions, so the user can choose before downloading.
//! * `fetch_track()` downloads a media playlist's segments in order with a few
//!   in flight at once, retries each segment with back-off, and decrypts
//!   AES-128 segments (`#EXT-X-KEY`) on the way.
//! * `fetch_subtitle()` saves a subtitle as WebVTT, joining segmented
//!   (`.m3u8`) WebVTT renditions into one file.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use futures::StreamExt;
use reqwest::header::{ORIGIN, RANGE, REFERER};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::net;
use crate::sites::SendSite;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

/// Segments downloaded in parallel (written in order). Films are split into
/// hundreds or thousands of segments, so per-request latency, not bandwidth,
/// sets the speed. Measured on a JetFilm film (944 segments, 285 MB, gigabit):
/// 4 → 22.6 MB/s, 16 → 51.1 MB/s, 32 → 62.8 MB/s. 24 keeps most of the gain
/// without hammering the host (retries with back-off handle a 429).
pub const PARALLEL: usize = 24;
const RETRIES: u32 = 5;

/* --------------------------------------------------------------- types */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantOption {
    pub url: String,
    pub label: String,
    pub height: Option<u32>,
    pub bandwidth: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackOption {
    pub url: String,
    pub name: String,
    pub language: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOptions {
    /// "hls" or "file" (a direct MP4: nothing to choose).
    pub kind: String,
    pub variants: Vec<VariantOption>,
    pub audio: Vec<TrackOption>,
    pub subtitles: Vec<TrackOption>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackChoice {
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub language: String,
}

/// What the user picked in the download dialog. Empty = best quality, the
/// stream's own audio, no extra subtitles.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadChoice {
    #[serde(default)]
    pub variant_url: Option<String>,
    /// Label of the chosen quality ("1080p"), shown in İndirilenler.
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub audio: Vec<TrackChoice>,
    #[serde(default)]
    pub subtitles: Vec<TrackChoice>,
}

/* ------------------------------------------------------------- parsing */

/// `KEY=value` / `KEY="value, with comma"` from an attribute list.
fn attr(list: &str, key: &str) -> Option<String> {
    let mut rest = list;
    while !rest.is_empty() {
        let (name, after) = rest.split_once('=')?;
        let name = name.trim().trim_start_matches(',').trim();
        let (value, next) = if let Some(quoted) = after.strip_prefix('"') {
            let end = quoted.find('"')?;
            (&quoted[..end], quoted[end + 1..].trim_start_matches(','))
        } else {
            match after.find(',') {
                Some(i) => (&after[..i], &after[i + 1..]),
                None => (after, ""),
            }
        };
        if name.eq_ignore_ascii_case(key) {
            return Some(value.trim().to_string());
        }
        rest = next;
    }
    None
}

/// Track names like "audio_2" / "subs_0" say nothing; use the language then.
pub fn track_name(name: &str, language: &str) -> String {
    let generic = name.is_empty()
        || name
            .trim_start_matches(|c: char| {
                c.is_ascii_alphabetic() || c == '_' || c == '-' || c == ' '
            })
            .chars()
            .all(|c| c.is_ascii_digit())
            && ["audio", "subs", "sub", "track", "stream", "aud", "a", "s"]
                .iter()
                .any(|p| name.to_ascii_lowercase().starts_with(p));
    if !generic {
        return name.to_string();
    }
    let lang = language.to_ascii_lowercase();
    let named = match lang.split('-').next().unwrap_or("") {
        "tr" | "tur" => "Türkçe",
        "en" | "eng" => "İngilizce",
        "de" | "deu" | "ger" => "Almanca",
        "fr" | "fra" | "fre" => "Fransızca",
        "es" | "spa" => "İspanyolca",
        "it" | "ita" => "İtalyanca",
        "ja" | "jpn" => "Japonca",
        "ko" | "kor" => "Korece",
        "ar" | "ara" => "Arapça",
        "ru" | "rus" => "Rusça",
        "" => {
            return if name.is_empty() {
                "Bilinmeyen dil".into()
            } else {
                name.to_string()
            }
        }
        other => return other.to_uppercase(),
    };
    named.to_string()
}

pub fn parse_options(master: &str, base: &Url) -> DownloadOptions {
    let mut variants = Vec::new();
    let mut audio = Vec::new();
    let mut subtitles = Vec::new();
    let mut pending: Option<(u64, Option<u32>)> = None;
    for raw in master.lines() {
        let line = raw.trim();
        if let Some(list) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = attr(list, "BANDWIDTH")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let height = attr(list, "RESOLUTION")
                .and_then(|r| r.split('x').nth(1).and_then(|h| h.parse().ok()));
            pending = Some((bw, height));
        } else if let Some(list) = line.strip_prefix("#EXT-X-MEDIA:") {
            let Some(uri) = attr(list, "URI").and_then(|u| base.join(&u).ok()) else {
                continue;
            };
            let language = attr(list, "LANGUAGE").unwrap_or_default();
            let opt = TrackOption {
                url: uri.to_string(),
                name: track_name(&attr(list, "NAME").unwrap_or_default(), &language),
                language,
                is_default: attr(list, "DEFAULT").is_some_and(|d| d.eq_ignore_ascii_case("YES")),
            };
            match attr(list, "TYPE")
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str()
            {
                "AUDIO" if !audio.iter().any(|a: &TrackOption| a.url == opt.url) => audio.push(opt),
                "SUBTITLES" if !subtitles.iter().any(|s: &TrackOption| s.url == opt.url) => {
                    subtitles.push(opt)
                }
                _ => {}
            }
        } else if !line.is_empty() && !line.starts_with('#') {
            if let (Some((bandwidth, height)), Ok(url)) = (pending.take(), base.join(line)) {
                let label = match height {
                    Some(h) => format!("{h}p"),
                    None => format!("{} kbps", bandwidth / 1000),
                };
                variants.push(VariantOption {
                    url: url.to_string(),
                    label,
                    height,
                    bandwidth,
                });
            }
        }
    }
    variants.sort_by_key(|v| std::cmp::Reverse(v.bandwidth));
    variants.dedup_by(|a, b| a.label == b.label);
    DownloadOptions {
        kind: "hls".into(),
        variants,
        audio,
        subtitles,
    }
}

/// Part of a file: first byte and length (`#EXT-X-BYTERANGE`).
pub type ByteRange = (u64, u64);

#[derive(Debug, Clone)]
pub struct Segment {
    pub url: Url,
    /// Set when the segments are pieces of one file.
    pub range: Option<ByteRange>,
    pub key: Option<(Url, Option<[u8; 16]>)>,
    pub seq: u64,
}

impl Segment {
    /// The given IV, or the one the standard derives from the sequence number.
    fn iv(&self) -> [u8; 16] {
        let given = self.key.as_ref().and_then(|(_, iv)| *iv);
        given.unwrap_or_else(|| u128::from(self.seq).to_be_bytes())
    }
}

#[derive(Debug, Default)]
pub struct MediaPlaylist {
    pub init: Option<(Url, Option<ByteRange>)>,
    pub segments: Vec<Segment>,
    /// SAMPLE-AES / DRM: cannot be saved as a playable file.
    pub unsupported_key: bool,
}

impl MediaPlaylist {
    /// fMP4 segments (concatenate to a playable MP4) rather than TS.
    pub fn is_fmp4(&self) -> bool {
        self.init.is_some()
            || self.segments.first().is_some_and(|s| {
                let p = s.url.path().to_ascii_lowercase();
                p.ends_with(".m4s") || p.ends_with(".mp4") || p.ends_with(".m4a")
            })
    }
}

fn parse_iv(hex: &str) -> Option<[u8; 16]> {
    let h = hex.trim().trim_start_matches("0x").trim_start_matches("0X");
    let bytes = (0..h.len())
        .step_by(2)
        .filter_map(|i| u8::from_str_radix(h.get(i..i + 2)?, 16).ok())
        .collect::<Vec<_>>();
    let mut iv = [0u8; 16];
    if bytes.is_empty() || bytes.len() > 16 {
        return None;
    }
    iv[16 - bytes.len()..].copy_from_slice(&bytes);
    Some(iv)
}

/// `<length>[@<first byte>]`; without the second part the piece starts where
/// the previous one ended.
fn parse_byte_range(spec: &str, previous_end: u64) -> Option<ByteRange> {
    let (len, start) = match spec.trim().split_once('@') {
        Some((len, start)) => (len, start.trim().parse().ok()?),
        None => (spec.trim(), previous_end),
    };
    Some((start, len.trim().parse().ok().filter(|n| *n > 0)?))
}

pub fn parse_media_playlist(text: &str, base: &Url) -> MediaPlaylist {
    let mut pl = MediaPlaylist::default();
    let mut seq: u64 = 0;
    let mut key: Option<(Url, Option<[u8; 16]>)> = None;
    let mut range: Option<ByteRange> = None;
    let mut range_end = 0;
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(v) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            seq = v.trim().parse().unwrap_or(0);
        } else if let Some(list) = line.strip_prefix("#EXT-X-KEY:") {
            match attr(list, "METHOD")
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str()
            {
                "NONE" => key = None,
                "AES-128" => {
                    key = attr(list, "URI")
                        .and_then(|u| base.join(&u).ok())
                        .map(|u| (u, attr(list, "IV").and_then(|iv| parse_iv(&iv))));
                }
                _ => {
                    pl.unsupported_key = true;
                    key = None;
                }
            }
        } else if let Some(list) = line.strip_prefix("#EXT-X-MAP:") {
            let range = attr(list, "BYTERANGE").and_then(|r| parse_byte_range(&r, 0));
            pl.init = attr(list, "URI")
                .and_then(|u| base.join(&u).ok())
                .map(|u| (u, range));
        } else if let Some(spec) = line.strip_prefix("#EXT-X-BYTERANGE:") {
            range = parse_byte_range(spec, range_end);
            range_end = range.map_or(0, |(start, len)| start + len);
        } else if !line.is_empty() && !line.starts_with('#') {
            if let Ok(url) = base.join(line) {
                pl.segments.push(Segment {
                    url,
                    range: range.take(),
                    key: key.clone(),
                    seq,
                });
            }
            seq += 1;
        }
    }
    pl
}

/* ----------------------------------------------------------- transport */

fn request(url: &Url, referer: &str) -> reqwest::RequestBuilder {
    // Limit silence, not the whole transfer: with PARALLEL segments sharing a
    // home connection one segment can take well over 30 s, and a total timeout
    // would retry it forever and never write a byte.
    let mut req = net::apply_user_agent(net::stream_client().get(url.clone()));
    if !referer.is_empty() {
        req = req.header(REFERER, referer);
        if let Ok(r) = Url::parse(referer) {
            req = req.header(ORIGIN, r.origin().ascii_serialization());
        }
    }
    req
}

/// GET with retries and exponential back-off; 404 / 410 fail at once.
pub async fn get_bytes(url: &Url, referer: &str, cancelled: &AtomicBool) -> Result<Bytes, String> {
    get_range(url, None, referer, cancelled).await
}

/// `get_bytes`, but only `range` of the file when one is given.
async fn get_range(
    url: &Url,
    range: Option<ByteRange>,
    referer: &str,
    cancelled: &AtomicBool,
) -> Result<Bytes, String> {
    let mut last = String::new();
    for attempt in 0..RETRIES {
        if cancelled.load(Ordering::Relaxed) {
            return Err("iptal edildi".into());
        }
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(400 * (1 << attempt.min(4)))).await;
        }
        let mut req = request(url, referer);
        if let Some((start, len)) = range {
            req = req.header(RANGE, format!("bytes={start}-{}", start + len - 1));
        }
        match req.send_site().await {
            Ok(resp) if resp.status().is_success() => {
                let is_partial = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
                match (resp.bytes().await, range) {
                    // The host ignored Range and sent the whole file.
                    (Ok(b), Some((start, len))) if !is_partial => {
                        let end = start.saturating_add(len).min(b.len() as u64);
                        if start >= end {
                            return Err("parça dosyanın dışında".into());
                        }
                        return Ok(b.slice(start as usize..end as usize));
                    }
                    (Ok(b), _) => return Ok(b),
                    (Err(e), _) => last = net::error_text(e),
                }
            }
            Ok(resp) if matches!(resp.status().as_u16(), 404 | 410) => {
                return Err(format!("HTTP {}", resp.status()));
            }
            Ok(resp) => last = format!("HTTP {}", resp.status()),
            Err(e) => last = net::error_text(e),
        }
    }
    Err(format!("{RETRIES} denemede alınamadı: {last}"))
}

pub async fn get_text(url: &Url, referer: &str, cancelled: &AtomicBool) -> Result<String, String> {
    let bytes = get_bytes(url, referer, cancelled).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Master or media playlist → media playlist of the chosen (or best) quality.
pub async fn resolve_media(
    url: &Url,
    referer: &str,
    variant: Option<&str>,
    cancelled: &AtomicBool,
) -> Result<(Url, MediaPlaylist), String> {
    let mut current = url.clone();
    let mut text = get_text(&current, referer, cancelled).await?;
    for _ in 0..3 {
        if !text.contains("#EXT-X-STREAM-INF") {
            break;
        }
        let opts = parse_options(&text, &current);
        let next = variant
            .and_then(|v| Url::parse(v).ok())
            .filter(|v| opts.variants.iter().any(|o| o.url == v.as_str()))
            .or_else(|| opts.variants.first().and_then(|o| Url::parse(&o.url).ok()))
            .ok_or("HLS kalitesi bulunamadı")?;
        text = get_text(&next, referer, cancelled).await?;
        current = next;
    }
    if !text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        return Err("geçerli bir HLS listesi değil".into());
    }
    Ok((current.clone(), parse_media_playlist(&text, &current)))
}

/* ------------------------------------------------------------ download */

/// Shared progress counters across all tracks of one download.
#[derive(Default)]
pub struct Progress {
    pub done: AtomicU64,
    pub bytes: AtomicU64,
}

fn decrypt(data: &[u8], key: &[u8; 16], iv: [u8; 16]) -> Result<Vec<u8>, String> {
    let mut buf = data.to_vec();
    let dec = Aes128CbcDec::new_from_slices(key, &iv).map_err(|e| e.to_string())?;
    let plain = dec
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "şifre çözülemedi".to_string())?;
    Ok(plain.to_vec())
}

/// AES-128 keys by address.
pub type Keys = HashMap<Url, [u8; 16]>;

/// Fetches the segment's key unless `keys` already has it.
async fn add_key(
    keys: &mut Keys,
    seg: &Segment,
    referer: &str,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let Some((uri, _)) = &seg.key else {
        return Ok(());
    };
    if !keys.contains_key(uri) {
        let key: [u8; 16] = get_bytes(uri, referer, cancelled)
            .await?
            .as_ref()
            .try_into()
            .map_err(|_| "şifre anahtarı geçersiz".to_string())?;
        keys.insert(uri.clone(), key);
    }
    Ok(())
}

/// One segment, decrypted: for a live recording, which takes them as they come.
pub async fn fetch_segment(
    seg: &Segment,
    keys: &mut Keys,
    referer: &str,
    cancelled: &AtomicBool,
) -> Result<Vec<u8>, String> {
    add_key(keys, seg, referer, cancelled).await?;
    let data = get_range(&seg.url, seg.range, referer, cancelled).await?;
    match &seg.key {
        Some((uri, _)) => decrypt(&data, &keys[uri], seg.iv()),
        None => Ok(data.to_vec()),
    }
}

/// The playlist's init segment (fMP4).
pub async fn fetch_init(
    pl: &MediaPlaylist,
    referer: &str,
    cancelled: &AtomicBool,
) -> Result<Option<Bytes>, String> {
    match &pl.init {
        Some((url, range)) => get_range(url, *range, referer, cancelled).await.map(Some),
        None => Ok(None),
    }
}

/// Downloads every segment of `pl` into `out` (in order). `max_bytes`: stop
/// when the file would grow past it (storage limit).
pub async fn fetch_track(
    pl: &MediaPlaylist,
    referer: &str,
    out: &Path,
    progress: &Progress,
    max_bytes: Option<u64>,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    fetch_track_with(pl, referer, out, progress, max_bytes, cancelled, PARALLEL).await
}

/// `fetch_track` with an explicit number of segments in flight.
pub async fn fetch_track_with(
    pl: &MediaPlaylist,
    referer: &str,
    out: &Path,
    progress: &Progress,
    max_bytes: Option<u64>,
    cancelled: &AtomicBool,
    parallel: usize,
) -> Result<(), String> {
    if pl.unsupported_key {
        return Err("bu yayın DRM / SAMPLE-AES ile korunuyor, indirilemez".into());
    }
    // Keys first (usually a single one for the whole playlist).
    let mut keys = Keys::new();
    for seg in &pl.segments {
        add_key(&mut keys, seg, referer, cancelled).await?;
    }
    let keys = Arc::new(keys);

    let mut file = tokio::fs::File::create(out)
        .await
        .map_err(|e| format!("dosya oluşturulamadı: {e}"))?;
    if let Some(b) = fetch_init(pl, referer, cancelled).await? {
        file.write_all(&b)
            .await
            .map_err(|e| format!("diske yazılamadı: {e}"))?;
    }
    let mut stream = futures::stream::iter(pl.segments.iter().cloned())
        .map(|seg| {
            let keys = Arc::clone(&keys);
            async move {
                let data = get_range(&seg.url, seg.range, referer, cancelled).await?;
                // Count on arrival, not when written in order: one slow segment
                // would otherwise hide the ones finished behind it and make the
                // speed / time left look several times worse than it is.
                progress.done.fetch_add(1, Ordering::Relaxed);
                progress
                    .bytes
                    .fetch_add(data.len() as u64, Ordering::Relaxed);
                match &seg.key {
                    Some((uri, _)) => decrypt(&data, &keys[uri], seg.iv()),
                    None => Ok(data.to_vec()),
                }
            }
        })
        .buffered(parallel.max(1));
    let mut written: u64 = 0;
    while let Some(res) = stream.next().await {
        if cancelled.load(Ordering::Relaxed) {
            return Err("iptal edildi".into());
        }
        let data = res?;
        written += data.len() as u64;
        if max_bytes.is_some_and(|m| written > m) {
            return Err("Depolama sınırı aşıldı".into());
        }
        file.write_all(&data)
            .await
            .map_err(|e| format!("diske yazılamadı: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("dosya kapatılamadı: {e}"))?;
    Ok(())
}

/// Saves a subtitle (single file or segmented WebVTT playlist) as WebVTT.
pub async fn fetch_subtitle(
    url: &Url,
    referer: &str,
    out: &Path,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let first = get_text(url, referer, cancelled).await?;
    let vtt = if first
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("#EXTM3U")
    {
        let pl = parse_media_playlist(&first, url);
        let mut joined = String::from("WEBVTT\n\n");
        for seg in &pl.segments {
            let part = get_text(&seg.url, referer, cancelled).await?;
            // Drop each part's own header block (WEBVTT, X-TIMESTAMP-MAP …).
            let body = part.trim_start_matches('\u{feff}');
            let body = match body.find("\n\n") {
                Some(i) if body.trim_start().starts_with("WEBVTT") => &body[i + 2..],
                _ => body,
            };
            joined.push_str(body.trim_end());
            joined.push_str("\n\n");
        }
        joined
    } else {
        crate::download::srt_to_vtt(&first)
    };
    tokio::fs::write(out, vtt)
        .await
        .map_err(|e| format!("altyazı kaydedilemedi: {e}"))
}

/// Download options for a stream URL: HLS qualities / audio / subtitles, or
/// "file" for a direct video.
pub async fn options(url: &Url, referer: &str) -> Result<DownloadOptions, String> {
    let never = AtomicBool::new(false);
    let resp = request(url, referer)
        .send_site()
        .await
        .map_err(|e| format!("akış açılamadı: {}", net::error_text(e)))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let final_url = resp.url().clone();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let looks_hls =
        ct.contains("mpegurl") || final_url.path().to_ascii_lowercase().ends_with(".m3u8");
    if !looks_hls {
        // Peek: playlists are small text; a video file is not.
        let mut resp = resp;
        let first = resp.chunk().await.ok().flatten().unwrap_or_default();
        if !String::from_utf8_lossy(&first)
            .trim_start()
            .starts_with("#EXTM3U")
        {
            return Ok(DownloadOptions {
                kind: "file".into(),
                variants: vec![],
                audio: vec![],
                subtitles: vec![],
            });
        }
    }
    let text = get_text(&final_url, referer, &never).await?;
    let mut opts = parse_options(&text, &final_url);
    if opts.variants.is_empty() {
        opts.variants.push(VariantOption {
            url: final_url.to_string(),
            label: "Tek kalite".into(),
            height: None,
            bandwidth: 0,
        });
    }
    Ok(opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MASTER: &str = r#"#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Türkçe Dublaj",LANGUAGE="tr",DEFAULT=YES,URI="audio/tr.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Türkçe",LANGUAGE="tr",URI="subs/tr.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud"
480/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"
1080/index.m3u8
"#;

    #[test]
    fn master_options() {
        let base = Url::parse("https://cdn.example.com/v/master.m3u8").unwrap();
        let o = parse_options(MASTER, &base);
        assert_eq!(
            o.variants
                .iter()
                .map(|v| v.label.as_str())
                .collect::<Vec<_>>(),
            ["1080p", "480p"]
        );
        assert_eq!(
            o.variants[0].url,
            "https://cdn.example.com/v/1080/index.m3u8"
        );
        assert_eq!(o.audio.len(), 2);
        assert_eq!(o.audio[0].name, "Türkçe Dublaj");
        assert!(o.audio[0].is_default);
        assert_eq!(o.subtitles[0].url, "https://cdn.example.com/v/subs/tr.m3u8");
    }

    #[test]
    fn generic_track_names_use_language() {
        assert_eq!(track_name("audio_2", "en"), "İngilizce");
        assert_eq!(track_name("audio_3", "tr"), "Türkçe");
        assert_eq!(track_name("Türkçe Dublaj", "tr"), "Türkçe Dublaj");
        assert_eq!(track_name("", ""), "Bilinmeyen dil");
    }

    #[test]
    fn media_playlist_with_keys() {
        let text = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\"\n#EXTINF:6,\na.ts\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\",IV=0x0000000000000000000000000000000A\n#EXTINF:6,\nb.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:6,\nc.ts\n";
        let base = Url::parse("https://cdn.example.com/v/1080/index.m3u8").unwrap();
        let pl = parse_media_playlist(text, &base);
        assert_eq!(pl.segments.len(), 3);
        assert_eq!(pl.segments[0].seq, 7);
        assert_eq!(
            pl.segments[0].key.as_ref().unwrap().0.as_str(),
            "https://cdn.example.com/v/1080/k.bin"
        );
        assert_eq!(pl.segments[1].key.as_ref().unwrap().1.unwrap()[15], 10);
        assert!(pl.segments[2].key.is_none());
        assert!(!pl.is_fmp4());
    }

    #[test]
    fn aes_roundtrip() {
        use cbc::cipher::BlockEncryptMut;
        let key = [7u8; 16];
        let iv = (3u128).to_be_bytes();
        let plain = b"0123456789abcdef-segment".to_vec();
        let enc = cbc::Encryptor::<aes::Aes128>::new_from_slices(&key, &iv)
            .unwrap()
            .encrypt_padded_vec_mut::<Pkcs7>(&plain);
        assert_eq!(decrypt(&enc, &key, iv).unwrap(), plain);
    }

    #[tokio::test]
    async fn pieces_of_one_file_are_asked_for_by_range() {
        use axum::http::{header, HeaderMap, StatusCode};
        use axum::response::IntoResponse;
        use axum::routing::get;

        let text = "#EXTM3U\n#EXT-X-MAP:URI=\"v.mp4\",BYTERANGE=\"3@0\"\n#EXTINF:2,\n#EXT-X-BYTERANGE:4@3\nv.mp4\n#EXTINF:2,\n#EXT-X-BYTERANGE:2\nv.mp4\n#EXTINF:2,\nw.mp4\n";
        let file = "0123456789";
        let app = axum::Router::new()
            // Serves ranges.
            .route(
                "/a/v.mp4",
                get(move |h: HeaderMap| async move {
                    let spec = h[header::RANGE].to_str().unwrap();
                    let (a, b) = spec["bytes=".len()..].split_once('-').unwrap();
                    let (a, b): (usize, usize) = (a.parse().unwrap(), b.parse().unwrap());
                    (StatusCode::PARTIAL_CONTENT, &file[a..=b]).into_response()
                }),
            )
            // Ignores them.
            .route("/b/v.mp4", get(move || async move { file }))
            .route("/a/w.mp4", get(|| async { "SON" }))
            .route("/b/w.mp4", get(|| async { "SON" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        for host in ["a", "b"] {
            let base = Url::parse(&format!("{origin}/{host}/list.m3u8")).unwrap();
            let pl = parse_media_playlist(text, &base);
            let ranges: Vec<_> = pl.segments.iter().map(|s| s.range).collect();
            assert_eq!(ranges, [Some((3, 4)), Some((7, 2)), None]);
            let out = std::env::temp_dir().join(format!("oz-range-{host}-{}", std::process::id()));
            fetch_track(
                &pl,
                "",
                &out,
                &Progress::default(),
                None,
                &AtomicBool::new(false),
            )
            .await
            .unwrap();
            assert_eq!(
                std::fs::read_to_string(&out).unwrap(),
                "012345678SON",
                "{host}"
            );
            let _ = std::fs::remove_file(out);
        }
    }
}
