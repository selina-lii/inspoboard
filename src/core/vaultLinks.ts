// Links to a different vault. See docs/SPEC.md section 2.3.
// Syntax: [label](vault:<folder>?root=<root ID>&item=<item ID>). The folder is the full path of the other vault
// (Markdown needs no spaces in it: they are written as %20). "root" is the ID of the root board of that vault: it
// tells if the folder still holds the same vault. "item" is optional: the item to show in that vault.

import type { Id } from "./types";

export const VAULT_URL_PREFIX = "vault:";

export type VaultLink = { folder: string; root?: Id; item?: Id };

const ID = /^[0-9a-z]{12}$/;

/** The URL of a link to a vault (and an item in it). */
export function vaultUrl(link: VaultLink): string {
  // encodeURI keeps "/" and ":"; the brackets and the characters that end a Markdown link target are also written as %XX.
  const folder = encodeURI(link.folder).replace(/[()[\]?#]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  const query = [link.root !== undefined ? `root=${link.root}` : "", link.item !== undefined ? `item=${link.item}` : ""].filter(Boolean).join("&");
  return `${VAULT_URL_PREFIX}${folder}${query === "" ? "" : `?${query}`}`;
}

/** The parts of a vault link URL, or null if it is not one. */
export function parseVaultUrl(url: string): VaultLink | null {
  if (!url.startsWith(VAULT_URL_PREFIX)) return null;
  const [path = "", query = ""] = url.slice(VAULT_URL_PREFIX.length).split("?", 2);
  let folder: string;
  try {
    folder = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (folder === "") return null;
  const link: VaultLink = { folder };
  for (const part of query.split("&")) {
    const [key, value = ""] = part.split("=", 2);
    if ((key === "root" || key === "item") && ID.test(value)) link[key] = value;
  }
  return link;
}

/** Markdown for a link to a vault. The label loses brackets, which would end it. */
export function vaultLinkMarkdown(label: string, link: VaultLink): string {
  const words = label.replace(/[[\]\n]/g, " ").replace(/\s+/g, " ").trim();
  return `[${words === "" ? "vault" : words}](${vaultUrl(link)})`;
}

/** The last part of a folder path: the name of the vault folder. */
export function folderName(folder: string): string {
  return folder.replace(/\/+$/, "").split("/").pop() ?? folder;
}
