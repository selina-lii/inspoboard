// The tool panels of protocol 2 plugins (docs/PLUGIN-PROTOCOL-2.md section 5): one floating panel for each open
// tool, with the look of the link bench and the Ask panel. The plugin describes its tool (inputs, output); the app
// draws it. No app code for each plugin.
// - More ⋯ lists the tools (`useTools`). A panel moves by its head. Open panels and their places stay in this
//   window (local storage): view state, not data.
// - The inputs are the only thing that the plugin gets. An online plugin shows a globe chip: a press shows the
//   request log of the host (what left the computer).
// - The calls go straight to the plugin host (not the job of the translate and read-aloud calls): a tool does not
//   block them.

import { FolderOpen, Globe, Play, Square, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { PluginRequestEntry } from "../../../io/backend";
import { readToolOutput, type PluginTool, type ToolOutput } from "../../../io/plugins";
import { uiLanguage } from "../../i18n/i18n";
import { useWorkspaceActions } from "../../app/workspaceActions";
import { usePluginHost, usePlugins, type Plugin } from "../pluginsContext";
import "../plugins.css";
import "../ask/ask.css";
import "./tools.css";

const TOGGLE_EVENT = "inspoboard-tool-panel-toggle";
const STORAGE_KEY = "inspoboard.toolPanels";
/** The folders last chosen in `folder` inputs (`<plugin>/<tool>/<key>` → path): view state of this computer. */
const FOLDERS_KEY = "inspoboard.toolFolders";

function readFolders(): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "{}") as unknown;
    return value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
  } catch {
    return {};
  }
}

function rememberFolder(key: string, path: string): void {
  try {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify({ ...readFolders(), [key]: path }));
  } catch {
    // No storage: the folder is not remembered.
  }
}

export type ToolEntry = { plugin: Plugin; tool: PluginTool };

/** The tools of the plugins that are on, with a panel. */
export function useTools(): ToolEntry[] {
  const plugins = usePlugins().plugins;
  return plugins.flatMap((plugin) =>
    (plugin.protocol ?? 1) >= 2 && plugin.role !== "netgate" && plugin.details !== null ? plugin.details.tools.filter((tool) => tool.places.includes("panel")).map((tool) => ({ plugin, tool })) : [],
  );
}

/** The plugins with panel tools that cannot start now (for example: folders not allowed yet): the menu still shows them. */
export function useStoppedToolPlugins(): Plugin[] {
  const plugins = usePlugins().plugins;
  return plugins.filter((plugin) => (plugin.protocol ?? 1) >= 2 && plugin.role !== "netgate" && plugin.details === null && (plugin.problem !== null || plugin.error !== null) && plugin.data !== "vault");
}

/** Shows or hides the panel of a tool (More ⋯). */
export function toggleToolPanel(plugin: string, tool: string): void {
  window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: `${plugin}/${tool}` }));
}

type Place = { x: number; y: number };
type Stored = Record<string, Place>;

function readStored(): Stored {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    if (value === null || typeof value !== "object") return {};
    const out: Stored = {};
    for (const [key, place] of Object.entries(value as Record<string, unknown>)) {
      const fields = place as Partial<Place> | null;
      if (fields !== null && typeof fields === "object" && typeof fields.x === "number" && typeof fields.y === "number") out[key] = { x: fields.x, y: fields.y };
    }
    return out;
  } catch {
    return {};
  }
}

function writeStored(value: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // No storage: the panels work, they do not stay open.
  }
}

export function ToolPanels() {
  const tools = useTools();
  const [open, setOpen] = useState<Stored>(readStored);
  useEffect(() => {
    const onToggle = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      setOpen((current) => {
        const next = { ...current };
        if (key in next) delete next[key];
        else {
          const count = Object.keys(next).length;
          next[key] = { x: Math.max(8, window.innerWidth - 500 - count * 24), y: 80 + count * 24 };
        }
        writeStored(next);
        return next;
      });
    };
    window.addEventListener(TOGGLE_EVENT, onToggle);
    return () => window.removeEventListener(TOGGLE_EVENT, onToggle);
  }, []);
  const move = useCallback((key: string, place: Place, save: boolean) => {
    setOpen((current) => {
      if (!(key in current)) return current;
      const next = { ...current, [key]: place };
      if (save) writeStored(next);
      return next;
    });
  }, []);
  return (
    <>
      {tools.map(({ plugin, tool }) => {
        const key = `${plugin.name}/${tool.id}`;
        const place = open[key];
        return place === undefined ? null : <ToolPanel key={key} plugin={plugin} tool={tool} place={place} onMove={(next, save) => move(key, next, save)} onClose={() => toggleToolPanel(plugin.name, tool.id)} />;
      })}
    </>
  );
}

type Phase = { kind: "idle" } | { kind: "running" } | { kind: "done" } | { kind: "error"; message: string };

