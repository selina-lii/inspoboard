/// <reference path="./turndown-plugin-gfm.d.ts" />
// Formatted text on the clipboard (SPEC 7.5): HTML (web pages, other apps) as Markdown in a paste, and Markdown as
// HTML in a copy. Turndown (HTML → Markdown) and marked (Markdown → HTML) do the work.

import { marked } from "marked";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

/** A mark in the HTML of a copy from Inspoboard: a paste of it uses the plain text, which is the Markdown itself. */
export const OWN_HTML_MARK = '<meta name="generator" content="Inspoboard">';

/** True if the HTML has formatting that Markdown keeps (headings, bold, lists, links, …); else a paste is plain text. */
export function hasFormatting(html: string): boolean {
  return /<(h[1-6]|b|strong|i|em|u|s|del|strike|ul|ol|li|a\s|blockquote|pre|code|table)\b/i.test(html);
}

let service: TurndownService | null = null;

function turndown(): TurndownService {
  if (service !== null) return service;
  service = new TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*", strongDelimiter: "**" });
  service.use(gfm);
  // Markdown has no underline: the editor shows <u>…</u> (formatting.ts).
  service.addRule("underline", { filter: ["u", "ins"], replacement: (content) => (content.trim() === "" ? content : `<u>${content}</u>`) });
  // List items with one space after the mark ("- one", not "-   one"); the lines of an item go under its text.
  service.addRule("listItem", {
    filter: "li",
    replacement: (content, node) => {
      const parent = node.parentNode as HTMLElement | null;
      let prefix = "- ";
      if (parent?.nodeName === "OL") {
        const start = Number(parent.getAttribute("start") ?? "1");
        prefix = `${(Number.isFinite(start) ? start : 1) + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      const body = content.replace(/^\n+/, "").replace(/\n+$/, "\n").replace(/\n/gm, `\n${" ".repeat(prefix.length)}`);
      return prefix + body + (node.nextSibling !== null && !body.endsWith("\n") ? "\n" : "");
    },
  });
  // Parts of a page that are no text.
  service.remove(["script", "style", "noscript", "iframe", "object", "embed"]);
  return service;
}

/** Markdown of pasted HTML. */
export function htmlToMarkdown(html: string): string {
  return turndown()
    .turndown(html)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * HTML of copied Markdown, for apps that read formatted text. Each line break stays a line break (the editor shows
 * lines as they are). Links to items of the vault become their text: other apps cannot open them.
 */
export function markdownToHtml(markdown: string): string {
  const renderer = new marked.Renderer();
  const link = renderer.link.bind(renderer);
  renderer.link = function (token) {
    return /^(https?|mailto):/i.test(token.href) ? link(token) : this.parser.parseInline(token.tokens);
  };
  return OWN_HTML_MARK + (marked.parse(markdown, { gfm: true, breaks: true, async: false, renderer }) as string);
}
