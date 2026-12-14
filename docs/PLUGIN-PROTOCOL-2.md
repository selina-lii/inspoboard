# Plugin protocol, version 2 (design)

Status: approved 2026-12-10. Built 2026-12-10: steps 1–6 of section 11 (see "Built" there). Version 1 (docs/PLUGINS.md) stays valid: the host speaks both. 
## 1. Goals

1. **Plug and play.** A new plugin needs no app code. Today each capability (`transform-text`, `speak-text`, `ask-vault`, …) has its own app code: a new kind of plugin means a new app build. In version 2, a plugin describes its tools (inputs, outputs, where they show), and the host draws them.
2. **Two looks, one plugin.** The same plugin program runs in the app (a floating panel with the look of the link bench) and on a local website (a page in the style of a Q&A site: a question box, the results as answers). No change to the plugin.
3. **Many kinds of input.** Text that you paste or type, a file that you drop (PDF, HTML, text, image), a web address, and in the app the selection or the open document. The host turns each into what the plugin asks for.
4. **Isolation that the host enforces.** A plugin that goes online gets only the text that the user typed into its own box. The host makes this true; the plugin cannot change it. See section 7.
5. **A store.** One catalog file describes the plugins. The website and the app show the same catalog.

## 2. What stays from version 1

- A plugin is a separate program in its own folder, with `plugin.json`. The user imports it from disk. The app never downloads a plugin (SPEC P6).
- Messages: one JSON line each, requests on stdin, replies and notes on stdout, logs on stderr. `info` and `cancel` are required. Progress notes and `partial` notes are the same.
- The version 1 capabilities stay. A version 2 plugin can have them too (for example, Translate keeps `transform-text` for the board, and adds a tool for the website).

## 3. `plugin.json`, version 2

```json
{
  "protocol": 2,
  "id": "name-check",
  "title": "Name check",
  "version": "0.1.0",
  "exec": "inspoboard-name-check",
  "lab": true,
  "summary": "What a word means, or makes people think of, in the languages of the world.",
  "data": "input-only",
  "network": { "hosts": ["en.wiktionary.org", "api.urbandictionary.com"], "why": "Looks up the word in Wiktionary and in Urban Dictionary." },
  "tools": ["check"],
  "capabilities": []
}
```

- `id`: lower-case letters, digits, `-`. Unique in the store. The folder name.
- `data`: what the plugin can get from the app. One of:
  - `input-only`: only what the user types, pastes, or drops into the tool's own box, at that moment. Never the vault, the selection, or the open document.
  - `document`: also the selection or the open document, when the user clicks to send it.
  - `vault`: also texts that the app finds in the vault (for example "Ask the vault"). Offline plugins only: the host refuses `vault` with `network`.
  - `folders`: folders on the computer that the user allows (section 7.6a), for example recordings for a lab tool. Offline plugins only. With it, `folders` lists the folders that the plugin needs to read (full paths, with `why`), for example its Python environment.
- `network`: the hosts that the plugin can reach, and why (the store and the trust prompt show it). Without it, the plugin has no network. Downloads of packs are a separate list, `packs` (section 8), so an offline plugin can still download its models.
- The host refuses a ticket that asks for `document` or `vault` together with `network`. Thus a plugin that goes online can never get app data.

## 4. Tools

`info` gives the tools in full. A tool is one thing that the user does: a box to fill, a button, the results.

```json
{
  "id": "check",
  "title": "Check a word",
  "inputs": [
    { "key": "word", "kind": "text", "label": "Word or name", "placeholder": "Type a word in Latin letters", "maxLength": 200, "required": true },
    { "key": "depth", "kind": "choice", "label": "Search", "default": "smart", "choices": [{ "value": "exact", "label": "Exact matches" }, { "value": "smart", "label": "Exact, near words, and slang" }] }
  ],
  "output": "results",
  "places": ["panel", "site"]
}
```

### 4.1 Input kinds

| `kind` | In the app | On the website | What the plugin gets |
|---|---|---|---|
| `text` | a text box | a text box | the string |
| `choice` | a select box | a select box | the value |
| `document` | "Use the selection" / "Use the open document" buttons (only with `data: document`); or drop a file | drop or choose a file, or paste text | see 4.2 |
| `url` | a field | a field | the address (the plugin fetches it only if `network` allows the host) |
| `folder` | the chosen path and "Choose…" (the system dialog); `"write": true` if the plugin writes in it. Only with `data: folders` | (not on the site) | the full path |

### 4.2 Documents: many forms, one shape

