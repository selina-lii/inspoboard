// Apple Notes text on the clipboard (SPEC 7.5). Notes copies a note document: a protocol buffer with the text and its
// attribute runs. The backend takes it out of the clipboard archive (clipboard.rs); this file changes it to Markdown
// (a paste) and Markdown to it (a copy, so a paste in Notes keeps the styles).
// - Paragraph styles: Title "#", Heading "##", Subheading "###", Monospaced (a ``` block), lists ("*" bullet, "-"
//   dash, "1." numbered, "- [ ]" / "- [x]" check list), indent (two spaces a level), block quote ">".
// - Text styles: bold, italic, <u>underline</u>, ~~strikethrough~~, links, and the five Notes colors
//   (<span style="color: #…">). Attachments (pictures, tables) do not come with the text.
// The field numbers are those of the Notes format (they are not public; they come from what Notes copies).

import { GFM, parser as baseParser } from "@lezer/markdown";

/** The paragraph styles of Notes. A paragraph without a style is body text. */
const STYLE = { title: 0, heading: 1, subheading: 2, mono: 4, bullet: 100, dash: 101, number: 102, check: 103 } as const;

/** The Notes text colors (the "emphasis" of a run, 1 to 5) and the CSS color of each in the Markdown. */
export const NOTES_COLORS: readonly { name: string; css: string }[] = [
  { name: "purple", css: "#a855f7" },
  { name: "pink", css: "#ec4899" },
  { name: "orange", css: "#f97316" },
  { name: "mint", css: "#14b8a6" },
  { name: "blue", css: "#3b82f6" },
];

// --- Protocol buffer: the small part that this format uses (varints and length-delimited fields). ---

type Field = { field: number; value: number | Uint8Array };

function readVarint(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  let scale = 1;
  for (;;) {
    const byte = bytes[at];
    if (byte === undefined) throw new Error("The Notes text is cut off.");
    at += 1;
    value += (byte & 0x7f) * scale;
    scale *= 128;
    if (byte < 0x80) return [value, at];
  }
}

function readFields(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  while (at < bytes.length) {
    const [key, next] = readVarint(bytes, at);
    at = next;
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const [value, after] = readVarint(bytes, at);
      fields.push({ field, value });
      at = after;
    } else if (wire === 2) {
      const [length, start] = readVarint(bytes, at);
      fields.push({ field, value: bytes.subarray(start, start + length) });
      at = start + length;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else throw new Error("The Notes text has an unknown form.");
  }
  return fields;
}

const numberOf = (fields: Field[], field: number): number | undefined => {
  const found = fields.filter((entry) => entry.field === field).at(-1);
  return typeof found?.value === "number" ? found.value : undefined;
};
const bytesOf = (fields: Field[], field: number): Uint8Array | undefined => {
  const found = fields.filter((entry) => entry.field === field).at(-1);
  return found?.value instanceof Uint8Array ? found.value : undefined;
};

function varint(value: number): number[] {
  const out: number[] = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    out.push(byte);
  } while (value > 0);
  return out;
}
const numberField = (field: number, value: number): number[] => [...varint(field * 8), ...varint(value)];
const bytesField = (field: number, value: Uint8Array | number[]): number[] => [...varint(field * 8 + 2), ...varint(value.length), ...value];

// --- The document as paragraphs. ---

type Marks = { bold: boolean; italic: boolean; underline: boolean; strike: boolean; link: string | null; color: number };
type Span = { text: string } & Marks;
type Paragraph = { style: number; indent: number; done: boolean; quote: boolean; spans: Span[] };

const NO_MARKS: Marks = { bold: false, italic: false, underline: false, strike: false, link: null, color: 0 };
const sameMarks = (a: Marks, b: Marks) => a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.strike === b.strike && a.link === b.link && a.color === b.color;

