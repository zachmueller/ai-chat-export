// Kiro v3 source (docs/transcript-formats.md "Kiro v3"). The fixtures in fixtures/kiro-v3/ are
// scrubbed scratch-repo sessions: sess_2a05a1d7 is a Kiro CLI v3 session, sess_08069dec an
// interactive Kiro IDE session.

import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { b64decode, normpath, readLines, resolveAgainst } from '../src/core/sources/common.js';
import { oneLine } from '../src/core/render/tool-summary.js';
import { KiroV3Source } from '../src/core/sources/kiro-v3.js';
import {
  context,
  describeBlock,
  describeTurn,
  describeTurns,
  filesWritten,
  iterToolUses,
  notice,
  refOf,
  text,
  thinking,
  userTurnCount,
  type Conversation,
  type SessionSummary,
  type ToolUse,
  type Turn,
} from './support/core.js';
import { copyFixture, SAMPLE_REPO, tempDir, utc } from './support/fixtures.js';

const WORKSPACE = '9dad1e4e08b0b11c';
const CLI = 'sess_2a05a1d7-21a3-41af-a054-ef1c060d4cf4';
const IDE = 'sess_08069dec-e2cb-4646-b32b-637bf29cdc65';
const REPO = SAMPLE_REPO;

let root: string;

beforeEach(() => {
  // A writable copy of the fixture store.
  root = copyFixture('kiro-v3');
});

const indexPath = (): string => join(root, WORKSPACE, '.index', 'index.json');

interface Index {
  dirMtimeMs: number;
  entries: { id: string; title: string }[];
}

const readIndex = (): Index => JSON.parse(readFileSync(indexPath(), 'utf8')) as Index;

/** Make the folder's mtime match the index's `dirMtimeMs`, so the index counts as fresh. */
function freshIndex(): void {
  const recorded = readIndex().dirMtimeMs / 1000;
  utimesSync(join(root, WORKSPACE), recorded, recorded);
}

function sessions(): Map<string, SessionSummary> {
  return new Map(new KiroV3Source({ root }).listSessions().map((s) => [s.sessionId, s]));
}

function get<K, V>(map: Map<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`missing ${String(key)}`);
  return value;
}

function load(sessionId: string): { source: KiroV3Source; c: Conversation } {
  const source = new KiroV3Source({ root });
  return { source, c: source.load(get(sessions(), sessionId)) };
}

const short = (turn: Turn, limit = 90): string => describeTurn(turn).slice(0, limit);

function turnAt(c: Conversation, index: number): Turn {
  const turn = c.turns.at(index);
  if (turn === undefined) throw new Error(`no turn ${index}`);
  return turn;
}

function usesById(c: Conversation): Map<string, ToolUse> {
  return new Map([...iterToolUses(c)].map((u) => [u.id, u]));
}

function firstText(blocks: readonly { kind: string }[] | undefined): string {
  const block = blocks?.[0];
  if (block === undefined || !('text' in block) || typeof block.text !== 'string') {
    throw new Error('no text block');
  }
  return block.text;
}

const toolUses = (turn: Turn): ToolUse[] =>
  turn.blocks.filter((b): b is ToolUse => b.kind === 'toolUse');

// ---------------------------------------------------------------------------------------------
// Listing

