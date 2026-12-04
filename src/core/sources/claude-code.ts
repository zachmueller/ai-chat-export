// Claude Code transcripts under `~/.claude/projects`.
//
// Implements docs/transcript-formats.md "Claude Code" (format notes and parsing rules 1–9) and
// docs/internals.md "Session indexing". Rule numbers in comments refer to the first.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type {
  Block,
  Compaction,
  Conversation,
  Format,
  Role,
  SavedOutput,
  SessionSummary,
  Subagent,
  TaskCompletion,
  ToolResult,
  ToolUse,
  Turn,
} from '../model.js';
import {
  DISPLAY_TITLE_LIMIT,
  collapseWhitespace,
  compaction,
  image,
  nonEmpty,
  notice,
  parseTimestamp,
  slashCommand,
  text as textBlock,
  thinking,
  toolResult,
  toolUse,
  truncate,
} from '../model.js';
import type { SourceOptions, TranscriptSource } from './base.js';
import { askFrom, humanDenial, planFrom } from './claude-decisions.js';
import { b64decode, isSafeId } from './common.js';
import { LoadedFile, cacheHome, home, iterJsonl, readJson, statOrUndefined } from './base.js';
import * as markup from './claude-markup.js';
import type { JsonObject } from './json.js';
import { asArray, asNumber, asObject, asString, field, isObject } from './json.js';

export const DEFAULT_STORE = 'claude-code';
const FORMAT: Format = 'claude-code';
export const MAX_SUBAGENT_DEPTH = 3;
export const FIRST_PROMPT_LIMIT = 1000;
const EDIT_TOOLS: Record<string, string> = {
  Edit: 'file_path',
  MultiEdit: 'file_path',
  Write: 'file_path',
  NotebookEdit: 'notebook_path',
};

const INTERRUPTED_FOR_TOOL_USE = '[Request interrupted by user for tool use]';

// `api-request*` records are a large share of the bytes and never part of the conversation.
const skipApiRequest = (head: string): boolean => head.includes('"type":"api-request');

/** A record's content blocks. `message.content` can be a string or a list. */
export function contentBlocks(record: JsonObject): JsonObject[] {
  const content = asObject(record.message)?.content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return (asArray(content) ?? []).filter(isObject);
}

const isInt = (value: unknown): value is number => Number.isInteger(value);

function isFile(file: string): boolean {
  return statOrUndefined(file)?.isFile() ?? false;
}

function isDirectory(file: string): boolean {
  return statOrUndefined(file)?.isDirectory() ?? false;
}

function makeTurn(
  id: string,
  role: Role,
  timestamp: Date | undefined,
  blocks: Block[],
  model?: string,
): Turn {
  const turn: Turn = { id, role, blocks };
  if (timestamp !== undefined) turn.timestamp = timestamp;
  if (model !== undefined) turn.model = model;
  return turn;
}

/** `name.jsonl` → `name`, like Python's `Path.stem`. */
function stem(file: string): string {
  const name = basename(file);
  return name.slice(0, name.length - extname(name).length);
}

// ---------------------------------------------------------------------------------------------
// Records

/** The decoded records of one file plus the lookups the parsing rules need. */
export class RecordFile {
  readonly indexByUuid = new Map<string, number>();
  readonly assistantByMessage = new Map<string, number[]>();
  readonly toolResults = new Map<string, [number, JsonObject]>();
  customTitle: string | undefined;
  aiTitle: string | undefined;
  totalCostUsd: number | undefined;

  constructor(
    readonly records: JsonObject[],
    readonly anyThread: boolean,
  ) {
    records.forEach((record, i) => this.add(i, record));
  }

  static load(file: string, anyThread: boolean): RecordFile {
    return new RecordFile([...iterJsonl(file, { skip: skipApiRequest })], anyThread);
  }

  private add(i: number, record: JsonObject): void {
    const uuid = asString(record.uuid);
    if (uuid !== undefined && !this.indexByUuid.has(uuid)) this.indexByUuid.set(uuid, i); // first wins
    const kind = record.type;
    if (kind === 'custom-title') {
      this.customTitle = nonEmpty(record.customTitle) ?? this.customTitle;
    } else if (kind === 'ai-title') {
      this.aiTitle = nonEmpty(record.aiTitle) ?? this.aiTitle;
    } else if (kind === 'cost-state') {
      const cost = asNumber(record.totalCostUSD);
      if (cost !== undefined) this.totalCostUsd = cost;
    } else if (kind === 'assistant' && this.inThread(record)) {
      const mid = asString(asObject(record.message)?.id);
      if (mid !== undefined) {
        const list = this.assistantByMessage.get(mid);
        if (list) list.push(i);
        else this.assistantByMessage.set(mid, [i]);
      }
    } else if (kind === 'user' && this.inThread(record)) {
      for (const block of contentBlocks(record)) {
        if (block.type !== 'tool_result') continue;
        const tid = asString(block.tool_use_id);
        if (tid !== undefined && !this.toolResults.has(tid)) this.toolResults.set(tid, [i, block]);
      }
    }
  }

