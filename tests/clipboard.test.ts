import { describe, expect, it } from "vitest";
import { copyCards, pasteCards } from "../src/core/clipboard";
import { createItemOnBoard, createReply, placeRecord } from "../src/core/actions";
import { referenceProblems } from "../src/core/validate";
import type { PlaceLink } from "../src/core/types";
import { createInside } from "../src/core/inside";
import { DATA_INTEGRITY, IDEAS, loadTestContext, RELATION, ROOT, STAR_STAMP, TOOL_RESEARCH } from "./helpers";

describe("copy and paste of cards", () => {
  it("copies small items, pages, and boards, not scribbles", () => {
    const context = loadTestContext();
    // p1: a page, p4: a note, p2: a board (it has a card on it), p5: a scribble.
    const cards = copyCards(context, ["p1a1a1a1a1a1", "p4d4d4d4d4d4", "p2b2b2b2b2b2", "p5e5e5e5e5e5"]);
    expect(cards.map((card) => card.item.id)).toEqual([TOOL_RESEARCH, DATA_INTEGRITY, IDEAS]);
    expect(cards[2]!.board).toBeDefined();
  });

  it("copies a board deeply: new items, cards, scribbles, links, and text links; references stay; one undo", () => {
    const context = loadTestContext();
    // On IDEAS: a sub-board with a note (a text link to DATA_INTEGRITY and a scribble), a reference card of TOOL_RESEARCH,
    // and a reference card of IDEAS itself.
    const sub = createItemOnBoard(context, { boardId: IDEAS, view: "note", x: 400, y: 0, name: "Sub" });
    context.history.run(sub.command);
    const inner = createItemOnBoard(context, { boardId: sub.itemId, view: "note", x: 0, y: 0, body: `See [it](item:${DATA_INTEGRITY}) and [rel](link:${RELATION}).` });
    context.history.run(inner.command);
    context.history.run(placeRecord(context, { boardId: sub.itemId, recordId: STAR_STAMP, view: "text", x: 5, y: 5, w: 40, h: 40 }).command);
    context.history.run(placeRecord(context, { boardId: IDEAS, recordId: TOOL_RESEARCH, view: "page", x: 0, y: 400, w: 240, h: 320 }).command);
    context.history.run(placeRecord(context, { boardId: sub.itemId, recordId: IDEAS, view: "note", x: 0, y: 300, w: 200, h: 160 }).command);
    const before = { items: [...context.store.all("items")].length, problems: referenceProblems(context.store, context.graph, ROOT).length };

    const [card] = copyCards(context, ["p2b2b2b2b2b2"]);
    const { command, placeIds } = pasteCards(context, [card!], ROOT, { x: 2000, y: 0 });
    context.history.run(command);
    const copy = (context.store.get("links", placeIds[0]!) as PlaceLink).to;
    expect(copy).not.toBe(IDEAS);
    expect(context.store.get("items", copy)!.name).toBe(context.store.get("items", IDEAS)!.name);
    // New: the board, DATA_INTEGRITY, Sub, and the inner note. TOOL_RESEARCH is a reference: not copied.
    expect([...context.store.all("items")].length).toBe(before.items + 4);
    expect(referenceProblems(context.store, context.graph, ROOT).length).toBe(before.problems);
    const children = context.graph.childrenOf(copy);
    const copiedSub = children.find((place) => context.store.get("items", place.to)?.name === "Sub")!.to;
    expect(copiedSub).not.toBe(sub.itemId);
    expect(context.graph.homeOf(copiedSub)!.from).toBe(copy);
    // The reference card of TOOL_RESEARCH shows the same item; the home of the copy stays on ROOT.
    expect(children.some((place) => place.to === TOOL_RESEARCH)).toBe(true);
    expect(context.graph.homeOf(copy)!.from).toBe(ROOT);
    const innerPlaces = context.graph.childrenOf(copiedSub);
    expect(innerPlaces.find((place) => place.view === "note" && place.to !== copy && context.store.has("items", place.to))).toBeDefined();
    expect(innerPlaces.some((place) => place.to === copy && place.ref === true)).toBe(true);
    // The scribble is a new stamp.
    const stamp = innerPlaces.find((place) => context.store.has("stamps", place.to))!;
    expect(stamp.to).not.toBe(STAR_STAMP);
    // The relation link between the two copied items is copied; the text links go to the copies.
    const copiedNote = innerPlaces.find((place) => place.view === "note" && place.to !== copy && context.store.has("items", place.to))!.to;
    const body = context.store.get("texts", copiedNote)!.body;
    const copiedData = context.graph.childrenOf(copy).find((place) => context.store.get("items", place.to)?.name === context.store.get("items", DATA_INTEGRITY)!.name)!.to;
    expect(copiedData).not.toBe(DATA_INTEGRITY);
    const copiedRelation = context.graph.relationsFrom(copy).find((link) => link.to === copiedData)!;
    expect(body).toBe(`See [it](item:${copiedData}) and [rel](link:${copiedRelation.id}).`);
    // The original does not change.
    expect(context.graph.childrenOf(IDEAS).some((place) => place.to === sub.itemId)).toBe(true);
    context.history.undo();
    expect([...context.store.all("items")].length).toBe(before.items);
  });

  it("pastes new items with the same name, text, and card, in one undo", () => {
    const context = loadTestContext();
    const cards = copyCards(context, ["p1a1a1a1a1a1", "p4d4d4d4d4d4"]);
    const { command, placeIds } = pasteCards(context, cards, IDEAS, { x: 1000, y: 500 });
    context.history.run(command);
    const places = placeIds.map((id) => context.store.get("links", id)!);
    const [page, note] = places.map((place) => (place.kind === "place" ? place : null));
    expect(page).toMatchObject({ from: IDEAS, view: "page", x: 1000, y: 500, w: 240, h: 320 });
    // The cards keep their places to each other.
    expect(note).toMatchObject({ view: "note", x: 1320, y: 740 });
    expect(page!.to).not.toBe(TOOL_RESEARCH);
    expect(context.store.get("items", page!.to)!.name).toBe(context.store.get("items", TOOL_RESEARCH)!.name);
    expect(context.store.get("texts", note!.to)!.body).toBe(context.store.get("texts", DATA_INTEGRITY)!.body);
    // A later change of the copy does not change the original.
    expect(context.store.get("texts", note!.to)).not.toBe(context.store.get("texts", DATA_INTEGRITY));
    context.history.undo();
    expect(placeIds.every((id) => !context.store.has("links", id))).toBe(true);
    expect(context.store.has("items", page!.to)).toBe(false);
  });

  it("makes a text link to a relation link plain text, keeps item links, and drops attachment fields", () => {
    const context = loadTestContext();
    const created = createItemOnBoard(context, { boardId: ROOT, view: "comment", x: 0, y: 0, body: "See [this](link:l5t8r2k9m3q6) and [that](item:k3f9a2m7q1xz).", on: TOOL_RESEARCH, quote: "x", author: "Bo" });
    context.history.run(created.command);
    const cards = copyCards(context, [created.placeId]);
    const { command, placeIds } = pasteCards(context, cards, ROOT, { x: 0, y: 0 });
    context.history.run(command);
    const place = context.store.get("links", placeIds[0]!)!;
    const copyId = place.kind === "place" ? place.to : "";
    expect(context.store.get("texts", copyId)!.body).toBe("See this and [that](item:k3f9a2m7q1xz).");
    const item = context.store.get("items", copyId)!;
    expect(item.author).toBe("Bo");
    expect(item.on).toBeUndefined();
    expect(item.quote).toBeUndefined();
  });

  it("copies a page with the small items inside it and their replies", () => {
    const context = loadTestContext();
    const comment = createInside(context, { homeId: TOOL_RESEARCH, view: "comment", at: null, body: "Why?", author: "Bo", quote: "x" });
    context.history.run(comment.command);
    const reply = createReply(context, comment.itemId, "Al", "Because.");
    context.history.run(reply.command);
    const { command, placeIds } = pasteCards(context, copyCards(context, ["p1a1a1a1a1a1"]), IDEAS, { x: 0, y: 0 });
    context.history.run(command);
    const place = context.store.get("links", placeIds[0]!)!;
    const pageId = place.kind === "place" ? place.to : "";
    const inside = context.graph.insideOf(pageId);
    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatchObject({ view: "comment", quote: "x" });
    expect(inside[0]!.to).not.toBe(comment.itemId);
    expect(context.store.get("texts", inside[0]!.to)!.body).toBe("Why?");
    const replies = context.graph.attachedTo(inside[0]!.to);
    expect(replies.map((item) => context.store.get("texts", item.id)!.body)).toEqual(["Because."]);
    // The original keeps its own items.
    expect(context.graph.insideOf(TOOL_RESEARCH).map((link) => link.to)).toEqual([comment.itemId]);
  });
});
