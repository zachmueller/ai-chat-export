// Kiro CLI v2 engine sessions (docs/transcript-formats.md "Kiro CLI v2").
//
// Layout: `~/.kiro/sessions/cli/<uuid>.json` (metadata) beside `<uuid>.jsonl` (event log, one
// `{version, kind, data}` per line). The format is private: unknown kinds and items are ignored
// (and counted in `unknownTypes`), malformed lines are skipped.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, Conversation, Format, SessionSummary, ToolUse, Turn } from '../model.js';
import {
  collapseWhitespace,
  DISPLAY_TITLE_LIMIT,
  image,
  nonEmpty,
  parseTimestamp,
  prettyJson,
  text,
  thinking,
  toolResult,
  toolUse,
  truncate,
} from '../model.js';
import type { SourceOptions, TranscriptSource } from './base.js';
import { home, iterJsonl, readJson, statOrUndefined } from './base.js';
import type { JsonObject } from './json.js';
import { asArray, asObject, field, isObject } from './json.js';
import {
  b64decode,
  countUnknown,
  resolveAgainst,
  truthy,
  typeName,
  withoutUndefined,
} from './common.js';

const FORMAT: Format = 'kiro-cli-v2';

// `write` commands seen: insert, strReplace. The others are accepted in case they turn up.
const WRITE_COMMANDS = new Set([
  'create',
  'insert',
  'strReplace',
  'str_replace',
  'append',
  'overwrite',
]);
const EXIT_STATUS = /(-?\d+)/;

export class KiroCliV2Source implements TranscriptSource {
  readonly store: string;
  readonly format = FORMAT;
  readonly displayName = 'Kiro CLI (v2)';
  readonly root: string;
  /** Kinds and item kinds `load` didn't recognize, for the real-data smoke test. */
  readonly unknownTypes = new Map<string, number>();

  constructor(options: SourceOptions = {}) {
    this.store = options.store ?? FORMAT;
    this.root = options.root ?? `${home()}/.kiro/sessions/cli`;
  }

  available(): boolean {
    return statOrUndefined(this.root)?.isDirectory() ?? false;
  }

  // -- index -----------------------------------------------------------------------------------