  inThread(record: JsonObject): boolean {
    return this.anyThread || record.isSidechain !== true;
  }

  /** Rule 2: the conversation as it ended, crossing compactions (rule 3). */
  pathToLeaf(): number[] {
    let leaf: number | undefined;
    for (let i = this.records.length - 1; i >= 0; i -= 1) {
      const r = this.records[i];
      if (
        r !== undefined &&
        (r.type === 'user' || r.type === 'assistant') &&
        typeof r.uuid === 'string' &&
        this.inThread(r)
      ) {
        leaf = i;
        break;
      }
    }
    const path: number[] = [];
    const visited = new Set<string>();
    let current = leaf;
    while (current !== undefined) {
      const record = this.records[current];
      if (record === undefined) break;
      const uuid = asString(record.uuid);
      if (uuid !== undefined) {
        if (visited.has(uuid)) break; // a cycle ends the walk
        visited.add(uuid);
      }
      path.push(current);
      let parent = record.parentUuid;
      if ((parent === undefined || parent === null) && record.subtype === 'compact_boundary') {
        parent = record.logicalParentUuid;
      }
      current = typeof parent === 'string' ? this.indexByUuid.get(parent) : undefined;
    }
    return path.reverse();
  }

  /** Rule 4: every record of one API message, repeats of a block index dropped, in order. */
  messageRecords(messageId: string): JsonObject[] {
    const seen = new Set<number>();
    const parts: [number | undefined, JsonObject][] = [];
    for (const i of this.assistantByMessage.get(messageId) ?? []) {
      const record = this.records[i];
      if (record === undefined) continue;
      const bi = isInt(record.apiBlockIndex) ? record.apiBlockIndex : undefined;
      if (bi !== undefined) {
        if (seen.has(bi)) continue;
        seen.add(bi);
      }
      parts.push([bi, record]);
    }
    // Without an index on every part there's nothing to sort by; keep file order.
    if (parts.some(([bi]) => bi === undefined)) return parts.map(([, r]) => r);
    return parts.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)).map(([, r]) => r);
  }
}

// ---------------------------------------------------------------------------------------------
// Parser

export interface ParserOptions {
  /** Store name for the conversations it produces. */
  store?: string;
  /** Subagent nesting depth of this parser. */
  depth?: number;
  /** Agent ids of the subagents this parser is nested inside. */
  ancestors?: ReadonlySet<string>;
}

export class TranscriptParser {
  readonly store: string;
  readonly depth: number;
  readonly ancestors: ReadonlySet<string>;

  /** `sessionDir` is the `<sessionId>/` folder next to the transcript, when it exists. */
  constructor(
    readonly sessionDir?: string,
    options: ParserOptions = {},
  ) {
    this.store = options.store ?? DEFAULT_STORE;
    this.depth = options.depth ?? 0;
    this.ancestors = options.ancestors ?? new Set();
  }

  get subagentDir(): string | undefined {
    return this.sessionDir !== undefined ? join(this.sessionDir, 'subagents') : undefined;
  }

  /** Only the last path component is used, so a path can't point outside tool-results/. */
  toolResultsFile(saved: string): string | undefined {
    const trimmed = saved.replace(/\/+$/, '');
    const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
    if (this.sessionDir === undefined || name === '' || name === '.' || name === '..') {
      return undefined;
    }
    const candidate = join(this.sessionDir, 'tool-results', name);
    return isFile(candidate) ? candidate : undefined;
  }

  parseFile(file: string, sessionId: string, anyThread = false): Conversation {
    return this.parse(RecordFile.load(file, anyThread), sessionId);
  }

  parse(file: RecordFile, sessionId: string): Conversation {
    const builder = new TurnBuilder(file, this);
    builder.build();
    return builder.conversation(sessionId);
  }
}

class TurnBuilder {
  private readonly turns: Turn[] = [];
  private readonly emittedMessages = new Set<string>();
  private readonly paired = new Set<string>();
  private readonly toolLocations = new Map<string, ToolUse>();
  private openCompaction: Compaction | undefined;
  private readonly models: string[] = [];
  private firstPrompt: string | undefined;
  private cwd: string | undefined;
  private gitBranch: string | undefined;
  private startedAt: Date | undefined;
  private updatedAt: Date | undefined;
  private readonly agentIdsByTool: Map<string, string>;
  private fallback = 0;
  /** The last assistant message had a call the human denied, and the export shows it. */
  private denialShown = false;

  constructor(
    private readonly file: RecordFile,
    private readonly parser: TranscriptParser,
  ) {
    this.agentIdsByTool = agentIdsByToolUse(parser.subagentDir);
  }

  private id(record: JsonObject): string {
    const uuid = asString(record.uuid);
    if (uuid !== undefined) return uuid;
    this.fallback += 1;
    return `record-${this.fallback}`;
  }

