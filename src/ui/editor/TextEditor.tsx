// Text editor for the body text of one item. This is the CodeMirror adapter.
// - Each editor has its own undo stack (CodeMirror history). See docs/SPEC.md section 5.2.
// - Changes go to the store with writeText(). They are not global commands.
// - If the store text changes from outside (a reload from disk), the editor shows the new text.

import { defaultKeymap, history, indentWithTab, redo, undo, undoDepth } from "@codemirror/commands";
import { sendToBench } from "../app/LinkBench";
import { reportPassage } from "../app/passages";
import { markdown } from "@codemirror/lang-markdown";
import { Strikethrough } from "@lezer/markdown";
import { Annotation, EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { FolderOpen, Link2, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { writeText } from "../../core/actions";
import type { Id } from "../../core/types";
import { useRunCommand, useSession, useSessionState } from "../app/sessionContext";
import { clipLineage } from "../plugins/tray/clips";
import { isOnProcessingMap } from "../plugins/tray/processing";
import { addSources } from "../../core/lineage";
import { announceNewComment, commentCommand } from "../windows/CommentColumn";
import { findQuote, withScheme } from "../web/savedPages";
import { insideEntries } from "../../core/inside";
import { ContextMenu, type MenuRequest } from "../app/ContextMenu";
import { useJump, useWorkspaceActions, type WorkspaceActions } from "../app/workspaceActions";
import { useSpeech } from "../plugins/speech";
import { formattingKeys } from "./formatting";
import { editorTheme, flashField, linkTargetAt, livePreview, setFlash, vaultUrlAt, webUrlAt } from "./livePreview";
import { folderName, vaultLinkMarkdown } from "../../core/vaultLinks";
import { useWebPages } from "../web/WebPages";
import { Download, Globe, MessageSquarePlus, RefreshCw } from "lucide-react";
import { cursorOf, rememberCursor, rememberSelection } from "./selections";
import { markAt, markField, markTheme, setMarkRanges } from "./marks";
import { spacerField } from "./spacers";
import { richClipboard } from "./richClipboard";
import { imageAlt, imageAtEvent, imageInput, imageMarkdown, imagePreview, imageSource, insertImageMarkdown, pictureAtEvent, placeImage } from "./images";
import { viewImage } from "../app/ImageViewer";
import { FILE_DROP, type FileDrop } from "../app/fileDrop";
import { linkCard } from "./linkCard";
import { formulaNotesField, setFormulaNotes } from "./formulaNotes";
import { linkedPassagesField, setLinkedPassages } from "./linkedPassages";
import { buzzEditor } from "../plugins/buzzies/editor";
import { linkedPassageRange, linkedPassagesOf, passageEndWrites, type PassageAnchor } from "../../core/linkEnds";
import { findFormulas } from "../plugins/formulas";
import { useFormulaWords } from "../plugins/formulaWords";
import { useStoreRevision } from "../app/sessionContext";
import { describeTarget } from "../app/textLinks";
import { t } from "../i18n/i18n";
import { urlOf } from "../app/vaultImages";
import { ScribbleLayer, useMarks } from "../windows/marks";
import { Highlighter, Eraser, Maximize2 } from "lucide-react";

/** Marks a transaction that came from the store. It must not go back to the store. */
const fromStore = Annotation.define<boolean>();

/** Functions that a parent can call, for example from a tool bar button. */
/** How long the yellow mark of a jump (a search result, a link) stays (ms). */
const JUMP_MARK_MS = 1500;

export type TextEditorApi = {
  linkSelection(): void;
  focus(): void;
  /** Highlights the selected text (marks). False if no text is selected. */
  highlightSelection(): boolean;
  /** A file dialog for an image; the image goes into the vault, and its Markdown goes to the cursor. */
  insertImage(): void;
  /** The CodeMirror view (for side-by-side alignment). */
  view(): EditorView | null;
};

type Props = {
  itemId: Id;
  readOnly: boolean;
  apiRef?: MutableRefObject<TextEditorApi | null>;
  autoFocus?: boolean;
  /** Called when the layout of the text changes (an edit, a new width, fonts). */
  onLayout?: () => void;
};

export function TextEditor({ itemId, readOnly, apiRef, autoFocus, onLayout }: Props) {
  const layoutListener = useRef(onLayout);
  layoutListener.current = onLayout;
  const session = useSession();
  const host = useRef<HTMLDivElement>(null);
  const actions = useRef<WorkspaceActions>(useWorkspaceActions());
  actions.current = useWorkspaceActions();
  const viewRef = useRef<EditorView | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const marksValue = useMarks();
  const marks = useRef(marksValue);
  marks.current = marksValue;
  const [scrollHost, setScrollHost] = useState<HTMLElement | null>(null);
  const web = useRef(useWebPages());
  web.current = useWebPages();
  const runCommand = useRunCommand();
  const userName = useSessionState().settings.userName;
  const keepPasteFormat = useRef(true);
  keepPasteFormat.current = useSessionState().settings.keepPasteFormat;
  /** Selected text: "Comment" and "Add URL…". */
  const selectionEntries = useRef<(view: EditorView) => MenuRequest["entries"]>(() => []);
  selectionEntries.current = (view) => {
    if (view.state.readOnly) return [];
    const range = view.state.selection.main;
    const label = view.state.sliceDoc(range.from, range.to);
    // The caret in a highlight: "Remove highlight".
    const hit = marks.current === null ? undefined : markAt(view.state.field(markField).ranges, range.head);
    if (label.trim() === "") {
      return hit === undefined ? [] : [{ label: "Remove highlight", icon: <Eraser size={14} />, onSelect: () => marks.current?.removeHighlight(hit.id) }];
    }
    const entries: MenuRequest["entries"] = [];
    if (marks.current !== null) {
      entries.push({
        label: "Highlight",
        icon: <Highlighter size={14} />,
        onSelect: () => marks.current?.addHighlight(range.from, range.to, view.state.doc.toString()),
      });
    }
    entries.push(
      {
        label: "Comment",
        icon: <MessageSquarePlus size={14} />,
        onSelect: () => {
          const { command, itemId: commentId } = commentCommand(session.context, session.rootId, itemId, userName, label, range.from);
          if (runCommand(command)) announceNewComment(itemId, commentId);
        },
      },
    );
    entries.push({ label: "Send to link bench", icon: <Link2 size={14} />, onSelect: () => sendToBench({ itemId, quote: label, range: { from: range.from, to: range.to } }) });
    if (!label.includes("\n") && !label.includes("]")) {
      entries.push({
        label: "Add URL…",
        icon: <Globe size={14} />,
        onSelect: async () => {
          const values = await actions.current.askFields({ title: `URL for “${label}”`, submit: "Add link", fields: [{ key: "url", label: "URL", value: "", placeholder: "https://…", pattern: /\S/ }] });
          if (values === null) return;
          view.dispatch({ changes: { from: range.from, to: range.to, insert: `[${label}](${withScheme(values.url!)})` } });
        },
      });
    }
    return entries;
  };
  const showMenu = useRef<(view: EditorView, x: number, y: number, at?: number) => boolean>(() => false);
  showMenu.current = (view, x, y, at) => {
    // ⌘K (no position) also offers a vault link at the cursor; a right-click only for selected text.
    const links = linkMenu(view, itemId, actions.current, at === undefined);
    const url = at === undefined ? null : webUrlAt(view.state, at);
    const pages = url === null || web.current === null ? [] : webMenu(url, web.current);
    const vault = at === undefined ? null : vaultUrlAt(view.state, at);
    const vaults = vault === null ? [] : [{ label: "Open the linked vault", icon: <FolderOpen size={14} />, onSelect: () => actions.current.openVaultLink(vault) }];
    const entries = [...vaults, ...pages, ...links, ...selectionEntries.current(view)];
    if (entries.length === 0) return false;
    setMenu({ x, y, entries });
    return true;
  };
  const jump = useJump(itemId);
  // While this item is read aloud, a click on a sentence goes to that sentence.
  const speech = useRef(useSpeech());
  speech.current = useSpeech();

  useEffect(() => {
    const store = session.store;
    const initial = store.get("texts", itemId)?.body ?? "";
    /** True while the app history runs an undo or redo of this editor: that change is no new step. */
    let replaying = false;
    /** After the editor closes, its steps in the app history do nothing. */
    let destroyed = false;
    // The cursor where it was when the item closed (in this run of the app). A text that changed since: it stays in the text.
    const cursor = cursorOf(itemId);
    const clamp = (position: number) => Math.min(Math.max(position, 0), initial.length);
    const view = new EditorView({
      parent: host.current!,
      ...(cursor === undefined ? {} : { scrollTo: EditorView.scrollIntoView(clamp(cursor.head), { y: "center" }) }),
      state: EditorState.create({
        doc: initial,
        ...(cursor === undefined ? {} : { selection: { anchor: clamp(cursor.anchor), head: clamp(cursor.head) } }),
        extensions: [
          history(),
          keymap.of([
            {
              key: "Mod-k",
              run: (editorView) => {
                const at = editorView.coordsAtPos(editorView.state.selection.main.to);
                return showMenu.current(editorView, at?.left ?? 0, at?.bottom ?? 0);
              },
            },
            // One undo history for the page: text, marks, comments, notes, and the name (the app history).
            { key: "Mod-z", run: () => (session.history.undo(), true), preventDefault: true },
            { key: "Mod-Shift-z", run: () => (session.history.redo(), true), preventDefault: true },
            { key: "Mod-y", run: () => (session.history.redo(), true), preventDefault: true },
            // ⌘B bold, ⌘I italic, ⌘U underline (formatting.ts).
            ...(readOnly ? [] : formattingKeys),
            ...defaultKeymap,
            indentWithTab,
          ]),
          // ~~Strikethrough~~ (GitHub Markdown): a paste from Apple Notes or a web page can have it.
          markdown({ extensions: [Strikethrough] }),
          livePreview,
          // A link to an item: a hover card with its name, place, and passage, and a "Go to" button.
          linkCard(
            (target) => describeTarget(session.store, session.graph, session.rootId, target),
            // An item link shows the item where it is (a link object: its saved page or PDF), as a relation link does.
            (target) => (target.kind === "link" ? actions.current.followLink(target.id) : actions.current.openAt(target.id)),
            t,
          ),
          imagePreview,
          formulaNotesField,
          linkedPassagesField,
          buzzEditor,
          // A paste of text copied from a different item, into an item on a processing map: it gets that item as a source.
          clipLineage(itemId, (sources) => {
            if (isOnProcessingMap(session.context, itemId)) runCommand(addSources(session.context, itemId, sources));
          }),
          imageSource.of((path) => urlOf(session, path)),
          imageInput(
            (name, bytes) => session.saveImageBytes(name, bytes),
            () => session.pasteImages(),
            (message) => setImageError(`The image could not be added: ${message}`),
          ),
          // After the images: an image paste goes in as an image.
          richClipboard({
            keepFormat: () => keepPasteFormat.current,
            notesText: () => session.clipboardNotesText(),
            write: (plain, html, notes) => session.writeClipboardText(plain, html, notes),
          }),
          flashField,
          markField,
          markTheme,
          spacerField,
          editorTheme,
          EditorView.lineWrapping,
          // Each line gets its own direction: right-to-left for Arabic or Hebrew, left-to-right for others.
          EditorView.perLineTextDirection.of(true),
          EditorState.readOnly.of(readOnly),
          placeholder("Write here…"),
          EditorView.updateListener.of((update) => {
            if (update.geometryChanged || update.heightChanged || update.docChanged) layoutListener.current?.();
            if (update.selectionSet) {
              const { from, to, anchor, head } = update.state.selection.main;
              rememberSelection(itemId, from, to);
              rememberCursor(itemId, anchor, head);
              // The link bench can take the selected passage (with its place in the text).
              if (update.view.hasFocus) reportPassage(from < to ? { itemId, quote: update.state.sliceDoc(from, to), range: { from, to } } : null, itemId);
            }
            // Edits move the highlights. Save their new ranges.
            if (update.docChanged && update.state.field(markField).ranges.length > 0) {
              marks.current?.moveHighlights(update.state.field(markField).ranges, update.state.doc.toString());
            }
            if (!update.docChanged) return;
            if (update.transactions.some((transaction) => transaction.annotation(fromStore) === true)) return;
            // A new step of the editor history (typing pauses group the keys): one step in the app history. Its undo
            // and redo run the editor's own undo and redo, so the cursor comes back too.
            if (!replaying && undoDepth(update.state) > undoDepth(update.startState)) {
              const replay = (run: (target: EditorView) => boolean) => {
                if (destroyed) return;
                replaying = true;
                try {
                  run(update.view);
                } finally {
                  replaying = false;
                }
              };
              session.history.recordView("Edit text", { undo: () => replay(undo), redo: () => replay(redo) });
            }
            if (!store.has("items", itemId)) return;
            const body = update.state.doc.toString();
            // Linked passages that the edit moved or changed: their link ends follow them (SPEC 7.11), in the same write.
            writeText(store, itemId, body, undefined, passageEndWrites(store, body, update.state.field(linkedPassagesField).anchors));
          }),
          EditorView.domEventHandlers({
            // Highlight tool: each selection gets a highlight.
            mouseup: (_event, editorView) => {
              const mark = marks.current;
              if (mark?.mode !== "highlight") return false;
              window.setTimeout(() => {
                const range = editorView.state.selection.main;
                if (range.empty) return;
                mark.addHighlight(range.from, range.to, editorView.state.doc.toString());
                editorView.dispatch({ selection: { anchor: range.to } });
              }, 0);
              return false;
            },
            mousedown: (event, editorView) => {
              // Eraser: a click on a highlight removes it.
              if (marks.current?.mode === "erase" && event.button === 0) {
                const position = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
                const hit = position === null ? undefined : markAt(editorView.state.field(markField).ranges, position);
                if (hit !== undefined) {
                  event.preventDefault();
                  marks.current.removeHighlight(hit.id);
                  return true;
                }
              }
              const reading = speech.current?.state;
              if (reading != null && reading.sourceId === itemId && reading.side === "original" && !reading.preparing && event.button === 0 && !(event.metaKey || event.ctrlKey)) {
                const position = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
                if (position !== null) speech.current?.clickSeek(position);
                return false;
              }
              if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
              const position = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
              // A link to a different vault: that vault opens (or a message says why the link does not work).
              const vault = position === null ? null : vaultUrlAt(editorView.state, position);
              if (vault !== null) {
                event.preventDefault();
                actions.current.openVaultLink(vault);
                return true;
              }
              const url = position === null ? null : webUrlAt(editorView.state, position);
              if (url !== null && web.current !== null) {
                event.preventDefault();
                void web.current.jumpTo(url);
                return true;
              }
              const target = position === null ? null : linkTargetAt(editorView.state, position);
              if (target === null) return false;
              event.preventDefault();
              if (target.kind === "link") actions.current.followLink(target.id);
              else actions.current.openAt(target.id);
              return true;
            },
            // Right-click: "Read web page" on a web address, "Create link to…" on selected text.
            contextmenu: (event, editorView) => {
              // macOS: Ctrl+click is also a right-click. On a link it only follows the link (mousedown did it): no menu.
              if (event.ctrlKey && !event.metaKey) {
                const position = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
                if (position !== null && (webUrlAt(editorView.state, position) !== null || linkTargetAt(editorView.state, position) !== null || vaultUrlAt(editorView.state, position) !== null)) {
                  event.preventDefault();
                  return true;
                }
              }
              // On an image: view it large; its place (on its own lines, or at a side with the text beside it).
              const picture = pictureAtEvent(editorView, event);
              const image = editorView.state.readOnly ? null : imageAtEvent(editorView, event);
              if (picture !== null && image === null) {
                event.preventDefault();
                setMenu({ x: event.clientX, y: event.clientY, entries: [{ label: "View image", icon: <Maximize2 size={14} />, onSelect: () => viewImage(picture) }] });
                return true;
              }
              if (image !== null) {
                event.preventDefault();
                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  entries: [
                    ...(picture !== null ? [{ label: "View image", icon: <Maximize2 size={14} />, onSelect: () => viewImage(picture) }, { kind: "separator" as const }] : []),
                    {
                      kind: "choices",
                      label: "Place",
                      current: imageAlt(image.alt).place ?? "alone",
                      choices: [
                        { id: "left", text: "Left", tip: "At the left, with the text beside it" },
                        { id: "alone", text: "Alone", tip: "On its own lines" },
                        { id: "right", text: "Right", tip: "At the right, with the text beside it" },
                      ],
                      onSelect: (id) => placeImage(editorView, image, id === "left" || id === "right" ? id : null),
                    },
                  ],
                });
                return true;
              }
              const position = editorView.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined;
              if (!showMenu.current(editorView, event.clientX, event.clientY, position)) return false;
              event.preventDefault();
              return true;
            },
          }),
        ],
      }),
    });

    const unsubscribe = store.subscribe((changes) => {
      if (!changes.some((change) => change.table === "texts" && change.id === itemId)) return;
      const body = store.get("texts", itemId)?.body ?? "";
      const current = view.state.doc.toString();
      if (body === current) return;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: body },
        annotations: [fromStore.of(true), Transaction.addToHistory.of(false)],
      });
    });

    // Image files dropped from the system (Finder) go into the vault and their Markdown goes to the drop point. The
    // window takes system drops (fileDrop.ts), so the editor gets them as an app event.
    const onFileDrop = (event: Event) => {
      event.stopPropagation();
      if (view.state.readOnly) return;
      const { paths, x, y } = (event as CustomEvent<FileDrop>).detail;
      // HEIC photos (iPhone) become JPEG in the backend.
      const images = paths.filter((path) => /\.(png|jpe?g|gif|webp|heic|heif)$/i.test(path));
      if (images.length === 0) {
        if (paths.length > 0) setImageError("Only PNG, JPEG, GIF, WebP, or HEIC images can be dropped into a text.");
        return;
      }
      // The nearest text position: a drop beside or below the text goes to the nearest line.
      const at = view.posAtCoords({ x, y }, false);
      void (async () => {
        const parts: string[] = [];
        for (const path of images) {
          try {
            parts.push(imageMarkdown(await session.importImageFile(path)));
          } catch (problem) {
            setImageError(`The image could not be added: ${String(problem).replace(/^Error: /, "")}`);
          }
        }
        if (!destroyed) insertImageMarkdown(view, parts, at);
      })();
    };
    // The whole page or window of the text takes drops (also its margins, its title, and the space below the text).
    const dropHost = host.current!.closest<HTMLElement>(".editor-window, .text-page") ?? host.current!;
    dropHost.addEventListener(FILE_DROP, onFileDrop);

    viewRef.current = view;
    setScrollHost(view.scrollDOM);
    if (apiRef !== undefined) {
      apiRef.current = {
        highlightSelection: () => {
          const range = view.state.selection.main;
          if (range.empty || marks.current === null) return false;
          marks.current.addHighlight(range.from, range.to, view.state.doc.toString());
          return true;
        },
        linkSelection: () => {
          const at = view.coordsAtPos(view.state.selection.main.to);
          showMenu.current(view, at?.left ?? 0, at?.bottom ?? 0);
        },
        focus: () => view.focus(),
        insertImage: () => {
          const at = view.state.selection.main.head;
          void session
            .importImage()
            .then((path) => {
              if (path === null || destroyed) return;
              insertImageMarkdown(view, [imageMarkdown(path)], at);
              view.focus();
            })
            .catch((problem: unknown) => setImageError(`The image could not be added: ${String(problem).replace(/^Error: /, "")}`));
        },
        view: () => view,
      };
    }
    if (autoFocus === true) view.focus();

    return () => {
      unsubscribe();
      dropHost.removeEventListener(FILE_DROP, onFileDrop);
      setScrollHost(null);
      if (apiRef !== undefined) apiRef.current = null;
      viewRef.current = null;
      destroyed = true;
      view.destroy();
    };
  }, [session, itemId, readOnly, apiRef, autoFocus]);

  // The highlights of the marks file, placed in the current text.
  const markNotes = marksValue?.notes;
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || markNotes === undefined || marks.current === null) return;
    view.dispatch({ effects: setMarkRanges.of(marks.current.rangesIn(view.state.doc.toString())) });
  }, [markNotes, scrollHost]);

  // Formula notes (setting formulaNotes): the words of each formula of the text, at the left of its line.
  const notesOn = useSessionState().settings.formulaNotes;
  const revision = useStoreRevision();
  const body = notesOn ? (session.store.get("texts", itemId)?.body ?? "") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const textFormulas = useMemo(() => (notesOn ? findFormulas(body) : []), [notesOn, body, revision]);
  const formulaWords = useFormulaWords(notesOn && textFormulas.length > 0 ? textFormulas : null);
  const notesKey = formulaWords === null ? "" : formulaWords.join("\u0000");
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const notes = formulaWords === null ? [] : textFormulas.map((formula, at) => ({ from: formula.start, words: formulaWords[at] ?? "", tex: formula.tex ?? "" }));
    view.dispatch({ effects: setFormulaNotes.of(notes) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notesKey, textFormulas, scrollHost]);

  // Linked passages (SPEC 7.11): a gray mark on each passage of a link from or to this item, and on each text that a
  // small item in the page points to (SPEC 1.1).
  const passageBody = session.store.get("texts", itemId)?.body ?? "";
  const passageRanges = useMemo<PassageAnchor[]>(() => [
    ...linkedPassagesOf(session.store, session.graph, itemId).flatMap((passage) => {
      const range = linkedPassageRange(passageBody, passage);
      // A text link "[words](link:<id>)" moves with the text: its link does not change.
      const side = !passage.outgoing ? "to" : passageBody.includes(`](link:${passage.linkId})`) ? "text" : "from";
      return range === null ? [] : [{ id: `${side}:${passage.linkId}`, ...range }];
    }),
    ...insideEntries(session.store, session.graph, itemId).flatMap((entry) => {
      const found = entry.quote === null ? null : findQuote(passageBody, entry.quote, entry.quoteAt ?? 0);
      return found === null ? [] : [{ id: `inside:${entry.link.id}`, from: found.start, to: found.end }];
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [passageBody, itemId, revision]);
  const passagesKey = passageRanges.map((range) => `${range.id}@${range.from}-${range.to}`).join(",");
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    // The ranges come from the saved text: while the user types, the field maps them, and the next save measures again.
    if (view.state.doc.length !== passageBody.length || view.state.doc.toString() !== passageBody) return;
    view.dispatch({ effects: setLinkedPassages.of(passageRanges) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passagesKey, scrollHost, revision]);

  // A jump to this item: mark the range in yellow, select it, and scroll to it. After a moment the mark goes, and the
  // selection becomes the cursor at the start of the range (nothing stays marked).
  useEffect(() => {
    const view = viewRef.current;
    if (jump === null || view === null) return;
    const length = view.state.doc.length;
    const from = Math.min(jump.from, length);
    const to = Math.min(Math.max(jump.to, from), length);
    view.dispatch({ effects: [setFlash.of({ from, to }), EditorView.scrollIntoView(from, { y: "center" })], selection: { anchor: from, head: to } });
    let done = false;
    const unmark = () => {
      if (done) return;
      done = true;
      const main = view.state.selection.main;
      const same = main.from === from && main.to === to;
      view.dispatch({ effects: setFlash.of(null), ...(same ? { selection: { anchor: from } } : {}) });
    };
    const timer = window.setTimeout(unmark, JUMP_MARK_MS);
    // The jump ends early (the request is cleared, or a new jump): the mark goes now.
    return () => {
      window.clearTimeout(timer);
      if (viewRef.current === view && view.dom.isConnected) unmark();
    };
  }, [jump]);

  return (
    <>
      <div className={`text-editor${marksValue !== null && marksValue.mode !== "none" ? ` marking-${marksValue.mode}` : ""}`} data-item-id={itemId} ref={host} />
      {scrollHost !== null && marksValue !== null && <ScribbleLayer host={scrollHost} />}
      {menu !== null && <ContextMenu request={menu} onClose={() => setMenu(null)} />}
      {imageError !== null && (
        <div className="editor-error" role="alert">
          <span>{imageError}</span>
          <button className="icon-button small" data-tip="Close" onClick={() => setImageError(null)}>
            ×
          </button>
        </div>
      )}
    </>
  );
}

/**
 * The "Create link to…" entries for the selected text. None if no text is selected.
 * The selection must be on one line and must not contain "]" (a Markdown link label).
 */
function linkMenu(view: EditorView, itemId: Id, actions: WorkspaceActions, atCursor = false): MenuRequest["entries"] {
  if (view.state.readOnly) return [];
  const range = view.state.selection.main;
  const label = view.state.sliceDoc(range.from, range.to);
  // A link to a different vault (SPEC 2.3): the selected text becomes its label (no selection: the folder name).
  const linkVault = async () => {
    const link = await actions.chooseVaultLink();
    // The text may have changed while the folder dialog was open: then nothing changes.
    if (link === null || !view.dom.isConnected || view.state.sliceDoc(range.from, range.to) !== label) return;
    view.dispatch({ changes: { from: range.from, to: range.to, insert: vaultLinkMarkdown(label === "" ? folderName(link.folder) : label, link) }, userEvent: "input" });
    view.focus();
  };
  const vault = { label: label === "" ? "Insert link to a different vault…" : "Create link to a different vault…", icon: <FolderOpen size={14} />, onSelect: () => void linkVault() };
  if (label === "") return atCursor ? [vault] : [];
  if (label.trim() === "" || label.includes("\n") || label.includes("]")) return [];
  const create = (mode: "new" | "existing") => () => actions.createTextLink({ sourceId: itemId, label, from: range.from, to: range.to, mode });
  return [
    { label: "Create link to a new page", icon: <Plus size={14} />, onSelect: create("new") },
    { label: "Create link to an existing item…", icon: <Link2 size={14} />, onSelect: create("existing") },
    vault,
  ];
}

/** Entries for a web address: open it in the web browser, download it and open it locally, or download it again. */
function webMenu(url: string, web: NonNullable<ReturnType<typeof useWebPages>>): MenuRequest["entries"] {
  const entries: MenuRequest["entries"] = [
    { label: "Open in web browser", icon: <Globe size={14} />, onSelect: () => void web.openInBrowser(url) },
    { label: "Download and open website locally", icon: <Download size={14} />, onSelect: () => void web.openWebPage(url) },
  ];
  if (web.canSave) entries.push({ label: "Save web page again", icon: <RefreshCw size={14} />, onSelect: () => void web.openWebPage(url, true) });
  return entries;
}
