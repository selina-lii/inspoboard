import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkText, formatBytes } from "../src/ui/plugins/PluginManager";

describe("Plugins window", () => {
  it("has a sentence for each check code of plugin_install.rs", () => {
    const rust = readFileSync(join(import.meta.dirname, "..", "src-tauri", "src", "plugin_install.rs"), "utf8");
    const codes = new Set([...rust.matchAll(/check\("(?:ok|warn|fail)", (?:if [^{]+\{ "([a-z-]+)" \} else \{ "([a-z-]+)" \}|"([a-z-]+)")/g)].flatMap((match) => match.slice(1).filter(Boolean)));
    expect(codes.size).toBeGreaterThan(12);
    for (const code of codes) expect(checkText({ level: "ok", code, values: ["1", "2"] }), code).not.toBe(code);
  });

  it("writes sizes and checks with their values", () => {
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(3.5 * 1024 ** 2)).toBe("3.5 MB");
    expect(checkText({ level: "ok", code: "size", values: [String(2 * 1024 ** 3), "4"] })).toBe("2.0 GB in 4 files");
    expect(checkText({ level: "ok", code: "replaces", values: [""] })).toContain("Replaces the installed plugin");
  });
});
