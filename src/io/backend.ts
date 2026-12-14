// Bridge to the Tauri backend. This is the only module that imports @tauri-apps packages.
// Other modules use the Backend type. Tests can give a fake backend.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

/**
 * The words of the file dialogs (titles, file kinds) in the UI language. The UI sets it (t of src/ui/i18n);
 * this module does not import UI code.
 */
let words: (text: string) => string = (text) => text;
export function setBackendWords(translate: (text: string) => string): void {
  words = translate;
}

export type OpenedVault = {
  root: string;
  lockedByOther: boolean;
  files: { path: string; content: string }[];
  unreadable: string[];
};

/** `content: null` moves the file to the trash. */
export type FileWrite = { path: string; content: string | null };

/** `root`: the vault folder of the change (each window takes the changes of its own vault). Missing: older backends. */
export type FileChange = { root?: string; path: string; content: string | null; unreadable: boolean };

export type SnapshotInfo = { id: string; message: string; time: number };
/** A backup folder: its full path, its size in bytes, and its number of files. */
export type BackupInfo = { path: string; bytes: number; files: number };
/** A backup in the list of the backup menu: its folder name too. */
export type BackupEntry = BackupInfo & { name: string };

export type Backend = {
  openVault(path: string): Promise<OpenedVault>;
  closeVault(): Promise<void>;
  /**
   * A new app window: it opens the vault (null: it asks for one). A vault that a window shows comes to the front.
   * `item`: that window shows this item (a vault link).
   */
  openVaultWindow(path: string | null, item?: string): Promise<void>;
  /** What a vault link finds at a folder: is the folder there, and the root ID of the vault in it (null: no vault). */
  vaultInfo(path: string): Promise<{ found: boolean; root: string | null }>;
  /** A vault link of a different window asks this window to show an item. */
  onJumpToItem(listener: (itemId: string) => void): Promise<() => void>;
  /** True if a different window shows the vault: that window comes to the front. */
  focusVaultWindow(path: string): Promise<boolean>;
  /** Each call names its vault. If the backend lost the open vault, it opens it again. */
  writeFiles(root: string, writes: FileWrite[]): Promise<void>;
  /** Returns the snapshot ID, or null if nothing changed. */
  snapshot(root: string, message: string): Promise<string | null>;
  listSnapshots(root: string, limit: number): Promise<SnapshotInfo[]>;
  /** Copies the vault data into `<vault>/.backup/<time>/`. */
  backupVault(root: string, reason?: "import"): Promise<BackupInfo>;
  /** The backups in `<vault>/.backup/`, the newest first. */
  listBackups(root: string): Promise<BackupEntry[]>;
  /** Deletes one backup folder of `<vault>/.backup/` for good. */
  deleteBackup(root: string, name: string): Promise<void>;
  /**
   * Loads one backup of `<vault>/.backup/` into the vault (the caller closes the vault first and opens it again after).
   * The data before it becomes a new backup ("<time>_before-restore"): its info comes back.
   */
  restoreBackup(root: string, name: string): Promise<BackupInfo>;
  /** Renames one backup folder of `<vault>/.backup/`. */
  renameBackup(root: string, from: string, to: string): Promise<void>;
  /** The vault to open at startup. Release builds: none. Development builds: the test vault. */
  startupVault(): Promise<string | null>;
  /** The folder that "New vault" suggests: Documents (development builds: the test data folder). */
  defaultVaultLocation(): Promise<string | null>;
  /** Makes `<parent>/<name>` for a new vault (an empty folder of that name is used). Returns its path. */
  createVaultFolder(parent: string, name: string): Promise<string>;
  chooseFolder(title?: string): Promise<string | null>;
  /** A file dialog for one image (PNG, JPEG, GIF, WebP). */
  chooseImage(): Promise<string | null>;
  /** Copies an image into `images/` of the vault. Returns its vault path. */
  importImage(root: string, source: string): Promise<string>;
  /** A file dialog for one video (MP4, MOV, M4V, WebM): a background video. */
  chooseVideo(): Promise<string | null>;
  /** Copies a video into `images/` of the vault (up to 200 MB). Returns its vault path. */
  importVideo(root: string, source: string): Promise<string>;
  /** Saves image bytes (a pasted or dropped image) into `images/` of the vault. `name` gives the type: "pasted.png". Returns its vault path. */
  saveImageBytes(root: string, name: string, bytes: Uint8Array): Promise<string>;
  /** Saves the images on the system clipboard into `images/` of the vault. Returns their vault paths (empty if none). */
  pasteImages(root: string): Promise<string[]>;
  /** The note document of Apple Notes text on the system clipboard, or null (none, or a copy from Inspoboard). */
  clipboardNotesText(): Promise<Uint8Array | null>;
  /** Puts copied text on the system clipboard: Markdown, HTML, and a note document for Apple Notes. False: not on this system. */
  writeClipboardText(plain: string, html: string, notes: Uint8Array | null): Promise<boolean>;
  /** The bytes of an image of the vault (`images/<name>`). */
  readImage(root: string, path: string): Promise<ArrayBuffer>;
  /** A saved web page or its notes (`web/<key>.html`, `web/<key>.notes.json`), or null if there is none. */
  readWebFile(root: string, path: string): Promise<string | null>;
  writeWebFile(root: string, path: string, content: string): Promise<void>;
  /** A saved PDF (`web/<key>.pdf`). Rejects if it is not there. */
  readWebBytes(root: string, path: string): Promise<ArrayBuffer>;
  /**
   * The address of a PDF page drawn by the backend (PDFium; src-tauri/src/pdf_pages.rs): page `page` (1-based) of
   * `web/<key>.pdf`, `width` pixels wide, as PNG; `crop`: a part of the page in page units. Null: no such backend
   * (the reader draws with pdf.js).
   */
  pdfPageUrl(key: string, page: number, width: number, crop?: { left: number; top: number; width: number; height: number }): string | null;
  writeWebBytes(root: string, path: string, bytes: Uint8Array): Promise<void>;
  /** The size in bytes of the files of these items: saved web page or PDF, their notes, and marks (SPEC 7.16). */
  itemFilesSize(root: string, keys: readonly string[]): Promise<number>;
  /** Copies the files of an item to its copy. Returns the number of files copied. */
  copyItemFiles(root: string, from: string, to: string): Promise<number>;
  /** A file dialog for one PDF. */
  choosePdf(): Promise<string | null>;
  /** Copies a PDF into the vault (web/<key>.pdf). Returns its key. */
  /** Copies a local PDF into web/: as the copy of a link object (`key`: its ID), or by its hash. Returns the key. */
  importPdf(root: string, source: string, key?: string): Promise<string>;
  /** Shows a local file in Finder (Explorer on Windows). Rejects if there is no file there. */
  revealFile(path: string): Promise<void>;
  /** Opens a web address (http or https) in the default web browser. */
  openInBrowser(url: string): Promise<void>;
  /** The English text of each item of the app menu (menu bar). */
  menuTexts(): Promise<{ id: string; text: string }[]>;
  /** Writes texts on items of the app menu (the UI language). */
  setMenuTexts(texts: { id: string; text: string }[]): Promise<void>;
  /** A save dialog, then writes the text there (Markdown). Returns the path, or null if the user cancelled. */
  exportText(defaultName: string, content: string): Promise<string | null>;
  /** Writes a board bundle into a new folder in `parent`. Returns the new folder. */
  exportBundle(root: string, parent: string, name: string, files: Record<string, string>, images: string[]): Promise<string>;
  /** Reads the board data of a bundle folder (vault.json, tables, texts) and the names of its images. */
  readBundle(folder: string): Promise<{ files: Record<string, string>; images: string[] }>;
  /** Copies images of a bundle into the vault. Returns bundle path -> vault path. */
  importBundleImages(root: string, folder: string, images: string[]): Promise<Record<string, string>>;
  /** Copies the saved pages, PDFs, and marks of imported items from `folder` (pairs: [old ID, new ID]). Returns the number of files. */
  importItemFiles(root: string, folder: string, pairs: [string, string][]): Promise<number>;
  onFileChange(listener: (change: FileChange) => void): Promise<() => void>;
  /** The handler runs before the window closes. The window waits for it. */
  onCloseRequested(handler: () => Promise<void>): Promise<() => void>;
  /** Menu commands from the native menu, for example "vault-open". */
  onMenu(listener: (id: string) => void): Promise<() => void>;
  /** Lines for the session log (see src-tauri/src/debug_log.rs). Each call is also the heartbeat of the UI. */
  logEvents(lines: string[]): Promise<void>;
  /** The session log file (null before a vault opens). */
  logPath(): Promise<string | null>;
  /** Files dropped on the window from the system (Finder): their full paths, and the point in CSS pixels. */
  onFileDrop(listener: (drop: { paths: string[]; x: number; y: number }) => void): Promise<() => void>;
};

