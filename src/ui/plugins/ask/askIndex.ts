// "Ask the vault" (SPEC 7.18): the search index of the vault, and a question. The app keeps the index in the vault
// cache (`.inspoboard/cache/ask/index.json` and `index.bin`: not vault data, made again when it is missing).
// - Sources: the text of each item (name and text), the saved web page of a link object, and its saved PDF.
// - An update embeds only new or changed sources (their fingerprint). A saved web page or PDF is read only when it is
//   not in the index yet ("Make the index again" reads all of them again).
// - The plugin (capability "ask-vault") makes the vectors ("embed") and the answer ("answer"). It keeps nothing.

import type { Session } from "../../../io/session";
import type { Id } from "../../../core/types";
import { titleOf } from "../../board/boardModel";
import { pagePath, pdfPath } from "../../web/savedPages";
import { bytesVectors, decodeVectors, fingerprint, passagesOf, pickPassages, quoteOf, rankPassages, sourceKey, vectorBytes, wordsOf, type AskIndexFile, type AskPassage, type SourceKind } from "./askCore";

const INDEX_JSON = "cache/ask/index.json";
const INDEX_BIN = "cache/ask/index.bin";
/** Texts in one "embed" call. */
const BATCH = 16;

/** The plugin calls that the index needs (pluginsContext gives them). */
export type AskPlugin = {
  name: string;
  call(method: string, params: unknown, onPartial?: (text: string) => void): Promise<unknown>;
};

export type AskIndex = { file: AskIndexFile; vectors: Float32Array; words: (Set<string> | null)[] };

export type IndexProgress = { label: string; done: number; total: number };

/** The index in memory for each session (one vault). */
const memory = new WeakMap<Session, AskIndex>();

/** The index of the vault: from memory, else from the cache files, else empty. */
async function loadIndex(session: Session, plugin: string): Promise<AskIndex> {
  const known = memory.get(session);
  if (known !== undefined && known.file.plugin === plugin) return known;
  try {
    const json = await session.readWebFile(INDEX_JSON);
    if (json !== null) {
      const file = JSON.parse(json) as AskIndexFile;
      if (file.version === 1 && file.plugin === plugin && Array.isArray(file.passages)) {
        const vectors = bytesVectors(await session.readWebBytes(INDEX_BIN));
        if (vectors.length === file.passages.length * file.dims) return { file, vectors, words: file.passages.map(() => null) };
      }
    }
  } catch {
    // A broken or missing cache: make it again.
  }
  return emptyIndex(plugin);
}

function emptyIndex(plugin: string): AskIndex {
  return { file: { version: 1, plugin, dims: 0, sources: {}, passages: [] }, vectors: new Float32Array(0), words: [] };
}

/** The text of a saved web page (HTML): its visible text, a line break after each block. */
export function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, noscript, template, svg, math annotation").forEach((element) => element.remove());
  const blocks = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TD|TH|TR|UL)$/;
  let text = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += (node.textContent ?? "").replace(/\s+/g, " ");
    else if (node.nodeType === Node.ELEMENT_NODE) {
      const block = blocks.test((node as Element).tagName);
      if (block) text += "\n";
      node.childNodes.forEach(walk);
      if (block) text += "\n";
    }
  };
  if (doc.body !== null) walk(doc.body);
  return text
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type Source = { key: string; itemId: Id; kind: SourceKind; title: string; text: () => Promise<string | null>; sig: string | null };

