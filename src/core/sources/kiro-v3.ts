// Kiro v3: Kiro IDE and `kiro-cli` on the v3 engine (docs/transcript-formats.md "Kiro v3").
//
// Layout: `~/.kiro/sessions/<workspace hash>/sess_<uuid>/{session.json, messages.jsonl,
// sub-executions/<subSessionId>.jsonl}`, plus `<workspace hash>/.index/index.json`. The folder
// name is a hash, so paths come from `workspacePaths` / `rootPaths`, never from the name.

import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type {
  Ask,
  AskOption,
  AskSubOption,
  Block,
  Conversation,
  Format,
  SessionSummary,
  Subagent,
  ToolResult,
  ToolUse,
  Turn,
} from '../model.js';
import {
  allPaths,
  ask,
  collapseWhitespace,
  context,
  DISPLAY_TITLE_LIMIT,
  image,
  nonEmpty,
  notice,
  parseTimestamp,
  text,
  thinking,
  toolResult,
  toolUse,
  truncate,
} from '../model.js';
import type { SourceOptions, TranscriptSource } from './base.js';
import { home, iterJsonl, readJson, statOrUndefined } from './base.js';
import type { JsonObject } from './json.js';
import { matchAnswer, splitSubOptions } from './ask.js';
import {
  asArray,
  asNumber,
  asObject,
  asString,
  field,
  isObject,
  parseObject,
  path,
} from './json.js';
import {
  b64decode,
  countUnknown,
  readLines,
  resolveAgainst,
  truthy,
  typeName,
  withoutUndefined,
  isSafeId,
} from './common.js';

const FORMAT: Format = 'kiro-v3';

// Payload types the parser understands, whether it keeps them or drops them. Anything else is
// counted in `KiroV3Source.unknownTypes` for the real-data smoke test.
const KNOWN_TYPES = new Set([
  'user',
  'assistant',
  'tool_call',
  'tool_result',
  'pending_interaction',
  'interaction_resolved',
  'sub_agent_start',
  'sub_agent_complete',
  'turn_start',
  'turn_end',
  'steering_inclusion',
  'session_start',
  'agent_note',
  'session_metadata',
  'usage_summary',
  'session_event',
]);

const EDIT_TOOLS = new Set(['str_replace', 'fs_write']);
const MAX_SUBAGENT_DEPTH = 3;
const FIRST_PROMPT_LIMIT = 1000;

const isDir = (p: string): boolean => statOrUndefined(p)?.isDirectory() ?? false;
const isFile = (p: string): boolean => statOrUndefined(p)?.isFile() ?? false;

function listDir(dir: string): string[] | undefined {
  try {
    return readdirSync(dir).sort();
  } catch {
    return undefined;
  }
}

export class KiroV3Source implements TranscriptSource {
  readonly store: string;
  readonly format = FORMAT;
  readonly displayName = 'Kiro';
  readonly root: string;
  /** Payload types `load` didn't recognize, for the real-data smoke test. */
  readonly unknownTypes = new Map<string, number>();

  constructor(options: SourceOptions = {}) {
    this.store = options.store ?? FORMAT;
    this.root = options.root ?? `${home()}/.kiro/sessions`;
  }

  available(): boolean {
    return this.workspaceDirs().length > 0;
  }

  // -------------------------------------------------------------------------------------------
  // Listing

  private workspaceDirs(): string[] {
    const out: string[] = [];
    for (const name of listDir(this.root) ?? []) {
      // `cli/` is the Kiro CLI v2 store. Workspace folders hold `sess_*` folders.
      const child = join(this.root, name);
      if (name === 'cli' || name.startsWith('.') || !isDir(child)) continue;
      const inner = listDir(child);
      if (inner?.some((n) => n.startsWith('sess_') && isDir(join(child, n)))) out.push(child);
    }
    return out;
  }

  listSessions(): SessionSummary[] {
    const sessions = this.workspaceDirs().flatMap((w) => this.listWorkspace(w));
    const key = (s: SessionSummary): number => s.updatedAt?.getTime() ?? 0;
    return sessions.sort((a, b) => key(b) - key(a));
  }

