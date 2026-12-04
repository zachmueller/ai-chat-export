// `find_sessions` (docs/search.md): one operation with optional filters that combine. The
// agent ranks with reasons and the human decides; nothing here selects a session.
import { applyPathMap, storeStatus, sourceFor, type Config, type StoreSpec } from '../config.js';
import {
  allPaths,
  collapseWhitespace,
  DISPLAY_TITLE_LIMIT,
  iso,
  refOf,
  removePrefix,
  truncate,
  userTurnCount,
  type Conversation,
  type Format,
  type SessionSummary,
} from '../model.js';
import { BUILT_IN_RULES, Scrubber } from '../scrub.js';
import type { TranscriptSource } from '../sources/base.js';
import { parseBound, parseDuration } from './dates.js';
import { changeContext, GitError, repoContext, repoRoots, type GitChange } from './git.js';
import { inRepo } from './paths.js';
import {
  computeSignals,
  reasons,
  signalsJson,
  span,
  tierOf,
  type Signals,
  type Tier,
} from './signals.js';
import { matchSession, parseQuery, type Scope, type TextMatch } from './text.js';

export const MAX_LIMIT = 50;
/** Above this many sessions to parse, a search still runs but warns. Set from a timing run. */
export const LARGE_SEARCH = 500;
/** "This session" is one updated this recently by the calling harness. */
export const CURRENT_WINDOW_MS = 10 * 60_000;

export class SearchError extends Error {
  override name = 'SearchError';
}

export interface ChangeRequest {
  base?: string;
  pad?: string;
  includeUncommitted?: boolean;
  includeUntracked?: boolean;
}

export interface FindRequest {
  repoPath?: string;
  change?: ChangeRequest;
  query?: string;
  scope?: Scope;
  since?: string;
  until?: string;
  stores?: string[];
  sessionId?: string;
  limit?: number;
}

export interface FindContext {
  config: Config;
  /** The calling harness's format, from the MCP handshake. */
  clientFormat?: Format;
  now?: Date;
  /** Overrides the sources built from `config` (tests). Matched to stores by name. */
  sources?: readonly TranscriptSource[];
}

interface Candidate {
  spec: StoreSpec;
  source: TranscriptSource;
  summary: SessionSummary;
  conversation?: Conversation;
  parseError?: boolean;
  signals?: Signals;
  tier?: Tier;
  match?: TextMatch;
  reasons: string[];
}

const ms = (d: Date | undefined) => d?.getTime();

function overlaps(start: Date | undefined, end: Date | undefined, lo: Date, hi: Date): boolean {
  const s = ms(start) ?? ms(end);
  const e = ms(end) ?? ms(start);
  if (s === undefined || e === undefined) return false;
  return s <= hi.getTime() && e >= lo.getTime();
}

