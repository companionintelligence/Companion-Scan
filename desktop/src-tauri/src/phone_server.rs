//! The Scan web client, served to phones on the same network by the desktop app, over HTTPS (a browser gives a page the
//! camera and WebXR only in a secure context). The pages and the AR engine come from the app (`web/` in its resources,
//! built by scripts/native/build-web.mjs served); every other request goes on to the Scan server the app is set to, so a
//! phone needs no way to that server but this machine.
//!
//! Off until the editor asks for it (src/viewer/phone-server.ts), and gone when the app quits. The app's own sign-in is
//! never added to what a phone asks: a phone has only what its own link gives it.
//!
//! What keeps another web page out: the Host a request names must be an IP address, localhost or this machine's name (a
//! page on a name its owner points here does not pass), and a request that says where it comes from (Origin) must come
//! from this server's own page. The Origin is then not passed on, so the Scan server takes the request as it takes one
//! from no page at all.

use std::collections::BTreeSet;
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tokio::sync::Mutex;

use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode, Uri};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::client::legacy::{connect::HttpConnector, Client};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use serde::Serialize;
use tauri::{Manager, Url};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_rustls::rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use tokio_rustls::rustls::{self, crypto::CryptoProvider};
use tokio_rustls::TlsAcceptor;

/// The port asked for first; the next few are tried when it is taken.
const PORT: u16 = 8443;
const PORTS_TRIED: u16 = 10;
const CERTIFICATE_DAYS: u64 = 397;
/// The certificate is made again when it has less than this left.
const RENEW_WITHIN_DAYS: u64 = 30;

type Body = BoxBody<Bytes, hyper::Error>;
type Upstream = Client<HttpsConnector<HttpConnector>, Incoming>;

/// What the editor is told: where phones open the scanner, and where their requests go.
#[derive(Clone, Serialize)]
pub struct Status {
    urls: Vec<String>,
    port: u16,
    server: String,
}

struct Running {
    status: Status,
    stop: watch::Sender<bool>,
    listener: tokio::task::JoinHandle<()>,
}

impl Running {
    async fn shutdown(self) {
        let _ = self.stop.send(true);
        // Wait until accept_loop has dropped its socket before probing the same port.
        let _ = self.listener.await;
    }
}

#[derive(Default)]
pub struct PhoneServer(Mutex<Option<Running>>);

struct State {
    web: PathBuf,
    upstream: Url,
    /// This machine's own names, in lower case.
    names: Vec<String>,
    client: Upstream,
}

// ── The Scan server's address ──────────────────────────────────────────────

/// The address requests are passed on to: an https origin, or http to this machine alone (a server run beside the app).
fn upstream_origin(address: &str) -> Result<Url, String> {
    let url = Url::parse(address).map_err(|_| "The Scan server address is not a web address.".to_string())?;
    let local = matches!(url.host_str(), Some("localhost") | Some("127.0.0.1") | Some("[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("The Scan server must be https, or http on this computer.".into());
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err("The Scan server address is not a web address.".into());
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err("The Scan server address must have no path.".into());
    }
    Ok(url)
}

/// `host` or `host:port` of an origin, as a Host header carries it.
fn authority(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

// ── Who may ask ────────────────────────────────────────────────────────────

/// The name in a Host header, without its port or an IPv6 address's brackets, in lower case.
fn host_name(host: &str) -> Option<String> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let name = if let Some(rest) = host.strip_prefix('[') {
        let (address, after) = rest.split_once(']')?;
        if !(after.is_empty() || after.strip_prefix(':').is_some_and(|p| p.parse::<u16>().is_ok())) {
            return None;
        }
        address.to_string()
    } else {
        match host.rsplit_once(':') {
            Some((name, port)) if port.parse::<u16>().is_ok() => name.to_string(),
            Some(_) => return None,
            None => host.clone(),
        }
    };
    (!name.is_empty()).then_some(name)
}

/// An IP address, localhost, or this machine's own name: a page cannot be served from one of these and then point it at
/// this machine, as DNS rebinding does with a name of its own.
fn host_allowed(host: &str, names: &[String]) -> bool {
    let Some(name) = host_name(host) else { return false };
    name.parse::<IpAddr>().is_ok() || name == "localhost" || name.ends_with(".localhost") || names.contains(&name)
}

/// A request that names its page must name this server's own, at the very address it asked.
fn origin_allowed(origin: Option<&str>, host: &str) -> bool {
    origin.is_none_or(|origin| origin.eq_ignore_ascii_case(&format!("https://{host}")))
}

// ── The app's own pages ────────────────────────────────────────────────────

fn percent_decoded(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file of the bundle a path asks for, or None when it is not one (and the request is the Scan server's). A path that
/// would leave the bundle is none of it.
fn bundled_file(web: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decoded(url_path)?;
    if decoded.contains('\0') || decoded.contains('\\') || decoded.contains(':') {
        return None;
    }
    // The editor's address, as the Scan server rewrites it (server/wp-a-static.ts).
    let wanted = match decoded.as_str() {
        "/" => "/index.html",
        "/editor" | "/editor/" => "/viewer.html",
        other => other,
    };
    let mut file = web.to_path_buf();
    for part in wanted.split('/').filter(|part| !part.is_empty() && *part != ".") {
        if part == ".." {
            return None;
        }
        file.push(part);
    }
    file.is_file().then_some(file)
}

fn content_type(file: &Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()).unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed()
}

fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut response = Response::new(full(text));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    response
}

/// The file, cached as the Scan server caches it (server/main.ts). hyper sends no body for a HEAD request.
///
/// Only this server's own pages may show a file of the bundle in a frame, as the Scan server answers for its pages
/// (server/wp-a-static.ts). A page on another site could otherwise frame the scanner on a phone that has accepted this
/// server's certificate and steer its taps. Nothing frames these pages: a phone opens them as the whole page, and the
/// app's window never shows this server (main.rs, is_app_page). Every file gets the two headers, not only those named
/// .html, so no spelling of a page's name leaves it out: `/INDEX.HTML` opens index.html on a disk that ignores case.
/// `X-Frame-Options` is for a browser that predates `frame-ancestors`. The pairing page is not in the bundle
/// (scripts/native/build-web.mjs builds it with no PWA), so a request for it goes on to the Scan server, and that
/// server's own rule for it comes back with it.
async fn serve_file(file: PathBuf) -> Response<Body> {
    let Ok(bytes) = tokio::fs::read(&file).await else {
        return plain(StatusCode::NOT_FOUND, "Not found");
    };
    let cache = if file.extension().is_some_and(|e| e == "html") { "no-cache" } else { "public, max-age=86400" };
    let mut response = Response::new(full(bytes));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type(&file)));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("frame-ancestors 'self'"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    response
}