A tool that reads documents says which forms it takes: `"accept": ["pdf", "html", "text", "image"]`, and `"as": "text"` or `"as": "file"`.

- `as: "text"` (the default): the host reads the file. The plugin gets `{"text", "title", "pages": [{"start", "end"}], "kind"}`: the same text model as the reader (PDF: pdf.js text, lines joined into paragraphs; HTML: the visible text, a line for each block). The plugin needs no PDF code.
- `as: "file"`: the plugin gets the bytes (base64) and the media type. Only for a plugin that needs the layout or the pictures (for example math from images).
- Pasted text is a document with `kind: "text"`. Thus each tool that reads PDFs also takes pasted text.

### 4.3 Outputs

The host draws these; the plugin sends data only (no HTML, no scripts).

| `output` | Reply | Drawn as |
|---|---|---|
| `text` | `{"text"}` | Markdown text (citations `[n]` are buttons if `sources` is given) |
| `results` | `{"results": [{"title", "subtitle", "body", "score", "tags", "badges", "link"}], "summary"}` | a list of answers, best first; `score` 0–1 shows as a bar; `tags` as chips; `badges` as colored labels (`"warning"`, `"info"`) |
| `table` | `{"columns", "rows"}` | a table that sorts by a click on a column |
| `marks` | `{"marks": [{"start", "end", "note", "color"}]}` | marks on the input text (for a document tool) |

Partial results: a progress note with `"partial": {"results": [...]}` (or `text`). The host shows them at once.

### 4.4 Places

- `panel`: a floating panel in the app (link bench look). More ⋯ lists the tools.
- `site`: a page on the local website (section 6).
- `reader`: a column in the reader, next to a saved page or PDF (only with `data: document`).
- `item-menu`: an entry in the right-click menu of an item (only with `data: document`).

### 4.5 Calls

- Request: `{"id": 9, "method": "tool", "params": {"tool": "check", "inputs": {"word": "…", "depth": "smart"}, "options": {...}, "locale": "zh-Hant"}}`.
- Reply: the output of the tool (4.3), or an error.
- `locale`: the UI language. The plugin can answer in it.

## 5. The in-app look

- Each tool with `panel` is a floating panel with the look of the link bench and the Ask panel: half transparent, blurred, moves by its head, folds to a round button.
- The panel shows a "Lab" chip for a lab plugin, and a globe chip for a plugin with `network` ("Goes online: <hosts>"). A press on the globe chip shows the request log (7.4).
- The inputs are above, the results below. Enter runs the tool. Stop cancels it.

## 6. The local website

- `npm run plugin-site` starts a small program (`inspoboard-site`, Rust, the same plugin host code as the app). It listens on 127.0.0.1 only, at a random port, and opens the browser at `http://127.0.0.1:<port>/?t=<token>`. Each request must have the token (another program on the computer cannot use the site).
- The home page lists the installed plugins (the same plugins folder as the app). Each tool with `site` has a page.
- The look: a Q&A page. The input is the "question" box (text, file drop, paste). The results are "answers": each with its score at the left (in place of votes), its title, its text, and its tags. The summary is at the top, as an accepted answer. Light and dark themes.
- The site has no vault. A tool with `data: document` or `vault` gets only what the user pastes or drops on the page.
- The site uses the same isolation as the app (section 7).

## 7. Isolation

The rule: **an online plugin gets only the text that the user typed, pasted, or dropped into its own box, at that moment. No other app data.** The host enforces it in four layers. A plugin cannot turn them off.

### 7.1 The ticket (what the host sends)

- The host builds each request from the tool's inputs only. A tool of a plugin with `network` has no `document` input that reads from the app: the host refuses such a ticket at import.
- The host never calls an online plugin by itself (no call on open, on a selection, or in the background). Each call starts from a click or Enter in the tool's box.
- The vault path, the vault name, item IDs, settings, and the UI history are never in a request. (Version 1 already sends no vault path.)

### 7.2 The process (what the plugin can reach)

On macOS the host starts the plugin in a sandbox (`sandbox-exec` with a profile that the host writes; the same mechanism as the App Sandbox):

- File reads: the plugin folder, and the system libraries. No home folder, no vaults, no Documents, no Desktop.
- File writes: the plugin folder only (its packs and its settings).
- Network: **none.** The plugin cannot open a connection. See 7.3.
- No other programs: the plugin cannot start a process.
- The environment is empty except `PATH`, `LANG`, and `INSPOBOARD_PLUGIN_DIR`. No `HOME`.

