// Copy and paste of cards (⌘C / ⌘V, or Ctrl): a paste makes new items, copies of the copied ones.
// See docs/SPEC.md section 7.1.
// - Small items (note, text, comment, URL, action item, flashcard, quote), pages, and boards (also group frames) can
//   be copied. Outlines, calendars, and scribbles are copied only as a part of a copied board.
// - The copy is taken at ⌘C: later changes to the items do not change it.
// - A new item gets the name, the text, the date, the web address, and the signature of the copied item, and a card
//   with its kind, size, color, and fold state. It is a free card: not in an outline or a calendar, not attached.
// - In the text, a link to a relation link ("[label](link:<id>)") becomes plain text (the link belongs to the copied
//   item). A link to an item ("[label](item:<id>)") stays. Highlights, scribbles, comments, and links stay with the
//   copied item.
// - A link object is a full copy (SPEC 1.1): its saved web page or PDF, its marks (the caller copies the files: see
//   `webCopies`), and the small items inside it (new items, with the replies of comments).
// - A page is a full copy too: the small items inside it are new items in the new page.
// - A board is a deep copy (copyBoard): all that lives on it, at all depths, becomes new records with new IDs:
//   items (with their texts and the small items inside them, and the replies of comments), cards, scribbles,
//   outlines and calendars, and the relation links that touch them. A card that shows an item of a different board (a
//   reference) stays a reference to that same item. In the texts, links to copied items and copied relation links go
//   to the copies. Images, videos, and media files are shared (the app never deletes them); saved web pages and PDFs
//   are copied (see `webCopies`).
// - One paste is one command (one undo).

import { makeOp, type Command, type Op } from "./commands";
import type { ActionContext } from "./actions";
import type { GraphIndex } from "./graph";
import type { Store } from "./store";
import { threadOf } from "./actions";
import { insideEntries } from "./inside";
import type { Id, InsideLink, ItemRecord, LinkRecord, OutlineRecord, PlaceLink, StampRecord, TextRecord, ViewStyle } from "./types";

/** The kinds of card that can be copied. */
export const COPYABLE_VIEWS: readonly ViewStyle[] = ["note", "page", "text", "comment", "weblink", "todo", "flashcard", "quote", "group"];

/** What lives on a copied board, at all depths (the records as they were at ⌘C). The board item itself is not in it. */
export type CopiedBoard = { items: ItemRecord[]; texts: TextRecord[]; links: LinkRecord[]; stamps: StampRecord[]; outlines: OutlineRecord[] };

/** A copied card: the item (its fields at ⌘C), its text, and its card. */
export type CopiedCard = {
  item: ItemRecord;
  body: string;
  place: Pick<PlaceLink, "x" | "y" | "w" | "h" | "view" | "color" | "expanded" | "marks">;
  /** A link object or a page: the small items inside it (their fields at ⌘C, and their inside links). */
  inside?: CopiedInside[];
  /** A board: all that lives on it. */
  board?: CopiedBoard;
};

/** A small item inside a copied home. `replies`: the replies under a comment (each `on` an item of the thread). */
export type CopiedInside = { item: ItemRecord; body: string; link: Omit<InsideLink, "id" | "from" | "to">; replies: { item: ItemRecord; body: string }[] };

const RELATION_TEXT_LINK = /\[([^\]\n]*)\]\(link:[0-9a-z]{12}\)/g;

/** True if the card of this placement can be copied (an item card, not a scribble or a missing item). */
export function canCopy(context: { store: Store; graph: GraphIndex }, place: PlaceLink): boolean {
  return context.store.has("items", place.to) && COPYABLE_VIEWS.includes(place.view);
}

/**
 * All that lives on a board, at all depths: the items whose home card is on it or on a board in it, the small items
 * inside them, and replies (items with `on` and no place); their texts; the cards and scribbles on these boards; the
 * small items' inside links; the outlines of these boards; and the relation links with at least one end in them.
 */
export function copyBoard(context: { store: Store; graph: GraphIndex }, boardId: Id): CopiedBoard {
  const { store, graph } = context;
  const inside = new Set<Id>([boardId]);
  const queue: Id[] = [boardId];
  const add = (id: Id) => {
    if (inside.has(id) || !store.has("items", id)) return;
    inside.add(id);
    queue.push(id);
  };
  const links = new Map<Id, LinkRecord>();
  const stamps = new Map<Id, StampRecord>();
  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const place of graph.childrenOf(id)) {
      links.set(place.id, place);
      const stamp = store.get("stamps", place.to);
      if (stamp !== undefined) stamps.set(stamp.id, stamp);
      // Its home is here: it is copied. A reference stays a reference to the same item.
      else if (graph.homeOf(place.to)?.id === place.id) add(place.to);
    }
    for (const link of graph.insideOf(id)) {
      links.set(link.id, link);
      add(link.to);
    }
    // Replies (and other attached items with no place of their own).
    for (const attached of graph.attachedTo(id)) if (graph.homeOf(attached.id) === undefined && graph.insideHomeOf(attached.id) === undefined) add(attached.id);
  }
  for (const id of inside)
    for (const link of [...graph.relationsFrom(id), ...graph.relationsTo(id)]) links.set(link.id, link);
  const items = [...inside].filter((id) => id !== boardId).map((id) => ({ ...store.get("items", id)! }));
  const texts = [...inside].flatMap((id) => {
    const text = store.get("texts", id);
    return text === undefined ? [] : [{ ...text }];
  });
  const outlines = [...inside].flatMap((id) => graph.outlinesOn(id).map((outline) => ({ ...outline })));
  // A reference to a copied item (or to the board) goes to the copy: it is marked, so that the copy keeps its home.
  const copiedLinks = [...links.values()].map((link) =>
    link.kind === "place" && inside.has(link.to) && graph.homeOf(link.to)?.id !== link.id ? { ...link, ref: true } : { ...link },
  );
  return { items, texts, links: copiedLinks, stamps: [...stamps.values()].map((stamp) => ({ ...stamp })), outlines };
}

