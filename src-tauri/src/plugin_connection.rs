//! One request-reply link to a plugin program: JSON lines on its stdin and stdout (docs/PLUGINS.md). No Tauri: the
//! local plugin site (tools/plugin-site) uses this file too.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

type Pending = Arc<Mutex<HashMap<u64, Sender<Result<Value, String>>>>>;
type Writer = Arc<Mutex<Box<dyn Write + Send>>>;
/// Answers a request of the plugin to the host (protocol 2: `fetch`): (method, params) → the result.
pub type OnRequest = Arc<dyn Fn(&str, Value) -> Result<Value, String> + Send + Sync>;

/// One request-reply link to a plugin. It works on any reader and writer, so tests can use pipes.
pub struct Connection {
    writer: Writer,
    pending: Pending,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
}

impl Connection {
    /// Starts a thread that reads replies and notifications. `on_notify` gets each notification. `on_request` answers
    /// the requests of the plugin (a message with `id` and `method`), each on its own thread.
    pub fn start(reader: impl BufRead + Send + 'static, writer: Box<dyn Write + Send>, on_notify: Box<dyn Fn(Value) + Send>, on_request: OnRequest) -> Self {
        let pending: Pending = Arc::default();
        let alive = Arc::new(AtomicBool::new(true));
        let writer: Writer = Arc::new(Mutex::new(writer));
        let thread_pending = pending.clone();
        let thread_alive = alive.clone();
        let thread_writer = writer.clone();
        std::thread::spawn(move || {
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    eprintln!("plugin: a line is not JSON: {line}");
                    continue;
                };
                if let (Some(id), Some(method)) = (message.get("id").cloned(), message.get("method").and_then(Value::as_str).map(str::to_string)) {
                    let params = message.get("params").cloned().unwrap_or(Value::Null);
                    let on_request = on_request.clone();
                    let writer = thread_writer.clone();
                    std::thread::spawn(move || {
                        let reply = match on_request(&method, params) {
                            Ok(result) => json!({ "id": id, "result": result }),
                            Err(message) => json!({ "id": id, "error": { "message": message } }),
                        };
                        if let Ok(mut writer) = writer.lock() {
                            let _ = writeln!(writer, "{reply}").and_then(|()| writer.flush());
                        }
                    });
                } else if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    let sender = thread_pending.lock().ok().and_then(|mut map| map.remove(&id));
                    if let Some(sender) = sender {
                        let _ = sender.send(reply_of(&message));
                    }
                } else if message.get("method").is_some() {
                    on_notify(message);
                }
            }
            // The plugin stopped. All open calls fail.
            thread_alive.store(false, Ordering::SeqCst);
            if let Ok(mut map) = thread_pending.lock() {
                for (_, sender) in map.drain() {
                    let _ = sender.send(Err("The plugin stopped.".to_string()));
                }
            }
        });
        Connection { writer, pending, next_id: AtomicU64::new(1), alive }
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Sends a request and waits for its reply. Many calls can wait at the same time.
    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("The plugin stopped.".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().map_err(|_| "Internal lock error.".to_string())?.insert(id, sender);
        let line = json!({ "id": id, "method": method, "params": params }).to_string();
        {
            let mut writer = self.writer.lock().map_err(|_| "Internal lock error.".to_string())?;
            let sent = writeln!(writer, "{line}").and_then(|()| writer.flush());
            if let Err(error) = sent {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                return Err(format!("The plugin does not accept input: {error}"));
            }
        }
        receiver.recv().unwrap_or_else(|_| Err("The plugin stopped.".to_string()))
    }
}

fn reply_of(message: &Value) -> Result<Value, String> {
    if let Some(error) = message.get("error") {
        let text = error.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| error.to_string());
        return Err(text);
    }
    Ok(message.get("result").cloned().unwrap_or(Value::Null))
}

/// A plugin request when the plugin has no network: refused.
pub fn no_requests() -> OnRequest {
    Arc::new(|method: &str, _| Err(format!("The host does not answer \"{method}\" for this plugin.")))
}