  build(): void {
    for (const i of this.file.pathToLeaf()) {
      const record = this.file.records[i];
      if (record === undefined) continue;
      this.noteMetadata(record);
      switch (record.type) {
        case 'assistant':
          this.addAssistant(record);
          break;
        case 'user':
          this.addUser(record);
          break;
        case 'system':
          this.addSystem(record);
          break;
        case 'attachment':
          this.addAttachment(record);
          break;
      }
    }
  }

  conversation(sessionId: string): Conversation {
    const title =
      this.file.customTitle ||
      this.file.aiTitle ||
      (this.firstPrompt
        ? truncate(collapseWhitespace(this.firstPrompt), DISPLAY_TITLE_LIMIT)
        : undefined) ||
      'Untitled session';
    const c: Conversation = {
      store: this.parser.store,
      format: FORMAT,
      sessionId,
      title,
      models: this.models,
      turns: this.turns,
      paths: this.cwd ? [this.cwd] : [],
    };
    if (this.cwd !== undefined) c.cwd = this.cwd;
    if (this.gitBranch !== undefined) c.gitBranch = this.gitBranch;
    if (this.startedAt !== undefined) c.startedAt = this.startedAt;
    if (this.updatedAt !== undefined) c.updatedAt = this.updatedAt;
    if (this.file.totalCostUsd !== undefined) c.totalCostUsd = this.file.totalCostUsd;
    return c;
  }

  // Records -----------------------------------------------------------------------------------

  /** Rule 8: first `cwd` on the path, last `gitBranch`, first and last timestamps. */
  private noteMetadata(record: JsonObject): void {
    this.cwd ??= nonEmpty(record.cwd);
    const branch = nonEmpty(record.gitBranch);
    if (branch) this.gitBranch = branch;
    const ts = parseTimestamp(record.timestamp);
    if (ts) {
      this.startedAt ??= ts;
      this.updatedAt = ts;
    }
  }

  private addAssistant(record: JsonObject): void {
    const message = asObject(record.message) ?? {};
    let parts = [record];
    const mid = asString(message.id);
    if (mid !== undefined) {
      if (this.emittedMessages.has(mid)) return;
      this.emittedMessages.add(mid);
      const all = this.file.messageRecords(mid);
      if (all.length > 0) parts = all;
    }
    const tid = this.id(record);
    const ts = parseTimestamp(record.timestamp);
    this.denialShown = false;

    if (record.isApiErrorMessage === true) {
      const lines: string[] = [];
      for (const part of parts) {
        for (const b of contentBlocks(part)) if (typeof b.text === 'string') lines.push(b.text);
      }
      this.turns.push(makeTurn(tid, 'system', ts, [notice('apiError', lines.join('\n'))]));
      return;
    }

    const blocks: Block[] = [];
    for (const part of parts) {
      for (const block of contentBlocks(part)) {
        const kind = block.type;
        if (kind === 'text') {
          const value = nonEmpty(block.text);
          if (value) blocks.push(textBlock(value));
        } else if (kind === 'thinking') {
          const duration = asNumber(part.thinkingDurationMs);
          blocks.push(
            thinking(
              asString(block.thinking) ?? '',
              duration !== undefined ? Math.trunc(duration) : undefined,
            ),
          );
        } else if (kind === 'tool_use') {
          const useId = asString(block.id);
          if (useId === undefined) continue;
          const name = asString(block.name) ?? 'tool';
          const found = this.file.toolResults.get(useId);
          const resultRecord = found ? (this.file.records[found[0]] ?? {}) : undefined;
          // Rule 10: the human's answers and plan decisions get their own blocks.
          const decision =
            name === 'AskUserQuestion'
              ? askFrom(useId, block.input, found?.[1], resultRecord)
              : name === 'ExitPlanMode'
                ? planFrom(useId, block.input, found?.[1], resultRecord)
                : undefined;
          if (decision !== undefined) {
            this.paired.add(useId);
            if (decision.outcome === 'dismissed' || decision.outcome === 'rejected') {
              this.denialShown = true;
            }
            blocks.push(decision);
            continue;
          }
          const use = toolUse(useId, name, block.input ?? null);
          if (found) {
            const [, resultBlock] = found;
            use.result = this.toolResult(resultBlock, resultRecord ?? {});
            const denial = humanDenial(resultBlock, resultRecord ?? {});
            if (denial !== undefined) {
              use.approval = 'reject';
              if (denial.reason !== undefined) use.approvalReason = denial.reason;
              this.denialShown = true;
            }
          }
          use.filesWritten = filesWrittenBy(use);
          this.paired.add(useId);
          this.toolLocations.set(useId, use);
          blocks.push(use);
        }
      }
    }
    if (blocks.length === 0) return;
    let model = asString(message.model);
    if (model === '<synthetic>') model = undefined;
    if (model && !this.models.includes(model)) this.models.push(model);
    this.turns.push(makeTurn(tid, 'assistant', ts, blocks, model));
  }

  private addUser(record: JsonObject): void {
    if (record.isMeta === true) return;
    const tid = this.id(record);
    const ts = parseTimestamp(record.timestamp);
    if (record.isCompactSummary === true) {
      const texts: string[] = [];
      for (const b of contentBlocks(record)) {
        if (typeof b.text === 'string') texts.push(markup.stripInjectedSpans(b.text));
      }
      this.setCompactionSummary(texts.join('\n\n').trim(), tid, ts);
      return;
    }
    this.addUserContent(contentBlocks(record), record, tid, ts);
  }