Each version 2 plugin runs in this sandbox, also the offline ones. (A version 1 plugin runs as today: the trust prompt says so.) On Windows and Linux the host uses the nearest tool (an AppContainer; bubblewrap), or refuses online plugins if none is there.

### 7.3 The network goes through the host

- The plugin asks the host to fetch: a request `{"id", "method": "fetch", "params": {"url", "method", "headers", "body"}}` from the plugin to the host (the host replies on stdin: `{"id", "result": {"status", "body"}}`). The SDK does this (`Context::fetch`).
- The host checks the address: HTTPS only, port 443, the host name must be in `network.hosts` (`*.example.org` for sub-domains, `*` for any public name), no IP addresses, no user names, no local names (`localhost`, `.local`, names without a dot). Methods GET, POST, HEAD. No `Cookie` header. Redirects come back to the host, which checks the new address (at most 5).
- The core app has no network code (SPEC P6). The host sends the checked request to the **network gate** (`plugins/netgate`, `"role": "netgate"`): a protocol 2 plugin with its own sandbox profile (HTTPS and name lookups; no files). It gets only the checked request. Without the gate, online plugins do not run (the Plugins window says so).
- The host adds the API key (7.5). The plugin never sees the key.
- The host writes each fetch to the request log (src-tauri/src/plugin_net.rs).

### 7.4 The request log

- Each panel (and each site page) of an online plugin has the log: the time, the host, the size, and the full text that left the computer for each fetch.
- It is in memory only. It shows that only the typed text left.

### 7.5 Keys

Not built yet: no plugin needs a key (the name check uses free sources). Build it with the first plugin that needs one.

- A plugin that needs a key (for example a language model API) asks for it in its settings: a field of kind `secret`.
- The host keeps the key in the macOS Keychain (one entry for each plugin and field), not in the vault and not in the plugin folder. The host adds it to the fetches of that plugin only, as the header that the ticket names (`"auth": {"header": "x-api-key", "field": "key"}`).

### 7.6a Folders (`data: folders`)

For a plugin that works on files of the user, for example recordings (plugins/spikesort-helper). Built 2026-12-14 (src-tauri/src/plugin_folders.rs).

- The user allows each folder: "Choose…" in a `folder` input (read, or read and write if the input has `write`), or "Allow (read only)" in the Plugins window for a folder in the manifest's `folders`. The grants are in the state file of the plugins folder (`.plugins.json`, field `grants`); "Remove" takes one away. Uninstall removes all.
- The sandbox gives the plugin its folder and the granted folders: read, and run programs in read grants (for an interpreter such as Python); write in write grants. Nothing else. The plugin starts again when its grants change.
- The host refuses a grant of `/`, of the home folder or a folder above it, and of a folder that overlaps a folder of the app (its data, config, cache, plugins; in a development build `data/`). A write grant must not overlap a vault that is open. At each call, the host checks again: each `folder` input must be in a grant (a write grant if the input writes), and no write grant can overlap an open vault (a vault can open later).
- The host refuses `folders` with `network` (section 3): folders never go online.
- The local website gives no grants: these plugins run in the app only.

### 7.6 How to check it

- A test plugin (`plugins/sandbox-probe`) tries to read the home folder, a vault, `~/.ssh`, to open a socket, to start `/bin/sh`, and to fetch a host that is not in its list. Each try must fail. The host tests run it on each build.
- The request log of a name check shows one request to each host, with the typed word only.

## 8. Packs (model downloads)

- `"packs": [{"id", "title", "url", "sha256", "size", "license"}]` in `plugin.json`. The host downloads a pack (not the plugin) when the user clicks Download: the address and the hash come from the ticket, and the plugin gets the file in its folder. Thus an offline plugin needs no network.
- Today four plugins (ask, mathocr, translate, voice) each have their own download code. In version 2 the host does it once.

## 9. The store

