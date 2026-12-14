// Formatted copy and paste in the text editor (SPEC 7.5). The text stays Markdown.
// - Paste: Apple Notes text (the backend reads it from the clipboard: the WebView does not give it) and HTML (web
//   pages, other apps) become Markdown with their headings, lists, and marks. ⇧⌘V (Paste and Match Style) and the
//   setting "Keep formatting when pasting" (off) paste plain text.
// - Copy and cut: the Markdown as plain text, HTML for other apps, and Apple Notes text (a paste in Notes keeps
//   titles, headings, check lists, and colors). A paste of it in Inspoboard uses the Markdown itself.

import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownToNotes, notesToMarkdown } from "./notesText";
import { hasFormatting, htmlToMarkdown, markdownToHtml, OWN_HTML_MARK } from "./richText";

type RichClipboardEnv = {
  /** The setting "Keep formatting when pasting". */
  keepFormat(): boolean;
  /** The Apple Notes text on the system clipboard, or null. */
  notesText(): Promise<Uint8Array | null>;
  /** Puts a copy on the system clipboard (all its forms). False: not on this system. */
  write(plain: string, html: string, notes: Uint8Array | null): Promise<boolean>;
};

const insert = (view: EditorView, text: string) => view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });

export function richClipboard(env: RichClipboardEnv): Extension {
  // ⇧⌘V comes as a usual paste event: the key before it tells it apart.
  let plainUntil = 0;
  const copy = (event: ClipboardEvent, view: EditorView, cut: boolean): boolean => {
    const ranges = view.state.selection.ranges.filter((range) => !range.empty);
    if (ranges.length === 0 || event.clipboardData === null) return false;
    const markdown = ranges.map((range) => view.state.sliceDoc(range.from, range.to)).join("\n");
    let html: string;
    try {
      html = markdownToHtml(markdown);
    } catch {
      return false;
    }
    event.clipboardData.setData("text/plain", markdown);
    event.clipboardData.setData("text/html", html);
    event.preventDefault();
    if (cut && !view.state.readOnly) view.dispatch({ changes: ranges.map(({ from, to }) => ({ from, to })), userEvent: "delete.cut", scrollIntoView: true });
    // The system clipboard also gets the Notes text. It replaces what the page put there (the same text and HTML).
    let notes: Uint8Array | null = null;
    try {
      notes = markdownToNotes(markdown);
    } catch {
      // No Notes text: the plain text and the HTML stay.
    }
    env.write(markdown, html, notes).catch(() => undefined);
    return true;
  };
  return EditorView.domEventHandlers({
    keydown: (event) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v") plainUntil = Date.now() + 1000;
      return false;
    },
    copy: (event, view) => copy(event, view, false),
    cut: (event, view) => copy(event, view, true),
    paste: (event, view) => {
      if (view.state.readOnly || !env.keepFormat() || Date.now() < plainUntil) return false;
      const data = event.clipboardData;
      if (data === null) return false;
      const text = data.getData("text/plain");
      const html = data.getData("text/html");
      // A copy from Inspoboard: its plain text is the Markdown.
      if (html.includes(OWN_HTML_MARK)) return false;
      /** The text without Notes text: the HTML as Markdown if it has formatting, else the plain text. */
      const fallback = (): string => {
        if (html === "" || !hasFormatting(html)) return text;
        try {
          const markdown = htmlToMarkdown(html);
          return markdown !== "" ? markdown : text;
        } catch {
          return text;
        }
      };
      if (text === "" && html === "") return false;
      // Apple Notes text first (only the backend can read it; the HTML that the WebView can make of a Notes copy has
      // no subheadings or check marks). Then the HTML, then the plain text.
      event.preventDefault();
      env.notesText().then(
        (notes) => {
          let markdown: string | null = null;
          if (notes !== null) {
            try {
              markdown = notesToMarkdown(notes);
            } catch {
              // Unknown Notes text: the other forms go in.
            }
          }
          insert(view, markdown ?? fallback());
        },
        () => insert(view, fallback()),
      );
      return true;
    },
  });
}
