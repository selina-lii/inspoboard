//! Plugin host. See docs/PLUGINS.md.
//!
//! - A plugin is a separate program in the plugins folder. The core app does not compile it.
//! - The user installs a plugin by hand: `<plugins folder>/<name>/plugin.json` and its program.
//! - The host starts the program when the first call comes. Messages are JSON lines on stdin and stdout.
//! - The host has no data access for plugins. A plugin gets only the texts in its calls.
//! - Development builds use only `data/plugins` in the repository. They never read the app config folder.
//! - Protocol 2 (docs/PLUGIN-PROTOCOL-2.md): the program runs in a sandbox (plugin_sandbox.rs). It can ask the host to
//!   `fetch`; the host checks the address and sends it through the network gate (plugin_net.rs, plugins/netgate).
//!   A plugin that goes online gets only the inputs of its tool (the ticket).
//! - Protocol 2 with `data: "folders"`: the sandbox also gives the folders that the user allowed (plugin_folders.rs).

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

pub use crate::plugin_connection::{Connection, OnRequest, no_requests};
pub use crate::plugin_manifest::{FolderAsk, Grant, MANIFEST_FILE, Manifest, Network, PROTOCOL, supported};

/// The release app keeps the plugins folder path here, in the app config folder.
const CONFIG_FILE: &str = "plugins.json";

/// A plugin as the frontend sees it.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    /// The folder name. It identifies the plugin.
    pub name: String,
    pub title: String,
    pub version: String,
    pub capabilities: Vec<String>,
    pub lab: bool,
    /// Why the plugin cannot start, or None.
    pub problem: Option<String>,
    /// False: the user turned it off. It does not start, and the app shows none of its controls.
    pub enabled: bool,
    pub description: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    /// Where an imported plugin came from. None: installed by hand.
    pub installed: Option<crate::plugin_install::InstallRecord>,
    pub protocol: u64,
    pub summary: Option<String>,
    /// Protocol 2: "input-only", "document", or "vault". Protocol 1: None.
    pub data: Option<String>,
    pub network: Option<Network>,
    pub role: Option<String>,
    /// `data: "folders"`: the folders that the plugin asks to read, and the folders that the user allows.
    pub folders: Vec<FolderAsk>,
    pub grants: Vec<Grant>,
    /// True: it runs in the plugin sandbox (protocol 2 on a system with a sandbox: macOS).
    pub sandboxed: bool,
}

/// A running plugin program.
struct Running {
    child: Child,
    connection: Arc<Connection>,
    manifest: Manifest,
    /// Protocol 2 with network or folders: the tools from `info`, for the tickets and the folder checks (asked once).
    tools: Mutex<Option<Value>>,
    /// The folder grants of its sandbox. If the grants change, the plugin starts again.
    grants: Vec<Grant>,
}

impl Drop for Running {
    fn drop(&mut self) {
        // A plugin stops when its input closes. Kill it also, in case it does not.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct PluginState {
    running: Mutex<HashMap<String, Running>>,
}

impl PluginState {
    pub fn stop_all(&self) {
        if let Ok(mut running) = self.running.lock() {
            running.clear();
        }
    }

    /// Stops one plugin (before it changes or goes away). It starts again at its next call.
    pub fn stop(&self, name: &str) {
        if let Ok(mut running) = self.running.lock() {
            running.remove(name);
        }
    }
}

/// Development builds: always `data/plugins` in the repository.
#[cfg(debug_assertions)]
fn plugins_folder(_app: &AppHandle) -> Option<PathBuf> {
    Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("data").join("plugins"))
}

/// Release builds: the folder that the user selected (app config folder), else the default folder: "plugins" in the
/// app data folder (macOS: ~/Library/Application Support/app.inspoboard.desktop/plugins; Linux:
/// ~/.local/share/app.inspoboard.desktop/plugins; in the Flatpak: ~/.var/app/app.inspoboard.desktop/data/…).
#[cfg(not(debug_assertions))]
fn plugins_folder(app: &AppHandle) -> Option<PathBuf> {
    let chosen = app.path().app_config_dir().ok().map(|config| config.join(CONFIG_FILE)).and_then(|config| fs::read_to_string(config).ok()).and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|value| value.get("folder").and_then(Value::as_str).map(PathBuf::from));
    chosen.or_else(|| app.path().app_data_dir().ok().map(|data| data.join("plugins")))
}

