// Import another vault or a board bundle onto a board (SPEC 8.2): the right-click menu of the board and
// Vault › Import Another Vault… both use this.

import type { Command } from "../../core/commands";
import type { Id } from "../../core/types";
import type { Session } from "../../io/session";
import type { WorkspaceActions } from "../app/workspaceActions";
import { t } from "../i18n/i18n";

/**
 * Asks for the folder, imports it as one board card at (x, y), and says what came and what stayed out. `placed`
 * gets the new board item after the command ran.
 */
export async function importVaultHere(
  session: Session,
  actions: Pick<WorkspaceActions, "askFields">,
  runCommand: (command: Command) => boolean,
  target: { boardId: Id; x: number; y: number },
  placed?: (rootId: Id) => void,
): Promise<void> {
  const fail = (why: string) => void actions.askFields({ title: "The folder could not be imported", submit: "OK", fields: [{ key: "why", label: "Reason", value: why }] });
  try {
    const result = await session.importFolder(target.boardId, target.x, target.y);
    if (result === null) return;
    if ("problem" in result) return fail(result.problem);
    if (!runCommand(result.command)) return;
    placed?.(result.rootId);
    const name = session.store.get("items", result.rootId)?.name ?? "";
    const cards = result.command.ops.filter((op) => op.table === "items").length - 1;
    const fields = [{ key: "came", label: "Imported", value: t("\"{0}\": {1} items, {2} files of saved pages and marks", name, String(cards), String(result.files)) }];
    if (result.left > 0) fields.push({ key: "left", label: "Not imported", value: t("{0} items of its trash or lost and found (the other vault keeps them)", String(result.left)) });
    fields.push({ key: "backup", label: "Backup", value: result.backup });
    void actions.askFields({ title: "Vault imported", submit: "OK", fields });
  } catch (problem) {
    fail(String(problem).replace(/^Error: /, ""));
  }
}
