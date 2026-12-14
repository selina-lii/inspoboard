// "Ask the vault" (SPEC 7.18): the parts with no I/O. The passages of a text, the words of a text (for the word
// match), the ranking of passages for a question (meaning and words), and the index file format.
// - Meaning: the plugin gives a unit vector for each passage and for the question (method "embed"); the dot product
//   is the cosine. Words: the share of the question words that are in the passage. The score mixes the two.
// - The index: index.json (sources, passages, their texts) and index.bin (the vectors, f32, one row per passage).

/** A passage of a source text: its place in the text (UTF-16 indexes, end not included). */
export type Span = { start: number; end: number };

/** The longest passage (characters), and the text that two passages next to each other share. */
export const PASSAGE_SIZE = 900;
export const PASSAGE_OVERLAP = 150;

/**
 * The passages of a text. A passage ends at a paragraph end, else at a sentence end, else at a space, near
 * PASSAGE_SIZE. The next passage starts a little before (PASSAGE_OVERLAP), at a word start. Empty text: none.
 */
export function passagesOf(text: string, size = PASSAGE_SIZE, overlap = PASSAGE_OVERLAP): Span[] {
  const spans: Span[] = [];
  let start = skipSpace(text, 0);
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) end = breakBefore(text, start, end);
    const trimmed = trimEnd(text, start, end);
    if (trimmed > start) spans.push({ start, end: trimmed });
    if (end >= text.length) break;
    // The next start: some characters before the end, at a word start (never before or at this start).
    let next = Math.max(start + 1, end - overlap);
    while (next < end && !/\s/.test(text[next - 1] ?? " ")) next += 1;
    start = skipSpace(text, next);
  }
  return spans;
}

/** The best end of a passage at or before `end` (not before half of the passage). */
function breakBefore(text: string, start: number, end: number): number {
  const half = start + Math.floor((end - start) / 2);
  const slice = text.slice(half, end);
  const paragraph = slice.lastIndexOf("\n\n");
  if (paragraph >= 0) return half + paragraph + 2;
  const sentence = Math.max(...[". ", "? ", "! ", "。", "？", "！", ".\n", "\n"].map((mark) => {
    const at = slice.lastIndexOf(mark);
    return at < 0 ? -1 : at + mark.length;
  }));
  if (sentence > 0) return half + sentence;
  const space = slice.lastIndexOf(" ");
  return space > 0 ? half + space + 1 : end;
}

function skipSpace(text: string, at: number): number {
  while (at < text.length && /\s/.test(text[at]!)) at += 1;
  return at;
}

function trimEnd(text: string, start: number, end: number): number {
  while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
  return end;
}

/** Common English words: no use for a word match. */
const STOP = new Set("a an and are as at be but by can did do does for from had has have how i if in into is it its me my of on or so than that the their them then there these they this to was we were what when where which who why will with you your".split(" "));

/**
 * The words of a text, for the word match: words of letters or digits (lower case, at least 2 characters, not common
 * English words), and for Chinese and Japanese text each pair of characters next to each other (and a single
 * character alone).
 */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    const runs = word.split(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)/u);
    runs.forEach((run, index) => {
      if (run === "") return;
      if (index % 2 === 1) {
        if (run.length === 1) words.add(run);
        for (let at = 0; at + 1 < run.length; at += 1) words.add(run.slice(at, at + 2));
      } else if (run.length >= 2 && !STOP.has(run)) words.add(run);
    });
  }
  return words;
}

/** The share (0–1) of the question words that are in a passage. */
export function wordScore(question: ReadonlySet<string>, passage: ReadonlySet<string>): number {
  if (question.size === 0) return 0;
  let found = 0;
  for (const word of question) if (passage.has(word)) found += 1;
  return found / question.size;
}

/** The weight of the word match in the score (the rest is the meaning match). */
export const WORD_WEIGHT = 0.3;

/**
 * The best passages for a question: the indexes of the `count` passages with the highest score, best first. `vectors`:
 * one row of `dims` values per passage (unit length). `question`: the vector of the question. `words`: the words of
 * each passage (wordsOf), or null (no word match).
 */
