//! Commands that the frontend can call. Each command is a thin wrapper.
//! The logic is in vault_fs, vault_lock, vault_watch, and history.
//! - A command without "async" runs on the main thread: the window does not respond while it runs. Writes stay
//!   there (their order is the order of the calls). Reads, history, backups, and imports are "async" (other threads).
//! - Slow commands and errors go into the session log (debug_log.rs).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::history::{self, SnapshotInfo};
use crate::vault_fs::{self, VaultFile};
use crate::vault_lock::{self, VaultLock};
use crate::vault_watch::{self, KnownFiles, VaultWatcher};

/// Development builds open only vaults in the test data folder of the repository.
/// They never read or write the last-vault file. Thus a development build cannot touch user data.
#[cfg(debug_assertions)]
fn dev_data_folder() -> Result<PathBuf, String> {
    let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("data");
    fs::canonicalize(&folder).map_err(|error| vault_fs::describe(&folder, error))
}

/// Refuses a vault outside the test data folder in development builds.
fn check_allowed(root: &std::path::Path) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        let allowed = dev_data_folder()?;
        if !root.starts_with(&allowed) {
            return Err(format!(
                "This is a development build. It opens only vaults inside {}. Use a release build for your own notes.",
                allowed.display()
            ));
        }
    }
    #[cfg(not(debug_assertions))]
    let _ = root;
    Ok(())
}

pub struct OpenVault {
    root: PathBuf,
    /// The label of the window that shows the vault ("" if not known: a vault opened again by a command).
    window: String,
    read_only: bool,
    known: Arc<Mutex<KnownFiles>>,
    // Dropping these releases the lock and stops the watcher.
    _lock: Option<VaultLock>,
    _watcher: VaultWatcher,
}

/// The open vaults, by folder. Each window shows one vault, and a vault shows in one window only.
pub type Vaults = HashMap<PathBuf, OpenVault>;

#[derive(Default)]
pub struct AppState {
    vault: Mutex<Vaults>,
}

impl AppState {
    /// The saved PDF of a link object (`web/<key>.pdf`) in the vault of a window (or the only open vault).
    pub fn web_pdf(&self, window: &str, key: &str) -> Option<PathBuf> {
        let relative = format!("web/{key}.pdf");
        let (folder, name) = web_path(&relative)?;
        let vaults = self.vault.lock().ok()?;
        let vault = vaults.values().find(|vault| vault.window == window).or_else(|| (vaults.len() == 1).then(|| vaults.values().next()).flatten())?;
        Some(vault.root.join(folder).join(name))
    }

    /// Closes the vaults of a window (this releases their locks). For a window that closes.
    pub fn close_window(&self, window: &str) {
        if let Ok(mut vaults) = self.vault.lock() {
            vaults.retain(|_, vault| vault.window != window);
        }
    }

    /// The folders of the open vaults (plugin folder grants must not write in them: plugin_folders.rs).
    pub fn open_roots(&self) -> Vec<PathBuf> {
        self.vault.lock().map(|vaults| vaults.keys().cloned().collect()).unwrap_or_default()
    }

    /// The window that shows a vault, if one does.
    fn window_of(&self, root: &Path) -> Option<String> {
        let vaults = self.vault.lock().ok()?;
        vaults.get(root).map(|vault| vault.window.clone()).filter(|window| !window.is_empty())
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedVault {
    root: String,
    /// True if a different app instance owns the vault.
    locked_by_other: bool,
    files: Vec<VaultFile>,
    unreadable: Vec<String>,
}

#[derive(serde::Deserialize)]
pub struct FileWrite {
    path: String,
    /// `None` moves the file to the trash.
    content: Option<String>,
}

/// Opens a vault for a window. Closes the old vault of the window first, and the vault if it is open (this releases
/// their locks).
fn open_into(app: &AppHandle, slot: &mut Vaults, root: &Path, window: &str) -> Result<vault_fs::VaultRead, String> {
    if !window.is_empty() {
        slot.retain(|_, vault| vault.window != window);
    }
    slot.remove(root);
    let lock = vault_lock::try_acquire(root)?;
    let read = vault_fs::read_vault(root)?;
    let known = Arc::new(Mutex::new(KnownFiles::default()));
    {
        let mut known = known.lock().map_err(|_| "Internal lock error.".to_string())?;
        for file in &read.files {
            known.set(&file.path, Some(file.content.as_bytes()));
        }
    }
    let watcher = vault_watch::start(app.clone(), root.to_path_buf(), known.clone())?;
    let read_only = lock.is_none();
    crate::debug_log::start(root);
    crate::debug_log::write("vault", &format!("Opened: {} files, {} unreadable, read-only: {read_only}.", read.files.len(), read.unreadable.len()));
    slot.insert(root.to_path_buf(), OpenVault { root: root.to_path_buf(), window: window.to_string(), read_only, known, _lock: lock, _watcher: watcher });
    Ok(read)
}

/// The canonical vault folder, after the checks that each command needs.
fn vault_root(path: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(path).map_err(|error| format!("{path}: {error}"))?;
    if !root.is_dir() {
        return Err(format!("{path} is not a folder."));
    }
    check_allowed(&root)?;
    Ok(root)
}

/// The open vault for `root`. If the backend has no vault open, or a different one, it opens `root` again.
/// Thus a command never fails only because the backend lost its open vault.
fn ensure_open<'a>(app: &AppHandle, slot: &'a mut Vaults, root: &str) -> Result<&'a OpenVault, String> {
    let root = vault_root(root)?;
    if !slot.contains_key(&root) {
        open_into(app, slot, &root, "")?;
    }
    slot.get(&root).ok_or_else(|| "The vault could not be opened.".to_string())
}

/// The error of `open_vault` for a vault that a different window shows (that window comes to the front).
pub const OPEN_ELSEWHERE: &str = "This vault is open in a different window.";

#[tauri::command]
pub fn open_vault(app: AppHandle, window: tauri::Window, state: State<'_, AppState>, path: String) -> Result<OpenedVault, String> {
    let root = vault_root(&path)?;
    if focus_other(&app, &state, &root, window.label()) {
        return Err(OPEN_ELSEWHERE.to_string());
    }
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let read = open_into(&app, &mut slot, &root, window.label())?;
    let locked_by_other = slot.get(&root).is_some_and(|vault| vault.read_only);
    Ok(OpenedVault {
        root: root.to_string_lossy().to_string(),
        locked_by_other,
        files: read.files,
        unreadable: read.unreadable,
    })
}

/// If a window other than `window` shows the vault, that window comes to the front: true.
fn focus_other(app: &AppHandle, state: &AppState, root: &Path, window: &str) -> bool {
    let Some(other) = state.window_of(root).filter(|other| other != window) else { return false };
    let Some(shown) = app.get_webview_window(&other) else { return false };
    let _ = shown.unminimize();
    let _ = shown.set_focus();
    true
}

/// True if a different window shows the vault: that window comes to the front (the caller then does not open it).
#[tauri::command]
pub fn focus_vault_window(app: AppHandle, window: tauri::Window, state: State<'_, AppState>, path: String) -> Result<bool, String> {
    Ok(focus_other(&app, &state, &vault_root(&path)?, window.label()))
}

