//! The plugin store in the app (docs/PLUGIN-PROTOCOL-2.md section 9; SPEC 7.7).
//!
//! - The list: the bundled catalog (site/store/catalog.json, part of the app build) says what each plugin does and
//!   what it can reach. The versions that can be installed come from the GitHub releases of the app.
//! - The core app has no network code (SPEC P6): each request goes through the network gate (plugins/netgate), with
//!   the same checks as the requests of plugins (plugin_net.rs: HTTPS, the store hosts only, each redirect checked).
//!   The requests are in the request log under "store". They send nothing of the user: they ask for public files.
//! - The store goes online only when the user opens it (the list) and presses Install (the download).
//! - A download must match the SHA-256 in the manifest.json of its release (scripts/release.mjs). Then the app shows
//!   the same checks and trust prompt as an import from a file (plugin_install.rs).
//! - Without the network gate, the store shows the catalog only. The app has the network gate inside it
//!   (bundled-plugins/netgate): "Set up the store" installs it into the plugins folder.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

/// The GitHub repository of the releases.
const REPO: &str = "selina-lii/inspoboard";
/// The hosts of the store: the GitHub API, and the hosts of release downloads (GitHub sends a redirect).
const HOSTS: [&str; 4] = ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
/// The name of the store in the request log.
pub const LOG_NAME: &str = "store";

