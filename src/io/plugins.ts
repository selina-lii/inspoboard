// Plugin protocol, frontend part. See docs/PLUGINS.md.
// Plugin output is not trusted: each reader checks the shape and drops bad parts.

import type { PluginHost } from "./backend";

export type PluginChoice = { value: string; label: string };

/**
 * An option that the core shows for a plugin:
 * - "choice": a select box, for example "To: Chinese".
 * - "text": a text field, for example "Pitch: +2 Hz". `pattern` (a regular expression) checks the value. `unit` shows after it.
 */
export type PluginOption =
  | { kind: "choice"; key: string; label: string; choices: PluginChoice[]; default: string }
  | { kind: "text"; key: string; label: string; default: string; placeholder: string; pattern: string | null; unit: string };

/** A button that the core shows in Settings, for example "Download Chinese ↔ English". */
export type PluginAction = { id: string; label: string; detail: string; enabled: boolean };

/** The reply to "info". */
export type PluginDetails = {
  title: string;
  description: string;
  /** A name from PLUGIN_ICONS. Unknown names give the default icon. */
  icon: string;
  options: PluginOption[];
  actions: PluginAction[];
  /** Protocol 2: the tools (docs/PLUGIN-PROTOCOL-2.md section 4). Empty for protocol 1. */
  tools: PluginTool[];
};

/** One input of a tool: a box that the user fills. */
export type ToolInput = {
  key: string;
  /** "folder": the user chooses a folder in the system dialog (only plugins with `data: "folders"`). */
  kind: "text" | "choice" | "url" | "folder";
  label: string;
  placeholder: string;
  /** The longest text (characters), or null. */
  maxLength: number | null;
  required: boolean;
  default: string;
  choices: PluginChoice[];
  /** A `folder` input: the plugin writes in it (the grant is read and write). */
  write: boolean;
};

/** A tool: one thing that the user does with a plugin. */
export type PluginTool = { id: string; title: string; inputs: ToolInput[]; output: "text" | "results" | "table"; places: string[] };

export type ToolBadge = { text: string; tone: "warning" | "info" };
export type ToolResult = { title: string; subtitle: string; body: string; score: number | null; tags: string[]; badges: ToolBadge[]; link: string | null };

/** The output of a tool call, checked (plugin output is not trusted). */
export type ToolOutput =
  | { kind: "results"; summary: string; results: ToolResult[] }
  | { kind: "text"; text: string }
  | { kind: "table"; columns: string[]; rows: string[][] };

/** `partial`: a transform plugin sends the text so far for one input text (its index in the call). */
export type PluginProgress = { done: number; total: number; label: string; partial: { index: number; text: string } | null };

const MAX_LIST = 500;

export function readDetails(value: unknown, fallbackTitle: string): PluginDetails {
  const record = asRecord(value);
  const options = asArray(record.options).flatMap((entry): PluginOption[] => {
    const option = asRecord(entry);
    if (option.kind === "text") {
      if (typeof option.key !== "string") return [];
      const pattern = typeof option.pattern === "string" && compiles(option.pattern) ? option.pattern : null;
      return [{ kind: "text", key: option.key, label: asString(option.label, option.key), default: asString(option.default, ""), placeholder: asString(option.placeholder, ""), pattern, unit: asString(option.unit, "") }];
    }
    const choices = asArray(option.choices).flatMap((choice): PluginChoice[] => {
      const fields = asRecord(choice);
      return typeof fields.value === "string" ? [{ value: fields.value, label: asString(fields.label, fields.value) }] : [];
    });
    if (typeof option.key !== "string" || choices.length === 0) return [];
    const fallback = choices[0]!.value;
    const preferred = asString(option.default, fallback);
    return [{ kind: "choice", key: option.key, label: asString(option.label, option.key), choices, default: choices.some((choice) => choice.value === preferred) ? preferred : fallback }];
  });
  const actions = asArray(record.actions).flatMap((entry): PluginAction[] => {
    const action = asRecord(entry);
    if (typeof action.id !== "string") return [];
    return [{ id: action.id, label: asString(action.label, action.id), detail: asString(action.detail, ""), enabled: action.enabled !== false }];
  });
  return {
    title: asString(record.title, fallbackTitle),
    description: asString(record.description, ""),
    icon: asString(record.icon, ""),
    options,
    actions,
    tools: readTools(record.tools),
  };
}

const MAX_TOOL_TEXT = 20_000;

function readTool(entry: unknown): PluginTool[] {
  const tool = asRecord(entry);
  if (typeof tool.id !== "string" || tool.id === "") return [];
  const inputs = asArray(tool.inputs).flatMap((item): ToolInput[] => {
    const input = asRecord(item);
    if (typeof input.key !== "string" || (input.kind !== "text" && input.kind !== "choice" && input.kind !== "url" && input.kind !== "folder")) return [];
    const choices = asArray(input.choices).flatMap((choice): PluginChoice[] => {
      const fields = asRecord(choice);
      return typeof fields.value === "string" ? [{ value: fields.value, label: asString(fields.label, fields.value) }] : [];
    });
    if (input.kind === "choice" && choices.length === 0) return [];
    const fallback = input.kind === "choice" ? choices[0]!.value : "";
    const preferred = asString(input.default, fallback);
    return [
      {
        key: input.key,
        kind: input.kind,
        label: asString(input.label, input.key),
        placeholder: asString(input.placeholder, ""),
        maxLength: typeof input.maxLength === "number" && input.maxLength > 0 ? Math.floor(input.maxLength) : null,
        required: input.required === true,
        default: input.kind === "folder" ? "" : input.kind === "choice" && !choices.some((choice) => choice.value === preferred) ? fallback : preferred,
        choices,
        write: input.kind === "folder" && input.write === true,
      },
    ];
  });
  const output = tool.output === "text" || tool.output === "table" ? tool.output : "results";
  const places = asArray(tool.places).filter((place): place is string => typeof place === "string");
  return [{ id: tool.id, title: asString(tool.title, tool.id), inputs, output, places }];
}

