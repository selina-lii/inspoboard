import { describe, expect, it } from "vitest";
import { folderName, parseVaultUrl, vaultLinkMarkdown, vaultUrl } from "../src/core/vaultLinks";
import { Session } from "../src/io/session";
import { FakeBackend } from "./fakeBackend";
import { readTestVault } from "./helpers";

describe("vault links", () => {
  it("round-trips a folder with spaces and brackets, the root, and the item", () => {
    const link = { folder: "/Users/me/My Notes (2026)/SfN #1?", root: "m7en7rswkrw8", item: "c9r95cargi76" };
    const url = vaultUrl(link);
    expect(url).toBe("vault:/Users/me/My%20Notes%20%282026%29/SfN%20%231%3F?root=m7en7rswkrw8&item=c9r95cargi76");
    expect(url).not.toMatch(/[\s()[\]]/);
    expect(parseVaultUrl(url)).toEqual(link);
  });

  it("reads a link without an item, and drops bad IDs", () => {
    expect(parseVaultUrl("vault:/a/b?root=m7en7rswkrw8")).toEqual({ folder: "/a/b", root: "m7en7rswkrw8" });
    expect(parseVaultUrl("vault:/a/b?root=NOPE&item=x")).toEqual({ folder: "/a/b" });
    expect(parseVaultUrl("vault:")).toBeNull();
    expect(parseVaultUrl("vault:%E0%A4%A")).toBeNull();
    expect(parseVaultUrl("https://example.com")).toBeNull();
  });

  it("makes Markdown with a safe label", () => {
    expect(vaultLinkMarkdown("SfN [2026]", { folder: "/a/sfn", root: "m7en7rswkrw8" })).toBe("[SfN 2026](vault:/a/sfn?root=m7en7rswkrw8)");
    expect(vaultLinkMarkdown(" ", { folder: "/a/sfn" })).toBe("[vault](vault:/a/sfn)");
    expect(folderName("/a/sfn/")).toBe("sfn");
  });
});

describe("following a vault link", () => {
  it("tells where the link goes, or why it does not work", async () => {
    const backend = new FakeBackend(readTestVault());
    const session = await Session.open(backend, "/vault");
    backend.vaults.set("/other", "m7en7rswkrw8").set("/plain", null);
    expect(await session.vaultLinkState({ folder: "/other", root: "m7en7rswkrw8", item: "c9r95cargi76" })).toBe("open");
    expect(await session.vaultLinkState({ folder: "/other" })).toBe("open");
    expect(await session.vaultLinkState({ folder: "/other", root: "aaaaaaaaaaaa" })).toBe("other");
    expect(await session.vaultLinkState({ folder: "/plain", root: "m7en7rswkrw8" })).toBe("empty");
    expect(await session.vaultLinkState({ folder: "/gone", root: "m7en7rswkrw8" })).toBe("missing");
    // The open vault: by its folder, or by its root ID (the folder moved).
    expect(await session.vaultLinkState({ folder: "/vault" })).toBe("here");
    expect(await session.vaultLinkState({ folder: "/moved", root: session.rootId })).toBe("here");
    await session.openLinkedVault({ folder: "/other", root: "m7en7rswkrw8", item: "c9r95cargi76" });
    expect(backend.calls).toContain("window /other c9r95cargi76");
  });
});