  /** Rule 6d: a message typed while the assistant worked arrives as `queued_command`. */
  private addAttachment(record: JsonObject): void {
    const attachment = asObject(record.attachment);
    if (attachment === undefined || attachment.type !== 'queued_command') return;
    const prompt = attachment.prompt;
    let blocks: JsonObject[];
    if (typeof prompt === 'string') blocks = [{ type: 'text', text: prompt }];
    else blocks = (asArray(prompt) ?? []).filter(isObject);
    const ts = parseTimestamp(attachment.timestamp) ?? parseTimestamp(record.timestamp);
    this.addUserContent(blocks, record, this.id(record), ts);
  }

  private addUserContent(
    content: JsonObject[],
    record: JsonObject,
    tid: string,
    ts: Date | undefined,
  ): void {
    const userBlocks: Block[] = [];
    const notices: Block[] = [];
    for (const block of content) {
      const kind = block.type;
      if (kind === 'text') {
        const value = asString(block.text) ?? '';
        userBlocks.push(...markup.splitIdeContext(markup.stripInjectedSpans(value))[0]);
        this.addUserText(value, ts, userBlocks, notices);
      } else if (kind === 'image') {
        userBlocks.push(imageBlock(block));
      } else if (kind === 'tool_result') {
        const useId = asString(block.tool_use_id);
        if (useId === undefined || this.paired.has(useId)) continue;
        this.paired.add(useId);
        userBlocks.push(this.toolResult(block, record));
      }
    }
    if (userBlocks.length > 0) this.turns.push(makeTurn(tid, 'user', ts, userBlocks));
    if (notices.length > 0) this.turns.push(makeTurn(`${tid}-notices`, 'system', ts, notices));
  }

  private addUserText(
    value: string,
    ts: Date | undefined,
    userBlocks: Block[],
    notices: Block[],
  ): void {
    const c = markup.classify(value);
    switch (c.kind) {
      case 'prompt':
        if (c.text.startsWith('[Request interrupted by user')) {
          // Rule 10: after a denial the export already shows, this marker says nothing more.
          const afterDenial = this.denialShown && c.text === INTERRUPTED_FOR_TOOL_USE;
          if (!afterDenial) notices.push(notice('interrupted', c.text));
        } else {
          userBlocks.push(textBlock(c.text));
          this.firstPrompt ||= c.text;
        }
        break;
      case 'slash':
        userBlocks.push(slashCommand(c.name, c.args));
        break;
      case 'output':
        if (!this.attachCommandOutput(c.text, userBlocks)) {
          notices.push(notice('commandOutput', c.text));
        }
        break;
      case 'notification': {
        const n = markup.parseNotification(c.text);
        if (!this.attachNotification(n, ts)) notices.push(notice('taskEvent', markup.eventText(n)));
        break;
      }
      case 'empty':
        break;
    }
  }

  private addSystem(record: JsonObject): void {
    const tid = this.id(record);
    const ts = parseTimestamp(record.timestamp);
    if (record.subtype === 'compact_boundary') {
      const trigger = asString(asObject(record.compactMetadata)?.trigger);
      const marker = compaction(undefined, trigger);
      this.turns.push(makeTurn(tid, 'system', ts, [marker]));
      this.openCompaction = marker;
    } else if (record.subtype === 'api_error') {
      const message = nonEmpty(asObject(record.error)?.message) ?? 'Request failed';
      const attempt = record.retryAttempt;
      const maximum = record.maxRetries;
      const value =
        isInt(attempt) && isInt(maximum)
          ? `API error, retry ${attempt} of ${maximum}: ${message}`
          : `API error: ${message}`;
      this.turns.push(makeTurn(tid, 'system', ts, [notice('apiRetry', value)]));
    }
  }

  // Folding -----------------------------------------------------------------------------------

  /** Rule 3: the continuation summary fills the open compaction marker, else stands alone. */
  private setCompactionSummary(summary: string, tid: string, ts: Date | undefined): void {
    if (this.openCompaction !== undefined && this.openCompaction.summary === undefined) {
      this.openCompaction.summary = summary;
    } else {
      this.turns.push(makeTurn(tid, 'system', ts, [compaction(summary)]));
    }
    this.openCompaction = undefined;
  }

  /** Rule 6c: local command output belongs to the slash command right before it. */
  private attachCommandOutput(output: string, pending: Block[]): boolean {
    const last = pending.at(-1);
    if (last?.kind === 'slashCommand' && last.output === undefined) {
      last.output = output;
      return true;
    }
    const previous = this.turns.at(-1);
    if (pending.length > 0 || previous === undefined || previous.role !== 'user') return false;
    const block = previous.blocks.at(-1);
    if (block?.kind === 'slashCommand' && block.output === undefined) {
      block.output = output;
      return true;
    }
    return false;
  }