// ── Everything else goes to the Scan server ────────────────────────────────

const HOP_BY_HOP: [&str; 8] =
    ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

fn remove_hop_by_hop(headers: &mut HeaderMap) {
    // What `Connection` names is hop-by-hop too.
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    for name in named {
        headers.remove(name);
    }
    for name in HOP_BY_HOP {
        headers.remove(name);
    }
}

fn is_websocket(headers: &HeaderMap) -> bool {
    headers.get(header::UPGRADE).is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"))
}

/// The header the X-Forwarded-For a caller sent goes on in, as Vite's proxy passes it (vite.config.ts,
/// moveClientForwarding; CALLER_FORWARDED_FOR in server/forwarded.ts).
const CALLER_FORWARDED_FOR: &str = "x-scan-caller-forwarded-for";

/// The forwarding headers a caller may send, which this server replaces with its own.
const CALLER_FORWARDING: [&str; 5] =
    ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port"];

/// The headers that name the caller's client or mark it as from the internet, passed on as sent (forwarded_headers):
/// X-Real-IP and the ones a Cloudflare tunnel's edge and Tailscale Funnel add. Kept even when Connection names them.
const NAMES_THE_CLIENT: [&str; 4] = ["x-real-ip", "cf-connecting-ip", "cf-ray", "tailscale-funnel-request"];

/// The headers the Scan server gets: the phone's, without its page's Origin, with this server's forwarding headers in
/// place of the caller's.
///
/// X-Forwarded-For is the address that connected here alone, so a caller the Scan server does not list as a proxy
/// cannot choose the address it counts sign-in attempts against or names on the approval page. Appending this address
/// to the caller's list would let a relay on this machine that writes no list of its own (`ssh -R`) do just that.
/// What the caller sent as X-Forwarded-For goes on in CALLER_FORWARDED_FOR, and X-Real-IP goes on as sent: a tunnel
/// on this machine in front of this server (ngrok, Caddy) names its internet client there, and with
/// SCAN_REQUIRE_AUTH=public the Scan server reads both to refuse that client (server/public_gate.ts). The headers
/// Cloudflare and Tailscale Funnel mark their requests with go on untouched for the same reason.
fn forwarded_headers(mut headers: HeaderMap, upstream: &Url, host: &str, peer: IpAddr) -> HeaderMap {
    let websocket = is_websocket(&headers);
    // The client a caller names is read before the headers its Connection names go. A proxy that passes its own
    // client's Connection on (nginx with `proxy_set_header Connection $http_connection`) would otherwise let that client
    // name X-Forwarded-For and X-Real-IP there, drop them here and pass for this machine.
    // Every line of the caller's list, in order, joined as one list.
    let sent: Vec<&[u8]> = headers.get_all("x-forwarded-for").iter().map(HeaderValue::as_bytes).collect();
    let caller = HeaderValue::from_bytes(&sent.join(&b", "[..]))
        .ok()
        .filter(|list| list.as_bytes().iter().any(|byte| !byte.is_ascii_whitespace()));
    let named: Vec<(&'static str, Vec<HeaderValue>)> =
        NAMES_THE_CLIENT.iter().map(|&name| (name, headers.get_all(name).iter().cloned().collect())).collect();
    remove_hop_by_hop(&mut headers);
    for (name, values) in named {
        headers.remove(name);
        for value in values {
            headers.append(name, value);
        }
    }
    headers.remove(CALLER_FORWARDED_FOR);
    for name in ["origin"].into_iter().chain(CALLER_FORWARDING) {
        headers.remove(name);
    }
    if let Some(caller) = caller {
        headers.insert(CALLER_FORWARDED_FOR, caller);
    }
    if websocket {
        headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
        headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    }
    let mut set = |name: &'static str, value: &str| {
        if let Ok(value) = HeaderValue::from_str(value) {
            headers.insert(name, value);
        }
    };
    set("host", &authority(upstream));
    set("x-forwarded-for", &peer.to_string());
    set("x-forwarded-host", host);
    set("x-forwarded-proto", "https");
    headers
}

/// A redirect the Scan server names by its own address comes back to this server instead.
fn local_location(location: &str, upstream: &Url, host: &str) -> Option<String> {
    let origin = upstream.origin().ascii_serialization();
    let rest = location.strip_prefix(&origin)?;
    (rest.is_empty() || rest.starts_with('/') || rest.starts_with('?')).then(|| format!("https://{host}{rest}"))
}