function recency(c: Candidate): number {
  return ms(c.summary.updatedAt) ?? ms(c.summary.startedAt) ?? 0;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function findSessions(request: FindRequest, context: FindContext) {
  const { config } = context;
  const now = context.now ?? new Date();
  const warnings = [...config.warnings];
  const scope: Scope = request.scope ?? 'user';
  if (scope !== 'user' && scope !== 'all') throw new SearchError(`scope must be user or all`);
  const limit = request.limit ?? config.search.defaultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new SearchError(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }

  // Stores ------------------------------------------------------------------------------------
  const known = new Map(config.stores.map((s) => [s.name, s]));
  for (const name of request.stores ?? []) {
    if (!known.has(name))
      throw new SearchError(`unknown store '${name}'; known: ${[...known.keys()].join(', ')}`);
  }
  const wanted = (s: StoreSpec) => !request.stores?.length || request.stores.includes(s.name);
  const override = new Map((context.sources ?? []).map((s) => [s.store, s]));
  const searched = config.stores.filter(wanted).map((spec) => {
    const status = storeStatus(spec);
    const source = override.get(spec.name) ?? sourceFor(spec);
    const summaries = status === 'ok' ? source.listSessions() : [];
    return { spec, source, status, summaries };
  });

  // Repo and change ---------------------------------------------------------------------------
  let roots: string[] | undefined;
  let repo: { root: string; worktrees: string[]; branch: string | null } | null = null;
  let change: GitChange | undefined;
  if (request.change && !request.repoPath) throw new SearchError('a change search needs repo_path');
  if (request.repoPath) {
    if (!request.repoPath.startsWith('/'))
      throw new SearchError('repo_path must be an absolute path');
    if (request.change) {
      change = changeContext(request.repoPath, {
        ...(request.change.base ? { base: request.change.base } : {}),
        ...(config.search.defaultBase ? { configBase: config.search.defaultBase } : {}),
        includeUncommitted: request.change.includeUncommitted ?? true,
        includeUntracked: request.change.includeUntracked ?? false,
      });
      warnings.push(...change.warnings);
      roots = repoRoots(change);
      repo = { root: change.root, worktrees: change.worktrees, branch: change.branch ?? null };
    } else {
      try {
        const ctx = repoContext(request.repoPath);
        roots = repoRoots(ctx);
        repo = { root: ctx.root, worktrees: ctx.worktrees, branch: ctx.branch ?? null };
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        roots = [request.repoPath];
        repo = { root: request.repoPath, worktrees: [], branch: null };
        warnings.push(`${request.repoPath} isn't in a git repository; matching the path as given`);
      }
    }
  }

  // Window ------------------------------------------------------------------------------------
  let from: Date;
  let to: Date = now;
  let derivedFrom: string;
  let changeNote: string | null = null;
  const padText = request.change?.pad ?? config.search.pad;
  const padMs = parseDuration(padText);
  if (request.change && padMs === undefined) {
    throw new SearchError(`pad must be a duration such as 48h, 2d or 90m, got '${padText}'`);
  }
  if (request.since !== undefined || request.until !== undefined) {
    to = request.until !== undefined ? parseBound(request.until, 'until', now) : now;
    from =
      request.since !== undefined
        ? parseBound(request.since, 'since', now)
        : new Date(to.getTime() - config.search.windowDays * 86_400_000);
    derivedFrom = 'since_until';
  } else if (change) {
    const pad = padMs as number;
    if (change.commits.length) {
      const first = Math.min(...change.commits.map((k) => k.authorTime.getTime()));
      from = new Date(first - pad);
      derivedFrom = 'first_commit_minus_pad';
    } else {
      from = new Date(now.getTime() - pad);
      derivedFrom = 'pad_before_now';
      changeNote = `no commits on this branch yet; window is the last ${padText}`;
    }
  } else {
    from = new Date(now.getTime() - config.search.windowDays * 86_400_000);
    derivedFrom = 'window_days';
  }
  if (from > to) throw new SearchError('since is after until');

  // Filter (cheap) ----------------------------------------------------------------------------
  const candidates: Candidate[] = [];
  for (const { spec, source, summaries } of searched) {
    for (const summary of summaries) {
      if (!overlaps(summary.startedAt, summary.updatedAt, from, to)) continue;
      if (roots) {
        const paths = allPaths(summary).map((p) => applyPathMap(p, spec.pathMap));
        if (!inRepo(paths, roots)) continue;
      }
      candidates.push({ spec, source, summary, reasons: [] });
    }
  }
  if (candidates.length > LARGE_SEARCH) {
    warnings.push(
      `${candidates.length} sessions matched the filters and were all parsed; a narrower window or a repo_path is faster`,
    );
  }

  // Parse, signals, text ----------------------------------------------------------------------
  const terms = request.query !== undefined ? parseQuery(request.query) : [];
  if (request.query !== undefined && terms.length === 0)
    throw new SearchError('query has no terms');
  const kept: Candidate[] = [];
  for (const cand of candidates) {
    try {
      cand.conversation = cand.source.load(cand.summary);
    } catch {
      cand.parseError = true;
      cand.reasons.push('could not be parsed');
      if (!terms.length) kept.push(cand); // can't be checked against a query
      if (change) cand.tier = 'time_only';
      continue;
    }
    const conv = cand.conversation;
    if (terms.length) {
      const match = matchSession(cand.summary, conv, terms, scope);
      if (!match) continue; // the query filters, with or without a change
      cand.match = match;
    }
    if (change) {
      cand.signals = computeSignals(conv, change, cand.spec.pathMap);
      cand.tier = tierOf(cand.signals);
      cand.reasons.push(...reasons(cand.signals, change, conv));
    } else if (conv.startedAt && conv.updatedAt) {
      cand.reasons.push(`active ${span(conv.startedAt, conv.updatedAt)}`);
    }
    if (cand.match) {
      const where = Object.entries(cand.match.where)
        .map(([k, n]) => `${k.replace('_', ' ')} ${n}`)
        .join(', ');
      cand.reasons.push(
        `matches ${terms.map((t) => `"${t}"`).join(' ')} ${plural(cand.match.hits, 'time')} (${where})`,
      );
    }
    kept.push(cand);
  }

  // Order -------------------------------------------------------------------------------------
  const tierRank: Record<Tier, number> = { strong: 0, possible: 1, time_only: 2 };
  kept.sort((a, b) => {
    if (change) {
      const t = tierRank[a.tier ?? 'time_only'] - tierRank[b.tier ?? 'time_only'];
      if (t) return t;
      const f = (b.signals?.filesTouched.length ?? 0) - (a.signals?.filesTouched.length ?? 0);
      if (f) return f;
      const d = (b.signals?.commitsDuring ?? 0) - (a.signals?.commitsDuring ?? 0);
      if (d) return d;
    } else if (terms.length) {
      const h = (b.match?.hits ?? 0) - (a.match?.hits ?? 0);
      if (h) return h;
    }
    return recency(b) - recency(a);
  });

  // This session ------------------------------------------------------------------------------
  const wantedId = request.sessionId ? removePrefix(request.sessionId, 'sess_') : undefined;
  const current = (c: Candidate): boolean => {
    if (wantedId) return removePrefix(c.summary.sessionId, 'sess_').startsWith(wantedId);
    if (!context.clientFormat || c.spec.format !== context.clientFormat) return false;
    const updated = ms(c.summary.updatedAt);
    return updated !== undefined && now.getTime() - updated <= CURRENT_WINDOW_MS;
  };

  // Rows (scrubbed) ---------------------------------------------------------------------------
  const scrubber = new Scrubber([...BUILT_IN_RULES, ...config.scrub.patterns]);
  const clean = (s: string) => scrubber.text(s);
  const shown = kept.slice(0, limit);
  const omitted = kept.slice(limit);
  const omittedByTier = change
    ? {
        strong: omitted.filter((c) => c.tier === 'strong').length,
        possible: omitted.filter((c) => c.tier === 'possible').length,
        time_only: omitted.filter((c) => c.tier === 'time_only').length,
      }
    : null;

  const candidatesJson = shown.map((c) => {
    const conv = c.conversation;
    // Scrub before cutting: a credential cut in half no longer matches its rule.
    const prompt = c.summary.firstPrompt ? clean(collapseWhitespace(c.summary.firstPrompt)) : '';
    const signals = c.signals ? signalsJson(c.signals) : null;
    const title = conv?.title ?? c.summary.title;
    return {
      ref: refOf(c.summary),
      store: c.summary.store,
      format: c.summary.format,
      title:
        title !== undefined
          ? clean(title)
          : prompt
            ? truncate(prompt, DISPLAY_TITLE_LIMIT)
            : 'Untitled session',
      first_prompt: prompt ? truncate(prompt, 160) : null,
      started_at: iso(c.summary.startedAt) ?? null,
      updated_at: iso(c.summary.updatedAt) ?? null,
      user_turns: conv ? userTurnCount(conv) : null,
      size_bytes: c.summary.sizeBytes,
      paths: allPaths(c.summary).map(clean),
      tier: change ? (c.tier ?? 'time_only') : null,
      likely_current: current(c),
      reasons: c.reasons.map(clean),
      signals: signals && {
        ...signals,
        files_touched: signals.files_touched.map(clean),
        files_touched_uncommitted: signals.files_touched_uncommitted.map(clean),
      },
      text_match: c.match
        ? {
            hits: c.match.hits,
            where: c.match.where,
            snippet: c.match.snippet ? clean(c.match.snippet) : null,
          }
        : null,
      parse_error: c.parseError === true,
    };
  });
  if (candidatesJson.filter((c) => c.likely_current).length > 1 && !wantedId) {
    warnings.push('more than one session looks like the current one; ask which');
  }

  return {
    searched: {
      stores: searched.map(({ spec, status, summaries }) => ({
        name: spec.name,
        format: spec.format,
        root: spec.root,
        origin: spec.origin,
        status,
        sessions: summaries.length,
      })),
      repo,
      window: { from: iso(from) as string, to: iso(to) as string, derived_from: derivedFrom },
      change: change
        ? {
            base: change.base,
            base_source: change.baseSource,
            merge_base: change.mergeBase,
            branch: change.branch ?? null,
            commits: change.commits.length,
            committed_files: change.committedFiles.length,
            uncommitted_files: change.uncommittedFiles.length,
            note: changeNote,
          }
        : null,
      query: terms.length ? { terms, scope } : null,
    },
    total: kept.length,
    returned: shown.length,
    omitted_by_tier: omittedByTier,
    candidates: candidatesJson,
    warnings,
  };
}

export type FindResult = ReturnType<typeof findSessions>;
