// The normalized, harness-agnostic model (docs/internals.md "Normalized model").
//
// Every source produces a `Conversation`. Scrubbing, rendering and search only know this model.
// Dates are `Date` objects (UTC instants). Fields are camelCase here; JSON that leaves the
// package is snake_case and is built by the front ends and export, not by this module.

export type Format = 'claude-code' | 'kiro-v3' | 'kiro-cli-v2';

export const FORMATS: readonly Format[] = ['claude-code', 'kiro-v3', 'kiro-cli-v2'];

/** Display names per format, for headers and messages. */
export const FORMAT_NAMES: Record<Format, string> = {
  'claude-code': 'Claude Code',
  'kiro-v3': 'Kiro',
  'kiro-cli-v2': 'Kiro CLI (v2)',
};

export type Role = 'user' | 'assistant' | 'system';

export type NoticeKind =
  | 'apiError' // a request failed and the harness gave up
  | 'apiRetry' // a request failed and was retried
  | 'interrupted' // the turn was stopped (user interrupt, or Kiro cancellation)
  | 'taskEvent' // a task notification that belongs to no tool call
  | 'commandOutput' // local slash command output with no command before it
  | 'approval'; // a turn-level approval tied to no single call ("Changes accepted")

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Markdown in user and assistant turns. Plain text inside tool results. */
export interface Text {
  kind: 'text';
  text: string;
}

/** Thinking text, often empty when the harness didn't record it. */
export interface Thinking {
  kind: 'thinking';
  text: string;
  durationMs?: number;
}

export interface Image {
  kind: 'image';
  mediaType: string;
  data: Uint8Array;
}

/** Tool output the harness saved outside the transcript; the model saw only a preview. */
export interface SavedOutput {
  size?: string;
  isComplete: boolean;
}

export interface TaskCompletion {
  taskId?: string;
  status?: string;
  summary?: string;
  result?: string;
  timestamp?: Date;
}

export interface Subagent {
  agentId: string;
  agentType?: string;
  description?: string;
  conversation: Conversation;
}

export interface ToolResult {
  kind: 'toolResult';
  toolUseId: string;
  /** Text and Image blocks. */
  content: Block[];
  isError: boolean;
  subagent?: Subagent;
  completions: TaskCompletion[];
  savedOutput?: SavedOutput;
}

export interface ToolUse {
  kind: 'toolUse';
  id: string;
  name: string;
  /** Decoded JSON input. */
  input: unknown;
  /** Attached by the parser, so the renderer never pairs calls and results. */
  result?: ToolResult;
  /**
   * Paths (as the harness recorded them, usually absolute) of files this call wrote. Filled by
   * each source from the tool names it knows edit files. Shell commands are not parsed.
   */
  filesWritten: string[];
  /** How a permission prompt for this call was answered ("accept", "reject", ...), if any. */
  approval?: string;
  /** Short human label the harness gave the call ("Run Command"), used for unknown tools. */
  title?: string;
}

export interface SlashCommand {
  kind: 'slashCommand';
  name: string;
  args: string;
  output?: string;
}

export interface Compaction {
  kind: 'compaction';
  summary?: string;
  trigger?: string;
}

export interface Notice {
  kind: 'notice';
  notice: NoticeKind;
  text: string;
}

/** Context the harness attached to a prompt: IDE file or selection, Kiro steering files. */
export interface Context {
  kind: 'context';
  title: string;
  detail?: string;
}

export type Block =
  Text | Thinking | Image | ToolUse | ToolResult | SlashCommand | Compaction | Notice | Context;

export interface Turn {
  id: string;
  role: Role;
  timestamp?: Date;
  model?: string;
  blocks: Block[];
}

export interface Conversation {
  /** Store name ("claude-code", or a configured name such as "claude-work"). */
  store: string;
  format: Format;
  sessionId: string;
  title: string;
  cwd?: string;
  gitBranch?: string;
  startedAt?: Date;
  updatedAt?: Date;
  models: string[];
  totalCostUsd?: number;
  turns: Turn[];
  /** Every workspace path the harness recorded (Kiro can have several). `cwd` is the first. */
  paths: string[];
}

/** Cheap per-session metadata, built without a full parse. */
export interface SessionSummary {
  store: string;
  format: Format;
  sessionId: string;
  /** Main file or folder in the store. */
  path: string;
  title?: string;
  firstPrompt?: string;
  cwd?: string;
  gitBranch?: string;
  startedAt?: Date;
  updatedAt?: Date;
  sizeBytes: number;
  /** Every workspace path; `cwd` included. */
  paths: string[];
}