- One catalog file, `site/store/catalog.json`: for each plugin its id, title, summary, long description, screenshots, version, platforms with the download address and the SHA-256 of each zip, size, license, `data`, `network`, packs, and lab.
- The website (GitHub Pages) shows the store: a card for each plugin, a page for each plugin with the screenshots, "What it can see" (from `data`) and "Where it goes online" (from `network`), and the download links.
- The app has its own marketplace in Plugins › Store (built 2026-12-14, src/ui/plugins/PluginStore.tsx, src-tauri/src/plugin_store.rs): search, filters (All, Updates, Installed, Offline, Goes online, Lab), a card for each plugin, a page for each plugin ("What it can reach", systems, version, size), and Install / Update.
  - The catalog (what each plugin does and can reach) is in the app build. The versions that can be installed come from the GitHub releases (the releases API, and each release's manifest.json with the SHA-256 of each file).
  - The core app has no network code (P6): each store request goes through the network gate, with the checks of section 7.3 (HTTPS; hosts api.github.com, github.com, objects.githubusercontent.com, release-assets.githubusercontent.com; each redirect checked). They are in the request log under "store". They send nothing of the user.
  - The store goes online only when the user opens it (the list) or presses "Check for new versions" or Install (the download). Without the network gate it shows the catalog only, with "Set up the store": that installs the network gate that is inside the app (`src-tauri/bundled-plugins/netgate`, built by scripts/bundle-netgate.mjs before each app build).
  - Install: the gate saves the package in its `downloads` folder (the only folder where its sandbox can write). The host checks the size and the SHA-256, copies it to the cache folder of the app, checks it again, and shows the usual checks and trust prompt of an import. A package without a SHA-256 in its release is not installed.
- The installed plugins show "Installed" or "Update (old → new)" (a release has a newer version).

## 10. A plugin SDK

- `plugins/sdk` (a Rust crate): the message loop, a thread for each request, `cancel`, progress and partial notes, `fetch` through the host, the tool and output types. Each plugin today copies the loop.
- A small Node module with the same functions for Node plugins (math).

## 11. Steps

Built (2026-12-10): 1 (plugins/sdk, plugins/sandbox-probe), 2 (src-tauri/src/plugin_manifest.rs, plugin_connection.rs, plugin_sandbox.rs, plugin_net.rs; not the Keychain, 7.5), 3 (src/ui/plugins/tools/ToolPanels.tsx), 4 (tools/plugin-site), 5 (plugins/name-check), 6 (site/store.html, scripts/store-catalog.mjs, Plugins › Store). Inputs of kind `document` (4.2) and the places `reader` and `item-menu` (4.4) are not built yet: no tool uses them. Packs through the host (section 8): with step 7.

1. The SDK, and the sandbox probe plugin with its tests.
2. The host: protocol 2 tickets, the tools, the sandbox, `fetch` through the host, the request log, the Keychain keys.
3. The generic panel in the app.
4. `inspoboard-site` and the Q&A page.
5. The name check plugin (appendix A).
6. The store (catalog, website page, app page).
7. Move the version 1 plugins to the SDK, one at a time (manage/plugin-review.md).

## Appendix A. The name check tool (lab)

Input: one word or short name in Latin letters (at most 200 characters).

What it does:

1. **Exact matches.** Wiktionary (online): the entries with this exact spelling, in all languages. Also the same letters without accents, and with the accents of each language.
2. **Transcriptions.** The word read as a romanization of languages that do not use Latin letters: Mandarin pinyin (with each tone: "ma" is 妈 麻 马 骂), Cantonese Jyutping, Japanese romaji, Korean Revised Romanization, Russian, Arabic, Hebrew, Hindi, Thai, Greek, and others. A language where tones or accents change the meaning shows each reading that matches.
3. **Near words and slang.** Free sources only (no model, no key): Wiktionary search for words that are spelled almost the same (one letter different, or the same without accents), and their labels (vulgar, offensive, derogatory, slang, religious). The English slang list of Urban Dictionary (its free public API) for the exact word. Bad omens that are known (for example 4 in Chinese, Japanese and Korean) come from a small list in the plugin.

Order of the results: a score for each result:

- `strength` (0–1): an exact word 1.0; a transcription with the right tone 0.8, with another tone 0.5; a near word 0.6; a slang entry 0.7.
- `reach`: the number of speakers of the language (first and second language, a rough table in the plugin; any rough ranking is good enough), on a log scale (0–1).
- `alarm`: 1.5 for a rude, sexual, holy, or bad-luck meaning; else 1.
- `score = strength × (0.4 + 0.6 × reach) × alarm`, at most 1. Results with an alarm have a red badge ("Can offend") at the top, whatever their score.

The page: the summary at the top ("Safe in most languages. Careful in: Thai (rude word), Mandarin (马 'horse', neutral)"), then the results as answers.

Data: only the typed word goes online (to Wiktionary and to Urban Dictionary). The plugin has `data: input-only`.

## Decisions (2026-12-10)

- Name check: free sources only (Wiktionary, Urban Dictionary). No model API and no key.
- Speaker counts: a rough built-in table. Any rough ranking is good enough.
- The sandbox: macOS first. Windows and Linux when the app is released there.
- Build in the order of section 11.
