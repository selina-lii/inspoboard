// Builds the network gate plugin (plugins/netgate) into src-tauri/bundled-plugins/netgate, so that the app has it
// inside (src-tauri/src/plugin_store.rs: "Set up the store"). Tauri runs this before each app build (tauri.conf.json,
// beforeBuildCommand). A universal Mac app build (TAURI_ENV_TARGET_TRIPLE universal-apple-darwin) gets a universal
// gate.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const universal = (process.env.TAURI_ENV_TARGET_TRIPLE ?? "").startsWith("universal");
const args = ["scripts/plugins.mjs", "netgate", "--out", join(root, "src-tauri", "bundled-plugins"), ...(universal ? ["--universal"] : [])];
execFileSync(process.execPath, args, { cwd: root, stdio: "inherit" });

// The plugins that the app builds on the computer of the user (`"store": false` with `python`: the spike sort helper):
// their source goes into src-tauri/bundled-plugins/<name>-source (src-tauri/src/plugin_store.rs: store_install_local).
for (const name of readdirSync(join(root, "plugins"))) {
  const folder = join(root, "plugins", name);
  if (!existsSync(join(folder, "plugin.json")) || !existsSync(join(folder, "main.py"))) continue;
  const manifest = JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8"));
  if (manifest.python === undefined) continue;
  const out = join(root, "src-tauri", "bundled-plugins", `${name}-source`);
  rmSync(out, { recursive: true, force: true });
  for (const file of ["main.py", "plugin.json", "README.md"]) if (existsSync(join(folder, file))) cpSync(join(folder, file), join(out, file));
  console.log(`bundled the source of ${name}`);
}