/** The paragraphs of a Notes document. */
function readDocument(bytes: Uint8Array): Paragraph[] {
  const top = readFields(bytes);
  const text = new TextDecoder().decode(bytesOf(top, 2) ?? new Uint8Array());
  const paragraphs: Paragraph[] = [];
  let current: Span[] = [];
  let at = 0;
  const runs = top.filter((entry) => entry.field === 5 && entry.value instanceof Uint8Array).map((entry) => readFields(entry.value as Uint8Array));
  // Text after the last run (it has no attributes) counts as one more run.
  const covered = runs.reduce((sum, run) => sum + (numberOf(run, 1) ?? 0), 0);
  if (covered < text.length) runs.push([{ field: 1, value: text.length - covered }]);
  for (const run of runs) {
    const length = numberOf(run, 1) ?? 0;
    const piece = text.slice(at, at + length);
    at += length;
    const style = readFields(bytesOf(run, 2) ?? new Uint8Array());
    const weight = numberOf(run, 5) ?? 0;
    const link = bytesOf(run, 9);
    const marks: Marks = {
      bold: weight === 1 || weight === 3,
      italic: weight === 2 || weight === 3,
      underline: (numberOf(run, 6) ?? 0) !== 0,
      strike: (numberOf(run, 7) ?? 0) !== 0,
      link: link === undefined ? null : new TextDecoder().decode(link),
      color: numberOf(run, 14) ?? 0,
    };
    const parts = piece.split("\n");
    parts.forEach((part, index) => {
      // Attachments are an object mark in the text: they do not come with it.
      const clean = part.replaceAll("\uFFFC", "");
      if (clean !== "") current.push({ text: clean, ...marks });
      if (index === parts.length - 1) return;
      const checklist = readFields(bytesOf(style, 5) ?? new Uint8Array());
      paragraphs.push({
        style: numberOf(style, 1) ?? -1,
        indent: numberOf(style, 4) ?? 0,
        done: (numberOf(checklist, 2) ?? 0) !== 0,
        quote: (numberOf(style, 8) ?? 0) !== 0,
        spans: current,
      });
      current = [];
    });
  }
  if (current.length > 0) paragraphs.push({ style: -1, indent: 0, done: false, quote: false, spans: current });
  return paragraphs;
}

// --- Notes → Markdown ---

/**
 * Escapes the characters that would start Markdown marks in the text (only those: a backslash shows in the editor).
 * "_" inside a word is no mark in Markdown, and "<" is one only before a tag name.
 */