#[tauri::command]
pub fn close_vault(window: tauri::Window, state: State<'_, AppState>) -> Result<(), String> {
    state.close_window(window.label());
    Ok(())
}

/// A new app window. `path`: the vault that it opens (else it asks for one). A vault that a window shows already
/// does not open again: that window comes to the front. `item`: the item to show there (a vault link).
#[tauri::command]
pub fn open_vault_window(app: AppHandle, state: State<'_, AppState>, path: Option<String>, item: Option<String>) -> Result<(), String> {
    if let Some(path) = &path {
        let root = vault_root(path)?;
        if let Some(other) = state.window_of(&root) {
            if let Some(shown) = app.get_webview_window(&other) {
                let _ = shown.unminimize();
                let _ = shown.set_focus();
                if let Some(item) = &item {
                    let _ = app.emit_to(other.as_str(), "jump-to-item", item.clone());
                }
                return Ok(());
            }
        }
    }
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    let label = format!("vault-{}", NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let preset = serde_json::to_string(&path).map_err(|error| error.to_string())?;
    let jump = serde_json::to_string(&item).map_err(|error| error.to_string())?;
    tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App("index.html".into()))
        .title("Inspoboard")
        .inner_size(1280.0, 800.0)
        .min_inner_size(640.0, 400.0)
        .background_color(tauri::window::Color(0x1c, 0x1c, 0x1e, 0xff))
        // The window reads its vault (and the item to show) at startup (App.tsx, Workspace.tsx).
        .initialization_script(format!(r"window.__INSPOBOARD_VAULT__ = {preset}; window.__INSPOBOARD_JUMP__ = {jump};"))
        .build()
        .map_err(|error| format!("New window: {error}"))?;
    Ok(())
}

/// What a vault link finds at its folder: the folder is there, and the ID of the root board of the vault in it
/// (from vault.json; none if the folder holds no vault).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    found: bool,
    root: Option<String>,
}

#[tauri::command]
pub fn vault_info(path: String) -> VaultInfo {
    let folder = Path::new(&path);
    if !folder.is_dir() {
        return VaultInfo { found: false, root: None };
    }
    let root = fs::read_to_string(folder.join("vault.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|meta| meta.get("root")?.as_str().map(str::to_string));
    VaultInfo { found: true, root }
}

/// Writes or trashes files in the given order. Stops at the first error.
#[tauri::command]
pub fn write_files(app: AppHandle, state: State<'_, AppState>, root: String, writes: Vec<FileWrite>) -> Result<(), String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let count = writes.len();
    crate::debug_log::timed("vault", &format!("Write {count} files"), 300, || {
        for write in writes {
            match &write.content {
                Some(content) => vault_fs::write_atomic(&vault.root, &write.path, content)?,
                None => vault_fs::move_to_trash(&vault.root, &write.path)?,
            }
            if let Ok(mut known) = vault.known.lock() {
                known.set(&write.path, write.content.as_deref().map(str::as_bytes));
            }
        }
        Ok(())
    })
}

#[tauri::command(async)]
pub fn snapshot(app: AppHandle, state: State<'_, AppState>, root: String, message: String) -> Result<Option<String>, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Ok(None);
    }
    crate::debug_log::timed("vault", "History snapshot", 500, || history::snapshot(&vault.root, &message))
}

/// Copies the vault data into `<vault>/.backup/<time>/` (see backup.rs).
#[tauri::command(async)]
pub fn backup_vault(app: AppHandle, state: State<'_, AppState>, root: String, reason: Option<String>) -> Result<crate::backup::BackupInfo, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    match reason.as_deref() {
        None => crate::debug_log::timed("vault", "Backup", 0, || crate::backup::backup(&vault.root)),
        Some("import") => crate::debug_log::timed("vault", "Backup before import", 0, || crate::backup::backup_before_import(&vault.root)),
        Some(other) => Err(format!("\"{other}\" is not a backup reason.")),
    }
}

/// The backups of the vault (backup menu), the newest first.
#[tauri::command(async)]
pub fn list_backups(app: AppHandle, state: State<'_, AppState>, root: String) -> Result<Vec<crate::backup::BackupEntry>, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    crate::backup::list(&vault.root)
}

/// Deletes one backup for good (the user confirmed in the app).
#[tauri::command(async)]
pub fn delete_backup(app: AppHandle, state: State<'_, AppState>, root: String, name: String) -> Result<(), String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    crate::backup::delete(&vault.root, &name)
}

/// Renames one backup folder (a label after its time).
#[tauri::command(async)]
pub fn rename_backup(app: AppHandle, state: State<'_, AppState>, root: String, from: String, to: String) -> Result<(), String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    crate::backup::rename(&vault.root, &from, &to)
}

/// Loads a backup into the vault (the user confirmed, and the app closed the vault first). The data before it becomes
/// a new backup: its info comes back.
#[tauri::command(async)]
pub fn restore_backup(app: AppHandle, state: State<'_, AppState>, root: String, name: String) -> Result<crate::backup::BackupInfo, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    crate::debug_log::timed("vault", "Restore backup", 0, || crate::backup::restore(&vault.root, &name))
}

#[tauri::command(async)]
pub fn list_snapshots(app: AppHandle, state: State<'_, AppState>, root: String, limit: usize) -> Result<Vec<SnapshotInfo>, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    history::list(&vault.root, limit)
}

/// The vault to open at startup. The app has no memory of vault locations.
/// A release build returns nothing: the user selects a folder. A development build returns the test vault.
#[tauri::command]
pub fn startup_vault() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        let vault = dev_data_folder().ok()?.join("vault");
        vault.is_dir().then(|| vault.to_string_lossy().to_string())
    }
    #[cfg(not(debug_assertions))]
    None
}

/// The folder that "New vault" suggests: Documents (a development build: the test data folder).
#[tauri::command]
pub fn default_vault_location(app: AppHandle) -> Option<String> {
    #[cfg(debug_assertions)]
    let folder = {
        let _ = &app;
        dev_data_folder().ok()
    };
    #[cfg(not(debug_assertions))]
    let folder = app.path().document_dir().ok().or_else(|| app.path().home_dir().ok());
    folder.map(|folder| folder.to_string_lossy().to_string())
}

/// Makes the folder of a new vault, `<parent>/<name>`, and returns its path. An empty folder of that name is used
/// as it is. A folder with files in it is never used: the user opens it with "Open vault…".
#[tauri::command]
pub fn create_vault_folder(parent: String, name: String) -> Result<String, String> {
    let folder = new_vault_folder(Path::new(&parent), &name)?;
    Ok(folder.to_string_lossy().to_string())
}

fn new_vault_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.chars().any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c)) {
        return Err(format!("\"{name}\" cannot be a folder name. Do not use / \\ : * ? \" < > |."));
    }
    let parent = fs::canonicalize(parent).map_err(|error| vault_fs::describe(parent, error))?;
    if !parent.is_dir() {
        return Err(format!("{} is not a folder.", parent.display()));
    }
    check_allowed(&parent)?;
    let folder = parent.join(name);
    if folder.exists() {
        let empty = folder.is_dir()
            && fs::read_dir(&folder)
                .map_err(|error| vault_fs::describe(&folder, error))?
                .flatten()
                .all(|entry| entry.file_name() == ".DS_Store");
        if !empty {
            return Err(format!("There is a folder \"{name}\" there already, with files in it. Choose a different name, or open it with \"Open vault…\"."));
        }
        return Ok(folder);
    }
    fs::create_dir(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
    Ok(folder)
}

