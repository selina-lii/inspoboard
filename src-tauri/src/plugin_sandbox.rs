//! The sandbox of protocol 2 plugins (docs/PLUGIN-PROTOCOL-2.md section 7.2).
//!
//! - macOS: the host starts the program with `sandbox-exec` and a profile that it writes here. The profile denies all,
//!   then allows the system libraries (`system.sb`), the program, and the plugin folder. No network, no other files,
//!   no other programs.
//! - The network gate (plugins/netgate) gets a different profile: the network, but no files except its own folder
//!   (read) and its `downloads` folder (write: the store downloads, plugin_store.rs).
//! - The environment is empty except `PATH`, `LANG`, and `INSPOBOARD_PLUGIN_DIR`. No `HOME`.
//! - A plugin with `data: "folders"` also gets the folders that the user allows (section 7.6): read, and run programs
//!   in them (for example a Python environment); write too if the grant says so. Each grant is a path that the user
//!   chose; the host refuses the folders of the app and of open vaults (plugin_host.rs).
//! - Other systems: no sandbox yet. The host refuses protocol 2 plugins that go online there (`available`).

use std::path::Path;
use std::process::Command;

pub use crate::plugin_manifest::Grant;

/// What the sandbox allows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A plugin: its folder only. No network.
    Plugin,
    /// The network gate: HTTPS and name lookups. Its folder only (read), no writes.
    Gate,
}

/// The folder of the network gate where it saves downloads (the only folder where it can write).
pub const DOWNLOADS: &str = "downloads";

/// The sandbox program of macOS.
const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// True if this system has the sandbox.
pub fn available() -> bool {
    cfg!(target_os = "macos") && Path::new(SANDBOX_EXEC).is_file()
}

