// Completed action items (SPEC 5.5). "Done" (actions.ts completeItems) writes the time (`completed`) and keeps the
// cards: they show gray, and "Not done" brings them back. Older versions of "Done" removed the cards. Those items (on
// no board and in no page) show in "Completed action items" on the home board:
// - Restore puts an item back where it was: inside its page (`completedInside`), or on its last board at its last
//   place (`trashedFrom`). If that page or board is gone, it goes on the given board.
// - "Delete forever" deletes it (trash.ts deleteForever).
// They are not in the trash, nor in "Lost and found".

import { makeOp, type Command, type Op } from "./commands";
import { placeRecord, type ActionContext } from "./actions";
import { restoreFromTrash } from "./trash";
import type { GraphIndex } from "./graph";
import type { Store } from "./store";
import type { Id, InsideLink, ItemRecord } from "./types";

/** The completed action items (on no board, and in no page), the most recent first. */
export function completedItems(context: { store: Store; graph: GraphIndex }): ItemRecord[] {
  return [...context.store.all("items")]
    .filter((item) => item.completed !== undefined && context.graph.parentsOf(item.id).length === 0 && context.graph.insideHomeOf(item.id) === undefined)
    .sort((a, b) => (a.completed! !== b.completed! ? (a.completed! < b.completed! ? 1 : -1) : a.id < b.id ? -1 : 1));
}

/** The item without the marks of "Done" and of the trash. */
function withoutMarks(item: ItemRecord): ItemRecord {
  const next = { ...item };
  delete next.completed;
  delete next.completedInside;
  delete next.trashed;
  delete next.trashedFrom;
  return next;
}

/**
 * Puts a completed action item back. Returns the command, and where the item is then: the board to open, and the
 * page if it went back inside a page.
 */
export function restoreCompleted(
  context: ActionContext,
  rootId: Id,
  itemId: Id,
  fallback: { boardId: Id; x: number; y: number },
): { command: Command; boardId: Id; pageId: Id | null } {
  const item = context.store.get("items", itemId);
  if (item === undefined) throw new Error(`Item "${itemId}" is gone.`);
  const inside = item.completedInside;
  // Its page is still there (an item on a board, not a board itself): it goes back inside, at its place.
  if (inside !== undefined && context.store.has("items", inside.from) && !context.graph.isBoardItem(inside.from) && context.graph.parentsOf(inside.from).length > 0) {
    const link: InsideLink = { id: context.newId(), kind: "inside", to: itemId, ...inside };
    const ops: Op[] = [makeOp("links", link.id, null, link), makeOp("items", itemId, item, withoutMarks(item))];
    return { command: { label: "Restore", ops }, boardId: context.graph.parentsOf(inside.from)[0]!.from, pageId: inside.from };
  }
  let placed: { command: Command; boardId: Id };
  if (item.trashedFrom !== undefined) placed = restoreFromTrash(context, rootId, itemId, fallback);
  else {
    // Its page is gone: on the board, as an action item card.
    const { command } = placeRecord(context, { boardId: fallback.boardId, recordId: itemId, view: "todo", x: fallback.x, y: fallback.y, w: 200, h: 120 });
    placed = { command, boardId: fallback.boardId };
  }
  return { command: { label: "Restore", ops: [...placed.command.ops, makeOp("items", itemId, item, withoutMarks(item))] }, boardId: placed.boardId, pageId: null };
}
