//! Chromecast'e gönderme (Google Cast, CASTV2), masaüstünde ve Android'de.
//!
//! - Cihazlar yerel ağda mDNS ile bulunur (`_googlecast._tcp`).
//! - Cihazla 8009 portundan TLS üzerinden konuşulur. Mesajlar 4 baytlık
//!   uzunluk + küçük bir protobuf (`CastMessage`) zarfı içinde JSON taşır;
//!   zarf burada elle kodlanır, ayrı bir protobuf kütüphanesi gerekmez.
//! - Videoyu Google'ın varsayılan medya alıcısı (CC1AD845) oynatır. Adres,
//!   yerel aktarıcının ağa açılan, anahtarlı kapısıdır (proxy.rs → LAN).
//!
//! Bir gönderim sürerken bağlantı açık tutulur (kalp atışı), arayüz duraklat /
//! devam / durdur / sar komutlarını ve durum bilgisini bu oturum üzerinden alır.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, Mutex};
use tokio_rustls::rustls;

const SERVICE: &str = "_googlecast._tcp.local.";
const DEFAULT_RECEIVER: &str = "CC1AD845";
const NS_CONNECTION: &str = "urn:x-cast:com.google.cast.tp.connection";
const NS_HEARTBEAT: &str = "urn:x-cast:com.google.cast.tp.heartbeat";
const NS_RECEIVER: &str = "urn:x-cast:com.google.cast.receiver";
const NS_MEDIA: &str = "urn:x-cast:com.google.cast.media";
const SENDER: &str = "sender-0";
const RECEIVER: &str = "receiver-0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastDevice {
    pub id: String,
    pub name: String,
    pub model: String,
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CastStatus {
    pub active: bool,
    pub device: String,
    pub title: String,
    /// "PLAYING", "PAUSED", "BUFFERING", "IDLE" or "" before the first status.
    pub state: String,
    pub position: f64,
    pub duration: f64,
    /// Why the session ended, when it ended on its own.
    pub error: Option<String>,
}

/* ------------------------------------------------------------ discovery */

/// Looks for Cast devices on the local network: first mDNS for `wait_ms`
/// milliseconds, then, if nothing answered, a direct check of port 8009 on
/// every address of this device's /24 network. The second way is needed on
/// networks Windows treats as "public": its firewall drops the mDNS replies,
/// while an outgoing TCP connection is allowed.
pub async fn discover(wait_ms: u64) -> Result<Vec<CastDevice>, String> {
    let found = discover_mdns(wait_ms).await.unwrap_or_default();
    if !found.is_empty() {
        return Ok(found);
    }
    let scanned = scan_subnet().await;
    if scanned.is_empty() {
        // Report the mDNS error only when the fallback found nothing either.
        discover_mdns(0).await?;
    }
    Ok(scanned)
}

