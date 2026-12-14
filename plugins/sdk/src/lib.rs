//! The Inspoboard plugin SDK, protocol 2 (docs/PLUGIN-PROTOCOL-2.md).
//!
//! - [`run`] reads requests from stdin, one JSON line each, and calls the handler on a thread for each request.
//! - `cancel` is built in: it sets the cancel flag of each running request ([`Context::cancelled`]).
//! - [`Context::progress`] sends a progress note. [`Context::fetch`] asks the host to fetch a web address: a plugin
//!   has no network of its own (it runs in a sandbox). The host checks the address against `network.hosts`.
//! - Messages from the host without `method` are replies to the fetches of the plugin.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

pub use serde_json::{Value, json};

/// The protocol version that the SDK speaks.
pub const PROTOCOL: u64 = 2;
/// A fetch waits at most this long for the host.
const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

type Out = Arc<Mutex<Box<dyn Write + Send>>>;
type Waiting = Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>;

/// What a handler gets with each request.
pub struct Context {
    out: Out,
    cancel: Arc<AtomicBool>,
    waiting: Waiting,
    next_id: Arc<AtomicU64>,
}

/// A web request. Only `https` addresses of hosts in `network.hosts` pass the host.
#[derive(Debug, Clone, Default)]
pub struct FetchRequest {
    pub url: String,
    /// `GET` if empty.
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

impl FetchRequest {
    pub fn get(url: impl Into<String>) -> Self {
        FetchRequest { url: url.into(), method: "GET".to_string(), ..Default::default() }
    }
}

#[derive(Debug, Clone)]
pub struct FetchResponse {
    pub status: u16,
    /// The body as text (UTF-8).
    pub body: String,
}

impl FetchResponse {
    /// The body as JSON.
    pub fn json(&self) -> Result<Value, String> {
        serde_json::from_str(&self.body).map_err(|error| format!("The reply is not JSON: {error}"))
    }
}

impl Context {
    /// True after a `cancel`. A long task checks it often and stops with an error.
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    /// Sends a progress note, for example `{"done": 2, "total": 5}` or `{"partial": {"results": [...]}}`.
    pub fn progress(&self, params: Value) {
        write_line(&self.out, &json!({ "method": "progress", "params": params }));
    }