// ---------------------------------------------------------------------------------------------
// Constructors. Sources use these so optional fields stay absent rather than `undefined`.

export const text = (value: string): Text => ({ kind: 'text', text: value });

export function thinking(value = '', durationMs?: number): Thinking {
  return durationMs === undefined
    ? { kind: 'thinking', text: value }
    : { kind: 'thinking', text: value, durationMs };
}

export const image = (mediaType: string, data: Uint8Array): Image => ({
  kind: 'image',
  mediaType,
  data,
});

export function toolUse(id: string, name: string, input: unknown = null): ToolUse {
  return { kind: 'toolUse', id, name, input, filesWritten: [] };
}

export function toolResult(toolUseId: string, content: Block[] = [], isError = false): ToolResult {
  return { kind: 'toolResult', toolUseId, content, isError, completions: [] };
}

export function slashCommand(name: string, args = '', output?: string): SlashCommand {
  return output === undefined
    ? { kind: 'slashCommand', name, args }
    : { kind: 'slashCommand', name, args, output };
}

export function compaction(summary?: string, trigger?: string): Compaction {
  const c: Compaction = { kind: 'compaction' };
  if (summary !== undefined) c.summary = summary;
  if (trigger !== undefined) c.trigger = trigger;
  return c;
}

export const notice = (kind: NoticeKind, value: string): Notice => ({
  kind: 'notice',
  notice: kind,
  text: value,
});

export function context(title: string, detail?: string): Context {
  return detail === undefined ? { kind: 'context', title } : { kind: 'context', title, detail };
}

// ---------------------------------------------------------------------------------------------
// Helpers shared by sources, renderer and search

export const DISPLAY_TITLE_LIMIT = 100;

export function shortId(sessionId: string): string {
  return removePrefix(sessionId, 'sess_').slice(0, 8);
}

/** Short reference used by the CLI and MCP tools: `<store>:<first 8 of id>`. */
export function refOf(summary: Pick<SessionSummary, 'store' | 'sessionId'>): string {
  return `${summary.store}:${shortId(summary.sessionId)}`;
}

export function displayTitle(summary: Pick<SessionSummary, 'title' | 'firstPrompt'>): string {
  if (summary.title) return summary.title;
  if (summary.firstPrompt) {
    return truncate(collapseWhitespace(summary.firstPrompt), DISPLAY_TITLE_LIMIT);
  }
  return 'Untitled session';
}

/** Every recorded path, `cwd` first when it isn't already in `paths`. */
export function allPaths(summary: Pick<SessionSummary, 'cwd' | 'paths'>): string[] {
  const out = [...summary.paths];
  if (summary.cwd && !out.includes(summary.cwd)) out.unshift(summary.cwd);
  return out;
}

export function removePrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/** Python's `" ".join(text.split())`: trim, and collapse every whitespace run to one space. */
export function collapseWhitespace(value: string): string {
  return value.split(/\s+/u).filter(Boolean).join(' ');
}