function escapeInline(text: string): string {
  return text
    .replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\")
    .replace(/([*`]|~~|<(?=[A-Za-z/]))/g, "\\$1")
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (match) => match.replace("_", "\\_"));
}

/** Markdown of the text of one paragraph. In headings, bold is the style itself: it is not marked. */
function inlineMarkdown(spans: Span[], inHeading: boolean): string {
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last !== undefined && sameMarks(last, span)) last.text += span.text;
    else merged.push({ ...span });
  }
  return merged
    .map((span) => {
      // Spaces stay outside the marks ("** a**" is not bold in Markdown).
      const [, before = "", core = "", after = ""] = /^(\s*)(.*?)(\s*)$/s.exec(span.text) ?? [];
      if (core === "") return span.text;
      let out = escapeInline(core);
      const bold = span.bold && !inHeading;
      if (bold && span.italic) out = `***${out}***`;
      else if (bold) out = `**${out}**`;
      else if (span.italic) out = `*${out}*`;
      if (span.strike) out = `~~${out}~~`;
      if (span.underline) out = `<u>${out}</u>`;
      const color = NOTES_COLORS[span.color - 1];
      if (color !== undefined) out = `<span style="color: ${color.css}">${out}</span>`;
      if (span.link !== null) out = `[${out}](${span.link.replace(/[()\s]/g, (char) => encodeURIComponent(char))})`;
      return before + out + after;
    })
    .join("");
}

/** A body line that would read as a Markdown block (a heading, a list, a quote) gets a backslash. */
function escapeLineStart(line: string): string {
  return /^(#{1,6}\s|[-+*]\s|\d+[.)]\s|>)/.test(line) ? `\\${line}` : line;
}

/** Markdown of a Notes document. */
export function notesToMarkdown(document: Uint8Array): string {
  const lines: string[] = [];
  const numbers: number[] = [];
  let inCode = false;
  for (const paragraph of readDocument(document)) {
    const quote = paragraph.quote ? "> " : "";
    if (paragraph.style === STYLE.mono) {
      if (!inCode) lines.push(`${quote}\`\`\``);
      inCode = true;
      lines.push(quote + paragraph.spans.map((span) => span.text).join(""));
      continue;
    }
    if (inCode) lines.push("```");
    inCode = false;
    const indent = "  ".repeat(paragraph.indent);
    // Numbered lists count on at each level; a different paragraph at that level starts again.
    if (paragraph.style === STYLE.number) {
      numbers.length = paragraph.indent + 1;
      numbers[paragraph.indent] = (numbers[paragraph.indent] ?? 0) + 1;
    } else numbers.length = paragraph.style >= STYLE.bullet ? paragraph.indent : 0;
    const heading = paragraph.style === STYLE.title || paragraph.style === STYLE.heading || paragraph.style === STYLE.subheading;
    const text = inlineMarkdown(paragraph.spans, heading);
    let line: string;
    if (paragraph.style === STYLE.title) line = `# ${text}`;
    else if (paragraph.style === STYLE.heading) line = `## ${text}`;
    else if (paragraph.style === STYLE.subheading) line = `### ${text}`;
    else if (paragraph.style === STYLE.bullet) line = `${indent}* ${text}`;
    else if (paragraph.style === STYLE.dash) line = `${indent}- ${text}`;
    else if (paragraph.style === STYLE.number) line = `${indent}${numbers[paragraph.indent]}. ${text}`;
    else if (paragraph.style === STYLE.check) line = `${indent}- [${paragraph.done ? "x" : " "}] ${text}`;
    else line = escapeLineStart(text);
    lines.push(heading && text === "" ? "" : quote + line);
  }
  if (inCode) lines.push("```");
  // The empty lines at the start and at the end of a copy do not come with it.
  while (lines[0]?.trim() === "") lines.shift();
  while (lines.at(-1)?.trim() === "") lines.pop();
  return lines.join("\n");
}

// --- Markdown → Notes ---

const markdownParser = baseParser.configure(GFM);
type TreeNode = ReturnType<typeof markdownParser.parse>["topNode"];

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/** The text pieces of one line of Markdown, with their marks. */
function inlineSpans(source: string): Span[] {
  const spans: Span[] = [];
  const html: { underline: number; colors: number[] } = { underline: 0, colors: [] };
  const push = (text: string, marks: Marks) => {
    if (text === "") return;
    const full: Marks = { ...marks, underline: marks.underline || html.underline > 0, color: html.colors.at(-1) ?? 0 };
    const last = spans.at(-1);
    if (last !== undefined && sameMarks(last, full)) last.text += text;
    else spans.push({ text, ...full });
  };
  const tree = markdownParser.parse(source);
  const walk = (node: TreeNode, marks: Marks) => {
    let at = node.from;
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      push(source.slice(at, child.from), marks);
      at = child.to;
      const name = child.name;
      const text = source.slice(child.from, child.to);
      if (name === "StrongEmphasis") walk(child, { ...marks, bold: true });
      else if (name === "Emphasis") walk(child, { ...marks, italic: true });
      else if (name === "Strikethrough") walk(child, { ...marks, strike: true });
      else if (name === "Link") {
        const url = child.getChild("URL");
        const target = url === null ? "" : source.slice(url.from, url.to);
        // Only web and mail links go to Notes; links to items of the vault become plain text.
        walk(child, { ...marks, link: /^(https?|mailto):/i.test(target) ? target : marks.link });
      } else if (name === "Image") {
        const alt = /^!\[([^\]]*)\]/.exec(text)?.[1] ?? "";
        push(alt, marks);
      } else if (name === "InlineCode") {
        push(text.replace(/^`+|`+$/g, ""), marks);
      } else if (name === "Escape") push(text.slice(1), marks);
      else if (name === "Entity") push(ENTITIES[text.slice(1, -1)] ?? text, marks);
      else if (name === "HTMLTag") {
        const tag = /^<(\/?)(\w+)([^>]*)>$/.exec(text);
        if (tag === null) push(text, marks);
        else if (tag[2]!.toLowerCase() === "u") html.underline = Math.max(0, html.underline + (tag[1] === "/" ? -1 : 1));
        else if (tag[2]!.toLowerCase() === "span") {
          if (tag[1] === "/") html.colors.pop();
          else {
            const css = /color:\s*([#\w]+)/i.exec(tag[3] ?? "")?.[1]?.toLowerCase() ?? "";
            html.colors.push(NOTES_COLORS.findIndex((color) => color.css === css || color.name === css) + 1);
          }
        }
      } else if (/Mark$|^URL$|^LinkTitle$|^LinkLabel$/.test(name)) {
        // Marks of the Markdown itself: not text.
      } else walk(child, marks);
    }
    push(source.slice(at, node.to), marks);
  };
  for (let block = tree.topNode.firstChild; block !== null; block = block.nextSibling) walk(block, NO_MARKS);
  return spans;
}