  listSessions(): SessionSummary[] {
    if (!this.available()) return [];
    let names: string[];
    try {
      names = readdirSync(this.root).sort();
    } catch {
      return [];
    }
    const sessions: SessionSummary[] = [];
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const summary = this.summarize(join(this.root, name));
      if (summary !== undefined) sessions.push(summary);
    }
    const key = (s: SessionSummary): number => s.updatedAt?.getTime() ?? 0;
    return sessions.sort((a, b) => key(b) - key(a));
  }

  private summarize(log: string): SessionSummary | undefined {
    const metaPath = metaPathOf(log);
    const meta = asObject(readJson(metaPath)) ?? {};
    const stat = statOrUndefined(log);
    if (stat === undefined) return undefined;
    const size = Number(stat.size) + Number(statOrUndefined(metaPath)?.size ?? 0);
    const mtime = new Date(Number(stat.mtimeMs));
    const cwd = nonEmpty(meta.cwd);
    return withoutUndefined<SessionSummary>({
      store: this.store,
      format: FORMAT,
      sessionId: nonEmpty(meta.session_id) ?? stemOf(log),
      path: log,
      // Kiro's title is the first prompt, not a summary, so the summary has no title.
      firstPrompt: nonEmpty(meta.title) ?? firstPrompt(log),
      cwd,
      startedAt: parseTimestamp(meta.created_at) ?? mtime,
      updatedAt: parseTimestamp(meta.updated_at) ?? mtime,
      sizeBytes: size,
      paths: cwd ? [cwd] : [],
    });
  }

  // -- full parse ------------------------------------------------------------------------------

  load(summary: SessionSummary): Conversation {
    const log = summary.path;
    const meta = asObject(readJson(metaPathOf(log))) ?? {};
    const cwd = nonEmpty(meta.cwd) ?? summary.cwd;
    const model = modelId(meta);

    const turns: Turn[] = [];
    const uses = new Map<string, ToolUse>();
    let promptTime: Date | undefined;
    let firstPromptText: string | undefined;

    let index = 0;
    for (const record of iterJsonl(log)) {
      const i = index++;
      const kind = record.kind;
      const data = asObject(record.data) ?? {};
      const items = (asArray(data.content) ?? []).filter(isObject);
      const turnId = nonEmpty(data.message_id) ?? `${i}`;

      if (kind === 'Prompt') {
        promptTime = parseTimestamp(field(data.meta, 'timestamp')) ?? promptTime;
        const blocks = this.promptBlocks(items);
        if (blocks.length > 0) {
          turns.push(
            withoutUndefined<Turn>({ id: turnId, role: 'user', timestamp: promptTime, blocks }),
          );
          if (firstPromptText === undefined) {
            firstPromptText = blocks.find((b) => b.kind === 'text')?.text;
          }
        }
      } else if (kind === 'AssistantMessage') {
        const blocks = this.assistantBlocks(items, uses, cwd);
        if (blocks.length > 0) {
          turns.push(
            withoutUndefined<Turn>({
              id: turnId,
              role: 'assistant',
              timestamp: promptTime,
              model,
              blocks,
            }),
          );
        }
      } else if (kind === 'ToolResults') {
        for (const item of items) {
          if (item.kind !== 'toolResult') {
            countUnknown(this.unknownTypes, `item:${typeName(item.kind)}`);
            continue;
          }
          this.attachResult(asObject(item.data) ?? {}, uses);
        }
      } else {
        countUnknown(this.unknownTypes, `kind:${typeName(kind)}`);
      }
    }

    // A write that failed (denied or errored) didn't write anything.
    for (const use of uses.values()) {
      if (use.result?.isError) use.filesWritten = [];
    }

    const titleSource = firstPromptText || summary.firstPrompt || nonEmpty(meta.title);
    const title = titleSource
      ? truncate(collapseWhitespace(titleSource), DISPLAY_TITLE_LIMIT)
      : 'Untitled session';
    return withoutUndefined<Conversation>({
      store: this.store,
      format: FORMAT,
      sessionId: summary.sessionId,
      title,
      cwd,
      startedAt: parseTimestamp(meta.created_at) ?? summary.startedAt,
      updatedAt: parseTimestamp(meta.updated_at) ?? summary.updatedAt,
      models: model ? [model] : [],
      turns,
      paths: cwd ? [cwd] : [],
    });
  }

  private promptBlocks(items: JsonObject[]): Block[] {
    const blocks: Block[] = [];
    for (const item of items) {
      const kind = item.kind;
      if (kind === 'text') {
        const value = item.data;
        if (typeof value === 'string' && value.trim()) blocks.push(text(value));
      } else if (kind === 'image') {
        blocks.push(imageBlock(item.data));
      } else {
        countUnknown(this.unknownTypes, `item:${typeName(kind)}`);
      }
    }
    return blocks;
  }

  private assistantBlocks(
    items: JsonObject[],
    uses: Map<string, ToolUse>,
    cwd: string | undefined,
  ): Block[] {
    const blocks: Block[] = [];
    for (const item of items) {
      const kind = item.kind;
      const data = item.data;
      if (kind === 'thinking') {
        // The content is only `redactedContent` bytes; the text is empty.
        const value = field(data, 'text');
        blocks.push(thinking(typeof value === 'string' ? value : ''));
      } else if (kind === 'text') {
        if (typeof data === 'string' && data.trim()) blocks.push(text(data));
      } else if (kind === 'toolUse' && isObject(data)) {
        const toolId = nonEmpty(data.toolUseId);
        if (toolId === undefined) continue;
        const name = nonEmpty(data.name) ?? 'tool';
        const input = data.input;
        const use = toolUse(toolId, name, input);
        const purpose = nonEmpty(field(input, '__tool_use_purpose'));
        if (purpose !== undefined) use.title = purpose;
        use.filesWritten = filesWritten(name, input, cwd);
        uses.set(toolId, use);
        blocks.push(use);
      } else {
        countUnknown(this.unknownTypes, `item:${typeName(kind)}`);
      }
    }
    return blocks;
  }

  private attachResult(data: JsonObject, uses: Map<string, ToolUse>): void {
    const use = uses.get(nonEmpty(data.toolUseId) ?? '');
    // A result whose call isn't here; v2 never wrote one in the samples.
    if (use === undefined || use.result !== undefined) return;
    const content: Block[] = [];
    let isError = data.status === 'error';
    for (const item of asArray(data.content) ?? []) {
      if (!isObject(item)) continue;
      const kind = item.kind;
      const value = item.data;
      if (kind === 'text') {
        if (typeof value === 'string' && value.trim()) content.push(text(value));
      } else if (kind === 'json') {
        const [itemText, failed] = jsonText(value);
        isError ||= failed;
        if (itemText.trim()) content.push(text(itemText));
      } else if (kind === 'image') {
        content.push(imageBlock(value));
      } else {
        countUnknown(this.unknownTypes, `item:${typeName(kind)}`);
      }
    }
    use.result = toolResult(use.id, content, isError);
  }
}