  /** Rule 6b: a notification naming a call in the conversation becomes that call's completion. */
  private attachNotification(n: markup.TaskNotification, ts: Date | undefined): boolean {
    const use = this.toolLocations.get(n.toolUseId ?? '');
    if (use === undefined) return false;
    use.result ??= toolResult(use.id);
    const completion: TaskCompletion = {};
    if (n.taskId !== undefined) completion.taskId = n.taskId;
    if (n.status !== undefined) completion.status = n.status;
    if (n.summary !== undefined) completion.summary = n.summary;
    if (n.result !== undefined) completion.result = n.result;
    if (ts !== undefined) completion.timestamp = ts;
    use.result.completions.push(completion);
    return true;
  }

  // Content -----------------------------------------------------------------------------------

  private toolResult(block: JsonObject, record: JsonObject): ToolResult {
    const useId = asString(block.tool_use_id) ?? '';
    const saved: SavedOutput[] = [];
    const content = this.resultContent(block.content, saved);
    const result = toolResult(useId, content, block.is_error === true);
    const subagent = this.subagent(record.toolUseResult, useId);
    if (subagent !== undefined) result.subagent = subagent;
    const last = saved.at(-1);
    if (last !== undefined) result.savedOutput = last;
    return result;
  }

  /** Text, image and tool_reference items. `saved` is undefined inside a restored file. */
  private resultContent(value: unknown, saved: SavedOutput[] | undefined): Block[] {
    if (typeof value === 'string') return this.resultText(value, saved);
    const out: Block[] = [];
    for (const item of asArray(value) ?? []) {
      if (!isObject(item)) continue;
      if (item.type === 'text') {
        out.push(...this.resultText(asString(item.text) ?? '', saved));
      } else if (item.type === 'image') {
        out.push(imageBlock(item));
      } else if (item.type === 'tool_reference') {
        out.push(textBlock(`Loaded tool: ${asString(item.tool_name) || 'unknown'}`));
      }
    }
    return out;
  }

  private resultText(raw: string, saved: SavedOutput[] | undefined): Block[] {
    const value = markup.stripInjectedSpans(raw);
    const persisted = saved !== undefined ? markup.parsePersisted(value) : undefined;
    if (persisted !== undefined && saved !== undefined) return this.restore(persisted, saved);
    const trimmed = value.trim();
    // The harness's note of where it saved an image that is inline anyway.
    if (
      trimmed.startsWith('[Image: source: ') &&
      trimmed.endsWith(']') &&
      !trimmed.includes('\n')
    ) {
      return [];
    }
    return trimmed ? [textBlock(value)] : [];
  }

  /** Rule 5b: read saved output back from tool-results/, else fall back to the preview. */
  private restore(persisted: markup.PersistedOutput, saved: SavedOutput[]): Block[] {
    const file = persisted.path ? this.parser.toolResultsFile(persisted.path) : undefined;
    const record = (isComplete: boolean): SavedOutput =>
      persisted.size !== undefined ? { size: persisted.size, isComplete } : { isComplete };
    if (file !== undefined) {
      let data: Buffer | undefined;
      try {
        data = readFileSync(file);
      } catch {
        data = undefined;
      }
      if (data !== undefined) {
        const content = data.toString('utf8');
        let parsed: unknown = null;
        if (extname(file) === '.json') {
          try {
            parsed = JSON.parse(content);
          } catch {
            parsed = null;
          }
        }
        saved.push(record(true));
        // A saved file never points at another, so no `saved` list below.
        if (parsed !== null) return this.resultContent(parsed, undefined);
        return content.trim() ? [textBlock(content)] : [];
      }
    }
    saved.push(record(false));
    return persisted.preview.trim() ? [textBlock(persisted.preview)] : [];
  }

  /** Rule 6: the subagent a call launched, parsed with the same pipeline. */
  private subagent(toolUseResult: unknown, useId: string): Subagent | undefined {
    const directory = this.parser.subagentDir;
    if (directory === undefined || this.parser.depth >= MAX_SUBAGENT_DEPTH) return undefined;
    const agentId = asString(asObject(toolUseResult)?.agentId) ?? this.agentIdsByTool.get(useId);
    if (!agentId || this.parser.ancestors.has(agentId)) return undefined;
    // The id comes from the transcript and becomes a file name (see isSafeId).
    if (!isSafeId(agentId)) return undefined;
    const file = join(directory, `agent-${agentId}.jsonl`);
    if (!isFile(file)) return undefined;
    const meta = asObject(readJson(join(directory, `agent-${agentId}.meta.json`))) ?? {};
    const child = new TranscriptParser(this.parser.sessionDir, {
      store: this.parser.store,
      depth: this.parser.depth + 1,
      ancestors: new Set([...this.parser.ancestors, agentId]),
    });
    const conversation = child.parseFile(file, agentId, true);
    const description = nonEmpty(meta.description);
    if (description) conversation.title = description;
    const sub: Subagent = { agentId, conversation };
    const agentType = nonEmpty(meta.agentType);
    if (agentType !== undefined) sub.agentType = agentType;
    if (description !== undefined) sub.description = description;
    return sub;
  }
}

