// The app in a web browser, for the README screenshots (shoot.mjs). The backend keeps the files in memory (the test
// backend): nothing is written to disk.
// - No query: the sample vault (sample.ts).
// - `?vault=demo-dogs` or `?vault=demo-story`: a demo vault of data/ (scripts/demos/make.ts), read as it is.
// - `?vault=none`: no vault: the app starts with "Open vault…" and "New vault…".
// - `&plugins=ask`: a stand-in "Ask the vault" plugin (fakeAskHost), for browser checks of its panel.
// - `&plugins=tools`: a stand-in protocol 2 plugin with one online tool (fakeToolHost), for the tool panels.

import { createRoot } from "react-dom/client";
import type { VaultFiles } from "../../src/core/format";
import type { PluginHost } from "../../src/io/backend";
import { App } from "../../src/ui/app/App";
import { FakeBackend } from "../../tests/fakeBackend";
import { itemsVault, sampleVault } from "./sample";
import "../../src/ui/theme/theme.css";
import "../../src/ui/app/layout.css";

const texts = import.meta.glob<string>("../../data/demo-*/**/*.{md,jsonl,json}", { query: "?raw", import: "default" });
const images = import.meta.glob<string>("../../data/demo-*/images/*", { query: "?url", import: "default" });

async function demoVault(name: string): Promise<{ files: VaultFiles; images: Map<string, ArrayBuffer> }> {
  const prefix = `../../data/${name}/`;
  const files: VaultFiles = new Map();
  for (const [path, load] of Object.entries(texts)) if (path.startsWith(prefix) && !path.endsWith("DEMO.md")) files.set(path.slice(prefix.length), await load());
  const bytes = new Map<string, ArrayBuffer>();
  for (const [path, load] of Object.entries(images)) if (path.startsWith(prefix)) bytes.set(path.slice(prefix.length), await (await fetch(await load())).arrayBuffer());
  return { files, images: bytes };
}

/** `?vault=items`: one card of each kind (sample.ts), with a picture from the demo photos. */
async function items(): Promise<{ files: VaultFiles; images: Map<string, ArrayBuffer> }> {
  const file = "star-05.jpg";
  const url = (await import(`../demos/dogs/${file}?url`)).default as string;
  return { files: itemsVault(file), images: new Map([[`images/${file}`, await (await fetch(url)).arrayBuffer()]]) };
}

const name = new URLSearchParams(location.search).get("vault");
const vault = name === null ? { files: sampleVault(), images: new Map<string, ArrayBuffer>() } : name === "none" ? { files: new Map() as VaultFiles, images: new Map<string, ArrayBuffer>() } : name === "items" ? await items() : await demoVault(name);
const backend = new FakeBackend(vault.files);
backend.images = vault.images;
backend.startupVault = async () => (name === "none" ? null : `/${name ?? "sample-vault"}`);
// For browser checks (a test can give the next file dialog an answer, or add files).
(window as { __backend?: FakeBackend }).__backend = backend;
createRoot(document.getElementById("root")!).render(<App backend={backend} plugins={{ ask: fakeAskHost, tools: fakeToolHost }[new URLSearchParams(location.search).get("plugins") ?? ""]?.()} />);

/** `?plugins=tools`: a protocol 2 plugin with an online tool (canned results, a request log). */
function fakeToolHost(): PluginHost {
  const log: { time: number; method: string; url: string; host: string; sent: string; status: number | null; received: number; error: string | null }[] = [];
  return {
    folder: async () => "/fake-plugins",
    setFolder: async () => undefined,
    list: async () => [
      { name: "name-check", title: "Name check", version: "0.1.0", capabilities: [], lab: true, problem: null, protocol: 2, data: "input-only", network: { hosts: ["en.wiktionary.org", "api.urbandictionary.com"], why: "Looks up the word." }, summary: "What a word means in the languages of the world." },
    ],
    call: async (_name, method, params) => {
      if (method === "info")
        return {
          title: "Name check",
          tools: [{ id: "check", title: "Check a name", output: "results", places: ["panel", "site"], inputs: [{ key: "word", kind: "text", label: "Word or name", placeholder: "Type a word in Latin letters", maxLength: 200, required: true }, { key: "depth", kind: "choice", label: "Search", choices: [{ value: "exact", label: "Exact" }, { value: "smart", label: "Also near spellings and slang" }], default: "smart" }] }],
        };
      if (method !== "tool") return null;
      const word = String((params as { inputs: { word: string } }).inputs.word);
      log.push({ time: Date.now(), method: "GET", url: `https://en.wiktionary.org/w/api.php?titles=${word}`, host: "en.wiktionary.org", sent: `GET https://en.wiktionary.org/w/api.php?titles=${word}\napi-user-agent: Inspoboard-name-check/0.1`, status: 200, received: 5200, error: null });
      await new Promise((resolve) => setTimeout(resolve, 400));
      return {
        summary: `Careful in: French (${word}). Found in 15 languages.`,
        results: [
          { title: word, subtitle: "French · exact", body: "1. shit!, crap!\n2. break a leg!", score: 1, tags: ["French", "exact", "vulgar"], badges: [{ text: "Can offend", tone: "warning" }], link: "https://en.wiktionary.org/wiki/merde#French" },
          { title: word, subtitle: "English · exact", body: "1. shit.", score: 0.92, tags: ["English", "exact"], badges: [] },
          { title: "merda", subtitle: "Portuguese · near spelling", body: "1. shit; faeces", score: 0.64, tags: ["Portuguese", "near spelling"], badges: [] },
        ],
      };
    },
    onProgress: async () => () => undefined,
    chooseSaveFile: async () => null,
    requestLog: async () => [...log],
  };
}

/**
 * `?plugins=ask`: a stand-in "Ask the vault" plugin, for browser checks of its panel. Its vectors count words (64
 * values, unit length); its answer cites passage 1, and comes in parts (progress notes), as the real plugin's does.
 */
function fakeAskHost(): PluginHost {
  const listeners = new Set<(plugin: string, params: unknown) => void>();
  const dims = 64;
  const vector = (text: string): string => {
    const values = new Float32Array(dims);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      let hash = 7;
      for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
      values[hash % dims] += 1;
    }
    const length = Math.hypot(...values) || 1;
    const bytes = new Uint8Array(dims * 4);
    const view = new DataView(bytes.buffer);
    values.forEach((value, at) => view.setFloat32(at * 4, value / length, true));
    return btoa(String.fromCharCode(...bytes));
  };
  return {
    folder: async () => "/fake-plugins",
    setFolder: async () => undefined,
    list: async () => [{ name: "ask", title: "Ask the vault", version: "0.0.0", capabilities: ["ask-vault"], lab: true, problem: null }],
    call: async (_name, method, params) => {
      const record = params as { texts?: string[]; passages?: { n: number; title: string }[] };
      if (method === "info") return { title: "Ask the vault", options: [] };
      if (method === "embed") return { dims, vectors: (record.texts ?? []).map(vector) };
      if (method === "answer") {
        const first = record.passages?.[0];
        const text = first === undefined ? "The passages do not say." : `The best passage is in “${first.title}” [1]. More may be in the others [2].`;
        for (let end = 10; end < text.length; end += 12) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          listeners.forEach((listener) => listener("ask", { done: 0, total: 1, label: "", partial: { index: 0, text: text.slice(0, end) } }));
        }
        return { text };
      }
      return null;
    },
    onProgress: async (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    chooseSaveFile: async () => null,
  };
}
