// Builds a release for this computer: the app, and the plugins you choose, as download files in release/<version>/.
// Each run adds its files to release/<version>/manifest.json (file, system, processor, app or plugin, size, SHA-256):
// a download page can list the files from it. Runs on other systems (for example GitHub Actions: Windows) add
// their files to their own manifest; join them with the same file names.
//
//   npm run release                              The app and all plugins, for this computer.
//   npm run release -- --universal               macOS: the app and plugins for Apple silicon and Intel Macs.
//   npm run release -- --plugins voice,web       Only these plugins ("all", or "none").
//
// The file names: Inspoboard-<version>-<system>-<processor>.<type>, inspoboard-<plugin>-<version>-<system>-<processor>.zip
// Systems: macos (dmg, and app.zip), windows (setup.exe, msi), linux (AppImage, deb).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const run = (command, args, env = {}) => {
  console.log(`> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: root, stdio: "inherit", shell: windows, env: { ...process.env, ...env } });
};

const args = process.argv.slice(2);
const universal = args.includes("--universal");
const pluginsAt = args.indexOf("--plugins");
const pluginNames = pluginsAt === -1 ? ["all"] : (args[pluginsAt + 1] ?? "").split(",").filter(Boolean);
if (universal && process.platform !== "darwin") throw new Error("--universal is for macOS only.");

// One version everywhere.
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const tauriVersion = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const cargoVersion = /^version = "(.+)"/m.exec(readFileSync(join(root, "src-tauri/Cargo.toml"), "utf8"))?.[1];
if (tauriVersion !== version || cargoVersion !== version) throw new Error(`The versions differ: package.json ${version}, tauri.conf.json ${tauriVersion}, Cargo.toml ${cargoVersion}.`);

if (universal) {
  // In src-tauri: its rust-toolchain.toml pins the Rust version, and the targets belong to that version.
  const installed = execFileSync("rustup", ["target", "list", "--installed"], { cwd: join(root, "src-tauri"), encoding: "utf8" });
  if (!installed.includes("x86_64-apple-darwin") || !installed.includes("aarch64-apple-darwin")) throw new Error("A universal build needs both Mac targets (run it in src-tauri): rustup target add aarch64-apple-darwin x86_64-apple-darwin");
}

const system = { darwin: "macos", win32: "windows", linux: "linux" }[process.platform];
if (system === undefined) throw new Error(`No release for ${process.platform}.`);
const processor = universal ? "universal" : { arm64: "arm64", x64: "x64" }[process.arch] ?? process.arch;
const platform = `${system}-${processor}`;
const out = join(root, "release", version);
mkdirSync(out, { recursive: true });

// 1. The app.
const bundles = { macos: "app,dmg", windows: "nsis,msi", linux: "appimage,deb" }[system];
// CI=true: Tauri skips the Finder script that arranges the DMG window (it needs Finder automation permission, which a
// terminal or GitHub Actions may not have). The DMG still has the app and the Applications link.
run("npx", ["tauri", "build", "--bundles", bundles, ...(universal ? ["--target", "universal-apple-darwin"] : [])], { CI: "true", ...(universal ? { PDFIUM_TARGET: "universal" } : {}) });
const bundleFolder = join(root, "src-tauri/target", universal ? "universal-apple-darwin" : "", "release/bundle");
const made = [];
const take = (from, name) => {
  copyFileSync(from, join(out, name));
  made.push({ file: name, kind: "app" });
};
const filesIn = (folder, ending) => (existsSync(folder) ? readdirSync(folder).filter((file) => file.endsWith(ending)).map((file) => join(folder, file)) : []);
if (system === "macos") {
  const zip = join(out, `Inspoboard-${version}-${platform}.app.zip`);
  rmSync(zip, { force: true });
  run("ditto", ["-c", "-k", "--keepParent", join(bundleFolder, "macos/Inspoboard.app"), zip]);
  made.push({ file: `Inspoboard-${version}-${platform}.app.zip`, kind: "app" });
  for (const dmg of filesIn(join(bundleFolder, "dmg"), ".dmg")) take(dmg, `Inspoboard-${version}-${platform}.dmg`);
} else if (system === "windows") {
  for (const setup of filesIn(join(bundleFolder, "nsis"), ".exe")) take(setup, `Inspoboard-${version}-${platform}-setup.exe`);
  for (const msi of filesIn(join(bundleFolder, "msi"), ".msi")) take(msi, `Inspoboard-${version}-${platform}.msi`);
} else {
  for (const image of filesIn(join(bundleFolder, "appimage"), ".AppImage")) take(image, `Inspoboard-${version}-${platform}.AppImage`);
  for (const deb of filesIn(join(bundleFolder, "deb"), ".deb")) take(deb, `Inspoboard-${version}-${platform}.deb`);
}

// 2. The plugins: one zip each, with the plugin folder in it (unzip it into the plugins folder).
const notBuilt = [];
if (!pluginNames.includes("none")) {
  const folders = join(root, "release", "plugins", platform);
  rmSync(folders, { recursive: true, force: true });
  try {
    run("node", [join("scripts", "plugins.mjs"), ...pluginNames, "--out", folders, ...(universal ? ["--universal"] : [])]);
  } catch {
    // plugins.mjs names the plugins that did not build. The others are ready.
    notBuilt.push("see the plugin log above");
  }
  for (const name of existsSync(folders) ? readdirSync(folders) : []) {
    const pluginVersion = JSON.parse(readFileSync(join(folders, name, "plugin.json"), "utf8")).version;
    const file = `inspoboard-${name}-${pluginVersion}-${platform}.zip`;
    rmSync(join(out, file), { force: true });
    if (system === "linux") execFileSync("zip", ["-r", "-q", join(out, file), name], { cwd: folders });
    else execFileSync("tar", ["-a", "-c", "-f", join(out, file), name], { cwd: folders, shell: windows });
    const manifest = JSON.parse(readFileSync(join(folders, name, "plugin.json"), "utf8"));
    made.push({ file, kind: "plugin", plugin: name, title: manifest.title, lab: manifest.lab === true, pluginVersion });
  }
}

// 3. The manifest: the files of this run replace the entries with the same names.
const manifestFile = join(out, "manifest.json");
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : { version, files: [] };
const entries = made.map((entry) => {
  const bytes = readFileSync(join(out, entry.file));
  return { ...entry, os: system, arch: processor, size: statSync(join(out, entry.file)).size, sha256: createHash("sha256").update(bytes).digest("hex") };
});
const names = new Set(entries.map((entry) => entry.file));
manifest.files = [...manifest.files.filter((entry) => !names.has(entry.file)), ...entries].sort((a, b) => a.file.localeCompare(b.file));
writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`\nRelease ${version} (${platform}) in ${out}:`);
for (const entry of entries) console.log(`  ${entry.file}  ${(entry.size / 1048576).toFixed(1)} MB`);
if (notBuilt.length > 0) console.log("Some plugins did not build: see the log above.");
