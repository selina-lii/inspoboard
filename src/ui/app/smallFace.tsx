// The small items (SPEC 1.1) look and act the same on a board, in a page, and in a reader canvas (a saved web page or a
// PDF). This module holds the parts that they share:
// - QuoteFace: newsprint paper with quotation marks; the name is its source.
// - FlashFace: the side label ("Front" / "Back") and the side that shows; the name is the front, the text the back.
// - SmallHead: the head of a small item in a page or a reader: kind icon, name, and the buttons (stop pointing, Done or
//   Not done, Delete). The host gives the frame (move, size, the place).
// - SmallFace: the body of a small item in a page or a reader (each kind as its card on a board).
// - shortTime: the time of a comment.
// The board gives its own frame (resize handles, inline edits by commands) around QuoteFace and FlashFace.

import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Check, Layers, Link2, Maximize2, PenLine, RotateCcw, Trash2, Unlink } from "lucide-react";
import { completeItems, defaultQuoteMarks, reviveItems } from "../../core/actions";
import type { Id, ItemRecord, QuoteMarks, ViewStyle } from "../../core/types";
import { uiLocale } from "../i18n/i18n";
import { kindIcon } from "../tools/registry";
import { ColorSelect } from "./ColorSelect";
import { ContextMenu, type MenuRequest } from "./ContextMenu";
import { useRunCommand, useSession, useSessionState } from "./sessionContext";
import { useMaybeWorkspaceActions } from "./workspaceActions";
import { textColorOn } from "./vaultImages";

/** The quotation marks of a quote: opening and closing glyph, and a tip for the menu. */
export const QUOTE_GLYPHS: Record<QuoteMarks, { open: string; close: string; tip: string }> = {
  en: { open: "‘", close: "’", tip: "English" },
  cjk: { open: "「", close: "」", tip: "Traditional Chinese, Japanese" },
  zh: { open: "“", close: "”", tip: "Chinese" },
  es: { open: "«", close: "»", tip: "Spanish, French" },
  none: { open: "", close: "", tip: "No marks" },
};

