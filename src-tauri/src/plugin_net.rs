//! The network rules of protocol 2 plugins (docs/PLUGIN-PROTOCOL-2.md sections 7.1, 7.3, 7.4).
//!
//! - The ticket: an online plugin gets only the inputs that its tool declares (text, choice, address), as strings.
//!   The host builds each `tool` request again from these: no other field reaches the plugin.
//! - The address check: HTTPS, a host name in `network.hosts`, no IP address, no local name, no user name, port 443.
//! - The request log: in memory only, for each plugin, the last `LOG_SIZE` fetches with the full text that left.
//! - The core app has no network code (SPEC P6): the network gate (plugins/netgate) sends the checked request.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde_json::{Map, Value, json};

/// The fetches that the log keeps for each plugin.
const LOG_SIZE: usize = 200;
/// The longest text input that an online plugin gets (characters).
const MAX_INPUT: usize = 10_000;
/// The redirects that the host follows (each one checked again).
pub const MAX_REDIRECTS: usize = 5;

/// The host name of an address that the plugin can fetch, or why not.
pub fn check_url(url: &str, hosts: &[String]) -> Result<String, String> {
    let rest = url.strip_prefix("https://").ok_or("Only https addresses.")?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Err("An address with a user name is not allowed.".to_string());
    }
    if authority.starts_with('[') {
        return Err("An IP address is not allowed.".to_string());
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    if port.is_some_and(|port| port != "443") {
        return Err("Only port 443.".to_string());
    }
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') {
        return Err(format!("\"{host}\" is not a host name."));
    }
    let numeric = |part: &str| part.chars().all(|c| c.is_ascii_digit()) || part.strip_prefix("0x").is_some_and(|hex| hex.chars().all(|c| c.is_ascii_hexdigit()));
    if host.split('.').all(numeric) {
        return Err("An IP address is not allowed.".to_string());
    }
    if !host.contains('.') || ["localhost", ".local", ".internal", ".lan", ".home", ".localhost"].iter().any(|local| host == local.trim_start_matches('.') || host.ends_with(local)) {
        return Err(format!("\"{host}\" is a local name."));
    }
    let allowed = hosts.iter().any(|pattern| {
        let pattern = pattern.to_ascii_lowercase();
        pattern == "*" || pattern == host || pattern.strip_prefix("*.").is_some_and(|base| host.ends_with(&format!(".{base}")))
    });
    if !allowed {
        return Err(format!("The plugin cannot reach \"{host}\": it is not in its list ({}).", hosts.join(", ")));
    }
    Ok(host)
}

/// The tool request that an online plugin gets: only the declared text, choice, and address inputs, as strings.
/// `tools` is the tool list from `info`.
pub fn ticket(tools: &Value, params: &Value) -> Result<Value, String> {
    let tool_id = params.get("tool").and_then(Value::as_str).ok_or("\"tool\" is missing.")?;
    let tool = tools.as_array().and_then(|tools| tools.iter().find(|tool| tool.get("id").and_then(Value::as_str) == Some(tool_id))).ok_or_else(|| format!("The plugin has no tool \"{tool_id}\"."))?;
    let given = params.get("inputs").and_then(Value::as_object);
    let mut inputs = Map::new();
    for input in tool.get("inputs").and_then(Value::as_array).into_iter().flatten() {
        let key = input.get("key").and_then(Value::as_str).unwrap_or("");
        let kind = input.get("kind").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "text" | "choice" | "url") {
            return Err(format!("A plugin that goes online cannot have an input of kind \"{kind}\"."));
        }
        let Some(value) = given.and_then(|given| given.get(key)) else { continue };
        let text = value.as_str().ok_or_else(|| format!("The input \"{key}\" must be text."))?;
        let limit = input.get("maxLength").and_then(Value::as_u64).map_or(MAX_INPUT, |limit| (limit as usize).min(MAX_INPUT));
        if text.chars().count() > limit {
            return Err(format!("The input \"{key}\" is longer than {limit} characters."));
        }
        if kind == "choice" {
            let choices = input.get("choices").and_then(Value::as_array);
            if !choices.is_some_and(|choices| choices.iter().any(|choice| choice.get("value").and_then(Value::as_str) == Some(text))) {
                return Err(format!("\"{text}\" is not a choice of \"{key}\"."));
            }
        }
        inputs.insert(key.to_string(), Value::String(text.to_string()));
    }
    let mut ticket = json!({ "tool": tool_id, "inputs": inputs });
    if let Some(locale) = params.get("locale").and_then(Value::as_str).filter(|locale| locale.len() <= 16 && locale.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')) {
        ticket["locale"] = Value::String(locale.to_string());
    }
    Ok(ticket)
}