/// Reads and checks the manifest of one plugin folder.
pub fn read_manifest(folder: &Path) -> Result<Manifest, String> {
    let path = folder.join(MANIFEST_FILE);
    let text = fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let manifest: Manifest = serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
    manifest.check()?;
    program_path(folder, &manifest)?;
    Ok(manifest)
}

/// The program of a plugin. It must be a file directly in the plugin folder.
fn program_path(folder: &Path, manifest: &Manifest) -> Result<PathBuf, String> {
    let exec = manifest.exec.as_str();
    if exec.is_empty() || exec.contains(['/', '\\']) || exec == "." || exec == ".." {
        return Err(format!("\"exec\" must be a file name in the plugin folder, not \"{exec}\"."));
    }
    let path = folder.join(exec);
    if path.is_file() {
        return Ok(path);
    }
    let with_exe = folder.join(format!("{exec}.exe"));
    if cfg!(windows) && with_exe.is_file() {
        return Ok(with_exe);
    }
    Err(format!("The program \"{exec}\" is not in {}.", folder.display()))
}

/// All plugins in a folder, sorted by name. A folder without plugin.json is not a plugin.
pub fn scan(folder: &Path) -> Vec<PluginInfo> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let state = crate::plugin_install::read_state(folder);
    let mut plugins: Vec<PluginInfo> = entries
        .flatten()
        .filter(|entry| entry.path().join(MANIFEST_FILE).is_file())
        .map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let enabled = !state.disabled.contains(&name);
            let installed = state.installed.get(&name).cloned();
            match read_manifest(&entry.path()) {
                Ok(manifest) => {
                    // An online protocol 2 plugin needs the network gate. With a sandbox, a folders plugin needs its folders.
                    let problem = if manifest.protocol < 2 || manifest.is_gate() {
                        None
                    } else if !manifest.hosts().is_empty() && gate_folder(folder).is_none() {
                        Some("This plugin goes online through the network gate. Install the \"Network gate\" plugin.".to_string())
                    } else if crate::plugin_sandbox::available() && manifest.data() == "folders" && manifest.folders.iter().any(|ask| !state.grants.get(&name).is_some_and(|grants| grants.iter().any(|grant| grant.path == ask.path || Path::new(&ask.path).starts_with(&grant.path)))) {
                        // Without its folders (for example its Python), the sandbox stops the program at once.
                        Some("Allow the folders that it asks for (below). Until then, the sandbox does not let it start.".to_string())
                    } else {
                        None
                    };
                    let grants = if manifest.protocol >= 2 && manifest.data() == "folders" { state.grants.get(&name).cloned().unwrap_or_default() } else { Vec::new() };
                    PluginInfo {
                        name,
                        data: (manifest.protocol >= 2).then(|| manifest.data().to_string()),
                        title: manifest.title,
                        version: manifest.version,
                        capabilities: manifest.capabilities,
                        lab: manifest.lab,
                        problem,
                        enabled,
                        description: manifest.description,
                        author: manifest.author,
                        homepage: manifest.homepage,
                        installed,
                        protocol: manifest.protocol,
                        summary: manifest.summary,
                        network: manifest.network,
                        role: manifest.role,
                        grants,
                        sandboxed: manifest.protocol >= 2 && crate::plugin_sandbox::available(),
                        folders: manifest.folders,
                    }
                }
                Err(problem) => PluginInfo {
                    title: name.clone(),
                    name,
                    version: String::new(),
                    capabilities: Vec::new(),
                    lab: false,
                    problem: Some(problem),
                    enabled,
                    description: None,
                    author: None,
                    homepage: None,
                    installed,
                    protocol: 0,
                    summary: None,
                    data: None,
                    network: None,
                    role: None,
                    folders: Vec::new(),
                    grants: Vec::new(),
                    sandboxed: false,
                },
            }
        })
        .collect();
    plugins.sort_by(|a, b| a.name.cmp(&b.name));
    plugins
}

/// The folder of the network gate in a plugins folder: the first plugin (by name) with `"role": "netgate"`.
pub(crate) fn gate_folder(root: &Path) -> Option<PathBuf> {
    let mut folders: Vec<PathBuf> = fs::read_dir(root).ok()?.flatten().map(|entry| entry.path()).collect();
    folders.sort();
    let state = crate::plugin_install::read_state(root);
    folders.into_iter().find(|folder| {
        let name = folder.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
        !state.disabled.contains(&name) && read_manifest(folder).is_ok_and(|manifest| manifest.protocol == 2 && manifest.is_gate())
    })
}

