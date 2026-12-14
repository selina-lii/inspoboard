// "Back up": a full copy of the vault data in <vault>/.backup/<time>/ (see src-tauri/src/backup.rs).
// After the copy, a message shows where it is and its size. A backup over the size limit (Settings) gets a warning.
// The backup button opens a menu: "Back up now", and the list of backups (the newest first) with their sizes.
// Each backup: rename it (a label after its time: the list stays in time order), load it (as a check out in Git: the data now becomes a new backup first, so it can be loaded again),
// show it in Finder, or delete it for good (after a confirmation; the vault does not change).

import { Archive, FolderOpen, History, LoaderCircle, PenLine, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { BackupEntry } from "../../io/backend";
import { t, uiLocale } from "../i18n/i18n";
import { MovablePanel } from "./movable";
import { useSession, useSessionState, useVaultControl } from "./sessionContext";
import { useDismiss } from "./useDismiss";

type Status = { kind: "busy" } | { kind: "done"; path: string; bytes: number; over: boolean } | { kind: "error"; message: string } | null;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Runs a backup. `status`: the message after it (where the copy is, its size), to show in the window. */
export function useBackup(): { run(): void; busy: boolean; disabled: boolean; status: ReactNode } {
  const session = useSession();
  const { readOnly, settings } = useSessionState();
  const [status, setStatus] = useState<Status>(null);
  const run = async () => {
    setStatus({ kind: "busy" });
    try {
      const info = await session.backup();
      setStatus({ kind: "done", path: info.path, bytes: info.bytes, over: info.bytes > settings.backupAlertMB * 1024 * 1024 });
    } catch (problem) {
      setStatus({ kind: "error", message: String(problem).replace(/^Error: /, "") });
    }
  };
  const busy = status?.kind === "busy";
  const message =
    status !== null && status.kind !== "busy" ? (
      <div className={`web-status${status.kind === "error" || (status.kind === "done" && status.over) ? " error" : ""}`} role="status">
        {status.kind === "error" ? (
          <span>{`The backup failed: ${status.message}`}</span>
        ) : (
          <span>
            {status.over ? (
              <strong>{`This backup is ${formatBytes(status.bytes)}: more than your limit of ${formatBytes(settings.backupAlertMB * 1024 * 1024)} (Settings). Old backups in .backup can go.`} </strong>
            ) : (
              <>{`Backed up (${formatBytes(status.bytes)}):`} </>
            )}
            <span translate="no">{status.path}</span>
          </span>
        )}
        <button className="icon-button small" data-tip="Close" data-tip-end onClick={() => setStatus(null)}>
          <X size={14} />
        </button>
      </div>
    ) : null;
  return { run: () => void run(), busy, disabled: readOnly || busy, status: message };
}

/**
 * The top bar button of a backup: it opens the backup menu (the message of a backup shows from `useBackup`).
 * `button: false`: no button (the backup button is in "More"); `open` and `setOpen` then show the menu there.
 */
export function BackupButton({ backup, button = true, open: shown, setOpen: setShown }: { backup: ReturnType<typeof useBackup>; button?: boolean; open?: boolean; setOpen?(open: boolean): void }) {
  const [own, setOwn] = useState(false);
  const open = shown ?? own;
  const setOpen = (value: boolean | ((current: boolean) => boolean)) => {
    const next = typeof value === "function" ? value(open) : value;
    if (setShown !== undefined) setShown(next);
    else setOwn(next);
  };
  const frame = useRef<HTMLSpanElement>(null);
  // A click outside closes the menu (not during a confirmation dialog: it takes no pointer events here).
  useDismiss(open, frame, () => setOpen(false));
  return (
    <span className="plugin-menu" ref={frame}>
      {button && (
        <button className={`icon-button${open ? " active" : ""}`} data-tip="Backups: back up now, or manage the backups" onClick={() => setOpen((value) => !value)}>
          {backup.busy ? <LoaderCircle size={16} className="spin" /> : <Archive size={16} />}
        </button>
      )}
      {open && <BackupPanel backup={backup} />}
    </span>
  );
}

const TIME_NAME = /^(\d{4})-(\d{2})-(\d{2})[_T](\d{2})-(\d{2})-(\d{2})(-\d+)?(.*)$/;

/** A backup folder name: its time part ("2026-10-11_12-00-00", UTC, maybe "-2"), and the rest ("_<label>", ...). */
function splitName(name: string): { time: string; date: Date; rest: string } | null {
  const match = TIME_NAME.exec(name);
  if (match === null) return null;
  const [, year, month, day, hour, minute, second, , rest] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  return { time: name.slice(0, name.length - (rest ?? "").length), date, rest: rest ?? "" };
}

/** The label that the user gave a backup ("" for none). A name without a time is all label. */
function labelOf(name: string): string {
  const parts = splitName(name);
  if (parts === null) return name;
  return parts.rest.startsWith("_") && parts.rest !== "_before-migration" && parts.rest !== "_before-restore" && parts.rest !== "_before-import" ? parts.rest.slice(1) : "";
}

/** The folder name for a new label: the time stays at the start (the list stays in time order). */
function renamed(name: string, label: string): string {
  const parts = splitName(name);
  const clean = label.trim().replace(/[/\\:]/g, "-").replace(/^\.+/, "");
  if (parts === null) return clean === "" ? name : clean;
  return clean === "" ? parts.time : `${parts.time}_${clean}`;
}

/** The time of a backup as a local date and time, with its label; a migration or a restore backup says so. */
function backupLabel(name: string): string {
  const parts = splitName(name);
  if (parts === null) return name;
  const text = parts.date.toLocaleString(uiLocale(), { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  if (parts.rest.includes("before-migration")) return t("{0} (before a migration)", text);
  if (parts.rest.includes("before-restore")) return t("{0} (before loading a backup)", text);
  if (parts.rest.includes("before-import")) return t("{0} (before an import)", text);
  const label = labelOf(name);
  return label === "" ? text : `${label} · ${text}`;
}

/** The backup menu: "Back up now", and the backups with their sizes (show in Finder, delete). */
export function BackupPanel({ backup, className = "plugin-popover backup-panel" }: { backup: ReturnType<typeof useBackup>; className?: string }) {
  const session = useSession();
  const { readOnly } = useSessionState();
  const control = useVaultControl();
  const [list, setList] = useState<BackupEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The backup whose label is edited. */
  const [renaming, setRenaming] = useState<string | null>(null);
  const load = useCallback(() => {
    void session
      .listBackups()
      .then((entries) => setList(entries))
      .catch((error: unknown) => setProblem(String(error).replace(/^Error: /, "")));
  }, [session]);
  useEffect(load, [load]);
  // A new backup: the list reads again.
  useEffect(() => {
    if (!backup.busy) load();
  }, [backup.busy, load]);
  const remove = async (entry: BackupEntry) => {
    const sure = window.confirm(t("Delete the backup of {0} ({1})?\n\nThe backup folder is deleted for good: it does not go to the trash, and Undo cannot bring it back. Your vault does not change.", backupLabel(entry.name), formatBytes(entry.bytes)));
    if (!sure) return;
    try {
      await session.deleteBackup(entry.name);
      setProblem(null);
    } catch (error) {
      setProblem(String(error).replace(/^Error: /, ""));
    }
    load();
  };
  const rename = async (entry: BackupEntry, label: string) => {
    setRenaming(null);
    const to = renamed(entry.name, label);
    if (to === entry.name) return;
    try {
      await session.renameBackup(entry.name, to);
      setProblem(null);
    } catch (error) {
      setProblem(String(error).replace(/^Error: /, ""));
    }
    load();
  };
  const restore = (entry: BackupEntry) => {
    const sure = window.confirm(
      t(
        "Load the backup of {0}?\n\nThe vault then has the data of this backup. First, the data now becomes a new backup (\"before loading a backup\"): load that one to go back. The app saves, and opens the vault again.",
        backupLabel(entry.name),
      ),
    );
    if (sure) void control?.restoreBackup(entry.name);
  };
  const total = (list ?? []).reduce((sum, entry) => sum + entry.bytes, 0);
  return (
    <MovablePanel className={className} titleClassName="plugin-popover-title" label="Backups" title="Backups">
      <div className="plugin-buttons">
        <button className="primary" disabled={backup.disabled} onClick={backup.run}>
          {backup.busy ? "Backing up…" : "Back up now"}
        </button>
      </div>
      <div className="plugin-note muted">A backup is a full copy of the vault data in its .backup folder. Load one to go back to it: the data now becomes a new backup first.</div>
      {list === null ? (
        <div className="muted">
          <LoaderCircle size={14} className="spin" />
        </div>
      ) : list.length === 0 ? (
        <div className="plugin-note muted">No backups yet.</div>
      ) : (
        <>
          <div className="plugin-skip-group">{list.length === 1 ? `1 backup · ${formatBytes(total)}` : `${list.length} backups · ${formatBytes(total)}`}</div>
          <div className="backup-list">
            {list.map((entry) => (
              <div key={entry.name} className="backup-row">
                {renaming === entry.name ? (
                  <input
                    className="backup-rename"
                    autoFocus
                    defaultValue={labelOf(entry.name)}
                    placeholder="Name of this backup"
                    dir="auto"
                    onBlur={(event) => void rename(entry, event.target.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <span className="backup-name" title={entry.path} onDoubleClick={() => !readOnly && setRenaming(entry.name)}>
                    {backupLabel(entry.name)}
                  </span>
                )}
                <span className="backup-size muted">{formatBytes(entry.bytes)}</span>
                <button className="icon-button small" data-tip="Rename this backup" disabled={readOnly} onClick={() => setRenaming(entry.name)}>
                  <PenLine size={13} />
                </button>
                <button className="icon-button small" data-tip="Load this backup (the data now becomes a new backup first)" disabled={readOnly || control === null || backup.busy} onClick={() => restore(entry)}>
                  <History size={13} />
                </button>
                <button className="icon-button small" data-tip="Show in Finder" onClick={() => void session.revealFile(entry.path).catch((error: unknown) => setProblem(String(error)))}>
                  <FolderOpen size={13} />
                </button>
                <button className="icon-button small" data-tip="Delete this backup for good" data-tip-end disabled={readOnly} onClick={() => void remove(entry)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {problem !== null && <div className="plugin-error">{problem}</div>}
    </MovablePanel>
  );
}
