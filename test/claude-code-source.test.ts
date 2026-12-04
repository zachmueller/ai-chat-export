// Claude Code source: the Python engine's parse and index expectations, carried over unchanged.
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  ClaudeCodeSource,
  RecordFile,
  SessionIndexCache,
  TranscriptParser,
} from '../src/core/sources/claude-code.js';
import * as markup from '../src/core/sources/claude-markup.js';
import type { Conversation, SessionSummary, ToolResult, ToolUse } from './support/core.js';
import {
  allPaths,
  describeTurn,
  describeTurns,
  displayTitle,
  filesWritten,
  refOf,
} from './support/core.js';
import { copyFixture, fixture, tempDir, utc } from './support/fixtures.js';

const PARSE = fixture('claude-code', 'parse');

function parse(name: string, sessionFolder = false): Conversation {
  const parser = new TranscriptParser(sessionFolder ? join(PARSE, name) : undefined);
  return parser.parseFile(join(PARSE, `${name}.jsonl`), name);
}

function tool(conversation: Conversation, turn: number, block = 0): ToolUse {
  const use = conversation.turns[turn]?.blocks[block];
  if (use?.kind !== 'toolUse') throw new Error(`turn ${turn} block ${block} is not a tool call`);
  return use;
}

function resultOf(use: ToolUse): ToolResult {
  if (use.result === undefined) throw new Error(`${use.id} has no result`);
  return use.result;
}