/** The tools in an `info` reply. */
export function readTools(value: unknown): PluginTool[] {
  return asArray(value).slice(0, 50).flatMap(readTool);
}

function clip(value: unknown, limit = MAX_TOOL_TEXT): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

/** The output of a tool call. Bad parts are dropped; links are https only. */
export function readToolOutput(kind: PluginTool["output"], value: unknown): ToolOutput {
  const record = asRecord(value);
  if (kind === "text") return { kind: "text", text: clip(record.text) };
  if (kind === "table") {
    const columns = asArray(record.columns).slice(0, 30).map((column) => clip(column, 200));
    const rows = asArray(record.rows)
      .slice(0, MAX_LIST)
      .map((row) => asArray(row).slice(0, columns.length).map((cell) => (typeof cell === "number" ? String(cell) : clip(cell, 2000))));
    return { kind: "table", columns, rows };
  }
  const results = asArray(record.results)
    .slice(0, MAX_LIST)
    .flatMap((entry): ToolResult[] => {
      const result = asRecord(entry);
      if (typeof result.title !== "string") return [];
      const score = typeof result.score === "number" && Number.isFinite(result.score) ? Math.min(1, Math.max(0, result.score)) : null;
      const link = typeof result.link === "string" && /^https:\/\/[^\s]+$/.test(result.link) ? result.link : null;
      const badges = asArray(result.badges).flatMap((badge): ToolBadge[] => {
        const fields = asRecord(badge);
        return typeof fields.text === "string" ? [{ text: fields.text.slice(0, 60), tone: fields.tone === "warning" ? "warning" : "info" }] : [];
      });
      const tags = asArray(result.tags).filter((tag): tag is string => typeof tag === "string").map((tag) => tag.slice(0, 60)).slice(0, 12);
      return [{ title: result.title.slice(0, 300), subtitle: clip(result.subtitle, 300), body: clip(result.body, 4000), score, tags, badges: badges.slice(0, 6), link }];
    });
  return { kind: "results", summary: clip(record.summary, 2000), results };
}


/** The texts of a "transform" reply. It must have one string for each input text. */
export function readTexts(value: unknown, count: number): string[] {
  const texts = asRecord(value).texts;
  if (!Array.isArray(texts) || texts.length !== count || !texts.every((text) => typeof text === "string")) {
    throw new Error(`The plugin gave a bad reply: it must give ${count} texts.`);
  }
  return texts as string[];
}

export function readProgress(value: unknown): PluginProgress | null {
  const record = asRecord(value);
  if (typeof record.done !== "number" || typeof record.total !== "number") return null;
  const partial = asRecord(record.partial);
  const validPartial = typeof partial.index === "number" && Number.isInteger(partial.index) && typeof partial.text === "string";
  return {
    done: record.done,
    total: record.total,
    label: asString(record.label, ""),
    partial: validPartial ? { index: partial.index as number, text: partial.text as string } : null,
  };
}

/** A sentence to read aloud. `start` and `end` are string indexes (UTF-16) in the text. `speech` is the text to say. */
/**
 * A sentence to read: its range in the text, and its words. `parts`: the words in parts, when a part is a formula
 * (the voice says formulas slower). The parts joined are `speech`.
 */
export type Sentence = { start: number; end: number; speech: string; parts?: SpeechPart[] };
export type SpeechPart = { text: string; formula: boolean };

/** The sentences of a "sentences" reply. Bad or overlapping ranges are dropped. */
export function readSentences(value: unknown, textLength: number): Sentence[] {
  const sentences: Sentence[] = [];
  let last = 0;
  for (const entry of asArrayUnlimited(asRecord(value).sentences)) {
    const fields = asRecord(entry);
    const { start, end, speech } = fields;
    if (typeof start !== "number" || typeof end !== "number" || typeof speech !== "string") continue;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < last || end <= start || end > textLength || speech.trim() === "") continue;
    sentences.push({ start, end, speech });
    last = end;
  }
  return sentences;
}

/** Audio of one "speak" reply. */
export type Clip = { audio: string; mime: string };

export function readClip(value: unknown): Clip {
  const record = asRecord(value);
  if (typeof record.audio !== "string" || record.audio === "" || typeof record.mime !== "string" || !record.mime.startsWith("audio/")) {
    throw new Error("The plugin gave a bad reply: it must give audio.");
  }
  return { audio: record.audio, mime: record.mime };
}

/** True if a value is valid for an option: one of the choices, or text that matches the pattern. */
export function isValidOption(option: PluginOption, value: string | undefined): value is string {
  if (value === undefined) return false;
  if (option.kind === "choice") return option.choices.some((choice) => choice.value === value);
  return option.pattern === null || new RegExp(option.pattern, "iu").test(value);
}

function compiles(pattern: string): boolean {
  try {
    new RegExp(pattern, "iu");
    return true;
  } catch {
    return false;
  }
}

/** Starting values for the options of a plugin. */
export function defaultOptions(details: PluginDetails): Record<string, string> {
  return Object.fromEntries(details.options.map((option) => [option.key, option.default]));
}

export async function transformTexts(host: PluginHost, plugin: string, texts: string[], options: Record<string, string>): Promise<string[]> {
  if (texts.length === 0) return [];
  const reply = await host.call(plugin, "transform", { texts, options });
  return readTexts(reply, texts.length);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value.slice(0, MAX_LIST) : [];
}

function asArrayUnlimited(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}
