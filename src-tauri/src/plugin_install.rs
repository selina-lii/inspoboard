//! Import, enable, disable, and remove plugins (SPEC 7.7, docs/PLUGINS.md section 1).
//!
//! - No network: the user downloads a plugin (a .zip file or a folder), and the app imports it from disk.
//! - The ticket of a plugin is its `plugin.json`. A package can hold more than one (for example the zip of a GitHub
//!   repository): `inspect` lists each one with its checks, and `import` installs one of them.
//! - Checks: the ticket can be read and has protocol 1; its program is in the package and is a program for this
//!   computer; no links and no paths out of its folder; the size. The app also says if the package came from the
//!   internet (the system marks downloaded files), and the user decides to trust it.
//! - An import replaces only the files of the plugin: its downloaded packs (models, voices) stay.
//! - The plugins folder has a state file `.plugins.json`: the disabled plugins and where each import came from.
//!   Plugins installed by hand have no entry.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::plugin_host::{MANIFEST_FILE, Manifest, PROTOCOL};

const STATE_FILE: &str = ".plugins.json";
/// A package larger than this is refused (the biggest plugin with its models is far below it).
const MAX_PACKAGE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
/// A folder package is read at most this deep (a repository zip unpacked by hand: repo/plugins/<name>/plugin.json).
const MAX_DEPTH: usize = 8;

/// Where an imported plugin came from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstallRecord {
    /// The file or folder name of the package.
    pub from: String,
    /// When it was imported (seconds since 1970).
    pub at: u64,
    /// The program that downloaded the package, if the system marked it as downloaded ("" if not known).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub internet: Option<String>,
}

/// The state file of the plugins folder.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct FolderState {
    #[serde(default)]
    pub disabled: Vec<String>,
    #[serde(default)]
    pub installed: BTreeMap<String, InstallRecord>,
    /// The folders that the user allows for each plugin (protocol 2, `data: "folders"`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub grants: BTreeMap<String, Vec<Grant>>,
}

pub use crate::plugin_manifest::Grant;

/// The folders that the user allows for a plugin.
pub fn grants_of(root: &Path, name: &str) -> Vec<Grant> {
    read_state(root).grants.remove(name).unwrap_or_default()
}

/// Allows a folder for a plugin (a write grant also replaces a read grant of the same folder).
pub fn add_grant(root: &Path, name: &str, grant: Grant) -> Result<(), String> {
    let mut state = read_state(root);
    let list = state.grants.entry(name.to_string()).or_default();
    if let Some(same) = list.iter_mut().find(|other| other.path == grant.path) {
        same.write |= grant.write;
    } else {
        list.push(grant);
        list.sort_by(|a, b| a.path.cmp(&b.path));
    }
    write_state(root, &state)
}

pub fn remove_grant(root: &Path, name: &str, path: &str) -> Result<(), String> {
    let mut state = read_state(root);
    if let Some(list) = state.grants.get_mut(name) {
        list.retain(|other| other.path != path);
        if list.is_empty() {
            state.grants.remove(name);
        }
    }
    write_state(root, &state)
}

