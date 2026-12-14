import { describe, expect, it } from "vitest";
import { completeItems, createItemOnBoard, placeRecord, reviveItems, setPlacementRects } from "../src/core/actions";
import { completedItems, restoreCompleted } from "../src/core/completed";
import { createInside } from "../src/core/inside";
import { lostTops } from "../src/core/lost";
import { deleteForever, trashEntries, withTrashMarks } from "../src/core/trash";
import { decodeVault, encodeVault } from "../src/core/format";
import { schemaErrors } from "../src/core/validate";
import { makeOp, type Command, type Op } from "../src/core/commands";
import type { ItemRecord } from "../src/core/types";
import { IDEAS, loadTestContext, ROOT, TOOL_RESEARCH, type TestContext } from "./helpers";

const run = (context: TestContext, command: Command) => context.history.run(withTrashMarks(context, ROOT, command));

function todoOnBoard(context: TestContext) {
  const todo = createItemOnBoard(context, { boardId: IDEAS, view: "todo", x: 40, y: 50, body: "Call" });
  run(context, todo.command);
  return todo;
}

/** "Done" of older versions: the cards (and the place inside a page) go, the item keeps the time and its last place. */
function oldDone(context: TestContext, itemId: string) {
  const before = context.store.get("items", itemId)!;
  const ops: Op[] = [];
  const after: ItemRecord = { ...before, completed: context.now() };
  const places = context.graph.parentsOf(itemId);
  for (const place of places) ops.push(makeOp("links", place.id, place, null));
  if (places[0] !== undefined) {
    const last = places[0];
    Object.assign(after, { trashed: context.now(), trashedFrom: { board: last.from, x: last.x, y: last.y, w: last.w, h: last.h, view: last.view } });
  }
  const inside = context.graph.insideHomeOf(itemId);
  if (inside !== undefined) {
    ops.push(makeOp("links", inside.id, inside, null));
    const { id: _id, kind: _kind, to: _to, ...place } = inside;
    after.completedInside = place;
  }
  ops.push(makeOp("items", itemId, before, after));
  context.history.run({ label: "Done", ops });
}

