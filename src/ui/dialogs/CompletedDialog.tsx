// Completed action items (SPEC 5.5): the action items that "Done" took off their boards and pages, the most recent
// first. Type to filter. A click (or Enter) puts the item back where it was ("Restore") and shows it there. The trash
// button deletes it for good. The tray card on the home board opens this list (CompletedTray.tsx).

import { RotateCcw, Trash2 } from "lucide-react";
import { rightOfCards } from "../../core/actions";
import { completedItems, restoreCompleted } from "../../core/completed";
import { deleteForever } from "../../core/trash";
import type { Id } from "../../core/types";
import { snippetOf, titleOf } from "../board/boardModel";
import { useRunCommand, useSession, useSessionState, useStoreRevision } from "../app/sessionContext";
import { t, uiLocale } from "../i18n/i18n";
import { ListDialog, type ListEntry } from "./ListDialog";

type Props = {
  /** The board to put an item on when its board or page is gone. */
  boardId: Id;
  /** Shows a restored item: on its board, or in its page (`inPage`). */
  onOpen(boardId: Id, itemId: Id, inPage: boolean): void;
  onClose(): void;
};

export function CompletedDialog({ boardId, onOpen, onClose }: Props) {
  const session = useSession();
  const { readOnly } = useSessionState();
  const runCommand = useRunCommand();
  useStoreRevision();

  const restore = (itemId: Id) => {
    const { command, boardId: target, pageId } = restoreCompleted(session.context, session.rootId, itemId, { boardId, ...rightOfCards(session, boardId) });
    if (runCommand(command)) onOpen(target, itemId, pageId !== null);
  };

  const entriesFor = (query: string): ListEntry[] => {
    const needle = query.trim().toLocaleLowerCase();
    return completedItems(session).flatMap((item) => {
      const text = snippetOf(session.store.get("texts", item.id)?.body ?? "", 100);
      const title = item.name !== "" ? item.name : text;
      if (needle !== "" && !`${title} ${text}`.toLocaleLowerCase().includes(needle)) return [];
      const home = item.completedInside?.from ?? item.trashedFrom?.board;
      const where = home !== undefined && session.store.has("items", home) ? titleOf(session.store, home) : null;
      return [
        {
          key: item.id,
          data: item.id,
          primary: (
            <span className="trash-row">
              <span className="trash-title" translate="no" dir="auto">
                {title !== "" ? title : t("Empty action item")}
                {item.name !== "" && text !== "" && <span className="trash-snippet"> · {text}</span>}
              </span>
              {!readOnly && (
                <span className="trash-buttons">
                  <button
                    className="icon-button"
                    data-tip="Restore: put it back where it was"
                    onClick={(event) => {
                      event.stopPropagation();
                      restore(item.id);
                    }}
                  >
                    <RotateCcw size={13} />
                  </button>
                  <button
                    className="icon-button danger"
                    data-tip="Delete forever"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (window.confirm(t("Delete the action item “{0}” forever? Undo can still bring it back while the app is open.", title)))
                        runCommand(deleteForever(session.context, item.id));
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              )}
            </span>
          ),
          secondary: (
            <span className="path">
              {t("Done {0}", new Date(item.completed!).toLocaleString(uiLocale()))}
              {where !== null && (
                <>
                  {" · "}
                  <span translate="no">{where}</span>
                </>
              )}
            </span>
          ),
        },
      ];
    });
  };

  return (
    <ListDialog
      title="Completed action items"
      placeholder="Filter"
      entriesFor={entriesFor}
      emptyText="No completed action items. An action item that you mark as done shows here."
      onChoose={(entry) => !readOnly && restore(entry.data as Id)}
      onClose={onClose}
    />
  );
}