describe('parsing', () => {
  test('basic turns and metadata', () => {
    const c = parse('basic');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Hello there)',
      'assistant: text(Hi! How can I help?)',
      'user: text(Show me a picture) | image(image/png, 8 bytes)',
      'assistant: text(Here it is.)',
    ]);
    expect(c.title).toBe('Greeting and picture');
    expect(c.cwd).toBe('/tmp/demo');
    expect(c.models).toEqual(['claude-opus-5-5', 'claude-fable-5-2']);
    expect(c.turns[1]?.model).toBe('claude-opus-5-5');
    expect(c.gitBranch).toBe('feature/x');
    expect(c.totalCostUsd).toBe(0.42);
    expect(c.startedAt).toEqual(utc('2026-11-15T10:00:01Z'));
    expect(c.updatedAt).toEqual(utc('2026-11-15T10:01:05Z'));
    expect(c.store).toBe('claude-code');
    expect(c.format).toBe('claude-code');
  });

  test('regroups message blocks', () => {
    expect(describeTurns(parse('regroup').turns)).toEqual([
      'user: text(Read two files)',
      'assistant: thinking(Plan, 1500ms) | text(Reading both.) | tool(Read t1 → text(alpha)) | tool(Read t2 → text(beta)) | text(Extra block off path)',
      'assistant: text(Both read.)',
    ]);
  });

  test('pairs tool results by id', () => {
    const c = parse('tools');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Run things)',
      'assistant: tool(Bash b1 → error text(exit 1))',
      'assistant: tool(Read s1 → text(Image read), image(image/jpeg, 8 bytes), text(Loaded tool: WebFetch))',
      'assistant: tool(Bash p1 → no result)',
      'system: notice(interrupted: [Request interrupted by user for tool use])',
      'user: result(text(orphan output))',
      'assistant: text(Done)',
    ]);
    expect(tool(c, 1).input).toEqual({ command: 'false', description: 'Fail' });
  });

  test('reads the human’s answers, plan decisions, and denials (rule 10)', () => {
    const c = parse('ask');
    const rejected =
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ";
    const stop = 'STOP what you are doing and wait for the user to tell you how to proceed.';
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Ask me about the export)',
      'assistant: ask(k1 → answered: YAML ; Go, Rust + Python ; Config file + other "but overridable from the CLI" ; other "Something plainer" + notes "Keep it simple")',
      // The "interrupted for tool use" marker after a shown dismissal is dropped.
      'assistant: ask(k2 → dismissed: -)',
      'user: text(Now plan it)',
      // A shape this version doesn't know stays an ordinary call.
      'assistant: tool(AskUserQuestion k3 → text(answered somehow))',
      'assistant: plan(p1 → approved)',
      'assistant: plan(p2 → rejected "Split it into two steps")',
      'assistant: plan(p3 → rejected)',
      'user: text(Run the commands)',
      `assistant: tool(Bash b1 → error text(${rejected}The user provided the following reason for the rejection:  Not on main)) [approval reject "Not on main"]`,
      // Auto mode refused it, not the human.
      'assistant: tool(Bash b2 → error text(Permission for this tool use was denied by auto mode.))',
      // Stopped while running is an interruption, not a refusal.
      `assistant: tool(Bash b3 → error text(${rejected}${stop} Correction to the text above: this call was stopped while running, not refused before it ran.))`,
      'system: notice(interrupted: [Request interrupted by user])',
      // No denial fields at all: the boilerplate is the fallback.
      `assistant: tool(Bash b4 → error text(${rejected}${stop})) [approval reject]`,
      'user: text(Ask once more)',
      'assistant: ask(k4 → unanswered: -)',
      'assistant: text(Done)',
    ]);

    const first = c.turns[1]?.blocks[0];
    if (first?.kind !== 'ask') throw new Error('not an ask');
    const [format, languages, , layout] = first.questions;
    expect(format?.header).toBe('Format');
    expect(format?.options.map((o) => [o.label, o.chosen])).toEqual([
      ['JSON', false],
      ['YAML', true],
      ['Both', false],
    ]);
    expect(format?.options[1]?.description).toBe('Easier to edit by hand.');
    expect(languages?.multiSelect).toBe(true);
    expect(languages?.answer).toBe('Python, Go, Rust');
    expect(layout?.options[0]?.preview).toBe('+------+\n| nav  |\n+------+');

    const approved = c.turns[5]?.blocks[0];
    if (approved?.kind !== 'plan') throw new Error('not a plan');
    // The plan the human approved, edits included, not the one first proposed.
    expect(approved.plan).toBe('# Plan A\n\nWrite YAML, edited.');
  });

  test('follows the final branch', () => {
    expect(describeTurns(parse('branch').turns)).toEqual([
      'user: text(First question)',
      'assistant: text(Answer one)',
      'user: text(Edited follow-up)',
      'assistant: text(Final answer)',
    ]);
  });

  test('keeps history across compaction', () => {
    const c = parse('compaction');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Start the work)',
      'assistant: text(Working)',
      'system: compaction(auto: This session is being continued from a previous conversation. Summary: did work.)',
      'user: text(Continue please)',
      'assistant: text(Continuing)',
    ]);
    expect(c.title).toBe('Start the work');
  });

  test('compaction with a missing logical parent ends the walk', () => {
    expect(describeTurns(parse('compaction-missing-parent').turns)).toEqual([
      'system: compaction(auto: Summary of lost history.)',
      'user: text(Next step)',
      'assistant: text(Doing it)',
    ]);
  });

  test('attaches subagents and folds task notifications', () => {
    const c = parse('subagent', true);
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Research this)',
      'assistant: tool(Agent T1 → text(Async agent launched successfully.) [subagent ag1 Explore: 3 turns] [completed: Found 3 files.])',
      'assistant: text(Waiting.)',
      'assistant: tool(Agent T2 → text(Done synchronously) [subagent ag2 general-purpose: 2 turns])',
      'system: notice(taskEvent: Monitor event fired)',
      'assistant: text(All done.)',
    ]);
    const result = resultOf(tool(c, 1));
    const sub = result.subagent;
    expect(sub?.description).toBe('Find files');
    expect(sub?.conversation.title).toBe('Find files');
    expect(sub?.conversation.models).toEqual(['claude-haiku-5-5']);
    expect(describeTurns(sub?.conversation.turns ?? [])).toEqual([
      'user: text(Look)',
      'assistant: tool(Grep G1 → text(3 matches))',
      'assistant: text(Found 3 files.)',
    ]);
    expect(result.completions).toStrictEqual([
      {
        taskId: 'ag1',
        status: 'completed',
        summary: 'Agent "Find files" completed',
        result: 'Found 3 files.',
        timestamp: utc('2026-11-15T10:02:00Z'),
      },
    ]);
  });

  test('a forked agent is not nested inside itself', () => {
    const c = parse('fork', true);
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Fork it)',
      'assistant: tool(Agent T3 → text(Forked agent started) [subagent ag3 fork: 4 turns])',
      'assistant: text(Started.)',
    ]);
    expect(describeTurns(resultOf(tool(c, 1)).subagent?.conversation.turns ?? [])).toEqual([
      'user: text(Fork it)',
      'assistant: tool(Agent T3 → text(Forked agent started))',
      'user: text(Continue as the fork)',
      'assistant: text(Fork done)',
    ]);
  });

  test('subagents are optional', () => {
    const result = resultOf(tool(parse('subagent'), 1));
    expect(result.subagent).toBeUndefined();
    expect(result.completions).toHaveLength(1);
  });

  test('slash commands carry their output', () => {
    const c = parse('slash');
    expect(describeTurns(c.turns)).toEqual([
      'user: slash(/model opus → Set model to opus)',
      'system: notice(commandOutput: Orphan output)',
      'user: text(Now a real prompt)',
      'assistant: text(OK)',
    ]);
    expect(c.title).toBe('Now a real prompt');
  });

  test('drops noise and survives bad input', () => {
    const c = parse('noise');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Real question)',
      'assistant: text(Answer)',
      'system: notice(apiRetry: API error, retry 1 of 10: Overloaded)',
      'system: notice(apiError: API Error: 529 Overloaded)',
      'user: text(Try again)',
      'assistant: text(Second answer)',
    ]);
    expect(c.models).toEqual(['claude-opus-5-5']);
    expect(c.cwd).toBe('/tmp/demo');
  });

  test('an empty file gives an empty conversation', () => {
    const c = new TranscriptParser().parse(new RecordFile([], false), 'empty');
    expect(c.turns).toEqual([]);
    expect(c.title).toBe('Untitled session');
  });

  test('queued messages become user turns and queued notifications fold', () => {
    const c = parse('queued');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Refactor the parser)',
      'assistant: tool(Agent Q1 → text(Async agent launched successfully.) [completed: Found 2 parsers.])',
      'assistant: tool(Bash Q2 → text(Build complete))',
      'user: text(Also update the README)',
      'system: notice(taskEvent: Background command "Watch" completed)',
      'assistant: text(Done, and the README is updated.)',
    ]);
    expect(c.turns[3]?.timestamp).toEqual(new Date(utc('2026-11-15T10:00:06Z').getTime() + 500));
  });

  test('persisted output is restored from the session folder', () => {
    expect(describeTurns(parse('persisted', true).turns)).toEqual([
      'user: text(Dump the logs)',
      'assistant: tool(Bash P1 → text(line 1\nline 2\nline 3\nfull log end\n) [saved 31.4KB complete])',
      'assistant: tool(mcp__srv__get P2 → text({"uid":"A","kind":"tool"}), text(second item) [saved 57.2KB complete])',
      'assistant: tool(Bash P3 → text(partial\nout) [saved 12KB preview])',
      'assistant: tool(Bash P4 → text(escape preview) [saved 9KB preview])',
      'assistant: tool(mcp__viewer__render P5 → image(image/png, 8 bytes), text(Rendered the front view))',
      'assistant: text(Logs dumped.)',
    ]);
  });

  test('persisted output falls back to the preview', () => {
    const c = parse('persisted');
    expect(describeTurn(c.turns[1] ?? { id: '', role: 'user', blocks: [] })).toBe(
      'assistant: tool(Bash P1 → text(line 1\nline 2) [saved 31.4KB preview])',
    );
  });

  test('IDE context and fork boilerplate', () => {
    const c = parse('ide');
    expect(describeTurns(c.turns)).toEqual([
      'user: context(Opened in the IDE: /tmp/demo/Sources/App.swift) | context(Selected in the IDE: lines 3–4 of /tmp/demo/Sources/App.swift: let a = 1\nlet b = "<b>2</b>") | text(What does this do?)',
      'assistant: text(It declares two constants.)',
      'user: context(IDE selection: Unrecognized wording) | text(Explain)',
      'assistant: text(Explained.)',
      'user: text(Directive: summarize the module)',
      'assistant: text(Summary.)',
    ]);
    expect(c.title).toBe('What does this do?');
  });

  test('files written from edit tools', () => {
    const lines = [
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        timestamp: '2026-11-15T10:00:00Z',
        message: { content: 'Edit' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        message: {
          id: 'm1',
          content: [
            { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/r/a.py' } },
            { type: 'tool_use', id: 'e2', name: 'Write', input: { file_path: '/r/b.md' } },
            { type: 'tool_use', id: 'e3', name: 'Edit', input: { file_path: '/r/failed.py' } },
            { type: 'tool_use', id: 'e4', name: 'Bash', input: { command: 'echo > /r/c' } },
          ],
        },
      },
      {
        type: 'user',
        uuid: 'u2',
        parentUuid: 'a1',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'e1', content: 'ok' },
            { type: 'tool_result', tool_use_id: 'e3', content: 'nope', is_error: true },
          ],
        },
      },
    ];
    const file = join(tempDir(), 's.jsonl');
    writeFileSync(file, lines.map((x) => JSON.stringify(x)).join('\n'));
    const c = new TranscriptParser().parseFile(file, 's');
    expect(filesWritten(c)).toEqual(['/r/a.py', '/r/b.md']);
  });
});