describe("completed action items", () => {
  it("Done keeps the item and its card (gray); Not done and Undo bring it back", () => {
    const context = loadTestContext();
    const todo = todoOnBoard(context);
    run(context, completeItems(context, [todo.itemId]));
    const item = context.store.get("items", todo.itemId)!;
    expect(item.completed).toBe("2026-10-07T12:00:00.000Z");
    expect(item.trashed).toBeUndefined();
    expect(context.store.has("links", todo.placeId)).toBe(true);
    expect(completedItems(context)).toEqual([]);
    expect(trashEntries(context, ROOT)).toEqual([]);
    // A move of the gray card keeps it done.
    run(context, setPlacementRects(context, new Map([[todo.placeId, { x: 90, y: 90 }]])));
    expect(context.store.get("items", todo.itemId)!.completed).toBeDefined();
    run(context, reviveItems(context, [todo.itemId]));
    expect(context.store.get("items", todo.itemId)!.completed).toBeUndefined();
    run(context, completeItems(context, [todo.itemId]));
    context.history.undo();
    expect(context.store.get("items", todo.itemId)!.completed).toBeUndefined();
  });

  it("a delete of a completed action item puts it in the trash", () => {
    const context = loadTestContext();
    const todo = todoOnBoard(context);
    run(context, completeItems(context, [todo.itemId]));
    const card = context.store.get("links", todo.placeId)!;
    run(context, { label: "Delete", ops: [makeOp("links", card.id, card, null)] });
    const item = context.store.get("items", todo.itemId)!;
    expect(item.completed).toBeUndefined();
    expect(trashEntries(context, ROOT).map((entry) => entry.itemId)).toEqual([todo.itemId]);
    expect(completedItems(context)).toEqual([]);
  });

  it("an action item inside a page stays there when it is done", () => {
    const context = loadTestContext();
    const inside = createInside(context, { homeId: TOOL_RESEARCH, view: "todo", at: [10, 20], body: "Check" });
    run(context, inside.command);
    run(context, completeItems(context, [inside.itemId]));
    expect(context.graph.insideHomeOf(inside.itemId)).toBeDefined();
    expect(context.store.get("items", inside.itemId)!.completed).toBeDefined();
    expect(completedItems(context)).toEqual([]);
  });

  it("older Done (no card): in the list; not in the trash, not lost", () => {
    const context = loadTestContext();
    const todo = todoOnBoard(context);
    oldDone(context, todo.itemId);
    expect(completedItems(context).map((entry) => entry.id)).toEqual([todo.itemId]);
    expect(trashEntries(context, ROOT)).toEqual([]);
    expect(lostTops(context.store, context.graph, ROOT)).not.toContain(todo.itemId);
  });

  it("older Done: restores an item on its last board at its last place, and clears the marks", () => {
    const context = loadTestContext();
    const todo = todoOnBoard(context);
    oldDone(context, todo.itemId);
    const { command, boardId, pageId } = restoreCompleted(context, ROOT, todo.itemId, { boardId: ROOT, x: 0, y: 0 });
    run(context, command);
    expect([boardId, pageId]).toEqual([IDEAS, null]);
    expect(context.graph.parentsOf(todo.itemId)).toMatchObject([{ from: IDEAS, x: 40, y: 50, view: "todo" }]);
    const item = context.store.get("items", todo.itemId)!;
    expect([item.completed, item.trashed, item.trashedFrom]).toEqual([undefined, undefined, undefined]);
    expect(completedItems(context)).toEqual([]);
  });

  it("older Done: restores an action item inside its page at its place", () => {
    const context = loadTestContext();
    const inside = createInside(context, { homeId: TOOL_RESEARCH, view: "todo", at: [10, 20], body: "Check", quote: "Tool", quoteAt: 0 });
    run(context, inside.command);
    const link = context.store.get("links", inside.linkId)!;
    oldDone(context, inside.itemId);
    expect(completedItems(context).map((entry) => entry.id)).toEqual([inside.itemId]);
    const { command, pageId } = restoreCompleted(context, ROOT, inside.itemId, { boardId: ROOT, x: 0, y: 0 });
    run(context, command);
    expect(pageId).toBe(TOOL_RESEARCH);
    const { id: _a, ...back } = context.graph.insideHomeOf(inside.itemId)!;
    const { id: _b, ...before } = link;
    expect(back).toEqual(before);
    expect(context.store.get("items", inside.itemId)!.completedInside).toBeUndefined();
  });

  it("older Done: clears the marks when the item gets a card in a different way; delete forever removes it", () => {
    const context = loadTestContext();
    const todo = todoOnBoard(context);
    oldDone(context, todo.itemId);
    run(context, placeRecord(context, { boardId: ROOT, recordId: todo.itemId, view: "todo", x: 0, y: 0, w: 200, h: 120 }).command);
    expect(context.store.get("items", todo.itemId)!.completed).toBeUndefined();
    const again = createItemOnBoard(context, { boardId: IDEAS, view: "todo", x: 0, y: 0, body: "Mail" });
    run(context, again.command);
    oldDone(context, again.itemId);
    run(context, deleteForever(context, again.itemId));
    expect(context.store.has("items", again.itemId)).toBe(false);
    expect(completedItems(context)).toEqual([]);
  });

  it("saves and reads the fields (valid records)", () => {
    const context = loadTestContext();
    const inside = createInside(context, { homeId: TOOL_RESEARCH, view: "todo", at: [10, 20], body: "Check" });
    run(context, inside.command);
    oldDone(context, inside.itemId);
    const item = context.store.get("items", inside.itemId)!;
    expect(schemaErrors("items", item)).toEqual([]);
    expect(schemaErrors("items", { ...item, completedInside: { view: "todo" } }).length).toBeGreaterThan(0);
    const { store, problems } = decodeVault(encodeVault(context.store, { format: 2, root: ROOT }));
    expect(problems.filter((problem) => problem.severity === "error")).toEqual([]);
    expect(store.get("items", inside.itemId)).toEqual(item);
  });
});
