import { describe, expect, it } from "vitest";
import type { StoreList } from "../src/io/backend";
import catalogFile from "../site/store/catalog.json";
import { filterRows, listPlugins, type CatalogEntry, type InstalledPlugin } from "../src/ui/plugins/pluginList";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const entry = (id: string, more: Partial<CatalogEntry> = {}): CatalogEntry => ({ id, title: id, version: "1.0.0", protocol: 2, summary: "", lab: false, role: null, data: "input-only", network: null, sandbox: true, platforms: ["macos"], ...more });
const plugin = (name: string, more: Partial<InstalledPlugin> = {}): InstalledPlugin => ({ name, title: name, version: "1.0.0", protocol: 2, problem: null, ...more });
const releases = (items: { id: string; version: string }[], gate = true): StoreList => ({ gate, bundledGate: true, items: items.map((one) => ({ ...one, file: `inspoboard-${one.id}-${one.version}-macos-universal.zip`, url: "", size: 1, sha256: "", release: "v1" })) }) as unknown as StoreList;

describe("plugin list", () => {
  it("shows each catalog plugin and each installed plugin once", () => {
    const rows = listPlugins([entry("web"), entry("voice")], [plugin("web"), plugin("mine")], null);
    expect(rows.map((row) => row.id).sort()).toEqual(["mine", "voice", "web"]);
  });

  it("shows installed plugins that cannot start or are off", () => {
    const rows = listPlugins([], [plugin("spikesort-helper", { problem: "Allow the folders" }), plugin("x", { enabled: false })], null);
    expect(rows.find((row) => row.id === "spikesort-helper")?.problem).toBe("Allow the folders");
    expect(rows.find((row) => row.id === "x")?.off).toBe(true);
  });

  it("gives each plugin a state", () => {
    const list = releases([{ id: "web", version: "1.1.0" }, { id: "voice", version: "1.0.0" }]);
    const rows = listPlugins([entry("web"), entry("voice"), entry("local", { local: true }), entry("old")], [plugin("web")], list);
    const state = (id: string) => rows.find((row) => row.id === id)?.state.kind;
    expect(state("web")).toBe("update");
    expect(state("voice")).toBe("install");
    expect(state("local")).toBe("build");
    expect(state("old")).toBe("no-release");
    expect(listPlugins([entry("old")], [], releases([], false))[0]?.state.kind).toBe("no-store");
  });

  it("filters", () => {
    const rows = listPlugins([entry("web", { network: { hosts: ["*"] } }), entry("lab", { lab: true })], [plugin("lab")], null);
    expect(filterRows(rows, "", "installed").map((row) => row.id)).toEqual(["lab"]);
    expect(filterRows(rows, "", "online").map((row) => row.id)).toEqual(["web"]);
    expect(filterRows(rows, "WE", "all").map((row) => row.id)).toEqual(["web"]);
  });

  it("the catalog has every plugin of the repository (but test plugins)", () => {
    const folder = join(__dirname, "..", "plugins");
    const ids = readdirSync(folder)
      .filter((name) => existsSync(join(folder, name, "plugin.json")))
      .filter((name) => JSON.parse(readFileSync(join(folder, name, "plugin.json"), "utf8")).test !== true);
    const catalog = (catalogFile as { plugins: { id: string }[] }).plugins.map((one) => one.id);
    expect(catalog.sort()).toEqual(ids.sort());
  });
});
