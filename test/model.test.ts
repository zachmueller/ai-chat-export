import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allPaths,
  collapseWhitespace,
  context,
  conversationForTest,
  describeBlock,
  describeTurns,
  displayTitle,
  filesWritten,
  findSession,
  image,
  imageCount,
  iso,
  isHumanTurn,
  iterBlocks,
  iterJsonl,
  LoadedFile,
  notice,
  numberedPrompts,
  parseTimestamp,
  prettyJson,
  promptOutline,
  promptText,
  refOf,
  resultText,
  SessionNotFound,
  shortId,
  slashCommand,
  text,
  thinking,
  toolResult,
  toolUse,
  truncate,
  userTurnCount,
  type JsonlStats,
  type SessionSummary,
  type TranscriptSource,
  type Turn,
} from './support/core.js';
import { tempDir, utc } from './support/fixtures.js';

describe('helpers', () => {
  it('shortens ids and builds refs', () => {
    expect(shortId('sess_2a05a1d7-21a3')).toBe('2a05a1d7');
    expect(shortId('0e75e567-aaaa')).toBe('0e75e567');
    expect(refOf({ store: 'claude-work', sessionId: '0e75e567-aaaa' })).toBe(
      'claude-work:0e75e567',
    );
  });

  it('collapses whitespace like Python split/join', () => {
    expect(collapseWhitespace('  a\n\tb   c  d ')).toBe('a b c d');
  });

  it('truncates by code point, ending in an ellipsis', () => {
    expect(truncate('hello', 5)).toBe('hello');
    expect(truncate('hello world', 6)).toBe('hello…');
    expect(truncate('ab cd', 4)).toBe('ab…');
    expect(truncate('😀😀😀😀', 3)).toBe('😀😀…');
  });

  it('chooses a display title', () => {
    expect(displayTitle({ title: 'T', firstPrompt: 'p' })).toBe('T');
    expect(displayTitle({ firstPrompt: ' line one\nline two ' })).toBe('line one line two');
    expect(displayTitle({})).toBe('Untitled session');
  });

  it('lists cwd first in all paths', () => {
    expect(allPaths({ cwd: '/a', paths: ['/b'] })).toEqual(['/a', '/b']);
    expect(allPaths({ cwd: '/b', paths: ['/a', '/b'] })).toEqual(['/a', '/b']);
  });

  it('parses timestamps like the Python engine', () => {
    expect(parseTimestamp('2026-11-15T10:00:01Z')).toEqual(utc('2026-11-15T10:00:01Z'));
    expect(parseTimestamp('2026-11-15T10:00:01.123456Z')?.getTime()).toBe(
      utc('2026-11-15T10:00:01.123Z').getTime(),
    );
    expect(parseTimestamp('2026-11-15T10:00:01')).toEqual(utc('2026-11-15T10:00:01Z'));
    expect(parseTimestamp('2026-11-15T23:00:01+13:00')).toEqual(utc('2026-11-15T10:00:01Z'));
    expect(parseTimestamp(1795677703)).toEqual(new Date(1795677703 * 1000));
    expect(parseTimestamp(1795677703123)).toEqual(new Date(1795677703123));
    expect(parseTimestamp(true)).toBeUndefined();
    expect(parseTimestamp('yesterday')).toBeUndefined();
    expect(parseTimestamp('')).toBeUndefined();
  });

  it('formats ISO timestamps without fractions', () => {
    expect(iso(utc('2026-11-15T10:00:01.999Z'))).toBe('2026-11-15T10:00:01Z');
    expect(iso(undefined)).toBeUndefined();
  });

  it('pretty-prints JSON with sorted keys', () => {
    expect(prettyJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: 'é' } })).toBe(
      '{\n  "a": {\n    "c": "é",\n    "d": [\n      2,\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}',
    );
  });
});