describe('markup helpers', () => {
  test('persisted output only when it wraps the whole result', () => {
    const wrapped =
      '<persisted-output>\nOutput too large (3KB). Full output saved to: /x/tool-results/a.txt\n\nPreview (first 2KB):\nabc\n</persisted-output>';
    expect(markup.parsePersisted(wrapped)).toEqual({
      size: '3KB',
      path: '/x/tool-results/a.txt',
      preview: 'abc',
    });
    expect(markup.parsePersisted(`let s = "${wrapped}"`)).toBeUndefined();
    expect(markup.parsePersisted(`1\t${wrapped}`)).toBeUndefined();
  });

  test('IDE context only at the start', () => {
    const span =
      '<ide_opened_file>The user opened the file /a.swift in the IDE. This may or may not be related to the current task.</ide_opened_file>';
    const [contexts, rest] = markup.splitIdeContext(`\n${span}\nFix it`);
    expect(contexts.map((c) => c.title)).toEqual(['Opened in the IDE: /a.swift']);
    expect(rest).toBe('\nFix it');
    const quoted = `Why does ${span} show up?`;
    expect(markup.splitIdeContext(quoted)[0]).toEqual([]);
    expect(markup.classify(quoted)).toEqual({ kind: 'prompt', text: quoted });
  });

  test('parses task notification tags', () => {
    const n = markup.parseNotification(
      '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_9</tool-use-id>\n<output-file>/tmp/x</output-file>\n' +
        '<status>failed</status>\n<summary>Background command failed</summary>\n</task-notification>',
    );
    expect(n).toStrictEqual({
      taskId: 'b1',
      toolUseId: 'toolu_9',
      status: 'failed',
      summary: 'Background command failed',
    });
    expect(n.result).toBeUndefined();
    expect(markup.eventText(n)).toBe('Background command failed');
  });
});

