// One-time bridge: an EventPilot conference report ("Your latest notes, bookmarks, and personal activity", the daily
// email of a conference app such as the SfN meeting app) becomes a new vault. Open the vault in the app, or import it
// into another vault (right-click the board → "Import a vault or bundle here…", SPEC 8.2).
//
// Input: the email saved from the web browser as one file (.mhtml, "Save Page As… → Webpage, Single File"), or as .html.
// Output: a NEW vault folder. The script never writes into a folder that exists.
//
//   npx rolldown scripts/import/eventpilot.ts --platform node --format esm -o <scratch>/eventpilot.mjs
//   node <scratch>/eventpilot.mjs "<report.mhtml>" "<new vault folder>" ["<board name>"]
//
// The vault: one board (the root) with a column for each day of posters (in time order), a column of talks and
// sessions, and a column of speakers. Each entry is a page: its name is the title, its subtitle the poster board and
// the time, its text the authors, a link to the entry in EventPilot, and the notes. Entries with notes are blue; a
// note that says that the presenter was not there makes the card gray.

import { createItemOnBoard, type ActionContext } from "../../src/core/actions";
import { History, makeOp, type Command } from "../../src/core/commands";
import { encodeVault, FORMAT_VERSION, type VaultFiles } from "../../src/core/format";
import { GraphIndex } from "../../src/core/graph";
import { createGroupShape } from "../../src/core/groupShapes";
import { newId } from "../../src/core/ids";
import { Store } from "../../src/core/store";
import type { Id, ItemRecord } from "../../src/core/types";

export type EntryKind = "poster" | "talk" | "session" | "speaker";

export type ReportEntry = {
  kind: EntryKind;
  title: string;
  /** Poster board ("KK31"). */
  board?: string;
  /** The lines under the title (authors, affiliation, a short description, or a speaker's degree and place). */
  lines: string[];
  /** The poster time as the report shows it ("Sun., Nov. 15, 2026 10 - 11 a.m."). */
  when?: string;
  /** The day of a poster (YYYY-MM-DD). */
  day?: string;
  url?: string;
  bookmarked: boolean;
  notes: string[];
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") return String.fromCodePoint(name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .trim();
}

/** The HTML of the report: the HTML part of an .mhtml file (quoted-printable, UTF-8), or the file itself. */
export function reportHtml(bytes: Uint8Array): string {
  const raw = new TextDecoder("latin1").decode(bytes);
  const boundary = /boundary="([^"]+)"/.exec(raw.slice(0, 4000))?.[1];
  if (boundary === undefined) return new TextDecoder("utf-8").decode(bytes);
  for (const part of raw.split(`--${boundary}`)) {
    const split = part.search(/\r?\n\r?\n/);
    if (split < 0) continue;
    const head = part.slice(0, split);
    if (!/content-type:\s*text\/html/i.test(head)) continue;
    let body = part.slice(split).replace(/^\r?\n\r?\n/, "");
    if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) {
      body = body.replace(/=\r?\n/g, "");
      const out: number[] = [];
      for (let at = 0; at < body.length; at += 1) {
        const hex = body[at] === "=" ? body.slice(at + 1, at + 3) : "";
        if (/^[0-9A-F]{2}$/i.test(hex)) {
          out.push(parseInt(hex, 16));
          at += 2;
        } else out.push(body.charCodeAt(at) & 0xff);
      }
      return new TextDecoder("utf-8").decode(new Uint8Array(out));
    }
    return new TextDecoder("utf-8").decode(Uint8Array.from(body, (ch) => ch.charCodeAt(0) & 0xff));
  }
  throw new Error("The file has no HTML part.");
}

const MONTHS: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, June: 6, Jun: 6, July: 7, Jul: 7, Aug: 8, Sept: 9, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

/** "Sun., Nov. 15, 2026 10 - 11 a.m." → "2026-11-15". */
function dayOf(when: string): string | undefined {
  const match = /([A-Z][a-z]+)\.? (\d{1,2}), (\d{4})/.exec(when);
  const month = match === null ? undefined : MONTHS[match[1]!];
  if (match === null || month === undefined) return undefined;
  return `${match[3]}-${String(month).padStart(2, "0")}-${match[2]!.padStart(2, "0")}`;
}