export const tauriBackend: Backend = {
  openVault: (path) => invoke<OpenedVault>("open_vault", { path }),
  closeVault: () => invoke<void>("close_vault"),
  openVaultWindow: (path, item) => invoke<void>("open_vault_window", { path, item: item ?? null }),
  vaultInfo: (path) => invoke<{ found: boolean; root: string | null }>("vault_info", { path }),
  onJumpToItem: (listener) => listen<string>("jump-to-item", (event) => listener(event.payload)),
  focusVaultWindow: (path) => invoke<boolean>("focus_vault_window", { path }),
  writeFiles: (root, writes) => invoke<void>("write_files", { root, writes }),
  snapshot: (root, message) => invoke<string | null>("snapshot", { root, message }),
  listSnapshots: (root, limit) => invoke<SnapshotInfo[]>("list_snapshots", { root, limit }),
  backupVault: (root, reason) => invoke<BackupInfo>("backup_vault", { root, reason: reason ?? null }),
  listBackups: (root) => invoke<BackupEntry[]>("list_backups", { root }),
  deleteBackup: (root, name) => invoke<void>("delete_backup", { root, name }),
  restoreBackup: (root, name) => invoke<BackupInfo>("restore_backup", { root, name }),
  renameBackup: (root, from, to) => invoke<void>("rename_backup", { root, from, to }),
  revealFile: (path) => invoke<void>("reveal_file", { path }),
  openInBrowser: (url) => invoke<void>("open_in_browser", { url }),
  menuTexts: () => invoke<{ id: string; text: string }[]>("menu_texts"),
  setMenuTexts: (texts) => invoke<void>("set_menu_texts", { texts }),
  exportBundle: (root, parent, name, files, images) => invoke<string>("export_bundle", { root, parent, name, files, images }),
  readBundle: (folder) => invoke<{ files: Record<string, string>; images: string[] }>("read_bundle", { folder }),
  importBundleImages: (root, folder, images) => invoke<Record<string, string>>("import_bundle_images", { root, folder, images }),
  importItemFiles: (root, folder, pairs) => invoke<number>("import_item_files", { root, folder, pairs }),
  // A window of "Open Vault in New Window" has its vault (or null: it asks); the first window asks the backend.
  startupVault: () => {
    const preset = (window as { __INSPOBOARD_VAULT__?: string | null }).__INSPOBOARD_VAULT__;
    return preset !== undefined ? Promise.resolve(preset) : invoke<string | null>("startup_vault");
  },
  defaultVaultLocation: () => invoke<string | null>("default_vault_location"),
  createVaultFolder: (parent, name) => invoke<string>("create_vault_folder", { parent, name }),
  chooseFolder: async (title = "Select a vault folder") => {
    const result = await open({ directory: true, multiple: false, title: words(title) });
    return typeof result === "string" ? result : null;
  },
  chooseImage: async () => {
    const result = await open({ multiple: false, title: words("Select an image"), filters: [{ name: words("Images"), extensions: ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"] }] });
    return typeof result === "string" ? result : null;
  },
  importImage: (root, source) => invoke<string>("import_image", { root, source }),
  chooseVideo: async () => {
    const result = await open({ multiple: false, title: words("Select a video"), filters: [{ name: words("Videos"), extensions: ["mp4", "mov", "m4v", "webm"] }] });
    return typeof result === "string" ? result : null;
  },
  importVideo: (root, source) => invoke<string>("import_video", { root, source }),
  readImage: (root, path) => invoke<ArrayBuffer>("read_image", { root, path }),
  pasteImages: (root) => invoke<string[]>("paste_images", { root }),
  clipboardNotesText: async () => {
    const bytes = await invoke<number[] | null>("clipboard_notes_text");
    return bytes === null ? null : new Uint8Array(bytes);
  },
  writeClipboardText: (plain, html, notes) => invoke<boolean>("write_clipboard_text", { plain, html, notes: notes === null ? null : [...notes] }),
  saveImageBytes: (root, name, bytes) => invoke<string>("save_image_bytes", bytes, { headers: { "x-root": encodeURIComponent(root), "x-name": encodeURIComponent(name) } }),
  readWebFile: (root, path) => invoke<string | null>("read_web_file", { root, path }),
  writeWebFile: (root, path, content) => invoke<void>("write_web_file", { root, path, content }),
  readWebBytes: (root, path) => invoke<ArrayBuffer>("read_web_bytes", { root, path }),
  pdfPageUrl: (key, page, width, crop) => {
    // The base of the scheme on this platform ("pdfpage://localhost/" or "http://pdfpage.localhost/").
    const base = convertFileSrc("", "pdfpage");
    const part = crop === undefined ? "" : `&crop=${[crop.left, crop.top, crop.width, crop.height].map((value) => value.toFixed(2)).join(",")}`;
    return `${base}${encodeURIComponent(key)}/${page}?w=${Math.round(width)}${part}`;
  },
  writeWebBytes: (root, path, bytes) => invoke<void>("write_web_bytes", bytes, { headers: { "x-root": encodeURIComponent(root), "x-path": encodeURIComponent(path) } }),
  itemFilesSize: (root, keys) => invoke<number>("item_files_size", { root, keys }),
  copyItemFiles: (root, from, to) => invoke<number>("copy_item_files", { root, from, to }),
  choosePdf: async () => {
    const result = await open({ multiple: false, title: words("Open a PDF"), filters: [{ name: "PDF", extensions: ["pdf"] }] });
    return typeof result === "string" ? result : null;
  },
  importPdf: (root, source, key) => invoke<string>("import_pdf", { root, source, key: key ?? null }),
  exportText: async (defaultName, content) => {
    const path = await save({ title: words("Save as"), defaultPath: defaultName, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (path === null) return null;
    await invoke<void>("export_text", { path, content });
    return path;
  },
  onFileChange: (listener) => listen<FileChange>("vault-file-changed", (event) => listener(event.payload)),
  onCloseRequested: (handler) => getCurrentWindow().onCloseRequested(handler),
  onMenu: (listener) => listen<string>("menu", (event) => listener(event.payload)),
  logEvents: (lines) => invoke<void>("log_events", { lines }),
  logPath: () => invoke<string | null>("log_path"),
  onFileDrop: (listener) =>
    getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== "drop" || event.payload.paths.length === 0) return;
      // The position is called physical, but on macOS it is in points, as the page coordinates (wry drag_drop.rs).
      // Other systems give physical pixels.
      const scale = /Mac/.test(navigator.userAgent) ? 1 : window.devicePixelRatio || 1;
      listener({ paths: event.payload.paths, x: event.payload.position.x / scale, y: event.payload.position.y / scale });
    }),
};

/** A plugin in the plugins folder. See docs/PLUGINS.md. */
/** A folder that the user allows for a plugin (docs/PLUGIN-PROTOCOL-2.md section 7.6). */
export type PluginGrant = { path: string; write: boolean };

export type PluginInfo = {
  /** The folder name. It identifies the plugin. */
  name: string;
  title: string;
  version: string;
  capabilities: string[];
  /** A lab plugin: experimental (`"lab": true` in plugin.json). */
  lab?: boolean;
  /** Why the plugin cannot start, or null. */
  problem: string | null;
  /** False: turned off in the Plugins window (it does not start; no controls show). Missing: on. */
  enabled?: boolean;
  description?: string | null;
  author?: string | null;
  homepage?: string | null;
  /** Where an imported plugin came from. Missing or null: installed by hand. */
  installed?: PluginInstallRecord | null;
  /** 1 or 2 (docs/PLUGIN-PROTOCOL-2.md). Missing: 1. */
  protocol?: number;
  /** Protocol 2: a short line for lists. */
  summary?: string | null;
  /** Protocol 2: what the plugin can get from the app ("input-only", "document", "vault", "folders"). */
  data?: string | null;
  /** `data: "folders"`: the folders that the plugin asks to read (the user allows each), and the allowed folders. */
  folders?: { path: string; why?: string | null }[];
  grants?: PluginGrant[];
  /** Protocol 2: the hosts that the plugin can reach (through the host and the network gate), and why. */
  network?: { hosts: string[]; why?: string | null } | null;
  /** "netgate": the network gate (it has no controls). */
  role?: string | null;
  /** True: it runs in the plugin sandbox (protocol 2 on macOS). Elsewhere it runs as a program of yours. */
  sandboxed?: boolean;
};

/** One fetch of an online plugin, from the request log of the host (in memory only). */
export type PluginRequestEntry = { time: number; method: string; url: string; host: string; sent: string; status: number | null; received: number; error: string | null };

/** Where an imported plugin came from: the package name, the time (seconds since 1970), the downloading program. */
export type PluginInstallRecord = { from: string; at: number; internet?: string };

/** One check of a plugin in a package (plugin_install.rs): "fail" blocks the import. */
export type PluginCheck = { level: "ok" | "warn" | "fail"; code: string; values: string[] };

/** A plugin found in a package (.zip or folder). `path` is its folder in the package. */
export type PluginCandidate = {
  path: string;
  name: string;
  title: string;
  version: string;
  description: string | null;
  author: string | null;
  homepage: string | null;
  capabilities: string[];
  lab: boolean;
  checks: PluginCheck[];
  installable: boolean;
  replaces: string | null;
};

/** A package: its name, the downloading program if the system marked it as downloaded, its plugins. */
export type PluginInspection = { package: string; internet: string | null; candidates: PluginCandidate[] };

/** Import, turn on and off, and remove plugins (no network: packages come from disk). */
export type PluginManagerHost = {
  choosePackage(kind: "zip" | "folder"): Promise<string | null>;
  inspect(path: string): Promise<PluginInspection>;
  install(path: string, entry: string): Promise<string>;
  setEnabled(name: string, enabled: boolean): Promise<void>;
  uninstall(name: string): Promise<void>;
  folderSize(name: string): Promise<number>;
  /** Opens a web page in the web browser of the system (the app itself does not go online). */
  openPage(url: string): Promise<void>;
  /** The store in the app (missing: hosts without it). Its requests go through the network gate plugin. */
  store?: {
    list(): Promise<StoreList>;
    setup(): Promise<string>;
    download(id: string): Promise<{ path: string; inspection: PluginInspection }>;
    /** Builds a plugin that has no release package on this computer (it finds its Python) and installs it. */
    installLocal(id: string, python?: string): Promise<string>;
    /** A file dialog (Browse…): the chosen path, or null. */
    pickFile(): Promise<string | null>;
    /** The first Python on this computer that can import the packages of the plugin, or null. */
    findPython(id: string): Promise<string | null>;
  };
};

/** A plugin package of a release, for this system (src-tauri/src/plugin_store.rs). */
export type StoreItem = { id: string; version: string; release: string; file: string; url: string; size: number };
/** `gate`: false without the network gate (the store shows the catalog only). */
export type StoreList = { gate: boolean; bundledGate: boolean; items: StoreItem[] };

/**
 * Bridge to plugin programs. The core app knows only this protocol, not what a plugin does.
 * Calls send only the data in `params`. A plugin has no other access to the vault.
 */
export type PluginHost = {
  /** The plugins folder. Development builds: data/plugins in the repository. */
  folder(): Promise<string | null>;
  /** Release builds only. */
  setFolder(path: string): Promise<void>;
  list(): Promise<PluginInfo[]>;
  call(name: string, method: string, params: unknown): Promise<unknown>;
  onProgress(listener: (plugin: string, params: unknown) => void): Promise<() => void>;
  /** A save dialog for a plugin output file (for example, audio). The plugin writes the file. */
  chooseSaveFile(defaultName: string, extensions: string[]): Promise<string | null>;
  /** The floating subtitle window (above all apps): shows the text, or hides (null). */
  showSubtitle?(text: string | null): Promise<void>;
  /** The Plugins window (missing: hosts without it, such as tests). */
  manage?: PluginManagerHost;
  /** The request log of an online plugin (missing: hosts without it). */
  requestLog?(name: string): Promise<PluginRequestEntry[]>;
  /** Folder grants (missing: hosts without them). `chooseFolder`: the system dialog; null if canceled. */
  folders?: {
    choose(name: string, write: boolean): Promise<string | null>;
    allow(name: string, path: string): Promise<string>;
    forget(name: string, path: string): Promise<void>;
  };
};

export const tauriPlugins: PluginHost = {
  folder: () => invoke<string | null>("plugins_folder_path"),
  setFolder: (path) => invoke<void>("set_plugins_folder", { path }),
  list: () => invoke<PluginInfo[]>("list_plugins"),
  call: (name, method, params) => invoke<unknown>("plugin_call", { name, method, params }),
  onProgress: (listener) =>
    listen<{ plugin: string; params: unknown }>("plugin-progress", (event) => listener(event.payload.plugin, event.payload.params)),
  chooseSaveFile: async (defaultName, extensions) =>
    (await save({ title: words("Save as"), defaultPath: defaultName, filters: [{ name: words("Audio"), extensions }] })) ?? null,
  showSubtitle: (text) => invoke<void>("subtitle_set", { text }),
  requestLog: (name) => invoke<PluginRequestEntry[]>("plugin_request_log", { name }),
  folders: {
    choose: (name, write) => invoke<string | null>("plugin_choose_folder", { name, write }),
    allow: (name, path) => invoke<string>("plugin_allow_folder", { name, path }),
    forget: (name, path) => invoke<void>("plugin_forget_folder", { name, path }),
  },
  manage: {
    choosePackage: async (kind) => {
      const chosen = await open(kind === "zip" ? { title: words("Import a plugin"), filters: [{ name: words("Plugin"), extensions: ["zip"] }] } : { title: words("Import a plugin"), directory: true });
      return typeof chosen === "string" ? chosen : null;
    },
    inspect: (path) => invoke<PluginInspection>("plugin_inspect", { path }),
    install: (path, entry) => invoke<string>("plugin_import", { path, entry }),
    setEnabled: (name, enabled) => invoke<void>("plugin_set_enabled", { name, enabled }),
    uninstall: (name) => invoke<void>("plugin_uninstall", { name }),
    folderSize: (name) => invoke<number>("plugin_folder_size", { name }),
    openPage: (url) => invoke<void>("open_in_browser", { url }),
    store: {
      list: () => invoke<StoreList>("store_list"),
      setup: () => invoke<string>("store_setup"),
      download: (id) => invoke<{ path: string; inspection: PluginInspection }>("store_download", { id }),
      installLocal: (id, python) => invoke<string>("store_install_local", { id, python: python ?? null }),
      pickFile: () => invoke<string | null>("store_pick_file"),
      findPython: (id) => invoke<string | null>("store_find_python", { id }),
    },
  },
};

/**
 * File access for one vault. The persister and the session use it.
 * After close(), it refuses all calls: a late timer of a closed vault must not open it again.
 */
export type VaultAccess = {
  writeFiles(writes: FileWrite[]): Promise<void>;
  snapshot(message: string): Promise<string | null>;
  close(): void;
};

export function vaultAccess(backend: Backend, root: string): VaultAccess {
  let closed = false;
  const check = () => {
    if (closed) throw new Error("This vault is closed.");
  };
  return {
    writeFiles: async (writes) => {
      check();
      await backend.writeFiles(root, writes);
    },
    snapshot: async (message) => {
      check();
      return backend.snapshot(root, message);
    },
    close: () => {
      closed = true;
    },
  };
}