/** `toolUseId → agentId` from every `agent-<id>.meta.json` in the subagents folder. */
function agentIdsByToolUse(directory: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (directory === undefined || !isDirectory(directory)) return out;
  let names: string[];
  try {
    names = readdirSync(directory).sort();
  } catch {
    return out;
  }
  const prefix = 'agent-';
  const suffix = '.meta.json';
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue;
    if (name.length < prefix.length + suffix.length) continue;
    const toolUseId = asString(asObject(readJson(join(directory, name)))?.toolUseId);
    if (toolUseId !== undefined) out.set(toolUseId, name.slice(prefix.length, -suffix.length));
  }
  return out;
}

function imageBlock(block: JsonObject): Block {
  const source = asObject(block.source) ?? {};
  const data = source.data;
  if (source.type === 'base64' && typeof data === 'string') {
    // Decoded like Python's b64decode: bad padding or non-ASCII data gives the placeholder,
    // where Node's own decoder would silently return partial bytes.
    const raw = b64decode(data);
    if (raw !== undefined && raw.length > 0) {
      return image(asString(source.media_type) ?? 'image/png', raw);
    }
  }
  return textBlock('[Image not available]');
}

function filesWrittenBy(use: ToolUse): string[] {
  const key = EDIT_TOOLS[use.name];
  if (key === undefined || !isObject(use.input)) return [];
  if (use.result?.isError) return [];
  const written = use.input[key];
  return typeof written === 'string' && written ? [written] : [];
}

// ---------------------------------------------------------------------------------------------
// Cheap index

interface Scan {
  title?: string;
  firstPrompt?: string;
  cwd?: string;
  gitBranch?: string;
  startedAt?: Date;
  updatedAt?: Date;
}

/** A SessionSummary from head, title-token and tail scans of the file. */
export function summarize(file: string, store = DEFAULT_STORE): SessionSummary {
  const st = statOrUndefined(file);
  if (st === undefined) throw new Error(`cannot stat ${file}`);
  const scan: Scan = {};
  const lf = LoadedFile.read(file);
  scanHead(lf, scan);
  const title =
    lastTitle(lf, 'custom-title', 'customTitle') ?? lastTitle(lf, 'ai-title', 'aiTitle');
  if (title !== undefined) scan.title = title;
  scanTail(lf, scan);
  const s: SessionSummary = {
    store,
    format: FORMAT,
    sessionId: stem(file),
    path: file,
    startedAt: scan.startedAt ?? st.mtime,
    updatedAt: scan.updatedAt ?? st.mtime,
    sizeBytes: Number(st.size),
    paths: scan.cwd ? [scan.cwd] : [],
  };
  if (scan.title !== undefined) s.title = scan.title;
  if (scan.firstPrompt !== undefined) s.firstPrompt = scan.firstPrompt;
  if (scan.cwd !== undefined) s.cwd = scan.cwd;
  if (scan.gitBranch !== undefined) s.gitBranch = scan.gitBranch;
  return s;
}

function scanHead(lf: LoadedFile, scan: Scan): void {
  let slashFallback: string | undefined;
  for (const [start, end] of lf.lines()) {
    const needMeta = scan.cwd === undefined || scan.startedAt === undefined;
    if (!needMeta && !lf.contains(start, end, '"user"')) continue;
    const record = lf.obj(start, end);
    if (record === undefined) continue;
    scan.cwd ??= nonEmpty(record.cwd);
    scan.startedAt ??= parseTimestamp(record.timestamp);
    if (scan.firstPrompt === undefined) {
      const [kind, value] = promptCandidate(record);
      if (kind === 'prompt') scan.firstPrompt = truncate(value, FIRST_PROMPT_LIMIT);
      else if (kind === 'slash') slashFallback ||= value;
    }
    if (scan.firstPrompt !== undefined && scan.cwd !== undefined && scan.startedAt !== undefined) {
      break;
    }
  }
  scan.firstPrompt ??= slashFallback;
}

/** Quotes are part of the token; inside JSON string content they're escaped, so transcript
 * text that mentions these record types can't match. */
function lastTitle(lf: LoadedFile, kind: string, key: string): string | undefined {
  let title: string | undefined;
  for (const [start, end] of lf.linesContaining(`"${kind}"`)) {
    const record = lf.obj(start, end);
    if (record !== undefined && record.type === kind) title = nonEmpty(record[key]) ?? title;
  }
  return title;
}