async fn discover_mdns(wait_ms: u64) -> Result<Vec<CastDevice>, String> {
    tokio::task::spawn_blocking(move || {
        let daemon =
            mdns_sd::ServiceDaemon::new().map_err(|e| format!("ağ taraması başlatılamadı: {e}"))?;
        let receiver = daemon.browse(SERVICE).map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + Duration::from_millis(wait_ms);
        let mut found: HashMap<String, CastDevice> = HashMap::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match receiver.recv_timeout(left) {
                Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                    let Some(addr) = info
                        .get_addresses()
                        .iter()
                        .find(|a| a.is_ipv4())
                        .or(info.get_addresses().iter().next())
                    else {
                        continue;
                    };
                    let prop =
                        |k: &str| info.get_property_val_str(k).unwrap_or_default().to_string();
                    let id = prop("id");
                    let name = prop("fn");
                    let key = if id.is_empty() {
                        info.get_fullname().to_string()
                    } else {
                        id.clone()
                    };
                    found.insert(
                        key.clone(),
                        CastDevice {
                            id: key,
                            name: if name.is_empty() {
                                info.get_hostname().trim_end_matches('.').to_string()
                            } else {
                                name
                            },
                            model: prop("md"),
                            host: addr.to_string(),
                            port: info.get_port(),
                        },
                    );
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let _ = daemon.shutdown();
        let mut list: Vec<CastDevice> = found.into_values().collect();
        list.sort_by_key(|a| a.name.to_lowercase());
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Tries port 8009 on every address of the local /24 network; for each that
/// answers, asks the device its name (`/setup/eureka_info` on port 8008).
async fn scan_subnet() -> Vec<CastDevice> {
    use futures::stream::{self, StreamExt};
    let Ok(me) = crate::transfer::lan_ipv4() else {
        return Vec::new();
    };
    let [a, b, c, mine] = me.octets();
    let open: Vec<std::net::Ipv4Addr> = stream::iter((1u8..=254).filter(|d| *d != mine))
        .map(|d| async move {
            let ip = std::net::Ipv4Addr::new(a, b, c, d);
            let ok = tokio::time::timeout(
                Duration::from_millis(500),
                tokio::net::TcpStream::connect((ip, 8009)),
            )
            .await
            .map(|r| r.is_ok())
            .unwrap_or(false);
            ok.then_some(ip)
        })
        .buffer_unordered(64)
        .filter_map(|ip| async move { ip })
        .collect()
        .await;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .no_proxy()
        .build();
    let mut list = Vec::new();
    for ip in open {
        let mut name = String::new();
        let mut model = String::new();
        if let Ok(client) = &client {
            if let Ok(resp) = client
                .get(format!(
                    "http://{ip}:8008/setup/eureka_info?params=name,device_info"
                ))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<Value>().await {
                    name = v["name"].as_str().unwrap_or_default().to_string();
                    model = v["device_info"]["model_name"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string();
                }
            }
        }
        list.push(CastDevice {
            id: ip.to_string(),
            name: if name.is_empty() {
                format!("Cast cihazı ({ip})")
            } else {
                name
            },
            model,
            host: ip.to_string(),
            port: 8009,
        });
    }
    list.sort_by_key(|x| x.name.to_lowercase());
    list
}

/* ------------------------------------------------- CastMessage framing */

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

fn put_str(out: &mut Vec<u8>, field: u64, s: &str) {
    put_varint(out, (field << 3) | 2);
    put_varint(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

/// `CastMessage { protocol_version=0, source_id, destination_id, namespace, payload_type=STRING, payload_utf8 }`.
fn encode(source: &str, destination: &str, namespace: &str, payload: &str) -> Vec<u8> {
    let mut msg = Vec::with_capacity(payload.len() + 96);
    put_varint(&mut msg, 1 << 3);
    put_varint(&mut msg, 0);
    put_str(&mut msg, 2, source);
    put_str(&mut msg, 3, destination);
    put_str(&mut msg, 4, namespace);
    put_varint(&mut msg, 5 << 3);
    put_varint(&mut msg, 0);
    put_str(&mut msg, 6, payload);
    let mut framed = (msg.len() as u32).to_be_bytes().to_vec();
    framed.extend_from_slice(&msg);
    framed
}

fn get_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    let mut shift = 0;
    loop {
        let b = *buf.get(*pos)?;
        *pos += 1;
        v |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(v);
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

struct Incoming {
    namespace: String,
    payload: Value,
}

fn decode(buf: &[u8]) -> Option<Incoming> {
    let mut pos = 0;
    let mut namespace = String::new();
    let mut payload = String::new();
    while pos < buf.len() {
        let key = get_varint(buf, &mut pos)?;
        match key & 7 {
            0 => {
                get_varint(buf, &mut pos)?;
            }
            2 => {
                let len = get_varint(buf, &mut pos)? as usize;
                let end = pos.checked_add(len)?;
                let bytes = buf.get(pos..end)?;
                pos = end;
                match key >> 3 {
                    4 => namespace = String::from_utf8_lossy(bytes).into_owned(),
                    6 => payload = String::from_utf8_lossy(bytes).into_owned(),
                    _ => {}
                }
            }
            _ => return None,
        }
    }
    Some(Incoming {
        namespace,
        payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
    })
}

/* ------------------------------------------------------------ TLS */

/// Cast devices present a self-signed certificate; the connection is only
/// used on the local network to the address the user picked.
#[derive(Debug)]
struct AcceptAnyCert(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

type TlsStream = tokio_rustls::client::TlsStream<tokio::net::TcpStream>;

async fn connect_tls(host: &str, port: u16) -> Result<TlsStream, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyCert(provider)))
        .with_no_client_auth();
    let ip: IpAddr = host
        .parse()
        .map_err(|_| format!("geçersiz cihaz adresi: {host}"))?;
    let tcp = tokio::time::timeout(
        Duration::from_secs(6),
        tokio::net::TcpStream::connect((ip, port)),
    )
    .await
    .map_err(|_| "Televizyona bağlanılamadı (zaman aşımı)".to_string())?
    .map_err(|e| format!("Televizyona bağlanılamadı: {e}"))?;
    let name = rustls::pki_types::ServerName::IpAddress(ip.into());
    tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|e| format!("Televizyonla güvenli bağlantı kurulamadı: {e}"))
}

async fn read_message(stream: &mut (impl AsyncRead + Unpin)) -> Result<Incoming, String> {
    let mut len = [0u8; 4];
    stream
        .read_exact(&mut len)
        .await
        .map_err(|e| e.to_string())?;
    let len = u32::from_be_bytes(len) as usize;
    if len > 1 << 20 {
        return Err("çok büyük mesaj".into());
    }
    let mut buf = vec![0u8; len];
    stream
        .read_exact(&mut buf)
        .await
        .map_err(|e| e.to_string())?;
    decode(&buf).ok_or_else(|| "çözülemeyen mesaj".into())
}

async fn send(
    stream: &mut (impl AsyncWrite + Unpin),
    dest: &str,
    ns: &str,
    payload: Value,
) -> Result<(), String> {
    stream
        .write_all(&encode(SENDER, dest, ns, &payload.to_string()))
        .await
        .map_err(|e| e.to_string())
}

/* ------------------------------------------------------------ session */

#[derive(Debug)]
pub enum Command {
    Play,
    Pause,
    Stop,
    Seek(f64),
}

struct Session {
    /// Tells a session that is still closing apart from the one that replaced it.
    id: u64,
    commands: mpsc::UnboundedSender<Command>,
}

static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);
/// The TV answers a ping every 5 s; after this much silence it is gone
/// (unplugged, off the network): TCP alone would take minutes to notice.
const SILENCE_LIMIT: Duration = Duration::from_secs(20);

static SESSION: Lazy<Mutex<Option<Session>>> = Lazy::new(|| Mutex::new(None));
static STATUS: Lazy<Arc<Mutex<CastStatus>>> =
    Lazy::new(|| Arc::new(Mutex::new(CastStatus::default())));

pub struct LoadRequest {
    pub url: String,
    pub content_type: String,
    pub title: String,
    pub poster: String,
    pub is_live: bool,
    pub start_at: f64,
}

/// Starts playback on `device` and keeps the session alive in the background.
pub async fn play(device: CastDevice, req: LoadRequest) -> Result<(), String> {
    stop().await;
    let mut stream = connect_tls(&device.host, device.port).await?;
    send(
        &mut stream,
        RECEIVER,
        NS_CONNECTION,
        json!({"type": "CONNECT"}),
    )
    .await?;
    send(
        &mut stream,
        RECEIVER,
        NS_RECEIVER,
        json!({"type": "LAUNCH", "appId": DEFAULT_RECEIVER, "requestId": 1}),
    )
    .await?;

    // Wait for the media receiver app to come up and tell us where to talk to it.
    let (transport, app_session) = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let msg = read_message(&mut stream).await?;
            match msg.namespace.as_str() {
                NS_HEARTBEAT if msg.payload["type"] == "PING" => {
                    send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PONG"})).await?;
                }
                NS_RECEIVER if msg.payload["type"] == "RECEIVER_STATUS" => {
                    let app = msg.payload["status"]["applications"]
                        .as_array()
                        .and_then(|apps| {
                            apps.iter()
                                .find(|a| a["appId"] == DEFAULT_RECEIVER)
                                .cloned()
                        });
                    let transport = app.as_ref().and_then(|a| a["transportId"].as_str());
                    if let (Some(a), Some(t)) = (&app, transport) {
                        let session = a["sessionId"].as_str().unwrap_or(t);
                        return Ok::<_, String>((t.to_string(), session.to_string()));
                    }
                }
                NS_RECEIVER if msg.payload["type"] == "LAUNCH_ERROR" => {
                    return Err(format!(
                        "Televizyon oynatıcıyı açmadı: {}",
                        msg.payload["reason"]
                    ));
                }
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| "Televizyon yanıt vermedi".to_string())??;

    send(
        &mut stream,
        &transport,
        NS_CONNECTION,
        json!({"type": "CONNECT"}),
    )
    .await?;
    send(
        &mut stream,
        &transport,
        NS_MEDIA,
        json!({
            "type": "LOAD",
            "requestId": 2,
            "autoplay": true,
            "currentTime": req.start_at.max(0.0),
            "media": {
                "contentId": req.url,
                "contentType": req.content_type,
                "streamType": if req.is_live { "LIVE" } else { "BUFFERED" },
                "metadata": {
                    "metadataType": 0,
                    "title": req.title,
                    "images": if req.poster.is_empty() { json!([]) } else { json!([{"url": req.poster}]) },
                },
            },
        }),
    )
    .await?;

    let (tx, rx) = mpsc::unbounded_channel();
    let id = begin_session(tx, &device.name, &req.title).await;
    tokio::spawn(run_session(stream, id, transport, app_session, rx));
    Ok(())
}

/// Makes a new session the current one and resets the status.
async fn begin_session(commands: mpsc::UnboundedSender<Command>, device: &str, title: &str) -> u64 {
    let id = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
    let mut session = SESSION.lock().await;
    *session = Some(Session { id, commands });
    *STATUS.lock().await = CastStatus {
        active: true,
        device: device.to_string(),
        title: title.to_string(),
        ..Default::default()
    };
    id
}

/// Changes the status, unless another session has taken over since.
async fn update_status(id: u64, change: impl FnOnce(&mut CastStatus)) {
    let session = SESSION.lock().await;
    if session.as_ref().is_some_and(|s| s.id == id) {
        change(&mut *STATUS.lock().await);
    }
}

/// Marks session `id` as over, unless another one has taken over since.
async fn end_session(id: u64, error: Option<String>) {
    let mut session = SESSION.lock().await;
    if session.as_ref().is_some_and(|s| s.id == id) {
        *session = None;
        let mut s = STATUS.lock().await;
        s.active = false;
        s.error = error;
    }
}

/// Runs the session until the TV or the user ends it.
async fn run_session<S>(
    stream: S,
    id: u64,
    transport: String,
    app_session: String,
    commands: mpsc::UnboundedReceiver<Command>,
) where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    // Messages are read in a task of their own. Reading one takes several
    // steps, and a timer or command arriving in between would drop a half-read
    // message and leave the stream out of step.
    let (mut reader, writer) = tokio::io::split(stream);
    let (tx, incoming) = mpsc::channel(32);
    let reading = tokio::spawn(async move {
        while let Ok(msg) = read_message(&mut reader).await {
            if tx.send(msg).await.is_err() {
                return;
            }
        }
    });
    let error = drive_session(writer, id, &transport, &app_session, incoming, commands).await;
    reading.abort();
    end_session(id, error).await;
}

/// Answers heartbeats, forwards commands and keeps `STATUS` current. Returns
/// when the session is over, with the reason when it ended on its own.
async fn drive_session(
    mut stream: impl AsyncWrite + Unpin,
    id: u64,
    transport: &str,
    app_session: &str,
    mut incoming: mpsc::Receiver<Incoming>,
    mut commands: mpsc::UnboundedReceiver<Command>,
) -> Option<String> {
    let lost = || Some("Televizyonla bağlantı koptu".to_string());
    let mut media_session: Option<i64> = None;
    let mut request_id = 10;
    let mut ping = tokio::time::interval(Duration::from_secs(5));
    let mut poll = tokio::time::interval(Duration::from_secs(2));
    let mut loaded = false;
    let mut last_heard = Instant::now();
    loop {
        tokio::select! {
            msg = incoming.recv() => {
                let Some(msg) = msg else { return lost() };
                last_heard = Instant::now();
                match msg.namespace.as_str() {
                    NS_HEARTBEAT if msg.payload["type"] == "PING" => {
                        let _ = send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PONG"})).await;
                    }
                    NS_MEDIA => match msg.payload["type"].as_str() {
                        Some("MEDIA_STATUS") => {
                            let Some(st) = msg.payload["status"].as_array().and_then(|a| a.first()) else {
                                continue;
                            };
                            media_session = st["mediaSessionId"].as_i64().or(media_session);
                            let state = st["playerState"].as_str().unwrap_or("").to_string();
                            let is_over = state == "IDLE" && loaded;
                            loaded |= state != "IDLE";
                            update_status(id, |s| {
                                if let Some(t) = st["currentTime"].as_f64() { s.position = t; }
                                if let Some(d) = st["media"]["duration"].as_f64() { s.duration = d; }
                                if !is_over { s.state = state; }
                            }).await;
                            if is_over {
                                return (st["idleReason"] == "ERROR")
                                    .then(|| "Televizyon bu yayını oynatamadı".to_string());
                            }
                        }
                        Some("LOAD_FAILED") | Some("LOAD_CANCELLED") | Some("INVALID_REQUEST") => {
                            return Some("Televizyon bu yayını açamadı".into());
                        }
                        _ => {}
                    },
                    NS_CONNECTION if msg.payload["type"] == "CLOSE" => return None,
                    _ => {}
                }
            }
            cmd = commands.recv() => {
                request_id += 1;
                let (action, seconds) = match cmd {
                    Some(Command::Play) => ("PLAY", None),
                    Some(Command::Pause) => ("PAUSE", None),
                    Some(Command::Seek(t)) => ("SEEK", Some(t)),
                    Some(Command::Stop) | None => {
                        // Before the video has loaded there is no media session to
                        // stop yet: the receiver app itself is closed instead.
                        let _ = match media_session {
                            Some(m) => send(&mut stream, transport, NS_MEDIA, json!({"type": "STOP", "mediaSessionId": m, "requestId": request_id})).await,
                            None => send(&mut stream, RECEIVER, NS_RECEIVER, json!({"type": "STOP", "sessionId": app_session, "requestId": request_id})).await,
                        };
                        let _ = send(&mut stream, RECEIVER, NS_CONNECTION, json!({"type": "CLOSE"})).await;
                        return None;
                    }
                };
                let Some(m) = media_session else { continue };
                let mut payload = json!({"type": action, "mediaSessionId": m, "requestId": request_id});
                if let Some(t) = seconds {
                    payload["currentTime"] = json!(t);
                }
                let _ = send(&mut stream, transport, NS_MEDIA, payload).await;
            }
            _ = ping.tick() => {
                if last_heard.elapsed() > SILENCE_LIMIT
                    || send(&mut stream, RECEIVER, NS_HEARTBEAT, json!({"type": "PING"})).await.is_err()
                {
                    return lost();
                }
            }
            _ = poll.tick() => {
                request_id += 1;
                let _ = send(&mut stream, transport, NS_MEDIA, json!({"type": "GET_STATUS", "requestId": request_id})).await;
            }
        }
    }
}

pub async fn command(cmd: Command) -> Result<(), String> {
    let guard = SESSION.lock().await;
    let session = guard
        .as_ref()
        .ok_or("Şu an televizyona gönderilen bir şey yok")?;
    session
        .commands
        .send(cmd)
        .map_err(|_| "Oturum kapanmış".to_string())
}

pub async fn stop() {
    let mut session = SESSION.lock().await;
    if let Some(s) = session.take() {
        let _ = s.commands.send(Command::Stop);
        STATUS.lock().await.active = false;
    }
}

pub async fn status() -> CastStatus {
    STATUS.lock().await.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let framed = encode(
            SENDER,
            RECEIVER,
            NS_RECEIVER,
            r#"{"type":"GET_STATUS","requestId":1}"#,
        );
        let len = u32::from_be_bytes([framed[0], framed[1], framed[2], framed[3]]) as usize;
        assert_eq!(len, framed.len() - 4);
        let msg = decode(&framed[4..]).unwrap();
        assert_eq!(msg.namespace, NS_RECEIVER);
        assert_eq!(msg.payload["type"], "GET_STATUS");
    }

    #[test]
    fn broken_length_is_refused() {
        // Field 4, length 2^63: must not overflow.
        let mut msg = Vec::new();
        put_varint(&mut msg, (4 << 3) | 2);
        put_varint(&mut msg, u64::MAX);
        assert!(decode(&msg).is_none());
    }

    /// The next message the fake TV gets in namespace `ns`.
    async fn next_in(tv: &mut (impl AsyncRead + Unpin), ns: &str) -> Value {
        loop {
            let msg = read_message(tv).await.unwrap();
            if msg.namespace == ns && msg.payload["type"] != "GET_STATUS" {
                return msg.payload;
            }
        }
    }

    // One test: the session and its status are shared by the whole process.
    #[tokio::test]
    async fn session_life() {
        async fn start() -> (tokio::io::DuplexStream, tokio::task::JoinHandle<()>) {
            let (app, tv) = tokio::io::duplex(64 * 1024);
            let (tx, rx) = mpsc::unbounded_channel();
            let id = begin_session(tx, "Salon", "Sintel").await;
            let run = tokio::spawn(run_session(app, id, "t-1".into(), "s-1".into(), rx));
            (tv, run)
        }

        // Stop before the video has loaded closes the receiver app.
        let (mut tv, run) = start().await;
        command(Command::Stop).await.unwrap();
        let sent = next_in(&mut tv, NS_RECEIVER).await;
        assert_eq!(sent["type"], "STOP");
        assert_eq!(sent["sessionId"], "s-1");
        run.await.unwrap();
        assert!(!status().await.active);
        assert!(command(Command::Play).await.is_err());

        // A message that arrives in pieces survives the timers in between.
        let (mut tv, run) = start().await;
        let playing = encode(
            RECEIVER,
            SENDER,
            NS_MEDIA,
            r#"{"type":"MEDIA_STATUS","status":[{"mediaSessionId":7,"playerState":"PLAYING","currentTime":42.5,"media":{"duration":900}}]}"#,
        );
        tv.write_all(&playing[..30]).await.unwrap();
        tokio::time::sleep(Duration::from_millis(2100)).await;
        tv.write_all(&playing[30..]).await.unwrap();
        for _ in 0..100 {
            if status().await.state == "PLAYING" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let now = status().await;
        assert_eq!((now.position, now.duration), (42.5, 900.0));
        command(Command::Seek(60.0)).await.unwrap();
        let seek = next_in(&mut tv, NS_MEDIA).await;
        assert_eq!(
            (&seek["type"], &seek["mediaSessionId"]),
            (&json!("SEEK"), &json!(7))
        );

        // Replacing a session: the old one closing leaves the new one alone.
        stop().await;
        let (tv2, run2) = start().await;
        run.await.unwrap();
        assert!(status().await.active);

        // The TV going away is reported.
        drop(tv2);
        run2.await.unwrap();
        let gone = status().await;
        assert!(!gone.active && gone.error.is_some());
    }
}
