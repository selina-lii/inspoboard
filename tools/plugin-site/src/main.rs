//! The local plugin site (README.md, docs/PLUGIN-PROTOCOL-2.md section 6).
//!
//! - A small HTTP server on 127.0.0.1 (one thread for each connection). The page and the API need the token.
//! - The plugin host rules are the files of the app (`#[path]` below): the manifest checks, the sandbox, the ticket,
//!   the address checks, and the request log. Only protocol 2 plugins show.

#[path = "../../../src-tauri/src/plugin_connection.rs"]
#[allow(dead_code)]
mod plugin_connection;
#[path = "../../../src-tauri/src/plugin_manifest.rs"]
#[allow(dead_code)]
mod plugin_manifest;
#[path = "../../../src-tauri/src/plugin_net.rs"]
#[allow(dead_code)]
mod plugin_net;
#[path = "../../../src-tauri/src/plugin_sandbox.rs"]
#[allow(dead_code)]
mod plugin_sandbox;

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use plugin_connection::{Connection, no_requests};
use plugin_manifest::{MANIFEST_FILE, Manifest};
use serde_json::{Value, json};

const PAGE: &str = include_str!("page.html");
const MAX_BODY: usize = 1024 * 1024;

struct Running {
    child: Child,
    connection: Arc<Connection>,
    manifest: Manifest,
    tools: Option<Value>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Site {
    root: PathBuf,
    token: String,
    port: u16,
    running: Mutex<HashMap<String, Running>>,
}

static SITE: OnceLock<Site> = OnceLock::new();

fn site() -> &'static Site {
    SITE.get().expect("the site is set up")
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mut root = PathBuf::from("data/plugins");
    let mut open = true;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--plugins" => root = args.next().map(PathBuf::from).unwrap_or(root),
            "--no-open" => open = false,
            _ => {
                eprintln!("Usage: inspoboard-site [--plugins <folder>] [--no-open]");
                std::process::exit(2);
            }
        }
    }
    let root = std::fs::canonicalize(&root).unwrap_or_else(|error| {
        eprintln!("{}: {error}", root.display());
        std::process::exit(1);
    });
    if !plugin_sandbox::available() {
        eprintln!("This system has no plugin sandbox yet: the site runs on macOS only.");
        std::process::exit(1);
    }
    let listener = TcpListener::bind("127.0.0.1:0").expect("a local port");
    let port = listener.local_addr().expect("an address").port();
    let token = random_token();
    let address = format!("http://127.0.0.1:{port}/?t={token}");
    SITE.set(Site { root: root.clone(), token, port, running: Mutex::new(HashMap::new()) }).ok();
    println!("Plugins: {}", root.display());
    println!("Open: {address}");
    println!("Stop: Control-C.");
    if open {
        let _ = std::process::Command::new("open").arg(&address).status();
    }
    for stream in listener.incoming().flatten() {
        std::thread::spawn(move || {
            if let Err(error) = serve(stream) {
                eprintln!("request: {error}");
            }
        });
    }
}

fn random_token() -> String {
    let mut bytes = [0u8; 24];
    std::fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut bytes)).expect("random bytes");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

struct Request {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn read_request(stream: &TcpStream) -> Result<Request, String> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).map_err(|error| error.to_string())?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or("no method")?.to_string();
    let target = parts.next().ok_or("no path")?.to_string();
    let mut headers = HashMap::new();
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).map_err(|error| error.to_string())?;
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((key, value)) = header.split_once(':') {
            headers.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
        }
        if headers.len() > 100 {
            return Err("too many headers".to_string());
        }
    }
    let length: usize = headers.get("content-length").and_then(|value| value.parse().ok()).unwrap_or(0);
    if length > MAX_BODY {
        return Err("the body is too large".to_string());
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).map_err(|error| error.to_string())?;
    let (path, query_text) = target.split_once('?').unwrap_or((target.as_str(), ""));
    let query = query_text.split('&').filter_map(|pair| pair.split_once('=')).map(|(key, value)| (key.to_string(), decode(value))).collect();
    Ok(Request { method, path: path.to_string(), query, headers, body })
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%'
            && at + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(std::str::from_utf8(&bytes[at + 1..at + 3]).unwrap_or(""), 16)
        {
            out.push(byte);
            at += 3;
            continue;
        }
        out.push(if bytes[at] == b'+' { b' ' } else { bytes[at] });
        at += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn respond(mut stream: TcpStream, status: &str, kind: &str, body: &[u8]) -> Result<(), String> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(body)).map_err(|error| error.to_string())
}