/// Earlier versions kept the last vault path in the app config folder. Remove that file.
pub fn remove_legacy_memory(app: &AppHandle) {
    if let Ok(folder) = app.path().app_config_dir() {
        let _ = fs::remove_file(folder.join("last-vault.txt"));
    }
}

/// Image files that a board background can use.
const IMAGE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
const IMAGES_FOLDER: &str = "images";
/// The largest image that the app copies into a vault.
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
/// Video files that a board background can use (a moving wallpaper). They go into `images/` too.
const VIDEO_EXTENSIONS: [&str; 4] = ["mp4", "m4v", "mov", "webm"];
/// The largest background video. The history keeps a copy of each file in `images/`, so videos stay small.
const MAX_VIDEO_BYTES: u64 = 200 * 1024 * 1024;

/// A safe vault path for an image: `images/<name>` with an image extension and no other folders.
pub fn image_path(relative: &str) -> Option<&str> {
    vault_file_path(relative, &IMAGE_EXTENSIONS)
}

/// The file name of a background video of the vault ("images/<name>.mp4"), or None.
pub fn video_path(relative: &str) -> Option<&str> {
    vault_file_path(relative, &VIDEO_EXTENSIONS)
}

fn vault_file_path<'a>(relative: &'a str, extensions: &[&str]) -> Option<&'a str> {
    let name = relative.strip_prefix("images/")?;
    let valid_name = !name.is_empty() && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    let extension = name.rsplit_once('.')?.1.to_ascii_lowercase();
    (valid_name && extensions.contains(&extension.as_str())).then_some(name)
}

/// The vault name of an image: its file name (simple characters only) and a hash of its content.
/// The same image gives the same name, so a second import does not make a copy.
pub fn image_name(source: &Path, bytes: &[u8]) -> Result<String, String> {
    let extension = source.extension().map(|value| value.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!("Use a PNG, JPEG, GIF, or WebP image, not \"{}\".", source.display()));
    }
    Ok(content_name(source, &extension, bytes))
}

/// The vault name of a file: its file name (simple characters only), a hash of its content, and its extension.
fn content_name(source: &Path, extension: &str, bytes: &[u8]) -> String {
    use std::hash::{Hash, Hasher};
    let stem: String = source
        .file_stem()
        .map(|value| value.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).take(40).collect())
        .unwrap_or_default();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    let stem = if stem.trim_matches('-').is_empty() { "image".to_string() } else { stem };
    format!("{stem}-{:016x}.{extension}", hasher.finish())
}

/// Copies an image file into `images/` of the vault. Returns its vault path, for example "images/sky-1a2b….png".
#[tauri::command(async)]
pub fn import_image(app: AppHandle, state: State<'_, AppState>, root: String, source: String) -> Result<String, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let source = PathBuf::from(source);
    let size = fs::metadata(&source).map_err(|error| vault_fs::describe(&source, error))?.len();
    if size > MAX_IMAGE_BYTES {
        return Err("The image is larger than 50 MB.".to_string());
    }
    let (source, bytes) = readable_image(&vault.root, &source)?;
    store_image(&vault.root, &source, &bytes)
}

/// Photos from an iPhone or a Mac camera (HEIC). The app keeps them as JPEG: web views and other apps read JPEG.
const HEIC_EXTENSIONS: [&str; 2] = ["heic", "heif"];

/// The bytes of an image file to store: a HEIC photo becomes JPEG (its name then ends in ".jpg"); other files stay as
/// they are. macOS converts the photo (the system tool `sips`, no network). The orientation of the photo stays.
fn readable_image(root: &Path, source: &Path) -> Result<(PathBuf, Vec<u8>), String> {
    let extension = source.extension().map(|value| value.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !HEIC_EXTENSIONS.contains(&extension.as_str()) {
        let bytes = fs::read(source).map_err(|error| vault_fs::describe(source, error))?;
        return Ok((source.to_path_buf(), bytes));
    }
    // The temporary JPEG goes into images/ of the vault (a hidden name; removed at once), not into a system folder.
    let folder = root.join(IMAGES_FOLDER);
    fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
    let temporary = folder.join(format!(".heic-{}.jpg", std::process::id()));
    let result = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "jpeg", "-s", "formatOptions", "85"])
        .arg(source)
        .arg("--out")
        .arg(&temporary)
        .output();
    let bytes = match result {
        Ok(output) if output.status.success() => fs::read(&temporary).map_err(|error| vault_fs::describe(&temporary, error)),
        Ok(_) => Err(format!("The photo \"{}\" could not be changed to JPEG.", source.display())),
        Err(_) => Err("HEIC photos need macOS (the system changes them to JPEG). Save the photo as JPEG first.".to_string()),
    };
    let _ = fs::remove_file(&temporary);
    Ok((source.with_extension("jpg"), bytes?))
}

/// Copies a video file into `images/` of the vault (a background video). Returns its vault path, "images/<name>.mp4".
#[tauri::command(async)]
pub fn import_video(app: AppHandle, state: State<'_, AppState>, root: String, source: String) -> Result<String, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let source = PathBuf::from(source);
    let extension = source.extension().map(|value| value.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!("Use an MP4, MOV, M4V, or WebM video, not \"{}\".", source.display()));
    }
    let size = fs::metadata(&source).map_err(|error| vault_fs::describe(&source, error))?.len();
    if size > MAX_VIDEO_BYTES {
        return Err("The video is larger than 200 MB.".to_string());
    }
    let bytes = fs::read(&source).map_err(|error| vault_fs::describe(&source, error))?;
    write_content_file(&vault.root, &content_name(&source, &extension, &bytes), &bytes)
}

/// Writes an image into `images/` of the vault under its content name. An existing file is never written again:
/// the same name means the same content. Returns the vault path.
fn store_image(root: &Path, source: &Path, bytes: &[u8]) -> Result<String, String> {
    write_content_file(root, &image_name(source, bytes)?, bytes)
}

/// Writes a file into `images/` under its content name (atomic). An existing file is never written again.
fn write_content_file(root: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let folder = root.join(IMAGES_FOLDER);
    let target = folder.join(&name);
    if !target.is_file() {
        fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
        let temporary = folder.join(format!(".{name}.tmp-{}", std::process::id()));
        fs::write(&temporary, bytes).map_err(|error| vault_fs::describe(&temporary, error))?;
        fs::rename(&temporary, &target).map_err(|error| vault_fs::describe(&target, error))?;
    }
    Ok(format!("{IMAGES_FOLDER}/{name}"))
}