async fn forward(state: &State, mut request: Request<Incoming>, host: &str, peer: IpAddr) -> Response<Body> {
    let path = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let target = format!("{}{}", state.upstream.origin().ascii_serialization(), path);
    let Ok(uri) = target.parse::<Uri>() else {
        return plain(StatusCode::BAD_REQUEST, "Bad request");
    };
    let phone_side = is_websocket(request.headers()).then(|| hyper::upgrade::on(&mut request));
    *request.uri_mut() = uri;
    *request.version_mut() = hyper::Version::HTTP_11;
    let headers = std::mem::take(request.headers_mut());
    *request.headers_mut() = forwarded_headers(headers, &state.upstream, host, peer);

    let mut response = match state.client.request(request).await {
        Ok(response) => response,
        Err(err) => {
            eprintln!("[phone server] the Scan server did not answer: {err}");
            return plain(StatusCode::BAD_GATEWAY, "The Scan server did not answer.");
        }
    };
    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        let Some(phone_side) = phone_side else {
            return plain(StatusCode::BAD_GATEWAY, "The Scan server switched protocols unasked.");
        };
        let server_side = hyper::upgrade::on(&mut response);
        tokio::spawn(async move {
            let (Ok(phone), Ok(server)) = (phone_side.await, server_side.await) else { return };
            let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(phone), &mut TokioIo::new(server)).await;
        });
        let (parts, _) = response.into_parts();
        return Response::from_parts(parts, full(Bytes::new()));
    }
    remove_hop_by_hop(response.headers_mut());
    let location = response.headers().get(header::LOCATION).and_then(|v| v.to_str().ok());
    if let Some(local) = location.and_then(|l| local_location(l, &state.upstream, host)) {
        if let Ok(value) = HeaderValue::from_str(&local) {
            response.headers_mut().insert(header::LOCATION, value);
        }
    }
    response.map(|body| body.boxed())
}

async fn handle(state: Arc<State>, peer: IpAddr, request: Request<Incoming>) -> Response<Body> {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .filter(|host| host_allowed(host, &state.names));
    let Some(host) = host else {
        return plain(StatusCode::MISDIRECTED_REQUEST, "This server does not answer to that name.");
    };
    let origin = request.headers().get(header::ORIGIN).map(|v| v.to_str().unwrap_or("?"));
    if !origin_allowed(origin, &host) {
        return plain(StatusCode::FORBIDDEN, "Forbidden origin");
    }
    let method = request.method().clone();
    if (method == Method::GET || method == Method::HEAD) && !is_websocket(request.headers()) {
        if let Some(file) = bundled_file(&state.web, request.uri().path()) {
            return serve_file(file).await;
        }
    }
    forward(&state, request, &host, peer).await
}

// ── Addresses and the certificate ──────────────────────────────────────────

/// Addresses a phone might reach this machine at, the likeliest first: a home or office network, then a VPN's.
fn lan_order(address: &Ipv4Addr) -> Option<u8> {
    let o = address.octets();
    if address.is_loopback() || address.is_link_local() || address.is_unspecified() {
        None
    } else if o[0] == 192 && o[1] == 168 {
        Some(0)
    } else if o[0] == 10 {
        Some(1)
    } else if o[0] == 172 && (16..32).contains(&o[1]) {
        Some(2)
    } else if o[0] == 100 && (64..128).contains(&o[1]) {
        Some(3)
    } else {
        Some(4)
    }
}

/// The addresses offered, from each adapter's address and whether it has a hardware address. The first one goes into the QR
/// code. By its range alone that could be a virtual switch's (Hyper-V, VirtualBox), which no phone reaches, so the adapter
/// this machine goes online with comes before the rest. A VPN's tunnel has no hardware address, and keeps its place. A VPN
/// whose adapter has one (OpenVPN's TAP, AnyConnect) cannot be told from a card, and comes first while all traffic takes it.
fn offered(adapters: &[(Ipv4Addr, bool)], online: Option<Ipv4Addr>) -> Vec<Ipv4Addr> {
    let mut found: Vec<(u8, Ipv4Addr)> =
        adapters.iter().filter_map(|(address, _)| lan_order(address).map(|order| (order, *address))).collect();
    found.sort();
    found.dedup();
    let mut addresses: Vec<Ipv4Addr> = found.into_iter().map(|(_, address)| address).collect();
    let card = online.filter(|address| adapters.contains(&(*address, true)));
    if let Some(at) = addresses.iter().position(|address| Some(*address) == card) {
        addresses[..=at].rotate_right(1);
    }
    addresses
}

/// The address this machine goes online from. Connecting a UDP socket only looks up the route: nothing is sent, and
/// 192.0.2.1 is an address kept for examples (RFC 5737).
fn online_address() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(address) => Some(address),
        IpAddr::V6(_) => None,
    }
}

fn lan_addresses() -> Vec<Ipv4Addr> {
    let adapters: Vec<(Ipv4Addr, bool)> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(address) => Some((address, interface.mac_addr.is_some())),
            IpAddr::V6(_) => None,
        })
        .collect();
    offered(&adapters, online_address())
}

fn machine_names() -> Vec<String> {
    let name = gethostname::gethostname().to_string_lossy().trim().trim_end_matches('.').to_ascii_lowercase();
    let label = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '.';
    if name.is_empty() || !name.chars().all(label) {
        return Vec::new();
    }
    if name.contains('.') {
        vec![name]
    } else {
        vec![format!("{name}.local"), name]
    }
}