function scanTail(lf: LoadedFile, scan: Scan): void {
  for (const [start, end] of lf.linesReversed()) {
    if (!lf.contains(start, end, '"timestamp"')) continue;
    const record = lf.obj(start, end);
    if (record === undefined) continue;
    if (scan.gitBranch === undefined) {
      const branch = nonEmpty(record.gitBranch);
      if (branch !== undefined) scan.gitBranch = branch;
    }
    const ts = parseTimestamp(record.timestamp);
    if (ts !== undefined) {
      scan.updatedAt = ts;
      break;
    }
  }
  if (scan.gitBranch !== undefined) return;
  // The last record may not carry the branch; look a little further back.
  let n = 0;
  for (const [start, end] of lf.linesReversed()) {
    if (n > 200) break;
    n += 1;
    if (!lf.contains(start, end, '"gitBranch"')) continue;
    const branch = nonEmpty(lf.obj(start, end)?.gitBranch);
    if (branch !== undefined) {
      scan.gitBranch = branch;
      break;
    }
  }
}

function promptCandidate(record: JsonObject): ['prompt' | 'slash' | undefined, string] {
  const message = asObject(record.message);
  if (
    record.type !== 'user' ||
    record.isMeta === true ||
    record.isSidechain === true ||
    Object.hasOwn(record, 'toolUseResult') ||
    message === undefined
  ) {
    return [undefined, ''];
  }
  const content = message.content;
  const texts: string[] = [];
  let images = 0;
  if (typeof content === 'string') {
    texts.push(content);
  } else {
    for (const block of asArray(content) ?? []) {
      if (!isObject(block)) continue;
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      else if (block.type === 'image') images += 1;
      else if (block.type === 'tool_result') return [undefined, ''];
    }
  }
  const c = markup.classify(texts.join('\n\n'));
  if (c.kind === 'prompt') return ['prompt', c.text];
  if (c.kind === 'slash') return ['slash', c.args ? `${c.name} ${c.args}` : c.name];
  if (c.kind === 'empty' && images > 0) return ['prompt', '[Image]'];
  return [undefined, ''];
}

// ---------------------------------------------------------------------------------------------
// Summary cache

export interface CacheEntry {
  mtimeMs: number;
  size: number;
  summary: JsonObject;
}

/**
 * Summaries keyed by store, then path, and valid for one (mtime, size), in
 * `$XDG_CACHE_HOME/ai-chat-export/session-index.json` (docs/internals.md "Cache"). Several stores
 * share the file, so each store prunes and saves only its own entries.
 */
export class SessionIndexCache {
  static readonly FORMAT_VERSION = 1;

  /** `entries[store][path]`. */
  entries: Record<string, Record<string, CacheEntry>> = {};
  private readonly dirtyStores = new Set<string>();

  /** No `path` means an in-memory cache that never saves. */
  constructor(readonly path?: string) {
    if (path !== undefined) this.entries = SessionIndexCache.readEntries(path);
  }

  static defaultPath(): string {
    return join(cacheHome(), 'ai-chat-export', 'session-index.json');
  }

  /** The stored entries, or none when the file is missing, corrupt or another version. */
  private static readEntries(path: string): Record<string, Record<string, CacheEntry>> {
    const stored = asObject(readJson(path));
    if (stored?.formatVersion !== SessionIndexCache.FORMAT_VERSION) return {};
    const out: Record<string, Record<string, CacheEntry>> = {};
    for (const [store, byPath] of Object.entries(asObject(stored.entries) ?? {})) {
      if (!isObject(byPath)) continue;
      const entries: Record<string, CacheEntry> = {};
      for (const [file, entry] of Object.entries(byPath)) {
        const mtimeMs = asNumber(field(entry, 'mtimeMs'));
        const size = asNumber(field(entry, 'size'));
        const summary = asObject(field(entry, 'summary'));
        if (mtimeMs !== undefined && size !== undefined && summary !== undefined) {
          entries[file] = { mtimeMs, size, summary };
        }
      }
      out[store] = entries;
    }
    return out;
  }

  get(store: string, file: string, mtimeMs: number, size: number): SessionSummary | undefined {
    const entry = this.entries[store]?.[file];
    if (entry === undefined || entry.mtimeMs !== mtimeMs || entry.size !== size) return undefined;
    return decodeSummary(entry.summary);
  }

  put(summary: SessionSummary, mtimeMs: number, size: number): void {
    const byPath = (this.entries[summary.store] ??= {});
    byPath[summary.path] = { mtimeMs, size, summary: encodeSummary(summary) };
    this.dirtyStores.add(summary.store);
  }

  /** Drops the store's entries for files that are gone. */
  prune(store: string, keep: ReadonlySet<string>): void {
    const byPath = this.entries[store];
    if (byPath === undefined) return;
    for (const file of Object.keys(byPath)) {
      if (!keep.has(file)) {
        delete byPath[file];
        this.dirtyStores.add(store);
      }
    }
  }

  /** Writes the changed stores' entries over what's on disk now. Failures are ignored. */
  save(): void {
    if (this.path === undefined || this.dirtyStores.size === 0) return;
    try {
      const merged = SessionIndexCache.readEntries(this.path);
      for (const store of this.dirtyStores) merged[store] = this.entries[store] ?? {};
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify({ formatVersion: SessionIndexCache.FORMAT_VERSION, entries: merged }),
      );
      renameSync(tmp, this.path);
      this.dirtyStores.clear();
    } catch {
      // A cache that can't be written only costs speed.
    }
  }
}

