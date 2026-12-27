//! Yerel ağ (LAN) telefon kumandası ve izleme geçmişi eşitleme.
//!
//! Aynı Wi-Fi ağında hafif bir Axum HTTP sunucusu açar (`transfer::lan_ipv4()`)
//! ve rastgele 6 haneli bir PIN ile korur:
//! - `GET /`      — telefona uygun kumanda sayfası (`remote.html`)
//! - `GET /ping` — PIN doğru mu
//! - `POST /cmd`  — `remote-command` Tauri olayını (`play`, `pause`, `seek`, `volume`, `search`,
//!   `key`: yön tuşları, OK, Geri, Enter, silme, oynat/duraklat; `mouse`: dokunmatik yüzeyden
//!   imleç, tık ve kaydırma; `text`: telefon klavyesinden yazı) yayınlar
//! - `GET/POST /sync`  — cihazlar arası izleme geçmişi / kaldığı yer JSON eşitlemesi

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Mutex};

use crate::pinguard::{PinGuard, Verdict};

const REMOTE_PORT_BASE: u16 = 47400;
const REMOTE_PORT_SLOTS: u16 = 20;
const MAX_SYNC_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub running: bool,
    pub url: String,
    pub address: String,
    pub pin: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommand {
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// `mouse` komutunda yatay / dikey kayma (piksel).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
struct PinQuery {
    pin: Option<String>,
}

pub type CommandEmitter = Arc<dyn Fn(RemoteCommand) + Send + Sync>;

#[derive(Clone)]
struct ServerState {
    pin: String,
    guard: Arc<PinGuard>,
    emitter: CommandEmitter,
    sync_payload: Arc<Mutex<serde_json::Value>>,
}

struct RunningServer {
    info: RemoteInfo,
    stop: Option<oneshot::Sender<()>>,
}

static SERVER: Lazy<Mutex<Option<RunningServer>>> = Lazy::new(|| Mutex::new(None));

pub fn random_pin() -> String {
    let mut bytes = [0u8; 4];
    if getrandom::getrandom(&mut bytes).is_ok() {
        let n = u32::from_le_bytes(bytes) % 1_000_000;
        return format!("{n:06}");
    }
    let mut h = RandomState::new().build_hasher();
    h.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
    );
    format!("{:06}", h.finish() % 1_000_000)
}

/// İsteğin taşıdığı PIN: `X-Pin` başlığı, yoksa adresteki `pin`.
fn given_pin<'a>(headers: &'a HeaderMap, query: &'a PinQuery) -> &'a str {
    headers
        .get("x-pin")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .or(query.pin.as_deref())
        .unwrap_or("")
}

/// Sayfanın kendisi dışındaki bütün uçların önündeki PIN kapısı (deneme sınırıyla).
async fn require_pin(
    State(st): State<ServerState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(query): Query<PinQuery>,
    request: Request,
    next: Next,
) -> Response {
    let verdict = st
        .guard
        .check(peer.ip(), &st.pin, given_pin(request.headers(), &query));
    match verdict {
        Verdict::Ok => next.run(request).await,
        Verdict::Wrong => StatusCode::FORBIDDEN.into_response(),
        Verdict::Locked => StatusCode::TOO_MANY_REQUESTS.into_response(),
    }
}

pub fn is_valid_action(action: &str) -> bool {
    matches!(
        action,
        "play" | "pause" | "seek" | "volume" | "search" | "key" | "mouse" | "text"
    )
}

const MAX_REMOTE_TEXT: usize = 500;
const MAX_MOUSE_DELTA: f64 = 4000.0;

/// Komutun alanları eylemine uygun mu (tuş adı, fare hareketi, yazı uzunluğu).
pub fn is_valid_command(cmd: &RemoteCommand) -> bool {
    let action = cmd.action.trim();
    if !is_valid_action(action) {
        return false;
    }
    let query = cmd.query.as_deref().unwrap_or("");
    let delta_ok = |v: Option<f64>| v.is_none_or(|d| d.is_finite() && d.abs() <= MAX_MOUSE_DELTA);
    match action {
        "key" => is_valid_key(query.trim()),
        "mouse" => {
            matches!(query, "move" | "click" | "rightclick" | "scroll")
                && delta_ok(cmd.x)
                && delta_ok(cmd.y)
        }
        "text" => !query.is_empty() && query.chars().count() <= MAX_REMOTE_TEXT,
        _ => true,
    }
}

/// Telefondaki kumanda tuşları (`key` komutunun `query` alanı).
pub fn is_valid_key(key: &str) -> bool {
    matches!(
        key,
        "up" | "down" | "left" | "right" | "ok" | "back" | "playpause" | "enter" | "backspace"
    )
}

async fn handle_index() -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-store")], Html(REMOTE_HTML))
}

/// Sayfa açılınca PIN'in geçerli olduğunu buradan öğrenir.
async fn handle_ping() -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn handle_cmd(State(st): State<ServerState>, Json(cmd): Json<RemoteCommand>) -> StatusCode {
    if !is_valid_command(&cmd) {
        return StatusCode::BAD_REQUEST;
    }
    (st.emitter)(cmd);
    StatusCode::OK
}

async fn handle_sync_get(
    State(st): State<ServerState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    Ok(Json(st.sync_payload.lock().await.clone()))
}

async fn handle_sync_post(
    State(st): State<ServerState>,
    Json(payload): Json<serde_json::Value>,
) -> StatusCode {
    *st.sync_payload.lock().await = payload;
    StatusCode::OK
}

fn build_router(state: ServerState) -> Router {
    Router::new()
        .route("/cmd", post(handle_cmd))
        .route("/sync", get(handle_sync_get).post(handle_sync_post))
        .route("/ping", get(handle_ping))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_pin))
        // Sayfa PIN istemez: PIN'i soran da odur.
        .route("/", get(handle_index))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_SYNC_BYTES))
        .with_state(state)
}