/// The plugin folder for a name. The name must be one folder name, so a call cannot leave the plugins folder.
fn plugin_folder(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err(format!("\"{name}\" is not a plugin name."));
    }
    let root = plugins_folder(app).ok_or_else(|| "No plugins folder is set.".to_string())?;
    Ok(root.join(name))
}

fn start(app: &AppHandle, name: &str) -> Result<Running, String> {
    let folder = plugin_folder(app, name)?;
    if folder.parent().is_some_and(|root| crate::plugin_install::read_state(root).disabled.iter().any(|other| other == name)) {
        return Err(format!("The plugin \"{name}\" is turned off (Plugins window)."));
    }
    let manifest = read_manifest(&folder)?;
    let program = program_path(&folder, &manifest)?;
    let grants = grants_for(&folder, name, &manifest);
    let mut command = if manifest.protocol >= 2 {
        let kind = if manifest.is_gate() { crate::plugin_sandbox::Kind::Gate } else { crate::plugin_sandbox::Kind::Plugin };
        crate::plugin_sandbox::command(kind, &folder, &program, &grants)?
    } else {
        let mut command = Command::new(&program);
        command.current_dir(&folder);
        command
    };
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|error| format!("{}: {error}", program.display()))?;
    let stdin: ChildStdin = child.stdin.take().ok_or("The plugin has no input.")?;
    let stdout = child.stdout.take().ok_or("The plugin has no output.")?;
    crate::debug_log::write("plugin", &format!("{name}: started."));
    // The error output of the plugin goes into the session log (at most 200 lines for each start).
    if let Some(stderr) = child.stderr.take() {
        let plugin = name.to_string();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok).take(200) {
                crate::debug_log::write("plugin", &format!("{plugin} (error output): {line}"));
            }
        });
    }
    let emitter = app.clone();
    let plugin = name.to_string();
    let on_notify = Box::new(move |message: Value| {
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let _ = emitter.emit("plugin-progress", json!({ "plugin": plugin, "params": params }));
    });
    let on_request = if manifest.hosts().is_empty() { no_requests() } else { fetcher(app.clone(), name.to_string(), manifest.hosts().to_vec()) };
    let connection = Arc::new(Connection::start(BufReader::new(stdout), Box::new(stdin), on_notify, on_request));
    Ok(Running { child, connection, manifest, tools: Mutex::new(None), grants })
}

/// The folder grants of a plugin (only with `data: "folders"`).
fn grants_for(folder: &Path, name: &str, manifest: &Manifest) -> Vec<Grant> {
    match folder.parent() {
        Some(root) if manifest.protocol >= 2 && manifest.data() == "folders" => crate::plugin_install::grants_of(root, name),
        _ => Vec::new(),
    }
}

/// Answers the `fetch` requests of an online plugin through the network gate (plugin_net.rs).
fn fetcher(app: AppHandle, plugin: String, hosts: Vec<String>) -> OnRequest {
    Arc::new(move |method: &str, params: Value| {
        if method != "fetch" {
            return Err(format!("The host does not answer \"{method}\"."));
        }
        let state = app.state::<PluginState>();
        crate::plugin_net::fetch_checked(&plugin, &hosts, &params, &|request| gate_connection(&app, &state)?.call("fetch", request))
    })
}

/// The connection to the network gate (started when the first fetch comes).
pub(crate) fn gate_connection(app: &AppHandle, state: &PluginState) -> Result<Arc<Connection>, String> {
    let root = plugins_root(app)?;
    let folder = gate_folder(&root).ok_or("The \"Network gate\" plugin is not installed, or it is turned off.")?;
    let name = folder.file_name().map(|name| name.to_string_lossy().to_string()).ok_or("No gate folder.")?;
    connection(app, state, &name).map(|(connection, _)| connection)
}

/// What the host knows of a running plugin, for its calls.
struct Calls {
    manifest: Manifest,
    grants: Vec<Grant>,
}

/// The connection to a plugin. It starts the plugin if it does not run.
fn connection(app: &AppHandle, state: &PluginState, name: &str) -> Result<(Arc<Connection>, Calls), String> {
    let mut running = state.running.lock().map_err(|_| "Internal lock error.".to_string())?;
    if let Some(current) = running.get(name)
        && current.connection.is_alive()
        && plugin_folder(app, name).is_ok_and(|folder| grants_for(&folder, name, &current.manifest) == current.grants)
    {
        return Ok((current.connection.clone(), Calls { manifest: current.manifest.clone(), grants: current.grants.clone() }));
    }
    // Not running, or its folder grants changed: start it (again).
    running.remove(name);
    let started = start(app, name)?;
    let connection = started.connection.clone();
    let calls = Calls { manifest: started.manifest.clone(), grants: started.grants.clone() };
    running.insert(name.to_string(), started);
    Ok((connection, calls))
}