/** The sources of the vault. Item texts have a fingerprint now; saved pages and PDFs get one when they are read. */
function sourcesOf(session: Session): Source[] {
  const list: Source[] = [];
  for (const item of session.store.all("items")) {
    if (item.trashed !== undefined) continue;
    const title = titleOf(session.store, item.id);
    const body = session.store.get("texts", item.id)?.body ?? "";
    const text = [item.name, body].filter((part) => part.trim() !== "").join("\n\n");
    if (text.trim() !== "") list.push({ key: sourceKey("text", item.id), itemId: item.id, kind: "text", title, text: async () => text, sig: fingerprint(text) });
    if (item.url !== undefined && item.url !== "") {
      list.push({ key: sourceKey("web", item.id), itemId: item.id, kind: "web", title, sig: null, text: async () => {
        const html = await session.readWebFile(pagePath(item.id)).catch(() => null);
        return html === null ? null : htmlText(html);
      } });
      list.push({ key: sourceKey("pdf", item.id), itemId: item.id, kind: "pdf", title, sig: null, text: async () => {
        const data = await session.readWebBytes(pdfPath(item.id)).catch(() => null);
        if (data === null) return null;
        const { pdfPlainText } = await import("../../web/pdfText");
        return pdfPlainText(data);
      } });
    }
  }
  return list;
}

/**
 * Brings the index up to date and saves it. `again`: make it again from nothing (all sources, also the saved web
 * pages and PDFs). Sources that are gone leave the index. Returns the index.
 */
export async function updateIndex(session: Session, plugin: AskPlugin, again: boolean, onProgress: (progress: IndexProgress) => void, stopped: () => boolean): Promise<AskIndex> {
  const old = again ? emptyIndex(plugin.name) : await loadIndex(session, plugin.name);
  const sources = sourcesOf(session);
  const keep: { source: Source; first: number; count: number; sig: string }[] = [];
  const todo: { source: Source; text: string; sig: string }[] = [];
  let read = 0;
  const toRead = sources.filter((source) => source.kind !== "text" && (again || old.file.sources[source.key] === undefined)).length;
  for (const source of sources) {
    if (stopped()) throw new Error("Stopped.");
    const known = old.file.sources[source.key];
    if (source.kind !== "text" && !again && known !== undefined) {
      keep.push({ source, first: known.first, count: known.count, sig: known.sig });
      continue;
    }
    if (source.kind !== "text") {
      read += 1;
      onProgress({ label: `Reading saved pages and PDFs (${read} of ${toRead})`, done: read, total: toRead });
    }
    const text = await source.text();
    if (text === null || text.trim() === "") continue;
    const sig = source.sig ?? fingerprint(text);
    if (known !== undefined && known.sig === sig) keep.push({ source, first: known.first, count: known.count, sig });
    else todo.push({ source, text, sig });
  }

  // The new passages, embedded in parts.
  const fresh: { source: Source; sig: string; passages: AskPassage[] }[] = todo.map(({ source, text, sig }) => ({
    source,
    sig,
    passages: passagesOf(text).map((span) => ({ source: source.key, itemId: source.itemId, kind: source.kind, title: source.title, text: text.slice(span.start, span.end) })),
  }));
  const all = fresh.flatMap((entry) => entry.passages);
  let dims = old.file.dims;
  const freshVectors: Float32Array[] = [];
  for (let start = 0; start < all.length; start += BATCH) {
    if (stopped()) throw new Error("Stopped.");
    onProgress({ label: `Indexing passages (${Math.min(all.length, start + BATCH)} of ${all.length})`, done: start, total: all.length });
    const part = all.slice(start, start + BATCH);
    const reply = (await plugin.call("embed", { texts: part.map((passage) => passage.text), titles: part.map((passage) => passage.title), query: false })) as { dims?: unknown; vectors?: unknown } | null;
    if (typeof reply?.dims !== "number" || !Array.isArray(reply.vectors) || reply.vectors.length !== part.length) throw new Error("The plugin gave no vectors.");
    // Vectors of a different size (a new model): all sources again.
    if (dims !== 0 && dims !== reply.dims) return updateIndex(session, plugin, true, onProgress, stopped);
    dims = reply.dims;
    freshVectors.push(decodeVectors(reply.vectors as string[], dims));
  }

  // The new index: the kept passages (their old vectors), then the new ones.
  const file: AskIndexFile = { version: 1, plugin: plugin.name, dims, sources: {}, passages: [] };
  const keptCount = keep.reduce((sum, entry) => sum + entry.count, 0);
  const vectors = new Float32Array((keptCount + all.length) * dims);
  const words: (Set<string> | null)[] = [];
  let row = 0;
  for (const entry of keep) {
    file.sources[entry.source.key] = { sig: entry.sig, first: row, count: entry.count };
    for (let at = 0; at < entry.count; at += 1) {
      const passage = old.file.passages[entry.first + at]!;
      // The title can change (a rename): the passage keeps its text and vector.
      file.passages.push({ ...passage, title: entry.source.title });
      vectors.set(old.vectors.subarray((entry.first + at) * dims, (entry.first + at + 1) * dims), row * dims);
      words.push(old.words[entry.first + at] ?? null);
      row += 1;
    }
  }
  let freshRow = 0;
  const joined = new Float32Array(all.length * dims);
  let offset = 0;
  for (const part of freshVectors) {
    joined.set(part, offset);
    offset += part.length;
  }
  for (const entry of fresh) {
    file.sources[entry.source.key] = { sig: entry.sig, first: row, count: entry.passages.length };
    for (const passage of entry.passages) {
      file.passages.push(passage);
      vectors.set(joined.subarray(freshRow * dims, (freshRow + 1) * dims), row * dims);
      words.push(null);
      row += 1;
      freshRow += 1;
    }
  }
  const index: AskIndex = { file, vectors, words };
  memory.set(session, index);
  if (todo.length > 0 || keep.length !== Object.keys(old.file.sources).length || again) {
    onProgress({ label: "Saving the index", done: 1, total: 1 });
    try {
      await session.writeWebBytes(INDEX_BIN, vectorBytes(vectors));
      await session.writeWebFile(INDEX_JSON, JSON.stringify(file));
    } catch {
      // A read-only vault: the index stays in memory only (made again next time).
    }
  }
  return index;
}