/** The entries of the report, in its order. Each entry is one card of the email (a table with a white frame). */
export function parseReport(html: string): ReportEntry[] {
  const entries: ReportEntry[] = [];
  // The section bars ("Sessions", "Author", "Media") and the cards, in document order.
  const marks = [...html.matchAll(/font-size:18px;line-height:1.3;font-weight:600">([^<]*)<|<table style="width:100%;max-width:640px;margin:0 auto 12px auto/g)];
  let section = "";
  marks.forEach((mark, index) => {
    if (mark[1] !== undefined) {
      section = textOf(mark[1]);
      return;
    }
    const end = marks[index + 1]?.index ?? html.length;
    // The card ends with its last table: the start of a section bar after it is not part of it.
    const slice = html.slice(mark.index, end);
    const card = slice.slice(0, slice.lastIndexOf("</table>") + 8);
    const url = /href="(https:\/\/[^"]*ativ\.me[^"]*)"/.exec(card)?.[1];
    const notes = [...card.matchAll(/alt="note">[\s\S]*?<div>([\s\S]*?)<\/div>/g)].map((match) => textOf(match[1]!)).filter((note) => note !== "");
    const bookmarked = card.includes('alt="bookmark"');
    if (section === "Author") {
      // A speaker: initials, the name, then degree and places, then "View profile".
      const parts = textOf(card.replace(/<\/(div|td|p)>/g, "\n")).split("\n").filter((line) => line !== "" && line !== "View profile");
      const name = parts.find((line, at) => at > 0 && !/^[A-Z]{1,3}$/.test(line)) ?? parts[0] ?? "";
      entries.push({ kind: "speaker", title: name, lines: parts.slice(parts.indexOf(name) + 1), url: url === undefined ? undefined : decodeEntities(url), bookmarked, notes });
      return;
    }
    if (section !== "Sessions") return;
    const titleHtml = /font-size:15px[^>]*>([\s\S]*?)<\/td>/.exec(card)?.[1];
    if (titleHtml === undefined) return;
    const fullTitle = textOf(titleHtml);
    const lines = [...card.matchAll(/<div style="font-size:13px;line-height:1.4[^"]*">([\s\S]*?)<\/div>/g)].map((match) => textOf(match[1]!)).filter((line) => line !== "");
    const board = /^\[Board ([^\]]+)\]\s*/.exec(fullTitle);
    const id = url === undefined ? "" : (/[?&]id=([^&]+)/.exec(decodeEntities(url))?.[1] ?? "");
    const entry: ReportEntry = { kind: board !== null ? "poster" : id.startsWith("S") ? "session" : "talk", title: board !== null ? fullTitle.slice(board[0].length) : fullTitle, lines, url: url === undefined ? undefined : decodeEntities(url), bookmarked, notes };
    if (board !== null) entry.board = board[1];
    // "Presenter at Poster: Sun., Nov. 15, 2026 10 - 11 a.m.*H. PARK": the time, then the presenter (cut short).
    const timeLine = lines.findIndex((line) => line.startsWith("Presenter at Poster:"));
    if (timeLine >= 0) {
      const when = /^Presenter at Poster:\s*(.*?\d{4}\s+[\d:]+(?:\s*[ap]\.m\.)?\s*-\s*[\d:]+\s*[ap]\.m\.)/.exec(lines[timeLine]!)?.[1];
      if (when !== undefined) {
        entry.when = when;
        entry.day = dayOf(when);
      }
      lines.splice(timeLine, 1);
    }
    entries.push(entry);
  });
  return entries;
}

const BLUE = "#64d2ff";
const GRAY = "#8e8e93";
/** A note that only says that nobody presented. */
const ABSENT = /^(presenter )?not there$|^no presenter$/i;

/** The text of an entry page (Markdown). */
function entryBody(entry: ReportEntry): string {
  const head: string[] = [];
  if (entry.board !== undefined || entry.when !== undefined) head.push([entry.board !== undefined ? `Board ${entry.board}` : "", entry.when ?? ""].filter(Boolean).join(" · "));
  head.push(...entry.lines.map((line) => line.replace(/\n+/g, " ")));
  if (entry.url !== undefined) head.push(`[Open in EventPilot](${entry.url})`);
  const parts = [head.join("\n\n")];
  if (entry.notes.length > 0) parts.push(`## Notes\n\n${entry.notes.join("\n\n")}`);
  return `${parts.join("\n\n")}\n`;
}