    /// Asks the host to fetch an address. The host refuses an address that is not in `network.hosts`.
    pub fn fetch(&self, request: &FetchRequest) -> Result<FetchResponse, String> {
        if self.cancelled() {
            return Err("Canceled.".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel();
        self.waiting.lock().map_err(|_| "Internal lock error.")?.insert(id, sender);
        let headers: serde_json::Map<String, Value> = request.headers.iter().map(|(key, value)| (key.clone(), Value::String(value.clone()))).collect();
        let method = if request.method.is_empty() { "GET" } else { request.method.as_str() };
        write_line(&self.out, &json!({ "id": id, "method": "fetch", "params": { "url": request.url, "method": method, "headers": headers, "body": request.body } }));
        let reply = receiver.recv_timeout(FETCH_TIMEOUT).unwrap_or_else(|_| Err("The host did not answer the fetch.".to_string()));
        if let Ok(mut waiting) = self.waiting.lock() {
            waiting.remove(&id);
        }
        let value = reply?;
        Ok(FetchResponse {
            status: value.get("status").and_then(Value::as_u64).unwrap_or(0) as u16,
            body: value.get("body").and_then(Value::as_str).unwrap_or("").to_string(),
        })
    }
}

fn write_line(out: &Out, value: &Value) {
    if let Ok(mut out) = out.lock() {
        let _ = writeln!(out, "{value}");
        let _ = out.flush();
    }
}

/// The handler: (context, method, params) → the result or an error text. `cancel` never reaches it.
pub type Handler = dyn Fn(&Context, &str, &Value) -> Result<Value, String> + Send + Sync;

/// Runs the plugin on stdin and stdout until stdin closes.
pub fn run(handler: impl Fn(&Context, &str, &Value) -> Result<Value, String> + Send + Sync + 'static) {
    let stdin = std::io::stdin();
    serve(stdin.lock(), Box::new(std::io::stdout()), Arc::new(handler));
}

/// The loop on any reader and writer (tests use pipes).
pub fn serve(reader: impl BufRead, writer: Box<dyn Write + Send>, handler: Arc<Handler>) {
    let out: Out = Arc::new(Mutex::new(writer));
    let waiting: Waiting = Arc::default();
    let next_id = Arc::new(AtomicU64::new(1));
    let running: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>> = Arc::default();
    let mut threads = Vec::new();
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            eprintln!("A line is not JSON: {line}");
            continue;
        };
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let Some(method) = message.get("method").and_then(Value::as_str).map(str::to_string) else {
            // A reply of the host to a fetch.
            if let Some(number) = id.as_u64()
                && let Some(sender) = waiting.lock().ok().and_then(|mut map| map.remove(&number))
            {
                let reply = match message.get("error") {
                    Some(error) => Err(error.get("message").and_then(Value::as_str).unwrap_or("The fetch failed.").to_string()),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = sender.send(reply);
            }
            continue;
        };
        if method == "cancel" {
            if let Ok(map) = running.lock() {
                for flag in map.values() {
                    flag.store(true, Ordering::SeqCst);
                }
            }
            write_line(&out, &json!({ "id": id, "result": null }));
            continue;
        }
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let cancel = Arc::new(AtomicBool::new(false));
        let key = id.to_string();
        if let Ok(mut map) = running.lock() {
            map.insert(key.clone(), cancel.clone());
        }
        let context = Context { out: out.clone(), cancel, waiting: waiting.clone(), next_id: next_id.clone() };
        let handler = handler.clone();
        let running = running.clone();
        let out = out.clone();
        threads.push(std::thread::spawn(move || {
            let reply = match handler(&context, &method, &params) {
                Ok(result) => json!({ "id": id, "result": result }),
                Err(message) => json!({ "id": id, "error": { "message": message } }),
            };
            if let Ok(mut map) = running.lock() {
                map.remove(&key);
            }
            write_line(&out, &reply);
        }));
    }
    for thread in threads {
        let _ = thread.join();
    }
}

/// The text value of a tool input, or an error that names it.
pub fn input_text<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params.get("inputs").and_then(|inputs| inputs.get(key)).and_then(Value::as_str).ok_or_else(|| format!("The input \"{key}\" is missing."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, pipe};

    #[test]
    fn requests_cancel_and_fetch() {
        let (plugin_in, mut host_out) = pipe().unwrap();
        let (host_in, plugin_out) = pipe().unwrap();
        let worker = std::thread::spawn(move || {
            serve(
                BufReader::new(plugin_in),
                Box::new(plugin_out),
                Arc::new(|context: &Context, method: &str, params: &Value| match method {
                    "echo" => Ok(params.clone()),
                    "wait" => {
                        while !context.cancelled() {
                            std::thread::sleep(std::time::Duration::from_millis(5));
                        }
                        Err("Canceled.".to_string())
                    }
                    "get" => context.fetch(&FetchRequest::get("https://example.org/")).map(|reply| json!(reply.body)),
                    _ => Err("unknown".to_string()),
                }),
            )
        });
        let mut lines = BufReader::new(host_in).lines();
        let mut next = || serde_json::from_str::<Value>(&lines.next().unwrap().unwrap()).unwrap();

        writeln!(host_out, r#"{{"id":1,"method":"echo","params":{{"a":1}}}}"#).unwrap();
        assert_eq!(next(), json!({ "id": 1, "result": { "a": 1 } }));

        writeln!(host_out, r#"{{"id":2,"method":"wait"}}"#).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        writeln!(host_out, r#"{{"id":3,"method":"cancel"}}"#).unwrap();
        let (a, b) = (next(), next());
        let replies = [a, b];
        assert!(replies.contains(&json!({ "id": 3, "result": null })));
        assert!(replies.contains(&json!({ "id": 2, "error": { "message": "Canceled." } })));

        writeln!(host_out, r#"{{"id":4,"method":"get"}}"#).unwrap();
        let fetch = next();
        assert_eq!(fetch["method"], "fetch");
        assert_eq!(fetch["params"]["url"], "https://example.org/");
        writeln!(host_out, "{}", json!({ "id": fetch["id"], "result": { "status": 200, "body": "hi" } })).unwrap();
        assert_eq!(next(), json!({ "id": 4, "result": "hi" }));

        drop(host_out);
        worker.join().unwrap();
    }
}