/// Saves image bytes (a pasted or dropped image) into `images/` of the vault. Returns its vault path.
/// The vault and a file name for the image ("pasted.png") come in the headers (URL-encoded).
#[tauri::command]
pub fn save_image_bytes(app: AppHandle, state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let header = |key: &str| request.headers().get(key).and_then(|value| value.to_str().ok()).map(percent_decode).ok_or_else(|| format!("Header \"{key}\" is missing."));
    let root = header("x-root")?;
    let name = header("x-name")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("The image must come as raw bytes.".to_string()) };
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("The image is larger than 50 MB.".to_string());
    }
    // Only the file name counts: no folders.
    let source = PathBuf::from(Path::new(&name).file_name().ok_or("The image has no file name.")?);
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    store_image(&vault.root, &source, bytes)
}

/// Saves the images on the system clipboard into `images/` of the vault. Returns their vault paths (empty if the
/// clipboard has no image). Files that are not PNG, JPEG, GIF, or WebP are left out; TIFF data becomes PNG.
#[tauri::command]
pub fn paste_images(app: AppHandle, state: State<'_, AppState>, root: String) -> Result<Vec<String>, String> {
    let clips = crate::clipboard::images();
    if clips.is_empty() {
        return Ok(Vec::new());
    }
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let mut paths = Vec::new();
    for clip in clips {
        match clip {
            crate::clipboard::ClipImage::File(source) => {
                let extension = source.extension().map(|value| value.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
                if !IMAGE_EXTENSIONS.contains(&extension.as_str()) && !HEIC_EXTENSIONS.contains(&extension.as_str()) {
                    continue;
                }
                let size = fs::metadata(&source).map_err(|error| vault_fs::describe(&source, error))?.len();
                if size > MAX_IMAGE_BYTES {
                    return Err("The image is larger than 50 MB.".to_string());
                }
                let (source, bytes) = readable_image(&vault.root, &source)?;
                paths.push(store_image(&vault.root, &source, &bytes)?);
            }
            crate::clipboard::ClipImage::Bytes(bytes, extension) => {
                let (bytes, extension) = if extension == "tiff" { (crate::clipboard::tiff_to_png(&bytes)?, "png") } else { (bytes, extension) };
                if bytes.len() as u64 > MAX_IMAGE_BYTES {
                    return Err("The image is larger than 50 MB.".to_string());
                }
                paths.push(store_image(&vault.root, Path::new(&format!("pasted.{extension}")), &bytes)?);
            }
        }
    }
    Ok(paths)
}

/// The note document of Apple Notes text on the clipboard (None if there is none, or if it is a copy from Inspoboard).
#[tauri::command]
pub fn clipboard_notes_text() -> Option<Vec<u8>> {
    crate::clipboard::notes_text()
}

/// Puts a copy of text on the clipboard: Markdown, HTML, and a note document for Apple Notes. False: not on this system.
#[tauri::command]
pub fn write_clipboard_text(plain: String, html: String, notes: Option<Vec<u8>>) -> Result<bool, String> {
    crate::clipboard::write_text(&plain, &html, notes.as_deref())
}

/// The bytes of an image in the vault.
#[tauri::command(async)]
pub fn read_image(app: AppHandle, state: State<'_, AppState>, root: String, path: String) -> Result<tauri::ipc::Response, String> {
    // A background video comes through here too: it is in `images/`.
    let name = image_path(&path).or_else(|| video_path(&path)).ok_or_else(|| format!("\"{path}\" is not an image of the vault."))?;
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    let file = vault.root.join(IMAGES_FOLDER).join(name);
    let bytes = fs::read(&file).map_err(|error| vault_fs::describe(&file, error))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Saved web pages and their notes: `web/<key>.html` and `web/<key>.notes.json`. The key is 24 hex digits.
const WEB_FOLDER: &str = "web";
/// The largest saved web page (with its images and styles inside).
const MAX_WEB_BYTES: usize = 60 * 1024 * 1024;

/// Marks (highlights and scribbles) of an item: `marks/<item id>.json`. The item text never changes for them.
const MARKS_FOLDER: &str = "marks";
/// In the app folder of the vault: not vault data, not in the history or backups.
const FORMULA_CACHE_FOLDER: &str = ".inspoboard/cache/formulas";
/// The search index of "Ask the vault" (passages and their vectors). A cache: the app makes it again when it is missing.
const ASK_CACHE_FOLDER: &str = ".inspoboard/cache/ask";
/// The translations of saved web pages and PDFs (by paragraph). A cache: a new translation makes it again.
const TRANSLATION_CACHE_FOLDER: &str = ".inspoboard/cache/translations";

/// A safe vault path for a web file or a marks file: (folder, file name). Other paths give None.
/// - `web/<key>.html`, `web/<key>.pdf`, `web/<key>.notes.json` (key: 24 hex digits)
/// - `marks/<item id>.json` (item id: 12 lowercase letters or digits)
/// - `cache/formulas/<key>.json`, `cache/translations/<key>.json`, `cache/ask/index.json`, `cache/ask/index.bin`
///   (caches in `.inspoboard/cache`)
pub fn web_path(relative: &str) -> Option<(&'static str, &str)> {
    // The formulas found in a PDF (a cache: the app makes it again when it is missing).
    if let Some(name) = relative.strip_prefix("cache/formulas/") {
        let key = name.strip_suffix(".json")?;
        return is_web_key(key).then_some((FORMULA_CACHE_FOLDER, name));
    }
    if let Some(name) = relative.strip_prefix("cache/translations/") {
        let key = name.strip_suffix(".json")?;
        return is_web_key(key).then_some((TRANSLATION_CACHE_FOLDER, name));
    }
    if let Some(name) = relative.strip_prefix("cache/ask/") {
        return matches!(name, "index.json" | "index.bin").then_some((ASK_CACHE_FOLDER, name));
    }
    if let Some(name) = relative.strip_prefix("marks/") {
        let id = name.strip_suffix(".json")?;
        let valid = id.len() == 12 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        return valid.then_some((MARKS_FOLDER, name));
    }
    let name = relative.strip_prefix("web/")?;
    let (key, extension) = name.split_once('.')?;
    (is_web_key(key) && matches!(extension, "html" | "pdf" | "notes.json")).then_some((WEB_FOLDER, name))
}

/// A key of a web file: the ID of its link object (12 characters: a-z, 0-9), or (older vaults) the hash of its web
/// address (24 hex digits).
fn is_web_key(key: &str) -> bool {
    let hash = key.len() == 24 && key.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase());
    let id = key.len() == 12 && key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    hash || id
}

/// The files of an item that a copy takes along (SPEC 7.16): its saved web page or PDF, their notes, and its marks.
fn item_files(key: &str) -> [String; 4] {
    [format!("web/{key}.html"), format!("web/{key}.pdf"), format!("web/{key}.notes.json"), format!("marks/{key}.json")]
}

/// The size in bytes of the files of these items (missing files count 0). For the scope of a processing map.
#[tauri::command(async)]
pub fn item_files_size(app: AppHandle, state: State<'_, AppState>, root: String, keys: Vec<String>) -> Result<u64, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    let mut total = 0;
    for key in &keys {
        for path in item_files(key) {
            if let Some((folder, name)) = web_path(&path) {
                total += fs::metadata(vault.root.join(folder).join(name)).map(|meta| meta.len()).unwrap_or(0);
            }
        }
    }
    Ok(total)
}

/// Copies the files of item `from` to item `to` (a copy of it). Files that are not there are left out. Returns the
/// number of files copied. Each file: a temporary file, then a rename.
#[tauri::command(async)]
pub fn copy_item_files(app: AppHandle, state: State<'_, AppState>, root: String, from: String, to: String) -> Result<u32, String> {
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let mut copied = 0;
    for (source, target) in item_files(&from).iter().zip(item_files(&to)) {
        let (Some((folder, name)), Some((_, target_name))) = (web_path(source), web_path(&target)) else {
            return Err(format!("\"{from}\" or \"{to}\" is not an item key."));
        };
        let folder = vault.root.join(folder);
        let file = folder.join(name);
        if !file.exists() {
            continue;
        }
        let temporary = folder.join(format!(".{target_name}.tmp-{}", std::process::id()));
        fs::copy(&file, &temporary).map_err(|error| vault_fs::describe(&file, error))?;
        fs::rename(&temporary, folder.join(target_name)).map_err(|error| vault_fs::describe(&temporary, error))?;
        copied += 1;
    }
    Ok(copied)
}

/// True if two folders are the same, or one is in the other (after symbolic links).
fn overlaps(a: &Path, b: &Path) -> bool {
    let a = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let b = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    a.starts_with(&b) || b.starts_with(&a)
}

/// Copies the files of imported items (SPEC 8.2) from the vault or bundle `folder` into the open vault: for each
/// pair [old ID, new ID], the saved web page or PDF, its notes, and the marks of old ID become the files of new ID.
/// Missing files are left out. A file that is there already is never written again. `folder` is only read. Returns
/// the number of files copied.
#[tauri::command(async)]
pub fn import_item_files(app: AppHandle, state: State<'_, AppState>, root: String, folder: String, pairs: Vec<(String, String)>) -> Result<u32, String> {
    let folder = PathBuf::from(&folder);
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    if !folder.is_absolute() || overlaps(&folder, &vault.root) {
        return Err("Choose a folder outside the open vault.".to_string());
    }
    copy_files_between(&folder, &vault.root, &pairs)
}

fn copy_files_between(from_root: &Path, to_root: &Path, pairs: &[(String, String)]) -> Result<u32, String> {
    let mut copied = 0;
    for (from, to) in pairs {
        for (source, target) in item_files(from).iter().zip(item_files(to)) {
            let (Some((folder, name)), Some((_, target_name))) = (web_path(source), web_path(&target)) else {
                return Err(format!("\"{from}\" or \"{to}\" is not an item key."));
            };
            let file = from_root.join(folder).join(name);
            let destination = to_root.join(folder).join(target_name);
            if !file.is_file() || destination.exists() {
                continue;
            }
            let target_folder = to_root.join(folder);
            fs::create_dir_all(&target_folder).map_err(|error| vault_fs::describe(&target_folder, error))?;
            let temporary = target_folder.join(format!(".{target_name}.tmp-{}", std::process::id()));
            fs::copy(&file, &temporary).map_err(|error| vault_fs::describe(&file, error))?;
            fs::rename(&temporary, &destination).map_err(|error| vault_fs::describe(&temporary, error))?;
            copied += 1;
        }
    }
    Ok(copied)
}

/// A saved web page or its notes, or None if the file is not there.
#[tauri::command(async)]
pub fn read_web_file(app: AppHandle, state: State<'_, AppState>, root: String, path: String) -> Result<Option<String>, String> {
    let (folder, name) = web_path(&path).ok_or_else(|| format!("\"{path}\" is not a web or marks file of the vault."))?;
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    let file = vault.root.join(folder).join(name);
    match fs::read_to_string(&file) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(vault_fs::describe(&file, error)),
    }
}