pub fn read_state(root: &Path) -> FolderState {
    fs::read_to_string(root.join(STATE_FILE)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write_state(root: &Path, state: &FolderState) -> Result<(), String> {
    let text = format!("{}\n", serde_json::to_string_pretty(state).map_err(|error| error.to_string())?);
    let temporary = root.join(format!("{STATE_FILE}.tmp-{}", std::process::id()));
    fs::write(&temporary, text).map_err(|error| format!("{}: {error}", temporary.display()))?;
    fs::rename(&temporary, root.join(STATE_FILE)).map_err(|error| format!("{}: {error}", root.display()))
}

pub fn set_enabled(root: &Path, name: &str, enabled: bool) -> Result<(), String> {
    let mut state = read_state(root);
    state.disabled.retain(|other| other != name);
    if !enabled {
        state.disabled.push(name.to_string());
        state.disabled.sort();
    }
    write_state(root, &state)
}

/// One check of a plugin in a package. The app shows the text of `code` with `values` (translated in the UI).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Check {
    /// "ok", "warn" (the user should know), or "fail" (the plugin cannot be imported).
    pub level: &'static str,
    pub code: &'static str,
    pub values: Vec<String>,
}

fn check(level: &'static str, code: &'static str, values: &[&str]) -> Check {
    Check { level, code, values: values.iter().map(|value| value.to_string()).collect() }
}

/// A plugin found in a package.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    /// Its folder in the package ("" for the top), the key for `import`.
    pub path: String,
    /// The folder name it gets in the plugins folder.
    pub name: String,
    pub title: String,
    pub version: String,
    pub description: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub capabilities: Vec<String>,
    pub lab: bool,
    pub checks: Vec<Check>,
    pub installable: bool,
    /// The version that is installed now under the same name.
    pub replaces: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    /// The file or folder name of the package.
    pub package: String,
    /// The system marked the package as downloaded: the program that downloaded it ("" if not known).
    pub internet: Option<String>,
    pub candidates: Vec<Candidate>,
}

/// One file or folder in a package.
struct Entry {
    path: PathBuf,
    dir: bool,
    link: bool,
    size: u64,
}

/// A .zip file or a folder: its entries, and a reader for one file.
enum Package {
    Zip(PathBuf),
    Folder(PathBuf),
}

impl Package {
    fn open(path: &Path) -> Result<Package, String> {
        if path.is_dir() {
            return Ok(Package::Folder(path.to_path_buf()));
        }
        if path.is_file() && path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("zip")) {
            return Ok(Package::Zip(path.to_path_buf()));
        }
        Err(format!("{} is not a .zip file or a folder.", path.display()))
    }

    fn archive(path: &Path) -> Result<zip::ZipArchive<fs::File>, String> {
        let file = fs::File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
        zip::ZipArchive::new(file).map_err(|error| format!("{}: {error}", path.display()))
    }

    /// All entries. An entry with an unsafe path (absolute, or with "..") is an error for the whole package.
    fn entries(&self) -> Result<Vec<Entry>, String> {
        match self {
            Package::Zip(path) => {
                let mut archive = Self::archive(path)?;
                if archive.len() > MAX_ENTRIES {
                    return Err(format!("The zip has more than {MAX_ENTRIES} files."));
                }
                let mut entries = Vec::new();
                for index in 0..archive.len() {
                    let file = archive.by_index_raw(index).map_err(|error| error.to_string())?;
                    let Some(relative) = file.enclosed_name() else {
                        return Err(format!("The zip has a path that points out of it: \"{}\".", file.name().map(|name| name.to_string()).unwrap_or_default()));
                    };
                    entries.push(Entry { path: relative, dir: file.is_dir(), link: file.is_symlink(), size: file.size() });
                }
                Ok(entries)
            }
            Package::Folder(root) => {
                let mut entries = Vec::new();
                let mut queue = vec![(PathBuf::new(), 0usize)];
                while let Some((relative, depth)) = queue.pop() {
                    let read = fs::read_dir(root.join(&relative)).map_err(|error| format!("{}: {error}", root.join(&relative).display()))?;
                    for item in read.flatten() {
                        let path = relative.join(item.file_name());
                        let meta = fs::symlink_metadata(item.path()).map_err(|error| error.to_string())?;
                        let link = meta.file_type().is_symlink();
                        entries.push(Entry { path: path.clone(), dir: meta.is_dir(), link, size: if meta.is_file() { meta.len() } else { 0 } });
                        if entries.len() > MAX_ENTRIES {
                            return Err(format!("The folder has more than {MAX_ENTRIES} files."));
                        }
                        if meta.is_dir() && !link && depth + 1 < MAX_DEPTH {
                            queue.push((path, depth + 1));
                        }
                    }
                }
                Ok(entries)
            }
        }
    }

    /// The first `limit` bytes of a file in the package.
    fn read(&self, relative: &Path, limit: u64) -> Result<Vec<u8>, String> {
        let mut bytes = Vec::new();
        match self {
            Package::Zip(path) => {
                let mut archive = Self::archive(path)?;
                let name = zip_name(relative);
                let file = archive.by_name(&name).map_err(|error| format!("{name}: {error}"))?;
                file.take(limit).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
            }
            Package::Folder(root) => {
                let file = fs::File::open(root.join(relative)).map_err(|error| format!("{}: {error}", relative.display()))?;
                file.take(limit).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
            }
        }
        Ok(bytes)
    }

    /// Copies the files under `dir` into `target`. Returns the number of bytes.
    fn extract(&self, dir: &Path, entries: &[Entry], target: &Path) -> Result<u64, String> {
        let mut total = 0;
        let mut archive = match self {
            Package::Zip(path) => Some(Self::archive(path)?),
            Package::Folder(_) => None,
        };
        for entry in entries.iter().filter(|entry| !entry.dir && !entry.link && entry.path.starts_with(dir)) {
            let relative = entry.path.strip_prefix(dir).map_err(|error| error.to_string())?;
            if skipped(relative) {
                continue;
            }
            let out = target.join(relative);
            if let Some(parent) = out.parent() {
                fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
            }
            let mut writer = fs::File::create(&out).map_err(|error| format!("{}: {error}", out.display()))?;
            let copied = match (&mut archive, self) {
                (Some(archive), _) => {
                    let mut file = archive.by_name(&zip_name(&entry.path)).map_err(|error| error.to_string())?;
                    std::io::copy(&mut (&mut file).take(MAX_PACKAGE_BYTES), &mut writer)
                }
                (None, Package::Folder(root)) => {
                    let mut file = fs::File::open(root.join(&entry.path)).map_err(|error| error.to_string())?;
                    std::io::copy(&mut file, &mut writer)
                }
                _ => unreachable!(),
            }
            .map_err(|error| format!("{}: {error}", out.display()))?;
            writer.flush().map_err(|error| error.to_string())?;
            total += copied;
            if total > MAX_PACKAGE_BYTES {
                return Err("The plugin is larger than 4 GB.".to_string());
            }
        }
        Ok(total)
    }
}

