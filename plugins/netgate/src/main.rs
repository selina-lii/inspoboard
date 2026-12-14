//! The network gate: sends one checked web request for each `fetch` call. See README.md.

use std::io::Read;

use inspoboard_plugin::{Context, Value, json};

/// The largest body that the gate reads (bytes).
const MAX_BODY: u64 = 8 * 1024 * 1024;
/// The largest download (bytes): plugin packages of the store.
const MAX_DOWNLOAD: u64 = 1024 * 1024 * 1024;

fn main() {
    inspoboard_plugin::run(handle);
}

fn handle(_context: &Context, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "info" => Ok(json!({ "title": "Network gate", "tools": [] })),
        "fetch" => fetch(params),
        "download" => download(params),
        _ => Err(format!("Unknown method \"{method}\".")),
    }
}

fn agent(seconds: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(std::time::Duration::from_secs(seconds)))
        .user_agent("Inspoboard-plugin/2")
        .build()
        .into()
}

/// A GET whose body goes into `downloads/<file>` in the folder of the gate (the only folder where it can write). The
/// host checked the address; it follows the redirects itself (each one checked again). Reply: `{"status",
/// "location"}`, and `{"file", "size"}` when the body is saved.
fn download(params: &Value) -> Result<Value, String> {
    let url = params.get("url").and_then(Value::as_str).ok_or("\"url\" is missing.")?;
    if !url.starts_with("https://") {
        return Err("Only https addresses.".to_string());
    }
    let file = params.get("file").and_then(Value::as_str).ok_or("\"file\" is missing.")?;
    if file.is_empty() || file.starts_with('.') || !file.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err(format!("\"{file}\" is not a download file name."));
    }
    let mut request = ureq::http::Request::builder().method("GET").uri(url);
    if let Some(headers) = params.get("headers").and_then(Value::as_object) {
        for (key, value) in headers {
            if let Some(value) = value.as_str() {
                request = request.header(key.as_str(), value);
            }
        }
    }
    let request = request.body(String::new()).map_err(|error| error.to_string())?;
    let mut response = agent(600).run(request).map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let location = response.headers().get("location").and_then(|value| value.to_str().ok()).map(str::to_string);
    if status != 200 {
        return Ok(json!({ "status": status, "location": location }));
    }
    let folder = std::path::PathBuf::from(std::env::var("INSPOBOARD_PLUGIN_DIR").map_err(|_| "No plugin folder.")?).join("downloads");
    let path = folder.join(file);
    let mut out = std::fs::File::create(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let size = std::io::copy(&mut response.body_mut().as_reader().take(MAX_DOWNLOAD + 1), &mut out).map_err(|error| error.to_string())?;
    if size > MAX_DOWNLOAD {
        drop(out);
        let _ = std::fs::remove_file(&path);
        return Err("The download is too large.".to_string());
    }
    Ok(json!({ "status": status, "location": location, "file": file, "size": size }))
}

fn fetch(params: &Value) -> Result<Value, String> {
    let url = params.get("url").and_then(Value::as_str).ok_or("\"url\" is missing.")?;
    if !url.starts_with("https://") {
        return Err("Only https addresses.".to_string());
    }
    let method = params.get("method").and_then(Value::as_str).unwrap_or("GET");
    let agent = agent(30);
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(headers) = params.get("headers").and_then(Value::as_object) {
        for (key, value) in headers {
            if let Some(value) = value.as_str() {
                request = request.header(key.as_str(), value);
            }
        }
    }
    let body = params.get("body").and_then(Value::as_str).unwrap_or("").to_string();
    let request = request.body(body).map_err(|error| error.to_string())?;
    let mut response = agent.run(request).map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let location = response.headers().get("location").and_then(|value| value.to_str().ok()).map(str::to_string);
    let mut bytes = Vec::new();
    response.body_mut().as_reader().take(MAX_BODY).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    Ok(json!({ "status": status, "location": location, "body": String::from_utf8_lossy(&bytes) }))
}