/// The fetch request that goes to the gate: only the checked fields. Headers: simple names and values, no
/// cookies.
pub fn gate_request(params: &Value, url: &str) -> Result<Value, String> {
    let method = params.get("method").and_then(Value::as_str).unwrap_or("GET").to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "HEAD") {
        return Err(format!("The method \"{method}\" is not allowed."));
    }
    let mut headers = Map::new();
    for (key, value) in params.get("headers").and_then(Value::as_object).into_iter().flatten() {
        let name = key.to_ascii_lowercase();
        let value = value.as_str().ok_or("A header value must be text.")?;
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || value.chars().any(char::is_control) {
            return Err(format!("The header \"{key}\" is not allowed."));
        }
        if matches!(name.as_str(), "cookie" | "host" | "proxy-authorization") {
            return Err(format!("The header \"{key}\" is not allowed."));
        }
        headers.insert(name, Value::String(value.to_string()));
    }
    let body = params.get("body").and_then(Value::as_str).map(str::to_string);
    Ok(json!({ "url": url, "method": method, "headers": headers, "body": body }))
}

/// The address of a redirect, from the `Location` header of a reply (absolute or from the root of the same host).
pub fn redirect_target(from: &str, location: &str) -> String {
    if location.starts_with("https://") || location.starts_with("http://") {
        return location.to_string();
    }
    let origin_end = from.strip_prefix("https://").and_then(|rest| rest.find('/')).map_or(from.len(), |at| at + "https://".len());
    if location.starts_with('/') { format!("{}{location}", &from[..origin_end]) } else { format!("{}/{location}", &from[..origin_end]) }
}

/// The request that a plugin gets for a call of the app (or the site). An online plugin gets only `info`, `cancel`,
/// and `tool` with its ticket; the network gate takes calls from the host only. `tools`: the tools from `info`.
pub fn request_for(manifest: &crate::plugin_manifest::Manifest, method: &str, params: Value, tools: &dyn Fn() -> Result<Value, String>) -> Result<Value, String> {
    if manifest.is_gate() {
        return Err("The network gate takes requests from the host only.".to_string());
    }
    if manifest.hosts().is_empty() {
        return Ok(params);
    }
    match method {
        "info" | "cancel" => Ok(json!({})),
        "tool" => ticket(&tools()?, &params),
        _ => Err(format!("A plugin that goes online takes only \"tool\" calls, not \"{method}\".")),
    }
}

/// A `fetch` of an online plugin: checks the address (and each redirect), writes the log, and sends the checked
/// request with `send` (the network gate). The reply: `{"status", "body"}`.
pub fn fetch_checked(plugin: &str, hosts: &[String], params: &Value, send: &dyn Fn(Value) -> Result<Value, String>) -> Result<Value, String> {
    let method = params.get("method").and_then(Value::as_str).unwrap_or("GET").to_string();
    let mut url = params.get("url").and_then(Value::as_str).unwrap_or("").to_string();
    for _ in 0..=MAX_REDIRECTS {
        let checked = check_url(&url, hosts).and_then(|host| gate_request(params, &url).map(|request| (host, request)));
        let (host, request) = match checked {
            Ok(checked) => checked,
            Err(error) => {
                log(plugin, LogEntry { time: now_ms(), method, url, host: String::new(), sent: String::new(), status: None, received: 0, error: Some(format!("Refused: {error}")) });
                return Err(error);
            }
        };
        let mut entry = LogEntry { time: now_ms(), method: request["method"].as_str().unwrap_or("GET").to_string(), url: url.clone(), host, sent: sent_text(&request), status: None, received: 0, error: None };
        let reply = send(request);
        match &reply {
            Ok(value) => {
                entry.status = value.get("status").and_then(Value::as_u64).map(|status| status as u16);
                entry.received = value.get("body").and_then(Value::as_str).map_or(0, str::len);
            }
            Err(error) => entry.error = Some(error.clone()),
        }
        log(plugin, entry);
        let reply = reply?;
        let status = reply.get("status").and_then(Value::as_u64).unwrap_or(0);
        match reply.get("location").and_then(Value::as_str) {
            Some(location) if (300..400).contains(&status) => url = redirect_target(&url, location),
            _ => return Ok(json!({ "status": status, "body": reply.get("body").cloned().unwrap_or(Value::Null) })),
        }
    }
    Err("Too many redirects.".to_string())
}

