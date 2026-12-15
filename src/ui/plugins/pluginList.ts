// The one list of plugins that the Plugin store window shows (docs/PLUGIN-PROTOCOL-2.md section 9).
// A plugin is in the list if it is in the store catalog (site/store/catalog.json, all plugins of the repository) OR
// installed in the plugins folder. Nothing else decides if a plugin is shown: a plugin that cannot start, that is off,
// or that has no release package is still in the list, with its state.
// Pure functions (no React, no backend): tests/pluginList.test.ts.

import type { StoreItem, StoreList } from "../../io/backend";

/** One plugin of the catalog (scripts/store-catalog.mjs). */
export type CatalogEntry = {
  id: string;
  title: string;
  version: string;
  protocol: number;
  summary: string;
  description?: string;
  lab: boolean;
  role: string | null;
  data: string;
  network: { hosts: string[]; why?: string | null } | null;
  packsOnly?: boolean;
  sandbox: boolean;
  platforms: string[];
  /** No release package: build it on this computer (it needs your own setup, for example NeuroPy). */
  local?: boolean;
};

/** The fields of an installed plugin that the list uses (a part of PluginInfo). */
export type InstalledPlugin = {
  name: string;
  title: string;
  version: string;
  protocol?: number;
  summary?: string | null;
  description?: string | null;
  lab?: boolean;
  role?: string | null;
  data?: string | null;
  network?: { hosts: string[]; why?: string | null } | null;
  enabled?: boolean;
  problem: string | null;
};

/** What the button of a plugin does. */
export type PluginState =
  | { kind: "installed" }
  | { kind: "update"; item: StoreItem }
  | { kind: "install"; item: StoreItem }
  /** No release package: build it on this computer. */
  | { kind: "build" }
  /** The store cannot download yet (no network gate), or the releases are not read yet. */
  | { kind: "no-store" }
  /** The releases have no package for this system. */
  | { kind: "no-release" };

export type PluginRow<P extends InstalledPlugin = InstalledPlugin> = {
  id: string;
  /** The catalog entry, or one made from the installed plugin (a plugin that is not in the catalog). */
  entry: CatalogEntry;
  installed: P | undefined;
  state: PluginState;
  /** Installed, but it cannot start: the reason. */
  problem: string | null;
  off: boolean;
};

/** -1, 0, or 1: versions like "0.2.10". */
export function compareVersions(a: string, b: string): number {
  const parts = (text: string) => text.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let at = 0; at < Math.max(x.length, y.length); at += 1) {
    const difference = (x[at] ?? 0) - (y[at] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** A catalog entry for an installed plugin that is not in the catalog. */
export function entryOf(plugin: InstalledPlugin): CatalogEntry {
  const protocol = plugin.protocol ?? 1;
  return {
    id: plugin.name,
    title: plugin.title,
    version: plugin.version,
    protocol,
    summary: plugin.summary ?? plugin.description ?? "",
    description: plugin.description ?? undefined,
    lab: plugin.lab === true,
    role: plugin.role ?? null,
    data: plugin.data ?? "",
    network: plugin.network ?? null,
    sandbox: protocol >= 2,
    platforms: [],
  };
}

export function stateOf(entry: CatalogEntry, installed: InstalledPlugin | undefined, releases: StoreList | null): PluginState {
  if (entry.local === true) return installed !== undefined ? { kind: "installed" } : { kind: "build" };
  const item = releases?.items.find((one) => one.id === entry.id);
  if (installed !== undefined) return item !== undefined && compareVersions(item.version, installed.version) > 0 ? { kind: "update", item } : { kind: "installed" };
  if (item !== undefined) return { kind: "install", item };
  if (releases === null || !releases.gate) return { kind: "no-store" };
  return { kind: "no-release" };
}

/** All plugins: the catalog and the installed ones, each once, sorted by title. */
export function listPlugins<P extends InstalledPlugin>(catalog: CatalogEntry[], installed: P[], releases: StoreList | null): PluginRow<P>[] {
  const byId = new Map<string, CatalogEntry>();
  for (const entry of catalog) byId.set(entry.id, entry);
  for (const plugin of installed) if (!byId.has(plugin.name)) byId.set(plugin.name, entryOf(plugin));
  return [...byId.values()]
    .map((entry) => {
      const have = installed.find((plugin) => plugin.name === entry.id);
      return { id: entry.id, entry, installed: have, state: stateOf(entry, have, releases), problem: have?.problem ?? null, off: have?.enabled === false };
    })
    .sort((a, b) => a.entry.title.localeCompare(b.entry.title));
}

export type Filter = "all" | "updates" | "installed" | "offline" | "online" | "lab";

export function online(entry: CatalogEntry): boolean {
  return (entry.network?.hosts.length ?? 0) > 0 || entry.role === "netgate";
}

/** The rows that a search and a filter show. */
export function filterRows<R extends PluginRow>(rows: R[], query: string, filter: Filter): R[] {
  const words = query.trim().toLowerCase();
  return rows.filter(({ entry, installed, state }) => {
    if (words !== "" && ![entry.id, entry.title, entry.summary].some((text) => text.toLowerCase().includes(words))) return false;
    if (filter === "updates") return state.kind === "update";
    if (filter === "installed") return installed !== undefined;
    if (filter === "offline") return !online(entry);
    if (filter === "online") return online(entry);
    if (filter === "lab") return entry.lab;
    return true;
  });
}