/// Starts the LAN remote / sync HTTP server (replaces any running one).
pub async fn start(emitter: CommandEmitter) -> Result<RemoteInfo, String> {
    stop().await;
    let ip = crate::transfer::lan_ipv4()?;
    let mut bound = None;
    for slot in 0..REMOTE_PORT_SLOTS {
        let port = REMOTE_PORT_BASE + slot;
        if let Ok(listener) =
            tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await
        {
            bound = Some((listener, port));
            break;
        }
    }
    let (listener, port) = bound.ok_or("Kumanda sunucusu için boş port bulunamadı")?;
    let pin = random_pin();
    let address = format!("{ip}:{port}");
    let url = format!("http://{address}/?pin={pin}");
    let info = RemoteInfo {
        running: true,
        url,
        address,
        pin: pin.clone(),
        port,
    };

    let state = ServerState {
        pin,
        guard: Arc::default(),
        emitter,
        sync_payload: Arc::new(Mutex::new(serde_json::json!({}))),
    };
    let app = build_router(state);
    let (stop_tx, stop_rx) = oneshot::channel::<()>();

    *SERVER.lock().await = Some(RunningServer {
        info: info.clone(),
        stop: Some(stop_tx),
    });

    tokio::spawn(async move {
        let shutdown = async {
            let _ = stop_rx.await;
        };
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown)
        .await;
    });

    Ok(info)
}

pub async fn stop() {
    if let Some(mut srv) = SERVER.lock().await.take() {
        if let Some(stop) = srv.stop.take() {
            let _ = stop.send(());
        }
    }
}

pub async fn status() -> RemoteInfo {
    SERVER
        .lock()
        .await
        .as_ref()
        .map(|s| s.info.clone())
        .unwrap_or_default()
}

/// Telefonda açılan sayfa (Türkçe ve İngilizce).
const REMOTE_HTML: &str = include_str!("remote.html");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_pin_is_six_digits() {
        let p = random_pin();
        assert_eq!(p.len(), 6);
        assert!(p.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn pin_is_read_from_header_then_query() {
        let query = PinQuery {
            pin: Some("123456".into()),
        };
        let mut h = HeaderMap::new();
        assert_eq!(given_pin(&h, &PinQuery::default()), "");
        assert_eq!(given_pin(&h, &query), "123456");
        h.insert("x-pin", " 654321 ".parse().unwrap());
        assert_eq!(given_pin(&h, &query), "654321");
    }

    #[tokio::test]
    async fn guessing_the_pin_is_locked_out() {
        let sent = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = sent.clone();
        let state = ServerState {
            pin: "123456".into(),
            guard: Arc::default(),
            emitter: Arc::new(move |_| {
                counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }),
            sync_payload: Arc::new(Mutex::new(serde_json::json!({}))),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = build_router(state).into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, app).await });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let play = |pin: String| {
            client
                .post(format!("{base}/cmd"))
                .header("X-Pin", pin)
                .json(&serde_json::json!({"action": "play"}))
                .send()
        };

        // Sayfa PIN'siz açılır, komut yalnızca doğru PIN'le geçer.
        let page = client.get(&base).send().await.unwrap();
        assert_eq!(page.status(), 200);
        assert_eq!(page.headers()["cache-control"], "no-store");
        assert_eq!(play("123456".into()).await.unwrap().status(), 200);
        let ping = client.get(format!("{base}/ping?pin=123456"));
        assert_eq!(ping.send().await.unwrap().status(), 204);
        for i in 0..8 {
            assert_eq!(play(format!("00000{i}")).await.unwrap().status(), 403);
        }
        assert_eq!(play("123456".into()).await.unwrap().status(), 429);
        assert_eq!(sent.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn validates_remote_actions() {
        assert!(is_valid_action("play"));
        assert!(is_valid_action("pause"));
        assert!(is_valid_action("seek"));
        assert!(is_valid_action("volume"));
        assert!(is_valid_action("search"));
        assert!(is_valid_action("key"));
        assert!(!is_valid_action("reboot"));
    }

    #[test]
    fn validates_remote_keys() {
        for key in ["up", "down", "left", "right", "ok", "back", "playpause"] {
            assert!(is_valid_key(key), "{key}");
        }
        assert!(!is_valid_key("home"));
        assert!(!is_valid_key(""));
    }

    fn cmd(action: &str, query: Option<&str>, x: Option<f64>, y: Option<f64>) -> RemoteCommand {
        RemoteCommand {
            action: action.into(),
            value: None,
            query: query.map(Into::into),
            x,
            y,
        }
    }

    #[test]
    fn validates_mouse_and_text_commands() {
        assert!(is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(12.0),
            Some(-4.0)
        )));
        assert!(is_valid_command(&cmd("mouse", Some("click"), None, None)));
        assert!(is_valid_command(&cmd(
            "mouse",
            Some("scroll"),
            None,
            Some(80.0)
        )));
        assert!(!is_valid_command(&cmd("mouse", Some("drag"), None, None)));
        assert!(!is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(f64::NAN),
            None
        )));
        assert!(!is_valid_command(&cmd(
            "mouse",
            Some("move"),
            Some(1e9),
            None
        )));
        assert!(is_valid_command(&cmd("text", Some("ağ"), None, None)));
        assert!(!is_valid_command(&cmd("text", Some(""), None, None)));
        assert!(!is_valid_command(&cmd(
            "text",
            Some(&"a".repeat(501)),
            None,
            None
        )));
        assert!(is_valid_command(&cmd("key", Some("backspace"), None, None)));
        assert!(!is_valid_command(&cmd("key", None, None, None)));
    }
}