/// A plugin package in a release, for this system.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreItem {
    pub id: String,
    pub version: String,
    /// The app release that has it (for example "1.0.0").
    pub release: String,
    pub file: String,
    pub url: String,
    pub size: u64,
    /// The address of the manifest.json of that release (with the SHA-256 of each file).
    #[serde(skip)]
    pub manifest: String,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreList {
    /// False: no network gate. The store shows the catalog only.
    pub gate: bool,
    /// True: the app has a network gate inside it, so "Set up the store" can install it.
    pub bundled_gate: bool,
    pub items: Vec<StoreItem>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreDownload {
    /// The checked package (in the cache folder of the app). Import it as a file that the user chose.
    pub path: String,
    pub inspection: crate::plugin_install::Inspection,
}

/// The system and the processors of this app, as in the release file names (scripts/release.mjs).
fn platform() -> (&'static str, [&'static str; 2]) {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    (os, [arch, "universal"])
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |text: &str| text.split(['.', '-']).map(|part| part.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parts(a).cmp(&parts(b))
}

/// A plugin file name: `inspoboard-<id>-<version>-<system>-<processor>.zip` → (id, version, system, processor).
fn parse_file(name: &str) -> Option<(String, String, String, String)> {
    let rest = name.strip_prefix("inspoboard-")?.strip_suffix(".zip")?;
    let mut parts = rest.rsplitn(4, '-');
    let arch = parts.next()?;
    let os = parts.next()?;
    let version = parts.next()?;
    let id = parts.next()?;
    let valid_id = !id.is_empty() && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    (valid_id && version.starts_with(|c: char| c.is_ascii_digit())).then(|| (id.to_string(), version.to_string(), os.to_string(), arch.to_string()))
}

/// The newest package of each plugin for this system, from the reply of the GitHub releases API. Drafts and releases
/// without a manifest.json are left out.
pub fn items_from(releases: &Value, os: &str, archs: &[&str]) -> Vec<StoreItem> {
    let mut best: BTreeMap<String, StoreItem> = BTreeMap::new();
    for release in releases.as_array().into_iter().flatten() {
        if release.get("draft").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let tag = release.get("tag_name").and_then(Value::as_str).unwrap_or("");
        let assets: Vec<&Value> = release.get("assets").and_then(Value::as_array).into_iter().flatten().collect();
        let url_of = |asset: &Value| asset.get("browser_download_url").and_then(Value::as_str).unwrap_or("").to_string();
        let Some(manifest) = assets.iter().find(|asset| asset.get("name").and_then(Value::as_str) == Some("manifest.json")).map(|asset| url_of(asset)) else {
            continue;
        };
        for asset in &assets {
            let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
            let Some((id, version, file_os, arch)) = parse_file(name) else { continue };
            if file_os != os || !archs.contains(&arch.as_str()) {
                continue;
            }
            let item = StoreItem { id: id.clone(), version, release: tag.trim_start_matches('v').to_string(), file: name.to_string(), url: url_of(asset), size: asset.get("size").and_then(Value::as_u64).unwrap_or(0), manifest: manifest.clone() };
            let newer = best.get(&id).is_none_or(|old| {
                compare_versions(&item.version, &old.version).then_with(|| (item.file.contains(archs[0])).cmp(&old.file.contains(archs[0]))).is_gt()
            });
            if newer {
                best.insert(id, item);
            }
        }
    }
    best.into_values().collect()
}

/// The SHA-256 of a file in the manifest.json of a release.
pub fn sha_of(manifest: &Value, file: &str) -> Option<String> {
    manifest.get("files")?.as_array()?.iter().find(|entry| entry.get("file").and_then(Value::as_str) == Some(file))?.get("sha256")?.as_str().map(str::to_ascii_lowercase)
}

fn hosts() -> Vec<String> {
    HOSTS.iter().map(|host| host.to_string()).collect()
}

/// A GET through the gate: the body as text.
fn get(app: &AppHandle, url: &str) -> Result<String, String> {
    let state = app.state::<crate::plugin_host::PluginState>();
    let params = json!({ "url": url, "method": "GET", "headers": { "accept": "application/vnd.github+json" } });
    let reply = crate::plugin_net::fetch_checked(LOG_NAME, &hosts(), &params, &|request| crate::plugin_host::gate_connection(app, &state)?.call("fetch", request))?;
    let status = reply.get("status").and_then(Value::as_u64).unwrap_or(0);
    if status != 200 {
        return Err(format!("{url}: the server answered {status}."));
    }
    Ok(reply.get("body").and_then(Value::as_str).unwrap_or("").to_string())
}

fn list(app: &AppHandle) -> Result<Vec<StoreItem>, String> {
    let body = get(app, &format!("https://api.github.com/repos/{REPO}/releases?per_page=30"))?;
    let releases: Value = serde_json::from_str(&body).map_err(|error| format!("The list of releases is not JSON: {error}"))?;
    let (os, archs) = platform();
    Ok(items_from(&releases, os, &archs))
}

/// The folder of the network gate in the app bundle, if the app has one.
fn bundled_gate(app: &AppHandle) -> Option<PathBuf> {
    let folder = app.path().resource_dir().ok()?.join("bundled-plugins").join("netgate");
    folder.join(crate::plugin_host::MANIFEST_FILE).is_file().then_some(folder)
}

/// The store: is the gate there, and the packages for this system (only with the gate: else no network).
#[tauri::command(async)]
pub fn store_list(app: AppHandle) -> Result<StoreList, String> {
    let root = crate::plugin_host::plugins_root(&app)?;
    let bundled_gate = bundled_gate(&app).is_some();
    if crate::plugin_host::gate_folder(&root).is_none() {
        return Ok(StoreList { gate: false, bundled_gate, items: Vec::new() });
    }
    Ok(StoreList { gate: true, bundled_gate, items: list(&app)? })
}

/// Installs the network gate that the app has inside it into the plugins folder (with the usual import checks).
#[tauri::command(async)]
pub fn store_setup(app: AppHandle) -> Result<String, String> {
    let root = crate::plugin_host::plugins_root(&app)?;
    if crate::plugin_host::gate_folder(&root).is_some() {
        return Ok("netgate".to_string());
    }
    if root.join("netgate").exists() {
        return Err("The Network gate plugin is there, but it is turned off or broken. Turn it on in the list of installed plugins.".to_string());
    }
    let folder = bundled_gate(&app).ok_or("This app build has no network gate inside it. Import the Network gate plugin from a file.")?;
    let name = crate::plugin_install::import(&folder, "", &root)?;
    crate::debug_log::write("plugin", "store: installed the network gate of the app.");
    Ok(name)
}

/// The SHA-256 of a file (lower-case hex).
fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|error| error.to_string())?;
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Downloads the newest package of a plugin through the gate, checks its size and SHA-256, and reads its checks.
/// The user then sees the trust prompt, as for a file.
#[tauri::command(async)]
pub fn store_download(app: AppHandle, id: String) -> Result<StoreDownload, String> {
    let root = crate::plugin_host::plugins_root(&app)?;
    let gate = crate::plugin_host::gate_folder(&root).ok_or("The store needs the Network gate plugin.")?;
    let item = list(&app)?.into_iter().find(|item| item.id == id).ok_or_else(|| format!("No release has the plugin \"{id}\" for this system."))?;
    let manifest: Value = serde_json::from_str(&get(&app, &item.manifest)?).map_err(|error| format!("The manifest.json of the release is not JSON: {error}"))?;
    let sha = sha_of(&manifest, &item.file).ok_or_else(|| format!("The release has no SHA-256 for {}: the app does not install it.", item.file))?;
    // The gate writes only in its downloads folder. Old downloads go first.
    let downloads = gate.join(crate::plugin_sandbox::DOWNLOADS);
    let _ = fs::remove_dir_all(&downloads);
    fs::create_dir_all(&downloads).map_err(|error| format!("{}: {error}", downloads.display()))?;
    let state = app.state::<crate::plugin_host::PluginState>();
    let result = crate::plugin_net::download_checked(LOG_NAME, &hosts(), &item.url, &item.file, &|request| crate::plugin_host::gate_connection(&app, &state)?.call("download", request));
    let saved = downloads.join(&item.file);
    let checked = result.and_then(|_| {
        let size = fs::metadata(&saved).map_err(|error| format!("{}: {error}", saved.display()))?.len();
        if item.size != 0 && size != item.size {
            return Err(format!("The download has {size} bytes, not {}.", item.size));
        }
        if sha256_file(&saved)? != sha {
            return Err("The download does not match the SHA-256 of its release. The app does not install it.".to_string());
        }
        // Into the cache folder of the app: the gate cannot change it there.
        let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("store-downloads");
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&cache).map_err(|error| format!("{}: {error}", cache.display()))?;
        let path = cache.join(&item.file);
        fs::copy(&saved, &path).map_err(|error| format!("{}: {error}", path.display()))?;
        // The copy is checked again: the gate could change its file after the first check.
        if sha256_file(&path)? != sha {
            let _ = fs::remove_file(&path);
            return Err("The download changed after the check. The app does not install it.".to_string());
        }
        Ok(path)
    });
    let _ = fs::remove_dir_all(&downloads);
    let path = checked?;
    let inspection = crate::plugin_install::inspect(&path, Some(&root))?;
    crate::debug_log::write("plugin", &format!("store: downloaded {} ({} bytes, SHA-256 checked).", item.file, item.size));
    Ok(StoreDownload { path: path.to_string_lossy().to_string(), inspection })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plugin_file_names() {
        assert_eq!(parse_file("inspoboard-name-check-0.1.0-macos-universal.zip"), Some(("name-check".into(), "0.1.0".into(), "macos".into(), "universal".into())));
        assert_eq!(parse_file("inspoboard-web-0.2.10-windows-x64.zip"), Some(("web".into(), "0.2.10".into(), "windows".into(), "x64".into())));
        assert_eq!(parse_file("Inspoboard-1.0.0-macos-universal.app.zip"), None);
        assert_eq!(parse_file("inspoboard-../x-1-macos-arm64.zip"), None);
    }

    #[test]
    fn finds_the_newest_package_for_this_system() {
        let asset = |name: &str| json!({ "name": name, "size": 10, "browser_download_url": format!("https://github.com/r/releases/download/v/{name}") });
        let releases = json!([
            { "tag_name": "v1.1.0", "draft": false, "assets": [asset("inspoboard-web-0.3.0-macos-arm64.zip"), asset("inspoboard-web-0.3.0-windows-x64.zip"), asset("manifest.json")] },
            { "tag_name": "v1.2.0", "draft": true, "assets": [asset("inspoboard-web-0.9.0-macos-arm64.zip"), asset("manifest.json")] },
            { "tag_name": "v1.0.0", "draft": false, "assets": [asset("inspoboard-web-0.2.0-macos-universal.zip"), asset("inspoboard-chinese-0.1.0-macos-universal.zip"), asset("manifest.json")] },
            { "tag_name": "v0.9.0", "draft": false, "assets": [asset("inspoboard-voice-0.1.0-macos-universal.zip")] },
        ]);
        let items = items_from(&releases, "macos", &["arm64", "universal"]);
        let found: Vec<(&str, &str, &str)> = items.iter().map(|item| (item.id.as_str(), item.version.as_str(), item.release.as_str())).collect();
        assert_eq!(found, [("chinese", "0.1.0", "1.0.0"), ("web", "0.3.0", "1.1.0")]);
        assert!(items[1].manifest.ends_with("/manifest.json"));
        assert!(items_from(&releases, "linux", &["x64", "universal"]).is_empty());
    }

    #[test]
    fn reads_the_sha_of_a_file() {
        let manifest = json!({ "files": [{ "file": "a.zip", "sha256": "ABC" }] });
        assert_eq!(sha_of(&manifest, "a.zip").as_deref(), Some("abc"));
        assert_eq!(sha_of(&manifest, "b.zip"), None);
    }

    #[test]
    fn hashes_files() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("a");
        fs::write(&path, "abc").unwrap();
        assert_eq!(sha256_file(&path).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
