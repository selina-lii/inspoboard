// Writes the plugin store catalog, site/store/catalog.json (docs/PLUGIN-PROTOCOL-2.md section 9), from the plugin.json
// of each plugin in plugins/. The website (site/store.html) and the app (Plugins › Store) show the same file.
//
//   node scripts/store-catalog.mjs          Writes the catalog.
//   node scripts/store-catalog.mjs --check  Fails if the catalog is not up to date (the tests run it).
//
// The test plugins (`"test": true`) are not in the store. The plugins with `"store": false` (for example the spike
// sort helper: it needs NeuroPy on the computer) are in the store with `local: true`: no release package, you build
// them on your computer. Protocol 1 plugins have no `data` and `network` fields:
// PROTOCOL_1 below says what they can see and where they go online (manage/plugin-review.md).

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(root, "site", "store", "catalog.json");
const REPO = "https://github.com/selina-lii/inspoboard";

/** Protocol 1 plugins: what the app sends them, and where they go online (version 1 has no sandbox). */
const PROTOCOL_1 = {
  ask: { data: "vault", packsOnly: true, network: { hosts: ["huggingface.co"], why: "Downloads its two model packs once, when you click Download. Asking is offline." } },
  chinese: { data: "document" },
  compare: { data: "document" },
  math: { data: "document" },
  mathocr: { data: "document", packsOnly: true, network: { hosts: ["huggingface.co"], why: "Downloads its model pack once, when you click Download." } },
  translate: { data: "document", packsOnly: true, network: { hosts: ["huggingface.co"], why: "Downloads a language model pack once, when you click Download. Translation is offline." } },
  voice: { data: "document", network: { hosts: ["github.com", "speech.platform.bing.com"], why: "Downloads voice packs when you click Download; the online voices send the text that they read." } },
  web: { data: "input-only", network: { hosts: ["*"], why: "Fetches the web page at the address that you save." } },
};

export function catalog() {
  const plugins = readdirSync(join(root, "plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, "plugins", entry.name, "plugin.json")))
    .map((entry) => ({ name: entry.name, manifest: JSON.parse(readFileSync(join(root, "plugins", entry.name, "plugin.json"), "utf8")) }))
    .filter(({ manifest }) => manifest.test !== true)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    version: 1,
    repo: REPO,
    plugins: plugins.map(({ name, manifest }) => {
      const v1 = PROTOCOL_1[name] ?? {};
      return {
        id: manifest.id ?? name,
        title: manifest.title,
        version: manifest.version,
        protocol: manifest.protocol,
        summary: manifest.summary ?? manifest.description ?? "",
        description: manifest.description ?? manifest.summary ?? "",
        lab: manifest.lab === true,
        role: manifest.role ?? null,
        data: manifest.data ?? v1.data ?? "input-only",
        network: manifest.network ?? v1.network ?? null,
        // True: it goes online only to download its packs, when you click Download; the work itself is offline.
        packsOnly: v1.packsOnly === true,
        sandbox: manifest.protocol >= 2,
        capabilities: manifest.capabilities ?? [],
        homepage: manifest.homepage ?? `${REPO}/tree/main/plugins/${name}`,
        // The release files follow scripts/release.mjs: inspoboard-<plugin>-<version>-<os>-<arch>.zip.
        download: `${REPO}/releases`,
        // A plugin that the app builds (a Python script) runs on macOS and Linux.
        platforms: manifest.python !== undefined ? ["macos", "linux"] : manifest.protocol >= 2 ? ["macos"] : ["macos", "windows", "linux"],
        // True: no release package; build it on this computer (npm run plugins -- <id> --install <plugins folder>).
        local: manifest.store === false,
      };
    }),
  };
}

const text = `${JSON.stringify(catalog(), null, 2)}\n`;
if (process.argv.includes("--check")) {
  const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (current !== text) {
    console.error("site/store/catalog.json is not up to date: run node scripts/store-catalog.mjs");
    process.exit(1);
  }
  console.log("catalog OK");
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT}`);
}
