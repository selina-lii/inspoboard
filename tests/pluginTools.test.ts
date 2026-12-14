// Protocol 2 tools (docs/PLUGIN-PROTOCOL-2.md section 4): the readers of `info` tools and tool outputs, and the store
// catalog (site/store/catalog.json).
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { readDetails, readToolOutput, readTools } from "../src/io/plugins";
import { STORE } from "../src/ui/plugins/PluginStore";
import { compareVersions } from "../src/ui/plugins/pluginList";

describe("protocol 2 tools", () => {
  it("reads tools and drops bad inputs", () => {
    const tools = readTools([
      {
        id: "check",
        title: "Check a name",
        inputs: [
          { key: "word", kind: "text", label: "Word", maxLength: 200, required: true },
          { key: "depth", kind: "choice", default: "nope", choices: [{ value: "exact" }, { value: "smart", label: "Smart" }] },
          { key: "doc", kind: "document" },
          { key: "empty", kind: "choice", choices: [] },
        ],
        output: "results",
        places: ["panel", "site", 3],
      },
      { title: "no id" },
    ]);
    expect(tools).toHaveLength(1);
    expect(tools[0]!.inputs.map((input) => input.key)).toEqual(["word", "depth"]);
    expect(tools[0]!.inputs[1]!.default).toBe("exact");
    expect(tools[0]!.inputs[0]!.maxLength).toBe(200);
    expect(tools[0]!.places).toEqual(["panel", "site"]);
    expect(readDetails({ tools: [{ id: "a" }] }, "X").tools[0]!.output).toBe("results");
    expect(readDetails({}, "X").tools).toEqual([]);
  });

  it("reads folder inputs: no default path, write only when asked", () => {
    const [tool] = readTools([
      {
        id: "join",
        title: "Join",
        inputs: [
          { key: "node", kind: "folder", label: "Node", write: true, default: "/etc", required: true },
          { key: "data", kind: "folder", label: "Data" },
          { key: "note", kind: "text", label: "Note", write: true },
        ],
        output: "results",
        places: ["panel"],
      },
    ]);
    expect(tool!.inputs.map((input) => [input.key, input.kind, input.default, input.write])).toEqual([
      ["node", "folder", "", true],
      ["data", "folder", "", false],
      ["note", "text", "", false],
    ]);
  });

  it("reads tool outputs: scores clamped, links https only", () => {
    const output = readToolOutput("results", {
      summary: "Careful",
      results: [
        { title: "merde", score: 3, link: "javascript:alert(1)", badges: [{ text: "Can offend", tone: "warning" }, { tone: "x" }], tags: ["French", 4] },
        { title: "ok", score: -1, link: "https://en.wiktionary.org/wiki/ok" },
        { score: 1 },
      ],
    });
    expect(output.kind).toBe("results");
    if (output.kind !== "results") return;
    expect(output.results).toHaveLength(2);
    expect(output.results[0]!.score).toBe(1);
    expect(output.results[0]!.link).toBeNull();
    expect(output.results[0]!.badges).toEqual([{ text: "Can offend", tone: "warning" }]);
    expect(output.results[0]!.tags).toEqual(["French"]);
    expect(output.results[1]!.score).toBe(0);
    expect(output.results[1]!.link).toBe("https://en.wiktionary.org/wiki/ok");
    expect(readToolOutput("text", { text: 5 })).toEqual({ kind: "text", text: "" });
    expect(readToolOutput("table", { columns: ["a"], rows: [[1, 2]] })).toEqual({ kind: "table", columns: ["a"], rows: [["1"]] });
  });
});

describe("plugin store", () => {
  it("has the catalog up to date, without test plugins", () => {
    execFileSync("node", ["scripts/store-catalog.mjs", "--check"]);
    expect(STORE.some((entry) => entry.id === "name-check" && entry.sandbox && entry.data === "input-only")).toBe(true);
    expect(STORE.some((entry) => entry.id === "sandbox-probe")).toBe(false);
    // An online plugin never gets app data (the same rule as the host).
    for (const entry of STORE.filter((one) => one.protocol >= 2 && one.network !== null)) expect(entry.data).toBe("input-only");
  });

  it("compares versions", () => {
    expect(compareVersions("0.2.10", "0.2.9")).toBe(1);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBe(-1);
  });
});