function ToolPanel({ plugin, tool, place, onMove, onClose }: { plugin: Plugin; tool: PluginTool; place: Place; onMove(place: Place, save: boolean): void; onClose(): void }) {
  const hostValue = usePluginHost();
  const host = hostValue?.host ?? null;
  const actions = useWorkspaceActions();
  const [values, setValues] = useState<Record<string, string>>(() => {
    const folders = readFolders();
    return Object.fromEntries(tool.inputs.map((input) => [input.key, input.kind === "folder" ? (folders[`${plugin.name}/${tool.id}/${input.key}`] ?? "") : input.default]));
  });
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [output, setOutput] = useState<ToolOutput | null>(null);
  const [log, setLog] = useState<PluginRequestEntry[] | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const stopped = useRef(false);
  const hosts = plugin.network?.hosts ?? [];
  const online = hosts.length > 0;
  const running = phase.kind === "running";
  const missing = tool.inputs.some((input) => input.required && (values[input.key] ?? "").trim() === "");

  const refreshLog = useCallback(async () => {
    if (host?.requestLog === undefined) return;
    setLog(await host.requestLog(plugin.name));
  }, [host, plugin.name]);

  const run = async () => {
    if (host === null || running || missing) return;
    stopped.current = false;
    setNote("");
    setPhase({ kind: "running" });
    setOutput(null);
    // Partial results come as progress notes while the call runs.
    const unlisten = await host.onProgress((name, params) => {
      if (name !== plugin.name || stopped.current) return;
      const label = (params as { label?: unknown } | null)?.label;
      if (typeof label === "string") setNote(label);
      const partial = (params as { partial?: unknown } | null)?.partial;
      if (partial !== undefined && partial !== null) setOutput(readToolOutput(tool.output, partial));
    });
    try {
      const inputs = Object.fromEntries(tool.inputs.map((input) => [input.key, values[input.key] ?? ""]));
      const reply = await host.call(plugin.name, "tool", { tool: tool.id, inputs, locale: uiLanguage() });
      if (!stopped.current) {
        setOutput(readToolOutput(tool.output, reply));
        setPhase({ kind: "done" });
      }
    } catch (problem) {
      setPhase(stopped.current ? { kind: "idle" } : { kind: "error", message: String(problem).replace(/^Error: /, "") });
    } finally {
      unlisten();
      if (log !== null) void refreshLog();
    }
  };

  const chooseFolder = async (key: string, write: boolean) => {
    if (host?.folders === undefined) return;
    try {
      const path = await host.folders.choose(plugin.name, write);
      if (path === null) return;
      rememberFolder(`${plugin.name}/${tool.id}/${key}`, path);
      setValues((current) => ({ ...current, [key]: path }));
      if (phase.kind === "error") setPhase({ kind: "idle" });
    } catch (problem) {
      setPhase({ kind: "error", message: String(problem).replace(/^Error: /, "") });
    }
  };

  const stop = () => {
    stopped.current = true;
    setPhase({ kind: "idle" });
    void host?.call(plugin.name, "cancel", {}).catch(() => undefined);
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || (event.target as Element).closest("button, input, textarea, select") !== null) return;
    drag.current = { dx: event.clientX - place.x, dy: event.clientY - place.y };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    if (drag.current === null) return;
    onMove({ x: event.clientX - drag.current.dx, y: event.clientY - drag.current.dy }, false);
  };
  const onPointerUp = () => {
    if (drag.current === null) return;
    drag.current = null;
    const box = panel.current?.getBoundingClientRect();
    const x = Math.min(Math.max(8, place.x), Math.max(8, window.innerWidth - (box?.width ?? 300) - 8));
    const y = Math.min(Math.max(8, place.y), Math.max(8, window.innerHeight - 48));
    onMove({ x, y }, true);
  };

  return (
    <div ref={panel} className="ask-bench open tool-panel" style={{ left: place.x, top: place.y }} role="dialog" aria-label={tool.title}>
      <div className="ask-bench-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <Wrench size={14} />
        <span className="ask-bench-title" translate="no">
          {tool.title}
        </span>
        <span className="tool-panel-plugin" translate="no">
          {plugin.details?.title ?? plugin.title}
        </span>
        {plugin.lab === true && (
          <span className="plugin-lab" data-tip="Experimental: it can change or go away.">
            Lab
          </span>
        )}
        <span className="ask-bench-spacer" />
        {online && (
          <button
            className={`tool-panel-online${log !== null ? " on" : ""}`}
            data-tip="Goes online. Only what you type here leaves the computer. Press to see each request."
            onClick={() => (log === null ? void refreshLog() : setLog(null))}
          >
            <Globe size={11} />
            <span translate="no">{hosts.join(", ")}</span>
          </button>
        )}
        <button className="icon-button small" data-tip="Close the panel" onClick={onClose}>
          <X size={12} />
        </button>
      </div>
      <div className="ask-bench-body">
        {log !== null && <RequestLog entries={log} />}
        <form
          className="tool-panel-inputs"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          {tool.inputs.map((input) => (
            <label key={input.key} className="tool-panel-input">
              <span translate="no">{input.label}</span>
              {input.kind === "folder" ? (
                <span className="tool-panel-folder">
                  <span className="tool-panel-folder-path" translate="no" title={values[input.key] ?? ""}>
                    <bdi dir="ltr">{values[input.key] || "No folder chosen"}</bdi>
                  </span>
                  <button type="button" disabled={running || host?.folders === undefined} data-tip={input.write ? "The plugin can read and write in this folder." : "The plugin can read this folder."} onClick={() => void chooseFolder(input.key, input.write)}>
                    <FolderOpen size={12} /> Choose…
                  </button>
                </span>
              ) : input.kind === "choice" ? (
                <select value={values[input.key] ?? input.default} onChange={(event) => setValues({ ...values, [input.key]: event.target.value })}>
                  {input.choices.map((choice) => (
                    <option key={choice.value} value={choice.value} translate="no">
                      {choice.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={input.kind === "url" ? "url" : "text"}
                  dir="auto"
                  value={values[input.key] ?? ""}
                  placeholder={input.placeholder}
                  maxLength={input.maxLength ?? undefined}
                  spellCheck={false}
                  onKeyDown={(event) => event.stopPropagation()}
                  onChange={(event) => setValues({ ...values, [input.key]: event.target.value })}
                />
              )}
            </label>
          ))}
          <div className="tool-panel-run">
            {running ? (
              <button type="button" className="icon-button" data-tip="Stop" onClick={stop}>
                <Square size={14} />
              </button>
            ) : (
              <button type="submit" className="icon-button primary-icon" data-tip="Run (Enter)" disabled={missing}>
                <Play size={15} />
              </button>
            )}
          </div>
        </form>
        {running && (
          <div className="ask-bench-status">
            {note === "" ? "Working…" : <span translate="no">{note}</span>}
          </div>
        )}
        {phase.kind === "error" && <div className="ask-bench-status error">{phase.message}</div>}
        {output !== null && <ToolOutputView output={output} openLink={(url) => actions.openInBrowser(url)} />}
      </div>
    </div>
  );
}

/** The output of a tool: results (best first), text, or a table. All text comes from the plugin. */
export function ToolOutputView({ output, openLink }: { output: ToolOutput; openLink(url: string): void }) {
  if (output.kind === "text") {
    return (
      <div className="ask-bench-answer" dir="auto" translate="no">
        {output.text}
      </div>
    );
  }
  if (output.kind === "table") {
    return (
      <table className="tool-table" translate="no">
        <thead>
          <tr>
            {output.columns.map((column, at) => (
              <th key={at}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {output.rows.map((row, at) => (
            <tr key={at}>
              {row.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <div className="tool-results">
      {output.summary !== "" && (
        <div className="tool-summary" dir="auto" translate="no">
          {output.summary}
        </div>
      )}
      {output.results.length === 0 && output.summary === "" && <div className="ask-bench-status">No results.</div>}
      <ol className="tool-result-list">
        {output.results.map((result, at) => (
          <li key={at} className="tool-result">
            <div className="tool-result-score" aria-hidden={result.score === null}>
              {result.score !== null && (
                <>
                  <span className="tool-result-bar">
                    <span style={{ height: `${Math.round(result.score * 100)}%` }} />
                  </span>
                  <span className="tool-result-number">{Math.round(result.score * 100)}</span>
                </>
              )}
            </div>
            <div className="tool-result-main" translate="no">
              <div className="tool-result-head">
                {result.link !== null ? (
                  <button className="tool-result-title link" data-tip={result.link} onClick={() => openLink(result.link!)}>
                    {result.title}
                  </button>
                ) : (
                  <span className="tool-result-title">{result.title}</span>
                )}
                {result.badges.map((badge, index) => (
                  <span key={index} className={`tool-badge ${badge.tone}`}>
                    {badge.text}
                  </span>
                ))}
              </div>
              {result.subtitle !== "" && <div className="tool-result-subtitle">{result.subtitle}</div>}
              {result.body !== "" && (
                <div className="tool-result-body" dir="auto">
                  {result.body}
                </div>
              )}
              {result.tags.length > 0 && (
                <div className="tool-result-tags">
                  {result.tags.map((tag, index) => (
                    <span key={index} className="tool-tag">
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The request log of an online plugin: each fetch and the full text that left the computer. */
function RequestLog({ entries }: { entries: PluginRequestEntry[] }) {
  return (
    <div className="tool-log">
      <div className="tool-log-head">Requests that left this computer (this session)</div>
      {entries.length === 0 && <div className="ask-bench-status">None yet.</div>}
      {[...entries].reverse().map((entry, at) => (
        <details key={at} className={`tool-log-entry${entry.error !== null ? " refused" : ""}`}>
          <summary translate="no">
            <span>{new Date(entry.time).toLocaleTimeString()}</span> <b>{entry.method}</b> {entry.host !== "" ? entry.host : entry.url} {entry.status !== null ? `· ${entry.status}` : ""} {entry.received > 0 ? `· ${Math.max(1, Math.round(entry.received / 1024))} KB` : ""}
            {entry.error !== null && <span className="tool-log-error"> · {entry.error}</span>}
          </summary>
          <pre translate="no">{entry.sent !== "" ? entry.sent : entry.url}</pre>
        </details>
      ))}
    </div>
  );
}