/// The name of a zip entry from its path (zip names use "/").
fn zip_name(path: &Path) -> String {
    path.components().map(|part| part.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/")
}

/// Files that are not part of a plugin: macOS metadata of zips made in Finder.
fn skipped(path: &Path) -> bool {
    path.components().any(|part| {
        let text = part.as_os_str().to_string_lossy();
        text == "__MACOSX" || text == ".DS_Store"
    })
}

/// A plugin folder name: lower-case letters, digits, "-" and "_".
fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && !name.starts_with(['.', '-']) && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// The kind of a program file, from its first bytes: the system, and the processors it runs on.
#[derive(Debug, PartialEq)]
enum ProgramKind {
    Native { os: &'static str, arches: Vec<&'static str> },
    Script,
    Unknown,
}

fn program_kind(bytes: &[u8]) -> ProgramKind {
    let u32_le = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let u32_be = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let u16_le = |at: usize| bytes.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let mach_arch = |cpu: u32| match cpu {
        0x0100_000c => Some("aarch64"),
        0x0100_0007 => Some("x86_64"),
        _ => None,
    };
    if bytes.starts_with(&[0xcf, 0xfa, 0xed, 0xfe]) {
        return ProgramKind::Native { os: "macos", arches: u32_le(4).and_then(mach_arch).into_iter().collect() };
    }
    // A universal program (fat binary): its parts. 0xcafebabe is also a Java class file: those have a large count.
    if bytes.starts_with(&[0xca, 0xfe, 0xba, 0xbe]) || bytes.starts_with(&[0xca, 0xfe, 0xba, 0xbf]) {
        let wide = bytes[3] == 0xbf;
        let count = u32_be(4).unwrap_or(0) as usize;
        if (1..=8).contains(&count) {
            let step = if wide { 32 } else { 20 };
            let arches = (0..count).filter_map(|index| u32_be(8 + index * step).and_then(mach_arch)).collect();
            return ProgramKind::Native { os: "macos", arches };
        }
        return ProgramKind::Unknown;
    }
    if bytes.starts_with(&[0x7f, b'E', b'L', b'F']) {
        let arch = match u16_le(18) {
            Some(0x3e) => Some("x86_64"),
            Some(0xb7) => Some("aarch64"),
            _ => None,
        };
        return ProgramKind::Native { os: "linux", arches: arch.into_iter().collect() };
    }
    if bytes.starts_with(b"MZ") {
        let at = u32_le(0x3c).unwrap_or(0) as usize;
        if bytes.get(at..at + 4) == Some(b"PE\0\0") {
            let arch = match u16_le(at + 4) {
                Some(0x8664) => Some("x86_64"),
                Some(0xaa64) => Some("aarch64"),
                _ => None,
            };
            return ProgramKind::Native { os: "windows", arches: arch.into_iter().collect() };
        }
        return ProgramKind::Unknown;
    }
    if bytes.starts_with(b"#!") {
        return ProgramKind::Script;
    }
    ProgramKind::Unknown
}

/// "macOS", "Apple silicon" and so on, for the checks.
fn system_name(os: &str) -> &'static str {
    match os {
        "macos" => "macOS",
        "windows" => "Windows",
        _ => "Linux",
    }
}

