// `get_session_outline` (docs/search.md "Outline"): enough to tell sessions apart without opening
// the HTML. Scrubbed like search results; no transcript content beyond the user's prompts.
import { applyPathMap, type Config } from '../config.js';
import {
  collapseWhitespace,
  filesWritten,
  isHumanTurn,
  iso,
  iterToolUses,
  refOf,
  truncate,
  userTurnCount,
} from '../model.js';
import { BUILT_IN_RULES, Scrubber } from '../scrub.js';
import { findSession, type TranscriptSource } from '../sources/base.js';
import { GitError, repoContext, repoRoots } from './git.js';
import { repoRelative } from './paths.js';
import { commitHashesMade } from './signals.js';

export const OUTLINE_PROMPTS = 50;
export const OUTLINE_PROMPT_CHARS = 200;

export function sessionOutline(
  ref: string,
  context: { config: Config; sources: readonly TranscriptSource[]; repoPath?: string },
) {
  const { source, summary } = findSession(ref, context.sources);
  const conv = source.load(summary);
  const spec = context.config.stores.find((s) => s.name === summary.store);
  const scrubber = new Scrubber([...BUILT_IN_RULES, ...context.config.scrub.patterns]);
  const clean = (s: string) => scrubber.text(s);
  const warnings: string[] = [];

  let roots: string[] | undefined;
  if (context.repoPath) {
    try {
      roots = repoRoots(repoContext(context.repoPath));
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      roots = [context.repoPath];
      warnings.push(
        `${context.repoPath} isn't in a git repository; paths are relative to it as given`,
      );
    }
  }

  const prompts: string[] = [];
  for (const turn of conv.turns) {
    if (!isHumanTurn(turn)) continue;
    const parts: string[] = [];
    for (const b of turn.blocks) {
      if (b.kind === 'text') parts.push(b.text);
      else if (b.kind === 'slashCommand') parts.push(`${b.name} ${b.args}`.trim());
      else if (b.kind === 'image') parts.push('[Image]');
    }
    const line = collapseWhitespace(parts.join(' '));
    if (line) prompts.push(line);
  }
  let subagents = 0;
  for (const use of iterToolUses(conv)) if (use.result?.subagent) subagents += 1;

  const files = filesWritten(conv).map((p) => {
    if (!roots) return p;
    return repoRelative(applyPathMap(p, spec?.pathMap ?? []), roots) ?? p;
  });

  return {
    ref: refOf(summary),
    store: summary.store,
    format: summary.format,
    title: clean(conv.title),
    started_at: iso(conv.startedAt) ?? null,
    updated_at: iso(conv.updatedAt) ?? null,
    cwd: conv.cwd ? clean(conv.cwd) : null,
    git_branch: conv.gitBranch ? clean(conv.gitBranch) : null,
    models: conv.models,
    user_turns: userTurnCount(conv),
    subagents,
    prompts: prompts
      .slice(0, OUTLINE_PROMPTS)
      .map((p, i) => ({ n: i + 1, text: clean(truncate(p, OUTLINE_PROMPT_CHARS)) })),
    prompts_omitted: Math.max(0, prompts.length - OUTLINE_PROMPTS),
    files_written: files.map(clean),
    commits_made: commitHashesMade(conv),
    warnings: [...context.config.warnings, ...warnings],
  };
}

export type Outline = ReturnType<typeof sessionOutline>;
