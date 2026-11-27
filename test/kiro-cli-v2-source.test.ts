// Kiro CLI v2 source against the scrubbed scratch-repo sessions (docs/transcript-formats.md
// "Fixtures from real sessions").

import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KiroCliV2Source } from '../src/core/sources/kiro-cli-v2.js';
import {
  describeTurns,
  displayTitle,
  filesWritten,
  iterToolUses,
  refOf,
  thinking,
  type Conversation,
  type SessionSummary,
  type ToolUse,
} from './support/core.js';
import { fixture, SAMPLE_REPO, tempDir, utc } from './support/fixtures.js';

const FIXTURES = fixture('kiro-cli-v2');
const REPO = SAMPLE_REPO;
const S1 = '3089cdb1-39da-4482-b270-7c167b353060';
const S2 = 'f9824f35-b1ed-4a54-8b86-a13c64783766';

const fixtureSource = (): KiroCliV2Source => new KiroCliV2Source({ root: FIXTURES });

function session(source: KiroCliV2Source, sid: string): SessionSummary {
  const found = source.listSessions().find((s) => s.sessionId === sid);
  if (found === undefined) throw new Error(`no session ${sid}`);
  return found;
}

const uses = (c: Conversation): ToolUse[] => [...iterToolUses(c)];

function resultText(use: ToolUse, index = 0): string {
  const block = use.result?.content[index];
  if (block?.kind !== 'text') throw new Error(`no text result for ${use.id}`);
  return block.text;
}