/// The tools of a running online plugin, from its `info` (asked once).
fn tools_of(state: &PluginState, name: &str, connection: &Connection) -> Result<Value, String> {
    let cached = state.running.lock().ok().and_then(|running| running.get(name).and_then(|current| current.tools.lock().ok().and_then(|tools| tools.clone())));
    if let Some(tools) = cached {
        return Ok(tools);
    }
    let tools = connection.call("info", json!({}))?.get("tools").cloned().unwrap_or(Value::Array(Vec::new()));
    if let Ok(running) = state.running.lock()
        && let Some(current) = running.get(name)
        && let Ok(mut slot) = current.tools.lock()
    {
        *slot = Some(tools.clone());
    }
    Ok(tools)
}

/// The request that a plugin gets (plugin_net.rs: an online plugin gets only its ticket; plugin_folders.rs: a plugin
/// with folders gets only folders that the user allowed).
fn request_for(app: &AppHandle, state: &PluginState, name: &str, calls: &Calls, connection: &Connection, method: &str, params: Value) -> Result<Value, String> {
    if calls.manifest.protocol >= 2 && calls.manifest.data() == "folders" && method != "cancel" {
        let tools = if method == "tool" { tools_of(state, name, connection)? } else { Value::Null };
        crate::plugin_folders::check_call(method, &params, &tools, &calls.grants, &blocked_folders(app, true))?;
    }
    crate::plugin_net::request_for(&calls.manifest, method, params, &|| tools_of(state, name, connection))
}

#[tauri::command]
pub fn plugins_folder_path(app: AppHandle) -> Option<String> {
    plugins_folder(&app).map(|folder| folder.to_string_lossy().to_string())
}

/// Release builds only. A development build always uses data/plugins.
#[tauri::command]
pub fn set_plugins_folder(app: AppHandle, state: State<'_, PluginState>, path: String) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("This is a development build. It uses only the data/plugins folder of the repository.".to_string());
    }
    let folder = fs::canonicalize(&path).map_err(|error| format!("{path}: {error}"))?;
    if !folder.is_dir() {
        return Err(format!("{path} is not a folder."));
    }
    let config = app.path().app_config_dir().map_err(|error| error.to_string())?;
    let text = format!("{}\n", serde_json::to_string_pretty(&json!({ "folder": folder.to_string_lossy() })).map_err(|error| error.to_string())?);
    write_config(&config, &text)?;
    state.stop_all();
    Ok(())
}