describe('listing', () => {
  it('is available, and a missing root lists nothing', () => {
    expect(new KiroV3Source({ root }).available()).toBe(true);
    const nope = join(tempDir(), 'nope');
    expect(new KiroV3Source({ root: nope }).available()).toBe(false);
    expect(new KiroV3Source({ root: nope }).listSessions()).toEqual([]);
  });

  it('lists sessions newest first with paths, titles and times', () => {
    const listed = new KiroV3Source({ root }).listSessions();
    expect(listed.map((s) => s.sessionId)).toEqual([IDE, CLI]);
    const [ide, cli] = listed as [SessionSummary, SessionSummary];
    expect(ide.store).toBe('kiro-v3');
    expect(ide.format).toBe('kiro-v3');
    expect(refOf(ide)).toBe('kiro-v3:08069dec');
    expect(ide.title).toBe('Deep Repository Analysis and Key Findings');
    expect(cli.title).toBe('Explain add() Function In calc.py');
    // Paths come from workspacePaths / rootPaths, never from the hashed folder name.
    expect(ide.cwd).toBe(REPO);
    expect(ide.paths).toEqual([REPO]);
    expect(ide.gitBranch).toBeUndefined();
    expect(ide.startedAt).toEqual(utc('2026-11-26T07:26:46.069Z'));
    expect(ide.updatedAt).toEqual(utc('2026-11-26T07:33:49.697Z'));
    expect(cli.firstPrompt).toBe('What does add() in calc.py do? One sentence, no edits.');
    expect(ide.firstPrompt?.startsWith("I'm trying to test a few things here in Kiro IDE.")).toBe(
      true,
    );
    expect(ide.path).toBe(join(root, WORKSPACE, IDE));
    expect(ide.sizeBytes).toBeGreaterThan(cli.sizeBytes);
    expect(cli.sizeBytes).toBeGreaterThan(0);
  });

  it('uses a fresh index', () => {
    const index = readIndex();
    index.entries[0]!.title = 'Title from the index';
    writeFileSync(indexPath(), JSON.stringify(index));
    freshIndex();
    expect(get(sessions(), CLI).title).toBe('Title from the index');
  });

  it.each(['stale', 'garbled', 'missing'])('falls back to session.json when %s', (damage) => {
    const workspace = join(root, WORKSPACE);
    const index = readIndex();
    index.entries[0]!.title = 'Title from the index';
    writeFileSync(indexPath(), JSON.stringify(index));
    freshIndex();
    if (damage === 'stale') {
      const later = index.dirMtimeMs / 1000 + 60;
      utimesSync(workspace, later, later);
    } else if (damage === 'garbled') {
      writeFileSync(indexPath(), '{ not json');
    } else {
      rmSync(join(workspace, '.index'), { recursive: true });
    }
    const listed = sessions();
    expect(new Set(listed.keys())).toEqual(new Set([CLI, IDE]));
    expect(get(listed, CLI).title).toBe('Explain add() Function In calc.py');
    expect(get(listed, CLI).paths).toEqual([REPO]);
  });

  it('lists a session missing from the index from its session.json', () => {
    const index = readIndex();
    index.entries = index.entries.filter((e) => e.id !== IDE);
    writeFileSync(indexPath(), JSON.stringify(index));
    freshIndex();
    expect(get(sessions(), IDE).title).toBe('Deep Repository Analysis and Key Findings');
  });

  it('never decodes the folder hash as a path', () => {
    renameSync(join(root, WORKSPACE), join(root, '0000000000000000'));
    const cwds = new Set(new KiroV3Source({ root }).listSessions().map((s) => s.cwd));
    expect(cwds).toEqual(new Set([REPO]));
  });

  it('does not treat the Kiro CLI v2 store as a workspace', () => {
    mkdirSync(join(root, 'cli', 'sess_not-a-v3-session'), { recursive: true });
    expect(new Set(sessions().keys())).toEqual(new Set([CLI, IDE]));
  });
});

// ---------------------------------------------------------------------------------------------
// The CLI v3 session: a question, then an edit and a commit on resume