fn json_reply(stream: TcpStream, value: &Value) -> Result<(), String> {
    respond(stream, "200 OK", "application/json; charset=utf-8", value.to_string().as_bytes())
}

/// Equal in constant time (the token).
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn serve(stream: TcpStream) -> Result<(), String> {
    let request = read_request(&stream)?;
    let site = site();
    // Another web page cannot reach the site through a name that points to 127.0.0.1 (DNS rebinding).
    let host = request.headers.get("host").cloned().unwrap_or_default();
    if host != format!("127.0.0.1:{}", site.port) && host != format!("localhost:{}", site.port) {
        return respond(stream, "403 Forbidden", "text/plain", b"Wrong host.");
    }
    if request.path == "/" && request.method == "GET" {
        if !request.query.get("t").is_some_and(|token| same(token, &site.token)) {
            return respond(stream, "403 Forbidden", "text/plain; charset=utf-8", "Open the address that the site program printed (it has the token).".as_bytes());
        }
        let page = PAGE.replace("__TOKEN__", &site.token);
        return respond(stream, "200 OK", "text/html; charset=utf-8", page.as_bytes());
    }
    // The API: the token in a header (a page of another site cannot send it).
    if !request.headers.get("x-token").is_some_and(|token| same(token, &site.token)) {
        return respond(stream, "403 Forbidden", "text/plain", b"No token.");
    }
    let body: Value = if request.body.is_empty() { Value::Null } else { serde_json::from_slice(&request.body).map_err(|error| error.to_string())? };
    let result = match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/plugins") => Ok(plugins()),
        ("POST", "/api/run") => run(&body),
        ("POST", "/api/cancel") => cancel(&body),
        ("GET", "/api/log") => Ok(serde_json::to_value(plugin_net::log_of(request.query.get("plugin").map_or("", String::as_str))).unwrap_or(Value::Null)),
        _ => return respond(stream, "404 Not Found", "text/plain", b"Not found."),
    };
    match result {
        Ok(value) => json_reply(stream, &json!({ "ok": value })),
        Err(error) => json_reply(stream, &json!({ "error": error })),
    }
}