/// The names the certificate carries: this machine by its names and addresses.
fn certificate_names(names: &[String], addresses: &[Ipv4Addr]) -> BTreeSet<String> {
    ["localhost", "127.0.0.1", "::1"]
        .into_iter()
        .map(str::to_string)
        .chain(names.iter().cloned())
        .chain(addresses.iter().map(Ipv4Addr::to_string))
        .collect()
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Kept {
    names: BTreeSet<String>,
    /// Seconds since 1970.
    expires: u64,
}

fn seconds(time: SystemTime) -> u64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The self-signed certificate kept in `dir`, made again when it is near its end, lacks a name or cannot be used: the three
/// files are written one after another, and an app that ends in between leaves a certificate without its key. Kept so that a
/// phone's exception for it holds from one run to the next.
fn certificate(dir: &Path, names: &BTreeSet<String>, now: SystemTime) -> Result<(String, String), String> {
    let (cert_file, key_file, kept_file) = (dir.join("cert.pem"), dir.join("key.pem"), dir.join("certificate.json"));
    let kept = std::fs::read(&kept_file).ok().and_then(|bytes| serde_json::from_slice::<Kept>(&bytes).ok());
    if let Some(kept) = kept {
        let fresh = kept.expires > seconds(now) + RENEW_WITHIN_DAYS * 86_400;
        if fresh && names.is_subset(&kept.names) {
            if let (Ok(cert), Ok(key)) = (std::fs::read_to_string(&cert_file), std::fs::read_to_string(&key_file)) {
                if acceptor(&cert, &key).is_ok() {
                    return Ok((cert, key));
                }
            }
        }
    }
    let problem = |err: &dyn std::fmt::Display| format!("The certificate could not be made: {err}");
    let key = rcgen::KeyPair::generate().map_err(|e| problem(&e))?;
    let mut params = rcgen::CertificateParams::new(names.iter().cloned().collect::<Vec<_>>()).map_err(|e| problem(&e))?;
    params.distinguished_name.push(rcgen::DnType::CommonName, "Companion Scan");
    params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ServerAuth];
    let expires = now + Duration::from_secs(CERTIFICATE_DAYS * 86_400 - 86_400);
    params.not_before = (now - Duration::from_secs(86_400)).into();
    params.not_after = expires.into();
    let cert = params.self_signed(&key).map_err(|e| problem(&e))?;
    let (cert, key) = (cert.pem(), key.serialize_pem());
    std::fs::create_dir_all(dir).map_err(|e| problem(&e))?;
    // The names go first and come back last: they must never describe another pair than the one beside them.
    match std::fs::remove_file(&kept_file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(problem(&e)),
        _ => {}
    }
    std::fs::write(&cert_file, &cert).map_err(|e| problem(&e))?;
    write_private(&key_file, &key).map_err(|e| problem(&e))?;
    let kept = Kept { names: names.clone(), expires: seconds(expires) };
    std::fs::write(&kept_file, serde_json::to_vec(&kept).map_err(|e| problem(&e))?).map_err(|e| problem(&e))?;
    Ok((cert, key))
}

fn write_private(file: &Path, text: &str) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    std::io::Write::write_all(&mut options.open(file)?, text.as_bytes())
}

// ── The server ─────────────────────────────────────────────────────────────

/// ring rather than aws-lc-rs, which would add a C toolchain's work to every platform's build. rustls marks it
/// deprecated for having no post-quantum key exchange, which this server, on the local network, does without.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn acceptor(cert: &str, key: &str) -> Result<TlsAcceptor, String> {
    let problem = |err: &dyn std::fmt::Display| format!("The certificate could not be used: {err}");
    let chain = CertificateDer::pem_slice_iter(cert.as_bytes()).collect::<Result<Vec<_>, _>>().map_err(|e| problem(&e))?;
    let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).map_err(|e| problem(&e))?;
    let config = rustls::ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|e| problem(&e))?
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .map_err(|e| problem(&e))?;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

fn upstream_client() -> Result<Upstream, String> {
    let https = HttpsConnectorBuilder::new()
        .with_provider_and_native_roots(provider())
        .map_err(|e| format!("This computer's trusted certificates could not be read: {e}"))?
        .https_or_http()
        .enable_http1()
        .build();
    Ok(Client::builder(TokioExecutor::new()).build(https))
}

/// Whether something else already answers `port` at one of these addresses, as `tailscale serve` does at a
/// tailnet's. Listening on every address still succeeds beside it, and the address offered would reach it.
fn held(addresses: &[Ipv4Addr], port: u16) -> bool {
    addresses.iter().any(
        |address| matches!(std::net::TcpListener::bind((*address, port)), Err(e) if e.kind() == std::io::ErrorKind::AddrInUse),
    )
}

async fn bind(first: u16, addresses: &[Ipv4Addr]) -> Result<TcpListener, String> {
    for port in (first..first.saturating_add(PORTS_TRIED)).chain([0]) {
        if port != 0 && held(addresses, port) {
            continue;
        }
        if let Ok(listener) = TcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))).await {
            return Ok(listener);
        }
    }
    Err("No port could be opened for phones.".into())
}

async fn accept_loop(listener: TcpListener, tls: TlsAcceptor, state: Arc<State>, mut stop: watch::Receiver<bool>) {
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            _ = stop.changed() => return,
        };
        let Ok((stream, peer)) = accepted else { continue };
        let (tls, state, mut stop) = (tls.clone(), state.clone(), stop.clone());
        tokio::spawn(async move {
            let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_secs(15), tls.accept(stream)).await else { return };
            let service = service_fn(move |request| {
                let state = state.clone();
                async move { Ok::<_, Infallible>(handle(state, peer.ip(), request).await) }
            });
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(60))
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::select! {
                _ = connection => {}
                _ = stop.changed() => {}
            }
        });
    }
}