/** At most `limit` characters (code points), ending in "…" when cut. */
export function truncate(value: string, limit: number): string {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  return `${chars
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

/** A trimmed, non-empty string, or undefined. Non-strings give undefined. */
export function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

const ISO_OFFSET = /(?:[zZ]|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * ISO 8601 strings (with or without fractional seconds or `Z`; no offset means UTC), or Unix
 * seconds or milliseconds (values over 1e11 are milliseconds). Anything else gives undefined.
 */
export function parseTimestamp(value: unknown): Date | undefined {
  if (typeof value === 'boolean') return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    const ms = value > 1e11 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  if (typeof value !== 'string') return undefined;
  let t = value.trim();
  if (t === '') return undefined;
  // Date-only strings are UTC in JavaScript already; date-times without an offset are local, so
  // pin them to UTC to match the harnesses (and the Python engine).
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(t) && !ISO_OFFSET.test(t)) t += 'Z';
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return undefined;
  const date = new Date(t.replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** `YYYY-MM-DDTHH:MM:SSZ` in UTC, without fractional seconds. */
export function iso(date: Date | undefined): string | undefined {
  if (date === undefined) return undefined;
  return `${date.toISOString().slice(0, 19)}Z`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Pretty JSON with sorted keys and two-space indent, or `String(value)` if it can't serialize. */
export function prettyJson(value: unknown): string {
  try {
    const out = JSON.stringify(sortKeys(value), null, 2);
    return out === undefined ? String(value) : out;
  } catch {
    return String(value);
  }
}

// ---------------------------------------------------------------------------------------------
// Walking

/** The tool result inside a block: a call's attached result, or a standalone result. */
export function resultOf(block: Block): ToolResult | undefined {
  if (block.kind === 'toolUse') return block.result;
  if (block.kind === 'toolResult') return block;
  return undefined;
}

/** Every block, depth first: tool results and (by default) subagent conversations included. */
export function* iterBlocks(
  turns: readonly Turn[],
  options: { intoSubagents?: boolean } = {},
): Generator<Block> {
  const intoSubagents = options.intoSubagents ?? true;
  for (const turn of turns) {
    for (const block of turn.blocks) yield* iterBlock(block, intoSubagents);
  }
}

function* iterBlock(block: Block, intoSubagents: boolean): Generator<Block> {
  yield block;
  const result = resultOf(block);
  if (result === undefined) return;
  // A standalone result was already yielded as `block`; walk its content either way.
  for (const inner of result.content) yield* iterBlock(inner, intoSubagents);
  if (intoSubagents && result.subagent !== undefined) {
    yield* iterBlocks(result.subagent.conversation.turns, { intoSubagents: true });
  }
}

export function* iterToolUses(
  conversation: Conversation,
  options: { intoSubagents?: boolean } = {},
): Generator<ToolUse> {
  for (const block of iterBlocks(conversation.turns, options)) {
    if (block.kind === 'toolUse') yield block;
  }
}

/** Paths written by any tool call, subagents included, in order of first write. */
export function filesWritten(conversation: Conversation): string[] {
  const seen = new Set<string>();
  for (const use of iterToolUses(conversation)) {
    for (const path of use.filesWritten) seen.add(path);
  }
  return [...seen];
}

/** The text of a result plus its completions' summaries and results, newline-joined. */
export function resultText(result: ToolResult | undefined): string {
  if (result === undefined) return '';
  const parts: string[] = [];
  for (const block of result.content) if (block.kind === 'text') parts.push(block.text);
  for (const c of result.completions) {
    if (c.summary) parts.push(c.summary);
    if (c.result) parts.push(c.result);
  }
  return parts.join('\n');
}

/** A user turn with something the human sent (not only orphaned tool results). */
export function isHumanTurn(turn: Turn): boolean {
  return turn.role === 'user' && turn.blocks.some((b) => b.kind !== 'toolResult');
}

export function userTurnCount(conversation: Conversation): number {
  return conversation.turns.filter(isHumanTurn).length;
}

/**
 * The prompts, numbered: each human turn with `n` from 1. This is the one numbering, shared by
 * the HTML's `prompt-<n>` anchors, `get_session_outline`, and the manifest's outline (docs/bundles.md
 * "Prompt anchors"). A turn with no text keeps its number.
 */
export function numberedPrompts(turns: readonly Turn[]): { n: number; turn: Turn }[] {
  const out: { n: number; turn: Turn }[] = [];
  for (const turn of turns) if (isHumanTurn(turn)) out.push({ n: out.length + 1, turn });
  return out;
}

/** A prompt as one line: text joined, a slash command as name and arguments, an image as `[Image]`. */
export function promptText(turn: Turn): string {
  const parts: string[] = [];
  for (const b of turn.blocks) {
    if (b.kind === 'text') parts.push(b.text);
    else if (b.kind === 'slashCommand') parts.push(`${b.name} ${b.args}`.trim());
    else if (b.kind === 'image') parts.push('[Image]');
  }
  return collapseWhitespace(parts.join(' '));
}

export const OUTLINE_PROMPT_CHARS = 200;

export interface PromptOutline {
  prompts: { n: number; text: string }[];
  /** Prompts with text left out by the limit. */
  omitted: number;
}

/**
 * The first `limit` prompts that have text, each cut to `OUTLINE_PROMPT_CHARS`. A turn with no
 * text is left out but keeps its number, so `n` can skip. `clean` (a scrubber) runs before the
 * cut, so a credential across it is still caught.
 */
export function promptOutline(
  conversation: Conversation,
  options: { limit: number; clean?: (s: string) => string },
): PromptOutline {
  const clean = options.clean ?? ((s: string) => s);
  const prompts: { n: number; text: string }[] = [];
  let omitted = 0;
  for (const { n, turn } of numberedPrompts(conversation.turns)) {
    const line = promptText(turn);
    if (!line) continue;
    if (prompts.length >= options.limit) omitted += 1;
    else prompts.push({ n, text: truncate(clean(line), OUTLINE_PROMPT_CHARS) });
  }
  return { prompts, omitted };
}

export function imageCount(conversation: Conversation): number {
  let n = 0;
  for (const block of iterBlocks(conversation.turns)) if (block.kind === 'image') n += 1;
  return n;
}