fn arch_name(os: &str, arch: &str) -> &'static str {
    match (os, arch) {
        ("macos", "aarch64") => "Apple silicon",
        ("macos", _) => "Intel",
        (_, "aarch64") => "ARM64",
        _ => "x64",
    }
}

/// The check of a program for this computer (`os`, `arch`: this computer).
fn program_check(kind: &ProgramKind, os: &str, arch: &str) -> Check {
    match kind {
        ProgramKind::Native { os: program_os, arches } if *program_os == os => {
            if arches.contains(&arch) {
                check("ok", "program-fits", &[system_name(os), arch_name(os, arch)])
            } else if os == "macos" && arch == "aarch64" && arches.contains(&"x86_64") {
                check("warn", "program-rosetta", &[])
            } else {
                let names: Vec<&str> = arches.iter().map(|other| arch_name(os, other)).collect();
                check("fail", "program-other-processor", &[&names.join(", "), arch_name(os, arch)])
            }
        }
        ProgramKind::Native { os: program_os, .. } => check("fail", "program-other-system", &[system_name(program_os), system_name(os)]),
        ProgramKind::Script => check("warn", "program-script", &[]),
        ProgramKind::Unknown => check("fail", "program-unknown", &[]),
    }
}

/// If the system marked the file as downloaded: the program that downloaded it ("" if not known).
pub fn internet_mark(path: &Path) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        // "flags;time;agent;id" (com.apple.quarantine). Files unpacked from a downloaded zip have it too.
        let value = xattr::get(path, "com.apple.quarantine").ok().flatten()?;
        let text = String::from_utf8_lossy(&value).to_string();
        Some(text.split(';').nth(2).unwrap_or("").trim().to_string())
    }
    #[cfg(windows)]
    {
        // The "Mark of the Web": an alternate data stream with the zone (3: internet, 4: untrusted).
        let text = fs::read_to_string(format!("{}:Zone.Identifier", path.display())).ok()?;
        let zone = text.lines().find_map(|line| line.strip_prefix("ZoneId="))?.trim().to_string();
        if zone != "3" && zone != "4" {
            return None;
        }
        Some(text.lines().find_map(|line| line.strip_prefix("HostUrl=")).unwrap_or("").trim().to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = path;
        None
    }
}