/// Starts serving `web` over HTTPS, passing other requests to `server`.
async fn start(web: PathBuf, certificates: PathBuf, server: &str, port: u16) -> Result<Running, String> {
    let upstream = upstream_origin(server)?;
    if !web.join("index.html").is_file() {
        return Err("This build of the app carries no phone scanner.".into());
    }
    let names = machine_names();
    let addresses = lan_addresses();
    let (cert, key) = certificate(&certificates, &certificate_names(&names, &addresses), SystemTime::now())?;
    let tls = acceptor(&cert, &key)?;
    let listener = bind(port, &addresses).await?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let state = Arc::new(State { web, upstream: upstream.clone(), names, client: upstream_client()? });
    let (stop, stopped) = watch::channel(false);
    let listener = tokio::spawn(accept_loop(listener, tls, state, stopped));
    let urls = addresses.iter().map(|address| format!("https://{address}:{port}")).collect();
    Ok(Running { status: Status { urls, port, server: upstream.origin().ascii_serialization() }, stop, listener })
}

// ── The editor's commands ──────────────────────────────────────────────────

#[tauri::command]
pub async fn phone_server_start(app: tauri::AppHandle, server: String) -> Result<Status, String> {
    let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let state = app.state::<PhoneServer>();
    // Serialize concurrent re-pairing and Stop calls, including the actual socket close.
    let mut slot = state.0.lock().await;
    if let Some(previous) = slot.take() {
        previous.shutdown().await;
    }
    let running = start(resources.join("web"), data.join("phone-server"), &server, PORT).await?;
    let status = running.status.clone();
    *slot = Some(running);
    Ok(status)
}