/// The plugins that are turned off in the app (Plugins window).
fn disabled(root: &Path) -> Vec<String> {
    std::fs::read_to_string(root.join(".plugins.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value.get("disabled").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect()))
        .unwrap_or_default()
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\'])
}

fn read_manifest(folder: &Path) -> Result<Manifest, String> {
    let text = std::fs::read_to_string(folder.join(MANIFEST_FILE)).map_err(|error| error.to_string())?;
    let manifest: Manifest = serde_json::from_str(&text).map_err(|error| error.to_string())?;
    manifest.check()?;
    Ok(manifest)
}

/// The protocol 2 plugins (not the gate, not turned off), with their site tools.
fn plugins() -> Value {
    let site = site();
    let off = disabled(&site.root);
    let mut names: Vec<String> = std::fs::read_dir(&site.root).map(|entries| entries.flatten().map(|entry| entry.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default();
    names.sort();
    let mut list = Vec::new();
    for name in names.into_iter().filter(|name| valid_name(name) && !off.contains(name)) {
        let Ok(manifest) = read_manifest(&site.root.join(&name)) else { continue };
        if manifest.protocol < 2 || manifest.is_gate() {
            continue;
        }
        let tools = tools_of(&name).unwrap_or(Value::Array(Vec::new()));
        let tools: Vec<Value> = tools.as_array().into_iter().flatten().filter(|tool| tool.get("places").and_then(Value::as_array).is_some_and(|places| places.iter().any(|place| place == "site"))).cloned().collect();
        list.push(json!({
            "name": name,
            "title": manifest.title,
            "summary": manifest.summary,
            "description": manifest.description,
            "lab": manifest.lab,
            "data": manifest.data(),
            "network": manifest.network,
            "tools": tools,
        }));
    }
    Value::Array(list)
}

/// The network gate: the first plugin with `"role": "netgate"` that is on.
fn gate_name() -> Option<String> {
    let site = site();
    let off = disabled(&site.root);
    let mut names: Vec<String> = std::fs::read_dir(&site.root).ok()?.flatten().map(|entry| entry.file_name().to_string_lossy().to_string()).collect();
    names.sort();
    names.into_iter().find(|name| valid_name(name) && !off.contains(name) && read_manifest(&site.root.join(name)).is_ok_and(|manifest| manifest.protocol == 2 && manifest.is_gate()))
}

/// The connection to a plugin; starts it in its sandbox if it does not run.
fn connection(name: &str) -> Result<(Arc<Connection>, Manifest), String> {
    if !valid_name(name) {
        return Err(format!("\"{name}\" is not a plugin name."));
    }
    let site = site();
    let mut running = site.running.lock().map_err(|_| "Internal lock error.")?;
    if let Some(current) = running.get(name)
        && current.connection.is_alive()
    {
        return Ok((current.connection.clone(), current.manifest.clone()));
    }
    let folder = site.root.join(name);
    let manifest = read_manifest(&folder)?;
    if manifest.protocol < 2 {
        return Err("The site runs protocol 2 plugins only.".to_string());
    }
    let program = folder.join(&manifest.exec);
    let kind = if manifest.is_gate() { plugin_sandbox::Kind::Gate } else { plugin_sandbox::Kind::Plugin };
    // The site has no folder grants: a plugin with `data: "folders"` runs in the app only.
    let mut command = plugin_sandbox::command(kind, &folder, &program, &[])?;
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn().map_err(|error| error.to_string())?;
    let stdin = child.stdin.take().ok_or("The plugin has no input.")?;
    let stdout = child.stdout.take().ok_or("The plugin has no output.")?;
    let on_request = if manifest.hosts().is_empty() {
        no_requests()
    } else {
        let plugin = name.to_string();
        let hosts = manifest.hosts().to_vec();
        Arc::new(move |method: &str, params: Value| {
            if method != "fetch" {
                return Err(format!("The host does not answer \"{method}\"."));
            }
            plugin_net::fetch_checked(&plugin, &hosts, &params, &|request| {
                let gate = gate_name().ok_or("The \"Network gate\" plugin is not installed, or it is turned off.")?;
                connection(&gate)?.0.call("fetch", request)
            })
        }) as plugin_connection::OnRequest
    };
    let connection = Arc::new(Connection::start(BufReader::new(stdout), Box::new(stdin), Box::new(|_| ()), on_request));
    running.insert(name.to_string(), Running { child, connection: connection.clone(), manifest: manifest.clone(), tools: None });
    Ok((connection, manifest))
}

fn tools_of(name: &str) -> Result<Value, String> {
    let site = site();
    if let Some(tools) = site.running.lock().ok().and_then(|running| running.get(name).and_then(|current| current.tools.clone())) {
        return Ok(tools);
    }
    let (connection, _) = connection(name)?;
    let tools = connection.call("info", json!({}))?.get("tools").cloned().unwrap_or(Value::Array(Vec::new()));
    if let Ok(mut running) = site.running.lock()
        && let Some(current) = running.get_mut(name)
    {
        current.tools = Some(tools.clone());
    }
    Ok(tools)
}

fn run(body: &Value) -> Result<Value, String> {
    let name = body.get("plugin").and_then(Value::as_str).ok_or("\"plugin\" is missing.")?;
    let (connection, manifest) = connection(name)?;
    let params = json!({ "tool": body.get("tool").cloned().unwrap_or(Value::Null), "inputs": body.get("inputs").cloned().unwrap_or(json!({})), "locale": "en" });
    // Each plugin gets only its tool and the inputs that the tool declares (the same rules as in the app).
    let tools = tools_of(name)?;
    let params = plugin_net::request_for(&manifest, "tool", plugin_net::ticket(&tools, &params)?, &|| Ok(tools.clone()))?;
    connection.call("tool", params)
}

fn cancel(body: &Value) -> Result<Value, String> {
    let name = body.get("plugin").and_then(Value::as_str).ok_or("\"plugin\" is missing.")?;
    let (connection, _) = connection(name)?;
    connection.call("cancel", json!({}))
}
