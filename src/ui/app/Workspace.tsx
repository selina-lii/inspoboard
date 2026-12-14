// Workspace: the main window for one open vault. See docs/SPEC.md section 7.
// Layout: top bar, tool bar, then the board (2D), the galaxy (3D), or the full text page.
// Item text opens in floating windows above the view.

import { Box, Columns2, Minimize2, ScrollText, Plus, Square } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isComposing } from "./keys";
import { collapseAll, createItemOnBoard, createRelation, DEFAULT_SIZE, placeRecord, rightOfCards, writeText } from "../../core/actions";
import type { Command } from "../../core/commands";
import { withTextLink } from "../../core/refs";
import { folderName, parseVaultUrl, VAULT_URL_PREFIX, vaultLinkMarkdown, type VaultLink } from "../../core/vaultLinks";
import { boardOrder } from "../../core/outline";
import type { SearchHit } from "../../core/search";
import type { Id } from "../../core/types";
import { BoardView, type BoardApi, type BoardSelection } from "../board/BoardView";
import { forgetViewport, saveViewport } from "../board/viewports";
import { captureView, restoreScrolls, type ViewSnapshot } from "./viewSnapshot";
import { titleOf } from "../board/boardModel";
import { ItemPicker, type PickResult } from "../dialogs/ItemPicker";
import { SearchDialog } from "../dialogs/SearchDialog";
import { SettingsDialog, type SettingsSection } from "../dialogs/SettingsDialog";
import { PluginMenu } from "../plugins/PluginMenu";
import { PluginsProvider, type PluginRequest } from "../plugins/pluginsContext";
import { SpeechProvider } from "../plugins/speech";
import { SpeechBar } from "../plugins/SpeechBar";
import { SelectionTranslate } from "../plugins/SelectionTranslate";
import { ReaderToolSlot, WebOpener, WebPagesProvider, WebReaderLayer, WhenNoPage } from "../web/WebPages";
import { FieldsDialog, type FieldsRequest } from "../dialogs/FieldsDialog";
import { ItemsByKindDialog } from "../dialogs/ItemsByKindDialog";
import { TrashDialog } from "../dialogs/TrashDialog";
import { CompletedDialog } from "../dialogs/CompletedDialog";
import { RecentDialog } from "../dialogs/RecentDialog";
import { TrayPanel } from "../plugins/tray/TrayPanel";
import { LinkBench } from "./LinkBench";
import { ImageViewer } from "./ImageViewer";
import { CompareBench } from "../plugins/compare/CompareBench";
import { AskBench } from "../plugins/ask/AskBench";
import { PluginJobChip } from "../plugins/PluginJobChip";
import { ToolPanels } from "../plugins/tools/ToolPanels";
import { TOOL_MENUS, TOOLBAR_GROUPS, TOOLS, toolById, type ToolId } from "../tools/registry";
import { ToolChoice } from "../tools/ToolChoice";
import { EditorWindows, type EditorWindowState } from "../windows/EditorWindows";
import { DocumentView } from "../windows/DocumentView";
import { TextPage } from "../windows/TextPage";
import type { PassageEnd } from "../../core/linkEnds";
import { PageToolSlotContext } from "./pageToolSlot";
import { Banners } from "./Banners";
import { ColorManager } from "./ColorManager";
import { PenColors } from "../board/PenColors";
import { ContextBar } from "./ContextBar";
import { TopBar } from "./TopBar";
import { ErrorBoundary } from "./ErrorBoundary";
import { logEvent } from "./debugLog";
import { CommandScopeProvider, useRunCommand, useSession, useSessionState, useStoreRevision } from "./sessionContext";
import { useNavigation, type View, type ViewMode } from "./navigation";
import { useShortcuts } from "./shortcuts";
import { importVaultHere } from "../board/vaultImport";
import { JumpProvider, WorkspaceActionsProvider, type JumpRange, type JumpRequest, type WorkspaceActions } from "./workspaceActions";
import { applyUiLanguage } from "../i18n/domTranslate";
import { setBackendWords } from "../../io/backend";
import { useApplyTheme } from "./theme";
import { isUiLanguage, t, translate } from "../i18n/i18n";
import { useMapScope, useReleaseClosedCopies } from "../plugins/tray/autoCopies";
import "../tools/tools.css";

// The compare view (lab plugin) loads only when it opens.
const CompareView = lazy(() => import("../plugins/compare/CompareView").then((module) => ({ default: module.CompareView })));

const EMPTY_SELECTION: BoardSelection = { recordIds: [], placeIds: [], linkIds: [], outlineIds: [] };
const WINDOW_SIZE = { w: 440, h: 380 };

type PickerRequest = { title: string; initialQuery?: string; allowCreate?: boolean; resolve(id: Id | null): void };

/** "Create link to an existing item": the source text, and the view to come back to. */
type LinkPick = { sourceId: Id; label: string; from: number; to: number; returnTo: View };

/** The longest quote of a target location. */
const MAX_QUOTE = 160;

// three.js is large: the galaxy (3D) loads when it first shows.
const GalaxyView = lazy(() => import("../galaxy/GalaxyView").then((module) => ({ default: module.GalaxyView })));