/// Writes a saved web page or its notes (atomic: a temporary file, then a rename).
#[tauri::command]
pub fn write_web_file(app: AppHandle, state: State<'_, AppState>, root: String, path: String, content: String) -> Result<(), String> {
    let (folder, name) = web_path(&path).ok_or_else(|| format!("\"{path}\" is not a web or marks file of the vault."))?;
    if content.len() > MAX_WEB_BYTES {
        return Err("The web page is larger than 60 MB.".to_string());
    }
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let folder = vault.root.join(folder);
    fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
    let target = folder.join(name);
    let temporary = folder.join(format!(".{name}.tmp-{}", std::process::id()));
    fs::write(&temporary, content).map_err(|error| vault_fs::describe(&temporary, error))?;
    fs::rename(&temporary, &target).map_err(|error| vault_fs::describe(&target, error))
}

/// The bytes of a saved web file (a PDF). An error if the file is not there.
#[tauri::command(async)]
pub fn read_web_bytes(app: AppHandle, state: State<'_, AppState>, root: String, path: String) -> Result<tauri::ipc::Response, String> {
    let (folder, name) = web_path(&path).ok_or_else(|| format!("\"{path}\" is not a web file of the vault."))?;
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    let file = vault.root.join(folder).join(name);
    let bytes = fs::read(&file).map_err(|error| vault_fs::describe(&file, error))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Writes a web file from raw bytes (a PDF). The vault and the path come in the headers (URL-encoded).
#[tauri::command]
pub fn write_web_bytes(app: AppHandle, state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let header = |key: &str| request.headers().get(key).and_then(|value| value.to_str().ok()).map(percent_decode).ok_or_else(|| format!("Header \"{key}\" is missing."));
    let root = header("x-root")?;
    let path = header("x-path")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("The file must come as raw bytes.".to_string()) };
    if bytes.len() > MAX_WEB_BYTES {
        return Err("The file is larger than 60 MB.".to_string());
    }
    let (folder, name) = web_path(&path).ok_or_else(|| format!("\"{path}\" is not a web file of the vault."))?;
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let folder = vault.root.join(folder);
    fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
    let target = folder.join(name);
    let temporary = folder.join(format!(".{name}.tmp-{}", std::process::id()));
    fs::write(&temporary, bytes).map_err(|error| vault_fs::describe(&temporary, error))?;
    fs::rename(&temporary, &target).map_err(|error| vault_fs::describe(&target, error))
}

/// Copies a PDF file (from a file dialog) into the vault: `web/<key>.pdf`. The key comes from the content:
/// the same file gives the same key. Returns the key.
#[tauri::command(async)]
pub fn import_pdf(app: AppHandle, state: State<'_, AppState>, root: String, source: String, key: Option<String>) -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    let source = local_path(&source)?;
    if !source.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("pdf")) {
        return Err(format!("\"{}\" is not a PDF file.", source.display()));
    }
    let size = fs::metadata(&source).map_err(|error| vault_fs::describe(&source, error))?.len();
    if size as usize > MAX_WEB_BYTES {
        return Err("The PDF is larger than 60 MB.".to_string());
    }
    let bytes = fs::read(&source).map_err(|error| vault_fs::describe(&source, error))?;
    let mut first = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut first);
    let mut second = std::collections::hash_map::DefaultHasher::new();
    (bytes.len(), "inspoboard-pdf").hash(&mut second);
    bytes.iter().rev().take(4096).collect::<Vec<_>>().hash(&mut second);
    // The copy of a link object (its ID), or (no link object) the hash of the file.
    let key = match key {
        Some(id) if is_web_key(&id) && id.len() == 12 => id,
        Some(id) => return Err(format!("\"{id}\" is not the ID of a link object.")),
        None => format!("{:016x}{:08x}", first.finish(), second.finish() as u32),
    };
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let folder = vault.root.join(WEB_FOLDER);
    fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
    let target = folder.join(format!("{key}.pdf"));
    if !target.is_file() {
        let temporary = folder.join(format!(".{key}.pdf.tmp-{}", std::process::id()));
        fs::write(&temporary, &bytes).map_err(|error| vault_fs::describe(&temporary, error))?;
        fs::rename(&temporary, &target).map_err(|error| vault_fs::describe(&target, error))?;
    }
    Ok(key)
}

