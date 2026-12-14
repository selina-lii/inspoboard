// A modal dialog with a query field and a list of results. Up/Down move, Enter selects, Escape closes.
// The item picker and the lists (items by type, recent, trash, completed) use it.
// The list changes 1 second after the last key in the query field (typing stays fast); Enter applies it at once.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MovablePanel } from "../app/movable";
import { isComposing } from "../app/keys";
import "./dialogs.css";

export type ListEntry = {
  key: string;
  primary: ReactNode;
  secondary?: ReactNode;
  /** Any value the caller needs when the entry is chosen. */
  data?: unknown;
};

type Props = {
  title: string;
  placeholder: string;
  initialQuery?: string;
  /** Returns the entries for a query. */
  entriesFor(query: string): ListEntry[];
  onChoose(entry: ListEntry, query: string): void;
  onClose(): void;
  emptyText?: string;
  /** Shows above the query field (for example a choice that changes the entries). */
  header?: ReactNode;
};

/** The wait after the last key in a query field before the list changes (ms). */
export const QUERY_DELAY = 1000;

export function ListDialog({ title, placeholder, initialQuery, entriesFor, onChoose, onClose, emptyText, header }: Props) {
  // The query of the list: the field text 1 second after the last key (QueryField keeps the text while it is typed).
  const [query, setQuery] = useState(initialQuery ?? "");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const entries = entriesFor(query);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  useEffect(() => setActive(0), [query]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(entries.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const entry = entries[active];
      if (entry !== undefined) onChoose(entry, query);
    }
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <MovablePanel className="dialog" titleClassName="dialog-title" label={title} title={title} onMouseDown={(event) => event.stopPropagation()}>
        {header}
        <QueryField inputRef={input} initial={query} placeholder={placeholder} onSettle={setQuery} onKeyDown={onKeyDown} />
        <ul className="dialog-list">
          {entries.map((entry, index) => (
            <li
              key={entry.key}
              className={index === active ? "active" : undefined}
              onMouseEnter={() => setActive(index)}
              onClick={() => onChoose(entry, query)}
            >
              <div className="primary">{entry.primary}</div>
              {entry.secondary !== undefined && <div className="secondary">{entry.secondary}</div>}
            </li>
          ))}
          {entries.length === 0 && (query !== "" || emptyText !== undefined) && <li className="empty">{emptyText ?? "No results"}</li>}
        </ul>
      </MovablePanel>
    </div>
  );
}

/**
 * The query field: its text changes at each key, and `onSettle` gets it 1 second after the last key (or at Enter:
 * that Enter only applies the text). The dialog thus does not make its list again at each key.
 */
function QueryField({ inputRef, initial, placeholder, onSettle, onKeyDown }: { inputRef: React.RefObject<HTMLInputElement | null>; initial: string; placeholder: string; onSettle(query: string): void; onKeyDown(event: KeyboardEvent): void }) {
  const [text, setText] = useState(initial);
  const [settled, setSettled] = useState(initial);
  const pending = text !== settled;
  const settle = (value: string) => {
    setSettled(value);
    onSettle(value);
  };
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => settle(text), QUERY_DELAY);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, pending]);
  return (
    <input
      ref={inputRef}
      className="dialog-query"
      value={text}
      dir="auto"
      placeholder={placeholder}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && pending && !isComposing(event)) {
          event.preventDefault();
          settle(text);
          return;
        }
        onKeyDown(event);
      }}
    />
  );
}