  private listWorkspace(workspace: string): SessionSummary[] {
    const folders = (listDir(workspace) ?? []).filter(
      (n) => n.startsWith('sess_') && isDir(join(workspace, n)),
    );
    const entries = freshIndexEntries(workspace);
    return folders.map((name) => {
      const folder = join(workspace, name);
      let meta: unknown = entries?.get(name);
      if (meta === undefined) meta = readJson(join(folder, 'session.json'));
      return this.summary(folder, asObject(meta) ?? {});
    });
  }

  private summary(folder: string, meta: JsonObject): SessionSummary {
    const paths = workspacePaths(meta);
    const messages = join(folder, 'messages.jsonl');
    const subs = join(folder, 'sub-executions');
    let size = 0;
    const subLogs = (listDir(subs) ?? [])
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => join(subs, n));
    for (const f of [messages, ...subLogs]) {
      size += Number(statOrUndefined(f)?.size ?? 0);
    }
    const mtimeMs = statOrUndefined(messages)?.mtimeMs;
    const mtime = mtimeMs !== undefined ? new Date(Number(mtimeMs)) : undefined;
    return withoutUndefined<SessionSummary>({
      store: this.store,
      format: FORMAT,
      sessionId: nonEmpty(meta.id) ?? basename(folder),
      path: folder,
      title: nonEmpty(meta.title),
      firstPrompt: firstPrompt(messages),
      cwd: paths[0],
      startedAt: parseTimestamp(meta.createdAt) ?? mtime,
      updatedAt: parseTimestamp(meta.lastModifiedAt) ?? mtime,
      sizeBytes: size,
      paths,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Loading

  load(summary: SessionSummary): Conversation {
    const folder = summary.path;
    const meta = asObject(readJson(join(folder, 'session.json'))) ?? {};
    const metaPaths = workspacePaths(meta);
    const paths = metaPaths.length > 0 ? metaPaths : allPaths(summary);
    const approvals = new Map<string, Approval>();
    const parser = new LogParser(this.store, folder, paths[0], approvals, this.unknownTypes, 0, []);
    const turns = parser.parse(join(folder, 'messages.jsonl'));
    applyApprovals(parser.allToolUses, approvals);

    const model = nonEmpty(meta.modelId);
    const title =
      nonEmpty(meta.title) ||
      summary.title ||
      (parser.firstPrompt
        ? truncate(collapseWhitespace(parser.firstPrompt), DISPLAY_TITLE_LIMIT)
        : undefined) ||
      'Untitled session';
    return withoutUndefined<Conversation>({
      store: this.store,
      format: FORMAT,
      sessionId: nonEmpty(meta.id) ?? summary.sessionId,
      title,
      cwd: paths[0],
      startedAt: parseTimestamp(meta.createdAt) ?? parser.firstTimestamp ?? summary.startedAt,
      updatedAt: parseTimestamp(meta.lastModifiedAt) ?? parser.lastTimestamp ?? summary.updatedAt,
      models: model ? [model] : [],
      turns,
      paths,
    });
  }
}

/**
 * Index entries by session id, or undefined when the index is missing, garbled, or older than
 * the folder (it records the folder's `dirMtimeMs` when it was walked).
 */
function freshIndexEntries(workspace: string): Map<string, JsonObject> | undefined {
  const index = asObject(readJson(join(workspace, '.index', 'index.json')));
  const entries = asArray(index?.entries);
  if (entries === undefined) return undefined;
  const recorded = asNumber(index?.dirMtimeMs);
  let current: number;
  try {
    current = statSync(workspace).mtimeMs;
  } catch {
    return undefined;
  }
  if (recorded === undefined || Math.abs(current - recorded) > 1) return undefined;
  const out = new Map<string, JsonObject>();
  for (const e of entries) {
    const id = asString(field(e, 'id'));
    if (id !== undefined && isObject(e)) out.set(id, e);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Parsing one event log (the session's, or a subagent's)

interface Approval {
  /** selectedOption, or the outcome when nothing was selected. */
  option?: string;
  resolved: boolean;
}

function approvalKey(p: JsonObject): string | undefined {
  return nonEmpty(p.modelToolUseId) ?? nonEmpty(p.toolCallId);
}

const RESUMED = 'Response interrupted; Kiro resumed it';
const QUESTION_KINDS = new Set(['question', 'requirements_question']);

/** A `pending_interaction` that asks the human a question, not for permission. */
function isQuestion(p: JsonObject): boolean {
  const askKind = path(p, '_meta', 'kiro', 'askKind');
  return p.interactionType === 'user_input' || QUESTION_KINDS.has(asString(askKind) ?? '');
}

/**
 * Options are `{title, description?, recommended?, subOptionsLabel?, subOptions?}` for a
 * question, `{optionId, name, kind}` on the approval-shaped rows, or plain strings.
 */
function askOption(value: unknown): AskOption | undefined {
  if (typeof value === 'string') return { label: value, chosen: false };
  if (!isObject(value)) return undefined;
  const label = nonEmpty(value.title) ?? nonEmpty(value.name);
  if (label === undefined) return undefined;
  const o: AskOption = { label, chosen: false };
  const description = nonEmpty(value.description);
  if (description !== undefined) o.description = description;
  if (value.recommended === true) o.recommended = true;
  const subs: AskSubOption[] = [];
  for (const s of asArray(value.subOptions) ?? []) {
    const sub = nonEmpty(field(s, 'title'));
    if (sub === undefined) continue;
    const d = nonEmpty(field(s, 'description'));
    subs.push(
      d !== undefined
        ? { label: sub, description: d, chosen: false }
        : { label: sub, chosen: false },
    );
  }
  if (subs.length > 0) {
    o.subOptions = subs;
    const subLabel = nonEmpty(value.subOptionsLabel);
    if (subLabel !== undefined) o.subOptionsLabel = subLabel;
  }
  return o;
}

function askFromPending(id: string, p: JsonObject): Ask | undefined {
  const question = asString(p.question);
  if (question === undefined) return undefined;
  const options = (asArray(p.options) ?? [])
    .map(askOption)
    .filter((o): o is AskOption => o !== undefined);
  return ask(id, [{ text: question, multiSelect: false, options }], 'unanswered');
}

/**
 * `outcome: "answered"` with `selectedOption` holding an option title, the title with chosen
 * sub-options as `Title [Sub, Sub]`, or text the human typed. Any other outcome is a dismissal.
 */
function resolveAsk(block: Ask, p: JsonObject): void {
  const q = block.questions[0];
  if (q === undefined) return;
  for (const o of q.options) {
    o.chosen = false;
    for (const s of o.subOptions ?? []) s.chosen = false;
  }
  delete q.answer;
  delete q.other;
  if (p.outcome !== 'answered') {
    block.outcome = 'dismissed';
    return;
  }
  block.outcome = 'answered';
  const answer = asString(p.selectedOption);
  if (answer === undefined) return;
  q.answer = answer;
  const labels = q.options.map((o) => o.label);
  let at = labels.indexOf(answer);
  let subs: string | undefined;
  if (at < 0) {
    const split = splitSubOptions(answer);
    at = labels.indexOf(split.title);
    subs = split.subs;
  }
  const chosen = q.options[at];
  if (chosen === undefined) {
    q.other = answer;
    return;
  }
  chosen.chosen = true;
  if (subs === undefined) return;
  const subOptions = chosen.subOptions ?? [];
  const match = matchAnswer(
    subs,
    subOptions.map((s) => s.label),
  );
  for (const i of match.chosen) (subOptions[i] as AskSubOption).chosen = true;
  if (match.other !== undefined) q.other = match.other;
}

function isTurnApproval(p: JsonObject): boolean {
  const callId = p.toolCallId;
  const kiro = field(p._meta, 'kiro');
  return (
    (typeof callId === 'string' && callId.startsWith('turn_approval_')) ||
    field(kiro, 'type') === 'turn_approval' ||
    field(kiro, 'askKind') === 'turn_approval'
  );
}

/**
 * Approvals are keyed by `modelToolUseId` when present, else by `toolCallId`, which is
 * sometimes the call id behind a prefix (`run_command_<id>`).
 */
function applyApprovals(uses: ToolUse[], approvals: Map<string, Approval>): void {
  for (const use of uses) {
    let approval = approvals.get(use.id);
    if (approval === undefined) {
      for (const [key, a] of approvals) {
        if (key.endsWith(`_${use.id}`)) {
          approval = a;
          break;
        }
      }
    }
    if (approval === undefined) continue;
    const answer = approval.resolved ? approval.option : 'no answer';
    if (answer !== undefined) use.approval = answer;
    else delete use.approval;
  }
}

class LogParser {
  readonly turns: Turn[] = [];
  /** This log's tool uses and its subagents'. */
  readonly allToolUses: ToolUse[] = [];
  firstPrompt: string | undefined;
  firstTimestamp: Date | undefined;
  lastTimestamp: Date | undefined;
  private readonly uses = new Map<string, ToolUse>();
  /** Assistant turns by response message id. */
  private messageTurns = new Map<string, Turn>();
  private lastUser: Turn | undefined;
  private readonly pendingSubagents = new Map<string, ToolUse>();
  /** Questions to the human by `toolCallId`, waiting for their `interaction_resolved`. */
  private readonly asks = new Map<string, Ask>();

  constructor(
    private readonly store: string,
    private readonly folder: string,
    private readonly workspace: string | undefined,
    private readonly approvals: Map<string, Approval>,
    private readonly unknown: Map<string, number>,
    private readonly depth: number,
    private readonly ancestors: readonly string[],
  ) {}

  parse(file: string, firstPrompt?: { text: string; at: Date | undefined }): Turn[] {
    const name = basename(file);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name; // Python's `Path.stem`
    if (firstPrompt !== undefined) {
      // A subagent log has no `user` record; its prompt comes from `sub_agent_start`.
      const blocks = firstPrompt.text ? [text(firstPrompt.text)] : [];
      this.addUserTurn(`prompt-${stem}`, firstPrompt.at, blocks);
    }
    // Order by line, not by timestamp: timestamps are not monotonic within a turn.
    let index = 0;
    for (const record of iterJsonl(file)) {
      const i = index++;
      const payload = asObject(record.payload);
      if (payload === undefined) continue;
      const rid = asString(record.id) ?? `${stem}-${i}`;
      const at = parseTimestamp(record.timestamp);
      if (at !== undefined) {
        this.firstTimestamp ??= at;
        this.lastTimestamp = at;
      }
      this.record(rid, at, payload);
    }
    return this.turns;
  }

  // Records -----------------------------------------------------------------------------------

  private record(rid: string, at: Date | undefined, p: JsonObject): void {
    const kind = p.type;
    if (typeof kind !== 'string' || !KNOWN_TYPES.has(kind)) {
      countUnknown(this.unknown, typeName(kind));
      return;
    }
    switch (kind) {
      case 'user':
        return this.user(rid, at, p);
      case 'assistant':
        return this.assistant(rid, at, p);
      case 'tool_call':
        return this.toolCall(rid, at, p);
      case 'tool_result':
        return this.toolResult(rid, at, p);
      case 'pending_interaction':
        if (isQuestion(p)) return this.question(rid, at, p);
        if (!isTurnApproval(p)) {
          const key = approvalKey(p);
          if (key && !this.approvals.has(key)) this.approvals.set(key, { resolved: false });
        }
        return;
      case 'interaction_resolved':
        return this.resolved(rid, at, p);
      case 'sub_agent_start':
        return this.subAgentStart(rid, at, p);
      case 'sub_agent_complete':
        return this.subAgentComplete(p);
      case 'turn_start':
        this.messageTurns = new Map();
        return;
      case 'turn_end':
        this.messageTurns = new Map();
        if (p.stopReason === 'cancelled') {
          this.turns.push(turn(rid, 'system', at, [notice('interrupted', 'Interrupted')]));
        }
        return;
      case 'steering_inclusion': {
        const names = (asArray(p.documents) ?? [])
          .filter((d): d is string => typeof d === 'string')
          .map(baseName);
        if (names.length > 0 && this.lastUser !== undefined) {
          this.lastUser.blocks.push(context(`Steering: ${names.join(', ')}`));
        }
        return;
      }
      // session_start, agent_note, session_metadata, usage_summary, session_event: dropped.
    }
  }

  private user(rid: string, at: Date | undefined, p: JsonObject): void {
    // Kiro writes a `user` row of its own to resume an interrupted response. Nobody typed it.
    if (nonEmpty(path(p, '_meta', 'kiro', 'syntheticUserMessageReason')) !== undefined) {
      this.turns.push(turn(rid, 'system', at, [notice('interrupted', RESUMED)]));
      this.messageTurns = new Map();
      return;
    }
    const blocks: Block[] = [];
    let content = p.content;
    if (Array.isArray(content)) {
      // Not observed; be lenient.
      content = content
        .filter(isObject)
        .map((i) => asString(i.text) ?? '')
        .join('\n\n');
    }
    if (typeof content === 'string' && content.trim()) {
      blocks.push(text(content));
      this.firstPrompt ??= content.trim();
    }
    for (const doc of asArray(p.documents) ?? []) {
      const name = documentName(doc);
      if (name) blocks.push(context(`Attached: ${name}`));
    }
    for (const img of asArray(p.images) ?? []) blocks.push(imageBlock(img));
    this.addUserTurn(rid, at, blocks);
  }

  private addUserTurn(rid: string, at: Date | undefined, blocks: Block[]): void {
    const t = turn(rid, 'user', at, blocks);
    this.turns.push(t);
    this.lastUser = t;
    this.messageTurns = new Map();
  }

  /** The assistant turn for one response message, created on first sight. */
  private assistantTurn(messageId: string | undefined, rid: string, at: Date | undefined): Turn {
    if (messageId) {
      const known = this.messageTurns.get(messageId);
      if (known !== undefined) return known;
    }
    const last = this.turns.at(-1);
    if (messageId === undefined && last?.role === 'assistant') return last;
    const t = turn(messageId || rid, 'assistant', at, []);
    this.turns.push(t);
    if (messageId) this.messageTurns.set(messageId, t);
    return t;
  }

  private assistant(rid: string, at: Date | undefined, p: JsonObject): void {
    const content = asString(p.content) ?? '';
    if (p.operationType === 'Reasoning') {
      // The content is a placeholder ("...") plus a signature. Reasoning is written after the
      // message it belongs to, so it goes first in that message's turn.
      const value = ['', '...'].includes(content.trim()) ? '' : content;
      const t = this.assistantTurn(nonEmpty(p.responseMessageId), rid, at);
      if (!t.blocks.some((b) => b.kind === 'thinking')) t.blocks.unshift(thinking(value));
      return;
    }
    if (!content.trim()) return;
    const messageId =
      nonEmpty(p.responseMessageId) ?? (rid.endsWith('-say') ? rid.slice(0, -4) : rid);
    this.assistantTurn(messageId, rid, at).blocks.push(text(content));
  }

  private toolCall(rid: string, at: Date | undefined, p: JsonObject): void {
    const callId = nonEmpty(p.toolCallId) ?? rid;
    const recorded = typeof p.args === 'string' ? loads(p.args) : p.args;
    // An MCP tool is loaded on demand and then run through a generic `tool_call` tool, whose
    // args name the real one. Show that tool and its arguments, not the wrapper.
    const wrapped = p.toolName === 'tool_call' ? wrappedTool(recorded) : undefined;
    const name = wrapped?.name ?? nonEmpty(p.toolName) ?? 'tool';
    const args = wrapped ? wrapped.args : recorded;
    const use = withTitle(toolUse(callId, name, args), wrapped ? undefined : nonEmpty(p.title));
    const argPath = field(args, 'path');
    if (EDIT_TOOLS.has(name) && typeof argPath === 'string' && nonEmpty(argPath)) {
      use.filesWritten = [this.resolve(argPath)];
    }
    this.uses.set(callId, use);
    this.allToolUses.push(use);
    this.assistantTurn(nonEmpty(p.responseMessageId), rid, at).blocks.push(use);
  }

  private toolResult(rid: string, at: Date | undefined, p: JsonObject): void {
    const callId = nonEmpty(p.toolCallId) ?? '';
    const failed = p.success === false || p.status === 'failed';
    const result = toolResult(callId, resultContent(p.content), failed);
    const use = this.uses.get(callId);
    if (use === undefined) {
      this.assistantTurn(undefined, rid, at).blocks.push(result);
      return;
    }
    use.result = result;
    // A denied or failed edit didn't change the file, so it isn't evidence of a write
    // (docs/internals.md "Normalized model"). The Python engine only applied this to Kiro CLI v2.
    if (failed) {
      use.filesWritten = [];
      return;
    }
    const filePath = p.filePath;
    if (
      p.kind === 'edit' &&
      typeof filePath === 'string' &&
      nonEmpty(filePath) &&
      EDIT_TOOLS.has(use.name)
    ) {
      use.filesWritten = [this.resolve(filePath)];
    }
  }

  /**
   * A question the agent put to the human (`user_input`). Kiro writes no tool call for it, only
   * the interaction rows, so it goes where it was asked: the current assistant turn.
   */
  private question(rid: string, at: Date | undefined, p: JsonObject): void {
    const id = nonEmpty(p.toolCallId) ?? rid;
    const block = askFromPending(id, p);
    if (block === undefined) return;
    this.asks.set(id, block);
    this.assistantTurn(undefined, rid, at).blocks.push(block);
  }

  private resolved(rid: string, at: Date | undefined, p: JsonObject): void {
    const asked = this.asks.get(nonEmpty(p.toolCallId) ?? '');
    if (asked !== undefined) {
      resolveAsk(asked, p);
      return;
    }
    const option = nonEmpty(p.selectedOption) ?? nonEmpty(p.outcome);
    if (isTurnApproval(p)) {
      // Approval of the turn's file edits as a whole ("Review changes"), tied to no call.
      const words: Record<string, string> = {
        accept: 'accepted',
        'always-accept': 'accepted',
        reject: 'rejected',
        'always-reject': 'rejected',
      };
      const word =
        (option !== undefined && Object.hasOwn(words, option) ? words[option] : option) ??
        'answered';
      this.turns.push(turn(rid, 'system', at, [notice('approval', `Changes ${word}`)]));
      return;
    }
    const key = approvalKey(p);
    if (key) this.approvals.set(key, withoutUndefined({ option, resolved: true }));
  }

  private subAgentStart(rid: string, at: Date | undefined, p: JsonObject): void {
    const subId = nonEmpty(p.subSessionId) ?? rid;
    let args = typeof p.toolArgs === 'string' ? loads(p.toolArgs) : p.toolArgs;
    if (!isObject(args)) {
      const picked: JsonObject = {};
      for (const k of ['subAgentName', 'prompt', 'explanation']) {
        if (truthy(p[k])) picked[k] = p[k];
      }
      args = picked;
    }
    const explanation = nonEmpty(p.explanation);
    const use = withTitle(
      toolUse(subId, nonEmpty(p.toolName) ?? 'invoke_sub_agent', args),
      explanation,
    );
    const subagent = this.subagent(subId, p, at);
    if (subagent !== undefined) use.result = { ...toolResult(subId), subagent };
    this.uses.set(subId, use);
    this.pendingSubagents.set(subId, use);
    this.allToolUses.push(use);
    this.assistantTurn(undefined, rid, at).blocks.push(use);
  }

  private subAgentComplete(p: JsonObject): void {
    const subId = nonEmpty(p.subSessionId);
    const use = this.pendingSubagents.get(subId ?? '');
    if (use === undefined) return;
    const response = asString(p.response) || nonEmpty(p.errorMessage);
    const result: ToolResult = use.result ?? toolResult(use.id);
    result.content = response ? [text(response)] : [];
    result.isError = p.status === 'error';
    use.result = result;
  }

  private subagent(subId: string, p: JsonObject, at: Date | undefined): Subagent | undefined {
    // The id comes from the transcript, so it must be one plain path component: a crafted
    // `../x` must not open a file outside `sub-executions/`.
    if (!isSafeId(subId)) return undefined;
    const file = join(this.folder, 'sub-executions', `${subId}.jsonl`);
    if (this.depth >= MAX_SUBAGENT_DEPTH || this.ancestors.includes(subId) || !isFile(file)) {
      return undefined;
    }
    const child = new LogParser(
      this.store,
      this.folder,
      this.workspace,
      this.approvals,
      this.unknown,
      this.depth + 1,
      [...this.ancestors, subId],
    );
    const prompt = asString(p.prompt) ?? '';
    const turns = child.parse(file, { text: prompt, at });
    this.allToolUses.push(...child.allToolUses);
    const explanation = nonEmpty(p.explanation);
    const conversation = withoutUndefined<Conversation>({
      store: this.store,
      format: FORMAT,
      sessionId: subId,
      title:
        explanation ||
        (prompt ? truncate(collapseWhitespace(prompt), DISPLAY_TITLE_LIMIT) : 'Subagent'),
      cwd: this.workspace,
      startedAt: at ?? child.firstTimestamp,
      updatedAt: child.lastTimestamp,
      models: [],
      turns,
      paths: this.workspace ? [this.workspace] : [],
    });
    return withoutUndefined<Subagent>({
      agentId: subId,
      agentType: nonEmpty(p.subAgentName),
      description: explanation,
      conversation,
    });
  }

  private resolve(file: string): string {
    return resolveAgainst(file.startsWith('file://') ? file.slice(7) : file, this.workspace);
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers

function turn(id: string, role: Turn['role'], at: Date | undefined, blocks: Block[]): Turn {
  return at === undefined ? { id, role, blocks } : { id, role, timestamp: at, blocks };
}

/**
 * The tool behind a `tool_call` wrapper: `{tool_id: "tool::<server>::<tool>", arguments}`
 * becomes `@<server>/<tool>`, the name Kiro itself shows. Any other id is used as it is.
 */
function wrappedTool(args: unknown): { name: string; args: unknown } | undefined {
  const id = field(args, 'tool_id');
  if (typeof id !== 'string' || nonEmpty(id) === undefined) return undefined;
  const mcp = /^tool::([^:]+)::(.+)$/.exec(id);
  return { name: mcp ? `@${mcp[1]}/${mcp[2]}` : id, args: field(args, 'arguments') };
}

function withTitle(use: ToolUse, title: string | undefined): ToolUse {
  if (title !== undefined) use.title = title;
  return use;
}

function workspacePaths(meta: JsonObject): string[] {
  const out: string[] = [];
  for (const key of ['workspacePaths', 'rootPaths']) {
    for (const value of asArray(meta[key]) ?? []) {
      if (typeof value === 'string' && value && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

/** The first `user` record's text, reading only as far as needed. */
function firstPrompt(messages: string): string | undefined {
  for (const raw of readLines(messages)) {
    if (raw.indexOf('"user"') < 0) continue;
    const payload = asObject(parseObject(raw.toString('utf8'))?.payload);
    if (payload?.type !== 'user') continue;
    const value = nonEmpty(payload.content);
    if (value) return truncate(value, FIRST_PROMPT_LIMIT);
    if (truthy(payload.images)) return '[Image]';
  }
  return undefined;
}

function baseName(uri: string): string {
  const trimmed = uri.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

function documentName(doc: unknown): string | undefined {
  if (typeof doc === 'string') return baseName(doc) || undefined;
  if (isObject(doc)) {
    for (const key of ['displayName', 'name', 'path', 'uri', 'id']) {
      const value = doc[key];
      if (typeof value === 'string' && value) {
        return ['path', 'uri', 'id'].includes(key) ? baseName(value) : value;
      }
    }
  }
  return undefined;
}

function imageBlock(img: unknown): Block {
  const data = field(img, 'data');
  if (typeof data === 'string') {
    const bytes = b64decode(data);
    if (bytes !== undefined && bytes.length > 0) {
      return image(nonEmpty(field(img, 'mimeType')) ?? 'image/png', bytes);
    }
  }
  return text('[Image not available]');
}

/** JSON text decoded, or the text itself when it isn't JSON. */
function loads(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/**
 * Tool results are plain strings in every observed record. Lists and objects are handled
 * leniently in case that changes.
 */
function resultContent(content: unknown): Block[] {
  if (typeof content === 'string') return content.trim() ? [text(content)] : [];
  if (Array.isArray(content)) {
    const out: Block[] = [];
    for (const item of content) {
      const itemText = field(item, 'text');
      if (typeof itemText === 'string') out.push(text(itemText));
      else if (item !== null) out.push(text(JSON.stringify(item, null, 2)));
    }
    return out;
  }
  if (content === null || content === undefined) return [];
  return [text(JSON.stringify(content, null, 2))];
}