/// A local file path from a link: "file:///…" (percent-encoded), "~/…" (the home folder), or a full path.
pub fn local_path(text: &str) -> Result<PathBuf, String> {
    let text = text.trim();
    let path = if let Some(rest) = text.strip_prefix("file://") {
        // "file:///Users/a" or "file://localhost/Users/a".
        let rest = rest.strip_prefix("localhost").unwrap_or(rest);
        PathBuf::from(percent_decode(rest))
    } else if let Some(rest) = text.strip_prefix("~/") {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).ok_or("The home folder is not known.")?;
        PathBuf::from(home).join(rest)
    } else {
        PathBuf::from(text)
    };
    if !path.is_absolute() {
        return Err(format!("\"{text}\" is not a full file path."));
    }
    Ok(path)
}

/// Shows a local file in Finder (macOS), Explorer (Windows), or its folder (other systems). The app does not open the file.
#[tauri::command]
pub fn reveal_file(path: String) -> Result<(), String> {
    let path = local_path(&path)?;
    if !path.exists() {
        return Err(format!("There is no file at {}.", path.display()));
    }
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg("-R").arg(&path).status();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = std::process::Command::new("xdg-open").arg(path.parent().unwrap_or(&path)).status();
    status.map(|_| ()).map_err(|error| format!("The file could not be shown: {error}"))
}

/// Opens a web address (http or https) in the default web browser. The app itself makes no network request.
#[tauri::command]
pub fn open_in_browser(url: String) -> Result<(), String> {
    let url = browser_url(&url)?;
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(&url).status();
    // rundll32 gets the address as one argument: no shell reads it.
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("rundll32").arg("url.dll,FileProtocolHandler").arg(&url).status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = std::process::Command::new("xdg-open").arg(&url).status();
    status.map(|_| ()).map_err(|error| format!("The web browser could not open: {error}"))
}

/// The address, if it is a plain http or https address (no spaces or control characters).
fn browser_url(text: &str) -> Result<String, String> {
    let url = text.trim();
    let lower = url.to_ascii_lowercase();
    let web = (lower.starts_with("http://") || lower.starts_with("https://")) && url.len() > lower.find("//").unwrap_or(0) + 2;
    if !web || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("\"{url}\" is not a web address (http or https)."));
    }
    Ok(url.to_string())
}

/// "%2F" → "/". Header values are URL-encoded (a vault path can have characters that a header cannot).
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(&value[index + 1..index + 3], 16)
        {
            out.push(byte);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes an export file (Markdown or text) where the user selected in a save dialog.
#[tauri::command]
pub fn export_text(path: String, content: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let extension = target.extension().map(|value| value.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !target.is_absolute() || !matches!(extension.as_str(), "md" | "txt") {
        return Err(format!("\"{path}\" is not a Markdown or text file."));
    }
    let temporary = target.with_extension(format!("{extension}.tmp-{}", std::process::id()));
    fs::write(&temporary, content).map_err(|error| vault_fs::describe(&temporary, error))?;
    fs::rename(&temporary, &target).map_err(|error| vault_fs::describe(&target, error))
}

/// A text file of a board bundle: the board data in the vault format, or one Markdown document at the top.
pub fn bundle_text_path(relative: &str) -> bool {
    let simple = |part: &str| !part.is_empty() && !part.starts_with('.') && !part.contains('\\') && !part.contains(':');
    match relative.split('/').collect::<Vec<_>>().as_slice() {
        ["vault.json"] => true,
        [name] => simple(name) && name.ends_with(".md"),
        ["table", name] => simple(name) && name.ends_with(".jsonl"),
        ["items", name] => simple(name) && name.ends_with(".md"),
        _ => false,
    }
}

/// A folder name from a board name: no path characters, not empty.
fn bundle_folder_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c }).take(80).collect();
    let clean = clean.trim().trim_start_matches('.').trim().to_string();
    if clean.is_empty() { "Board".to_string() } else { clean }
}

/// The largest text file that a bundle import reads.
const MAX_BUNDLE_TEXT_BYTES: u64 = 20 * 1024 * 1024;

/// Writes a board bundle into a NEW folder in `parent` (an existing folder is never written into: the name gets
/// " 2", " 3", ...). `files`: bundle text files. `images`: vault images ("images/<name>") to copy. Returns the folder.
#[tauri::command(async)]
pub fn export_bundle(app: AppHandle, state: State<'_, AppState>, root: String, parent: String, name: String, files: HashMap<String, String>, images: Vec<String>) -> Result<String, String> {
    let parent = PathBuf::from(&parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err(format!("\"{}\" is not a folder.", parent.display()));
    }
    let vault_root = {
        let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
        ensure_open(&app, &mut slot, &root)?.root.clone()
    };
    let base = bundle_folder_name(&name);
    let mut target = parent.join(&base);
    let mut number = 2;
    while target.exists() {
        target = parent.join(format!("{base} {number}"));
        number += 1;
    }
    if target.starts_with(&vault_root) {
        return Err("Choose a folder outside the vault.".to_string());
    }
    for relative in files.keys() {
        if !bundle_text_path(relative) {
            return Err(format!("\"{relative}\" is not a file of a board bundle."));
        }
    }
    fs::create_dir_all(&target).map_err(|error| vault_fs::describe(&target, error))?;
    for (relative, text) in &files {
        let path = target.join(relative);
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).map_err(|error| vault_fs::describe(folder, error))?;
        }
        let temporary = path.with_extension(format!("tmp-{}", std::process::id()));
        fs::write(&temporary, text).map_err(|error| vault_fs::describe(&temporary, error))?;
        fs::rename(&temporary, &path).map_err(|error| vault_fs::describe(&path, error))?;
    }
    for image in &images {
        let name = image_path(image).ok_or_else(|| format!("\"{image}\" is not an image of the vault."))?;
        let source = vault_root.join(IMAGES_FOLDER).join(name);
        // A missing image: its Markdown stays; the bundle has no file for it.
        if !source.is_file() {
            continue;
        }
        let folder = target.join(IMAGES_FOLDER);
        fs::create_dir_all(&folder).map_err(|error| vault_fs::describe(&folder, error))?;
        fs::copy(&source, folder.join(name)).map_err(|error| vault_fs::describe(&source, error))?;
    }
    Ok(target.display().to_string())
}