/// The plugins in a package, with their checks. `root`: the plugins folder (for "replaces").
pub fn inspect(package_path: &Path, root: Option<&Path>) -> Result<Inspection, String> {
    let package = Package::open(package_path)?;
    let entries = package.entries()?;
    let package_name = package_path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
    // A folder package: the folder or its ticket can have the mark (Finder copies it to unpacked files).
    let internet = internet_mark(package_path).or_else(|| match &package {
        Package::Folder(folder) => entries.iter().find(|entry| entry.path.file_name().is_some_and(|name| name == MANIFEST_FILE)).and_then(|entry| internet_mark(&folder.join(&entry.path))),
        Package::Zip(_) => None,
    });
    let tickets: Vec<PathBuf> = entries
        .iter()
        .filter(|entry| !entry.dir && !skipped(&entry.path) && entry.path.file_name().is_some_and(|name| name == MANIFEST_FILE))
        .map(|entry| entry.path.parent().map(Path::to_path_buf).unwrap_or_default())
        .collect();
    let mut candidates = Vec::new();
    for dir in tickets {
        candidates.push(candidate(&package, &entries, &dir, &package_name, root));
    }
    candidates.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Inspection { package: package_name, internet, candidates })
}

fn candidate(package: &Package, entries: &[Entry], dir: &Path, package_name: &str, root: Option<&Path>) -> Candidate {
    let mut checks = Vec::new();
    let path = zip_name(dir);
    let manifest: Option<Manifest> = match package.read(&dir.join(MANIFEST_FILE), 1024 * 1024).map(|bytes| serde_json::from_slice::<Manifest>(&bytes)) {
        Ok(Ok(manifest)) if !crate::plugin_host::supported(manifest.protocol) => {
            checks.push(check("fail", "ticket-protocol", &[&manifest.protocol.to_string(), &PROTOCOL.to_string()]));
            Some(manifest)
        }
        Ok(Ok(manifest)) => {
            match manifest.check() {
                Ok(()) => checks.push(check("ok", "ticket", &[&manifest.protocol.to_string()])),
                Err(problem) => checks.push(check("fail", "ticket-rules", &[&problem])),
            }
            Some(manifest)
        }
        Ok(Err(error)) => {
            checks.push(check("fail", "ticket-unreadable", &[&error.to_string()]));
            None
        }
        Err(error) => {
            checks.push(check("fail", "ticket-unreadable", &[&error]));
            None
        }
    };
    // The folder name: the folder of the ticket; at the top of a package, the program name without "inspoboard-".
    let from_dir = dir.file_name().map(|name| name.to_string_lossy().to_string());
    let name = from_dir
        .or_else(|| manifest.as_ref().map(|manifest| manifest.exec.trim_end_matches(".exe").trim_start_matches("inspoboard-").to_string()))
        .unwrap_or_else(|| package_name.trim_end_matches(".zip").to_string());
    if !valid_name(&name) {
        checks.push(check("fail", "name-invalid", &[&name]));
    }
    let inside: Vec<&Entry> = entries.iter().filter(|entry| entry.path.starts_with(dir) && entry.path != dir && !skipped(&entry.path)).collect();
    // Only this plugin's folder counts: a plugin in a sub-folder of it is a plugin of its own.
    if let Some(manifest) = &manifest {
        let exec = manifest.exec.as_str();
        let simple = !exec.is_empty() && !exec.contains(['/', '\\']) && exec != "." && exec != "..";
        let program = [dir.join(exec), dir.join(format!("{exec}.exe"))].into_iter().find(|candidate| inside.iter().any(|entry| !entry.dir && entry.path == *candidate));
        match program {
            Some(program) if simple => {
                checks.push(check("ok", "program-there", &[exec]));
                let head = package.read(&program, 4096).unwrap_or_default();
                checks.push(program_check(&program_kind(&head), std::env::consts::OS, std::env::consts::ARCH));
            }
            _ => {
                let source = ["Cargo.toml", "package.json"].iter().any(|file| inside.iter().any(|entry| entry.path == dir.join(file)));
                checks.push(check("fail", if source { "program-source-only" } else { "program-missing" }, &[exec]));
            }
        }
    }
    if inside.iter().any(|entry| entry.link) {
        checks.push(check("fail", "links", &[]));
    }
    let size: u64 = inside.iter().map(|entry| entry.size).sum();
    let files = inside.iter().filter(|entry| !entry.dir).count();
    checks.push(if size > MAX_PACKAGE_BYTES { check("fail", "too-large", &[&size.to_string()]) } else { check("ok", "size", &[&size.to_string(), &files.to_string()]) });
    if manifest.as_ref().is_some_and(|manifest| manifest.lab) {
        checks.push(check("warn", "lab", &[]));
    }
    let replaces = root.filter(|_| valid_name(&name)).and_then(|root| crate::plugin_host::read_manifest(&root.join(&name)).ok().map(|installed| installed.version).or_else(|| root.join(&name).join(MANIFEST_FILE).is_file().then(String::new)));
    if let Some(version) = &replaces {
        checks.push(check("ok", "replaces", &[version]));
    }
    let installable = !checks.iter().any(|check| check.level == "fail");
    let manifest = manifest.unwrap_or(Manifest { protocol: 0, title: name.clone(), version: String::new(), exec: String::new(), capabilities: Vec::new(), lab: false, description: None, author: None, homepage: None, summary: None, data: None, network: None, role: None, folders: Vec::new() });
    Candidate {
        path,
        name,
        title: manifest.title,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        homepage: manifest.homepage,
        capabilities: manifest.capabilities,
        lab: manifest.lab,
        checks,
        installable,
        replaces,
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0)
}