function randomId(): Uint8Array {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** A Notes document of Markdown text. Each line is a paragraph, as in the editor. */
export function markdownToNotes(markdown: string): Uint8Array {
  let text = "";
  const runs: number[][] = [];
  let fence: string | null = null;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    let line = raw;
    let quote = false;
    while (/^ {0,3}>/.test(line)) {
      quote = true;
      line = line.replace(/^ {0,3}> ?/, "");
    }
    const fenceMark = /^ {0,3}(```+|~~~+)/.exec(line)?.[1];
    if (fenceMark !== undefined && (fence === null || fenceMark.startsWith(fence))) {
      fence = fence === null ? fenceMark : null;
      continue;
    }
    let style = -1;
    let indent = 0;
    let done = false;
    let spans: Span[];
    if (fence !== null) {
      style = STYLE.mono;
      spans = line === "" ? [] : [{ text: line, ...NO_MARKS }];
    } else {
      const heading = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+\s*)?$/.exec(line);
      const list = /^(\s*)([-+*]|\d+[.)])\s+(\[([ xX])\]\s+)?(.*)$/.exec(line);
      if (heading !== null) {
        style = heading[1]!.length === 1 ? STYLE.title : heading[1]!.length === 2 ? STYLE.heading : STYLE.subheading;
        line = heading[2]!;
      } else if (list !== null) {
        indent = Math.floor(list[1]!.replace(/\t/g, "  ").length / 2);
        const marker = list[2]!;
        if (list[3] !== undefined) {
          style = STYLE.check;
          done = list[4] !== " ";
        } else style = marker === "*" ? STYLE.bullet : /\d/.test(marker) ? STYLE.number : STYLE.dash;
        line = list[5]!;
      }
      spans = line.trim() === "" ? [] : inlineSpans(line);
    }
    const paragraph: number[] = [];
    if (style !== -1) paragraph.push(...numberField(1, style));
    if (style >= STYLE.bullet) paragraph.push(...numberField(3, 1));
    if (indent > 0) paragraph.push(...numberField(4, indent));
    if (style === STYLE.check) paragraph.push(...bytesField(5, [...bytesField(1, randomId()), ...numberField(2, done ? 1 : 0)]));
    if (quote) paragraph.push(...numberField(8, 1));
    paragraph.push(...bytesField(9, randomId()));
    if (spans.length === 0) spans = [{ text: "", ...NO_MARKS }];
    spans[spans.length - 1]!.text += "\n";
    for (const span of spans) {
      text += span.text;
      const run = [...numberField(1, span.text.length), ...bytesField(2, paragraph)];
      const weight = (span.bold ? 1 : 0) + (span.italic ? 2 : 0);
      if (weight > 0) run.push(...numberField(5, weight));
      if (span.underline) run.push(...numberField(6, 1));
      if (span.strike) run.push(...numberField(7, 1));
      if (span.link !== null) run.push(...bytesField(9, new TextEncoder().encode(span.link)));
      if (span.color > 0) run.push(...numberField(14, span.color));
      runs.push(run);
    }
  }
  return new Uint8Array([...bytesField(2, new TextEncoder().encode(text)), ...runs.flatMap((run) => bytesField(5, run))]);
}
