// "Ask the vault" (lab plugin "ask-vault", SPEC 7.18): a small floating panel above all views, with the look of the
// link bench. Type a question: the app brings its index up to date, finds the best passages of the vault, and the
// plugin writes an answer from them only. Each [n] of the answer, and each passage in the list, goes to its place
// (a note or page, a saved web page, a PDF).
// - It shows only while an "ask-vault" plugin is installed. Folded, it is a round button. Its place, and folded,
//   open, or hidden, stay in this window (local storage): view state, not data.
// - Offline: the plugin needs its two packs (Settings › Plugins › Ask the vault › Download pack).

import { FileText, Globe, Minimize2, MessageCircleQuestion, RefreshCw, Send, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useSession } from "../../app/sessionContext";
import { useWorkspaceActions } from "../../app/workspaceActions";
import { useWebPages } from "../../web/WebPages";
import { usePlugins } from "../pluginsContext";
import { answerParts } from "./askCore";
import { answerQuestion, findPassages, updateIndex, type AskPlugin, type Cited, type IndexProgress } from "./askIndex";
import "../plugins.css";
import "./ask.css";

const TOGGLE_EVENT = "inspoboard-ask-bench-toggle";
const STORAGE_KEY = "inspoboard.askBench";

/** The More menu and the top bar button: shows or hides the bench. */
export function toggleAskBench(): void {
  window.dispatchEvent(new Event(TOGGLE_EVENT));
}

/** True if an "ask-vault" plugin is installed (on). */
export function useAskPlugin(): string | null {
  const plugins = usePlugins();
  return plugins.plugins.find((plugin) => plugin.details !== null && plugin.capabilities.includes("ask-vault"))?.name ?? null;
}

type Stored = { x: number; y: number; open: boolean; hidden: boolean };

function readStored(): Stored {
  // At first: folded, at the left of the compare bench.
  const fallback: Stored = { x: window.innerWidth - 208, y: window.innerHeight - 96, open: false, hidden: false };
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Stored> | null;
    if (value === null || typeof value !== "object") return fallback;
    return { x: typeof value.x === "number" ? value.x : fallback.x, y: typeof value.y === "number" ? value.y : fallback.y, open: value.open === true, hidden: value.hidden === true };
  } catch {
    return fallback;
  }
}

function writeStored(value: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // No storage: the bench works, it does not keep its place.
  }
}

export function AskBench() {
  const name = useAskPlugin();
  return name === null ? null : <Bench plugin={name} />;
}

type Phase = { kind: "idle" } | { kind: "indexing"; progress: IndexProgress | null } | { kind: "finding" } | { kind: "answering" } | { kind: "done" } | { kind: "error"; message: string };

