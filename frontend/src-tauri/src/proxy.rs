use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::State;
use tiny_http::{Header, Method, Response, Server, StatusCode};
use url::Url;

type PlaylistCache = Arc<Mutex<HashMap<String, (Instant, String)>>>;

pub struct ProxyPort(pub u16);

#[tauri::command]
pub fn get_proxy_port(state: State<'_, ProxyPort>) -> u16 {
    state.0
}

fn cors_headers() -> Vec<Header> {
    vec![
        Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]).unwrap(),
        Header::from_bytes(&b"Access-Control-Allow-Methods"[..], &b"GET, HEAD, OPTIONS"[..]).unwrap(),
        Header::from_bytes(&b"Access-Control-Allow-Headers"[..], &b"*"[..]).unwrap(),
        Header::from_bytes(&b"Access-Control-Expose-Headers"[..], &b"*"[..]).unwrap(),
    ]
}

fn parse_query(raw_url: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(pos) = raw_url.find('?') else {
        return map;
    };
    let qs = &raw_url[pos + 1..];
    for (k, v) in url::form_urlencoded::parse(qs.as_bytes()) {
        map.insert(k.into_owned(), v.into_owned());
    }
    map
}

fn build_proxy_url(port: u16, target: &str, encoded_headers: Option<&str>) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    ser.append_pair("url", target);
    if let Some(h) = encoded_headers {
        if !h.is_empty() {
            ser.append_pair("headers", h);
        }
    }
    format!("http://127.0.0.1:{}/proxy?{}", port, ser.finish())
}

fn rewrite_uri_attributes(line: &str, base: &Url, port: u16, encoded_headers: Option<&str>) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(idx) = rest.find("URI=\"") {
        let before = &rest[..idx + 5];
        out.push_str(before);
        let after = &rest[idx + 5..];
        if let Some(end_quote) = after.find('"') {
            let raw_uri = &after[..end_quote];
            let abs = base
                .join(raw_uri)
                .map(|u| u.to_string())
                .unwrap_or_else(|_| raw_uri.to_string());
            out.push_str(&build_proxy_url(port, &abs, encoded_headers));
            out.push('"');
            rest = &after[end_quote + 1..];
        } else {
            out.push_str(after);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn rewrite_m3u8(playlist: &str, base_url: &str, port: u16, encoded_headers: Option<&str>) -> String {
    let Ok(base) = Url::parse(base_url) else {
        return playlist.to_string();
    };
    let mut lines = Vec::new();
    for line in playlist.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            lines.push(line.to_string());
        } else if trimmed.starts_with('#') {
            if trimmed.contains("URI=\"") {
                lines.push(rewrite_uri_attributes(line, &base, port, encoded_headers));
            } else {
                lines.push(line.to_string());
            }
        } else {
            let abs = base
                .join(trimmed)
                .map(|u| u.to_string())
                .unwrap_or_else(|_| trimmed.to_string());
            lines.push(build_proxy_url(port, &abs, encoded_headers));
        }
    }
    lines.join("\n")
}