/// Writes the config file atomically.
fn write_config(folder: &Path, text: &str) -> Result<(), String> {
    fs::create_dir_all(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    let target = folder.join(CONFIG_FILE);
    let temporary = folder.join(format!(".{CONFIG_FILE}.tmp-{}", std::process::id()));
    fs::write(&temporary, text).map_err(|error| format!("{}: {error}", temporary.display()))?;
    fs::rename(&temporary, &target).map_err(|error| format!("{}: {error}", target.display()))
}

#[tauri::command]
pub fn list_plugins(app: AppHandle, state: State<'_, PluginState>) -> Vec<PluginInfo> {
    // A new list can have new programs. Stop the old ones; they start again when called.
    state.stop_all();
    plugins_folder(&app).map(|folder| scan(&folder)).unwrap_or_default()
}

pub(crate) fn plugins_root(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = plugins_folder(app).ok_or_else(|| "No plugins folder is set. Select one in Settings → Plugins.".to_string())?;
    fs::create_dir_all(&folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    Ok(folder)
}

/// The plugins in a .zip file or a folder that the user chose, with their checks. Nothing is written.
#[tauri::command(async)]
pub fn plugin_inspect(app: AppHandle, path: String) -> Result<crate::plugin_install::Inspection, String> {
    let root = plugins_folder(&app);
    crate::plugin_install::inspect(Path::new(&path), root.as_deref())
}

/// Installs one plugin of a package (`entry`: its folder in the package). The user saw the checks and trusts it.
#[tauri::command(async)]
pub fn plugin_import(app: AppHandle, path: String, entry: String) -> Result<String, String> {
    let root = plugins_root(&app)?;
    // The running program of that plugin stops first: its files change.
    let inspection = crate::plugin_install::inspect(Path::new(&path), Some(&root))?;
    if let Some(found) = inspection.candidates.iter().find(|candidate| candidate.path == entry) {
        app.state::<PluginState>().stop(&found.name);
    }
    let name = crate::plugin_install::import(Path::new(&path), &entry, &root)?;
    crate::debug_log::write("plugin", &format!("{name}: imported from {}.", inspection.package));
    Ok(name)
}

#[tauri::command]
pub fn plugin_set_enabled(app: AppHandle, state: State<'_, PluginState>, name: String, enabled: bool) -> Result<(), String> {
    let folder = plugin_folder(&app, &name)?;
    if !enabled {
        state.stop(&name);
    }
    crate::plugin_install::set_enabled(folder.parent().ok_or("No plugins folder.")?, &name, enabled)
}

/// Moves a plugin folder (with its downloaded packs) to the system trash.
#[tauri::command(async)]
pub fn plugin_uninstall(app: AppHandle, name: String) -> Result<(), String> {
    let folder = plugin_folder(&app, &name)?;
    app.state::<PluginState>().stop(&name);
    crate::plugin_install::uninstall(folder.parent().ok_or("No plugins folder.")?, &name)
}

/// The size of a plugin folder in bytes (with its downloaded packs).
#[tauri::command(async)]
pub fn plugin_folder_size(app: AppHandle, name: String) -> Result<u64, String> {
    Ok(crate::plugin_install::folder_size(&plugin_folder(&app, &name)?))
}

/// Calls a plugin method. The call waits on a background thread, so the app does not freeze.
#[tauri::command]
pub async fn plugin_call(app: AppHandle, name: String, method: String, params: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<PluginState>();
        let start = std::time::Instant::now();
        let result = connection(&app, &state, &name).and_then(|(connection, calls)| {
            let params = request_for(&app, &state, &name, &calls, &connection, &method, params)?;
            connection.call(&method, params)
        });
        // Slow calls and errors go into the session log (no params: they can have text of notes).
        let seconds = start.elapsed().as_secs_f64();
        match &result {
            Err(error) => crate::debug_log::write("plugin", &format!("{name}.{method} failed after {seconds:.1} s: {error}")),
            Ok(_) if seconds >= 2.0 => crate::debug_log::write("plugin", &format!("{name}.{method}: {seconds:.1} s")),
            Ok(_) => {}
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The folders that a plugin grant must not overlap: the folders of the app (its data, its config, its plugins; in a
/// development build also data/ of the repository) and, for writes, the open vaults.
fn blocked_folders(app: &AppHandle, write: bool) -> Vec<PathBuf> {
    let path = app.path();
    let mut blocked: Vec<PathBuf> = [path.app_data_dir(), path.app_config_dir(), path.app_local_data_dir(), path.app_cache_dir()].into_iter().flatten().collect();
    blocked.extend(plugins_folder(app));
    if cfg!(debug_assertions) {
        blocked.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("data"));
    }
    if write {
        blocked.extend(app.state::<crate::commands::AppState>().open_roots());
    }
    blocked.into_iter().map(|folder| fs::canonicalize(&folder).unwrap_or(folder)).collect()
}

/// Checks a folder and allows it for a plugin. Returns the canonical path.
pub(crate) fn allow(app: &AppHandle, name: &str, path: &Path, write: bool) -> Result<String, String> {
    let folder = plugin_folder(app, name)?;
    let manifest = read_manifest(&folder)?;
    if manifest.protocol < 2 || manifest.data() != "folders" {
        return Err(format!("The plugin \"{name}\" does not use folders."));
    }
    let canonical = fs::canonicalize(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if !canonical.is_dir() {
        return Err(format!("{} is not a folder.", canonical.display()));
    }
    let home = app.path().home_dir().ok().map(|home| fs::canonicalize(&home).unwrap_or(home));
    if let Some(problem) = crate::plugin_folders::refused(&canonical, &blocked_folders(app, write), home.as_deref()) {
        return Err(problem);
    }
    let text = canonical.to_string_lossy().to_string();
    crate::plugin_install::add_grant(folder.parent().ok_or("No plugins folder.")?, name, Grant { path: text.clone(), write })?;
    crate::debug_log::write("plugin", &format!("{name}: allowed a folder ({}).", if write { "read and write" } else { "read" }));
    Ok(text)
}

/// A tool input of kind `folder`: the user chooses a folder in the system dialog, and the plugin may use it (read, or
/// read and write). None: the user canceled.
#[tauri::command]
pub async fn plugin_choose_folder(app: AppHandle, name: String, write: bool) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(chosen) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
        let path = chosen.into_path().map_err(|error| error.to_string())?;
        allow(&app, &name, &path, write).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Allows a folder that the plugin asks for in its manifest (`folders`): read only.
#[tauri::command]
pub fn plugin_allow_folder(app: AppHandle, name: String, path: String) -> Result<String, String> {
    let manifest = read_manifest(&plugin_folder(&app, &name)?)?;
    if !manifest.folders.iter().any(|ask| ask.path == path) {
        return Err(format!("The plugin does not ask for {path}."));
    }
    allow(&app, &name, Path::new(&path), false)
}

/// Removes a folder grant. The plugin starts again without it at its next call.
#[tauri::command]
pub fn plugin_forget_folder(app: AppHandle, state: State<'_, PluginState>, name: String, path: String) -> Result<(), String> {
    let folder = plugin_folder(&app, &name)?;
    state.stop(&name);
    crate::plugin_install::remove_grant(folder.parent().ok_or("No plugins folder.")?, &name, &path)
}

/// The request log of an online plugin (docs/PLUGIN-PROTOCOL-2.md section 7.4): in memory only.
#[tauri::command]
pub fn plugin_request_log(name: String) -> Vec<crate::plugin_net::LogEntry> {
    crate::plugin_net::log_of(&name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Write, pipe};

    /// A plugin in a thread: it echoes the params and sends one progress note per call.
    fn echo_plugin() -> (Connection, Arc<Mutex<Vec<Value>>>) {
        let (host_reader, plugin_writer) = pipe().unwrap();
        let (plugin_reader, host_writer) = pipe().unwrap();
        std::thread::spawn(move || {
            let mut out = plugin_writer;
            for line in BufReader::new(plugin_reader).lines() {
                let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
                let id = request["id"].clone();
                writeln!(out, "{}", json!({ "method": "progress", "params": { "done": 1 } })).unwrap();
                let reply = if request["method"] == "fail" {
                    json!({ "id": id, "error": { "message": "no" } })
                } else {
                    json!({ "id": id, "result": request["params"] })
                };
                writeln!(out, "{reply}").unwrap();
            }
        });
        let notes = Arc::new(Mutex::new(Vec::new()));
        let sink = notes.clone();
        let connection = Connection::start(BufReader::new(host_reader), Box::new(host_writer), Box::new(move |note| sink.lock().unwrap().push(note)), no_requests());
        (connection, notes)
    }

    #[test]
    fn calls_get_replies_and_notes() {
        let (connection, notes) = echo_plugin();
        assert_eq!(connection.call("echo", json!({ "a": 1 })).unwrap(), json!({ "a": 1 }));
        assert_eq!(connection.call("fail", json!(null)).unwrap_err(), "no");
        assert_eq!(notes.lock().unwrap().len(), 2);
    }

    #[test]
    fn calls_fail_when_the_plugin_stops() {
        let (host_reader, plugin_writer) = pipe().unwrap();
        let (_plugin_reader, host_writer) = pipe().unwrap();
        let connection = Connection::start(BufReader::new(host_reader), Box::new(host_writer), Box::new(|_| ()), no_requests());
        drop(plugin_writer);
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!connection.is_alive());
        assert!(connection.call("info", json!({})).is_err());
    }

    #[test]
    fn manifest_checks() {
        let folder = tempfile::tempdir().unwrap();
        let plugin = folder.path().join("echo");
        fs::create_dir(&plugin).unwrap();
        let write = |text: &str| fs::write(plugin.join(MANIFEST_FILE), text).unwrap();

        write(r#"{"protocol":1,"title":"Echo","version":"1","exec":"../escape"}"#);
        assert!(read_manifest(&plugin).is_err());
        write(r#"{"protocol":3,"title":"Echo","version":"1","exec":"run"}"#);
        assert!(read_manifest(&plugin).unwrap_err().contains("protocol 3"));
        write(r#"{"protocol":1,"title":"Echo","version":"1","exec":"run","capabilities":["transform-text"]}"#);
        assert!(read_manifest(&plugin).is_err(), "no program yet");
        fs::write(plugin.join("run"), "").unwrap();
        assert_eq!(read_manifest(&plugin).unwrap().title, "Echo");

        fs::create_dir(folder.path().join("not-a-plugin")).unwrap();
        let found = scan(folder.path());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].capabilities, vec!["transform-text"]);
    }
}
