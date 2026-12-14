// "New vault…": a name and a location (default: Documents). The app makes the folder <location>/<name> and the
// vault in it. A folder of that name with files in it is never used (the backend refuses it).

import { useEffect, useState } from "react";
import type { Backend } from "../../io/backend";
import { MovablePanel } from "./movable";
import { isComposing } from "./keys";
import { t } from "../i18n/i18n";
import "../dialogs/dialogs.css";

type Props = { backend: Backend; onCreated(folder: string): void; onCancel(): void };

export function NewVaultDialog({ backend, onCreated, onCancel }: Props) {
  const [name, setName] = useState(() => t("My vault"));
  const [location, setLocation] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void backend.defaultVaultLocation().then((folder) => setLocation((current) => current ?? folder));
  }, [backend]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);
  const valid = name.trim() !== "" && location !== null && !busy;
  const choose = async () => {
    const folder = await backend.chooseFolder(t("Select where the new vault goes"));
    if (folder !== null) setLocation(folder);
  };
  const create = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await backend.createVaultFolder(location, name));
    } catch (problem) {
      setError(String(problem));
      setBusy(false);
    }
  };
  const separator = location?.includes("\\") === true ? "\\" : "/";
  return (
    <div className="dialog-backdrop" onMouseDown={onCancel}>
      <MovablePanel className="dialog fields-dialog" titleClassName="dialog-title" label="New vault" title="New vault" onMouseDown={(event) => event.stopPropagation()}>
        <label className="fields-row">
          <span>Name</span>
          <input
            autoFocus
            value={name}
            spellCheck={false}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => !isComposing(event) && event.key === "Enter" && void create()}
          />
        </label>
        <div className="fields-row">
          <span>Location</span>
          <div className="vault-location">
            <span className="vault-location-path" title={location ?? ""}><bdi>{location ?? "…"}</bdi></span>
            <button onClick={() => void choose()}>Choose…</button>
          </div>
          {location !== null && name.trim() !== "" && <span className="setting-help">{t("The vault folder: {0}", `${location}${separator}${name.trim()}`)}</span>}
          {error !== null && <span className="error">{error}</span>}
        </div>
        <div className="fields-buttons">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={!valid} onClick={() => void create()}>
            Create
          </button>
        </div>
      </MovablePanel>
    </div>
  );
}
