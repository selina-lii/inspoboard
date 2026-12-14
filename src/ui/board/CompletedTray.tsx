// The tray of completed action items (SPEC 5.5): a card on the home board, when there is a completed action item. It
// shows the count and the last few items. A click (or right-click) opens the list (CompletedDialog.tsx): Restore or
// Delete forever. A drag moves the tray; its place is a vault setting (`completedTrayAt`), not a record of the vault.

import { ViewportPortal, useViewport } from "@xyflow/react";
import { CheckCheck } from "lucide-react";
import { useRef, useState } from "react";
import { rightOfCards } from "../../core/actions";
import { completedItems } from "../../core/completed";
import { roundBoard } from "../../core/stamps";
import { snippetOf } from "./boardModel";
import { useSession, useSessionState, useStoreRevision } from "../app/sessionContext";
import { useWorkspaceActions } from "../app/workspaceActions";
import { t } from "../i18n/i18n";

/** The items that the tray card shows by name. */
const SHOWN = 3;

export function CompletedTray() {
  const session = useSession();
  const { settings } = useSessionState();
  const actions = useWorkspaceActions();
  const { zoom } = useViewport();
  useStoreRevision();
  const [dragAt, setDragAt] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ pointerX: number; pointerY: number; x: number; y: number; moved: boolean } | null>(null);
  const items = completedItems(session);
  if (items.length === 0) return null;
  const at = dragAt ?? settings.completedTrayAt ?? rightOfCards(session, session.rootId);
  return (
    <ViewportPortal>
      <div
        className="completed-tray nodrag nopan nowheel"
        style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
        data-tip="Completed action items: click to see them, restore them, or delete them"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { pointerX: event.clientX, pointerY: event.clientY, x: at.x, y: at.y, moved: false };
        }}
        onPointerMove={(event) => {
          const from = start.current;
          if (from === null) return;
          const dx = (event.clientX - from.pointerX) / zoom;
          const dy = (event.clientY - from.pointerY) / zoom;
          if (!from.moved && Math.hypot(dx * zoom, dy * zoom) < 4) return;
          from.moved = true;
          setDragAt({ x: from.x + dx, y: from.y + dy });
        }}
        onPointerUp={(event) => {
          const from = start.current;
          start.current = null;
          event.stopPropagation();
          if (from === null) return;
          if (!from.moved) return actions.openCompleted();
          const place = { x: roundBoard(from.x + (event.clientX - from.pointerX) / zoom), y: roundBoard(from.y + (event.clientY - from.pointerY) / zoom) };
          void session.updateSettings({ completedTrayAt: place }).finally(() => setDragAt(null));
        }}
        onPointerCancel={() => ((start.current = null), setDragAt(null))}
        onDoubleClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          actions.openCompleted();
        }}
      >
        <div className="completed-tray-head">
          <CheckCheck size={14} />
          <span>{t("Completed action items")}</span>
          <span className="completed-tray-count">{items.length}</span>
        </div>
        <ul className="completed-tray-list">
          {items.slice(0, SHOWN).map((item) => {
            const text = item.name !== "" ? item.name : snippetOf(session.store.get("texts", item.id)?.body ?? "", 40);
            return (
              <li key={item.id} dir="auto" translate="no">
                {text !== "" ? text : t("Empty action item")}
              </li>
            );
          })}
          {items.length > SHOWN && <li className="completed-tray-more">{t("and {0} more", items.length - SHOWN)}</li>}
        </ul>
      </div>
    </ViewportPortal>
  );
}
