// The Plugin store window (SPEC 7.7): all plugins (store catalog and installed), details, turn on or off, remove, and import.
// No network: the user downloads a plugin package (.zip or folder) with the web browser, and imports it from disk.
// The look is the link bench look: a half-transparent panel.

import { AlertTriangle, Check, ChevronDown, ExternalLink, FolderOpen, LoaderCircle, Power, Trash2, Upload, Wrench, X, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { PluginCandidate, PluginCheck, PluginInspection } from "../../io/backend";
import { t, translate } from "../i18n/i18n";
import type { PluginManagerHost } from "../../io/backend";
import { pluginIcon } from "./PluginMenu";
import { InstalledPrivacy, StoreView } from "./PluginStore";
import { toggleToolPanel } from "./tools/ToolPanels";
import { usePluginHost, usePlugins, type Plugin } from "./pluginsContext";
import "./pluginManager.css";

/** Where to find plugins. It opens in the web browser of the system: the app itself does not go online. */
export const PLUGINS_PAGE = "https://github.com/selina-lii/inspoboard/releases";

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The text of a check (plugin_install.rs sends a code and values). */
export function checkText(check: PluginCheck): string {
  const [a = "", b = ""] = check.values;
  switch (check.code) {
    case "ticket":
      return t("Plugin ticket (plugin.json), protocol {0}", a);
    case "ticket-protocol":
      return t("The ticket uses protocol {0}. This app uses protocol {1}.", a, b);
    case "ticket-rules":
      return t("The ticket breaks a rule: {0}", a);
    case "ticket-unreadable":
      return t("The ticket (plugin.json) cannot be read: {0}", a);
    case "name-invalid":
      return t("\"{0}\" cannot be a plugin name (use lower-case letters, digits, - and _)", a);
    case "program-there":
      return t("Its program \"{0}\" is in the package", a);
    case "program-fits":
      return t("A program for this computer ({0}, {1})", t(a), t(b));
    case "program-rosetta":
      return t("A program for Intel Macs: it runs through Rosetta 2, more slowly");
    case "program-other-processor":
      return t("The program is for {0}, not for this computer ({1})", t(a), t(b));
    case "program-other-system":
      return t("The program is for {0}, not for {1}", t(a), t(b));
    case "program-script":
      return t("A script, not a compiled program: it can do all that a program can");
    case "program-unknown":
      return t("Its program is not a program that this computer can run");
    case "program-source-only":
      return t("Its program \"{0}\" is missing: this is source code. Build it first (see its README).", a);
    case "program-missing":
      return t("Its program \"{0}\" is not in the package", a);
    case "links":
      return t("It has links to files outside its folder");
    case "too-large":
      return t("It is larger than 4 GB ({0})", formatBytes(Number(a)));
    case "size":
      return t("{0} in {1} files", formatBytes(Number(a)), b);
    case "lab":
      return t("Experimental (Lab): it can change or go away");
    case "replaces":
      return a === "" ? t("Replaces the installed plugin of this name. Its downloaded packs stay.") : t("Replaces the installed version {0}. Its downloaded packs stay.", a);
    default:
      return check.code;
  }
}

const CAPABILITIES: Record<string, string> = {
  "transform-text": "Translates texts (shown next to the text)",
  "convert-text": "Converts texts in place (undo gives them back)",
  "speak-text": "Reads aloud",
  "math-text": "Formulas as words",
  "math-image": "Finds formulas in PDF pages",
  "save-page": "Saves web pages and PDFs",
  "media-info": "Reads the details of media links",
  "ask-vault": "Answers questions about your notes",
  "compare-text": "Compares two items",
};

function CheckRow({ check }: { check: PluginCheck }) {
  const Icon = check.level === "ok" ? Check : check.level === "warn" ? AlertTriangle : XCircle;
  return (
    <li className={`plugin-check-row ${check.level}`}>
      <Icon size={13} />
      <span>{checkText(check)}</span>
    </li>
  );
}

/** "Imported from <file> on <date> (downloaded with <program>)", or "Installed by hand". */
function origin(plugin: Plugin): string {
  const record = plugin.installed;
  if (record === null || record === undefined) return t("Installed by hand");
  const date = new Date(record.at * 1000).toLocaleDateString();
  const base = t("Imported from {0} on {1}", record.from, date);
  if (record.internet === undefined) return base;
  return `${base} · ${record.internet === "" ? t("downloaded from the internet") : t("downloaded with {0}", record.internet)}`;
}

type Importing = { path: string; inspection: PluginInspection; chosen: string; busy: boolean; error: string | null };

export function PluginManager({ startImport, startPlugin, onClose }: { startImport: "zip" | "folder" | "store" | null; startPlugin?: string | null; onClose(): void }) {
  const plugins = usePlugins();
  const manager = plugins.manager!;
  // The plugin page that is open (installed: its settings; not installed: its store page), or null: all plugins.
  const [selected, setSelected] = useState<string | null>(startPlugin ?? null);
  const [importing, setImporting] = useState<Importing | null>(null);
  const [importMenu, setImportMenu] = useState(false);
  // The store plugin that is downloading (Install), or null.
  const [downloading, setDownloading] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startImporting = useCallback(
    async (kind: "zip" | "folder") => {
      setImportMenu(false);
      setError(null);
      if (plugins.folder === null) {
        setError(t("Select a plugins folder first (Settings → Plugins)."));
        return;
      }
      const path = await manager.choosePackage(kind);
      if (path === null) return;
      try {
        const inspection = await manager.inspect(path);
        if (inspection.candidates.length === 0) {
          setError(t("{0} has no plugin ticket (plugin.json). It is not an Inspoboard plugin.", inspection.package));
          return;
        }
        const first = inspection.candidates.find((candidate) => candidate.installable) ?? inspection.candidates[0]!;
        setImporting({ path, inspection, chosen: first.path, busy: false, error: null });
      } catch (problem) {
        setError(String(problem));
      }
    },
    [manager, plugins.folder],
  );

  useEffect(() => {
    if (startImport === "zip" || startImport === "folder") void startImporting(startImport);
    // Only when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (importing !== null) setImporting(null);
      else if (selected !== null) setSelected(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [importing, selected, onClose]);

  /** Store › Install: download and check the package, then the usual checks and trust prompt. */
  const installFromStore = async (id: string) => {
    if (manager.store === undefined) return;
    setError(null);
    setDownloading(id);
    try {
      const { path, inspection } = await manager.store.download(id);
      const first = inspection.candidates.find((candidate) => candidate.installable) ?? inspection.candidates[0];
      if (first === undefined) throw new Error(t("{0} has no plugin ticket (plugin.json). It is not an Inspoboard plugin.", inspection.package));
      setImporting({ path, inspection, chosen: first.path, busy: false, error: null });
    } catch (problem) {
      setError(String(problem).replace(/^Error: /, ""));
    } finally {
      setDownloading(null);
    }
  };

  /**
   * Store › Install of a plugin without a release package (the spike sort helper): a window that first looks for a
   * Python that can import its packages and tries it, then lets the user type a Python (and a code folder, as in
   * PYTHONPATH) and try again, until the install works or the user cancels.
   */
  const [pythonWindow, setPythonWindow] = useState<{ id: string } | null>(null);
  const installed = async (name: string) => {
    setPythonWindow(null);
    await plugins.reload();
    setSelected(name);
  };

  const install = async () => {
    if (importing === null) return;
    setImporting({ ...importing, busy: true, error: null });
    try {
      const name = await manager.install(importing.path, importing.chosen);
      await plugins.reload();
      setSelected(name);
      setImporting(null);
    } catch (problem) {
      setImporting({ ...importing, busy: false, error: String(problem) });
    }
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await plugins.reload();
    } catch (problem) {
      setError(String(problem));
    } finally {
      setBusy(false);
    }
  };

  const uninstall = (plugin: Plugin) =>
    run(async () => {
      const size = await manager.folderSize(plugin.name);
      const title = plugin.details?.title ?? plugin.title;
      if (!window.confirm(t("Move \"{0}\" ({1}, with its downloaded packs) to the Trash?\n\nYou can put it back from the Trash.", title, formatBytes(size)))) return;
      await manager.uninstall(plugin.name);
      setSelected(null);
    });

  // In a portal: above the Settings dialog (which can open it), whatever the stacking of the workspace.
  return createPortal(
    <div className="plugin-manager-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="plugin-manager" role="dialog" aria-label={t("Plugin store")}>
        <div className="plugin-manager-head">
          <span className="plugin-manager-title">{t("Plugin store")}</span>
          <span className="muted plugin-manager-count">{t("{0} installed", String(plugins.installed.length))}</span>
          <span className="spacer" />
          <div className="plugin-manager-import">
            <button onClick={() => setImportMenu((open) => !open)} disabled={importing !== null}>
              <Upload size={13} /> {t("Import plugin")} <ChevronDown size={12} />
            </button>
            {importMenu && (
              <div className="plugin-manager-menu" onMouseLeave={() => setImportMenu(false)}>
                <button onClick={() => void startImporting("zip")}>{t("From a .zip file…")}</button>
                <button onClick={() => void startImporting("folder")}>{t("From a folder…")}</button>
              </div>
            )}
          </div>
          <button className="icon-button small" data-tip={t("Close")} data-tip-end onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        {importing !== null ? (
          <ImportView importing={importing} onChoose={(chosen) => setImporting({ ...importing, chosen })} onCancel={() => setImporting(null)} onInstall={() => void install()} />
        ) : (
          <StoreView
            installed={plugins.installed}
            store={manager.store}
            busyId={downloading}
            onInstall={(id) => void installFromStore(id)}
            onInstallLocal={(id) => setPythonWindow({ id })}
            selected={selected}
            onSelect={setSelected}
            renderInstalled={(plugin) => (
              <div className="plugin-manager-detail">
                <Details plugin={plugin} busy={busy} onToggle={() => void run(() => manager.setEnabled(plugin.name, plugin.enabled === false))} onUninstall={() => void uninstall(plugin)} />
              </div>
            )}
          />
        )}
        {pythonWindow !== null && manager.store !== undefined && <PythonWindow id={pythonWindow.id} store={manager.store} onDone={(name) => void installed(name)} onCancel={() => setPythonWindow(null)} />}
        {error !== null && <div className="plugin-error plugin-manager-message">{error}</div>}
        <div className="plugin-manager-foot muted" title={plugins.folder ?? undefined}>
          <FolderOpen size={12} /> {plugins.folder ?? t("No plugins folder")}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The folders of a plugin with `data: "folders"` (docs/PLUGIN-PROTOCOL-2.md section 7.6): the folders that it asks to
 * read (Allow), and the folders that the user allowed (Remove). The sandbox gives it these folders only.
 */
function FolderGrants({ plugin }: { plugin: Plugin }) {
  const plugins = usePlugins();
  const folders = usePluginHost()?.host.folders;
  const [problem, setProblem] = useState<string | null>(null);
  const grants = plugin.grants ?? [];
  const asks = (plugin.folders ?? []).filter((ask) => !grants.some((grant) => grant.path === ask.path));
  const act = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
      await plugins.reload();
    } catch (error) {
      setProblem(String(error).replace(/^Error: /, ""));
    }
  };
  if (folders === undefined) return null;
  return (
    <div className="plugin-folders">
      <div className="plugin-folders-title">
        <FolderOpen size={12} /> {t("Folders")}
      </div>
      {asks.map((ask) => (
        <div key={ask.path} className="plugin-folder ask">
          <div>
            <div className="plugin-folder-path" translate="no">
              {ask.path}
            </div>
            {ask.why !== undefined && ask.why !== null && ask.why !== "" && (
              <div className="muted" translate="no">
                {ask.why}
              </div>
            )}
          </div>
          <button onClick={() => void act(() => folders.allow(plugin.name, ask.path))}>{t("Allow (read only)")}</button>
        </div>
      ))}
      {grants.map((grant) => (
        <div key={grant.path} className="plugin-folder">
          <div>
            <div className="plugin-folder-path" translate="no">
              {grant.path}
            </div>
            <div className="muted">{grant.write ? t("Read and write") : t("Read only")}</div>
          </div>
          <button onClick={() => void act(() => folders.forget(plugin.name, grant.path))}>{t("Remove")}</button>
        </div>
      ))}
      {asks.length === 0 && grants.length === 0 && <div className="muted">{t("No folders yet. Choose them in the panel of a tool.")}</div>}
      {asks.length > 0 && <div className="setting-help">{t("The plugin cannot start until you allow the folders that it asks for.")}</div>}
      {problem !== null && <div className="plugin-error">{problem}</div>}
    </div>
  );
}

function Details({ plugin, busy, onToggle, onUninstall }: { plugin: Plugin; busy: boolean; onToggle(): void; onUninstall(): void }) {
  const plugins = usePlugins();
  const Icon = pluginIcon(plugin.details?.icon);
  const job = plugins.job?.plugin === plugin.name ? plugins.job : null;
  const description = plugin.details?.description || plugin.description || "";
  const on = plugin.enabled !== false;
  return (
    <div className="plugin-manager-details">
      <div className="plugin-manager-details-head">
        <Icon size={22} options={plugins.optionsOf(plugin.name)} />
        <div>
          <div className="plugin-manager-details-title">
            {plugin.details?.title ?? plugin.title} {plugin.lab === true && <span className="plugin-lab">Lab</span>}
          </div>
          <div className="muted">
            {[plugin.version, plugin.author].filter((part) => part !== undefined && part !== null && part !== "").join(" · ")}
          </div>
        </div>
      </div>
      {description !== "" && <p className="plugin-manager-description">{description}</p>}
      {plugin.homepage !== undefined && plugin.homepage !== null && plugin.homepage !== "" && (
        <button className="link-button" onClick={() => void plugins.manager?.openPage(plugin.homepage!)}>
          <ExternalLink size={12} /> {plugin.homepage}
        </button>
      )}
      {plugin.capabilities.length > 0 && (
        <div className="plugin-manager-chips">
          {plugin.capabilities.map((capability) => (
            <span key={capability} className="plugin-manager-chip" title={capability}>
              {CAPABILITIES[capability] !== undefined ? t(CAPABILITIES[capability]) : capability}
            </span>
          ))}
        </div>
      )}
      {plugin.problem !== null && <div className="plugin-error">{plugin.problem}</div>}
      <InstalledPrivacy plugin={plugin} />
      {plugin.data === "folders" && <FolderGrants plugin={plugin} />}
      {on && plugin.details !== null && plugin.details.tools.some((tool) => tool.places.includes("panel")) && (
        <div className="plugin-manager-chips">
          {plugin.details.tools
            .filter((tool) => tool.places.includes("panel"))
            .map((tool) => (
              <button key={tool.id} className="plugin-manager-chip plugin-manager-tool" onClick={() => toggleToolPanel(plugin.name, tool.id)}>
                <Wrench size={11} /> <span translate="no">{tool.title}</span>
              </button>
            ))}
        </div>
      )}
      <div className="muted plugin-manager-origin">{origin(plugin)}</div>
      {plugin.error !== null && on && <div className="plugin-error">{plugin.error}</div>}
      <div className="plugin-manager-buttons">
        <button disabled={busy} onClick={onToggle}>
          <Power size={13} /> {on ? t("Turn off") : t("Turn on")}
        </button>
        <button disabled={busy} onClick={onUninstall}>
          <Trash2 size={13} /> {t("Uninstall…")}
        </button>
        {busy && <LoaderCircle size={13} className="spin" />}
      </div>
      {!on && <div className="setting-help">{t("Off: the plugin does not start, and the app shows none of its buttons.")}</div>}
      {on &&
        plugin.details?.actions.map((action) => (
          <div key={action.id} className="plugin-action">
            <span>
              {action.label}
              {action.detail !== "" && <span className="setting-help">{action.detail}</span>}
            </span>
            <button disabled={!action.enabled || plugins.job !== null} onClick={() => void plugins.runAction(plugin.name, action.id)}>
              {job?.kind === "action" ? <LoaderCircle size={13} className="spin" /> : t("Run")}
            </button>
          </div>
        ))}
      {job?.kind === "action" && (
        <div className="plugin-job">
          <progress max={Math.max(1, job.total)} value={job.done} />
          <span className="muted">{job.label}</span>
          <button className="icon-button small" data-tip={t("Cancel")} onClick={plugins.cancel}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

function ImportView({ importing, onChoose, onCancel, onInstall }: { importing: Importing; onChoose(path: string): void; onCancel(): void; onInstall(): void }) {
  const { inspection } = importing;
  const candidate: PluginCandidate = inspection.candidates.find((entry) => entry.path === importing.chosen) ?? inspection.candidates[0]!;
  const internet = inspection.internet !== null;
  return (
    <div className="plugin-manager-importing">
      <div className="plugin-manager-package muted">{inspection.package}</div>
      {inspection.candidates.length > 1 && (
        <div className="plugin-manager-candidates">
          <span className="muted">{t("This package has {0} plugins. Import one at a time:", String(inspection.candidates.length))}</span>
          {inspection.candidates.map((entry) => (
            <label key={entry.path} className={entry.installable ? "" : "muted"}>
              <input type="radio" checked={entry.path === candidate.path} onChange={() => onChoose(entry.path)} />
              {entry.title} <span className="muted">{entry.version}</span>
              {!entry.installable && <XCircle size={12} className="plugin-manager-bad" />}
            </label>
          ))}
        </div>
      )}
      <div className="plugin-manager-details-title">
        {candidate.title} <span className="muted">{candidate.version}</span>
      </div>
      <div className="muted">{[candidate.author, t("folder \"{0}\"", candidate.name)].filter(Boolean).join(" · ")}</div>
      {candidate.description !== null && candidate.description !== "" && <p className="plugin-manager-description">{candidate.description}</p>}
      <ul className="plugin-manager-checks">
        {candidate.checks.map((check, index) => (
          <CheckRow key={index} check={check} />
        ))}
      </ul>
      {internet && candidate.installable && (
        <div className="plugin-manager-trust">
          <AlertTriangle size={16} />
          <span>
            {inspection.internet === "" ? t("This plugin came from the internet.") : t("This plugin came from the internet (downloaded with {0}).", inspection.internet!)}{" "}
            {t("A plugin is a program: it runs on this computer with your rights. Do you trust it?")}
          </span>
        </div>
      )}
      {importing.error !== null && <div className="plugin-error">{importing.error}</div>}
      <div className="plugin-manager-buttons end">
        <button onClick={onCancel}>{t("Cancel")}</button>
        <button className="primary" disabled={!candidate.installable || importing.busy} onClick={onInstall}>
          {importing.busy ? <LoaderCircle size={13} className="spin" /> : null}
          {internet ? t("I trust it: install") : candidate.replaces !== null ? t("Replace") : t("Install")}
        </button>
      </div>
    </div>
  );
}

/** The Python window of Store › Install (see PluginManager): the user gives the Python path; try until it works. */
function PythonWindow({ id, store, onDone, onCancel }: { id: string; store: NonNullable<PluginManagerHost["store"]>; onDone(name: string): void; onCancel(): void }) {
  const [python, setPython] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"install" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const tryInstall = useCallback(
    async (path: string, folder: string) => {
      setBusy("install");
      setProblem(null);
      try {
        onDone(await store.installLocal(id, path, folder.trim() === "" ? undefined : folder));
      } catch (error) {
        setProblem(translate(String(error).replace(/^Error: /, "")));
        setBusy(null);
      }
    },
    [id, store, onDone],
  );

  const browse = async (set: (path: string) => void) => {
    const path = await store.pickFile();
    if (path !== null) set(path);
  };
  const ready = python.trim() !== "" && busy === null;
  return (
    <div className="plugin-python-backdrop" onMouseDown={(event) => event.target === event.currentTarget && busy === null && onCancel()}>
      <div className="plugin-python-window" role="dialog" aria-label={t("Python with NeuroPy")}>
        <div className="plugin-manager-details-title">{t("Python with NeuroPy")}</div>
        <div className="muted">{t("The spike sort helper runs with the Python of your NeuroPy environment.")}</div>
        <label className="plugin-python-field">
          <span>{t("Python")}</span>
          <div className="plugin-store-python-row">
            <input value={python} autoFocus placeholder="~/miniforge3/envs/NeuroPy2/bin/python" spellCheck={false} disabled={busy !== null} onChange={(event) => setPython(event.target.value)} onKeyDown={(event) => event.key === "Enter" && ready && void tryInstall(python, code)} />
            <button disabled={busy !== null} onClick={() => void browse(setPython)}>
              {t("Browse…")}
            </button>
          </div>
        </label>
        <label className="plugin-python-field">
          <span>{t("NeuroPy code folder (only if NeuroPy is not installed in that Python: the folder for PYTHONPATH)")}</span>
          <div className="plugin-store-python-row">
            <input value={code} placeholder="~/NeuroPy" spellCheck={false} disabled={busy !== null} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && ready && void tryInstall(python, code)} />
          </div>
        </label>
        {busy === "install" && (
          <div className="muted">
            <LoaderCircle size={12} className="spin" /> {t("Installing…")}
          </div>
        )}
        {problem !== null && <div className="plugin-error">{problem}</div>}
        <div className="plugin-manager-buttons end">
          <button disabled={busy === "install"} onClick={onCancel}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={!ready} onClick={() => void tryInstall(python, code)}>
            {problem === null ? t("Install") : t("Try again")}
          </button>
        </div>
      </div>
    </div>
  );
}
