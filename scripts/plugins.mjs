// Builds the plugins that you choose, and puts each one in a folder that is ready to copy into a plugins folder
// (docs/PLUGINS.md). Plugins are separate programs: the app build never includes them.
//
//   npm run plugins                          Shows the list and asks which ones (Enter: all but the test plugins).
//   npm run plugins -- voice translate       Only these (or "all").
//   npm run plugins -- web --dev             Also installs them into data/plugins (the development app).
//   npm run plugins -- all --install <dir>   Also installs them into a plugins folder (the one in Settings).
//   npm run plugins -- all --universal       macOS: programs for Apple silicon and Intel in one file.
//   npm run plugins -- all --out <dir>       The ready folders go here (default: release/plugins).
//
// An install replaces only the files of that plugin: its downloaded packs (models, voices) stay.

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const exe = (name) => (windows ? `${name}.exe` : name);

/** Each plugin: its folder in plugins/, its title, and how to build it (the files that the plugin folder needs). */
function catalog() {
  return readdirSync(join(root, "plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, "plugins", entry.name, "plugin.json")))
    .map((entry) => {
      const folder = join(root, "plugins", entry.name);
      const manifest = JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8"));
      const kind = existsSync(join(folder, "Cargo.toml")) ? "rust" : manifest.python !== undefined ? "python" : "node";
      return { name: entry.name, folder, title: manifest.title, exec: manifest.exec, lab: manifest.lab === true, test: manifest.test === true, kind };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function run(command, args, cwd = root) {
  console.log(`> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit", shell: windows });
}

const MAC_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

/** A Rust program: one build, or (universal) one build for each Mac processor, joined with lipo. */
function rustProgram(folder, crateFolder, name, universal) {
  const manifest = join(crateFolder, "Cargo.toml");
  if (!universal) {
    run("cargo", ["build", "--release", "--manifest-path", manifest]);
    return join(crateFolder, "target", "release", exe(name));
  }
  for (const target of MAC_TARGETS) run("cargo", ["build", "--release", "--target", target, "--manifest-path", manifest]);
  const joined = join(folder, "target", "universal", name);
  mkdirSync(dirname(joined), { recursive: true });
  run("lipo", ["-create", "-output", joined, ...MAC_TARGETS.map((target) => join(crateFolder, "target", target, "release", name))]);
  return joined;
}

/**
 * A Python plugin (plugins/spikesort-helper): `main.py` runs with a Python of this computer. The build writes the
 * program `run` (main.py with that Python in its first line) and puts the folders that it must read (the Python
 * environment, and the folder of each package in `python.packages`) into `folders` of plugin.json. The user allows
 * them in the Plugins window (the sandbox blocks them until then). The Python: the variable `python.env`, else
 * `python.default`.
 */
function pythonPlugin(plugin) {
  const manifest = JSON.parse(readFileSync(join(plugin.folder, "plugin.json"), "utf8"));
  const { python: settings, ...rest } = manifest;
  // The Python of the environment: the variable, else the first default place that has one (macOS and Linux).
  const home = (path) => path.replace(/^~(?=\/)/, homedir());
  const places = process.env[settings.env] ? [process.env[settings.env]] : [settings.default].flat();
  const python = places.map(home).find((path) => existsSync(path));
  if (python === undefined) {
    console.warn(`${plugin.name}: SKIPPED. No Python at ${places.join(", ")}.\n  Set ${settings.env} to the Python of the NeuroPy environment, for example:\n  ${settings.env}=$HOME/miniforge3/envs/NeuroPy2/bin/python npm run plugins -- ${plugin.name} --install <plugins folder>`);
    return null;
  }
  const script = [
    "import importlib, json, pathlib, sys",
    `folders = {sys.prefix: "The Python environment (its programs and packages)"}`,
    `for name in ${JSON.stringify(settings.packages ?? [])}:`,
    "    root = str(pathlib.Path(importlib.import_module(name).__file__).resolve().parent)",
    "    if not root.startswith(sys.prefix): folders[root] = f'The code of {name}'",
    "print(json.dumps([{'path': str(pathlib.Path(p).resolve()), 'why': w} for p, w in folders.items()]))",
  ].join("\n");
  const folders = JSON.parse(execFileSync(python, ["-c", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").pop());
  const stage = join(root, "release", "build", plugin.name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, "run"), `#!${python}\n${readFileSync(join(plugin.folder, "main.py"), "utf8")}`);
  chmodSync(join(stage, "run"), 0o755);
  writeFileSync(join(stage, "plugin.json"), `${JSON.stringify({ ...rest, folders }, null, 2)}\n`);
  console.log(`Python: ${python}\nFolders to allow: ${folders.map((one) => one.path).join(", ")}`);
  return [join(stage, "run"), join(stage, "plugin.json"), join(plugin.folder, "README.md")];
}

/** Builds a plugin. Returns the files of its plugin folder, or null if it has no build of this kind. */
function build(plugin, universal) {
  if (plugin.kind === "python") return pythonPlugin(plugin);
  if (plugin.kind === "rust") return [rustProgram(plugin.folder, plugin.folder, plugin.exec, universal), join(plugin.folder, "plugin.json")];
  // The math plugin: one program made from Node, and a Rust helper (plugins/math/README.md).
  // A Node program is made for one processor: build it on each kind of Mac (without --universal).
  if (universal) return null;
  if (!existsSync(join(plugin.folder, "node_modules"))) run("npm", ["install"], plugin.folder);
  run("npm", ["run", "build"], plugin.folder);
  const dist = join(plugin.folder, "dist");
  return [...readdirSync(dist).map((file) => join(dist, file)), join(plugin.folder, "plugin.json")];
}

/** Copies the files into `<target>/<name>/`. The old programs go first (macOS keeps a signature cache by path). */
function place(files, target, name) {
  const folder = join(target, name);
  mkdirSync(folder, { recursive: true });
  for (const file of files) {
    const to = join(folder, file.split(/[\\/]/).pop());
    rmSync(to, { recursive: true, force: true });
    cpSync(file, to, { recursive: true });
  }
  return folder;
}

async function choose(plugins, names) {
  if (names.length > 0) {
    // "all": not the test plugins (for example the sandbox probe); name them to build them.
    if (names.includes("all")) return plugins.filter((plugin) => !plugin.test || names.includes(plugin.name));
    const unknown = names.filter((name) => !plugins.some((plugin) => plugin.name === name));
    if (unknown.length > 0) throw new Error(`Unknown plugin: ${unknown.join(", ")}. The plugins: ${plugins.map((plugin) => plugin.name).join(", ")}.`);
    return plugins.filter((plugin) => names.includes(plugin.name));
  }
  plugins.forEach((plugin, index) => console.log(`${String(index + 1).padStart(2)}. ${plugin.name.padEnd(10)} ${plugin.title}${plugin.lab ? " (lab)" : ""}`));
  if (!process.stdin.isTTY) return plugins.filter((plugin) => !plugin.test);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question("Which plugins? Numbers or names, with spaces or commas (Enter: all): ")).trim();
  prompt.close();
  if (answer === "") return plugins.filter((plugin) => !plugin.test);
  return choose(
    plugins,
    answer.split(/[\s,]+/).map((word) => plugins[Number(word) - 1]?.name ?? word),
  );
}

const args = process.argv.slice(2);
const option = (flag) => {
  const at = args.indexOf(flag);
  if (at === -1) return null;
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a folder.`);
  args.splice(at, 2);
  return resolve(value);
};
const flag = (name) => {
  const at = args.indexOf(name);
  if (at !== -1) args.splice(at, 1);
  return at !== -1;
};
const out = option("--out") ?? join(root, "release", "plugins");
const install = option("--install") ?? (flag("--dev") ? join(root, "data", "plugins") : null);
const universal = flag("--universal");
if (universal && process.platform !== "darwin") throw new Error("--universal is for macOS only.");

const chosen = await choose(catalog(), args).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
const failed = [];
const skipped = [];
for (const plugin of chosen) {
  console.log(`\n== ${plugin.name}: ${plugin.title}`);
  try {
    const files = build(plugin, universal);
    if (files === null) {
      if (plugin.kind === "node") console.warn(`${plugin.name}: no universal build (a Node program is made for one processor). Skipped.`);
      skipped.push(plugin.name);
      continue;
    }
    console.log(`ready: ${place(files, out, plugin.name)}`);
    if (install !== null) console.log(`installed: ${place(files, install, plugin.name)}`);
  } catch (error) {
    console.error(`${plugin.name} did not build: ${error.message}`);
    failed.push(plugin.name);
  }
}
console.log(`\nDone: ${chosen.length - failed.length - skipped.length} of ${chosen.length}.${failed.length > 0 ? ` Not built: ${failed.join(", ")}.` : ""}${skipped.length > 0 ? ` Skipped: ${skipped.join(", ")}.` : ""}`);
if (install !== null) console.log("In the app: Settings → Plugins → \"Read the plugins folder again\".");
process.exit(failed.length > 0 ? 1 : 0);
