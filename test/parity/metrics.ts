// The TypeScript side of test/parity/reference_counts.py: the same per-session metrics, counts
// and hashes only. Deleted with the parity test once the port matches.
import { createHash } from 'node:crypto';
import {
  filesWritten,
  imageCount,
  iso,
  iterBlocks,
  userTurnCount,
  type Conversation,
  type SessionSummary,
} from '../../src/core/index.js';

const h = (value: string | undefined): string | null =>
  value === undefined
    ? null
    : createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);

function count<T extends string>(values: Iterable<T>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

export function summaryMetrics(s: SessionSummary) {
  return {
    title: h(s.title),
    first_prompt: h(s.firstPrompt),
    cwd: h(s.cwd),
    started_at: iso(s.startedAt) ?? null,
    updated_at: iso(s.updatedAt) ?? null,
  };
}

export function conversationMetrics(c: Conversation) {
  let uses = 0;
  let withResult = 0;
  let errors = 0;
  let subagents = 0;
  let completions = 0;
  let saved = 0;
  const kinds: string[] = [];
  for (const b of iterBlocks(c.turns)) {
    kinds.push(b.kind);
    if (b.kind === 'toolUse') {
      uses += 1;
      if (b.result) {
        withResult += 1;
        errors += b.result.isError ? 1 : 0;
        subagents += b.result.subagent ? 1 : 0;
        completions += b.result.completions.length;
        saved += b.result.savedOutput ? 1 : 0;
      }
    }
  }
  return {
    title: h(c.title),
    turns: c.turns.length,
    roles: count(c.turns.map((t) => t.role)),
    blocks: count(kinds),
    tool_uses: uses,
    with_result: withResult,
    errors,
    subagents,
    completions,
    saved_outputs: saved,
    files_written: filesWritten(c).length,
    user_turns: userTurnCount(c),
    images: imageCount(c),
    models: c.models,
    git_branch: h(c.gitBranch),
    started_at: iso(c.startedAt) ?? null,
    updated_at: iso(c.updatedAt) ?? null,
  };
}