/** The time of a comment: month, day, and time, in the UI language. Empty for a time that cannot be read. */
export function shortTime(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(uiLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

type QuoteFaceProps = {
  marks: QuoteMarks;
  text: string;
  source: string;
  textClass: string;
  /** The item of the text (for drags to the link bench). */
  itemId?: Id;
  /** In place of the text or the source while they are edited. */
  editor?: ReactNode;
  sourceEditor?: ReactNode;
  onTextDoubleClick?(): void;
  /** Host buttons (for example "Fold the quote"), after the opening mark. */
  children?: ReactNode;
};

/** The inside of a quote: its marks, its text, and its source. The host gives the frame (class `quote-marks-<marks>`). */
export function QuoteFace({ marks, text, source, textClass, itemId, editor, sourceEditor, onTextDoubleClick, children }: QuoteFaceProps) {
  const glyph = QUOTE_GLYPHS[marks];
  return (
    <>
      {marks !== "none" && (
        <span className="quote-mark open" aria-hidden>
          {glyph.open}
        </span>
      )}
      {children}
      {editor ?? (
        <div className={`${textClass} quote-text`} data-item-id={itemId} dir="auto" onDoubleClick={onTextDoubleClick}>
          {text !== "" ? text : <span className="untitled">Double-click to write a quote</span>}
        </div>
      )}
      {sourceEditor ??
        (source !== "" && (
          <div className="quote-source" dir="auto">
            — {source}
          </div>
        ))}
      {marks !== "none" && (
        <span className="quote-mark close" aria-hidden>
          {glyph.close}
        </span>
      )}
    </>
  );
}

type FlashFaceProps = {
  back: boolean;
  front: string;
  backText: string;
  sideClass: string;
  faceClass: string;
  /** In place of the side that shows while it is edited. */
  editor?: ReactNode;
  /** Host buttons (for example the pencil), after the side label. */
  children?: ReactNode;
};

/** The inside of a flashcard: the side label and the side that shows. The host flips it (double-click). */
export function FlashFace({ back, front, backText, sideClass, faceClass, editor, children }: FlashFaceProps) {
  return (
    <>
      <span className={sideClass}>
        <Layers size={10} /> {back ? "Back" : "Front"}
      </span>
      {children}
      <div className={faceClass} key={back ? "back" : "front"} dir="auto">
        {editor ?? (back ? backText || <span className="untitled">Back</span> : front || <span className="untitled">Front</span>)}
      </div>
    </>
  );
}

/** Whether the head shows the name (a quote and a flashcard show it in their face). */
export const nameInHead = (view: ViewStyle) => view !== "quote" && view !== "flashcard";

type SmallHeadProps = {
  view: ViewStyle;
  item: ItemRecord;
  readOnly: boolean;
  onDelete(): void;
  /** Only for an item that points to text: ends the pointing (its dashed curve). */
  onUnpoint?: () => void;
  /** On a page (a reader): points the item to the selected text of the page (its dashed curve goes there). */
  onPoint?: () => void;
  /** The own color of the item in its home (null: the color of its kind), and the change of it. */
  color?: string | null;
  onColor?: (color: string | null) => void;
  /** In place of the name (for example the signature and the time of a comment). */
  label?: ReactNode;
  /** Host parts after the name (for example the web address button of a reader). */
  children?: ReactNode;
};

/**
 * The style of a small item with its own color in a page or a reader: the color fills it (as a card on a board), and
 * the text color follows for contrast. Notes and action items use the color as their stripe or film (CSS).
 */
export function smallColorStyle(color: string | null, stripe: string | null = color): React.CSSProperties {
  return color === null ? {} : ({ "--small-color": stripe ?? color, "--small-fill": color, "--small-text": textColorOn(color) } as React.CSSProperties);
}

/**
 * The head of a small item in a page or a reader: its kind icon, its name (not for a quote or a flashcard: their face
 * shows it), and its buttons. Stop pointing and Delete show on hover (the frame has the class `small-item`).
 */
export function SmallHead({ view, item, readOnly, onDelete, onUnpoint, onPoint, color = null, onColor, label, children }: SmallHeadProps) {
  const Icon = kindIcon(view);
  return (
    <>
      <Icon size={11} />
      {label ?? (item.name !== "" && nameInHead(view) ? (
        <span className="small-head-name" dir="auto" translate="no">
          {item.name}
        </span>
      ) : (
        <span className="small-head-grip" />
      ))}
      {children}
      {!readOnly && onColor !== undefined && <ColorSelect value={color} label="Color" defaultLabel="Color of the card kind" buttonClass="icon-button small small-head-hover" iconSize={12} onChange={onColor} />}
      {!readOnly && onPoint !== undefined && (
        <button className="icon-button small small-head-hover" data-tip="Link to the selected text: select text on the page, then click here" onClick={onPoint}>
          <Link2 size={12} />
        </button>
      )}
      {!readOnly && onUnpoint !== undefined && (
        <button className="icon-button small small-head-hover" data-tip="Stop pointing to the text (the curve goes)" onClick={onUnpoint}>
          <Unlink size={12} />
        </button>
      )}
      {view === "todo" && <OpenAsPageButton itemId={item.id} />}
      {!readOnly && view === "todo" && <DoneToggle itemId={item.id} size={12} className="icon-button small" />}
      {!readOnly && (
        <button className="icon-button small small-head-hover" data-tip="Delete" data-tip-end onClick={onDelete}>
          <Trash2 size={12} />
        </button>
      )}
    </>
  );
}

/** The tips of "Done" and "Not done". */
const DONE_TIP = "Done: it turns gray (right-click → Not done brings it back)";
const NOT_DONE_TIP = "Not done: it is an open action item again";

/** The "Done" button of an action item, or "Not done" for a completed one (a page, a window, a small item). */
export function DoneToggle({ itemId, size, className }: { itemId: Id; size: number; className: string }) {
  const session = useSession();
  const runCommand = useRunCommand();
  useSessionState();
  const done = session.store.get("items", itemId)?.completed !== undefined;
  return (
    <button
      className={className}
      data-tip={done ? NOT_DONE_TIP : DONE_TIP}
      onClick={() => runCommand(done ? reviveItems(session.context, [itemId]) : completeItems(session.context, [itemId]))}
    >
      {done ? <RotateCcw size={size} /> : <Check size={size} />}
    </button>
  );
}

/** An action item: opens it as a full page (its dates, "Done"). */
function OpenAsPageButton({ itemId }: { itemId: Id }) {
  const actions = useMaybeWorkspaceActions();
  if (actions === null) return null;
  return (
    <button className="icon-button small small-head-hover" data-tip="Open as a page" onClick={() => actions.openRecord(itemId)}>
      <Maximize2 size={12} />
    </button>
  );
}

/**
 * The right-click menu of a small item in a page or a reader. Now only action items have one: "Done" (or "Not done")
 * and "Open as a page". The host puts `onContextMenu` on the frame of the item, and `menu` in it.
 */
export function useSmallMenu(view: ViewStyle, item: ItemRecord): { onContextMenu?: (event: ReactMouseEvent) => void; menu: ReactNode } {
  const actions = useMaybeWorkspaceActions();
  const session = useSession();
  const runCommand = useRunCommand();
  const { readOnly } = useSessionState();
  const [request, setRequest] = useState<MenuRequest | null>(null);
  if (view !== "todo" || actions === null) return { menu: null };
  const itemId = item.id;
  const done = item.completed !== undefined;
  return {
    onContextMenu: (event) => {
      // Text in the item keeps the menu of the text.
      if ((event.target as Element).closest("textarea, input") !== null) return;
      event.preventDefault();
      event.stopPropagation();
      const entries: MenuRequest["entries"] = [];
      if (!readOnly)
        entries.push(
          done
            ? { label: "Not done", icon: <RotateCcw size={14} />, onSelect: () => runCommand(reviveItems(session.context, [itemId])) }
            : { label: "Done", icon: <Check size={14} />, onSelect: () => runCommand(completeItems(session.context, [itemId])) },
        );
      entries.push({ label: "Open as a page", icon: <Maximize2 size={14} />, onSelect: () => actions.openRecord(itemId) });
      setRequest({ x: event.clientX, y: event.clientY, entries });
    },
    menu: request !== null && <ContextMenu request={request} onClose={() => setRequest(null)} />,
  };
}

type SmallFaceProps = {
  view: ViewStyle;
  item: ItemRecord;
  body: string;
  editing: boolean;
  readOnly: boolean;
  onEdit(on: boolean): void;
  onWrite(text: string): void;
  onRename(name: string): void;
  /** Class names of the text and of the input (of the page or of the reader). */
  textClass: string;
  inputClass: string;
  placeholder?: string;
};

/** The body of a small item in a page or a reader. The frame (head, buttons, move) stays with the page or the reader. */
export function SmallFace({ view, item, body, editing, readOnly, onEdit, onWrite, onRename, textClass, inputClass, placeholder }: SmallFaceProps) {
  const [back, setBack] = useState(false);
  const textInput = (
    <textarea
      autoFocus
      className={inputClass}
      defaultValue={body}
      placeholder={placeholder ?? "Write…"}
      onChange={(event) => onWrite(event.target.value)}
      onBlur={() => onEdit(false)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") event.currentTarget.blur();
      }}
    />
  );
  if (view === "flashcard") {
    const frontInput = (
      <input
        autoFocus
        className={inputClass}
        defaultValue={item.name}
        placeholder="Front"
        onBlur={(event) => (onRename(event.target.value), onEdit(false))}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
      />
    );
    return (
      <div className="small-flash" onDoubleClick={() => !editing && setBack((current) => !current)}>
        <FlashFace back={back} front={item.name} backText={body} sideClass="small-flash-side" faceClass="small-flash-face" editor={editing ? (back ? textInput : frontInput) : undefined}>
          {!readOnly && !editing && (
            <button className="icon-button small small-flash-edit" data-tip={back ? "Write the back" : "Write the front"} data-tip-end onClick={() => onEdit(true)}>
              <PenLine size={11} />
            </button>
          )}
        </FlashFace>
      </div>
    );
  }
  if (view === "quote") {
    const marks = defaultQuoteMarks(body);
    return (
      <div className={`small-quote quote-marks-${marks}`}>
        <QuoteFace marks={marks} text={body} source={item.name} textClass={textClass} editor={editing ? textInput : undefined} onTextDoubleClick={() => !readOnly && onEdit(true)} />
      </div>
    );
  }
  return editing ? (
    textInput
  ) : (
    <div className={textClass} dir="auto" onDoubleClick={() => !readOnly && onEdit(true)}>
      {body !== "" ? body : <span className="untitled">{view === "todo" ? "To do…" : "Double-click to write"}</span>}
    </div>
  );
}