#[tauri::command]
pub async fn phone_server_stop(state: tauri::State<'_, PhoneServer>) -> Result<(), String> {
    let mut slot = state.0.lock().await;
    if let Some(running) = slot.take() {
        running.shutdown().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn phone_server_status(state: tauri::State<'_, PhoneServer>) -> Result<Option<Status>, String> {
    Ok(state.0.lock().await.as_ref().map(|running| running.status.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_scan_server_is_https_or_this_computer() {
        assert!(upstream_origin("https://scan.example.ts.net").is_ok());
        assert!(upstream_origin("https://scan.example.ts.net:5173/").is_ok());
        assert!(upstream_origin("http://localhost:8000").is_ok());
        assert!(upstream_origin("http://127.0.0.1:8000").is_ok());
        assert!(upstream_origin("http://192.168.1.4:8000").is_err());
        assert!(upstream_origin("https://scan.example/app").is_err());
        assert!(upstream_origin("https://user:pw@scan.example").is_err());
        assert!(upstream_origin("file:///etc").is_err());
        assert!(upstream_origin("scan.example").is_err());
    }

    #[test]
    fn only_this_machines_names_and_addresses_are_answered() {
        let names = vec!["box".to_string(), "box.local".to_string()];
        for host in ["192.168.1.4:8443", "10.0.0.2", "localhost:8443", "box.local:8443", "BOX:8443", "[::1]:8443", "box.local."] {
            assert!(host_allowed(host, &names), "{host}");
        }
        for host in ["evil.example", "evil.example:8443", "box.local.evil.example", "[::1", "", ":8443", "192.168.1.4:x"] {
            assert!(!host_allowed(host, &names), "{host}");
        }
    }

    #[test]
    fn a_page_elsewhere_is_refused() {
        assert!(origin_allowed(None, "192.168.1.4:8443"));
        assert!(origin_allowed(Some("https://192.168.1.4:8443"), "192.168.1.4:8443"));
        assert!(!origin_allowed(Some("https://evil.example"), "192.168.1.4:8443"));
        assert!(!origin_allowed(Some("http://192.168.1.4:8443"), "192.168.1.4:8443"));
        assert!(!origin_allowed(Some("null"), "192.168.1.4:8443"));
    }

    #[test]
    fn files_come_from_the_bundle_and_never_from_outside_it() {
        let dir = std::env::temp_dir().join(format!("phone-server-files-{}", std::process::id()));
        let web = dir.join("web");
        std::fs::create_dir_all(web.join("assets")).unwrap();
        std::fs::write(web.join("index.html"), "<!doctype html>").unwrap();
        std::fs::write(web.join("viewer.html"), "<!doctype html>").unwrap();
        std::fs::write(web.join("assets/a b.js"), "1").unwrap();
        std::fs::write(dir.join("secret"), "no").unwrap();
        assert_eq!(bundled_file(&web, "/"), Some(web.join("index.html")));
        assert_eq!(bundled_file(&web, "/editor"), Some(web.join("viewer.html")));
        assert_eq!(bundled_file(&web, "/assets/a%20b.js"), Some(web.join("assets").join("a b.js")));
        assert_eq!(bundled_file(&web, "/../secret"), None);
        assert_eq!(bundled_file(&web, "/%2e%2e/secret"), None);
        assert_eq!(bundled_file(&web, "/..%2fsecret"), None);
        assert_eq!(bundled_file(&web, "/assets"), None, "a folder is the server's");
        assert_eq!(bundled_file(&web, "/health"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_the_phone_claims_is_replaced_and_its_origin_kept_here() {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("host", "192.168.1.4:8443"),
            ("origin", "https://192.168.1.4:8443"),
            ("x-forwarded-for", "1.2.3.4"),
            ("forwarded", "for=1.2.3.4"),
            ("connection", "keep-alive, x-secret"),
            ("x-secret", "1"),
            ("authorization", "Bearer t"),
            ("cookie", "a=1"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        let upstream = upstream_origin("https://scan.example.ts.net").unwrap();
        let out = forwarded_headers(headers, &upstream, "192.168.1.4:8443", "192.168.1.9".parse().unwrap());
        assert_eq!(out["host"], "scan.example.ts.net");
        assert_eq!(out["x-forwarded-for"], "192.168.1.9");
        assert_eq!(out["x-forwarded-host"], "192.168.1.4:8443");
        assert_eq!(out["x-forwarded-proto"], "https");
        assert_eq!(out["authorization"], "Bearer t", "the phone's own credentials go on");
        assert_eq!(out["cookie"], "a=1");
        for name in ["origin", "forwarded", "connection", "x-secret"] {
            assert!(!out.contains_key(name), "{name}");
        }
    }

    /// A tunnel on this machine (ngrok, Caddy) connects from loopback and names its internet client. The Scan server
    /// gets that client where it reads it to refuse, under the names it reads (server/forwarded.ts, server/public_gate.ts),
    /// and the address that connected here as X-Forwarded-For.
    #[test]
    fn a_tunnels_client_goes_on_beside_the_address_that_connected() {
        let mut headers = HeaderMap::new();
        headers.append("x-forwarded-for", HeaderValue::from_static("203.0.113.7"));
        headers.append("x-forwarded-for", HeaderValue::from_static("10.0.0.1, 198.51.100.4"));
        for (name, value) in [
            ("x-real-ip", "203.0.113.7"),
            ("x-scan-caller-forwarded-for", "192.168.1.50"),
            ("x-forwarded-port", "443"),
            ("cf-connecting-ip", "203.0.113.8"),
            ("cf-ray", "8f1e2d3c4b5a6978-AMS"),
            ("tailscale-funnel-request", "?1"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        let upstream = upstream_origin("http://localhost:8000").unwrap();
        let out = forwarded_headers(headers, &upstream, "localhost:8443", "127.0.0.1".parse().unwrap());
        let all = |name: &str| out.get_all(name).iter().map(|v| v.to_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(all("x-forwarded-for"), ["127.0.0.1"], "the address that connected here, alone");
        assert_eq!(all("x-scan-caller-forwarded-for"), ["203.0.113.7, 10.0.0.1, 198.51.100.4"], "every line the caller sent");
        assert_eq!(all("x-real-ip"), ["203.0.113.7"], "passed on as sent");
        assert_eq!(all("cf-connecting-ip"), ["203.0.113.8"]);
        assert_eq!(all("cf-ray"), ["8f1e2d3c4b5a6978-AMS"]);
        assert_eq!(all("tailscale-funnel-request"), ["?1"]);
        assert!(!out.contains_key("x-forwarded-port"));
    }

    /// A client of a proxy that passes its Connection on cannot name the headers that name it there to have them dropped.
    #[test]
    fn a_tunnels_client_cannot_drop_its_name_through_connection() {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("connection", "keep-alive, X-Forwarded-For, X-Real-IP, Cf-Connecting-Ip, Cf-Ray, Tailscale-Funnel-Request"),
            ("x-forwarded-for", "203.0.113.7"),
            ("x-real-ip", "203.0.113.7"),
            ("cf-connecting-ip", "203.0.113.7"),
            ("cf-ray", "8f00000000000000-AMS"),
            ("tailscale-funnel-request", "?1"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        let upstream = upstream_origin("http://localhost:8000").unwrap();
        let out = forwarded_headers(headers, &upstream, "localhost:8443", "127.0.0.1".parse().unwrap());
        assert_eq!(out["x-forwarded-for"], "127.0.0.1");
        assert_eq!(out["x-scan-caller-forwarded-for"], "203.0.113.7");
        assert_eq!(out["x-real-ip"], "203.0.113.7");
        assert_eq!(out["cf-connecting-ip"], "203.0.113.7");
        assert_eq!(out["cf-ray"], "8f00000000000000-AMS");
        assert_eq!(out["tailscale-funnel-request"], "?1");
        assert!(!out.contains_key("connection"));
    }

    /// The moved list is only ever what the caller sent as X-Forwarded-For: a copy it writes itself is dropped.
    #[test]
    fn a_caller_cannot_write_the_moved_list_itself() {
        let upstream = upstream_origin("http://localhost:8000").unwrap();
        for sent in [None, Some("  ")] {
            let mut headers = HeaderMap::new();
            headers.insert("x-scan-caller-forwarded-for", HeaderValue::from_static("203.0.113.7"));
            if let Some(list) = sent {
                headers.insert("x-forwarded-for", HeaderValue::from_static(list));
            }
            let out = forwarded_headers(headers, &upstream, "localhost:8443", "127.0.0.1".parse().unwrap());
            assert!(!out.contains_key("x-scan-caller-forwarded-for"), "{sent:?}");
            assert_eq!(out["x-forwarded-for"], "127.0.0.1");
        }
    }

    /// Every file of the bundle, a page or not, says that only this server's own pages may frame it.
    #[test]
    fn no_other_site_may_frame_a_file_of_the_bundle() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let web = std::env::temp_dir().join(format!("phone-server-frames-{}", std::process::id()));
        std::fs::create_dir_all(web.join("assets")).unwrap();
        std::fs::write(web.join("index.html"), "<!doctype html>").unwrap();
        std::fs::write(web.join("assets/app.js"), "1").unwrap();
        for file in [web.join("index.html"), web.join("assets/app.js")] {
            let response = runtime.block_on(serve_file(file.clone()));
            assert_eq!(response.status(), StatusCode::OK, "{file:?}");
            assert_eq!(response.headers()["content-security-policy"], "frame-ancestors 'self'", "{file:?}");
            assert_eq!(response.headers()["x-frame-options"], "SAMEORIGIN", "{file:?}");
        }
        std::fs::remove_dir_all(web).unwrap();
    }

    #[test]
    fn a_websocket_upgrade_is_passed_on_as_one() {
        let mut headers = HeaderMap::new();
        headers.insert("connection", HeaderValue::from_static("Upgrade"));
        headers.insert("upgrade", HeaderValue::from_static("websocket"));
        headers.insert("sec-websocket-key", HeaderValue::from_static("k"));
        let upstream = upstream_origin("http://localhost:8000").unwrap();
        let out = forwarded_headers(headers, &upstream, "localhost:8443", "127.0.0.1".parse().unwrap());
        assert_eq!(out["connection"], "Upgrade");
        assert_eq!(out["upgrade"], "websocket");
        assert_eq!(out["sec-websocket-key"], "k");
        assert_eq!(out["host"], "localhost:8000");
    }

    #[test]
    fn a_redirect_to_the_scan_server_comes_back_here() {
        let upstream = upstream_origin("https://scan.example.ts.net").unwrap();
        let host = "192.168.1.4:8443";
        assert_eq!(
            local_location("https://scan.example.ts.net/editor?x=1", &upstream, host).as_deref(),
            Some("https://192.168.1.4:8443/editor?x=1")
        );
        assert_eq!(local_location("https://scan.example.ts.net.evil.example/", &upstream, host), None);
        assert_eq!(local_location("/relative", &upstream, host), None);
    }

    #[test]
    fn the_addresses_offered_put_the_local_network_first() {
        let order = |a: &str| lan_order(&a.parse().unwrap());
        assert!(order("192.168.1.4") < order("10.0.0.2"));
        assert!(order("10.0.0.2") < order("100.100.1.1"));
        assert_eq!(order("127.0.0.1"), None);
        assert_eq!(order("169.254.0.1"), None);
    }

    #[test]
    fn a_port_something_else_answers_at_an_offered_address_is_passed_over() {
        let other = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = other.local_addr().unwrap().port();
        assert!(held(&[Ipv4Addr::LOCALHOST], port));
        drop(other);
        assert!(!held(&[Ipv4Addr::LOCALHOST], port));
    }

    #[test]
    fn the_first_address_is_one_a_phone_can_reach() {
        let ip = |text: &str| text.parse::<Ipv4Addr>().unwrap();
        let order = |adapters: &[(&str, bool)], online: Option<&str>| {
            let adapters: Vec<_> = adapters.iter().map(|(address, hardware)| (ip(address), *hardware)).collect();
            offered(&adapters, online.map(ip)).iter().map(Ipv4Addr::to_string).collect::<Vec<_>>()
        };
        // Hyper-V's switch and VirtualBox's host-only network have hardware addresses, and 192.168 ones by default.
        let office = [("192.168.224.1", true), ("10.20.0.7", true), ("127.0.0.1", false)];
        assert_eq!(order(&office, Some("10.20.0.7")), ["10.20.0.7", "192.168.224.1"]);
        let home = [("192.168.56.1", true), ("172.30.96.1", true), ("192.168.178.20", true)];
        assert_eq!(order(&home, Some("192.168.178.20")), ["192.168.178.20", "192.168.56.1", "172.30.96.1"]);
        // A VPN that all traffic goes through: phones are not on it.
        let vpn = [("100.79.1.2", false), ("192.168.1.4", true), ("10.8.0.6", false)];
        for online in ["100.79.1.2", "10.8.0.6"] {
            assert_eq!(order(&vpn, Some(online)), ["192.168.1.4", "10.8.0.6", "100.79.1.2"], "{online}");
        }
        // A VPN whose adapter has a hardware address passes for a card. The home network's address must still be offered.
        let tap = [("10.8.0.6", true), ("192.168.1.4", true)];
        assert_eq!(order(&tap, Some("10.8.0.6")), ["10.8.0.6", "192.168.1.4"]);
        assert_eq!(order(&tap, Some("192.168.1.4")), ["192.168.1.4", "10.8.0.6"], "only some traffic takes the VPN");
        // No way online, or by an address that is not one of the adapters': the range decides, as before.
        assert_eq!(order(&home, None), ["192.168.56.1", "192.168.178.20", "172.30.96.1"]);
        assert_eq!(order(&home, Some("203.0.113.9")), ["192.168.56.1", "192.168.178.20", "172.30.96.1"]);
    }

    #[test]
    fn the_certificate_is_kept_until_it_lacks_a_name_or_nears_its_end() {
        let dir = std::env::temp_dir().join(format!("phone-server-cert-{}", std::process::id()));
        let names = |extra: &str| certificate_names(&["box".into()], &[extra.parse().unwrap()]);
        let now = SystemTime::now();
        let first = certificate(&dir, &names("192.168.1.4"), now).unwrap();
        assert_eq!(certificate(&dir, &names("192.168.1.4"), now).unwrap(), first, "kept");
        let moved = certificate(&dir, &names("10.0.0.2"), now).unwrap();
        assert_ne!(moved.0, first.0, "a new address is named");
        let later = now + Duration::from_secs((CERTIFICATE_DAYS - 10) * 86_400);
        assert_ne!(certificate(&dir, &names("10.0.0.2"), later).unwrap().0, moved.0, "near its end");
        assert!(acceptor(&first.0, &first.1).is_ok(), "rustls takes it");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_certificate_without_its_key_is_made_again() {
        let dir = std::env::temp_dir().join(format!("phone-server-halves-{}", std::process::id()));
        let names = certificate_names(&["box".into()], &["192.168.1.4".parse().unwrap()]);
        let now = SystemTime::now();
        // What an app that ended between two of the files leaves: a certificate of one pair beside the key of another, and a
        // file cut short.
        let other = certificate(&dir.join("other"), &names, now).unwrap();
        for half in [other.0.as_str(), &other.0[..other.0.len() / 2], ""] {
            certificate(&dir, &names, now).unwrap();
            std::fs::write(dir.join("cert.pem"), half).unwrap();
            let (cert, key) = certificate(&dir, &names, now).unwrap();
            assert!(acceptor(&cert, &key).is_ok(), "left with {} bytes of another certificate", half.len());
            assert_eq!(certificate(&dir, &names, now).unwrap(), (cert, key), "and the new pair is kept");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_pair_is_never_described_by_the_names_of_the_old_one() {
        let dir = std::env::temp_dir().join(format!("phone-server-names-{}", std::process::id()));
        let names = |address: &str| certificate_names(&["box".into()], &[address.parse().unwrap()]);
        let now = SystemTime::now();
        certificate(&dir, &names("192.168.1.4"), now).unwrap();
        // The app stops while it makes the pair for another network: a folder in the key's place makes the write fail there.
        std::fs::remove_file(dir.join("key.pem")).unwrap();
        std::fs::create_dir(dir.join("key.pem")).unwrap();
        assert!(certificate(&dir, &names("10.20.0.7"), now).is_err());
        assert!(!dir.join("certificate.json").exists(), "the names of the old pair would be taken for the new one's");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The server itself, end to end: a bundled page, a request passed on, a refused origin.
    #[test]
    fn it_serves_the_bundle_and_passes_the_rest_on() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let dir = std::env::temp_dir().join(format!("phone-server-e2e-{}", std::process::id()));
            std::fs::create_dir_all(dir.join("web")).unwrap();
            std::fs::write(dir.join("web/index.html"), "<!doctype html>scanner").unwrap();

            // A Scan server stand-in that answers with the request it got.
            let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_port = upstream.local_addr().unwrap().port();
            tokio::spawn(async move {
                loop {
                    let (mut stream, _) = upstream.accept().await.unwrap();
                    let mut got = vec![0u8; 4096];
                    let n = stream.read(&mut got).await.unwrap();
                    let body = String::from_utf8_lossy(&got[..n]).to_string();
                    let reply = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    stream.write_all(reply.as_bytes()).await.unwrap();
                }
            });

            let running = start(dir.join("web"), dir.join("cert"), &format!("http://127.0.0.1:{upstream_port}"), 0).await.unwrap();
            let port = running.status.port;
            let cert = std::fs::read(dir.join("cert/cert.pem")).unwrap();
            let mut roots = rustls::RootCertStore::empty();
            for item in CertificateDer::pem_slice_iter(&cert) {
                roots.add(item.unwrap()).unwrap();
            }
            let config = rustls::ClientConfig::builder_with_provider(provider())
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(roots)
                .with_no_client_auth();
            let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
            let ask = |request: String| {
                let connector = connector.clone();
                async move {
                    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                    let name = rustls::pki_types::ServerName::try_from("localhost").unwrap();
                    let mut stream = connector.connect(name, tcp).await.unwrap();
                    stream.write_all(request.as_bytes()).await.unwrap();
                    let mut reply = Vec::new();
                    let _ = stream.read_to_end(&mut reply).await;
                    String::from_utf8_lossy(&reply).to_string()
                }
            };

            let page = ask("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".into()).await;
            assert!(page.starts_with("HTTP/1.1 200"), "{page}");
            assert!(page.ends_with("scanner"), "{page}");
            assert!(page.to_lowercase().contains("content-security-policy: frame-ancestors 'self'"), "{page}");
            assert!(page.to_lowercase().contains("x-frame-options: sameorigin"), "{page}");
            // A tunnel on this machine, for an internet client.
            let tunnelled = ask(
                "GET /health HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.7\r\nX-Real-IP: 203.0.113.7\r\nConnection: close\r\n\r\n"
                    .into(),
            )
            .await
            .to_lowercase();
            assert!(tunnelled.contains("x-forwarded-for: 127.0.0.1\r\n"), "{tunnelled}");
            assert!(tunnelled.contains("x-scan-caller-forwarded-for: 203.0.113.7\r\n"), "{tunnelled}");
            assert!(tunnelled.contains("x-real-ip: 203.0.113.7\r\n"), "{tunnelled}");
            let passed = ask(
                "GET /health HTTP/1.1\r\nHost: localhost\r\nOrigin: https://localhost\r\nConnection: close\r\n\r\n".into(),
            )
            .await;
            assert!(passed.contains("GET /health HTTP/1.1"), "{passed}");
            assert!(passed.to_lowercase().contains("x-forwarded-host: localhost"), "{passed}");
            assert!(!passed.to_lowercase().contains("origin: https"), "{passed}");
            let refused = ask(
                "GET /health HTTP/1.1\r\nHost: localhost\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n".into(),
            )
            .await;
            assert!(refused.starts_with("HTTP/1.1 403"), "{refused}");
            let rebound = ask("GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n".into()).await;
            assert!(rebound.starts_with("HTTP/1.1 421"), "{rebound}");

            running.shutdown().await;
            let replacement = bind(port, &[Ipv4Addr::LOCALHOST]).await.unwrap();
            assert_eq!(replacement.local_addr().unwrap().port(), port, "restarting must preserve the phone origin");
            std::fs::remove_dir_all(dir).unwrap();
        });
    }
}
