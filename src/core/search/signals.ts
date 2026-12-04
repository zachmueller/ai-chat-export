// Change signals and tiers (docs/search.md "Reasons" and "Tiers"). Each signal is reported as
// evidence (`reasons`), not just a score.
import { applyPathMap } from '../config.js';
import {
  decisionStrings,
  filesWritten,
  isDecision,
  iterBlocks,
  iterToolUses,
  resultText,
  type Conversation,
} from '../model.js';
import { commitWindow, repoRoots, type Commit, type GitChange } from './git.js';
import { repoRelative } from './paths.js';

export type Tier = 'strong' | 'possible' | 'time_only';

export interface Signals {
  /** Changed files the session edited, repo-relative, committed and uncommitted together. */
  filesTouched: string[];
  /** The subset of `filesTouched` that isn't committed yet. */
  filesTouchedUncommitted: string[];
  /** Full hashes of commits in range whose `[branch hash]` line is in the session's tool output. */
  commitsMade: string[];
  /** Other commits in range whose hash prefix appears anywhere in the session. */
  commitsMentioned: string[];
  /** Undefined when the format doesn't record a branch. */
  branchMatch?: boolean;
  /** Commits in range authored while the session was active. */
  commitsDuring: number;
  /** The session's span intersected with the commits' span. */
  overlap?: [Date, Date];
}

/** `git commit` output: `[<branch> <hash>] <subject>`, or with `(root-commit)`. */
const COMMIT_LINE = /\[([^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] /g;
const HEX = /\b[0-9a-f]{7,40}\b/g;
const FORMATS_WITH_BRANCH = new Set(['claude-code']);

function byPrefix(token: string, commits: readonly Commit[]): Commit | undefined {
  return commits.find((c) => c.hash.startsWith(token));
}

/** Every string in a session where a commit hash might be mentioned. */
function* allText(c: Conversation): Generator<string> {
  for (const block of iterBlocks(c.turns)) {
    if (block.kind === 'text') yield block.text;
    else if (block.kind === 'toolUse') yield JSON.stringify(block.input) ?? '';
    else if (isDecision(block)) yield* decisionStrings(block);
    else if (block.kind === 'toolResult') {
      for (const done of block.completions) {
        if (done.summary) yield done.summary;
        if (done.result) yield done.result;
      }
    }
  }
}

/** The short hashes a session's `git commit` output shows, in order (for outlines). */
export function commitHashesMade(c: Conversation): string[] {
  const out = new Set<string>();
  for (const use of iterToolUses(c)) {
    for (const m of resultText(use.result).matchAll(COMMIT_LINE)) out.add(m[2] as string);
  }
  return [...out];
}

export function computeSignals(
  c: Conversation,
  change: GitChange,
  pathMap: readonly [string, string][] = [],
): Signals {
  const roots = repoRoots(change);
  const committed = new Set(change.committedFiles);
  const uncommitted = new Set(change.uncommittedFiles);
  const touched: string[] = [];
  const touchedUncommitted: string[] = [];
  for (const written of filesWritten(c)) {
    const rel = repoRelative(applyPathMap(written, pathMap), roots);
    if (rel === undefined || touched.includes(rel)) continue;
    if (committed.has(rel)) touched.push(rel);
    else if (uncommitted.has(rel)) {
      touched.push(rel);
      touchedUncommitted.push(rel);
    }
  }

  const made = new Set<string>();
  for (const use of iterToolUses(c)) {
    for (const m of resultText(use.result).matchAll(COMMIT_LINE)) {
      const commit = byPrefix(m[2] as string, change.commits);
      if (commit) made.add(commit.hash);
    }
  }
  const mentioned = new Set<string>();
  if (change.commits.length) {
    for (const t of allText(c)) {
      for (const m of t.matchAll(HEX)) {
        const commit = byPrefix(m[0], change.commits);
        if (commit && !made.has(commit.hash)) mentioned.add(commit.hash);
      }
    }
  }

  const s: Signals = {
    filesTouched: touched,
    filesTouchedUncommitted: touchedUncommitted,
    commitsMade: [...made],
    commitsMentioned: [...mentioned],
    commitsDuring: 0,
  };
  if (FORMATS_WITH_BRANCH.has(c.format) && change.branch)
    s.branchMatch = c.gitBranch === change.branch;
  if (c.startedAt && c.updatedAt) {
    const [from, to] = [c.startedAt.getTime(), c.updatedAt.getTime()];
    s.commitsDuring = change.commits.filter((k) => {
      const t = k.authorTime.getTime();
      return t >= from && t <= to;
    }).length;
    const window = commitWindow(change.commits);
    if (window && from <= window[1].getTime() && to >= window[0].getTime()) {
      s.overlap = [
        new Date(Math.max(from, window[0].getTime())),
        new Date(Math.min(to, window[1].getTime())),
      ];
    }
  }
  return s;
}

export function tierOf(s: Signals): Tier {
  if (s.commitsMade.length || s.filesTouched.length) return 'strong';
  if (s.branchMatch === true || s.commitsMentioned.length) return 'possible';
  return 'time_only';
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** `2026-11-20 09:10–11:45` in local time; the end gets its date when it's another day. */
export function span(a: Date, b: Date): string {
  return `${day(a)} ${hm(a)}–${day(a) === day(b) ? hm(b) : `${day(b)} ${hm(b)}`}`;
}

function list(items: readonly string[], max = 6): string {
  return items.slice(0, max).join(', ') + (items.length > max ? ', ...' : '');
}

export function reasons(s: Signals, change: GitChange, c: Conversation): string[] {
  const out: string[] = [];
  const changed = change.committedFiles.length + change.uncommittedFiles.length;
  if (s.filesTouched.length) {
    const unc = s.filesTouchedUncommitted.length;
    out.push(
      `edited ${s.filesTouched.length} of ${changed} changed files: ${list(s.filesTouched)}` +
        (unc ? ` (${unc} uncommitted)` : ''),
    );
  }
  const total = change.commits.length;
  if (s.commitsMade.length) {
    out.push(
      `made ${s.commitsMade.length} of ${total} commits: ${list(s.commitsMade.map((h) => h.slice(0, 8)))}`,
    );
  }
  if (s.branchMatch === true) out.push(`branch ${change.branch} matches`);
  else if (s.branchMatch === false && c.gitBranch) out.push(`branch ${c.gitBranch} differs`);
  else if (s.branchMatch === undefined && !FORMATS_WITH_BRANCH.has(c.format)) {
    out.push("branch unknown (store doesn't record it)");
  }
  if (s.commitsMentioned.length) {
    out.push(
      `mentions ${s.commitsMentioned.length} of ${total} commits: ${list(s.commitsMentioned.map((h) => h.slice(0, 8)))}`,
    );
  }
  if (c.startedAt && c.updatedAt) {
    const n = s.commitsDuring;
    out.push(
      `active ${span(c.startedAt, c.updatedAt)} (${n} commit${n === 1 ? '' : 's'} in range)`,
    );
  }
  return out;
}

/** The manifest's per-session `signals` (snake_case). */
export function signalsJson(s: Signals) {
  return {
    files_touched: s.filesTouched,
    files_touched_uncommitted: s.filesTouchedUncommitted,
    commits_made: s.commitsMade,
    commits_mentioned: s.commitsMentioned,
    branch_match: s.branchMatch ?? null,
    commits_during: s.commitsDuring,
  };
}