export function rankPassages(vectors: Float32Array, dims: number, question: Float32Array, questionWords: ReadonlySet<string>, words: readonly (ReadonlySet<string> | null)[], count: number): { index: number; score: number }[] {
  const rows = dims === 0 ? 0 : Math.floor(vectors.length / dims);
  const scored: { index: number; score: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    let dot = 0;
    const base = row * dims;
    for (let at = 0; at < dims; at += 1) dot += vectors[base + at]! * question[at]!;
    const passageWords = words[row] ?? null;
    const score = (1 - WORD_WEIGHT) * dot + WORD_WEIGHT * (passageWords === null ? 0 : wordScore(questionWords, passageWords));
    scored.push({ index: row, score });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, count);
}

/**
 * The passages for an answer, from all passages ranked best first. Passages of the open document (`isOpen`) come
 * first: its first passage (title, abstract), then its best ones (at most half of `count`). The rest is the best others.
 */
export function pickPassages<T extends { index: number }>(ranked: readonly T[], isOpen: (index: number) => boolean, count: number): T[] {
  const open = ranked.filter((entry) => isOpen(entry.index));
  const first = open.reduce<T | null>((best, entry) => (best === null || entry.index < best.index ? entry : best), null);
  const openPicked = first === null ? [] : [first, ...open.filter((entry) => entry !== first)].slice(0, Math.max(1, Math.floor(count / 2)));
  const others = ranked.filter((entry) => !openPicked.includes(entry)).slice(0, count - openPicked.length);
  return [...openPicked, ...others];
}

/** A source of passages: an item text, or the saved web page or PDF of a link object. */
export type SourceKind = "text" | "web" | "pdf";

/** The index file (index.json). The vectors of `passages[i]` are row i of index.bin. */
export type AskIndexFile = {
  version: 1;
  /** The plugin and the size of its vectors: another plugin or size makes the index again. */
  plugin: string;
  dims: number;
  /** For each source (key: kind + ":" + item ID): its fingerprint, and its first passage and number of passages. */
  sources: Record<string, { sig: string; first: number; count: number }>;
  /** The passages, in the order of the vectors. */
  passages: AskPassage[];
};

export type AskPassage = { source: string; itemId: string; kind: SourceKind; title: string; text: string };

export const sourceKey = (kind: SourceKind, itemId: string) => `${kind}:${itemId}`;

/** A short fingerprint of a text (FNV-1a, 32 bits, and the length): a change of the text gives a new one. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}-${text.length}`;
}

/** The vectors of a reply of "embed" (base64 of little-endian f32 values), in one array. */
export function decodeVectors(encoded: readonly string[], dims: number): Float32Array {
  const out = new Float32Array(encoded.length * dims);
  encoded.forEach((value, row) => {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    if (bytes.length !== dims * 4) throw new Error(`A vector has ${bytes.length / 4} values, not ${dims}.`);
    const view = new DataView(bytes.buffer);
    for (let at = 0; at < dims; at += 1) out[row * dims + at] = view.getFloat32(at * 4, true);
  });
  return out;
}

/** index.bin: the vectors as little-endian f32 values. */
export function vectorBytes(vectors: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(vectors.length * 4);
  const view = new DataView(bytes.buffer);
  vectors.forEach((value, at) => view.setFloat32(at * 4, value, true));
  return bytes;
}

export function bytesVectors(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  const out = new Float32Array(Math.floor(buffer.byteLength / 4));
  for (let at = 0; at < out.length; at += 1) out[at] = view.getFloat32(at * 4, true);
  return out;
}

/** The parts of an answer: plain text, and citations ([2], [1][3]) of passage numbers. */
export type AnswerPart = { text: string } | { cite: number };

export function answerParts(text: string): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[(\d{1,3})\]/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ cite: Number(match[1]) });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** A short exact part of a passage to find it in its page: its first words (at most `words`), as they are in the text. */
export function quoteOf(text: string, words = 10): string {
  const match = text.trim().match(new RegExp(`^(?:\\S+\\s+){0,${words - 1}}\\S+`, "u"));
  return match?.[0] ?? text.trim();
}
