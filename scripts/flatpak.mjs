// `npm run flatpak` (Linux): a Flatpak of the app, for Linux systems that cannot build or run it directly (for
// example RHEL 8: no webkit2gtk 4.1). Needs a newer Linux with flatpak and flatpak-builder (the release workflow
// uses Ubuntu 22.04). Output: release/<version>/Inspoboard-<version>-linux-x64.flatpak.
//
// Install it on the other computer (once: the Flathub remote, for the GNOME runtime):
//   flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
//   flatpak install --user Inspoboard-<version>-linux-x64.flatpak
//   flatpak run app.inspoboard.desktop        (or: Inspoboard in the app menu)

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, cwd = root) => {
  console.log(`> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
};
if (process.platform !== "linux") throw new Error("A Flatpak is made on Linux (or in the release workflow).");
for (const tool of ["flatpak", "flatpak-builder"]) {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
  } catch {
    throw new Error(`${tool} is missing. Ubuntu/Debian: sudo apt install flatpak flatpak-builder`);
  }
}

const version = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const app = "app.inspoboard.desktop";
const here = join(root, "packaging/flatpak");

// 1. The app as a .deb (the Flatpak takes its program, resources, desktop file, and icons).
run("npx", ["tauri", "build", "--bundles", "deb"]);
const debs = join(root, "src-tauri/target/release/bundle/deb");
const deb = readdirSync(debs).find((name) => name.endsWith(".deb"));
if (deb === undefined) throw new Error(`No .deb in ${debs}.`);
copyFileSync(join(debs, deb), join(here, "inspoboard.deb"));

// 2. The Flatpak, and one file to copy to the other computer.
const build = join(root, "release/build/flatpak");
run("flatpak", ["remote-add", "--user", "--if-not-exists", "flathub", "https://dl.flathub.org/repo/flathub.flatpakrepo"]);
run("flatpak-builder", ["--user", "--install-deps-from=flathub", "--force-clean", `--repo=${join(build, "repo")}`, join(build, "app"), join(here, `${app}.yml`)]);
const out = join(root, "release", version);
mkdirSync(out, { recursive: true });
const file = join(out, `Inspoboard-${version}-linux-x64.flatpak`);
run("flatpak", ["build-bundle", join(build, "repo"), file, app]);
console.log(`\nReady: ${file}${existsSync(file) ? "" : " (missing?)"}`);
