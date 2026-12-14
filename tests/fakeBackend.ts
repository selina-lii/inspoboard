// A backend that keeps files in memory. It records each call.

import type { Backend, FileChange, FileWrite, OpenedVault } from "../src/io/backend";
import type { VaultFiles } from "../src/core/format";

export class FakeBackend implements Backend {
  files: VaultFiles;
  calls: string[] = [];
  /** Each snapshot keeps a copy of the files. */
  snapshots: { message: string; files: VaultFiles }[] = [];
  trash: { path: string; content: string }[] = [];
  lockedByOther = false;
  private listeners = new Set<(change: FileChange) => void>();

  constructor(files: VaultFiles = new Map()) {
    this.files = new Map(files);
  }

  async openVault(path: string): Promise<OpenedVault> {
    this.calls.push("open");
    const files = [...this.files].map(([filePath, content]) => ({ path: filePath, content }));
    return { root: path, lockedByOther: this.lockedByOther, files, unreadable: [] };
  }

  async closeVault(): Promise<void> {
    this.calls.push("close");
  }

  async openVaultWindow(path: string | null, item?: string): Promise<void> {
    this.calls.push(`window ${path ?? ""}${item !== undefined ? ` ${item}` : ""}`);
  }

  /** Vault folders that vault links find: folder → root ID (null: a folder without a vault). */
  vaults = new Map<string, string | null>();

  async vaultInfo(path: string): Promise<{ found: boolean; root: string | null }> {
    return { found: this.vaults.has(path), root: this.vaults.get(path) ?? null };
  }

  async onJumpToItem(): Promise<() => void> {
    return () => undefined;
  }

  async focusVaultWindow(): Promise<boolean> {
    return false;
  }

  async writeFiles(_root: string, writes: FileWrite[]): Promise<void> {
    this.calls.push(`write ${writes.map((write) => write.path).join(",")}`);
    for (const write of writes) {
      if (write.content === null) {
        const old = this.files.get(write.path);
        if (old !== undefined) this.trash.push({ path: write.path, content: old });
        this.files.delete(write.path);
      } else {
        this.files.set(write.path, write.content);
      }
    }
  }

  async snapshot(_root: string, message: string): Promise<string | null> {
    this.calls.push(`snapshot ${message}`);
    this.snapshots.push({ message, files: new Map(this.files) });
    return String(this.snapshots.length);
  }

  revealed: string[] = [];
  async revealFile(path: string): Promise<void> {
    this.revealed.push(path);
  }

  async exportBundle(): Promise<string> {
    throw new Error("No bundles in tests.");
  }

  /** Other vaults and bundles that a test (or a browser check) can import: folder -> its text files and web files. */
  folders = new Map<string, { files: Record<string, string>; web?: Record<string, string> }>();
  /** The answer of the next folder dialog (then null again). */
  nextFolder: string | null = null;

  async readBundle(folder: string): Promise<{ files: Record<string, string>; images: string[] }> {
    const found = this.folders.get(folder);
    if (found === undefined) throw new Error("The folder is not a board bundle: it has no vault.json file.");
    return { files: found.files, images: [] };
  }

  async importBundleImages(): Promise<Record<string, string>> {
    return {};
  }

  async importItemFiles(_root: string, folder: string, pairs: [string, string][]): Promise<number> {
    const web = this.folders.get(folder)?.web ?? {};
    let copied = 0;
    for (const [from, to] of pairs) {
      this.itemFiles(from).forEach((path, index) => {
        const target = this.itemFiles(to)[index]!;
        if (web[path] === undefined || this.web.has(target)) return;
        this.web.set(target, web[path]);
        copied += 1;
      });
    }
    return copied;
  }

  browsed: string[] = [];
  async menuTexts(): Promise<{ id: string; text: string }[]> {
    return [];
  }

  async setMenuTexts(): Promise<void> {}

  async openInBrowser(url: string): Promise<void> {
    this.browsed.push(url);
  }

  backups: string[] = [];
  async listBackups(): Promise<{ name: string; path: string; bytes: number; files: number }[]> {
    return this.backups.map((path) => ({ name: path.split("/").at(-1)!, path, bytes: 0, files: 0 })).reverse();
  }

  async deleteBackup(_root: string, name: string): Promise<void> {
    this.backups = this.backups.filter((path) => path.split("/").at(-1) !== name);
  }

  async renameBackup(_root: string, from: string, to: string): Promise<void> {
    this.backups = this.backups.map((path) => (path.split("/").at(-1) === from ? `${path.slice(0, path.lastIndexOf("/"))}/${to}` : path));
  }

  async restoreBackup(root: string, _name: string): Promise<{ path: string; bytes: number; files: number }> {
    return this.backupVault(root);
  }

  async backupVault(root: string, reason?: "import"): Promise<{ path: string; bytes: number; files: number }> {
    const path = `${root}/.backup/${this.backups.length + 1}${reason === "import" ? "_before-import" : ""}`;
    this.backups.push(path);
    return { path, bytes: 0, files: 0 };
  }

  async listSnapshots(): Promise<{ id: string; message: string; time: number }[]> {
    return [];
  }

  async startupVault(): Promise<string | null> {
    return null;
  }

  async defaultVaultLocation(): Promise<string | null> {
    return "/documents";
  }

