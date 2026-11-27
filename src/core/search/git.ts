// Git context for search: the repo, its worktrees and branch, and for a change, the base, the
// commits and the changed files (docs/search.md "Searching by change"). Git runs through
// `execFileSync` with argument arrays, never a shell.
import { execFileSync } from 'node:child_process';
import type { ChangeInfo } from '../export.js';

export class GitError extends Error {
  override name = 'GitError';
}

export function git(args: readonly string[], cwd: string): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    const err = e as { code?: string; stderr?: string };
    if (err.code === 'ENOENT') throw new GitError('git is not installed');
    const detail = (err.stderr ?? '').toString().trim().split('\n')[0] || 'failed';
    throw new GitError(`git ${args[0] ?? ''}: ${detail}`);
  }
}

function tryGit(args: readonly string[], cwd: string): string | undefined {
  try {
    return git(args, cwd);
  } catch {
    return undefined;
  }
}

const zsplit = (out: string): string[] => out.split('\0').filter(Boolean);

export interface Commit {
  hash: string;
  authorTime: Date;
  subject: string;
}

export interface RepoContext {
  root: string;
  worktrees: string[];
  branch?: string;
}

export type BaseSource = 'argument' | 'config' | 'origin_head' | 'fallback';

export interface GitChange extends RepoContext {
  base: string;
  baseSource: BaseSource;
  mergeBase: string;
  /** Oldest first. */
  commits: Commit[];
  committedFiles: string[];
  /** Working-tree and index changes not in the committed set (plus untracked files if asked). */
  uncommittedFiles: string[];
  warnings: string[];
}

/** Root, worktrees and current branch of the repo containing `cwd`. */
export function repoContext(cwd: string): RepoContext {
  const root = git(['rev-parse', '--show-toplevel'], cwd).trim();
  const worktrees = git(['worktree', 'list', '--porcelain'], cwd)
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length));
  const branch = git(['branch', '--show-current'], cwd).trim();
  const ctx: RepoContext = { root, worktrees };
  if (branch) ctx.branch = branch;
  return ctx;
}

/** Every root a session's paths may sit under: the repo root and its worktrees. */
export function repoRoots(ctx: RepoContext): string[] {
  return [...new Set([ctx.root, ...ctx.worktrees])];
}

function resolves(ref: string, cwd: string): boolean {
  return tryGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd) !== undefined;
}

/** `name`, or `origin/name`, whichever resolves first. */
function resolveRef(name: string, cwd: string): string | undefined {
  if (resolves(name, cwd)) return name;
  if (!name.startsWith('origin/') && resolves(`origin/${name}`, cwd)) return `origin/${name}`;
  return undefined;
}

export interface ChangeOptions {
  base?: string;
  configBase?: string;
  includeUncommitted?: boolean;
  includeUntracked?: boolean;
}

/**
 * The base comes from the argument, then the config, then `origin/HEAD`, then the first of
 * `main` and `master` that exists. An argument that doesn't resolve is an error; a config value
 * that doesn't resolve gives a warning and the next source.
 */
export function resolveBase(
  cwd: string,
  options: Pick<ChangeOptions, 'base' | 'configBase'>,
  warnings: string[],
): { base: string; source: BaseSource } {
  if (options.base) {
    const ref = resolveRef(options.base, cwd);
    if (!ref) throw new GitError(`base '${options.base}' doesn't resolve to a commit`);
    return { base: ref, source: 'argument' };
  }
  if (options.configBase) {
    const ref = resolveRef(options.configBase, cwd);
    if (ref) return { base: ref, source: 'config' };
    warnings.push(
      `search.default_base '${options.configBase}' doesn't resolve here; trying origin/HEAD`,
    );
  }
  const head = tryGit(
    ['symbolic-ref', '--short', '--quiet', 'refs/remotes/origin/HEAD'],
    cwd,
  )?.trim();
  if (head && resolves(head, cwd)) return { base: head, source: 'origin_head' };
  for (const name of ['main', 'master']) {
    const ref = resolveRef(name, cwd);
    if (ref) return { base: ref, source: 'fallback' };
  }
  throw new GitError('no base found: pass a base, set search.default_base, or set origin/HEAD');
}

/** The change on the current branch: base, merge base, commits and changed files. */
export function changeContext(cwd: string, options: ChangeOptions = {}): GitChange {
  const repo = repoContext(cwd);
  const warnings: string[] = [];
  const { base, source } = resolveBase(repo.root, options, warnings);
  const mergeBase = git(['merge-base', base, 'HEAD'], repo.root).trim();
  const commits: Commit[] = [];
  const log = git(
    ['log', '--reverse', '-z', '--format=%H%x1f%at%x1f%s', `${mergeBase}..HEAD`],
    repo.root,
  );
  for (const entry of zsplit(log)) {
    const [hash, at, subject] = entry.replace(/^\n/, '').split('\x1f');
    if (hash && at) {
      commits.push({ hash, authorTime: new Date(Number(at) * 1000), subject: subject ?? '' });
    }
  }
  const committedFiles = zsplit(
    git(['diff', '--name-only', '-z', `${mergeBase}..HEAD`], repo.root),
  );
  const committed = new Set(committedFiles);
  const uncommitted = new Set<string>();
  if (options.includeUncommitted ?? true) {
    for (const f of zsplit(git(['diff', '--name-only', '-z', mergeBase], repo.root))) {
      if (!committed.has(f)) uncommitted.add(f);
    }
  }
  if (options.includeUntracked ?? false) {
    for (const f of zsplit(git(['ls-files', '--others', '--exclude-standard', '-z'], repo.root))) {
      if (!committed.has(f)) uncommitted.add(f);
    }
  }
  return {
    ...repo,
    base,
    baseSource: source,
    mergeBase,
    commits,
    committedFiles,
    uncommittedFiles: [...uncommitted],
    warnings,
  };
}

/** Earliest and latest commit author times, or undefined with no commits. */
export function commitWindow(commits: readonly Commit[]): [Date, Date] | undefined {
  if (commits.length === 0) return undefined;
  const times = commits.map((c) => c.authorTime.getTime());
  return [new Date(Math.min(...times)), new Date(Math.max(...times))];
}

/** What a change bundle's manifest records. The label defaults to the branch. */
export function toChangeInfo(change: GitChange, label?: string): ChangeInfo {
  const info: ChangeInfo = {
    repo: change.root,
    base: change.base,
    mergeBase: change.mergeBase,
    commits: change.commits.map((c) => c.hash),
  };
  const l = label ?? change.branch;
  if (l) info.label = l;
  if (change.branch) info.branch = change.branch;
  const window = commitWindow(change.commits);
  if (window) info.commitWindow = window;
  return info;
}