function Bench({ plugin }: { plugin: string }) {
  const session = useSession();
  const plugins = usePlugins();
  const actions = useWorkspaceActions();
  const openPage = useWebPages()?.page ?? null;
  const [stored, setStored] = useState<Stored>(readStored);
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [answer, setAnswer] = useState("");
  const [passages, setPassages] = useState<Cited[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);
  const stop = useRef(false);
  const pluginsRef = useRef(plugins);
  pluginsRef.current = plugins;
  const busy = phase.kind === "indexing" || phase.kind === "finding" || phase.kind === "answering";

  const update = useCallback((changes: Partial<Stored>) => {
    setStored((current) => {
      const next = { ...current, ...changes };
      writeStored(next);
      return next;
    });
  }, []);

  // Keep the bench in the window.
  const clamp = useCallback(() => {
    const box = panel.current?.getBoundingClientRect();
    const width = box?.width ?? 56;
    const height = box?.height ?? 56;
    setStored((current) => {
      const x = Math.min(Math.max(8, current.x), Math.max(8, window.innerWidth - width - 8));
      const y = Math.min(Math.max(8, current.y), Math.max(8, window.innerHeight - height - 8));
      return x === current.x && y === current.y ? current : { ...current, x, y };
    });
  }, []);
  useEffect(() => {
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [clamp, stored.open, answer, passages.length]);

  useEffect(() => {
    const onToggle = () =>
      setStored((current) => {
        const next = current.hidden ? { ...current, hidden: false, open: true } : { ...current, hidden: true };
        writeStored(next);
        return next;
      });
    window.addEventListener(TOGGLE_EVENT, onToggle);
    return () => window.removeEventListener(TOGGLE_EVENT, onToggle);
  }, []);

  /** The plugin calls, through the plugin host (progress, cancel, errors). */
  const askPlugin: AskPlugin = {
    name: plugin,
    call: (method, params, onPartial) => pluginsRef.current.callWithProgress(plugin, method, params, true, onPartial === undefined ? undefined : (text) => onPartial(text)),
  };

  const run = async (again: boolean) => {
    const text = question.trim();
    if (busy || (text === "" && !again)) return;
    stop.current = false;
    setPhase({ kind: "indexing", progress: null });
    try {
      const index = await updateIndex(session, askPlugin, again, (progress) => setPhase({ kind: "indexing", progress }), () => stop.current);
      if (text === "") {
        setPhase({ kind: "idle" });
        return;
      }
      setAsked(text);
      setAnswer("");
      setPassages([]);
      if (index.file.passages.length === 0) {
        setPhase({ kind: "error", message: "The vault has no text to search yet." });
        return;
      }
      setPhase({ kind: "finding" });
      const options = pluginsRef.current.optionsOf(plugin);
      const count = Math.max(1, Math.min(20, Number(options.passages ?? 8) || 8));
      const found = await findPassages(index, askPlugin, text, count, openPage === null ? null : { itemId: openPage.itemId, kind: openPage.kind === "pdf" ? "pdf" : "web" });
      setPassages(found);
      if (stop.current) throw new Error("Stopped.");
      setPhase({ kind: "answering" });
      const result = await answerQuestion(askPlugin, text, found, options, (partial) => setAnswer(partial));
      setAnswer(result);
      setPhase({ kind: "done" });
    } catch (problem) {
      const message = String(problem).replace(/^Error: /, "");
      setPhase(stop.current ? { kind: "idle" } : { kind: "error", message });
    }
  };

  const halt = () => {
    stop.current = true;
    pluginsRef.current.cancel();
  };

  /** Goes to a passage: its place in a note or page, a saved web page, or a PDF. */
  const show = (passage: Cited) => {
    if (!session.store.has("items", passage.itemId)) return;
    const body = session.store.get("texts", passage.itemId)?.body ?? "";
    // An item text: the quote only if it is in the text (a passage can start with the name of the item).
    if (passage.kind === "text") actions.openAt(passage.itemId, body.includes(passage.quote) ? { quote: passage.quote } : {});
    else actions.openAt(passage.itemId, { quote: passage.quote });
  };

  if (stored.hidden) return null;

  // Move: drag the bench by its head (or the folded button). A press without a move on the folded button opens it.
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || (event.target as Element).closest("button:not(.ask-bench-pet), input, textarea") !== null) return;
    drag.current = { dx: event.clientX - stored.x, dy: event.clientY - stored.y, moved: false };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const state = drag.current;
    if (state === null) return;
    const x = event.clientX - state.dx;
    const y = event.clientY - state.dy;
    if (!state.moved && Math.hypot(x - stored.x, y - stored.y) < 3) return;
    state.moved = true;
    setStored((current) => ({ ...current, x, y }));
  };
  const onPointerUp = () => {
    const state = drag.current;
    drag.current = null;
    if (state !== null && !state.moved && !stored.open) {
      update({ open: true });
      return;
    }
    if (state?.moved === true) {
      clamp();
      setStored((current) => {
        writeStored(current);
        return current;
      });
    }
  };

  if (!stored.open) {
    return (
      <div ref={panel} className="ask-bench folded" style={{ left: stored.x, top: stored.y }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <button className={`ask-bench-pet${busy ? " busy" : ""}`} data-tip="Ask the vault (lab): a question about your notes, pages, and PDFs" onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && update({ open: true })}>
          <MessageCircleQuestion size={20} />
        </button>
      </div>
    );
  }

  // Sources: only the passages that the answer cites (not every passage that the search found).
  const citedNumbers = new Set(answerParts(answer).flatMap((part) => ("cite" in part ? [part.cite] : [])));
  const cited = passages.filter((passage) => citedNumbers.has(passage.n));

  const status =
    phase.kind === "indexing"
      ? (phase.progress?.label ?? "Checking the index…")
      : phase.kind === "finding"
        ? "Finding the passages…"
        : phase.kind === "answering"
          ? "Writing the answer from the passages…"
          : phase.kind === "error"
            ? phase.message
            : null;

  return (
    <div ref={panel} className="ask-bench open" style={{ left: stored.x, top: stored.y }} role="dialog" aria-label="Ask the vault">
      <div className="ask-bench-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <MessageCircleQuestion size={14} />
        <span className="ask-bench-title">Ask the vault</span>
        <span className="plugin-lab" data-tip="Experimental: it can change or go away.">Lab</span>
        <span className="ask-bench-spacer" />
        <button className="icon-button small" data-tip="Make the index again (all notes, saved pages, and PDFs)" disabled={busy} onClick={() => void run(true)}>
          <RefreshCw size={12} />
        </button>
        <button className="icon-button small" data-tip="Fold the bench" onClick={() => update({ open: false })}>
          <Minimize2 size={12} />
        </button>
        <button className="icon-button small" data-tip="Hide the bench (More ⋯ › Ask the vault shows it)" onClick={() => update({ hidden: true })}>
          <X size={12} />
        </button>
      </div>
      <div className="ask-bench-body">
        <div className="ask-bench-question">
          <textarea
            value={question}
            rows={2}
            dir="auto"
            placeholder="Ask about your notes, saved pages, and PDFs…"
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void run(false);
              }
            }}
          />
          {busy ? (
            <button className="icon-button" data-tip="Stop" onClick={halt}>
              <Square size={14} />
            </button>
          ) : (
            <button className="icon-button primary-icon" data-tip="Ask (Enter)" disabled={question.trim() === ""} onClick={() => void run(false)}>
              <Send size={15} />
            </button>
          )}
        </div>
        {status !== null && <div className={`ask-bench-status${phase.kind === "error" ? " error" : ""}`}>{status}</div>}
        {asked !== "" && answer !== "" && (
          <div className="ask-bench-answer" dir="auto">
            {answerParts(answer).map((part, at) =>
              "cite" in part ? (
                <button
                  key={at}
                  className="ask-cite"
                  disabled={passages[part.cite - 1] === undefined}
                  data-tip={passages[part.cite - 1] === undefined ? undefined : `${passages[part.cite - 1]!.title}: show the passage`}
                  onClick={() => passages[part.cite - 1] !== undefined && show(passages[part.cite - 1]!)}
                >
                  {part.cite}
                </button>
              ) : (
                <span key={at}>{part.text}</span>
              ),
            )}
            {phase.kind === "answering" && <span className="ask-bench-caret" />}
          </div>
        )}
        {phase.kind === "done" && cited.length > 0 && (
          <ol className="ask-bench-passages">
            {cited.map((passage) => (
              <li key={passage.n}>
                <button className="ask-passage" data-tip="Show the passage" onClick={() => show(passage)}>
                  <span className="ask-passage-head">
                    <span className="ask-passage-n">{passage.n}</span>
                    {passage.kind === "text" ? <FileText size={12} /> : <Globe size={12} />}
                    <span className="ask-passage-title" translate="no" dir="auto">
                      {passage.title}
                    </span>
                    {passage.kind === "pdf" && <span className="ask-passage-kind">PDF</span>}
                  </span>
                  <span className="ask-passage-text" translate="no" dir="auto">
                    {passage.text.replace(/\s+/g, " ").slice(0, 220)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