describe('walking', () => {
  const sub = conversationForTest({
    turns: [{ id: 's1', role: 'assistant', blocks: [writeUse('w2', ['/b']), text('inner')] }],
  });
  const call = writeUse('w1', ['/a', '/b']);
  call.result = {
    ...toolResult('w1', [text('done')]),
    subagent: { agentId: 'x', conversation: sub },
  };
  call.result.completions.push({ status: 'completed', summary: 'S', result: 'R' });
  const conv = conversationForTest({
    turns: [
      { id: 'u1', role: 'user', blocks: [text('hi')] },
      { id: 'a1', role: 'assistant', blocks: [thinking('', 5), call] },
      { id: 'u2', role: 'user', blocks: [toolResult('orphan')] },
      { id: 'x1', role: 'system', blocks: [notice('interrupted', 'stop')] },
    ],
  });

  it('walks blocks depth first, into results and subagents', () => {
    expect([...iterBlocks(conv.turns)].map((b) => b.kind)).toEqual([
      'text',
      'thinking',
      'toolUse',
      'text',
      'toolUse',
      'text',
      'toolResult',
      'notice',
    ]);
    expect([...iterBlocks(conv.turns, { intoSubagents: false })]).toHaveLength(6);
  });

  it('collects files written in first-write order, subagents included', () => {
    expect(filesWritten(conv)).toEqual(['/a', '/b']);
  });

  it('counts human turns, not orphaned tool results', () => {
    expect(conv.turns.map(isHumanTurn)).toEqual([true, false, false, false]);
    expect(userTurnCount(conv)).toBe(1);
    expect(imageCount(conv)).toBe(0);
  });

  it('joins result text with completions', () => {
    expect(resultText(call.result)).toBe('done\nS\nR');
    expect(resultText(undefined)).toBe('');
  });

  it('describes blocks in the shared test notation', () => {
    expect(describeTurns(conv.turns)).toEqual([
      'user: text(hi)',
      'assistant: thinking(, 5ms) | tool(Write w1 → text(done) [subagent x ?: 1 turns] [completed: R])',
      'user: result()',
      'system: notice(interrupted: stop)',
    ]);
    expect(describeBlock({ ...toolUse('t', 'Bash'), approval: 'accept' })).toBe(
      'tool(Bash t → no result) [approval accept]',
    );
  });
});

describe('jsonl and files', () => {
  it('skips blank, malformed and non-object lines, and counts them', () => {
    const dir = tempDir();
    const file = join(dir, 'x.jsonl');
    writeFileSync(file, '{"a":1}\n\n  \nnot json\n[1,2]\r\n{"type":"api-request","x":1}\n{"b":2}');
    const stats: JsonlStats = { malformed: 0, skipped: 0 };
    const rows = [...iterJsonl(file, { skip: (h) => h.includes('"api-request'), stats })];
    expect(rows).toEqual([{ a: 1 }, { b: 2 }]);
    expect(stats).toEqual({ malformed: 2, skipped: 1 });
    expect([...iterJsonl(join(dir, 'missing.jsonl'))]).toEqual([]);
  });

  it('finds lines forwards, backwards and by token', () => {
    const f = LoadedFile.fromBuffer(Buffer.from('one\ntwo "ai-title"\n\nthree "ai-title"'));
    const all = [...f.lines()].map(([s, e]) => f.text(s, e));
    expect(all).toEqual(['one', 'two "ai-title"', 'three "ai-title"']);
    expect([...f.linesReversed()].map(([s, e]) => f.text(s, e))).toEqual([...all].reverse());
    expect([...f.linesContaining('"ai-title"')].map(([s, e]) => f.text(s, e))).toEqual([
      'two "ai-title"',
      'three "ai-title"',
    ]);
    const [first] = [...f.lines()];
    expect(first && f.contains(first[0], first[1], 'ne')).toBe(true);
    expect(first && f.contains(first[0], first[1], 'two')).toBe(false);
  });
});