/// A download of the store (plugin_store.rs): like `fetch_checked`, but the gate saves the body in its downloads
/// folder as `file`. The reply: `{"status", "file", "size"}`.
pub fn download_checked(plugin: &str, hosts: &[String], url: &str, file: &str, send: &dyn Fn(Value) -> Result<Value, String>) -> Result<Value, String> {
    let mut url = url.to_string();
    for _ in 0..=MAX_REDIRECTS {
        let host = match check_url(&url, hosts) {
            Ok(host) => host,
            Err(error) => {
                log(plugin, LogEntry { time: now_ms(), method: "GET".to_string(), url, host: String::new(), sent: String::new(), status: None, received: 0, error: Some(format!("Refused: {error}")) });
                return Err(error);
            }
        };
        let request = json!({ "url": url, "method": "GET", "headers": {}, "file": file });
        let mut entry = LogEntry { time: now_ms(), method: "GET".to_string(), url: url.clone(), host, sent: sent_text(&request), status: None, received: 0, error: None };
        let reply = send(request);
        match &reply {
            Ok(value) => {
                entry.status = value.get("status").and_then(Value::as_u64).map(|status| status as u16);
                entry.received = value.get("size").and_then(Value::as_u64).unwrap_or(0) as usize;
            }
            Err(error) => entry.error = Some(error.clone()),
        }
        log(plugin, entry);
        let reply = reply?;
        let status = reply.get("status").and_then(Value::as_u64).unwrap_or(0);
        match reply.get("location").and_then(Value::as_str) {
            Some(location) if (300..400).contains(&status) => url = redirect_target(&url, location),
            _ if status == 200 => return Ok(reply),
            _ => return Err(format!("The download failed: the server answered {status}.")),
        }
    }
    Err("Too many redirects.".to_string())
}

/// One fetch in the request log.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    /// Milliseconds since 1970.
    pub time: u64,
    pub method: String,
    pub url: String,
    pub host: String,
    /// The full text that left the computer: the address, the headers, and the body.
    pub sent: String,
    pub status: Option<u16>,
    /// The size of the reply in bytes.
    pub received: usize,
    /// Why the host refused the fetch, or why it failed.
    pub error: Option<String>,
}

static LOG: Mutex<Option<HashMap<String, VecDeque<LogEntry>>>> = Mutex::new(None);

pub fn log(plugin: &str, entry: LogEntry) {
    if let Ok(mut log) = LOG.lock() {
        let list = log.get_or_insert_with(HashMap::new).entry(plugin.to_string()).or_default();
        if list.len() >= LOG_SIZE {
            list.pop_front();
        }
        list.push_back(entry);
    }
}