describe('CLI v3 session', () => {
  it('has the expected turns', () => {
    const { source, c } = load(CLI);
    expect(c.store).toBe('kiro-v3');
    expect(c.format).toBe('kiro-v3');
    expect(c.title).toBe('Explain add() Function In calc.py');
    expect(c.cwd).toBe(REPO);
    expect(c.paths).toEqual([REPO]);
    expect(c.gitBranch).toBeUndefined();
    expect(c.models).toEqual(['auto']);
    expect(c.startedAt).toEqual(utc('2026-11-26T07:21:06.196Z'));
    expect(c.updatedAt).toEqual(utc('2026-11-26T07:21:45.530Z'));
    expect(c.turns.map((t) => short(t, 48))).toEqual(
      [
        'user: text(What does add() in calc.py do? One sentence, no edits.) | c',
        'assistant: thinking(, nil) | tool(execute_bash toolu_bdrk_01NeUu6iC6S5',
        'assistant: thinking(, nil) | tool(execute_bash toolu_bdrk_01XmZVq5szE4',
        'assistant: thinking(, nil) | text(`add(a, b)` in `calc.py` returns `a +',
        'user: text(Add a short docstring to add(), then commit only calc.py wi',
        'assistant: thinking(, nil) | tool(str_replace toolu_bdrk_01YCC12DkMD1P',
        'assistant: thinking(, nil) | tool(execute_bash toolu_bdrk_01KXL8UZTEGL',
        'assistant: thinking(, nil) | text(I added the docstring `"""Return th',
      ].map((e) => e.slice(0, 48)),
    );
    expect(userTurnCount(c)).toBe(2);
    expect(Object.fromEntries(source.unknownTypes)).toEqual({});
  });

  it('has steering and reasoning', () => {
    const { c } = load(CLI);
    expect(turnAt(c, 0).blocks[1]).toEqual(context('Steering: product.md, tech.md'));
    // Reasoning has a placeholder only, and is written after its message: it leads the turn.
    expect(turnAt(c, 1).blocks[0]).toEqual(thinking(''));
    expect(turnAt(c, 1).timestamp).toEqual(utc('2026-11-26T07:21:10.178Z'));
  });

  it('has an edit, a commit, and approvals', () => {
    const { c } = load(CLI);
    const uses = usesById(c);
    const edit = get(uses, 'toolu_bdrk_01YCC12DkMD1PaChUWDMcK4V');
    expect(edit.name).toBe('str_replace');
    expect(edit.title).toBe('Replace in File');
    expect((edit.input as { path: string }).path).toBe(`${REPO}/calc.py`);
    expect(edit.filesWritten).toEqual([`${REPO}/calc.py`]);
    expect(edit.approval).toBe('accept'); // matched on the bare toolCallId
    const commit = get(uses, 'toolu_bdrk_01KXL8UZTEGLrLUYmiA13783');
    expect(commit.approval).toBe('accept'); // matched through the run_command_ prefix
    expect(firstText(commit.result?.content)).toContain(
      '[feature/sample-chats 6306e0b] Docstring for add',
    );
    expect(commit.result?.isError).toBe(false);
    expect(filesWritten(c)).toEqual([`${REPO}/calc.py`]);
    // Same turn: the edit and the status check share one response message.
    expect(turnAt(c, 5).blocks.map((b) => describeBlock(b).slice(0, 24))).toEqual([
      'thinking(, nil)',
      'tool(str_replace toolu_b',
      'tool(execute_bash toolu_',
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// The IDE session

describe('IDE session', () => {
  it('has the expected shape', () => {
    const { source, c } = load(IDE);
    expect(c.turns.map((t) => t.role)).toEqual([
      'user',
      'system',
      'user',
      'assistant',
      'assistant',
      'assistant',
      'assistant',
      'assistant',
      'assistant',
      'user',
      'assistant',
      'assistant',
      'system',
      'user',
      'assistant',
      'system',
      'assistant',
    ]);
    expect(userTurnCount(c)).toBe(4);
    expect(Object.fromEntries(source.unknownTypes)).toEqual({});
  });

  it('has a pasted image and a cancelled turn', () => {
    const { c } = load(IDE);
    const first = turnAt(c, 0);
    expect(first.blocks[0]?.kind).toBe('text');
    const img = first.blocks[1];
    if (img?.kind !== 'image') throw new Error('expected an image');
    expect(img.mediaType).toBe('image/png');
    expect([...img.data.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]); // \x89PNG
    // A message sent mid-turn cancels the running turn: partial work, Interrupted, new turn.
    expect(describeTurn(turnAt(c, 1))).toBe('system: notice(interrupted: Interrupted)');
    expect(describeTurn(turnAt(c, 2))).toBe(
      'user: text(Be sure to just share your findings here in the chat. Do NOT write or make any edits.)',
    );
  });

  it('marks a failed shell command as an error', () => {
    const { c } = load(IDE);
    const uses = usesById(c);
    const failed = get(uses, 'toolu_bdrk_018kWhzGRR191KydYvkbgRiT');
    expect(failed.result?.isError).toBe(true);
    expect(failed.title).toBe('Run Command');
    expect((failed.input as { description: string }).description).toBe(
      'Check reflog, history details, hooks, and Kiro config',
    );
    expect(get(uses, 'toolu_bdrk_01F6UtHFdZdXwhj4ATnEVhgm').result?.isError).toBe(false);
  });

  it('has parallel subagents', () => {
    const { c } = load(IDE);
    const subs = toolUses(turnAt(c, 10));
    expect(subs.map((s) => s.name)).toEqual(['invoke_sub_agent', 'invoke_sub_agent']);
    const [cancelled, done] = subs as [ToolUse, ToolUse];
    expect(cancelled.id).toBe('fc527e76-eff0-46bb-9f67-e0079d7aed04');
    expect(cancelled.result?.isError).toBe(true);
    expect(cancelled.result?.content).toEqual([text('Sub-agent execution was cancelled')]);
    expect(done.result?.isError).toBe(false);
    expect(firstText(done.result?.content).startsWith('The repo is small and clean')).toBe(true);
    expect(typeof cancelled.input === 'object' && !Array.isArray(cancelled.input)).toBe(true);
    expect(cancelled.input).not.toBeNull();

    const sub = cancelled.result?.subagent;
    if (sub === undefined) throw new Error('expected a subagent');
    expect(sub.agentId).toBe(cancelled.id);
    expect(sub.agentType).toBe('general-task-execution');
    expect(sub.description?.startsWith('Deep-dive into the code behavior of calc.py')).toBe(true);
    expect(sub.conversation.title).toBe(sub.description);
    // The subagent log has no user record: its first turn is the sub_agent_start prompt.
    const first = turnAt(sub.conversation, 0);
    expect(first.role).toBe('user');
    expect(firstText(first.blocks).startsWith('Investigate the Python module')).toBe(true);
    expect(first.blocks[1]).toEqual(context('Steering: product.md, tech.md'));
    expect(sub.conversation.turns.map((t) => t.role)).toEqual([
      'user',
      ...Array<string>(5).fill('assistant'),
    ]);
    const lastBlocks = turnAt(sub.conversation, -1).blocks;
    expect(firstText(lastBlocks.slice(-1)).startsWith('I made no changes.')).toBe(true);

    // Three parallel calls in one message of the second subagent.
    const second = done.result?.subagent?.conversation;
    if (second === undefined) throw new Error('expected a second subagent');
    expect(turnAt(second, 1).blocks.map((b) => describeBlock(b).slice(0, 40))).toEqual([
      'thinking(, nil)',
      'tool(execute_bash toolu_bdrk_01Ai5uL6SQd',
      'tool(execute_bash toolu_bdrk_01U98VkNX33',
      'tool(execute_bash toolu_bdrk_01GENQzttUK',
    ]);
    // Then the turn was cancelled by the next message.
    expect(describeTurn(turnAt(c, 12))).toBe('system: notice(interrupted: Interrupted)');
  });

  it('takes subagent approvals from the parent log', () => {
    const { c } = load(IDE);
    const subUses: ToolUse[] = [];
    for (const use of iterToolUses(c, { intoSubagents: true })) {
      const conversation = use.result?.subagent?.conversation;
      if (use.name === 'invoke_sub_agent' && conversation !== undefined) {
        subUses.push(...iterToolUses(conversation));
      }
    }
    expect(subUses).toHaveLength(9);
    expect(new Set(subUses.map((u) => u.approval))).toEqual(new Set(['accept']));
    expect(subUses.every((u) => u.name === 'execute_bash')).toBe(true);
  });

  it('has an fs_write and a turn-level approval', () => {
    const { c } = load(IDE);
    const write = turnAt(c, 14).blocks[1];
    if (write?.kind !== 'toolUse') throw new Error('expected a tool use');
    expect(write.name).toBe('fs_write');
    expect(write.filesWritten).toEqual([`${REPO}/DESIGN.md`]);
    expect(write.title).toBe('Write File');
    // The turn-level "Review changes" approval is tied to no call.
    expect(write.approval).toBeUndefined();
    expect(turnAt(c, 15).blocks).toEqual([notice('approval', 'Changes accepted')]);
    expect(firstText(turnAt(c, 16).blocks.slice(-1)).startsWith("I've written `DESIGN.md`")).toBe(
      true,
    );
    expect(filesWritten(c)).toEqual([`${REPO}/DESIGN.md`]);
  });
});

// ---------------------------------------------------------------------------------------------
// Robustness

describe('MCP tools loaded on demand', () => {
  // Hand-written after sessions from kiro-cli 3.8.1 and Kiro IDE 1.5.49 (docs/transcript-formats.md).
  const SESSION = 'sess_6f3a9c1e-2b4d-4e7a-8c15-0d9e7b2a4f31';

  function loadMcp(edit?: (log: string) => void): { source: KiroV3Source; c: Conversation } {
    const store = copyFixture('kiro-v3-mcp');
    edit?.(join(store, '5b7e1c2a9d403f68', SESSION, 'messages.jsonl'));
    const source = new KiroV3Source({ root: store });
    const [summary] = source.listSessions();
    if (summary === undefined) throw new Error('no session');
    return { source, c: source.load(summary) };
  }

  it('shows the tool behind a tool_call wrapper, with its own arguments', () => {
    const { source, c } = loadMcp();
    const uses = [...iterToolUses(c)];
    expect(uses.map((u) => u.name)).toEqual([
      'load_resource',
      '@ai-chat-export/find_sessions',
      '@ai-chat-export/deliver_bundle',
    ]);
    expect(uses[1]?.input).toEqual({ repo_path: '/home/user/project', change: {} });
    expect(uses[1]?.title).toBeUndefined();
    expect(uses[1]?.result?.isError).toBe(false);
    expect(uses[2]?.result?.isError).toBe(true);
    expect(uses.map((u) => oneLine(u))).toEqual([
      'tool::ai-chat-export::find_sessions',
      undefined,
      undefined,
    ]);
    expect(source.unknownTypes.size).toBe(0);
    expect(userTurnCount(c)).toBe(1);
  });

  it('keeps a wrapper that names no tool as it was recorded', () => {
    const { c } = loadMcp((log) => {
      const odd = {
        id: 'odd-call',
        timestamp: '2026-12-03T09:00:13.000Z',
        payload: {
          type: 'tool_call',
          toolCallId: 'odd',
          toolName: 'tool_call',
          args: { arguments: { x: 1 } },
          title: 'Tool Call',
        },
      };
      const other = {
        id: 'other-call',
        timestamp: '2026-12-03T09:00:14.000Z',
        payload: {
          type: 'tool_call',
          toolCallId: 'other',
          toolName: 'tool_call',
          args: { tool_id: 'builtin.search', arguments: { query: 'parser' } },
          title: 'Tool Call',
        },
      };
      writeFileSync(
        log,
        `${readFileSync(log, 'utf8')}${JSON.stringify(odd)}\n${JSON.stringify(other)}\n`,
      );
    });
    const uses = usesById(c);
    expect(get(uses, 'odd')).toMatchObject({
      name: 'tool_call',
      title: 'Tool Call',
      input: { arguments: { x: 1 } },
    });
    expect(get(uses, 'other')).toMatchObject({
      name: 'builtin.search',
      input: { query: 'parser' },
    });
  });
});

describe('questions and decisions', () => {
  // Hand-written after a Kiro IDE 1.6.42 spec session and kiro-cli 3.8.2 (docs/transcript-formats.md).
  function loadAsk(): { source: KiroV3Source; c: Conversation } {
    const source = new KiroV3Source({ root: copyFixture('kiro-v3-ask') });
    const [summary] = source.listSessions();
    if (summary === undefined) throw new Error('no session');
    return { source, c: source.load(summary) };
  }

  it('reads questions, answers, denials, and a resumed response', () => {
    const { source, c } = loadAsk();
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Create a spec for a to-do CLI.)',
      'assistant: thinking(, nil) | ask(toolu_bdrk_01Question0001 → answered: Build a Feature) | ask(toolu_bdrk_01Question0002 → answered: Technical Design [High-Level Design]) | ask(toolu_bdrk_01Question0003 → answered: other "Rust, please") | ask(toolu_bdrk_01Question0004 → dismissed: -) | ask(toolu_bdrk_01Question0005 → unanswered: -)',
      'assistant: tool(execute_bash t1 → error text(Output:\nThe user rejected this tool call.\n\nExit Code: -1)) [approval reject] | tool(execute_bash t2 → text(Output:\nnote.txt\n\nExit Code: 0)) [approval always-accept]',
      // Kiro's own "continue" row is not a prompt.
      'system: notice(interrupted: Response interrupted; Kiro resumed it)',
      'assistant: text(The spec is written.)',
    ]);
    expect(userTurnCount(c)).toBe(1);
    expect(source.unknownTypes.size).toBe(0);

    const second = c.turns[1]?.blocks[2];
    if (second?.kind !== 'ask') throw new Error('not an ask');
    const design = second.questions[0]?.options[1];
    expect(design?.chosen).toBe(true);
    expect(design?.subOptionsLabel).toBe('Select the artifacts to include:');
    expect(design?.subOptions?.map((s) => [s.label, s.chosen])).toEqual([
      ['High-Level Design', true],
      ['Low-Level Design', false],
    ]);
    const first = c.turns[1]?.blocks[1];
    if (first?.kind !== 'ask') throw new Error('not an ask');
    expect(first.questions[0]?.text).toBe('**Is this a new feature or a bug fix?**');
    expect(first.questions[0]?.options[0]).toMatchObject({ recommended: true, chosen: true });
  });
});

describe('robustness', () => {
  it('skips malformed lines and unknown payloads', () => {
    const log = join(root, WORKSPACE, CLI, 'messages.jsonl');
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    lines.splice(
      1,
      0,
      '{ this is not json',
      JSON.stringify({
        id: 'x',
        timestamp: '2026-11-26T07:21:06.300Z',
        payload: { type: 'compaction_marker', summary: '?' },
      }),
      JSON.stringify({ id: 'y', payload: 'not an object' }),
      '[1, 2]',
    );
    writeFileSync(log, `${lines.join('\n')}\n`);
    const { source, c } = load(CLI);
    expect(Object.fromEntries(source.unknownTypes)).toEqual({ compaction_marker: 1 });
    expect(c.turns).toHaveLength(8);
    expect(turnAt(c, 0).blocks[0]).toEqual(
      text('What does add() in calc.py do? One sentence, no edits.'),
    );
  });

  it('keeps an orphan result, and survives a missing subagent file', () => {
    const session = join(root, WORKSPACE, IDE);
    rmSync(join(session, 'sub-executions'), { recursive: true });
    const log = join(session, 'messages.jsonl');
    const orphan = {
      id: 'orphan-result',
      timestamp: '2026-11-26T07:34:00.000Z',
      payload: { type: 'tool_result', toolCallId: 'never-called', content: 'stray', success: true },
    };
    writeFileSync(log, `${readFileSync(log, 'utf8')}${JSON.stringify(orphan)}\n`);
    const { c } = load(IDE);
    const subs = toolUses(turnAt(c, 10));
    expect(subs.every((s) => s.result !== undefined && s.result.subagent === undefined)).toBe(true);
    expect(subs[0]?.result?.isError).toBe(true); // the complete record still gives the result
    expect(describeTurn(turnAt(c, -1)).endsWith('result(text(stray))')).toBe(true);
  });

  it('does not count a failed edit as a write (unlike the Python engine)', () => {
    const log = join(root, WORKSPACE, CLI, 'messages.jsonl');
    const records = [
      {
        id: 'failed-call',
        timestamp: '2026-11-26T08:00:00.000Z',
        payload: {
          type: 'tool_call',
          toolCallId: 'tc-failed',
          toolName: 'str_replace',
          args: { path: `${REPO}/never.py`, oldStr: 'a', newStr: 'b' },
        },
      },
      {
        id: 'failed-result',
        timestamp: '2026-11-26T08:00:01.000Z',
        payload: {
          type: 'tool_result',
          toolCallId: 'tc-failed',
          content: 'no match',
          success: false,
          status: 'failed',
          kind: 'edit',
          filePath: `${REPO}/never.py`,
        },
      },
    ];
    writeFileSync(
      log,
      `${readFileSync(log, 'utf8')}${records.map((r) => JSON.stringify(r)).join('\n')}\n`,
    );
    const { c } = load(CLI);
    const failed = [...iterToolUses(c)].find((u) => u.id === 'tc-failed');
    expect(failed?.result?.isError).toBe(true);
    expect(failed?.filesWritten).toEqual([]);
    expect(filesWritten(c)).toEqual([`${REPO}/calc.py`]);
  });

  it('never opens a subagent file outside sub-executions/', () => {
    const session = join(root, WORKSPACE, CLI);
    writeFileSync(
      join(session, 'evil.jsonl'),
      `${JSON.stringify({ id: 'x', payload: { type: 'assistant', operationType: 'Say', content: 'outside' } })}\n`,
    );
    const start = {
      id: 'evil-start',
      timestamp: '2026-11-26T08:00:00.000Z',
      payload: {
        type: 'sub_agent_start',
        subSessionId: '../evil',
        subAgentName: 'general-task-execution',
        prompt: 'p',
      },
    };
    const log = join(session, 'messages.jsonl');
    writeFileSync(log, `${readFileSync(log, 'utf8')}${JSON.stringify(start)}\n`);
    const { c } = load(CLI);
    const use = [...iterToolUses(c)].find((u) => u.id === '../evil');
    expect(use).toBeDefined();
    expect(use?.result?.subagent).toBeUndefined();
  });

  it('handles an empty session folder', () => {
    mkdirSync(join(root, WORKSPACE, 'sess_00000000-empty'));
    const listed = get(sessions(), 'sess_00000000-empty');
    expect(listed.title).toBeUndefined();
    expect(listed.firstPrompt).toBeUndefined();
    expect(listed.cwd).toBeUndefined();
    const c = new KiroV3Source({ root }).load(listed);
    expect(c.turns).toEqual([]);
    expect(c.title).toBe('Untitled session');
  });

  it('describes every fixture', () => {
    for (const summary of new KiroV3Source({ root }).listSessions()) {
      expect(describeTurns(new KiroV3Source({ root }).load(summary).turns).length).toBeGreaterThan(
        0,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Shared helpers that stand in for Python behavior (expectations computed with CPython)

describe('sources/common', () => {
  const decoded = (s: string): string | undefined => {
    const bytes = b64decode(s);
    return bytes === undefined ? undefined : Buffer.from(bytes).toString('latin1');
  };

  it('decodes base64 like b64decode(validate=False)', () => {
    expect(decoded('aGVsbG8=')).toBe('hello');
    expect(decoded('aGVsbA==')).toBe('hell');
    expect(decoded('aGVs\nbG8=')).toBe('hello');
    expect(decoded('aGVsbG8=junk')).toBe('hello'); // a complete pad sequence ends the data
    expect(decoded('aG=VsbG8=')).toBe('hello'); // an early pad is skipped
    expect(decoded('=aGVsbG8=')).toBe('hello');
    expect(decoded('aGV-sb_G8=')).toBe('hello'); // url-safe characters are skipped, not decoded
    expect(decoded('aGVsbA==aGk=')).toBe('hell');
    expect(decoded('')).toBe('');
    expect(decoded('====')).toBe('');
    // Errors: bad padding, a dangling character, non-ASCII text.
    for (const bad of ['aGVsbG8', 'aGVsbA', 'aGVsbA=', 'a', 'aGVsbG8hé']) {
      expect(decoded(bad)).toBeUndefined();
    }
  });

  it('normalizes paths like posixpath.normpath', () => {
    expect(normpath('/a/b/')).toBe('/a/b');
    expect(normpath('//a/./b')).toBe('//a/b');
    expect(normpath('///a')).toBe('/a');
    expect(normpath('a/../..')).toBe('..');
    expect(normpath('/ws/x/../y/')).toBe('/ws/y');
    expect(normpath('.')).toBe('.');
    expect(resolveAgainst('src/../calc.py', REPO)).toBe(`${REPO}/calc.py`);
    expect(resolveAgainst('/abs/x.py', REPO)).toBe('/abs/x.py');
    expect(resolveAgainst('x.py', undefined)).toBe('x.py');
  });

  it('reads lines across chunk boundaries', () => {
    const file = join(tempDir(), 'lines.txt');
    writeFileSync(file, 'one\ntwo-is-longer\n\nthree');
    const lines = [...readLines(file, 4)].map((b) => b.toString('utf8'));
    expect(lines).toEqual(['one', 'two-is-longer', '', 'three']);
    expect([...readLines(join(tempDir(), 'missing'))]).toEqual([]);
  });
});