fn handle_request(
    request: tiny_http::Request,
    client: &reqwest::blocking::Client,
    port: u16,
    playlist_cache: &PlaylistCache,
) {
    if *request.method() == Method::Options {
        let mut resp = Response::empty(StatusCode(204));
        for h in cors_headers() {
            resp.add_header(h);
        }
        let _ = request.respond(resp);
        return;
    }

    let url_str = request.url().to_string();
    if url_str.starts_with("/trailer") {
        let query = parse_query(&url_str);
        let raw_key = query.get("v").cloned().unwrap_or_default();
        let valid_key: String = raw_key
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if valid_key.is_empty() {
            let resp = Response::from_string("Missing trailer key").with_status_code(StatusCode(400));
            let _ = request.respond(resp);
            return;
        }
        let html = format!(
            r#"<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{{margin:0;padding:0;width:100%;height:100%;border:0;background:#000;overflow:hidden;}}</style></head>
<body>
<iframe id="yt" src="https://www.youtube-nocookie.com/embed/{key}?autoplay=1&mute=1&controls=0&rel=0&modestbranding=1&iv_load_policy=3&disablekb=1&fs=0&cc_load_policy=0&playsinline=1&loop=1&playlist={key}&enablejsapi=1&origin=http://127.0.0.1:{port}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe>
<script>
var yt=document.getElementById('yt');
window.addEventListener('message',function(e){{
  if(e.source===window.parent&&yt&&yt.contentWindow){{
    yt.contentWindow.postMessage(e.data,'*');
  }}else if(yt&&e.source===yt.contentWindow&&window.parent){{
    window.parent.postMessage(e.data,'*');
  }}
}});
</script>
</body>
</html>"#,
            key = valid_key,
            port = port
        );
        let mut resp = Response::from_string(html).with_status_code(StatusCode(200));
        resp.add_header(Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]).unwrap());
        resp.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap());
        for h in cors_headers() {
            resp.add_header(h);
        }
        let _ = request.respond(resp);
        return;
    }

    if !url_str.starts_with("/proxy") {
        let resp = Response::from_string("Not found").with_status_code(StatusCode(404));
        let _ = request.respond(resp);
        return;
    }

    let query = parse_query(&url_str);
    let Some(target_url) = query.get("url").cloned() else {
        let resp = Response::from_string("Missing url parameter").with_status_code(StatusCode(400));
        let _ = request.respond(resp);
        return;
    };

    if !target_url.starts_with("http://") && !target_url.starts_with("https://") {
        let resp = Response::from_string("Invalid url scheme").with_status_code(StatusCode(400));
        let _ = request.respond(resp);
        return;
    }

    let encoded_headers = query.get("headers").cloned();
    let cache_key = format!("{}|{}", target_url, encoded_headers.as_deref().unwrap_or(""));
    if let Ok(guard) = playlist_cache.lock() {
        if let Some((ts, cached_body)) = guard.get(&cache_key) {
            if ts.elapsed() < Duration::from_secs(15) {
                let mut resp = Response::from_string(cached_body.clone()).with_status_code(StatusCode(200));
                resp.add_header(
                    Header::from_bytes(&b"Content-Type"[..], &b"application/vnd.apple.mpegurl; charset=utf-8"[..]).unwrap(),
                );
                resp.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap());
                for h in cors_headers() {
                    resp.add_header(h);
                }
                let _ = request.respond(resp);
                return;
            }
        }
    }

    let is_head = *request.method() == Method::Head;
    let mut req_builder = if is_head {
        client.head(&target_url)
    } else {
        client.get(&target_url)
    };

    if let Some(ref raw_h) = encoded_headers {
        if let Ok(parsed) = serde_json::from_str::<HashMap<String, String>>(raw_h) {
            for (k, v) in parsed {
                let lower = k.to_lowercase();
                if lower == "host" || lower == "content-length" || lower == "connection" {
                    continue;
                }
                req_builder = req_builder.header(&k, &v);
            }
        }
    }

    for h in request.headers() {
        if h.field.equiv("Range") {
            req_builder = req_builder.header("Range", h.value.as_str());
        }
    }

    let upstream = match req_builder.send() {
        Ok(r) => r,
        Err(err) => {
            let mut resp = Response::from_string(format!("Proxy upstream error: {err}"))
                .with_status_code(StatusCode(502));
            for h in cors_headers() {
                resp.add_header(h);
            }
            let _ = request.respond(resp);
            return;
        }
    };

    let status_code = upstream.status().as_u16();
    let final_url = upstream.url().to_string();
    let content_type = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let path_part = final_url.split('?').next().unwrap_or(&final_url).to_lowercase();
    let lower_ct = content_type.to_lowercase();
    let content_len = upstream
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok());
    let is_explicit_playlist =
        lower_ct.contains("mpegurl") || path_part.ends_with(".m3u8");
    let should_sniff_playlist = !is_explicit_playlist
        && !is_head
        && status_code >= 200
        && status_code < 300
        && status_code != 206
        && !lower_ct.starts_with("video/")
        && !lower_ct.starts_with("audio/")
        && content_len.map(|n| n <= 4 * 1024 * 1024).unwrap_or(true);

    if is_explicit_playlist {
        let text = upstream.text().unwrap_or_default();
        let rewritten = rewrite_m3u8(&text, &final_url, port, encoded_headers.as_deref());
        if status_code >= 200 && status_code < 300 {
            if let Ok(mut guard) = playlist_cache.lock() {
                if guard.len() > 64 {
                    guard.clear();
                }
                guard.insert(cache_key, (Instant::now(), rewritten.clone()));
            }
        }
        let mut resp = Response::from_string(rewritten).with_status_code(StatusCode(status_code));
        resp.add_header(
            Header::from_bytes(&b"Content-Type"[..], &b"application/vnd.apple.mpegurl; charset=utf-8"[..]).unwrap(),
        );
        resp.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap());
        for h in cors_headers() {
            resp.add_header(h);
        }
        let _ = request.respond(resp);
        return;
    }

    let mut upstream_stream = upstream;
    let mut sniff_prefix: Vec<u8> = Vec::new();
    if should_sniff_playlist {
        let mut buf = [0u8; 512];
        let mut filled = 0;
        while filled < buf.len() {
            match upstream_stream.read(&mut buf[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(_) => break,
            }
        }
        let prefix = &buf[..filled];
        let prefix_str = String::from_utf8_lossy(prefix);
        let trimmed = prefix_str.trim_start_matches('\u{feff}').trim_start();
        if trimmed.starts_with("#EXTM3U") {
            let mut full_bytes = Vec::with_capacity(filled + 16 * 1024);
            full_bytes.extend_from_slice(prefix);
            let _ = (&mut upstream_stream)
                .take(4 * 1024 * 1024)
                .read_to_end(&mut full_bytes);
            let text = String::from_utf8_lossy(&full_bytes);
            let rewritten = rewrite_m3u8(&text, &final_url, port, encoded_headers.as_deref());
            if let Ok(mut guard) = playlist_cache.lock() {
                if guard.len() > 64 {
                    guard.clear();
                }
                guard.insert(cache_key, (Instant::now(), rewritten.clone()));
            }
            let mut resp = Response::from_string(rewritten).with_status_code(StatusCode(status_code));
            resp.add_header(
                Header::from_bytes(&b"Content-Type"[..], &b"application/vnd.apple.mpegurl; charset=utf-8"[..]).unwrap(),
            );
            resp.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]).unwrap());
            for h in cors_headers() {
                resp.add_header(h);
            }
            let _ = request.respond(resp);
            return;
        }
        sniff_prefix.extend_from_slice(prefix);
    }

    let mut headers = cors_headers();
    if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], content_type.as_bytes()) {
        headers.push(h);
    }
    for name in ["Content-Range", "Accept-Ranges"] {
        if let Some(val) = upstream_stream.headers().get(name).and_then(|v| v.to_str().ok()) {
            if let Ok(h) = Header::from_bytes(name.as_bytes(), val.as_bytes()) {
                headers.push(h);
            }
        }
    }

    let reader: Box<dyn Read + Send> = if sniff_prefix.is_empty() {
        Box::new(BufReader::with_capacity(256 * 1024, upstream_stream))
    } else {
        Box::new(BufReader::with_capacity(
            256 * 1024,
            std::io::Cursor::new(sniff_prefix).chain(upstream_stream),
        ))
    };
    let resp = Response::new(StatusCode(status_code), headers, reader, content_len, None);
    let _ = request.respond(resp);
}

pub fn start_proxy_server() -> u16 {
    let server = Server::http("127.0.0.1:0").expect("Failed to bind local stream proxy");
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .read_timeout(std::time::Duration::from_secs(20))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .pool_idle_timeout(std::time::Duration::from_secs(60))
        .build()
        .expect("Failed to build reqwest client");
    let playlist_cache: PlaylistCache = Arc::new(Mutex::new(HashMap::new()));
    let (tx, rx) = mpsc::channel::<tiny_http::Request>();
    let shared_rx = Arc::new(Mutex::new(rx));

    let worker_count = 20;
    for _ in 0..worker_count {
        let rx_clone = Arc::clone(&shared_rx);
        let client_clone = client.clone();
        let cache_clone = Arc::clone(&playlist_cache);
        thread::spawn(move || loop {
            let req = {
                let Ok(guard) = rx_clone.lock() else {
                    break;
                };
                guard.recv()
            };
            match req {
                Ok(request) => handle_request(request, &client_clone, port, &cache_clone),
                Err(_) => break,
            }
        });
    }

    thread::spawn(move || {
        for request in server.incoming_requests() {
            if tx.send(request).is_err() {
                break;
            }
        }
    });

    port
}