pub fn log_of(plugin: &str) -> Vec<LogEntry> {
    LOG.lock().ok().and_then(|log| log.as_ref().and_then(|log| log.get(plugin)).map(|list| list.iter().cloned().collect())).unwrap_or_default()
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

/// The text that leaves the computer for a request (for the log).
pub fn sent_text(request: &Value) -> String {
    let mut text = format!("{} {}\n", request["method"].as_str().unwrap_or("GET"), request["url"].as_str().unwrap_or(""));
    for (key, value) in request["headers"].as_object().into_iter().flatten() {
        text.push_str(&format!("{key}: {}\n", value.as_str().unwrap_or("")));
    }
    if let Some(body) = request["body"].as_str() {
        text.push('\n');
        text.push_str(body);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        let hosts = vec!["en.wiktionary.org".to_string(), "*.example.org".to_string()];
        assert_eq!(check_url("https://en.wiktionary.org/w/api.php?x=1", &hosts).unwrap(), "en.wiktionary.org");
        assert_eq!(check_url("https://EN.Wiktionary.org.:443/", &hosts).unwrap(), "en.wiktionary.org");
        assert!(check_url("https://a.example.org/", &hosts).is_ok());
        assert!(check_url("https://example.org/", &hosts).is_err(), "only sub-domains");
        assert!(check_url("http://en.wiktionary.org/", &hosts).is_err());
        assert!(check_url("https://de.wiktionary.org/", &hosts).is_err());
        assert!(check_url("https://en.wiktionary.org@evil.com/", &hosts).is_err());
        assert!(check_url("https://evil.com/?en.wiktionary.org", &hosts).is_err());
        assert!(check_url("https://en.wiktionary.org:8080/", &hosts).is_err());
        let any = vec!["*".to_string()];
        for bad in ["https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://printer.local/", "https://10.0.0.1/", "https://nas/", "https://0x7f.0.0.1/"] {
            assert!(check_url(bad, &any).is_err(), "{bad}");
        }
        assert!(check_url("https://example.com/", &any).is_ok());
    }

    #[test]
    fn tickets_keep_only_declared_inputs() {
        let tools = json!([{ "id": "check", "inputs": [
            { "key": "word", "kind": "text", "maxLength": 5 },
            { "key": "depth", "kind": "choice", "choices": [{ "value": "exact" }, { "value": "smart" }] },
        ] }]);
        let params = json!({ "tool": "check", "inputs": { "word": "mako", "depth": "smart", "vault": "/Users/x" }, "vaultPath": "/Users/x", "locale": "zh-Hant" });
        assert_eq!(ticket(&tools, &params).unwrap(), json!({ "tool": "check", "inputs": { "word": "mako", "depth": "smart" }, "locale": "zh-Hant" }));
        assert!(ticket(&tools, &json!({ "tool": "check", "inputs": { "word": "toolong" } })).is_err());
        assert!(ticket(&tools, &json!({ "tool": "check", "inputs": { "depth": "all" } })).is_err());
        assert!(ticket(&tools, &json!({ "tool": "check", "inputs": { "word": { "text": "a" } } })).is_err());
        assert!(ticket(&tools, &json!({ "tool": "other" })).is_err());
        let with_document = json!([{ "id": "read", "inputs": [{ "key": "doc", "kind": "document" }] }]);
        assert!(ticket(&with_document, &json!({ "tool": "read", "inputs": {} })).is_err());
    }

    #[test]
    fn fetches_are_checked_logged_and_redirects_checked_again() {
        let hosts = vec!["a.org".to_string()];
        let sent = std::sync::Mutex::new(Vec::new());
        let send = |request: Value| {
            let url = request["url"].as_str().unwrap().to_string();
            sent.lock().unwrap().push(url.clone());
            Ok(if url.ends_with("/old") { json!({ "status": 301, "location": "/new", "body": "" }) } else if url.ends_with("/away") { json!({ "status": 302, "location": "https://evil.com/", "body": "" }) } else { json!({ "status": 200, "body": "ok" }) })
        };
        let reply = fetch_checked("test-a", &hosts, &json!({ "url": "https://a.org/old" }), &send).unwrap();
        assert_eq!(reply, json!({ "status": 200, "body": "ok" }));
        assert!(fetch_checked("test-a", &hosts, &json!({ "url": "https://a.org/away" }), &send).is_err());
        assert!(fetch_checked("test-a", &hosts, &json!({ "url": "https://b.org/" }), &send).is_err());
        assert_eq!(*sent.lock().unwrap(), ["https://a.org/old", "https://a.org/new", "https://a.org/away"]);
        let log = log_of("test-a");
        assert_eq!(log.len(), 5);
        assert!(log.iter().filter(|entry| entry.error.is_some()).count() == 2);
        assert!(log[0].sent.starts_with("GET https://a.org/old"));
    }

    #[test]
    fn gate_requests() {
        let request = gate_request(&json!({ "method": "get", "headers": { "Accept": "application/json" } }), "https://a.org/").unwrap();
        assert_eq!(request["method"], "GET");
        assert_eq!(request["headers"]["accept"], "application/json");
        assert!(gate_request(&json!({ "headers": { "Cookie": "a" } }), "https://a.org/").is_err());
        assert!(gate_request(&json!({ "method": "DELETE" }), "https://a.org/").is_err());
        assert_eq!(redirect_target("https://a.org/x/y", "/z"), "https://a.org/z");
        assert_eq!(redirect_target("https://a.org", "https://b.org/"), "https://b.org/");
    }
}