#[derive(serde::Serialize)]
pub struct BundleFiles {
    /// Text files of the board data: vault.json, table/*.jsonl, items/*.md.
    files: HashMap<String, String>,
    /// Images of the bundle ("images/<name>").
    images: Vec<String>,
}

/// Reads the board data of a bundle folder. It changes nothing.
#[tauri::command(async)]
pub fn read_bundle(folder: String) -> Result<BundleFiles, String> {
    let folder = PathBuf::from(&folder);
    if !folder.is_absolute() || !folder.join("vault.json").is_file() {
        return Err("The folder is not a board bundle: it has no vault.json file.".to_string());
    }
    let read = |path: &Path| -> Result<String, String> {
        let size = fs::metadata(path).map_err(|error| vault_fs::describe(path, error))?.len();
        if size > MAX_BUNDLE_TEXT_BYTES {
            return Err(format!("{} is larger than 20 MB.", path.display()));
        }
        fs::read_to_string(path).map_err(|error| vault_fs::describe(path, error))
    };
    let mut files = HashMap::new();
    files.insert("vault.json".to_string(), read(&folder.join("vault.json"))?);
    for sub in ["table", "items"] {
        let Ok(entries) = fs::read_dir(folder.join(sub)) else { continue };
        for entry in entries.flatten() {
            let relative = format!("{sub}/{}", entry.file_name().to_string_lossy());
            if bundle_text_path(&relative) && entry.path().is_file() {
                files.insert(relative, read(&entry.path())?);
            }
        }
    }
    let mut images = Vec::new();
    if let Ok(entries) = fs::read_dir(folder.join(IMAGES_FOLDER)) {
        for entry in entries.flatten() {
            let relative = format!("{IMAGES_FOLDER}/{}", entry.file_name().to_string_lossy());
            if image_path(&relative).is_some() && entry.path().is_file() {
                images.push(relative);
            }
        }
    }
    images.sort();
    Ok(BundleFiles { files, images })
}