describe('KiroCliV2Source', () => {
  it('lists sessions from metadata', () => {
    const source = fixtureSource();
    expect(source.listSessions().map((s) => s.sessionId)).toEqual([S2, S1]); // newest first
    const s = session(source, S1);
    expect(s.store).toBe('kiro-cli-v2');
    expect(s.format).toBe('kiro-cli-v2');
    expect(refOf(s)).toBe('kiro-cli-v2:3089cdb1');
    expect(s.cwd).toBe(REPO);
    expect(s.paths).toEqual([REPO]);
    expect(s.gitBranch).toBeUndefined();
    expect(s.title).toBeUndefined();
    expect(s.firstPrompt?.startsWith('Read calc.py and add a median(values) function')).toBe(true);
    expect(displayTitle(s).endsWith('…')).toBe(true);
    expect(s.startedAt).toEqual(utc('2026-11-26T07:17:50.441877Z'));
    expect(s.updatedAt).toEqual(utc('2026-11-26T07:18:25.997081Z'));
    expect(s.path).toBe(join(FIXTURES, `${S1}.jsonl`));
    expect(s.sizeBytes).toBe(
      statSync(join(FIXTURES, `${S1}.json`)).size + statSync(join(FIXTURES, `${S1}.jsonl`)).size,
    );
  });

  it('handles a missing root', () => {
    const source = new KiroCliV2Source({ root: join(tempDir(), 'nope') });
    expect(source.available()).toBe(false);
    expect(source.listSessions()).toEqual([]);
  });

  it('reads, edits, is denied a shell call, then commits on resume', () => {
    const source = fixtureSource();
    const c = source.load(session(source, S1));
    expect(c.store).toBe('kiro-cli-v2');
    expect(c.format).toBe('kiro-cli-v2');
    expect(c.sessionId).toBe(S1);
    expect(c.cwd).toBe(REPO);
    expect(c.models).toEqual(['auto']);
    expect(c.gitBranch).toBeUndefined();
    expect(c.title.startsWith('Read calc.py')).toBe(true);
    const lines = describeTurns(c.turns);
    expect(lines.map((line) => line.split(':')[0])).toEqual([
      'user',
      'assistant',
      'assistant',
      'assistant',
      'assistant',
      'user',
      'assistant',
      'assistant',
      'assistant',
    ]);
    expect(lines[0]).toBe(
      'user: text(Read calc.py and add a median(values) function that handles both odd and even ' +
        'lengths. Keep it short.)',
    );
    expect(uses(c).map((u) => u.name)).toEqual([
      'glob',
      'read',
      'write',
      'shell',
      'shell',
      'shell',
    ]);

    const [glob, read, write, denied, check, commit] = uses(c) as [
      ToolUse,
      ToolUse,
      ToolUse,
      ToolUse,
      ToolUse,
      ToolUse,
    ];
    expect(resultText(glob)).toContain('"totalFiles": 1'); // json items pretty-printed
    expect(resultText(read).startsWith('def add(a, b):')).toBe(true);
    expect((write.input as { command: string }).command).toBe('insert');
    expect(write.filesWritten).toEqual([`${REPO}/calc.py`]);
    // A denied call is an error result starting "Permission request failed".
    expect(denied.result?.isError).toBe(true);
    expect(resultText(denied).startsWith('Permission request failed')).toBe(true);
    expect(denied.filesWritten).toEqual([]);
    // Shell output keeps stdout verbatim, including `git commit` output.
    expect(resultText(check)).toBe('2 2.5');
    expect(commit.result?.isError).toBe(false);
    expect(resultText(commit)).toContain('[feature/sample-chats a4e8cd5] Add median');
    expect(filesWritten(c)).toEqual([`${REPO}/calc.py`]);
    // Thinking holds only redacted bytes, so it is an empty thinking block.
    expect(c.turns[1]?.blocks[0]).toEqual(thinking(''));
    expect(
      lines.at(-1)?.startsWith('assistant: thinking(, nil) | text(The check printed `2 2.5`'),
    ).toBe(true);
  });

  it('marks a failing command as an error, and records two edits', () => {
    const source = fixtureSource();
    const c = source.load(session(source, S2));
    const [shellFail, read, edit1, , verify] = uses(c) as [
      ToolUse,
      ToolUse,
      ToolUse,
      ToolUse,
      ToolUse,
    ];
    expect(uses(c)).toHaveLength(5);
    // Exit status 1 is reported with status "success"; the source marks it as an error.
    expect(shellFail.result?.isError).toBe(true);
    const output = resultText(shellFail);
    expect(output).toContain('ZeroDivisionError: division by zero');
    expect(output.endsWith('Exit status: 1')).toBe(true);
    expect(shellFail.title).toBe("Run the user's requested command"); // from __tool_use_purpose
    expect(read.result?.content).toHaveLength(2); // one text item per file read
    expect((edit1.input as { command: string }).command).toBe('strReplace');
    expect(filesWritten(c)).toEqual([`${REPO}/calc.py`, `${REPO}/README.md`]);
    expect(verify.result?.isError).toBe(false);
    expect(resultText(verify)).not.toContain('Exit status');
  });

  it('dates turns by the prompt before them', () => {
    const source = fixtureSource();
    const c = source.load(session(source, S1));
    // Unix 1795677473 and 1795677500.
    const first = utc('2026-11-26T07:17:53Z');
    const resume = utc('2026-11-26T07:18:20Z');
    expect(c.turns.map((t) => t.timestamp)).toEqual([
      ...Array<Date>(5).fill(first),
      ...Array<Date>(4).fill(resume),
    ]);
    // The session range comes from created_at / updated_at, not the prompts.
    expect(c.startedAt).toEqual(utc('2026-11-26T07:17:50.441877Z'));
    expect(c.updatedAt).toEqual(utc('2026-11-26T07:18:25.997081Z'));
  });

  it('tolerates malformed lines and unknown kinds', () => {
    const dir = tempDir();
    copyFileSync(join(FIXTURES, `${S2}.json`), join(dir, `${S2}.json`));
    const lines = readFileSync(join(FIXTURES, `${S2}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean);
    const extra = [
      '{ not json',
      JSON.stringify({ version: 'v1', kind: 'Compaction', data: { summary: 'x' } }),
      JSON.stringify({
        version: 'v1',
        kind: 'Prompt',
        data: { content: [{ kind: 'file', data: {} }] },
      }),
      '[1, 2]',
    ];
    writeFileSync(
      join(dir, `${S2}.jsonl`),
      `${[...lines.slice(0, 3), ...extra, ...lines.slice(3)].join('\n')}\n`,
    );
    const source = new KiroCliV2Source({ root: dir });
    const c = source.load(session(source, S2));
    const clean = fixtureSource();
    expect(c.turns).toHaveLength(clean.load(session(clean, S2)).turns.length);
    expect(Object.fromEntries(source.unknownTypes)).toEqual({
      'kind:Compaction': 1,
      'item:file': 1,
    });
  });

  it('falls back to the log when the metadata is missing', () => {
    const dir = tempDir();
    copyFileSync(join(FIXTURES, `${S1}.jsonl`), join(dir, `${S1}.jsonl`));
    const source = new KiroCliV2Source({ root: dir });
    const s = session(source, S1);
    expect(s.cwd).toBeUndefined();
    expect(s.firstPrompt?.startsWith('Read calc.py')).toBe(true);
    expect(s.startedAt).toBeDefined(); // file mtime
    const c = source.load(s);
    expect(c.models).toEqual([]);
    expect(c.turns[0]?.blocks[0]?.kind).toBe('text');
  });
});
