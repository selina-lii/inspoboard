//! Folder grants of protocol 2 plugins with `data: "folders"` (docs/PLUGIN-PROTOCOL-2.md section 7.6).
//!
//! - The user allows each folder: with the folder dialog of a tool input (kind `folder`), or with "Allow" for a folder
//!   that the plugin asks for in its manifest (read only). The grants are in the state file of the plugins folder.
//! - The sandbox (plugin_sandbox.rs) gives the plugin these folders and nothing else.
//! - The host refuses a grant that overlaps the folders of the app (its data, its plugins) or a vault that is open:
//!   a plugin never reads or writes the records of the app. It refuses also "/" and the home folder itself.
//! - At each call, each `folder` input must be in a grant (a write grant if the input writes), and no write grant can
//!   overlap an open vault (a vault can open after the grant).
//! - A plugin with `network` cannot have `data: "folders"` (plugin_manifest.rs): folders never go online.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::plugin_manifest::Grant;

/// True if one path is the other or is inside it.
pub fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

/// Why a folder cannot be a grant, or None. `path` must be canonical. `blocked`: the folders of the app and the open
/// vaults (canonical, or as they are if they do not exist).
pub fn refused(path: &Path, blocked: &[PathBuf], home: Option<&Path>) -> Option<String> {
    if path.parent().is_none() || home.is_some_and(|home| home.starts_with(path)) {
        return Some(format!("{} is too large: choose a folder inside it.", path.display()));
    }
    blocked
        .iter()
        .find(|other| overlaps(path, other))
        .map(|other| format!("{} overlaps {}, a folder of the app or an open vault. Plugins never get the records of the app.", path.display(), other.display()))
}

/// The grant that holds a path, or None.
fn grant_of<'a>(path: &Path, grants: &'a [Grant]) -> Option<&'a Grant> {
    grants.iter().filter(|grant| path.starts_with(&grant.path)).max_by_key(|grant| grant.write)
}

/// Checks the `folder` inputs of a tool call against the grants, and the write grants against the open vaults.
/// `tools`: the tools from `info`.
pub fn check_call(method: &str, params: &Value, tools: &Value, grants: &[Grant], blocked: &[PathBuf]) -> Result<(), String> {
    for grant in grants.iter().filter(|grant| grant.write) {
        if let Some(other) = blocked.iter().find(|other| overlaps(Path::new(&grant.path), other)) {
            return Err(format!("The plugin can write in {}, and that overlaps {} (an open vault or a folder of the app). Remove the folder in the Plugins window.", grant.path, other.display()));
        }
    }
    if method != "tool" {
        return Ok(());
    }
    let id = params.get("tool").and_then(Value::as_str).unwrap_or("");
    let Some(tool) = tools.as_array().and_then(|tools| tools.iter().find(|tool| tool.get("id").and_then(Value::as_str) == Some(id))) else {
        return Err(format!("The plugin has no tool \"{id}\"."));
    };
    let inputs = params.get("inputs");
    for input in tool.get("inputs").and_then(Value::as_array).into_iter().flatten() {
        if input.get("kind").and_then(Value::as_str) != Some("folder") {
            continue;
        }
        let key = input.get("key").and_then(Value::as_str).unwrap_or("");
        let Some(text) = inputs.and_then(|inputs| inputs.get(key)).and_then(Value::as_str).filter(|text| !text.is_empty()) else {
            continue;
        };
        let path = std::fs::canonicalize(text).map_err(|error| format!("{text}: {error}"))?;
        let write = input.get("write").and_then(Value::as_bool).unwrap_or(false);
        match grant_of(&path, grants) {
            Some(grant) if grant.write || !write => {}
            Some(_) => return Err(format!("The plugin can read {text}, but not write in it. Choose the folder again.")),
            None => return Err(format!("{text} is not a folder that you allowed for this plugin. Choose it with \"Choose…\".")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn grant(path: &str, write: bool) -> Grant {
        Grant { path: path.to_string(), write }
    }

    #[test]
    fn refuses_the_app_folders_and_too_large_folders() {
        let blocked = [PathBuf::from("/Users/a/Library/App"), PathBuf::from("/Users/a/Vault")];
        let home = Some(Path::new("/Users/a"));
        assert!(refused(Path::new("/"), &blocked, home).is_some());
        assert!(refused(Path::new("/Users"), &blocked, home).is_some());
        assert!(refused(Path::new("/Users/a"), &blocked, home).is_some());
        assert!(refused(Path::new("/Users/a/Vault/items"), &blocked, home).is_some());
        assert!(refused(Path::new("/Users/a/Library"), &blocked, home).is_some());
        assert!(refused(Path::new("/Users/a/Data"), &blocked, home).is_none());
    }

    #[test]
    fn checks_folder_inputs() {
        let folder = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(folder.path()).unwrap();
        let data = root.join("data");
        let other = root.join("other");
        std::fs::create_dir_all(data.join("session")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let tools = json!([{ "id": "join", "inputs": [{ "key": "node", "kind": "folder", "write": true }, { "key": "note", "kind": "text" }] }]);
        let call = |path: &Path| json!({ "tool": "join", "inputs": { "node": path.to_string_lossy(), "note": "/etc" } });
        let read = [grant(&data.to_string_lossy(), false)];
        let write = [grant(&data.to_string_lossy(), true)];
        assert!(check_call("tool", &call(&data.join("session")), &tools, &write, &[]).is_ok());
        assert!(check_call("tool", &call(&data.join("session")), &tools, &read, &[]).unwrap_err().contains("not write"));
        assert!(check_call("tool", &call(&other), &tools, &write, &[]).unwrap_err().contains("not a folder that you allowed"));
        assert!(check_call("tool", &call(&data.join("session/../../other")), &tools, &write, &[]).is_err());
        // A vault that opened in a write grant: each call is refused.
        assert!(check_call("info", &json!({}), &tools, &write, &[data.join("session")]).is_err());
        assert!(check_call("tool", &json!({ "tool": "nope" }), &tools, &write, &[]).is_err());
    }
}
