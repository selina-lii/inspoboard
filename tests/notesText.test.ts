import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { markdownToNotes, notesToMarkdown } from "../src/ui/editor/notesText";

const copy = new Uint8Array(readFileSync(new URL("./fixtures/notes-copy.bin", import.meta.url)));

describe("Apple Notes text", () => {
  it("becomes Markdown with its styles", () => {
    expect(notesToMarkdown(copy).split("\n")).toEqual([
      "# This is a title",
      "## This is a heading",
      "### A subheading",
      "Normal body text",
      "<u>Underscored</u>",
      "*Italic*",
      "**Bold**",
      "~~strikestrough~~",
      '<span style="color: #ec4899">Text color - pink</span>',
      '<span style="color: #a855f7">Purple text</span>',
      '<span style="color: #f97316">Orange</span>',
      '<span style="color: #14b8a6">Mint</span>',
      '<span style="color: #3b82f6">blue</span>',
      "",
      "Accommodating formats below is optional",
      "- [ ] Checklist",
      "* Bullet",
      "1. Numbered list",
      "2. ",
      "- Dashed lise",
      "> Block quote",
    ]);
  });

  it("goes back to Notes with the same styles", () => {
    const markdown = notesToMarkdown(copy);
    expect(notesToMarkdown(markdownToNotes(markdown))).toBe(markdown);
  });

  it("keeps marks, links, levels, and code", () => {
    const markdown = [
      "Some **bold *and italic*** and [a link](https://example.com) and [an item](item:abc)",
      "- [x] Done",
      "  - Inner dash",
      "```",
      "code line",
      "```",
      "a_b and \\*stars\\*",
    ].join("\n");
    expect(notesToMarkdown(markdownToNotes(markdown)).split("\n")).toEqual([
      "Some **bold** ***and italic*** and [a link](https://example.com) and an item",
      "- [x] Done",
      "  - Inner dash",
      "```",
      "code line",
      "```",
      "a_b and \\*stars\\*",
    ]);
  });

  it("escapes text that would read as Markdown", () => {
    const markdown = notesToMarkdown(markdownToNotes("\\# not a heading\n2 \\* 3"));
    expect(markdown).toBe("\\# not a heading\n2 \\* 3");
  });
});

describe("HTML on the clipboard", () => {
  it("becomes Markdown with headings, marks, and lists", async () => {
    const { hasFormatting, htmlToMarkdown } = await import("../src/ui/editor/richText");
    const html = "<h1>Title</h1><h2>Part</h2><p>Some <b>bold</b>, <i>italic</i>, <u>under</u> and <a href=\"https://example.com\">a link</a>.</p><ul><li>one</li><li>two</li></ul>";
    expect(htmlToMarkdown("<ol start=\"3\"><li>c</li><li>d<ul><li>inner</li></ul></li></ol>")).toBe("3. c\n4. d\n   - inner");
    expect(hasFormatting(html)).toBe(true);
    expect(hasFormatting("<span>plain</span>")).toBe(false);
    expect(htmlToMarkdown(html).split("\n")).toEqual([
      "# Title",
      "",
      "## Part",
      "",
      "Some **bold**, *italic*, <u>under</u> and [a link](https://example.com).",
      "",
      "- one",
      "- two",
    ]);
  });

  it("comes from Markdown, with a mark that a paste in Inspoboard knows", async () => {
    const { markdownToHtml, OWN_HTML_MARK } = await import("../src/ui/editor/richText");
    const html = markdownToHtml("# Title\nline one\nline two with **bold** and [an item](item:abc)\n- [x] done");
    expect(html.startsWith(OWN_HTML_MARK)).toBe(true);
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("line one<br>");
    expect(html).toContain("<strong>bold</strong> and an item");
    expect(html).toContain('type="checkbox"');
  });
});
