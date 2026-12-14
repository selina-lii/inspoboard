//! `plugin.json` and its rules (docs/PLUGINS.md, docs/PLUGIN-PROTOCOL-2.md section 3). No Tauri: the local plugin
//! site (tools/plugin-site) uses this file too.

pub const MANIFEST_FILE: &str = "plugin.json";

/// The newest protocol of this host. It speaks 1 and 2; a plugin with another version does not start.
pub const PROTOCOL: u64 = 2;

pub fn supported(protocol: u64) -> bool {
    protocol == 1 || protocol == 2
}

/// `plugin.json`. Unknown fields are ignored.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Manifest {
    pub protocol: u64,
    pub title: String,
    pub version: String,
    /// The program file name, in the plugin folder. On Windows, ".exe" is added if necessary.
    pub exec: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    /// A lab plugin: experimental. The app marks it as such.
    #[serde(default)]
    pub lab: bool,
    /// What the plugin does, who made it, and its web page (shown before an import and in the plugin list).
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    /// Protocol 2: a short line for lists and the store.
    #[serde(default)]
    pub summary: Option<String>,
    /// Protocol 2: what the plugin can get from the app: "input-only" (the default), "document", "vault", or
    /// "folders" (the folders that the user allows, section 7.6).
    #[serde(default)]
    pub data: Option<String>,
    /// Protocol 2: the hosts that the plugin can reach (through the host), and why.
    #[serde(default)]
    pub network: Option<Network>,
    /// Protocol 2: "netgate" for the network gate (plugins/netgate). Else none.
    #[serde(default)]
    pub role: Option<String>,
    /// Protocol 2 with `data: "folders"`: folders that the plugin needs to read (for example its Python). The user
    /// allows each one in the Plugins window; until then the sandbox blocks it.
    #[serde(default)]
    pub folders: Vec<FolderAsk>,
}

/// A folder that the user allows for a plugin (kept in the state file of the plugins folder). The sandbox lets the
/// plugin read it (and run programs in it), and write in it if `write`.
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq)]
pub struct Grant {
    pub path: String,
    #[serde(default)]
    pub write: bool,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub struct FolderAsk {
    pub path: String,
    #[serde(default)]
    pub why: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub struct Network {
    #[serde(default)]
    pub hosts: Vec<String>,
    #[serde(default)]
    pub why: Option<String>,
}

impl Manifest {
    /// What the plugin can get from the app.
    pub fn data(&self) -> &str {
        self.data.as_deref().unwrap_or("input-only")
    }

    /// The hosts that the plugin can reach. Empty: none.
    pub fn hosts(&self) -> &[String] {
        self.network.as_ref().map_or(&[], |network| network.hosts.as_slice())
    }

    pub fn is_gate(&self) -> bool {
        self.role.as_deref() == Some("netgate")
    }

    /// The rules of the ticket (docs/PLUGIN-PROTOCOL-2.md sections 3 and 7.1).
    pub fn check(&self) -> Result<(), String> {
        if !supported(self.protocol) {
            return Err(format!("The plugin uses protocol {}. This app uses protocol 1 or 2.", self.protocol));
        }
        if self.protocol == 1 {
            return Ok(());
        }
        if !matches!(self.data(), "input-only" | "document" | "vault" | "folders") {
            return Err(format!("\"data\" must be \"input-only\", \"document\", \"vault\", or \"folders\", not \"{}\".", self.data()));
        }
        if !self.folders.is_empty() && self.data() != "folders" {
            return Err("Only a plugin with \"data\": \"folders\" can ask for folders.".to_string());
        }
        if self.folders.iter().any(|ask| !std::path::Path::new(&ask.path).is_absolute()) {
            return Err("Each path in \"folders\" must be a full path.".to_string());
        }
        if let Some(role) = &self.role
            && role != "netgate"
        {
            return Err(format!("Unknown role \"{role}\"."));
        }
        if self.network.is_some() {
            if self.data() != "input-only" {
                return Err("A plugin that goes online can get only what the user types into it (\"data\": \"input-only\").".to_string());
            }
            if self.is_gate() {
                return Err("The network gate has no \"network\" list.".to_string());
            }
            if self.hosts().is_empty() || self.hosts().iter().any(|host| host.is_empty() || host.contains(['/', ':', '@', ' '])) {
                return Err("\"network.hosts\" must be a list of host names (for example \"en.wiktionary.org\").".to_string());
            }
        }
        Ok(())
    }
}