/** A passage that an answer can cite: its number [n], where it is, and the text to find it there. */
export type Cited = { n: number; itemId: Id; kind: SourceKind; title: string; text: string; quote: string; score: number; open: boolean };

/** The document that is open now in the reader: its link object and its kind. Its passages come first. */
export type OpenDocument = { itemId: Id; kind: "web" | "pdf" };

/** The best passages for a question (`count`), numbered from 1. */
export async function findPassages(index: AskIndex, plugin: AskPlugin, question: string, count: number, openDocument: OpenDocument | null = null): Promise<Cited[]> {
  if (index.file.passages.length === 0) return [];
  const reply = (await plugin.call("embed", { texts: [question], titles: [null], query: true })) as { dims?: unknown; vectors?: unknown } | null;
  if (reply?.dims !== index.file.dims || !Array.isArray(reply.vectors) || reply.vectors.length !== 1) throw new Error("The plugin gave no vector for the question.");
  const questionVector = decodeVectors(reply.vectors as string[], index.file.dims);
  // The words of each passage, made once (the index keeps them in memory).
  index.file.passages.forEach((passage, at) => {
    if (index.words[at] == null) index.words[at] = wordsOf(`${passage.title} ${passage.text}`);
  });
  const isOpen = (row: number) => openDocument !== null && index.file.passages[row]!.itemId === openDocument.itemId && index.file.passages[row]!.kind === openDocument.kind;
  const ranked = rankPassages(index.vectors, index.file.dims, questionVector, wordsOf(question), index.words, index.file.passages.length);
  return pickPassages(ranked, isOpen, count).map(({ index: row, score }, at) => {
    const passage = index.file.passages[row]!;
    return { n: at + 1, itemId: passage.itemId, kind: passage.kind, title: passage.title, text: passage.text, quote: quoteOf(passage.text), score, open: isOpen(row) };
  });
}

/** The answer from the passages. `onPartial`: the text so far, while the plugin writes. */
export async function answerQuestion(plugin: AskPlugin, question: string, passages: readonly Cited[], options: Record<string, unknown>, onPartial: (text: string) => void): Promise<string> {
  const reply = (await plugin.call("answer", { question, passages: passages.map((passage) => ({ n: passage.n, title: passage.title, text: passage.text, open: passage.open })), options }, onPartial)) as { text?: unknown } | null;
  if (typeof reply?.text !== "string") throw new Error("The plugin gave no answer.");
  return reply.text;
}