function encodeSummary(s: SessionSummary): JsonObject {
  const out: JsonObject = {
    store: s.store,
    format: s.format,
    sessionId: s.sessionId,
    path: s.path,
    sizeBytes: s.sizeBytes,
    paths: s.paths,
  };
  if (s.title !== undefined) out.title = s.title;
  if (s.firstPrompt !== undefined) out.firstPrompt = s.firstPrompt;
  if (s.cwd !== undefined) out.cwd = s.cwd;
  if (s.gitBranch !== undefined) out.gitBranch = s.gitBranch;
  if (s.startedAt !== undefined) out.startedAt = s.startedAt.toISOString();
  if (s.updatedAt !== undefined) out.updatedAt = s.updatedAt.toISOString();
  return out;
}

/** A cached summary, or undefined when its shape is wrong (a hand-edited or older file). */
function decodeSummary(o: JsonObject): SessionSummary | undefined {
  const store = asString(o.store);
  const sessionId = asString(o.sessionId);
  const path = asString(o.path);
  const paths = asArray(o.paths);
  if (store === undefined || sessionId === undefined || path === undefined) return undefined;
  if (o.format !== FORMAT || paths === undefined || !paths.every((p) => typeof p === 'string')) {
    return undefined;
  }
  const s: SessionSummary = {
    store,
    format: FORMAT,
    sessionId,
    path,
    sizeBytes: asNumber(o.sizeBytes) ?? 0,
    paths: [...(paths as string[])],
  };
  for (const key of ['title', 'firstPrompt', 'cwd', 'gitBranch'] as const) {
    const value = asString(o[key]);
    if (value !== undefined) s[key] = value;
  }
  const startedAt = parseTimestamp(o.startedAt);
  if (startedAt !== undefined) s.startedAt = startedAt;
  const updatedAt = parseTimestamp(o.updatedAt);
  if (updatedAt !== undefined) s.updatedAt = updatedAt;
  return s;
}

// ---------------------------------------------------------------------------------------------
// Source

export interface ClaudeCodeSourceOptions extends SourceOptions {
  /** Cache file; `null` keeps the cache in memory only. Defaults to `SessionIndexCache.defaultPath()`. */
  cachePath?: string | null;
  /** A ready cache object (tests share one between sources). Wins over `cachePath`. */
  cache?: SessionIndexCache;
}

export class ClaudeCodeSource implements TranscriptSource {
  readonly store: string;
  readonly format: Format = FORMAT;
  readonly displayName = 'Claude Code';
  readonly root: string;
  readonly cache: SessionIndexCache;
  private sessions: SessionSummary[] | undefined;

  constructor(options: ClaudeCodeSourceOptions = {}) {
    this.store = options.store ?? DEFAULT_STORE;
    this.root = options.root ?? join(home(), '.claude', 'projects');
    if (options.cache !== undefined) {
      this.cache = options.cache;
    } else {
      const cachePath =
        options.cachePath === undefined ? SessionIndexCache.defaultPath() : options.cachePath;
      this.cache = new SessionIndexCache(cachePath ?? undefined);
    }
  }

  available(): boolean {
    return isDirectory(this.root);
  }

  /** Top-level `*.jsonl` in each project folder. Subagent files live deeper. */
  sessionFiles(): string[] {
    const out: string[] = [];
    for (const project of listDir(this.root)) {
      if (project.startsWith('.')) continue;
      const dir = join(this.root, project);
      if (!isDirectory(dir)) continue;
      for (const name of listDir(dir)) {
        if (name.startsWith('.') || !name.endsWith('.jsonl')) continue;
        const file = join(dir, name);
        if (isFile(file)) out.push(file);
      }
    }
    return out;
  }

  listSessions(): SessionSummary[] {
    if (this.sessions !== undefined) return this.sessions;
    const out: SessionSummary[] = [];
    const keep = new Set<string>();
    for (const file of this.sessionFiles()) {
      const st = statOrUndefined(file);
      if (st === undefined) continue;
      keep.add(file);
      const size = Number(st.size);
      const mtimeMs = Number(st.mtimeMs);
      let summary = this.cache.get(this.store, file, mtimeMs, size);
      if (summary === undefined) {
        try {
          summary = summarize(file, this.store);
        } catch {
          continue;
        }
        this.cache.put(summary, mtimeMs, size);
      }
      out.push(summary);
    }
    this.cache.prune(this.store, keep);
    this.cache.save();
    // Newest first; a summary without a date sorts last.
    const time = (s: SessionSummary): number => s.updatedAt?.getTime() ?? Number.MIN_SAFE_INTEGER;
    out.sort((a, b) => time(b) - time(a));
    this.sessions = out;
    return out;
  }

  load(summary: SessionSummary): Conversation {
    const folder = join(dirname(summary.path), stem(summary.path));
    const parser = new TranscriptParser(isDirectory(folder) ? folder : undefined, {
      store: this.store,
    });
    return parser.parseFile(summary.path, summary.sessionId);
  }
}

/** Sorted directory entries, or none when it can't be read. */
function listDir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}