/// Installs the plugin at `path` in the package into the plugins folder `root`. The caller stops the running plugin
/// first. Its other files (downloaded packs) stay. Returns the plugin folder name.
pub fn import(package_path: &Path, path: &str, root: &Path) -> Result<String, String> {
    let inspection = inspect(package_path, Some(root))?;
    let found = inspection.candidates.iter().find(|candidate| candidate.path == path).ok_or_else(|| format!("The package has no plugin at \"{path}\"."))?;
    if !found.installable {
        return Err("The plugin did not pass the checks.".to_string());
    }
    let package = Package::open(package_path)?;
    let entries = package.entries()?;
    let dir: PathBuf = if path.is_empty() { PathBuf::new() } else { path.split('/').collect() };
    if dir.components().any(|part| !matches!(part, Component::Normal(_))) {
        return Err(format!("\"{path}\" is not a folder of the package."));
    }
    fs::create_dir_all(root).map_err(|error| format!("{}: {error}", root.display()))?;
    // First into a staging folder in the plugins folder (the same disk), then file by file into place.
    let staging = root.join(format!(".import-{}-{}", std::process::id(), found.name));
    let _ = fs::remove_dir_all(&staging);
    let result = (|| {
        package.extract(&dir, &entries, &staging)?;
        let manifest = crate::plugin_host::read_manifest(&staging)?;
        let target = root.join(&found.name);
        let mut files = Vec::new();
        collect_files(&staging, &PathBuf::new(), &mut files)?;
        for relative in &files {
            let from = staging.join(relative);
            #[cfg(target_os = "macos")]
            {
                // The user trusted the plugin: without this mark the system runs its program.
                let _ = xattr::remove(&from, "com.apple.quarantine");
            }
            #[cfg(unix)]
            if relative.as_os_str() == manifest.exec.as_str() {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&from, fs::Permissions::from_mode(0o755)).map_err(|error| error.to_string())?;
            }
            let to = target.join(relative);
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
            }
            fs::rename(&from, &to).map_err(|error| format!("{}: {error}", to.display()))?;
        }
        Ok::<(), String>(())
    })();
    let _ = fs::remove_dir_all(&staging);
    result?;
    let mut state = read_state(root);
    state.installed.insert(found.name.clone(), InstallRecord { from: inspection.package.clone(), at: now(), internet: inspection.internet.clone() });
    write_state(root, &state)?;
    Ok(found.name.clone())
}

fn collect_files(base: &Path, relative: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    for item in fs::read_dir(base.join(relative)).map_err(|error| error.to_string())?.flatten() {
        let path = relative.join(item.file_name());
        if item.file_type().map_err(|error| error.to_string())?.is_dir() {
            collect_files(base, &path, out)?;
        } else {
            out.push(path);
        }
    }
    Ok(())
}

