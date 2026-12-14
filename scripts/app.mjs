// `npm run app`: builds the app for this computer and opens it.
// - macOS: the .app bundle (src-tauri/target/release/bundle/macos/Inspoboard.app), opened with `open`.
// - Linux and Windows: the program without a bundle (src-tauri/target/release/inspoboard), started directly.
//   Linux systems that cannot build it (for example RHEL 8: no webkit2gtk 4.1) use the Flatpak (npm run flatpak).
//   For a package to install, use `npm run release` (AppImage and deb; setup.exe and msi).

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
// The build needs Rust (cargo). rustup puts it in ~/.cargo/bin; a new terminal has it on PATH, an old one may not.
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin) && !(process.env.PATH ?? "").split(delimiter).includes(cargoBin)) process.env.PATH = `${cargoBin}${delimiter}${process.env.PATH ?? ""}`;
try {
  execFileSync("cargo", ["--version"], { stdio: "ignore", shell: windows });
} catch {
  console.error(
    [
      "The app build needs Rust (cargo), and this computer has none.",
      "Install it: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   (Windows: https://rustup.rs)",
      process.platform === "linux" ? "Linux also needs the system libraries of Tauri (README, Install and launch), or use the Flatpak." : "",
      "Then open a new terminal and run npm run app again.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  process.exit(1);
}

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
