# Plugin review (2026-12-10)

A review of the 8 plugins against the version 2 design (docs/PLUGIN-PROTOCOL-2.md): plug and play, the two looks, the inputs, and isolation.

## Findings for all plugins

1. **Not plug and play.** Each capability has its own app code (menus, the reader column, read aloud, the Ask panel). A plugin with a new kind of task needs an app build. Version 2 tools fix this.
2. **No isolation.** Each plugin runs as the user: it can read the home folder and the vaults, and use the network. The rules in PLUGINS.md section 5 are a promise, not a lock. Our plugins keep the rules (a code search found network use only for pack downloads from huggingface.co and github.com, and in web; file writes only in the plugin folder and the export path that the app gives), but nothing stops a plugin from another author. Version 2: the sandbox and `fetch` through the host.
3. **The same code in each plugin.** The message loop is in each `main.rs`. The pack download (HTTPS, SHA-256, `.part` file, cancel) is in four copies: ask, mathocr, translate, voice. One fix must be made four times. Version 2: the SDK and host downloads.
4. **Two copies of llama.cpp.** Ask and Translate each build llama.cpp and each load their own model. With both on, the two models use memory at the same time. A shared model host is a later step; for now, a plugin frees its model when idle (step below).
5. **No website look.** Nothing runs outside the app.

## Each plugin

| Plugin | What it does | Good | To change for version 2 | Website tool |
|---|---|---|---|---|
| **ask** (lab) | Embeds passages, writes answers (EmbeddingGemma, Gemma 3 4B) | Cancel is checked between batches and tokens; keeps nothing; network only for packs | Packs to the host; `data: vault` (offline only); free the models after some idle minutes | "Ask a document": paste or drop a PDF, ask a question about it |
| **chinese** | Simplified ↔ Traditional | Small, fast, offline | Loop to the SDK; `cancel` does nothing (fine: calls are short) | "Convert": paste text, get the other script |
| **compare** (lab) | Word diff of two texts | Strict reply checks in the app; tests | Loop to the SDK; one thread for all requests (a long compare blocks `cancel`) | "Compare": two boxes (paste or drop PDFs), the changes marked |
| **math** (Node) | LaTeX/MathML to words (MathCAT) | Offline | Node SDK; the Rust helper next to it must be in the sandbox profile | "Say a formula": paste LaTeX, get the words |
| **mathocr** | Finds formulas in page images (Pix2Text, ONNX) | Cancel inside recognition; model files checked by hash | Packs to the host; `as: file` input (it needs the page images) | "Formulas in a PDF": drop a PDF, get the LaTeX of each formula |
| **translate** | Offline translation (Hy-MT, TranslateGemma) | Partial results; cancel; segments keep Markdown | Packs to the host; free the model when idle | "Translate": paste or drop a PDF, paragraph by paragraph |
| **voice** | Read aloud, audio export | Partial clips; cancel | Packs to the host (its pack is an archive: the host must unpack); `export` writes a file at a path that the app gives: in the sandbox, write to the plugin folder and let the host move it | "Read aloud": paste text or drop a PDF, play or save audio |
| **web** | Saves web pages; media titles and covers | No scripts in saved pages; a CSP blocks network in the page | It must reach any host (the user's link): `network.hosts: ["*"]` with `data: input-only`; the address is the only input. The host log shows each fetch | "Save a page": an address, get one HTML file |

## Order of the moves

1. chinese, compare (small: they test the SDK and the sandbox).
2. math, mathocr.
3. translate, ask (packs through the host).
4. voice (archive packs, export files).
5. web (any host: the last, it tests the network rules most).

Version 1 keeps working during the moves: the app speaks both protocols.

Status (2026-12-10): the SDK, the sandbox, the network gate, the tool panels, the local site, the name check, and the store are built. The moves (above) are not started.