/// Moves a plugin folder (with its downloaded packs) to the system trash. The user can put it back from there.
pub fn uninstall(root: &Path, name: &str) -> Result<(), String> {
    let folder = root.join(name);
    if !folder.join(MANIFEST_FILE).is_file() {
        return Err(format!("{} is not a plugin folder.", folder.display()));
    }
    // A broken copy must go too: when the system has no Trash for this folder, the plugin files are deleted.
    if trash::delete(&folder).is_err() {
        fs::remove_dir_all(&folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    }
    let mut state = read_state(root);
    state.installed.remove(name);
    state.disabled.retain(|other| other != name);
    state.grants.remove(name);
    write_state(root, &state)
}

/// The size in bytes of a plugin folder (with its packs).
pub fn folder_size(folder: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(folder) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => folder_size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|meta| meta.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("inspoboard-plugin-install-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    /// A program header for this computer.
    fn this_program() -> Vec<u8> {
        let mut bytes = match std::env::consts::OS {
            "macos" => vec![0xcf, 0xfa, 0xed, 0xfe],
            "windows" => b"MZ".to_vec(),
            _ => vec![0x7f, b'E', b'L', b'F'],
        };
        match std::env::consts::OS {
            "macos" => bytes.extend_from_slice(&(if std::env::consts::ARCH == "aarch64" { 0x0100_000cu32 } else { 0x0100_0007 }).to_le_bytes()),
            "windows" => {
                bytes.resize(0x40, 0);
                bytes[0x3c] = 0x40;
                bytes.extend_from_slice(b"PE\0\0");
                bytes.extend_from_slice(&(if std::env::consts::ARCH == "aarch64" { 0xaa64u16 } else { 0x8664 }).to_le_bytes());
            }
            _ => {
                bytes.resize(18, 0);
                bytes.extend_from_slice(&(if std::env::consts::ARCH == "aarch64" { 0xb7u16 } else { 0x3e }).to_le_bytes());
            }
        }
        bytes.resize(64, 0);
        bytes
    }

    const TICKET: &str = r#"{"protocol":1,"title":"Echo","version":"0.2.0","exec":"inspoboard-echo","description":"Says it back.","author":"Test"}"#;

    /// A zip like a GitHub repository: repo-main/plugins/echo/ (a plugin), repo-main/plugins/src-only/ (source only).
    fn repo_zip(folder: &Path) -> PathBuf {
        let path = folder.join("repo-main.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default().unix_permissions(0o644);
        zip.start_file("repo-main/plugins/echo/plugin.json", options).unwrap();
        zip.write_all(TICKET.as_bytes()).unwrap();
        zip.start_file("repo-main/plugins/echo/inspoboard-echo", options).unwrap();
        zip.write_all(&this_program()).unwrap();
        zip.start_file("repo-main/plugins/src-only/plugin.json", options).unwrap();
        zip.write_all(br#"{"protocol":1,"title":"Source","version":"1.0.0","exec":"inspoboard-src"}"#).unwrap();
        zip.start_file("repo-main/plugins/src-only/Cargo.toml", options).unwrap();
        zip.write_all(b"[package]").unwrap();
        zip.start_file("__MACOSX/repo-main/plugins/echo/._plugin.json", options).unwrap();
        zip.write_all(b"x").unwrap();
        zip.finish().unwrap();
        path
    }

    #[test]
    fn finds_each_plugin_of_a_package_with_its_checks() {
        let folder = temp("inspect");
        let inspection = inspect(&repo_zip(&folder), None).unwrap();
        assert_eq!(inspection.package, "repo-main.zip");
        let names: Vec<&str> = inspection.candidates.iter().map(|candidate| candidate.name.as_str()).collect();
        assert_eq!(names, ["echo", "src-only"]);
        let echo = &inspection.candidates[0];
        assert!(echo.installable, "{:?}", echo.checks);
        assert_eq!(echo.path, "repo-main/plugins/echo");
        assert_eq!((echo.version.as_str(), echo.description.as_deref(), echo.author.as_deref()), ("0.2.0", Some("Says it back."), Some("Test")));
        assert!(echo.checks.iter().any(|check| check.code == "program-fits"));
        let source = &inspection.candidates[1];
        assert!(!source.installable);
        assert!(source.checks.iter().any(|check| check.code == "program-source-only"));
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn imports_a_plugin_and_keeps_its_packs() {
        let folder = temp("import");
        let root = folder.join("plugins");
        // An older version with a downloaded pack.
        fs::create_dir_all(root.join("echo/packs")).unwrap();
        fs::write(root.join("echo/plugin.json"), TICKET.replace("0.2.0", "0.1.0")).unwrap();
        fs::write(root.join("echo/inspoboard-echo"), this_program()).unwrap();
        fs::write(root.join("echo/packs/model.bin"), b"big").unwrap();
        let zip = repo_zip(&folder);
        let inspection = inspect(&zip, Some(&root)).unwrap();
        assert_eq!(inspection.candidates[0].replaces.as_deref(), Some("0.1.0"));
        assert_eq!(import(&zip, "repo-main/plugins/echo", &root).unwrap(), "echo");
        assert!(fs::read_to_string(root.join("echo/plugin.json")).unwrap().contains("0.2.0"));
        assert_eq!(fs::read(root.join("echo/packs/model.bin")).unwrap(), b"big");
        assert!(!root.join("echo/__MACOSX").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(root.join("echo/inspoboard-echo")).unwrap().permissions().mode() & 0o111, 0o111);
        }
        assert_eq!(read_state(&root).installed["echo"].from, "repo-main.zip");
        // No staging folder stays.
        assert_eq!(fs::read_dir(&root).unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with(".import")).count(), 0);
        // A plugin that does not pass the checks is refused.
        assert!(import(&zip, "repo-main/plugins/src-only", &root).is_err());
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn refuses_paths_out_of_the_package_and_links() {
        let folder = temp("unsafe");
        let path = folder.join("bad.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        zip.start_file("../evil/plugin.json", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(TICKET.as_bytes()).unwrap();
        zip.finish().unwrap();
        assert!(inspect(&path, None).unwrap_err().contains("points out"));
        // A folder package with a link in the plugin folder.
        let plugin = folder.join("echo");
        fs::create_dir_all(&plugin).unwrap();
        fs::write(plugin.join("plugin.json"), TICKET).unwrap();
        fs::write(plugin.join("inspoboard-echo"), this_program()).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", plugin.join("hosts")).unwrap();
            let inspection = inspect(&plugin, None).unwrap();
            assert!(!inspection.candidates[0].installable);
            assert!(inspection.candidates[0].checks.iter().any(|check| check.code == "links"));
        }
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn knows_programs_of_each_system() {
        assert_eq!(program_kind(&[0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1]), ProgramKind::Native { os: "macos", arches: vec!["aarch64"] });
        let mut fat = vec![0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2];
        fat.extend_from_slice(&[1, 0, 0, 7]);
        fat.extend_from_slice(&[0; 16]);
        fat.extend_from_slice(&[1, 0, 0, 12]);
        fat.extend_from_slice(&[0; 16]);
        assert_eq!(program_kind(&fat), ProgramKind::Native { os: "macos", arches: vec!["x86_64", "aarch64"] });
        assert_eq!(program_kind(b"#!/bin/sh\n"), ProgramKind::Script);
        assert_eq!(program_kind(b"hello"), ProgramKind::Unknown);
        let intel = ProgramKind::Native { os: "macos", arches: vec!["x86_64"] };
        assert_eq!(program_check(&intel, "macos", "aarch64").code, "program-rosetta");
        assert_eq!(program_check(&intel, "linux", "x86_64").code, "program-other-system");
        assert_eq!(program_check(&ProgramKind::Native { os: "linux", arches: vec!["aarch64"] }, "linux", "x86_64").level, "fail");
    }

    #[test]
    fn keeps_disabled_plugins_in_the_state_file() {
        let root = temp("state");
        set_enabled(&root, "voice", false).unwrap();
        set_enabled(&root, "ask", false).unwrap();
        set_enabled(&root, "voice", true).unwrap();
        assert_eq!(read_state(&root).disabled, ["ask"]);
        fs::remove_dir_all(&root).unwrap();
    }
}