describe('index', () => {
  const root = (): string => copyFixture('claude-code', 'index');

  function sessions(
    dir: string,
    cache: SessionIndexCache = new SessionIndexCache(),
  ): [Map<string, SessionSummary>, ClaudeCodeSource] {
    const source = new ClaudeCodeSource({ root: dir, cache });
    return [new Map(source.listSessions().map((s) => [s.sessionId, s])), source];
  }

  function session(dir: string, id: string, cache?: SessionIndexCache): SessionSummary {
    const s = sessions(dir, cache)[0].get(id);
    if (s === undefined) throw new Error(`no session ${id}`);
    return s;
  }

  test('lists sessions from every project', () => {
    const [byId, source] = sessions(root());
    expect([...byId.keys()].sort()).toEqual(
      [
        'a1-multiple-titles',
        'a2-no-title',
        'a3-custom-title',
        'a4-reminder-first',
        'a5-slash-only',
        'a6-malformed',
        'a7-image-only',
        'b1',
      ].sort(),
    );
    const demo = source
      .listSessions()
      .filter((s) => s.cwd === '/tmp/demo-app')
      .map((s) => s.sessionId);
    expect(demo).toEqual([
      'a7-image-only',
      'a6-malformed',
      'a5-slash-only',
      'a4-reminder-first',
      'a3-custom-title',
      'a2-no-title',
      'a1-multiple-titles',
    ]);
    expect(byId.get('b1')?.cwd).toBe('/tmp/my-project');
  });

  test('the last AI title wins', () => {
    const s = session(root(), 'a1-multiple-titles');
    expect(s.title).toBe('Refactor transcript parser');
    expect(s.firstPrompt).toBe('Refactor the parser');
    expect(s.cwd).toBe('/tmp/demo-app');
    expect(allPaths(s)).toEqual(['/tmp/demo-app']);
    expect(s.startedAt).toEqual(utc('2026-11-01T10:00:00Z'));
    expect(s.updatedAt).toEqual(utc('2026-11-01T10:00:05Z'));
    expect(s.sizeBytes).toBe(statSync(s.path).size);
    expect(refOf(s)).toBe('claude-code:a1-multi');
  });

  test('no title falls back to the first prompt', () => {
    const s = session(root(), 'a2-no-title');
    expect(s.title).toBeUndefined();
    expect(s.firstPrompt).toBe('Fix the build\n\nIt fails on CI');
    expect(displayTitle(s)).toBe('Fix the build It fails on CI');
    expect(s.startedAt).toEqual(utc('2026-11-02T09:00:00Z'));
  });

  test('custom title and prompt rules', () => {
    const [byId] = sessions(root());
    expect(byId.get('a3-custom-title')?.title).toBe('Release planning');
    expect(byId.get('a4-reminder-first')?.firstPrompt).toBe('What does this function do?');
    expect(byId.get('a5-slash-only')?.firstPrompt).toBe('/release v2');
    expect(byId.get('a5-slash-only')?.updatedAt).toEqual(utc('2026-11-05T07:00:09Z'));
    expect(byId.get('a6-malformed')?.firstPrompt).toBe('Survives bad lines');
    expect(byId.get('a6-malformed')?.startedAt).toEqual(utc('2026-11-06T06:00:00Z'));
    expect(byId.get('a7-image-only')?.firstPrompt).toBe('[Image]');
  });

  test('the source loads a conversation with its subagent directory', () => {
    const dir = root();
    const [, source] = sessions(dir);
    const c = source.load(session(dir, 'a1-multiple-titles'));
    expect(c.title).toBe('Refactor transcript parser');
    expect(describeTurns(c.turns)).toEqual([
      'user: text(Refactor the parser)',
      'assistant: text(Sure.)',
    ]);
  });

  test('the cache reuses a summary until the file changes', () => {
    const dir = root();
    const cachePath = join(tempDir(), 'cache', 'session-index.json');
    const original = session(dir, 'a1-multiple-titles', new SessionIndexCache(cachePath));
    const st = statSync(original.path);

    const cache = new SessionIndexCache(cachePath);
    const planted = new SessionIndexCache();
    planted.entries = cache.entries;
    original.title = 'From cache';
    planted.put(original, st.mtimeMs, st.size);
    expect(session(dir, 'a1-multiple-titles', planted).title).toBe('From cache');

    appendFileSync(original.path, '\n{"type":"ai-title","aiTitle":"Updated title"}\n');
    expect(session(dir, 'a1-multiple-titles', planted).title).toBe('Updated title');
  });

  test('the cache discards other versions and corrupt files', () => {
    const cachePath = join(tempDir(), 'cache', 'session-index.json');
    sessions(root(), new SessionIndexCache(cachePath));
    const stored = JSON.parse(readFileSync(cachePath, 'utf8')) as {
      formatVersion: number;
      entries: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(stored.entries['claude-code'] ?? {})).toHaveLength(8);
    stored.formatVersion = SessionIndexCache.FORMAT_VERSION + 1;
    writeFileSync(cachePath, JSON.stringify(stored));
    expect(new SessionIndexCache(cachePath).entries).toEqual({});
    writeFileSync(cachePath, '{ not json');
    expect(new SessionIndexCache(cachePath).entries).toEqual({});
  });

  test('the cache prunes deleted sessions', () => {
    const dir = root();
    const cache = new SessionIndexCache();
    const [byId] = sessions(dir, cache);
    const gone = byId.get('a2-no-title')?.path ?? '';
    rmSync(gone);
    expect(sessions(dir, cache)[0].size).toBe(7);
    expect(cache.entries['claude-code']?.[gone]).toBeUndefined();
  });

  test('a missing root is unavailable', () => {
    const source = new ClaudeCodeSource({
      root: join(tempDir(), 'nope'),
      cache: new SessionIndexCache(),
    });
    expect(source.available()).toBe(false);
    expect(source.listSessions()).toEqual([]);
  });

  // Not in the Python engine, which had one store per format.
  test('a named store labels its sessions and keeps its own cache entries', () => {
    const dir = root();
    const cachePath = join(tempDir(), 'session-index.json');
    // Both read the (empty) cache before either saves, as two stores in one process do.
    const work = new ClaudeCodeSource({ store: 'claude-work', root: dir, cachePath });
    const personal = new ClaudeCodeSource({ root: dir, cachePath });
    const [first] = work.listSessions();
    if (first === undefined) throw new Error('no sessions');
    expect(first.store).toBe('claude-work');
    expect(refOf(first)).toMatch(/^claude-work:/);
    expect(work.load(first).store).toBe('claude-work');

    expect(personal.listSessions()).toHaveLength(8);
    const fresh = new SessionIndexCache(cachePath);
    expect(Object.keys(fresh.entries['claude-work'] ?? {})).toHaveLength(8);
    expect(Object.keys(fresh.entries['claude-code'] ?? {})).toHaveLength(8);
  });
});