describe('findSession', () => {
  const summary = (store: string, sessionId: string): SessionSummary => ({
    store,
    format: 'claude-code',
    sessionId,
    path: `/x/${sessionId}`,
    sizeBytes: 0,
    paths: [],
  });
  const source = (store: string, ids: string[]): TranscriptSource => ({
    store,
    format: 'claude-code',
    displayName: 'Claude Code',
    root: '/x',
    available: () => true,
    listSessions: () => ids.map((id) => summary(store, id)),
    load: () => {
      throw new Error('not used');
    },
  });
  const sources = [
    source('claude-code', ['0e75e567-a', 'sess_9f8e7d6c-b']),
    source('claude-work', ['0e75e567-c']),
  ];

  it('resolves store-qualified refs and optional sess_ prefixes', () => {
    expect(findSession('claude-work:0e75', sources).summary.sessionId).toBe('0e75e567-c');
    expect(findSession('9f8e', sources).summary.sessionId).toBe('sess_9f8e7d6c-b');
    expect(findSession('claude-code:sess_9f8e', sources).source.store).toBe('claude-code');
  });

  it('reports ambiguous and missing refs', () => {
    expect(() => findSession('0e75', sources)).toThrow(
      /ambiguous: claude-code:0e75e567, claude-work:0e75e567/,
    );
    expect(() => findSession('claude-code:ffff', sources)).toThrow(SessionNotFound);
    expect(() => findSession('claude-code:', sources)).toThrow(/empty/);
  });
});

function writeUse(id: string, files: string[]) {
  const use = toolUse(id, 'Write', { file_path: files[0] });
  use.filesWritten.push(...files);
  return use;
}

describe('prompt numbering', () => {
  const user = (id: string, blocks: Turn['blocks']): Turn => ({ id, role: 'user', blocks });
  // Prompt 3 holds only a context note, and the orphaned result isn't a prompt at all.
  const conv = conversationForTest({
    turns: [
      user('u1', [text('Add a  --since\noption')]),
      { id: 'a1', role: 'assistant', blocks: [text('Done.')] },
      user('r1', [toolResult('gone', [text('late')])]),
      user('u2', [slashCommand('/review', 'src/report.ts')]),
      user('u3', [context('Selected lines', 'a.ts:1-4')]),
      user('u4', [image('image/png', new Uint8Array([1])), text('Why is the header misaligned?')]),
    ],
  });

  it('numbers every human turn, a text-less one included', () => {
    expect(numberedPrompts(conv.turns).map(({ n, turn }) => [n, turn.id])).toEqual([
      [1, 'u1'],
      [2, 'u2'],
      [3, 'u3'],
      [4, 'u4'],
    ]);
    expect(userTurnCount(conv)).toBe(4);
  });

  it('builds one line per prompt', () => {
    const [u1, , , u2, u3, u4] = conv.turns as Turn[];
    expect(promptText(u1 as Turn)).toBe('Add a --since option');
    expect(promptText(u2 as Turn)).toBe('/review src/report.ts');
    expect(promptText(u3 as Turn)).toBe('');
    expect(promptText(u4 as Turn)).toBe('[Image] Why is the header misaligned?');
  });

  it('leaves out a prompt with no text, keeping the numbers', () => {
    expect(promptOutline(conv, { limit: 10 })).toEqual({
      prompts: [
        { n: 1, text: 'Add a --since option' },
        { n: 2, text: '/review src/report.ts' },
        { n: 4, text: '[Image] Why is the header misaligned?' },
      ],
      omitted: 0,
    });
  });

  it('stops at the limit and counts the prompts with text it left out', () => {
    expect(promptOutline(conv, { limit: 1 })).toEqual({
      prompts: [{ n: 1, text: 'Add a --since option' }],
      omitted: 2,
    });
  });

  it('cleans before cutting to 200 characters', () => {
    // SECRET sits across character 200; cut first, the cleaner would never see it whole.
    const long = conversationForTest({
      turns: [user('u1', [text(`${'a '.repeat(97)}SECRET tail`)])],
    });
    const out = promptOutline(long, { limit: 1, clean: (s) => s.replace('SECRET', '[x]') });
    expect(out.prompts[0]?.text).toHaveLength(200);
    expect(out.prompts[0]?.text).toMatch(/a \[x\] t…$/);
  });
});