  /** The folders that "New vault" made. */
  createdFolders: string[] = [];

  async createVaultFolder(parent: string, name: string): Promise<string> {
    const path = `${parent}/${name.trim()}`;
    this.createdFolders.push(path);
    return path;
  }

  async chooseFolder(): Promise<string | null> {
    const folder = this.nextFolder;
    this.nextFolder = null;
    return folder;
  }

  /** Images of the vault: path -> bytes. */
  images = new Map<string, ArrayBuffer>();

  async chooseImage(): Promise<string | null> {
    return null;
  }

  async importImage(_root: string, source: string): Promise<string> {
    const path = `images/${source.split("/").at(-1) ?? "image.png"}`;
    this.images.set(path, new ArrayBuffer(4));
    return path;
  }

  /** The answer of the next video dialog. */
  nextVideo: string | null = null;

  async chooseVideo(): Promise<string | null> {
    return this.nextVideo;
  }

  async importVideo(_root: string, source: string): Promise<string> {
    const path = `images/${source.split("/").at(-1) ?? "video.mp4"}`;
    if (!this.images.has(path)) this.images.set(path, new ArrayBuffer(4));
    return path;
  }

  async pasteImages(): Promise<string[]> {
    return [];
  }

  /** The Apple Notes document that the next paste finds on the clipboard (tests set it). */
  notesClipboard: Uint8Array | null = null;
  /** The last text put on the clipboard by a copy. */
  writtenClipboard: { plain: string; html: string; notes: Uint8Array | null } | null = null;

  async clipboardNotesText(): Promise<Uint8Array | null> {
    return this.notesClipboard;
  }

  async writeClipboardText(plain: string, html: string, notes: Uint8Array | null): Promise<boolean> {
    this.writtenClipboard = { plain, html, notes };
    return true;
  }

  async saveImageBytes(_root: string, name: string, bytes: Uint8Array): Promise<string> {
    const path = `images/${name}`;
    this.images.set(path, bytes.slice().buffer);
    return path;
  }

  async readImage(_root: string, path: string): Promise<ArrayBuffer> {
    const bytes = this.images.get(path);
    if (bytes === undefined) throw new Error(`No image ${path}.`);
    return bytes;
  }

  /** Web files of the vault: path -> text. */
  web = new Map<string, string>();
  /** Export files: name -> text. */
  exports = new Map<string, string>();

  async readWebFile(_root: string, path: string): Promise<string | null> {
    return this.web.get(path) ?? null;
  }

  async writeWebFile(_root: string, path: string, content: string): Promise<void> {
    this.web.set(path, content);
  }

  /** Binary web files (PDFs): path -> bytes. */
  webBytes = new Map<string, Uint8Array>();

  pdfPageUrl(): string | null {
    return null;
  }

  async readWebBytes(_root: string, path: string): Promise<ArrayBuffer> {
    const bytes = this.webBytes.get(path);
    if (bytes === undefined) throw new Error(`No file ${path}.`);
    return bytes.slice().buffer;
  }

  async writeWebBytes(_root: string, path: string, bytes: Uint8Array): Promise<void> {
    this.webBytes.set(path, bytes);
  }

  /** The files of an item, as the backend has them (item_files in commands.rs). */
  private itemFiles(key: string): string[] {
    return [`web/${key}.html`, `web/${key}.pdf`, `web/${key}.notes.json`, `marks/${key}.json`];
  }

  async itemFilesSize(_root: string, keys: readonly string[]): Promise<number> {
    let total = 0;
    for (const key of keys) for (const path of this.itemFiles(key)) total += this.web.get(path)?.length ?? this.webBytes.get(path)?.length ?? 0;
    return total;
  }

  async copyItemFiles(_root: string, from: string, to: string): Promise<number> {
    let copied = 0;
    this.itemFiles(from).forEach((path, index) => {
      const target = this.itemFiles(to)[index]!;
      const text = this.web.get(path);
      const bytes = this.webBytes.get(path);
      if (text !== undefined) this.web.set(target, text);
      else if (bytes !== undefined) this.webBytes.set(target, bytes.slice());
      else return;
      copied += 1;
    });
    return copied;
  }

  async choosePdf(): Promise<string | null> {
    return null;
  }

  async importPdf(): Promise<string> {
    return "0".repeat(24);
  }

  async exportText(defaultName: string, content: string): Promise<string | null> {
    this.exports.set(defaultName, content);
    return defaultName;
  }

  async onFileChange(listener: (change: FileChange) => void): Promise<() => void> {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async onCloseRequested(): Promise<() => void> {
    return () => undefined;
  }

  async onMenu(): Promise<() => void> {
    return () => undefined;
  }

  async logEvents(): Promise<void> {}

  async logPath(): Promise<string | null> {
    return null;
  }

  async onFileDrop(): Promise<() => void> {
    return () => undefined;
  }

  /** Simulates a change from a different program. */
  /** `root`: the vault of the change (a different vault: its files here do not change). */
  outsideWrite(path: string, content: string | null, root?: string): void {
    if (root === undefined) {
      if (content === null) this.files.delete(path);
      else this.files.set(path, content);
    }
    for (const listener of this.listeners) listener({ root, path, content, unreadable: false });
  }
}