describe('untrusted agent ids', () => {
  test('never opens a subagent file outside subagents/', () => {
    const dir = tempDir();
    const session = join(dir, 's');
    mkdirSync(join(session, 'subagents', 'agent-x'), { recursive: true });
    // Where `subagents/agent-x/../../../outside.jsonl` would land without the id check.
    writeFileSync(
      join(dir, 'outside.jsonl'),
      `${JSON.stringify({ type: 'user', uuid: 'o1', parentUuid: null, isSidechain: true, timestamp: '2026-11-15T10:00:00.000Z', message: { role: 'user', content: 'outside' } })}\n`,
    );
    const records = [
      {
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        isSidechain: false,
        timestamp: '2026-11-15T10:00:00.000Z',
        cwd: '/tmp/demo',
        message: { role: 'user', content: 'Go' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        isSidechain: false,
        timestamp: '2026-11-15T10:00:01.000Z',
        apiBlockIndex: 0,
        message: {
          id: 'm1',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'tool_use', id: 'T1', name: 'Agent', input: { description: 'x' } }],
        },
      },
      {
        type: 'user',
        uuid: 'r1',
        parentUuid: 'a1',
        isSidechain: false,
        timestamp: '2026-11-15T10:00:02.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'T1', content: 'launched' }],
        },
        toolUseResult: { agentId: 'x/../../../outside' },
      },
    ];
    const file = join(dir, 's.jsonl');
    writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    const c = new TranscriptParser(session).parseFile(file, 's');
    const use = c.turns[1]?.blocks[0];
    expect(use?.kind).toBe('toolUse');
    expect(use?.kind === 'toolUse' && use.result?.subagent).toBeFalsy();
  });

  test('shows broken base64 image data as unavailable, like the Python engine', () => {
    const dir = tempDir();
    const file = join(dir, 's.jsonl');
    const record = {
      type: 'user',
      uuid: 'u1',
      parentUuid: null,
      isSidechain: false,
      timestamp: '2026-11-15T10:00:00.000Z',
      message: {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo' },
          },
        ],
      },
    };
    writeFileSync(file, `${JSON.stringify(record)}\n`);
    expect(describeTurns(new TranscriptParser().parseFile(file, 's').turns)).toEqual([
      'user: text([Image not available])',
    ]);
  });
});
