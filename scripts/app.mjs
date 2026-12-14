// `npm run app`: builds the app for this computer and opens it.
// - macOS: the .app bundle (src-tauri/target/release/bundle/macos/Inspoboard.app), opened with `open`.
// - Linux and Windows: the program without a bundle (src-tauri/target/release/inspoboard), started directly.
//   For a package to install, use `npm run release` (AppImage and deb; setup.exe and msi).

import { execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: "inherit", shell: windows });

if (process.platform === "darwin") {
  run("npx", ["tauri", "build", "--bundles", "app"]);
  run("open", [join(root, "src-tauri/target/release/bundle/macos/Inspoboard.app")]);
} else {
  run("npx", ["tauri", "build", "--no-bundle"]);
  const program = join(root, "src-tauri/target/release", windows ? "inspoboard.exe" : "inspoboard");
  spawn(program, [], { cwd: root, detached: true, stdio: "ignore" }).unref();
  console.log(`Started ${program}`);
}