/// Copies the images of a bundle into `images/` of the vault (an existing image is never written again).
/// Returns bundle path -> vault path.
#[tauri::command(async)]
pub fn import_bundle_images(app: AppHandle, state: State<'_, AppState>, root: String, folder: String, images: Vec<String>) -> Result<HashMap<String, String>, String> {
    let folder = PathBuf::from(&folder);
    let mut slot = state.vault.lock().map_err(|_| "Internal lock error.".to_string())?;
    let vault = ensure_open(&app, &mut slot, &root)?;
    if vault.read_only {
        return Err("The vault is read-only: a different Inspoboard window has it open.".to_string());
    }
    let mut paths = HashMap::new();
    for image in images {
        let name = image_path(&image).ok_or_else(|| format!("\"{image}\" is not an image of the bundle."))?;
        let source = folder.join(IMAGES_FOLDER).join(name);
        let size = fs::metadata(&source).map_err(|error| vault_fs::describe(&source, error))?.len();
        if size > MAX_IMAGE_BYTES {
            return Err(format!("{} is larger than 50 MB.", source.display()));
        }
        let bytes = fs::read(&source).map_err(|error| vault_fs::describe(&source, error))?;
        let stored = store_image(&vault.root, &source, &bytes)?;
        paths.insert(image, stored);
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_the_files_of_items_under_their_new_ids() {
        let base = std::env::temp_dir().join(format!("inspoboard-import-files-{}", std::process::id()));
        let (from, to) = (base.join("from"), base.join("to"));
        fs::create_dir_all(from.join("web")).unwrap();
        fs::create_dir_all(from.join("marks")).unwrap();
        fs::create_dir_all(to.join("web")).unwrap();
        fs::write(from.join("web/aaaaaaaaaaaa.pdf"), b"%PDF").unwrap();
        fs::write(from.join("web/aaaaaaaaaaaa.notes.json"), "{}").unwrap();
        fs::write(from.join("marks/aaaaaaaaaaaa.json"), "[]").unwrap();
        // A file of the new ID that is there already stays as it is.
        fs::write(to.join("web/bbbbbbbbbbbb.notes.json"), "keep").unwrap();
        let pairs = vec![("aaaaaaaaaaaa".to_string(), "bbbbbbbbbbbb".to_string()), ("cccccccccccc".to_string(), "dddddddddddd".to_string())];
        assert_eq!(copy_files_between(&from, &to, &pairs).unwrap(), 2);
        assert_eq!(fs::read(to.join("web/bbbbbbbbbbbb.pdf")).unwrap(), b"%PDF");
        assert_eq!(fs::read_to_string(to.join("web/bbbbbbbbbbbb.notes.json")).unwrap(), "keep");
        assert_eq!(fs::read_to_string(to.join("marks/bbbbbbbbbbbb.json")).unwrap(), "[]");
        // The source folder does not change.
        assert!(from.join("web/aaaaaaaaaaaa.pdf").is_file());
        assert!(copy_files_between(&from, &to, &[("../x".to_string(), "bbbbbbbbbbbb".to_string())]).is_err());
        assert!(overlaps(&base, &from) && overlaps(&from, &from) && !overlaps(&from, &to));
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn makes_a_new_vault_folder_only_where_it_is_safe() {
        // Test builds open only folders in data/ (check_allowed): the test works in a folder there.
        let parent = dev_data_folder().unwrap().join(format!(".test-new-vault-{}", std::process::id()));
        fs::create_dir_all(&parent).unwrap();
        let made = new_vault_folder(&parent, " Notes ").unwrap();
        assert!(made.is_dir() && made.ends_with("Notes"));
        // An empty folder of that name is used again; one with files in it is refused.
        assert_eq!(new_vault_folder(&parent, "Notes").unwrap(), made);
        fs::write(made.join("note.md"), "x").unwrap();
        assert!(new_vault_folder(&parent, "Notes").unwrap_err().contains("there already"));
        for bad in ["", " ", "..", "a/b", "a\\b", "a:b"] {
            assert!(new_vault_folder(&parent, bad).is_err(), "{bad:?}");
        }
        // Outside data/ (a test build is a development build): refused.
        assert!(new_vault_folder(&std::env::temp_dir(), "Notes").is_err());
        fs::remove_dir_all(&parent).unwrap();
    }

    #[test]
    fn reads_local_paths() {
        assert_eq!(local_path("file:///Users/a/My%20File.pdf").unwrap(), PathBuf::from("/Users/a/My File.pdf"));
        assert_eq!(local_path("file://localhost/tmp/x").unwrap(), PathBuf::from("/tmp/x"));
        assert!(local_path("~/Documents/x.pdf").unwrap().ends_with("Documents/x.pdf"));
        assert!(local_path("relative/x.pdf").is_err());
        assert!(reveal_file("/no/such/file/here".to_string()).is_err());
        assert!(browser_url("https://a.example/x?y=1").is_ok());
        assert!(browser_url("file:///etc/passwd").is_err());
        assert!(browser_url("https://a.example/ b").is_err());
        assert!(browser_url("https://").is_err());
        assert!(browser_url("-a https://x").is_err());
    }

    #[test]
    fn bundle_files_stay_in_the_bundle() {
        for good in ["vault.json", "Ideas.md", "table/items.jsonl", "items/abcdefghijkl.md"] {
            assert!(bundle_text_path(good), "{good}");
        }
        for bad in ["../x.md", "table/../../x.jsonl", "items/a/b.md", ".hidden.md", "images/a.png", "table/x.txt", "/etc/x.md", "a\\b.md", ""] {
            assert!(!bundle_text_path(bad), "{bad}");
        }
        assert_eq!(bundle_folder_name("A/B: c?"), "A-B- c-");
        assert_eq!(bundle_folder_name("  ..  "), "Board");
    }

    #[test]
    fn image_paths_stay_in_the_images_folder() {
        assert_eq!(image_path("images/sky-1.png"), Some("sky-1.png"));
        assert_eq!(image_path("images/../vault.json"), None);
        assert_eq!(image_path("images/a/b.png"), None);
        assert_eq!(image_path("images/.hidden.png"), None);
        assert_eq!(image_path("images/notes.md"), None);
        assert_eq!(image_path("table/items.jsonl"), None);
    }

    #[test]
    fn item_files_are_safe_paths_only_for_item_keys() {
        assert!(item_files("a1b2c3d4e5f6").iter().all(|path| web_path(path).is_some()));
        assert!(item_files("../a1b2c3d4").iter().all(|path| web_path(path).is_none()));
    }

    #[test]
    fn web_paths_stay_in_the_web_folder() {
        assert_eq!(web_path("web/0123456789abcdef01234567.html"), Some(("web", "0123456789abcdef01234567.html")));
        assert!(web_path("web/0123456789abcdef01234567.pdf").is_some());
        assert_eq!(web_path("marks/a1b2c3d4e5f6.json"), Some(("marks", "a1b2c3d4e5f6.json")));
        assert_eq!(web_path("cache/translations/a1b2c3d4e5f6.json"), Some((".inspoboard/cache/translations", "a1b2c3d4e5f6.json")));
        assert!(web_path("cache/translations/../x.json").is_none());
        assert_eq!(web_path("marks/../items.json"), None);
        assert_eq!(web_path("marks/A1B2C3D4E5F6.json"), None);
        assert!(web_path("web/0123456789abcdef01234567.notes.json").is_some());
        assert_eq!(web_path("cache/formulas/a1b2c3d4e5f6.json"), Some((".inspoboard/cache/formulas", "a1b2c3d4e5f6.json")));
        assert_eq!(web_path("cache/formulas/../x.json"), None);
        assert_eq!(web_path("cache/ask/index.json"), Some((".inspoboard/cache/ask", "index.json")));
        assert_eq!(web_path("cache/ask/index.bin"), Some((".inspoboard/cache/ask", "index.bin")));
        assert_eq!(web_path("cache/ask/../../vault.json"), None);
        // The copy of a link object: its item ID.
        assert_eq!(web_path("web/a1b2c3d4e5f6.html"), Some(("web", "a1b2c3d4e5f6.html")));
        assert!(web_path("web/a1b2c3d4e5f6.notes.json").is_some());
        assert_eq!(web_path("web/A1b2c3d4e5f6.html"), None);
        assert_eq!(web_path("web/a1b2c3d4e5f.html"), None);
        assert_eq!(web_path("web/0123456789ABCDEF01234567.html"), None);
        assert_eq!(web_path("web/../table/items.jsonl"), None);
        assert_eq!(web_path("web/0123456789abcdef01234567.js"), None);
        assert_eq!(web_path("images/0123456789abcdef01234567.html"), None);
    }

    #[test]
    fn decodes_header_values() {
        assert_eq!(percent_decode("%2FUsers%2F%E4%BD%A0%2Fv"), "/Users/你/v");
        assert_eq!(percent_decode("plain%"), "plain%");
    }

    #[test]
    fn image_names_are_simple_and_stable() {
        let name = image_name(Path::new("/x/My Sky (1).JPG"), b"abc").unwrap();
        assert!(name.starts_with("My-Sky--1--") && name.ends_with(".jpg"));
        assert_eq!(name, image_name(Path::new("/y/My Sky (1).JPG"), b"abc").unwrap());
        assert!(image_path(&format!("images/{name}")).is_some());
        assert!(image_name(Path::new("/x/a.svg"), b"abc").is_err());
        assert!(image_name(Path::new("/x/a.mp4"), b"abc").is_err());
    }

    #[test]
    fn vault_info_finds_the_root_of_a_vault_folder() {
        let base = std::env::temp_dir().join(format!("inspoboard-vault-info-{}", std::process::id()));
        let (vault, plain) = (base.join("vault"), base.join("plain"));
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&plain).unwrap();
        fs::write(vault.join("vault.json"), "{\"format\": 2, \"root\": \"m7en7rswkrw8\"}\n").unwrap();
        let info = |folder: &Path| vault_info(folder.to_string_lossy().to_string());
        assert_eq!((info(&vault).found, info(&vault).root.as_deref()), (true, Some("m7en7rswkrw8")));
        assert_eq!((info(&plain).found, info(&plain).root), (true, None));
        assert!(!info(&base.join("gone")).found);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn heic_photos_become_jpeg() {
        let folder = std::env::temp_dir().join(format!("inspoboard-heic-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        // A small HEIC made by macOS from a PNG.
        let png = folder.join("photo.png");
        image::RgbImage::from_pixel(8, 6, image::Rgb([200, 40, 40])).save(&png).unwrap();
        let heic = folder.join("IMG_0001.HEIC");
        let made = std::process::Command::new("/usr/bin/sips").args(["-s", "format", "heic"]).arg(&png).arg("--out").arg(&heic).output().unwrap();
        if !made.status.success() || !heic.is_file() {
            return; // This macOS cannot write HEIC: nothing to test.
        }
        let vault = folder.join("vault");
        let (source, bytes) = readable_image(&vault, &heic).unwrap();
        assert_eq!(source.extension().unwrap(), "jpg");
        assert_eq!(&bytes[..3], &[0xff, 0xd8, 0xff]);
        let path = store_image(&vault, &source, &bytes).unwrap();
        assert!(path.starts_with("images/IMG_0001-") && path.ends_with(".jpg"), "{path}");
        // Only the stored image is in images/: the temporary file is gone.
        assert_eq!(fs::read_dir(vault.join(IMAGES_FOLDER)).unwrap().count(), 1);
        // Other images stay as they are.
        let (same, original) = readable_image(&vault, &png).unwrap();
        assert_eq!(same, png);
        assert_eq!(original, fs::read(&png).unwrap());
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn background_videos_stay_in_the_images_folder() {
        assert_eq!(video_path("images/waves-1.mp4"), Some("waves-1.mp4"));
        assert_eq!(video_path("images/waves-1.MOV"), Some("waves-1.MOV"));
        assert_eq!(video_path("images/../waves.mp4"), None);
        assert_eq!(video_path("images/sky.png"), None);
        assert_eq!(image_path("images/waves-1.mp4"), None);
        let name = content_name(Path::new("/x/My Waves.mov"), "mov", b"abc");
        assert!(name.starts_with("My-Waves-") && video_path(&format!("images/{name}")).is_some());
    }
}