// ---------------------------------------------------------------------------------------------

/** `<uuid>.jsonl` → `<uuid>.json` (Python's `with_suffix`). */
function metaPathOf(log: string): string {
  return log.replace(/\.jsonl$/, '.json');
}

function stemOf(log: string): string {
  const name = log.slice(log.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function modelId(meta: JsonObject): string | undefined {
  const info = field(field(meta.session_state, 'rts_model_state'), 'model_info');
  if (isObject(info)) return nonEmpty(info.model_id) ?? nonEmpty(info.model_name);
  return nonEmpty(info);
}

function filesWritten(name: string, input: unknown, cwd: string | undefined): string[] {
  if (name !== 'write' || !isObject(input)) return [];
  const file = nonEmpty(input.path);
  const command = input.command;
  const known = typeof command === 'string' && WRITE_COMMANDS.has(command);
  if (file === undefined || (command !== undefined && command !== null && !known)) return [];
  return [resolveAgainst(file, cwd)];
}

/**
 * A `json` result item as text, and whether it reports a failed command.
 *
 * Shell results (`exit_status`, `stdout`, `stderr`) keep stdout verbatim, since it carries
 * `git commit` output (authorship evidence), then stderr, then a non-zero exit status.
 */
function jsonText(value: unknown): [string, boolean] {
  if (isObject(value) && ['exit_status', 'stdout', 'stderr'].some((k) => Object.hasOwn(value, k))) {
    const code = exitCode(value.exit_status);
    const parts: string[] = [];
    for (const key of ['stdout', 'stderr']) {
      const part = value[key];
      if (typeof part === 'string' && part) parts.push(part.replace(/\n+$/, ''));
    }
    const failed = code !== undefined && code !== 0;
    if (failed) parts.push(`Exit status: ${code}`);
    return [parts.join('\n'), failed];
  }
  return [prettyJson(value ?? null), false];
}

function exitCode(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isInteger(value) ? value : undefined;
  if (typeof value === 'string') {
    const match = EXIT_STATUS.exec(value);
    return match?.[1] !== undefined ? Number.parseInt(match[1], 10) : undefined;
  }
  return undefined;
}

/** Image items weren't seen in v2 samples; accept the likely shapes, else a placeholder. */
function imageBlock(data: unknown): Block {
  if (isObject(data)) {
    let media = nonEmpty(data.mimeType) ?? nonEmpty(data.media_type);
    const fmt = nonEmpty(data.format);
    if (media === undefined && fmt) media = `image/${fmt.toLowerCase().replaceAll('jpg', 'jpeg')}`;
    let raw = truthy(data.data) ? data.data : data.bytes;
    const source = data.source;
    if ((raw === undefined || raw === null) && isObject(source)) {
      raw = truthy(source.bytes) ? source.bytes : source.data;
    }
    let payload: Uint8Array | undefined;
    if (typeof raw === 'string') {
      payload = b64decode(raw);
    } else if (
      Array.isArray(raw) &&
      raw.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b < 256)
    ) {
      payload = Uint8Array.from(raw as number[]);
    }
    if (payload !== undefined && payload.length > 0) return image(media ?? 'image/png', payload);
  }
  return text('[Image not available]');
}

/** The first prompt's text, for sessions whose metadata is missing. */
function firstPrompt(log: string): string | undefined {
  for (const record of iterJsonl(log)) {
    if (record.kind !== 'Prompt') continue;
    for (const item of asArray(field(record.data, 'content')) ?? []) {
      const value = field(item, 'data');
      if (field(item, 'kind') === 'text' && nonEmpty(value)) return nonEmpty(value);
    }
  }
  return undefined;
}
