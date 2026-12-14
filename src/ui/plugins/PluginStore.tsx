// Plugins › Store (docs/PLUGIN-PROTOCOL-2.md section 9): the plugin marketplace of the app. The catalog
// (site/store/catalog.json, written by scripts/store-catalog.mjs) is part of the app build. Install downloads the
// package of the newest release through the network gate (src-tauri/src/plugin_store.rs), checks its SHA-256, and
// shows the usual checks and trust prompt. The core app has no network code (SPEC P6).
// Also: what a plugin can see and where it goes online (the details of an installed plugin show the same lines).

import {
  ArrowLeft,
  Boxes,
  Check,
  Download,
  Globe,
  LoaderCircle,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { PluginManagerHost, StoreList } from "../../io/backend";
import catalogFile from "../../../site/store/catalog.json";
import { t } from "../i18n/i18n";
import { formatBytes } from "./PluginManager";
import type { Plugin } from "./pluginsContext";
import { filterRows, listPlugins, type CatalogEntry, type Filter, type PluginState } from "./pluginList";

/** The store page of the website. A plugin page: `#<id>`. */
export const STORE_PAGE = "https://selina-lii.github.io/inspoboard/store.html";

export type StoreEntry = CatalogEntry;

export const STORE: StoreEntry[] = (catalogFile as { plugins: StoreEntry[] })
  .plugins;

function seesText(data: string | null | undefined): string {
  if (data === "vault")
    return t("It can read the texts of your vault (offline only).");
  if (data === "folders")
    return t(
      "It gets only the folders that you allow: no other files, no vault that is open.",
    );
  if (data === "document")
    return t("It gets the items, page, or PDF that you send it.");
  return t("It gets only what you type into it.");
}

/** What a plugin can see, where it goes online, and how it runs. */
export function PluginPrivacy({
  data,
  network,
  sandbox,
  packsOnly,
  gate,
}: {
  data: string | null | undefined;
  network: StoreEntry["network"] | undefined;
  sandbox: boolean;
  packsOnly?: boolean;
  gate?: boolean;
}) {
  const hosts = network?.hosts ?? [];
  return (
    <div className="plugin-privacy">
      <div>
        <Lock size={12} /> {seesText(data)}
      </div>
      <div>
        <Globe size={12} />{" "}
        {gate === true ? (
          t(
            "It sends the web requests of sandboxed plugins, after the app checks them.",
          )
        ) : hosts.length === 0 ? (
          t("Offline: it does not go online.")
        ) : (
          <>
            {packsOnly === true
              ? t("Goes online only to download its packs:")
              : t("Goes online:")}{" "}
            <span translate="no">
              {hosts
                .map((host) => (host === "*" ? t("any site") : host))
                .join(", ")}
            </span>
          </>
        )}
      </div>
      <div>
        <ShieldCheck size={12} />{" "}
        {sandbox
          ? t(
              "Runs in the plugin sandbox: no files outside its folder, network only through the app's checks.",
            )
          : t("Runs as a program of yours: no sandbox.")}
      </div>
    </div>
  );
}

/** The privacy lines of an installed plugin (from its ticket; protocol 1: from the catalog, if it is there). */
export function InstalledPrivacy({ plugin }: { plugin: Plugin }) {
  const v2 = (plugin.protocol ?? 1) >= 2;
  const entry = STORE.find((one) => one.id === plugin.name);
  return (
    <PluginPrivacy
      data={v2 ? plugin.data : entry?.data}
      network={v2 ? plugin.network : entry?.network}
      sandbox={plugin.sandboxed ?? v2}
      packsOnly={!v2 && entry?.packsOnly === true}
      gate={plugin.role === "netgate"}
    />
  );
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "updates", label: "Updates" },
  { id: "installed", label: "Installed" },
  { id: "offline", label: "Offline" },
  { id: "online", label: "Goes online" },
  { id: "lab", label: "Lab" },
];

/**
 * The Plugin store window: the plugin marketplace of the app, and the place to manage installed plugins. The catalog is part of the app build; the versions that can be
 * installed come from the releases, through the network gate (src-tauri/src/plugin_store.rs). Install downloads the
 * package, checks its SHA-256, and shows the usual checks and trust prompt (`onInstall`).
 */