const TEXT_TARGET = /\[([^\]\n]*)\]\((item|link):([0-9a-z]{12})\)/g;

/** A text of a copy: links to copied items and copied relation links go to the copies. Other text links become plain text. */
function remapText(body: string, newIds: ReadonlyMap<Id, Id>): string {
  return body.replace(TEXT_TARGET, (whole, label: string, kind: string, id: string) => {
    const next = newIds.get(id);
    if (next !== undefined) return `[${label}](${kind}:${next})`;
    return kind === "link" ? label : whole;
  });
}

/** The ops of a pasted board: new records for all of `board`, with new IDs. `boardId` → `newBoardId`. */
function pasteBoardOps(context: ActionContext, board: CopiedBoard, boardId: Id, newBoardId: Id, now: string): { ops: Op[]; webCopies: { from: Id; to: Id }[]; newIds: Map<Id, Id> } {
  const newIds = new Map<Id, Id>([[boardId, newBoardId]]);
  for (const record of [...board.items, ...board.links, ...board.stamps, ...board.outlines]) newIds.set(record.id, context.newId());
  const re = (id: Id) => newIds.get(id) ?? id;
  const ops: Op[] = [];
  const webCopies: { from: Id; to: Id }[] = [];
  for (const source of board.items) {
    const item = remapItem(source, re, now);
    ops.push(makeOp("items", item.id, null, item));
    if (source.url !== undefined) webCopies.push({ from: source.id, to: item.id });
  }
  for (const text of board.texts) ops.push(makeOp("texts", re(text.id), null, { id: re(text.id), body: remapText(text.body, newIds) }));
  for (const stamp of board.stamps) ops.push(makeOp("stamps", re(stamp.id), null, { ...stamp, id: re(stamp.id) }));
  for (const outline of board.outlines) ops.push(makeOp("outlines", re(outline.id), null, { ...outline, id: re(outline.id), board: re(outline.board) }));
  for (const source of board.links) {
    const link = { ...source, id: re(source.id), from: re(source.from), to: re(source.to) } as LinkRecord;
    if (link.kind === "place") {
      if (link.outline !== undefined) link.outline = re(link.outline);
      if (link.parent !== undefined) link.parent = re(link.parent);
      if (link.stubs !== undefined) link.stubs = Object.fromEntries(Object.entries(link.stubs).map(([id, spot]) => [re(id), spot]));
    }
    ops.push(makeOp("links", link.id, null, link));
  }
  return { ops, webCopies, newIds };
}

/** A copied item with new IDs (`re`): its own, and the IDs in its fields. Its times and trash marks go. */
function remapItem(source: ItemRecord, re: (id: Id) => Id, now: string): ItemRecord {
  const item: ItemRecord = { ...source, id: re(source.id), created: now };
  for (const key of ["modified", "trashed", "trashedFrom", "lostAndFound"] as const) delete item[key];
  if (item.on !== undefined) item.on = re(item.on);
  if (item.sources !== undefined) item.sources = item.sources.map(re);
  if (item.discarded !== undefined) item.discarded = item.discarded.map(re);
  if (item.madeFrom !== undefined) item.madeFrom = item.madeFrom.map((made) => ({ ...made, from: re(made.from) }));
  if (item.completedInside !== undefined) item.completedInside = { ...item.completedInside, from: re(item.completedInside.from) };
  return item;
}

/** The copies of the cards that can be copied (in the given order). Other cards are left out. */
export function copyCards(context: { store: Store; graph: GraphIndex }, placeIds: readonly Id[]): CopiedCard[] {
  const out: CopiedCard[] = [];
  for (const placeId of new Set(placeIds)) {
    const place = context.store.get("links", placeId);
    if (place?.kind !== "place" || !canCopy(context, place)) continue;
    const item = context.store.get("items", place.to)!;
    const card: CopiedCard["place"] = { x: place.x, y: place.y, w: place.w, h: place.h, view: place.view };
    if (place.color !== undefined) card.color = place.color;
    if (place.expanded !== undefined) card.expanded = place.expanded;
    if (place.marks !== undefined) card.marks = place.marks;
    const copied: CopiedCard = { item: { ...item }, body: context.store.get("texts", place.to)?.body ?? "", place: card };
    if (context.graph.isBoardItem(item.id)) copied.board = copyBoard(context, item.id);
    else if (item.url !== undefined || place.view === "page") {
      const inside = copyInside(context, item.id);
      if (inside.length > 0) copied.inside = inside;
    }
    out.push(copied);
  }
  return out;
}