function dayLabel(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

/** A new vault with the report on its root board. */
export function reportVault(entries: readonly ReportEntry[], options: { name: string; source: string; now?: string }): VaultFiles {
  const now = options.now ?? new Date().toISOString();
  const store = new Store();
  const graph = new GraphIndex(store);
  const context: ActionContext = { store, graph, newId, now: () => now };
  const history = new History(store);
  const run = (command: Command) => history.run(command);
  const update = (id: Id, change: Partial<ItemRecord>) => run({ label: "change", ops: [makeOp("items", id, store.get("items", id)!, { ...store.get("items", id)!, ...change })] });
  const root = newId();
  run({ label: "root", ops: [makeOp("items", root, null, { id: root, name: options.name, created: now }), makeOp("texts", root, null, { id: root, body: "" })] });

  const COLUMN = 360;
  const ROW = 64;
  const TOP = 120;
  const columns: { title: string; entries: ReportEntry[] }[] = [];
  const days = [...new Set(entries.filter((entry) => entry.kind === "poster").map((entry) => entry.day ?? ""))].sort();
  for (const day of days) columns.push({ title: day === "" ? "Posters" : `Posters · ${dayLabel(day)}`, entries: entries.filter((entry) => entry.kind === "poster" && (entry.day ?? "") === day) });
  const talks = entries.filter((entry) => entry.kind === "talk" || entry.kind === "session");
  if (talks.length > 0) columns.push({ title: "Talks and sessions", entries: talks });
  const speakers = entries.filter((entry) => entry.kind === "speaker");
  if (speakers.length > 0) columns.push({ title: "Speakers", entries: speakers });

  const withNotes = entries.filter((entry) => entry.notes.length > 0).length;
  const bookmarks = entries.filter((entry) => entry.bookmarked).length;
  const about = createItemOnBoard(context, {
    boardId: root,
    view: "note",
    x: 0,
    y: -40,
    body: `Imported from ${options.source}: ${entries.length} entries, ${bookmarks} bookmarked, ${withNotes} with notes.\nBlue: with notes. Gray: the presenter was not there.`,
    size: { w: 2 * COLUMN - 40, h: 100 },
  });
  run(about.command);

  columns.forEach((column, index) => {
    const x = index * COLUMN;
    column.entries.forEach((entry, row) => {
      const absent = entry.notes.length > 0 && entry.notes.every((note) => ABSENT.test(note.trim()));
      const made = createItemOnBoard(context, {
        boardId: root,
        view: "page",
        x: x + 20,
        y: TOP + 44 + row * ROW,
        name: entry.title,
        body: entryBody(entry),
        color: absent ? GRAY : entry.notes.length > 0 ? BLUE : undefined,
        size: { w: 320, h: 320 },
      });
      run(made.command);
      // The second line of the folded card: the board and the time of a poster, the authors of a talk, the place of
      // a speaker. A session has none (its line is a cut description).
      const line = entry.kind === "poster" ? [entry.board, entry.when?.replace(/^.*?\d{4}\s*/, "")].filter(Boolean).join(" · ") : entry.kind === "speaker" ? (entry.lines[entry.lines.length - 1]?.split(";")[0] ?? "") : entry.kind === "talk" ? (entry.lines[0] ?? "") : "";
      const subtitle = line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
      update(made.itemId, { ...(subtitle !== "" ? { subtitle } : {}), ...(entry.day !== undefined ? { date: entry.day } : {}) });
    });
    const frame = createGroupShape(context, { boardId: root, box: { x, y: TOP, w: COLUMN - 20, h: 60 + column.entries.length * ROW }, shape: "rect" });
    run(frame.command);
    update(frame.itemId, { name: `${column.title} (${column.entries.length})` });
  });
  return encodeVault(store, { format: FORMAT_VERSION, root });
}

async function main(): Promise<void> {
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { basename, dirname, join } = await import("node:path");
  const [input, output, name = "SfN 2026"] = process.argv.slice(2);
  if (input === undefined || output === undefined) throw new Error('Usage: node eventpilot.mjs "<report.mhtml>" "<new vault folder>" ["<board name>"]');
  if (existsSync(output)) throw new Error(`${output} exists. The script writes only a new folder.`);
  const entries = parseReport(reportHtml(readFileSync(input)));
  if (entries.length === 0) throw new Error("The file has no EventPilot entries.");
  const files = reportVault(entries, { name, source: `the EventPilot report "${basename(input)}"` });
  for (const [path, content] of files) {
    const file = join(output, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const count = (kind: EntryKind) => entries.filter((entry) => entry.kind === kind).length;
  console.log(`Wrote ${output}: ${count("poster")} posters, ${count("talk")} talks, ${count("session")} sessions, ${count("speaker")} speakers; ${entries.filter((entry) => entry.notes.length > 0).length} with notes.`);
}

if (typeof process !== "undefined" && process.argv[1]?.includes("eventpilot")) {
  main().catch((error: unknown) => {
    console.error(String(error instanceof Error ? error.message : error));
    process.exitCode = 1;
  });
}