export function StoreView({
  installed,
  store,
  busyId,
  onInstall,
  onInstallLocal,
  selected,
  onSelect,
  renderInstalled,
}: {
  installed: Plugin[];
  store: PluginManagerHost["store"];
  busyId: string | null;
  onInstall(id: string): void;
  onInstallLocal(id: string, python: string): void;
  selected: string | null;
  onSelect(id: string | null): void;
  renderInstalled(plugin: Plugin): ReactNode;
}) {
  const [list, setList] = useState<StoreList | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    if (store === undefined) return;
    setLoading(true);
    setProblem(null);
    try {
      setList(await store.list());
    } catch (error) {
      setProblem(String(error).replace(/^Error: /, ""));
    } finally {
      setLoading(false);
    }
  }, [store]);
  useEffect(() => {
    void load();
  }, [load]);

  const setup = async () => {
    if (store === undefined) return;
    setLoading(true);
    setProblem(null);
    try {
      await store.setup();
      await load();
    } catch (error) {
      setProblem(String(error).replace(/^Error: /, ""));
      setLoading(false);
    }
  };

  const rows = listPlugins(STORE, installed, list);
  const shown = filterRows(rows, query, filter);
  const updates = rows.filter((row) => row.state.kind === "update").length;
  const current = rows.find((row) => row.entry.id === selected) ?? null;

  const action = (
    entry: StoreEntry,
    status: PluginState,
    have: Plugin | undefined,
    card = false,
  ) => {
    const busy = busyId === entry.id;
    // A card shows only buttons; the notes are on the plugin page.
    if (card && status.kind === "no-release") return null;
    if (status.kind === "installed") {
      return (
        <button
          className="plugin-store-open"
          onClick={() => onSelect(entry.id)}
        >
          <Check size={12} /> {t("Installed")}
        </button>
      );
    }
    // Built on this computer: the card opens the page, where the Python field and Install are.
    if (status.kind === "build")
      return card ? (
        <button className="plugin-store-install" disabled={store === undefined} onClick={() => onSelect(entry.id)}>
          <Download size={12} /> {t("Install")}
        </button>
      ) : null;
    if (status.kind === "no-release")
      return <span className="muted plugin-store-note">{t("Not in a release for this system yet.")}</span>;
    if (status.kind === "no-store") return null;
    return (
      <button
        className="plugin-store-install"
        disabled={busyId !== null || list?.gate !== true}
        onClick={() => onInstall(entry.id)}
      >
        {busy ? (
          <LoaderCircle size={12} className="spin" />
        ) : (
          <Download size={12} />
        )}{" "}
        {status.kind === "update"
          ? t("Update ({0} → {1})", have!.version, status.item.version)
          : t("Install")}
      </button>
    );
  };

  const banner =
    store === undefined ? null : list !== null && !list.gate ? (
      <div className="plugin-store-banner">
        <Globe size={14} />
        <div>
          <b>{t("Set up the store")}</b>
          <div className="muted">
            {t(
              "The store downloads plugins through the Network gate plugin: the only part of Inspoboard that goes online. It reads none of your files, and the app checks each address.",
            )}
          </div>
        </div>
        {list.bundledGate ? (
          <button disabled={loading} onClick={() => void setup()}>
            {t("Set up")}
          </button>
        ) : (
          <span className="muted">
            {t("Import the Network gate plugin from a file first.")}
          </span>
        )}
      </div>
    ) : null;

  const detail = (): ReactNode => {
    if (current === null) return null;
    const { entry, installed: have, state: status } = current;
    if (have !== undefined) {
      return (
        <>
          {status.kind === "update" && (
            <div className="plugin-store-update">
              {action(entry, status, have)}
            </div>
          )}
          {renderInstalled(have)}
        </>
      );
    }
    const item =
      status.kind === "install" || status.kind === "update"
        ? status.item
        : null;
    return (
      <div className="plugin-manager-detail">
        <div className="plugin-store-page">
          <div className="plugin-store-page-head">
            <div className="plugin-store-icon big">
              <Boxes size={26} />
            </div>
            <div>
              <div className="plugin-store-page-title">
                <span translate="no">{entry.title}</span>{" "}
                {entry.lab && <span className="plugin-lab">Lab</span>}
              </div>
              <div className="muted">
                {[
                  item !== null
                    ? `${t("Version {0}", item.version)} · ${formatBytes(item.size)}`
                    : entry.version,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <span className="spacer" />
            {action(entry, status, have)}
          </div>
          <p className="plugin-store-page-text" translate="no">
            {entry.description || entry.summary}
          </p>
          {status.kind === "build" && store !== undefined && <LocalInstall id={entry.id} store={store} busy={busyId === entry.id} onInstall={(python) => onInstallLocal(entry.id, python)} />}
          <div className="plugin-store-section">{t("What it can reach")}</div>
          <PluginPrivacy
            data={entry.data}
            network={entry.network}
            sandbox={entry.sandbox}
            packsOnly={entry.packsOnly}
            gate={entry.role === "netgate"}
          />
          {entry.network?.why !== undefined &&
            entry.network?.why !== null &&
            entry.network.why !== "" && (
              <p className="muted plugin-store-why" translate="no">
                {entry.network.why}
              </p>
            )}
          <div className="plugin-store-section">{t("Systems")}</div>
          <div className="plugin-manager-chips">
            {entry.platforms.map((platform) => (
              <span key={platform} className="plugin-manager-chip">
                {platform === "macos"
                  ? "macOS"
                  : platform === "windows"
                    ? "Windows"
                    : "Linux"}
              </span>
            ))}
          </div>
          {item !== null && (
            <div className="muted plugin-store-file" translate="no">
              {item.file} · {t("from the release {0}", item.release)} ·{" "}
              {t("SHA-256 checked before the install")}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="plugin-store">
      {banner}
      <div className="plugin-store-bar">
        <label className="plugin-manager-search">
          <Search size={13} />
          <input
            value={query}
            placeholder={t("Search the store")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="plugin-store-filters">
          {FILTERS.map((one) => (
            <button
              key={one.id}
              className={filter === one.id ? "on" : ""}
              onClick={() => setFilter(one.id)}
            >
              {t(one.label)}
              {one.id === "updates" && updates > 0 && (
                <span className="plugin-store-count">{updates}</span>
              )}
            </button>
          ))}
        </div>
        <button
          className="icon-button small"
          disabled={loading || store === undefined}
          data-tip={t("Check for new versions")}
          onClick={() => void load()}
        >
          {loading ? (
            <LoaderCircle size={13} className="spin" />
          ) : (
            <RefreshCw size={13} />
          )}
        </button>
      </div>
      {problem !== null && <div className="plugin-error">{problem}</div>}
      {current !== null ? (
        <div className="plugin-store-split">
          <div className="plugin-manager-list">
            <button
              className="link-button plugin-store-back"
              onClick={() => onSelect(null)}
            >
              <ArrowLeft size={13} /> {t("All plugins")}
            </button>
            {shown.map(({ entry, installed: have }) => (
              <button
                key={entry.id}
                className={`plugin-manager-row${entry.id === current.entry.id ? " selected" : ""}${have?.enabled === false ? " off" : ""}`}
                onClick={() => onSelect(entry.id)}
              >
                <Boxes size={14} />
                <span className="plugin-manager-row-title" translate="no">
                  {entry.title}
                </span>
                {have?.problem !== null && have?.problem !== undefined && (
                  <XCircle size={12} className="plugin-manager-bad" />
                )}
                {have !== undefined ? (
                  <Check size={12} className="plugin-store-have" />
                ) : null}
              </button>
            ))}
          </div>
          {detail()}
        </div>
      ) : (
        <div className="plugin-store-grid">
          {shown.map(({ entry, installed: have, state: status }) => (
            <div
              key={entry.id}
              className="plugin-store-card"
              role="button"
              tabIndex={0}
              onClick={(event) =>
                (event.target as Element).closest("button") === null &&
                onSelect(entry.id)
              }
              onKeyDown={(event) => event.key === "Enter" && onSelect(entry.id)}
            >
              <div className="plugin-store-card-head">
                <div className="plugin-store-icon">
                  <Boxes size={16} />
                </div>
                <span className="plugin-store-title" translate="no">
                  {entry.title}
                </span>
                {entry.lab && <span className="plugin-lab">Lab</span>}
                {have?.problem !== null && have?.problem !== undefined && (
                  <XCircle size={13} className="plugin-manager-bad" />
                )}
                {have?.enabled === false && (
                  <span className="plugin-manager-badge">{t("Off")}</span>
                )}
              </div>
              <div className="plugin-store-summary" translate="no">
                {entry.summary}
              </div>
              <div className="plugin-store-foot">
                <span className="muted">
                  {status.kind === "install" || status.kind === "update"
                    ? status.item.version
                    : entry.version}
                </span>
                {action(entry, status, have, true)}
              </div>
            </div>
          ))}
          {shown.length === 0 && (
            <div className="plugin-manager-hint">{t("No plugin matches.")}</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Install of a plugin that the app builds on this computer (the spike sort helper): the Python to use. The app fills
 * in the first Python that can import its packages; the user can paste another path, or Browse….
 */
function LocalInstall({ id, store, busy, onInstall }: { id: string; store: NonNullable<PluginManagerHost["store"]>; busy: boolean; onInstall(python: string): void }) {
  const [python, setPython] = useState("");
  const [looking, setLooking] = useState(true);
  useEffect(() => {
    let live = true;
    store
      .findPython(id)
      .then((found) => live && found !== null && setPython((typed) => (typed === "" ? found : typed)))
      .catch(() => undefined)
      .finally(() => live && setLooking(false));
    return () => {
      live = false;
    };
  }, [id, store]);
  return (
    <div className="plugin-store-python">
      <div className="plugin-store-section">{t("Python with NeuroPy")}</div>
      <div className="plugin-store-python-row">
        <input value={python} placeholder={looking ? t("Looking for a Python with NeuroPy…") : t("Paste the path of its Python, or of its environment folder.")} spellCheck={false} onChange={(event) => setPython(event.target.value)} onKeyDown={(event) => event.key === "Enter" && python.trim() !== "" && onInstall(python)} />
        <button onClick={() => void store.pickFile().then((path) => path !== null && setPython(path))}>{t("Browse…")}</button>
        <button className="plugin-store-install" disabled={python.trim() === "" || busy} onClick={() => onInstall(python)}>
          {busy ? <LoaderCircle size={12} className="spin" /> : <Download size={12} />} {t("Install")}
        </button>
      </div>
      {!looking && python === "" && <div className="muted">{t("No Python on this computer can import NeuroPy. Paste the path of the Python of your NeuroPy environment.")}</div>}
    </div>
  );
}
