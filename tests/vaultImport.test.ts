import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeOp } from "../src/core/commands";
import { decodeVault, encodeVault, FORMAT_VERSION } from "../src/core/format";
import { GraphIndex } from "../src/core/graph";
import { Session } from "../src/io/session";
import { parseReport, reportHtml, reportVault } from "../scripts/import/eventpilot";
import { FakeBackend } from "./fakeBackend";
import { readTestVault, ROOT } from "./helpers";

const REPORT = join(import.meta.dirname, "fixtures", "eventpilot-report.html");

describe("EventPilot report", () => {
  it("reads posters, talks, sessions, speakers, bookmarks, and notes", () => {
    const entries = parseReport(reportHtml(readFileSync(REPORT)));
    expect(entries.map((entry) => entry.kind)).toEqual(["poster", "poster", "session", "talk", "speaker"]);
    const [first, second] = entries;
    expect(first).toMatchObject({ board: "A1", title: "Lighthouse cells guide small dogs home", when: "Sun., Nov. 15, 2026 11 a.m. - 12 p.m.", day: "2026-11-15", bookmarked: true, lines: ["Ada Example, Bo Sample"] });
    expect(first!.notes).toEqual(["Cells fire near the harbor.\nAsk about the fog task & the bell."]);
    expect(first!.url).toBe("https://eppro02.ativ.me/web/index.php?page=Session&project=TEST&id=P100");
    expect(second).toMatchObject({ board: "B2", day: "2026-11-16", bookmarked: false, notes: ["Not there"] });
    expect(entries[4]).toMatchObject({ title: "Eve Pretend", lines: ["PhD", "Harbor Institute;Dock Lab"] });
  });

  it("makes a vault with no problems: one page for each entry, in day columns", () => {
    const files = reportVault(parseReport(reportHtml(readFileSync(REPORT))), { name: "Test meeting", source: "a test", now: "2026-11-19T00:00:00.000Z" });
    const decoded = decodeVault(files);
    expect(decoded.problems).toEqual([]);
    const graph = new GraphIndex(decoded.store);
    const names = graph.childrenOf(decoded.meta!.root).map((place) => decoded.store.get("items", place.to)!);
    const poster = names.find((item) => item.name === "Lighthouse cells guide small dogs home")!;
    expect(poster).toMatchObject({ subtitle: "A1 · 11 a.m. - 12 p.m.", date: "2026-11-15" });
    expect(decoded.store.get("texts", poster.id)!.body).toContain("## Notes\n\nCells fire near the harbor.");
    expect(names.filter((item) => graph.homeOf(item.id)?.view === "group").map((item) => item.name).sort()).toEqual(["Posters · Monday, Nov 16 (1)", "Posters · Sunday, Nov 15 (1)", "Speakers (1)", "Talks and sessions (2)"]);
    // Gray: only "Not there".
    const gray = names.find((item) => item.name === "Sardines and the sense of smell")!;
    expect(graph.homeOf(gray.id)!.color).toBe("#8e8e93");
  });
});

describe("import a vault into another (SPEC 8.2)", () => {
  async function setup() {
    const other = decodeVault(reportVault(parseReport(reportHtml(readFileSync(REPORT))), { name: "Test meeting", source: "a test" }));
    const store = other.store;
    const graph = new GraphIndex(store);
    const root = other.meta!.root;
    // An item in the trash of the other vault, and a saved page of one of its items.
    const victim = graph.childrenOf(root).find((place) => store.get("items", place.to)?.name === "Rope coils as memory sites")!.to;
    const linked = graph.childrenOf(root).find((place) => store.get("items", place.to)?.name === "Sardines and the sense of smell")!.to;
    // In the trash: the item has no card (and the trash marks).
    const card = graph.homeOf(victim)!;
    store.write([makeOp("links", card.id, card, null), makeOp("items", victim, store.get("items", victim)!, { ...store.get("items", victim)!, trashed: "2026-11-19T00:00:00.000Z", trashedFrom: { board: root, x: card.x, y: card.y, w: card.w, h: card.h, view: card.view } })]);
    const backend = new FakeBackend(readTestVault());
    backend.folders.set("/other", { files: Object.fromEntries(encodeVault(store, { format: FORMAT_VERSION, root })), web: { [`web/${linked}.pdf`]: "%PDF", [`marks/${linked}.json`]: "[]" } });
    const session = await Session.open(backend, "/vault");
    return { backend, session, linked, otherItems: store.count("items") };
  }

  it("adds the other root board as one card, with new IDs, and leaves its trash out", async () => {
    const { backend, session, linked, otherItems } = await setup();
    const before = session.store.count("items");
    backend.nextFolder = "/other";
    const result = await session.importFolder(ROOT, 500, 40);
    if (result === null || "problem" in result) throw new Error(String(result && result.problem));
    session.history.run(result.command);
    expect(session.store.get("items", result.rootId)!.name).toBe("Test meeting");
    expect(session.graph.homeOf(result.rootId)).toMatchObject({ from: ROOT, x: 500, y: 40 });
    expect(result.left).toBe(1);
    expect(session.store.count("items")).toBe(before + otherItems - 1);
    expect([...session.store.all("items")].some((item) => item.name === "Rope coils as memory sites")).toBe(false);
    // Saved page and marks: under the new ID of their item.
    expect(result.files).toBe(2);
    const newId = [...session.store.all("items")].find((item) => item.name === "Sardines and the sense of smell")!.id;
    expect(newId).not.toBe(linked);
    expect(backend.web.get(`web/${newId}.pdf`)).toBe("%PDF");
    expect(result.backup).toMatch(/_before-import$/);
    // One undo removes all of it.
    session.history.undo();
    expect(session.store.count("items")).toBe(before);
  });

  it("refuses the open vault itself, and a folder that is not a vault", async () => {
    const { backend, session } = await setup();
    backend.nextFolder = "/vault/";
    expect(await session.importFolder(ROOT, 0, 0)).toEqual({ problem: "Choose a folder outside the open vault." });
    backend.nextFolder = "/nothing";
    await expect(session.importFolder(ROOT, 0, 0)).rejects.toThrow("no vault.json");
    backend.nextFolder = null;
    expect(await session.importFolder(ROOT, 0, 0)).toBeNull();
  });

  it("names the card after the folder if the other root is named Home", async () => {
    const { backend, session } = await setup();
    const files = readTestVault();
    const items = files.get("table/items.jsonl")!.replace('"name":"Inspoboard"', '"name":"Home"');
    backend.folders.set("/Users/x/Garden notes", { files: { ...Object.fromEntries(files), "table/items.jsonl": items } });
    backend.nextFolder = "/Users/x/Garden notes";
    const result = await session.importFolder(ROOT, 0, 0);
    if (result === null || "problem" in result) throw new Error("no import");
    session.history.run(result.command);
    expect(session.store.get("items", result.rootId)!.name).toBe("Garden notes");
  });
});