/** The small items inside a home, as copies. */
function copyInside(context: { store: Store; graph: GraphIndex }, homeId: Id): CopiedInside[] {
  const textOf = (id: Id) => context.store.get("texts", id)?.body ?? "";
  return insideEntries(context.store, context.graph, homeId).map((entry) => {
    const { id: _id, from: _from, to: _to, ...link } = entry.link;
    const item: ItemRecord = { ...entry.item };
    const replies = threadOf(context, entry.item.id)
      .slice(1)
      .flatMap((id) => {
        const reply = context.store.get("items", id);
        return reply === undefined ? [] : [{ item: { ...reply }, body: textOf(id) }];
      });
    return { item, body: textOf(entry.item.id), link, replies };
  });
}

/**
 * New items from copied cards, on a board. `at`: the board point of the top-left corner of the copied cards
 * (they keep their places to each other). One command.
 */
export function pasteCards(context: ActionContext, cards: readonly CopiedCard[], boardId: Id, at: { x: number; y: number }): { command: Command; placeIds: Id[]; webCopies: { from: Id; to: Id }[] } {
  const webCopies: { from: Id; to: Id }[] = [];
  const left = Math.min(...cards.map((card) => card.place.x));
  const top = Math.min(...cards.map((card) => card.place.y));
  const ops: Op[] = [];
  const placeIds: Id[] = [];
  const now = context.now();
  for (const card of cards) {
    const itemId = context.newId();
    const placeId = context.newId();
    let item: ItemRecord = { id: itemId, name: card.item.name, created: now };
    if (card.item.codeName === true) item.codeName = true;
    if (card.item.date !== undefined) item.date = card.item.date;
    if (card.item.url !== undefined) item.url = card.item.url;
    if (card.item.author !== undefined) item.author = card.item.author;
    let body = card.body.replace(RELATION_TEXT_LINK, (_whole, label: string) => label);
    if (card.board !== undefined) {
      // A board: its own fields too (background, board style, list style, ...), and all that lives on it.
      const pasted = pasteBoardOps(context, card.board, card.item.id, itemId, now);
      const re = (id: Id) => pasted.newIds.get(id) ?? id;
      item = remapItem(card.item, re, now);
      // A free card: not attached, not done.
      for (const key of ["on", "quote", "resolved", "completed", "completedInside"] as const) delete item[key];
      body = remapText(card.body, pasted.newIds);
      ops.push(...pasted.ops);
      webCopies.push(...pasted.webCopies);
    }
    const place: PlaceLink = {
      id: placeId,
      kind: "place",
      from: boardId,
      to: itemId,
      x: Math.round(at.x + card.place.x - left),
      y: Math.round(at.y + card.place.y - top),
      w: card.place.w,
      h: card.place.h,
      view: card.place.view,
    };
    if (card.place.color !== undefined) place.color = card.place.color;
    if (card.place.expanded !== undefined) place.expanded = card.place.expanded;
    if (card.place.marks !== undefined) place.marks = card.place.marks;
    ops.push(makeOp("items", itemId, null, item), makeOp("texts", itemId, null, { id: itemId, body }), makeOp("links", placeId, null, place));
    placeIds.push(placeId);
    if (card.item.url !== undefined) webCopies.push({ from: card.item.id, to: itemId });
    // The small items inside a link object or a page: new items, inside the new home (with their replies).
    for (const inner of card.inside ?? []) {
      const innerId = context.newId();
      const linkId = context.newId();
      const copy: ItemRecord = { ...inner.item, id: innerId, created: now };
      delete copy.modified;
      ops.push(
        makeOp("items", innerId, null, copy),
        makeOp("texts", innerId, null, { id: innerId, body: inner.body.replace(RELATION_TEXT_LINK, (_whole, label: string) => label) }),
        makeOp("links", linkId, null, { ...inner.link, id: linkId, from: itemId, to: innerId } as InsideLink),
      );
      const newIds = new Map<Id, Id>([[inner.item.id, innerId]]);
      for (const reply of inner.replies) newIds.set(reply.item.id, context.newId());
      for (const reply of inner.replies) {
        const replyId = newIds.get(reply.item.id)!;
        const copyReply: ItemRecord = { ...reply.item, id: replyId, created: now, on: newIds.get(reply.item.on ?? "") ?? innerId };
        delete copyReply.modified;
        ops.push(makeOp("items", replyId, null, copyReply), makeOp("texts", replyId, null, { id: replyId, body: reply.body }));
      }
    }
  }
  return { command: { label: cards.length > 1 ? `Paste ${cards.length} items` : "Paste item", ops }, placeIds, webCopies };
}
