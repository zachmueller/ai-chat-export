// `get_session_outline` (docs/search.md "Outline"): enough to tell sessions apart without opening
// the HTML. Scrubbed like search results; no transcript content beyond the user's prompts.
import { applyPathMap, type Config } from '../config.js';
import { filesWritten, iso, iterToolUses, promptOutline, refOf, userTurnCount } from '../model.js';
import { BUILT_IN_RULES, Scrubber } from '../scrub.js';
import { findSession, type TranscriptSource } from '../sources/base.js';
import { GitError, repoContext, repoRoots } from './git.js';
import { repoRelative } from './paths.js';
import { commitHashesMade } from './signals.js';

export const OUTLINE_PROMPTS = 50;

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

  const outline = promptOutline(conv, { limit: OUTLINE_PROMPTS, clean });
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
    prompts: outline.prompts,
    prompts_omitted: outline.omitted,
    files_written: files.map(clean),
    commits_made: commitHashesMade(conv),
    warnings: [...context.config.warnings, ...warnings],
  };
}

export type Outline = ReturnType<typeof sessionOutline>;
