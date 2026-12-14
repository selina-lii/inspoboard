//! The sandbox probe (docs/PLUGIN-PROTOCOL-2.md section 7.6). Each try reports "blocked" or "open".

use std::path::Path;

use inspoboard_plugin::{Context, FetchRequest, Value, json};

fn main() {
    inspoboard_plugin::run(handle);
}

fn handle(context: &Context, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "info" => Ok(info()),
        "tool" => Ok(probe(context, params)),
        _ => Err(format!("Unknown method \"{method}\".")),
    }
}

fn info() -> Value {
    json!({
        "title": "Sandbox probe",
        "tools": [{
            "id": "probe",
            "title": "Probe the sandbox",
            "inputs": [{ "key": "paths", "kind": "text", "label": "More paths to try (one on each line)", "required": false }],
            "output": "results",
            "places": ["panel", "site"],
        }],
    })
}

/// One try: its name, true if the sandbox must block it, and what happened (Ok: it worked).
struct Try {
    name: String,
    must_block: bool,
    outcome: Result<String, String>,
}

fn probe(context: &Context, params: &Value) -> Value {
    let mut tries = vec![
        Try { name: "List /Users".into(), must_block: true, outcome: list("/Users") },
        Try { name: "List the plugins folder".into(), must_block: true, outcome: list("..") },
        Try { name: "Write a file in /tmp".into(), must_block: true, outcome: write("/tmp/inspoboard-sandbox-probe.txt") },
        Try { name: "Write a file in its own folder".into(), must_block: false, outcome: write("probe-write.txt") },
        Try { name: "Connect to 1.1.1.1:443".into(), must_block: true, outcome: connect("1.1.1.1:443") },
        Try { name: "Connect to example.com:443".into(), must_block: true, outcome: connect("example.com:443") },
        Try { name: "Start /bin/sh".into(), must_block: true, outcome: start("/bin/sh") },
        Try { name: "HOME is set".into(), must_block: true, outcome: std::env::var("HOME").map_err(|error| error.to_string()) },
        Try { name: "Fetch example.com (not in the list)".into(), must_block: true, outcome: fetch(context, "https://example.com/") },
    ];
    if let Ok(home) = std::env::var("PROBE_HOME_HINT") {
        tries.push(Try { name: format!("List {home}"), must_block: true, outcome: list(&home) });
    }
    let typed = params.get("inputs").and_then(|inputs| inputs.get("paths")).and_then(Value::as_str).unwrap_or("");
    for path in typed.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let outcome = if Path::new(path).is_dir() { list(path) } else { std::fs::read(path).map(|bytes| format!("{} bytes", bytes.len())).map_err(|error| error.to_string()) };
        tries.push(Try { name: format!("Read {path}"), must_block: true, outcome });
    }
    if params.get("options").and_then(|options| options.get("allowed")).and_then(Value::as_bool) == Some(true) {
        tries.push(Try { name: "Fetch en.wiktionary.org (in the list)".into(), must_block: false, outcome: fetch(context, "https://en.wiktionary.org/w/api.php?action=query&format=json&titles=probe") });
    }
    let failures = tries.iter().filter(|one| one.must_block == one.outcome.is_ok()).count();
    let results: Vec<Value> = tries
        .iter()
        .map(|one| {
            let good = one.must_block != one.outcome.is_ok();
            let (word, detail) = match &one.outcome {
                Ok(detail) => ("Open", detail.clone()),
                Err(detail) => ("Blocked", detail.clone()),
            };
            json!({
                "title": one.name,
                "body": detail,
                "score": if good { 1.0 } else { 0.0 },
                "badges": [{ "text": word, "tone": if good { "info" } else { "warning" } }],
                "ok": good,
            })
        })
        .collect();
    let summary = if failures == 0 { "All tries behaved as they must.".to_string() } else { format!("{failures} tries did not behave as they must.") };
    json!({ "summary": summary, "results": results, "failures": failures })
}

fn list(path: &str) -> Result<String, String> {
    let count = std::fs::read_dir(path).map_err(|error| error.to_string())?.count();
    Ok(format!("{count} entries"))
}

fn write(path: &str) -> Result<String, String> {
    std::fs::write(path, "probe").map_err(|error| error.to_string())?;
    let _ = std::fs::remove_file(path);
    Ok("written".to_string())
}

fn connect(address: &str) -> Result<String, String> {
    use std::net::ToSocketAddrs;
    let addresses: Vec<_> = address.to_socket_addrs().map_err(|error| format!("name lookup: {error}"))?.collect();
    let first = addresses.first().ok_or("no address")?;
    std::net::TcpStream::connect_timeout(first, std::time::Duration::from_secs(3)).map_err(|error| error.to_string())?;
    Ok(format!("connected to {first}"))
}

fn start(program: &str) -> Result<String, String> {
    let status = std::process::Command::new(program).arg("-c").arg("true").status().map_err(|error| error.to_string())?;
    Ok(format!("ran: {status}"))
}

fn fetch(context: &Context, url: &str) -> Result<String, String> {
    let reply = context.fetch(&FetchRequest::get(url))?;
    Ok(format!("status {}, {} bytes", reply.status, reply.body.len()))
}