/// A path as a string of the profile language: in quotes, with `\` and `"` escaped.
fn quoted(path: &Path) -> String {
    let text = path.to_string_lossy();
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The profile for a program in a folder. Both paths must be canonical (macOS checks the real paths: /tmp is
/// /private/tmp).
pub fn profile(kind: Kind, folder: &Path, program: &Path, grants: &[Grant]) -> String {
    let mut lines = vec![
        r"(version 1)".to_string(),
        r"(deny default)".to_string(),
        // The system libraries and the few system services that each program needs (Apple's base profile).
        r#"(import "system.sb")"#.to_string(),
        format!(r"(allow process-exec (literal {}))", quoted(program)),
    ];
    match kind {
        Kind::Plugin => {
            lines.push(format!(r"(allow file-read* file-write* (subpath {}))", quoted(folder)));
            for grant in grants {
                let path = quoted(Path::new(&grant.path));
                lines.push(format!(r"(allow file-read* (subpath {path}))"));
                if grant.write {
                    lines.push(format!(r"(allow file-write* (subpath {path}))"));
                } else {
                    lines.push(format!(r"(allow process-exec (subpath {path}))"));
                }
            }
        }
        Kind::Gate => {
            lines.push(format!(r"(allow file-read* (subpath {}))", quoted(folder)));
            // Store downloads (plugin_store.rs): the gate writes only in its downloads folder.
            lines.push(format!(r"(allow file-write* (subpath {}))", quoted(&folder.join(DOWNLOADS))));
            lines.push(r"(allow system-socket)".to_string());
            lines.push(r#"(allow network-outbound (remote tcp "*:443") (remote udp "*:53") (literal "/private/var/run/mDNSResponder"))"#.to_string());
            lines.push(r#"(allow mach-lookup (global-name "com.apple.dnssd.service"))"#.to_string());
        }
    }
    lines.join("\n") + "\n"
}

/// The command that starts a program in its sandbox, in its folder, with an empty environment. Grants that do not
/// exist (any more) are left out. The network gate gets no grants.
pub fn command(kind: Kind, folder: &Path, program: &Path, grants: &[Grant]) -> Result<Command, String> {
    let folder = std::fs::canonicalize(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    let program = std::fs::canonicalize(program).map_err(|error| format!("{}: {error}", program.display()))?;
    if !available() {
        // No sandbox on this system (Linux, Windows): the plugin runs as a program of yours, like a protocol 1 plugin.
        // The app still checks what it sends to the plugin, its folder grants, and each web request of the gate.
        let mut command = Command::new(&program);
        command.current_dir(&folder).env("INSPOBOARD_PLUGIN_DIR", &folder);
        return Ok(command);
    }
    let mut command = Command::new(SANDBOX_EXEC);
    let grants: Vec<Grant> = if kind == Kind::Gate {
        Vec::new()
    } else {
        grants.iter().filter_map(|grant| std::fs::canonicalize(&grant.path).ok().map(|path| Grant { path: path.to_string_lossy().to_string(), write: grant.write })).collect()
    };
    command.arg("-p").arg(profile(kind, &folder, &program, &grants)).arg(&program);
    command.current_dir(&folder).env_clear().env("PATH", "/usr/bin:/bin").env("LANG", "en_US.UTF-8").env("INSPOBOARD_PLUGIN_DIR", &folder);
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles() {
        let plugin = profile(Kind::Plugin, Path::new("/p/a \"b\""), Path::new("/p/a \"b\"/run"), &[]);
        assert!(plugin.contains("(deny default)"));
        assert!(plugin.contains(r#"(subpath "/p/a \"b\"")"#));
        assert!(!plugin.contains("network"));
        let gate = profile(Kind::Gate, Path::new("/g"), Path::new("/g/run"), &[]);
        assert!(gate.contains("network-outbound"));
        assert!(gate.contains(r#"(allow file-write* (subpath "/g/downloads"))"#));
        assert_eq!(gate.matches("file-write").count(), 1);
        let granted = profile(Kind::Plugin, Path::new("/p"), Path::new("/p/run"), &[Grant { path: "/env".into(), write: false }, Grant { path: "/data".into(), write: true }]);
        assert!(granted.contains(r#"(allow process-exec (subpath "/env"))"#));
        assert!(granted.contains(r#"(allow file-write* (subpath "/data"))"#));
        assert!(!granted.contains(r#"(allow file-write* (subpath "/env"))"#));
        assert!(!granted.contains(r#"(allow process-exec (subpath "/data"))"#));
        assert!(!granted.contains("network"));
    }

    /// Runs the sandbox probe (plugins/sandbox-probe) in the sandbox: each try must be blocked. Needs a build of the
    /// probe (`cargo build --release` in plugins/sandbox-probe); without it, the test says so and passes.
    #[test]
    fn sandbox_probe_is_blocked() {
        use std::io::{BufRead, BufReader, Write};
        if !available() {
            return;
        }
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let built = repo.join("plugins/sandbox-probe/target/release/inspoboard-sandbox-probe");
        if !built.is_file() {
            eprintln!("No build of the sandbox probe: {}", built.display());
            return;
        }
        let folder = tempfile::tempdir().unwrap();
        let plugin = folder.path().join("probe");
        std::fs::create_dir(&plugin).unwrap();
        let program = plugin.join("inspoboard-sandbox-probe");
        std::fs::copy(&built, &program).unwrap();
        let mut child = command(Kind::Plugin, &plugin, &program, &[])
            .unwrap()
            .env("PROBE_HOME_HINT", std::env::var("HOME").unwrap_or_default())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let paths = format!("{}\n{}", repo.join("data").display(), repo.join("src-tauri/Cargo.toml").display());
        writeln!(stdin, "{}", serde_json::json!({ "id": 1, "method": "tool", "params": { "tool": "probe", "inputs": { "paths": paths } } })).unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let result = loop {
            let message: serde_json::Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
            if message["method"] == "fetch" {
                // No host here: each fetch is refused.
                writeln!(stdin, "{}", serde_json::json!({ "id": message["id"], "error": { "message": "refused" } })).unwrap();
                continue;
            }
            break message["result"].clone();
        };
        drop(stdin);
        let _ = child.wait();
        let bad: Vec<_> = result["results"].as_array().unwrap().iter().filter(|one| one["ok"] != true).map(|one| one["title"].clone()).collect();
        assert!(bad.is_empty(), "not blocked: {bad:?}");
        assert!(result["results"].as_array().unwrap().len() >= 11);
    }
}