export function Workspace({ zenRequest = 0, importRequest = 0, pluginRequest }: { zenRequest?: number; importRequest?: number; pluginRequest?: PluginRequest }) {
  const session = useSession();
  const state = useSessionState();
  const runCommand = useRunCommand();
  useStoreRevision();
  // The view history keeps what shows at each step (windows, board view, scroll places): Back gives it again.
  const navigation = useNavigation<ViewSnapshot>(session.rootId, () => captureView(windowsRef.current, boardApi.current));
  const { path, mode: viewMode } = navigation.view;
  const goTo = navigation.go;
  const setPath = useCallback((update: (current: Id[]) => Id[]) => goTo((view) => ({ ...view, path: update(view.path) })), [goTo]);
  const setViewMode = useCallback((mode: ViewMode) => goTo((view) => ({ ...view, mode })), [goTo]);
  const [tool, setTool] = useState<ToolId>("select");
  /** A double-click on a tool keeps it on after each use (for example, to make many pages). Esc or a new tool ends it. */
  const [stickyTool, setStickyTool] = useState(false);
  /** The tool bar place for the tools of an open text page. */
  const [pageToolSlot, setPageToolSlot] = useState<HTMLElement | null>(null);
  const chooseTool = useCallback((update: ToolId | ((current: ToolId) => ToolId), keep = false) => {
    setStickyTool(keep);
    setTool(update);
  }, []);
  useEffect(() => {
    if (tool === "select") setStickyTool(false);
  }, [tool]);
  const [selection, setSelection] = useState<BoardSelection>(EMPTY_SELECTION);
  const [showBoardFor, setShowBoardFor] = useState<Id | null>(null);
  /** The outline that shows as one continuous document, or null. */
  const [documentOf, setDocumentOf] = useState<Id | null>(null);
  /** The two sides of the compare view (lab plugin), or null. */
  const [comparing, setComparing] = useState<[PassageEnd, PassageEnd] | null>(null);
  const [windows, setWindows] = useState<EditorWindowState[]>([]);
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [actionItemsOpen, setActionItemsOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [fieldsRequest, setFieldsRequest] = useState<(FieldsRequest & { resolve(values: Record<string, string> | null): void }) | null>(null);
  /** Web pages: the provider is inside this component, so it gives its open function by a ref. */
  const openUrlRef = useRef<(url: string, read?: boolean, find?: string, itemId?: Id) => void>(() => undefined);
  const jumpRef = useRef<(url: string, itemId?: Id) => void>(() => undefined);
  const browserRef = useRef<(url: string) => void>(() => undefined);
  /** True while a document shows: a text page, the document view of an outline, or the web page or PDF reader. */
  const inDocument = useRef(false);
  /** True while the reader shows a page (WebOpener sets it). */
  const readerOpen = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchReplace, setSearchReplace] = useState(false);
  /** A search for a link target (link tool: right-click or "Search…"). It resolves with the chosen hit. */
  const [targetSearch, setTargetSearch] = useState<{ title?: string; resolve(result: { itemId: Id; quote?: string } | null): void } | null>(null);
  /** The open Settings dialog, at this section (null: closed). */
  const [settingsOpen, setSettingsOpen] = useState<SettingsSection | null>(null);
  /** Zen mode: only the buttons in the setting "zenButtons" show, in a small floating bar. View > Zen Mode turns it on, Esc turns it off. */
  const [zen, setZen] = useState(false);
  const lastZenRequest = useRef(zenRequest);
  useEffect(() => {
    if (zenRequest === lastZenRequest.current) return;
    lastZenRequest.current = zenRequest;
    setZen((current) => !current);
  }, [zenRequest]);
  const shown = (id: string) => !zen || state.settings.zenButtons.includes(id);
  useApplyTheme();
  const uiLanguage = state.settings.uiLanguage;
  useEffect(() => {
    applyUiLanguage(isUiLanguage(uiLanguage) ? uiLanguage : "en");
    // The menu bar too. Outside the app (tests, a browser) there is no menu: no error.
    session.translateMenu(translate).catch(() => undefined);
    setBackendWords(translate);
  }, [uiLanguage, session]);
  const [jump, setJump] = useState<JumpRequest | null>(null);
  // A jump runs once: its text mark goes after a moment, and a text that opens later does not mark it again.
  useEffect(() => {
    if (jump === null) return;
    const timer = window.setTimeout(() => setJump(null), 1600);
    return () => window.clearTimeout(timer);
  }, [jump]);
  const [focus, setFocus] = useState<{ recordId: Id; quote: string | null; nonce: number } | null>(null);
  const clearFocus = useCallback(() => setFocus(null), []);
  const [linkPick, setLinkPick] = useState<LinkPick | null>(null);
  const nonce = useRef(0);
  const boardId = path.at(-1)!;
  // An item that shows as the full page has no small window too: the page takes the place of its window.
  useEffect(() => {
    if (windowsRef.current.some((window) => window.itemId === boardId)) setWindows((current) => current.filter((window) => window.itemId !== boardId));
  }, [boardId]);
  // Processing maps: an unchanged copy made for editing goes again when nothing shows it (SPEC 7.16).
  useReleaseClosedCopies(session, runCommand, [...windows.map((window) => window.itemId), ...path]);
  // The board area (the board, its tool bar parts): on a processing map, changes of reference cards change copies.
  const mapScope = useMapScope(session, boardId);
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;
  const boardApi = useRef<BoardApi | null>(null);
  // Back or forward: the windows, the board view, and the scroll places of that step come again.
  useEffect(() => {
    const snapshot = navigation.arrived?.snapshot;
    if (snapshot === undefined) return;
    setWindows(snapshot.windows);
    if (snapshot.board !== null) {
      saveViewport(snapshot.board.id, snapshot.board.viewport);
      if (boardApi.current?.boardId === snapshot.board.id) boardApi.current.setViewport(snapshot.board.viewport);
    }
    restoreScrolls(snapshot.scrolls);
  }, [navigation.arrived]);

  const openRecord = useCallback(
    (recordId: Id) => {
      if (session.store.has("stamps", recordId)) return;
      // Open a board centered on its contents. A board of the path (a return) keeps its view.
      if (!path.includes(recordId)) forgetViewport(recordId);
      session.markOpened(recordId);
      setPath((current) => {
        const index = current.indexOf(recordId);
        return index === -1 ? [...current, recordId] : current.slice(0, index + 1);
      });
      setSelection(EMPTY_SELECTION);
      setTool("select");
    },
    [session, setPath, path],
  );

  /** Opens a board by its home path: root, ..., board. Used for references and links. */
  const openBoard = useCallback(
    (targetBoardId: Id, newStep = false) => {
      forgetViewport(targetBoardId);
      session.markOpened(targetBoardId);
      // `newStep` (a jump): a step in the view history also on the same board, so Back comes back to here.
      goTo((view) => ({ ...view, path: session.graph.homePath(session.rootId, targetBoardId) }), newStep);
      setSelection(EMPTY_SELECTION);
      setTool("select");
    },
    [session, goTo],
  );

  /** Goes to a different chapter of the same board (previous or next page). */
  const openSibling = useCallback(
    (itemId: Id) => {
      session.markOpened(itemId);
      setPath((current) => [...current.slice(0, -1), itemId]);
    },
    [session, setPath],
  );

  const openText = useCallback((itemId: Id) => {
    session.markOpened(itemId);
    setWindows((current) => {
      const top = Math.max(0, ...current.map((window) => window.z)) + 1;
      if (current.some((window) => window.itemId === itemId)) {
        return current.map((window) => (window.itemId === itemId ? { ...window, z: top } : window));
      }
      const offset = (current.length % 8) * 28;
      return [...current, { itemId, x: 80 + offset, y: 24 + offset, ...WINDOW_SIZE, z: top }];
    });
  }, [session]);

  /** Creates an item on the current board, to the right of the existing cards. */
  const createOnBoard = useCallback(
    (name: string): Id | null => {
      const board = boardIdRef.current;
      const { command, itemId } = createItemOnBoard(session.context, { boardId: board, view: "note", ...rightOfCards(session, board), name });
      return runCommand(command) ? itemId : null;
    },
    [session, runCommand],
  );

  /**
   * Shows an item at a text location. A note shows on its home board, centered and marked.
   * A page or a text opens in a window over its home board, with the range marked in yellow.
   */
  const openAt = useCallback(
    (itemId: Id, target: JumpRange = {}) => {
      const body = session.store.get("texts", itemId)?.body ?? "";
      // A link object (a saved web page or PDF): the reader opens it, and finds the passage. A passage of its own
      // text (its notes) shows in the text, as for other items.
      const url = session.store.get("items", itemId)?.url;
      const inPage = target.quote !== undefined ? !body.includes(target.quote) : target.from === undefined;
      if (url !== undefined && url !== "" && inPage && !session.graph.isBoardItem(itemId)) {
        openUrlRef.current(url, false, target.quote, itemId);
        return;
      }
      const range = rangeOf(body, target);
      const home = session.graph.homeOf(itemId);
      nonce.current += 1;
      // A jump is a step in the view history: Back gives the view before it (its windows and scroll places too).
      if (session.graph.isBoardItem(itemId)) {
        openBoard(itemId, true);
        return;
      }
      // From a document, a jump keeps the document: the item opens in a window over it. A double-click on the window
      // bar opens the item as a full page (SPEC 7.11).
      if (inDocument.current || readerOpen.current) {
        goTo((view) => view, true);
        // The open page itself: only its text scrolls to the passage.
        if (itemId !== boardIdRef.current) openText(itemId);
        if (range !== null) setJump({ itemId, ...range, nonce: nonce.current });
        return;
      }
      if (home !== undefined) openBoard(home.from, true);
      else goTo((view) => view, true);
      if (home?.view === "note") {
        setFocus({ recordId: itemId, quote: range === null ? null : body.slice(range.from, range.to), nonce: nonce.current });
        return;
      }
      setFocus({ recordId: itemId, quote: null, nonce: nonce.current });
      openText(itemId);
      if (range !== null) setJump({ itemId, ...range, nonce: nonce.current });
    },
    [session, openBoard, openText, goTo],
  );

  const showLocation = useCallback(
    (itemId: Id) => {
      const home = session.graph.homeOf(itemId);
      if (home === undefined) return;
      nonce.current += 1;
      openBoard(home.from, true);
      setFocus({ recordId: itemId, quote: null, nonce: nonce.current });
    },
    [session, openBoard],
  );

  const followLink = useCallback(
    (linkId: Id) => {
      const link = session.store.get("links", linkId);
      if (link?.kind !== "link") return;
      openAt(link.to, link.quote === undefined ? {} : { quote: link.quote });
    },
    [session, openAt],
  );

  /**
   * A link to a different vault (SPEC 2.3): if the folder holds that vault, it opens in its window, at the item of
   * the link. Else a message tells why the link does not work.
   */
  const openVaultLink = useCallback(
    async (url: string) => {
      const link = parseVaultUrl(url);
      if (link === null) return;
      const state = await session.vaultLinkState(link);
      if (state === "here") {
        if (link.item === undefined) openBoard(session.rootId, true);
        else if (session.store.get("items", link.item) !== undefined) openAt(link.item);
        else window.alert(t("The linked item is not in this vault any more."));
        return;
      }
      const problems = {
        missing: t("The link does not work: there is no folder \"{0}\". The vault was moved, renamed, or deleted.", link.folder),
        empty: t("The link does not work: the folder \"{0}\" has no vault in it.", link.folder),
        other: t("The link does not work: the folder \"{0}\" holds a different vault now.", link.folder),
      };
      if (state !== "open") {
        window.alert(problems[state]);
        return;
      }
      await session.openLinkedVault(link).catch((error: unknown) => window.alert(t("The linked vault could not be opened: {0}", String(error).replace(/^Error: /, ""))));
    },
    [session, openBoard, openAt],
  );

  /** The user picks the vault for a new vault link. Null: cancelled, or the folder has no vault (a message says so). */
  const chooseVaultLink = useCallback(async (): Promise<VaultLink | null> => {
    const chosen = await session.chooseVaultLink();
    if (chosen === null) return null;
    if (chosen.root === null) {
      window.alert(t("The folder \"{0}\" has no vault in it.", chosen.folder));
      return null;
    }
    return { folder: chosen.folder, root: chosen.root };
  }, [session]);

  /** Copies a link to an item of this vault, for the text of a different vault. */
  const copyVaultLink = useCallback(
    (itemId: Id) => {
      const name = itemId === session.rootId ? folderName(session.root) : titleOf(session.store, itemId);
      const markdown = vaultLinkMarkdown(name, { folder: session.root, root: session.rootId, ...(itemId === session.rootId ? {} : { item: itemId }) });
      void navigator.clipboard?.writeText(markdown).catch(() => undefined);
    },
    [session],
  );

  // A vault link of a different window shows an item here: at the start of a new window, or in this window later.
  useEffect(() => {
    const show = (itemId: Id) => {
      if (session.store.get("items", itemId) !== undefined) openAt(itemId);
      else window.alert(t("The linked item is not in this vault any more."));
    };
    const preset = (window as { __INSPOBOARD_JUMP__?: string | null }).__INSPOBOARD_JUMP__;
    if (typeof preset === "string") {
      (window as { __INSPOBOARD_JUMP__?: string | null }).__INSPOBOARD_JUMP__ = null;
      show(preset);
    }
    const stop = session.onJumpToItem(show);
    return () => void stop.then((unlisten) => unlisten());
  }, [session, openAt]);

  /** Puts [label](link:<id>) in the source text, if the selected text is still there. */
  const wrapSource = useCallback(
    (sourceId: Id, label: string, from: number, to: number, linkId: Id) => {
      const body = session.store.get("texts", sourceId)?.body ?? "";
      const next = withTextLink(body, from, to, label, linkId);
      if (next !== null && !session.getState().readOnly) writeText(session.store, sourceId, next);
    },
    [session],
  );

  const createTextLink = useCallback<WorkspaceActions["createTextLink"]>(
    (input) => {
      if (input.mode === "existing") {
        // Pick the target on a board (or with search). Floating windows hide meanwhile.
        setLinkPick({ ...input, returnTo: navigation.view });
        goTo((view) => ({ mode: "2d", path: view.path.at(-1) === input.sourceId && view.path.length > 1 ? view.path.slice(0, -1) : view.path }));
        return;
      }
      // A new page on the board of the source, to the right of its cards.
      const board = session.graph.homeOf(input.sourceId)?.from ?? boardIdRef.current;
      const created = createItemOnBoard(session.context, { boardId: board, view: "page", ...rightOfCards(session, board), name: input.label });
      const relation = createRelation(session.context, { from: input.sourceId, to: created.itemId });
      const command: Command = { label: "Create link to new page", ops: [...created.command.ops, ...relation.command.ops] };
      if (runCommand(command)) wrapSource(input.sourceId, input.label, input.from, input.to, relation.linkId);
    },
    [session, runCommand, wrapSource, navigation.view, goTo],
  );

  /** Ends "pick the link target": makes the link and goes back to the source view. */
  const finishLinkPick = useCallback(
    (targetId: Id | null, quote?: string) => {
      const pick = linkPick;
      setLinkPick(null);
      if (pick === null) return;
      goTo(() => pick.returnTo);
      if (targetId === null || (targetId === pick.sourceId && quote === undefined)) return;
      const relation = createRelation(session.context, { from: pick.sourceId, to: targetId, quote });
      if (runCommand({ ...relation.command, label: "Create link from text" })) wrapSource(pick.sourceId, pick.label, pick.from, pick.to, relation.linkId);
    },
    [linkPick, goTo, session, runCommand, wrapSource],
  );

  useEffect(() => {
    if (linkPick === null) return;
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && finishLinkPick(null);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [linkPick, finishLinkPick]);

  // Esc ends zen mode, when Esc has no other use: no text input has the focus, no menu or dialog is open, no tool is on.
  useEffect(() => {
    if (!zen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isComposing(event)) return;
      if (linkPick !== null || tool !== "select" || stickyTool) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target !== null && (target.isContentEditable || target.closest("input, textarea, select, .cm-editor") !== null)) return;
      // The link bench is a panel that stays open: it does not block Esc.
      if (document.querySelector('[role="dialog"]:not(.link-bench), [role="menu"], .context-menu') !== null) return;
      setZen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zen, linkPick, tool, stickyTool]);

  const actions = useMemo<WorkspaceActions>(
    () => ({
      openRecord,
      // With an item: a jump to it (the board centers on its card and marks it), as "Show location".
      openBoard: (targetBoardId: Id, focusId?: Id) => {
        if (focusId === undefined) return openBoard(targetBoardId);
        nonce.current += 1;
        openBoard(targetBoardId, true);
        setFocus({ recordId: focusId, quote: null, nonce: nonce.current });
      },
      openText,
      openCompleted: () => setCompletedOpen(true),
      nameOf: (recordId) => titleOf(session.store, recordId),
      pickItem: (options) => new Promise((resolve) => setPicker({ ...options, resolve })),
      searchLinkTarget: (title) => new Promise((resolve) => setTargetSearch({ title, resolve })),
      searchTextLinkTarget: () => setSearchOpen(true),
      askFields: (request) => new Promise((resolve) => setFieldsRequest({ ...request, resolve })),
      // A link to a different vault ("vault:…") is no web address: it opens that vault.
      openUrl: (url, read, find, itemId) => (url.startsWith(VAULT_URL_PREFIX) ? void openVaultLink(url) : openUrlRef.current(url, read, find, itemId)),
      jumpTo: (url, itemId) => (url.startsWith(VAULT_URL_PREFIX) ? void openVaultLink(url) : jumpRef.current(url, itemId)),
      openInBrowser: (url) => browserRef.current(url),
      createTextLink,
      followLink,
      openAt,
      showLocation,
      openVaultLink: (url) => void openVaultLink(url),
      chooseVaultLink,
      copyVaultLink,
      compare: (left, right) => setComparing([left, right]),
    }),
    [openRecord, openBoard, openText, session, createTextLink, followLink, openAt, showLocation, openVaultLink, chooseVaultLink, copyVaultLink],
  );

  /** A card of this size, centered in the visible part of the board. */
  const centeredBox = (size: { w: number; h: number }) => {
    const center = boardApi.current?.viewCenter() ?? { x: 0, y: 0 };
    return { x: Math.round(center.x - size.w / 2), y: Math.round(center.y - size.h / 2), ...size };
  };

  const finishPick = (result: PickResult | null) => {
    if (picker === null) return;
    setPicker(null);
    if (result === null) picker.resolve(null);
    else if (result.kind === "existing") picker.resolve(result.id);
    else picker.resolve(createOnBoard(result.name));
  };

  /**
   * A link object for a page that opens with none (SPEC 1.1: a saved copy belongs to a link object): a new link card
   * on the current board, at the center of the view. One undo step. Null if the vault is read-only.
   */
  const makeLinkObject = (url: string, name: string, existing: Id | null): Id | null => {
    // The item of the address exists: a shadow of it on this board (if it has no card here yet), not a new item.
    if (existing !== null) {
      const board = boardIdRef.current;
      const here = existing === board || session.graph.childrenOf(board).some((place) => place.to === existing);
      if (!here && !session.getState().readOnly) runCommand(placeRecord(session.context, { boardId: board, recordId: existing, view: "weblink", ...centeredBox(DEFAULT_SIZE.weblink) }).command);
      return existing;
    }
    if (session.getState().readOnly) return null;
    const { x, y } = centeredBox(DEFAULT_SIZE.weblink);
    const { command, itemId } = createItemOnBoard(session.context, { boardId: boardIdRef.current, view: "weblink", x, y, url, name });
    return runCommand(command) ? itemId : null;
  };

  /** "+": put an existing item (or a new one) on the current board, at the center of the view. */
  const addItem = async () => {
    if (!canAddItem) return;
    const board = boardIdRef.current;
    const itemId = await actions.pickItem({ title: "Add an item to this board", allowCreate: true });
    if (itemId === null || itemId === board) return;
    // A new item from the picker is on the board already.
    if (session.graph.childrenOf(board).some((place) => place.to === itemId)) return;
    runCommand(placeRecord(session.context, { boardId: board, recordId: itemId, view: "note", ...centeredBox(DEFAULT_SIZE.note) }).command);
  };

  const openSearchHit = (hit: SearchHit, query: string) => {
    setSearchOpen(false);
    // A hit in a saved web page: the page opens, and finds the text.
    const pageUrl = hit.field === "page" ? session.store.get("items", hit.recordId)?.url : undefined;
    if (pageUrl !== undefined && linkPick === null) {
      openUrlRef.current(pageUrl, false, query, hit.recordId);
      return;
    }
    const link = session.store.get("links", hit.recordId);
    const itemId = link?.kind === "link" ? link.to : hit.recordId;
    // Picking a link target: a text hit makes a link to that exact text.
    if (linkPick !== null) {
      const body = session.store.get("texts", itemId)?.body ?? "";
      finishLinkPick(itemId, hit.field === "body" ? uniqueQuote(body, hit.start, hit.end) : undefined);
      return;
    }
    if (!session.store.has("items", itemId)) {
      setPath((current) => [...current, ...hit.path.slice(1)]);
      return;
    }
    // A text hit opens the item at exactly that text, marked in yellow.
    openAt(itemId, hit.field === "body" && hit.recordId === itemId ? { from: hit.start, to: hit.end } : {});
  };

  useEffect(() => setShowBoardFor(null), [boardId]);
  // An item with no children shows only its text. The root always shows its board.
  const textOnly = boardId !== session.rootId && !session.graph.isBoardItem(boardId) && showBoardFor !== boardId;
  inDocument.current = textOnly || documentOf !== null;
  // The session log: what is open (IDs only).
  useEffect(() => logEvent(`View: ${documentOf !== null ? `document ${documentOf}` : textOnly ? `page ${boardId}` : `board ${boardId} (${viewMode})`}`), [boardId, textOnly, viewMode, documentOf]);
  // A document view belongs to the view where it opened. A new board closes it.
  useEffect(() => setDocumentOf(null), [path]);
  /** The outline that holds the open page on its parent board, if any. */
  const pageOutline = textOnly
    ? (session.graph.childrenOf(path.at(-2) ?? "").find((place) => place.to === boardId && place.outline !== undefined)?.outline ?? null)
    : null;
  const canAddItem = !textOnly && viewMode === "2d" && !state.readOnly;

  // Shortcuts get stable functions. The ref always calls the newest version.
  const addItemRef = useRef(addItem);
  addItemRef.current = addItem;
  const openSearch = useCallback((replace?: boolean) => {
    setSearchReplace(replace === true);
    setSearchOpen(true);
  }, []);
  const addItemStable = useCallback(() => void addItemRef.current(), []);
  const collapseAllCards = useCallback(() => {
    runCommand(collapseAll(session.context, boardIdRef.current));
  }, [runCommand, session]);
  useShortcuts({ setTool: chooseTool, openSearch, addItem: addItemStable, collapseAll: collapseAllCards, back: navigation.back, forward: navigation.forward });

  // Items for plugins: the selection (or the open page), and the items of this board.
  const pluginSelection = textOnly
    ? [boardId]
    : viewMode === "2d"
      ? selection.recordIds.filter((id) => session.store.has("items", id))
      : [];
  const boardItemIds = (): Id[] => {
    if (textOnly) return [boardId];
    const ids = boardOrder(session.store, session.graph, boardId).map(({ place }) => place.to);
    return [...new Set(ids)].filter((id) => session.store.has("items", id));
  };

  // Vault › Import Another Vault…: onto the open board, right of its cards; then the board shows the new card.
  const lastImportRequest = useRef(importRequest);
  useEffect(() => {
    if (importRequest === lastImportRequest.current) return;
    lastImportRequest.current = importRequest;
    const places = session.graph.childrenOf(boardId);
    const x = places.length === 0 ? 0 : Math.max(...places.map((place) => place.x + place.w)) + 80;
    const y = places.length === 0 ? 0 : Math.min(...places.map((place) => place.y));
    void importVaultHere(session, actions, runCommand, { boardId, x: Math.round(x), y: Math.round(y) }, actions.showLocation);
  }, [importRequest, session, boardId, actions, runCommand]);

  return (
    <WorkspaceActionsProvider value={actions}>
     <JumpProvider value={jump}>
     <PluginsProvider request={pluginRequest}>
      <SpeechProvider onShowItem={(itemId) => (textOnly && itemId === boardId ? undefined : openText(itemId))}>
      <WebPagesProvider makeHome={makeLinkObject}>
      <div className={`workspace${zen ? " zen" : ""}`}>
        <div className="bars">
        {zen && (
          <button className="icon-button" data-tip="End zen mode (Esc)" data-tip-start onClick={() => setZen(false)}>
            <Minimize2 size={16} />
          </button>
        )}
        <TopBar
          shown={shown}
          pinned={(id) => (zen ? state.settings.zenButtons.includes(id) : state.settings.topBarButtons.includes(id))}
          zen={zen}
          navigation={navigation}
          path={path}
          onNavigate={(index) => setPath((current) => current.slice(0, index + 1))}
          onSearch={() => setSearchOpen(true)}
          onActionItems={() => setActionItemsOpen(true)}
          onRecent={() => setRecentOpen(true)}
          onTrash={() => setTrashOpen(true)}
          onZen={() => setZen(true)}
          onSettings={(section) => setSettingsOpen(section ?? "appearance")}
        />
        <nav className="toolbar" aria-label="Tools">
          <ReaderToolSlot />
          <WhenNoPage>
          {/* An open text page: its tools (highlight, pen, eraser, comments, notes, link) in place of the board tools. */}
          {textOnly && documentOf === null && <span className="page-tool-slot" ref={setPageToolSlot} />}
          {!(textOnly && documentOf === null) && TOOLBAR_GROUPS.map((group, groupIndex) => (
            <span key={groupIndex} style={{ display: "contents" }}>
              {groupIndex > 0 && <span className="divider" />}
              {group.map((entry) => {
                if (!shown(typeof entry === "string" ? entry : entry.menu)) return null;
                if (typeof entry !== "string") {
                  const menu = TOOL_MENUS.find((candidate) => candidate.id === entry.menu)!;
                  return (
                    <ToolChoice
                      key={menu.id}
                      label={menu.key !== undefined && toolById(menu.key).shortcut !== undefined ? `${menu.label} (${toolById(menu.key).shortcut!.toUpperCase()})` : menu.label}
                      tools={TOOLS.filter((item) => item.menu === menu.id)}
                      active={viewMode === "2d" ? tool : "select"}
                      sticky={stickyTool}
                      disabled={textOnly || viewMode !== "2d" || state.readOnly}
                      onChoose={(id, keep) => chooseTool(id, keep)}
                    />
                  );
                }
                const item = toolById(entry);
                return (
                  <button
                    key={item.id}
                    className={`icon-button${tool === item.id && viewMode === "2d" ? " active" : ""}${tool === item.id && stickyTool ? " sticky" : ""}`}
                    data-tip={`${item.label}${item.shortcut !== undefined ? ` (${item.shortcut.toUpperCase()})` : ""}${item.oneShot === true ? " · double-click: stays on" : ""}`}
                    disabled={textOnly || viewMode !== "2d" || (state.readOnly && item.id !== "select" && item.id !== "lasso")}
                    // A click on the active tool turns it off: the select tool comes back.
                    onClick={() => chooseTool((current) => (current === item.id ? "select" : item.id))}
                    // A double-click keeps the tool on after each use, until Esc.
                    onDoubleClick={() => chooseTool(item.id, true)}
                  >
                    <item.icon size={18} strokeWidth={1.75} />
                  </button>
                );
              })}
              {/* The pen colors show next to the scribble tool while it is on. */}
              {group.includes("scribble") && tool === "scribble" && viewMode === "2d" && !textOnly && <PenColors />}
            </span>
          ))}
          {/* "Show an item here" is in the block of the link tool. */}
          {shown("add") && <button
            className="icon-button"
            data-tip="Show an item here (A). An item from a different board shows as a reference."
            disabled={!canAddItem}
            onClick={() => void addItem()}
          >
            <Plus size={18} strokeWidth={1.75} />
          </button>}
          {shown("color") && !textOnly && viewMode === "2d" && (
            <>
              <span className="divider" />
              <CommandScopeProvider value={mapScope}>
                <ColorManager boardId={boardId} placeIds={selection.placeIds} />
              </CommandScopeProvider>
            </>
          )}
          <span className="divider" />
          {!shown("view") ? null : textOnly ? (
            <>
              <button className="icon-button" data-tip="Show the board of this item" onClick={() => setShowBoardFor(boardId)}>
                <Columns2 size={16} />
              </button>
            </>
          ) : (
            <button
              className="view-toggle"
              data-tip={viewMode === "2d" ? "Board (2D). Click for the galaxy (3D)." : "Galaxy (3D). Click for the board (2D)."}
              onClick={() => setViewMode(viewMode === "2d" ? "3d" : "2d")}
            >
              {viewMode === "2d" ? <Square size={14} /> : <Box size={14} />}
              {viewMode === "2d" ? "2D" : "3D"}
            </button>
          )}
          {(pageOutline !== null || documentOf !== null) && (
            <button
              className={`view-toggle${documentOf !== null ? " active" : ""}`}
              data-tip={documentOf !== null ? "Close the document view" : "Show the whole outline as one document"}
              onClick={() => setDocumentOf((current) => (current === null ? pageOutline : null))}
            >
              <ScrollText size={14} />
              Document
            </button>
          )}
            <span className="divider" />
          </WhenNoPage>
          {shown("plugins") && <PluginMenu selectedIds={pluginSelection} boardItemIds={boardItemIds} scope={{ kind: textOnly ? "page" : "board", name: titleOf(session.store, boardId) }} />}
          <WhenNoPage>{shown("selection") && viewMode === "2d" && !textOnly && <CommandScopeProvider value={mapScope}><ContextBar selection={selection} /></CommandScopeProvider>}</WhenNoPage>
          {/* The end of the tool bar: "Save again from the web" (an open page) and "Read a web page or a PDF". */}
        </nav>
        </div>
        <main className="board-area">
          <ErrorBoundary resetKey={`${boardId}:${viewMode}:${textOnly}:${documentOf}`}>
            {documentOf !== null ? (
              <DocumentView outlineId={documentOf} focusItemId={textOnly ? boardId : null} />
            ) : textOnly ? (
              <PageToolSlotContext.Provider value={pageToolSlot}>
                <TextPage itemId={boardId} parentId={path.at(-2) ?? null} onOpenSibling={openSibling} />
              </PageToolSlotContext.Provider>
            ) : viewMode === "3d" ? (
              <Suspense fallback={<div className="galaxy-loading muted">Opening the galaxy…</div>}>
                <GalaxyView boardId={boardId} />
              </Suspense>
            ) : (
              <CommandScopeProvider value={mapScope}>
                            <BoardView
                boardId={boardId}
                apiRef={boardApi}
                tool={tool}
                sticky={stickyTool}
                onToolChange={chooseTool}
                onOpenRecord={openRecord}
                onSelectionChange={setSelection}
                focus={focus}
                onFocusDone={clearFocus}
                onPick={linkPick === null ? undefined : (recordId) => finishLinkPick(recordId)}
                onOpenDocument={setDocumentOf}
              />
              </CommandScopeProvider>
            )}
          </ErrorBoundary>
          {!textOnly && documentOf === null && viewMode === "2d" && <TrayPanel boardId={boardId} viewCenter={() => boardApi.current?.viewCenter() ?? { x: 0, y: 0 }} />}
          {linkPick !== null && (
            <div className="pick-banner">
              <span>
                {`Link “${linkPick.label}”: click the item to link to, or search (⌘F) for a text in it.`}
              </span>
              <button onClick={() => finishLinkPick(null)}>Cancel</button>
            </div>
          )}
          <div style={{ display: linkPick === null ? "contents" : "none" }}>
          <EditorWindows
            windows={windows}
            onChange={(itemId, changes) =>
              setWindows((current) => current.map((window) => (window.itemId === itemId ? { ...window, ...changes } : window)))
            }
            onFocus={(itemId) =>
              setWindows((current) => {
                const top = Math.max(0, ...current.map((window) => window.z));
                const target = current.find((window) => window.itemId === itemId);
                if (target === undefined || target.z === top) return current;
                return current.map((window) => (window.itemId === itemId ? { ...window, z: top + 1 } : window));
              })
            }
            onClose={(itemId) => setWindows((current) => current.filter((window) => window.itemId !== itemId))}
          />
          </div>
          <WebReaderLayer />
          {comparing !== null && (
            <Suspense fallback={null}>
              <CompareView left={comparing[0]} right={comparing[1]} onClose={() => setComparing(null)} />
            </Suspense>
          )}
          <SpeechBar />
          <SelectionTranslate />
          <Banners />
        </main>
      </div>
      {picker !== null && (
        <ItemPicker title={picker.title} initialQuery={picker.initialQuery} allowCreate={picker.allowCreate} onDone={finishPick} />
      )}
      {fieldsRequest !== null && (
        <FieldsDialog
          {...fieldsRequest}
          onDone={(values) => {
            fieldsRequest.resolve(values);
            setFieldsRequest(null);
          }}
        />
      )}
      <WebOpener openRef={openUrlRef} jumpRef={jumpRef} browserRef={browserRef} openPageRef={readerOpen} />
      {settingsOpen !== null && <SettingsDialog section={settingsOpen} onClose={() => setSettingsOpen(null)} />}
      {actionItemsOpen && (
        <ItemsByKindDialog
          onOpen={(board, itemId) => {
            setActionItemsOpen(false);
            actions.openBoard(board, itemId);
          }}
          onClose={() => setActionItemsOpen(false)}
        />
      )}
      <LinkBench />
      <ImageViewer />
      <CompareBench />
      <AskBench />
      <PluginJobChip />
      <ToolPanels />
      {recentOpen && (
        <RecentDialog
          onOpen={(itemId) => {
            setRecentOpen(false);
            openAt(itemId);
          }}
          onClose={() => setRecentOpen(false)}
        />
      )}
      {trashOpen && (
        <TrashDialog
          boardId={boardId}
          onOpen={(board, itemId) => {
            setTrashOpen(false);
            actions.openBoard(board, itemId);
          }}
          onClose={() => setTrashOpen(false)}
        />
      )}
      {completedOpen && (
        <CompletedDialog
          boardId={boardId}
          onOpen={(board, itemId, inPage) => {
            setCompletedOpen(false);
            if (inPage) openAt(itemId);
            else actions.openBoard(board, itemId);
          }}
          onClose={() => setCompletedOpen(false)}
        />
      )}
      {searchOpen && (
        <SearchDialog
          // A link target can be on any board: the search covers all boards.
          boardId={linkPick !== null ? session.rootId : boardId}
          title={linkPick !== null ? "Link to… (search all boards)" : undefined}
          pick={linkPick !== null}
          replace={searchReplace}
          onOpen={openSearchHit}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {targetSearch !== null && (
        <SearchDialog
          boardId={session.rootId}
          title={targetSearch.title ?? "Link to… (search all boards)"}
          pick
          onOpen={(hit, query) => {
            const link = session.store.get("links", hit.recordId);
            const itemId = link?.kind === "link" ? link.to : hit.recordId;
            if (!session.store.has("items", itemId)) return;
            const body = session.store.get("texts", itemId)?.body ?? "";
            // A hit in a text: that exact text. A hit in a saved web page or PDF: the words found there.
            const quote = hit.field === "body" ? uniqueQuote(body, hit.start, hit.end) : hit.field === "page" && query.trim() !== "" ? query.trim() : undefined;
            targetSearch.resolve({ itemId, quote });
            setTargetSearch(null);
          }}
          onClose={() => {
            targetSearch.resolve(null);
            setTargetSearch(null);
          }}
        />
      )}
      </WebPagesProvider>
      </SpeechProvider>
     </PluginsProvider>
     </JumpProvider>
    </WorkspaceActionsProvider>
  );
}

/** The range of a jump target in a text: the given range, or the first place of the quote. */
function rangeOf(body: string, target: JumpRange): { from: number; to: number } | null {
  if (target.from !== undefined && target.to !== undefined) return { from: target.from, to: target.to };
  if (target.quote === undefined || target.quote === "") return null;
  const from = body.indexOf(target.quote);
  return from === -1 ? null : { from, to: from + target.quote.length };
}

/** A quote that starts at `start` and is found only one time in the text (longer if necessary). */
function uniqueQuote(body: string, start: number, end: number): string {
  let to = end;
  while (to < body.length && to - start < MAX_QUOTE && body.indexOf(body.slice(start, to)) !== start) to += 1;
  return body.slice(start, to);
}
