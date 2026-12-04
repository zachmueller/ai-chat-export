// Search against a temp git repo and synthetic Claude Code sessions (docs/search.md).
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { fromDocument, sourcesFor, type Config } from '../src/core/config.js';
import { DateError, parseBound } from '../src/core/search/dates.js';
import { findSessions, SearchError, type FindRequest } from '../src/core/search/find.js';
import { GitError, resolveBase } from '../src/core/search/git.js';
import { sessionOutline } from '../src/core/search/outline.js';
import { inRepo, repoRelative } from '../src/core/search/paths.js';
import { normalize, parseQuery } from '../src/core/search/text.js';
import {
  context,
  conversationForTest,
  text,
  type SessionSummary,
  type TranscriptSource,
} from './support/core.js';
import { tempDir, utc } from './support/fixtures.js';

const NOW = utc('2026-11-26T18:00:00Z');
const KEY = 'AKIA' + 'ABCDEFGHIJKLMNOP';

/** Git with no user or system config, so signing and hooks on the machine can't interfere. */
function git(cwd: string, args: string[], when?: string): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: cwd,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
  };
  if (when) {
    env.GIT_AUTHOR_DATE = when;
    env.GIT_COMMITTER_DATE = when;
  }
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

function commit(root: string, file: string, when: string, body = `${file}\n`): string {
  writeFileSync(join(root, file), body);
  git(root, ['add', file]);
  git(root, ['commit', '-q', '-m', `add ${file}`], when);
  return git(root, ['rev-parse', 'HEAD']);
}

/** A repo on `main` with one base commit, and a branch `feature/x` with two more. */
function makeRepo(): { root: string; hashes: string[] } {
  const dir = tempDir();
  const root = join(dir, 'repo');
  mkdirSync(root);
  git(root, ['init', '-q', '-b', 'main']);
  commit(root, 'README.md', '2026-11-01T10:00:00Z', 'base\n');
  git(root, ['checkout', '-q', '-b', 'feature/x']);
  const hashes = [
    commit(root, 'a.py', '2026-11-20T10:00:00Z'),
    commit(root, 'b.md', '2026-11-20T11:00:00Z'),
  ];
  return { root: realpathSync(root), hashes };
}

interface SessionSpec {
  id: string;
  cwd: string;
  start: string;
  branch?: string;
  edits?: string[];
  resultText?: string;
  prompt?: string;
  reply?: string;
}

/** A small Claude Code transcript: a prompt, edits plus a Bash call, and a final reply. */
function writeSession(projects: string, s: SessionSpec): void {
  const folder = join(projects, s.cwd.replace(/\//g, '-'));
  mkdirSync(folder, { recursive: true });
  const t0 = utc(s.start).getTime();
  const ts = (min: number) => new Date(t0 + min * 60_000).toISOString();
  const common = { cwd: s.cwd, gitBranch: s.branch ?? 'feature/x', sessionId: s.id };
  const edits = s.edits ?? [];
  const uses = [
    ...edits.map((p, i) => ({
      type: 'tool_use',
      id: `e${i}`,
      name: 'Edit',
      input: { file_path: p },
    })),
    { type: 'tool_use', id: 'sh', name: 'Bash', input: { command: 'git commit -m x' } },
  ];
  const results = [
    ...edits.map((_, i) => ({ type: 'tool_result', tool_use_id: `e${i}`, content: 'ok' })),
    { type: 'tool_result', tool_use_id: 'sh', content: s.resultText ?? 'done' },
  ];
  const lines = [
    {
      type: 'user',
      uuid: 'u1',
      parentUuid: null,
      timestamp: ts(0),
      message: { role: 'user', content: s.prompt ?? 'Do it' },
      ...common,
    },
    {
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'u1',
      timestamp: ts(1),
      message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: uses },
      ...common,
    },
    {
      type: 'user',
      uuid: 'u2',
      parentUuid: 'a1',
      timestamp: ts(2),
      message: { role: 'user', content: results },
      ...common,
    },
    {
      type: 'assistant',
      uuid: 'a2',
      parentUuid: 'u2',
      timestamp: ts(30),
      message: {
        id: 'm2',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: s.reply ?? 'Finished.' }],
      },
      ...common,
    },
  ];
  writeFileSync(
    join(folder, `${s.id}.jsonl`),
    `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
  );
}

let repo: { root: string; hashes: string[] };
let projects: string;
let config: Config;

function world(extra: Partial<Parameters<typeof fromDocument>[0]> = {}) {
  config = fromDocument({
    auto_discover: false,
    store: [{ name: 'claude-code', format: 'claude-code', root: projects }],
    ...extra,
  });
}

beforeEach(() => {
  repo = makeRepo();
  projects = join(tempDir(), 'projects');
  const r = repo.root;
  const [h1, h2] = repo.hashes as [string, string];
  // Edited a changed file and made a commit.
  writeSession(projects, {
    id: '11111111-made',
    cwd: r,
    start: '2026-11-20T09:50:00Z',
    edits: [`${r}/a.py`, `${r}/other.py`],
    resultText: `[feature/x ${h1.slice(0, 7)}] add a.py\n 1 file changed`,
  });
  // Only mentions a commit, from a subfolder, on another branch.
  writeSession(projects, {
    id: '22222222-mention',
    cwd: `${r}/sub`,
    start: '2026-11-21T09:00:00Z',
    branch: 'main',
    resultText: `${h2.slice(0, 10)} add b.md`,
    prompt: 'Review the log for the café parser',
  });
  // Another repo.
  writeSession(projects, {
    id: '33333333-elsewhere',
    cwd: '/tmp/elsewhere',
    start: '2026-11-20T10:00:00Z',
    edits: ['/tmp/elsewhere/a.py'],
  });
  // Too old for the window.
  writeSession(projects, { id: '44444444-old', cwd: r, start: '2026-11-01T09:00:00Z' });
  // Carries a credential in its prompt.
  writeSession(projects, {
    id: '55555555-secret',
    cwd: r,
    start: '2026-11-25T09:00:00Z',
    prompt: `Use this key ${KEY} for the export`,
    branch: 'other',
  });
  world();
});

const find = (req: FindRequest, extra: Partial<Parameters<typeof findSessions>[1]> = {}) =>
  findSessions(req, { config, now: NOW, ...extra });
const ids = (r: ReturnType<typeof find>) => r.candidates.map((c) => c.ref);

describe('paths', () => {
  it('matches repo roots on component boundaries', () => {
    expect(inRepo(['/r/x/y'], ['/r/x'])).toBe(true);
    expect(inRepo(['/r/xy'], ['/r/x'])).toBe(false);
    expect(inRepo(['relative'], ['/r/x'])).toBe(false);
    expect(repoRelative('/r/x/a/b.py', ['/r/x'])).toBe('a/b.py');
    expect(repoRelative('./a.py', ['/r/x'])).toBe('a.py');
    expect(repoRelative('/elsewhere/a.py', ['/r/x'])).toBeUndefined();
  });
});

describe('change search', () => {
  it('ranks by tier with reasons, and filters by repo and window', () => {
    const r = find({ repoPath: repo.root, change: {} });
    expect(ids(r)).toEqual([
      'claude-code:11111111',
      'claude-code:22222222',
      'claude-code:55555555',
    ]);
    expect(r.searched.change).toMatchObject({
      base: 'main',
      base_source: 'fallback',
      branch: 'feature/x',
      commits: 2,
      committed_files: 2,
      uncommitted_files: 0,
      note: null,
    });
    expect(r.searched.window).toEqual({
      from: '2026-11-18T10:00:00Z',
      to: '2026-11-26T18:00:00Z',
      derived_from: 'first_commit_minus_pad',
    });
    const [top, mention, secret] = r.candidates;
    expect(top?.tier).toBe('strong');
    expect(top?.signals).toEqual({
      files_touched: ['a.py'],
      files_touched_uncommitted: [],
      commits_made: [repo.hashes[0]],
      commits_mentioned: [],
      branch_match: true,
      commits_during: 1,
    });
    expect(top?.reasons).toEqual([
      'edited 1 of 2 changed files: a.py',
      `made 1 of 2 commits: ${repo.hashes[0]?.slice(0, 8)}`,
      'branch feature/x matches',
      'active 2026-11-20 09:50–10:20 (1 commit in range)',
    ]);
    expect(mention?.tier).toBe('possible');
    expect(mention?.signals?.commits_mentioned).toEqual([repo.hashes[1]]);
    expect(mention?.reasons).toContain('branch main differs');
    expect(secret?.tier).toBe('time_only');
    expect(top?.user_turns).toBe(1);
    expect(r.omitted_by_tier).toEqual({ strong: 0, possible: 0, time_only: 0 });
  });

  it('scrubs first prompts in rows', () => {
    const secret = find({ repoPath: repo.root, change: {} }).candidates.find((c) =>
      c.ref.endsWith('55555555'),
    );
    expect(secret?.first_prompt).toBe('Use this key [redacted: aws-access-key] for the export');
  });

  it('scrubs a first prompt before cutting it, so a key across the cut is still caught', () => {
    // The key starts at character 150 and the row keeps 160: cut first, it would no longer match.
    writeSession(projects, {
      id: '66666666-straddle',
      cwd: repo.root,
      start: '2026-11-25T10:00:00Z',
      prompt: `${'word '.repeat(30)}${KEY} and more`,
    });
    const row = find({ repoPath: repo.root, change: {} }).candidates.find((c) =>
      c.ref.endsWith('66666666'),
    );
    expect(row?.first_prompt).toMatch(/ \[redacted…$/);
    expect(row?.first_prompt).not.toContain('AKIA');
  });

  it('counts uncommitted edits, and untracked files only when asked', () => {
    writeFileSync(join(repo.root, 'README.md'), 'changed\n');
    writeFileSync(join(repo.root, 'new.txt'), 'scratch\n');
    writeSession(projects, {
      id: '66666666-wip',
      cwd: repo.root,
      start: '2026-11-26T08:00:00Z',
      edits: [`${repo.root}/README.md`, `${repo.root}/new.txt`],
    });
    const r = find({ repoPath: repo.root, change: {} });
    expect(r.searched.change?.uncommitted_files).toBe(1);
    const wip = r.candidates.find((c) => c.ref.endsWith('66666666'));
    expect(wip?.tier).toBe('strong');
    expect(wip?.signals?.files_touched_uncommitted).toEqual(['README.md']);
    expect(wip?.reasons[0]).toBe('edited 1 of 3 changed files: README.md (1 uncommitted)');

    const withUntracked = find({ repoPath: repo.root, change: { includeUntracked: true } });
    expect(
      withUntracked.candidates.find((c) => c.ref.endsWith('66666666'))?.signals?.files_touched,
    ).toEqual(['README.md', 'new.txt']);
    const committedOnly = find({ repoPath: repo.root, change: { includeUncommitted: false } });
    expect(committedOnly.searched.change?.uncommitted_files).toBe(0);
  });

  it('uses the last pad when the branch has no commits yet', () => {
    git(repo.root, ['checkout', '-q', '-b', 'fresh', 'main']);
    const r = find({ repoPath: repo.root, change: { pad: '2d' } });
    expect(r.searched.change?.commits).toBe(0);
    expect(r.searched.change?.note).toBe('no commits on this branch yet; window is the last 2d');
    expect(r.searched.window).toMatchObject({
      from: '2026-11-24T18:00:00Z',
      derived_from: 'pad_before_now',
    });
    expect(ids(r)).toEqual(['claude-code:55555555']);
  });

  it('lets since and until override the derived window', () => {
    const r = find({ repoPath: repo.root, change: {}, since: '2026-11-25', until: '2026-11-25' });
    expect(r.searched.window.derived_from).toBe('since_until');
    expect(ids(r)).toEqual(['claude-code:55555555']);
  });

  it('applies a query as a filter, never a boost', () => {
    const r = find({ repoPath: repo.root, change: {}, query: 'cafe' });
    expect(ids(r)).toEqual(['claude-code:22222222']);
    expect(r.candidates[0]?.tier).toBe('possible');
  });

  it('cuts rows from the bottom and counts what was cut per tier', () => {
    const r = find({ repoPath: repo.root, change: {}, limit: 1 });
    expect(r.total).toBe(3);
    expect(r.returned).toBe(1);
    expect(r.omitted_by_tier).toEqual({ strong: 0, possible: 1, time_only: 1 });
  });

  it('maps paths from another machine before matching', () => {
    writeSession(projects, {
      id: '77777777-devbox',
      cwd: '/home/dev/repo',
      start: '2026-11-22T09:00:00Z',
      edits: ['/home/dev/repo/b.md'],
    });
    expect(ids(find({ repoPath: repo.root, change: {} }))).not.toContain('claude-code:77777777');
    world({
      store: [
        {
          name: 'claude-code',
          format: 'claude-code',
          root: projects,
          path_map: { '/home/dev/repo': repo.root },
        },
      ],
    });
    const mapped = find({ repoPath: repo.root, change: {} }).candidates.find((c) =>
      c.ref.endsWith('77777777'),
    );
    expect(mapped?.signals?.files_touched).toEqual(['b.md']);
    expect(mapped?.paths).toEqual(['/home/dev/repo']); // shown as recorded
  });

  it('needs a repo path, an absolute one, and a valid pad', () => {
    expect(() => find({ change: {} })).toThrow(SearchError);
    expect(() => find({ repoPath: 'relative', change: {} })).toThrow(/absolute/);
    expect(() => find({ repoPath: repo.root, change: { pad: 'soon' } })).toThrow(
      /pad must be a duration/,
    );
    expect(() => find({ repoPath: repo.root, change: { base: 'nope' } })).toThrow(GitError);
  });
});

describe('base resolution', () => {
  it('takes the argument, then the config, then origin/HEAD, then main or master', () => {
    const w: string[] = [];
    expect(resolveBase(repo.root, { base: 'main' }, w)).toEqual({
      base: 'main',
      source: 'argument',
    });
    expect(() => resolveBase(repo.root, { base: 'nope' }, w)).toThrow(/doesn't resolve/);
    git(repo.root, ['branch', 'develop', 'main']);
    expect(resolveBase(repo.root, { configBase: 'develop' }, w)).toEqual({
      base: 'develop',
      source: 'config',
    });
    expect(resolveBase(repo.root, {}, w)).toEqual({ base: 'main', source: 'fallback' });
    git(repo.root, ['update-ref', 'refs/remotes/origin/trunk', 'main']);
    git(repo.root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    expect(resolveBase(repo.root, {}, w)).toEqual({ base: 'origin/trunk', source: 'origin_head' });
    expect(resolveBase(repo.root, { configBase: 'trunk' }, w)).toEqual({
      base: 'origin/trunk',
      source: 'config',
    });
    const warnings: string[] = [];
    expect(resolveBase(repo.root, { configBase: 'missing' }, warnings).source).toBe('origin_head');
    expect(warnings).toEqual([
      "search.default_base 'missing' doesn't resolve here; trying origin/HEAD",
    ]);
  });
});

describe('search without a change', () => {
  it('filters by repo and window, newest first, with no tiers', () => {
    const r = find({ repoPath: repo.root, since: '30d' });
    expect(ids(r)).toEqual([
      'claude-code:55555555',
      'claude-code:22222222',
      'claude-code:11111111',
      'claude-code:44444444',
    ]);
    expect(r.candidates.every((c) => c.tier === null && c.signals === null)).toBe(true);
    expect(r.omitted_by_tier).toBeNull();
    expect(r.searched.window.derived_from).toBe('since_until');
  });

  it('defaults to the last window_days, across every repo', () => {
    // The last 7 days: from 2026-11-19T18:00Z.
    expect(ids(find({}))).toEqual([
      'claude-code:55555555',
      'claude-code:22222222',
      'claude-code:33333333',
      'claude-code:11111111',
    ]);
    expect(ids(find({ since: '30d' }))).toContain('claude-code:33333333');
  });

  it('matches every term, phrases as a unit, ignoring case and accents', () => {
    expect(ids(find({ since: '30d', query: 'REVIEW Café' }))).toEqual(['claude-code:22222222']);
    expect(ids(find({ since: '30d', query: '"log for the"' }))).toEqual(['claude-code:22222222']);
    expect(ids(find({ since: '30d', query: 'review export' }))).toEqual([]);
    const hit = find({ since: '30d', query: 'review' }).candidates[0];
    expect(hit?.text_match).toEqual({
      hits: 3, // with no title of its own, a session takes its first prompt as the title
      where: { title: 1, first_prompt: 1, user_turns: 1 },
      snippet: 'Review the log for the café parser',
    });
    expect(hit?.reasons).toContain(
      'matches "review" 3 times (title 1, first prompt 1, user turns 1)',
    );
  });

  it('searches agent text only with scope all, and never snippets it', () => {
    expect(ids(find({ since: '30d', query: 'finished' }))).toEqual([]);
    const all = find({ since: '30d', query: 'finished', scope: 'all' });
    expect(all.candidates.length).toBe(5);
    expect(all.candidates[0]?.text_match).toMatchObject({ where: { assistant: 1 }, snippet: null });
  });

  it('scrubs snippets', () => {
    const r = find({ since: '30d', query: 'key' });
    expect(r.candidates[0]?.text_match?.snippet).toBe(
      'Use this key [redacted: aws-access-key] for the export',
    );
  });

  it('flags the likely current session', () => {
    const soon = utc('2026-11-25T09:35:00Z');
    const byClient = find({}, { clientFormat: 'claude-code', now: soon });
    expect(byClient.candidates.filter((c) => c.likely_current).map((c) => c.ref)).toEqual([
      'claude-code:55555555',
    ]);
    expect(
      find({}, { clientFormat: 'kiro-v3', now: soon }).candidates.some((c) => c.likely_current),
    ).toBe(false);
    const byId = find({ since: '30d', sessionId: '22222222' });
    expect(byId.candidates.filter((c) => c.likely_current).map((c) => c.ref)).toEqual([
      'claude-code:22222222',
    ]);
  });

  it('keeps a session that fails to parse, marked', () => {
    const failing: TranscriptSource = {
      store: 'claude-code',
      format: 'claude-code',
      displayName: 'Claude Code',
      root: projects,
      available: () => true,
      listSessions: (): SessionSummary[] => [
        {
          store: 'claude-code',
          format: 'claude-code',
          sessionId: 'broken-1',
          path: '/x',
          sizeBytes: 1,
          paths: [],
          startedAt: utc('2026-11-25T00:00:00Z'),
          updatedAt: utc('2026-11-25T01:00:00Z'),
        },
      ],
      load: () => {
        throw new Error('boom');
      },
    };
    const r = find({}, { sources: [failing] });
    expect(r.candidates).toEqual([
      expect.objectContaining({
        ref: 'claude-code:broken-1',
        parse_error: true,
        reasons: ['could not be parsed'],
        user_turns: null,
      }),
    ]);
  });

  it('reports the searched stores, and warns about a path outside git', () => {
    const r = find({ repoPath: '/tmp/elsewhere', since: '30d' });
    expect(ids(r)).toEqual(['claude-code:33333333']);
    expect(r.warnings).toEqual([
      "/tmp/elsewhere isn't in a git repository; matching the path as given",
    ]);
    expect(r.searched.stores).toEqual([
      {
        name: 'claude-code',
        format: 'claude-code',
        root: projects,
        origin: 'config',
        status: 'ok',
        sessions: 5,
      },
    ]);
  });

  it('rejects bad requests', () => {
    expect(() => find({ stores: ['nope'] })).toThrow(/unknown store 'nope'/);
    expect(() => find({ limit: 51 })).toThrow(/limit/);
    expect(() => find({ scope: 'some' as never })).toThrow(/scope/);
    expect(() => find({ query: '  ' })).toThrow(/no terms/);
    expect(() => find({ since: 'whenever' })).toThrow(DateError);
    expect(() => find({ since: '2026-11-26', until: '2026-11-20' })).toThrow(/after until/);
  });
});

describe('text helpers', () => {
  it('normalizes case, accents, ligatures and sharp s', () => {
    expect(normalize('  Café  ÉCOLE\nﬁne Straße İstanbul ')).toBe(
      'cafe ecole fine strasse istanbul',
    );
    expect(parseQuery('Parser "Export  Flow" parser')).toEqual(['parser', 'export flow']);
  });
});

describe('dates', () => {
  const now = new Date(2026, 10, 26, 15, 30); // local time; tests pin TZ=UTC
  it('reads every form', () => {
    expect(parseBound('2026-11-20', 'since', now)).toEqual(new Date(2026, 10, 20, 0, 0, 0, 0));
    expect(parseBound('2026-11-20', 'until', now)).toEqual(new Date(2026, 10, 20, 23, 59, 59, 999));
    expect(parseBound('2026-11-20T09:30', 'since', now)).toEqual(new Date(2026, 10, 20, 9, 30));
    expect(parseBound('2026-11-20T09:30:00Z', 'since', now)).toEqual(utc('2026-11-20T09:30:00Z'));
    expect(parseBound('2026-11-20T22:30:00+13:00', 'since', now)).toEqual(
      utc('2026-11-20T09:30:00Z'),
    );
    expect(parseBound('48h', 'since', now)).toEqual(new Date(now.getTime() - 48 * 3_600_000));
    expect(parseBound('2w', 'since', now)).toEqual(new Date(now.getTime() - 14 * 86_400_000));
    expect(parseBound('now', 'until', now)).toEqual(now);
    expect(parseBound('today', 'since', now)).toEqual(new Date(2026, 10, 26));
    expect(parseBound('yesterday', 'until', now)).toEqual(new Date(2026, 10, 25, 23, 59, 59, 999));
  });

  it('rejects anything else, listing the accepted forms', () => {
    expect(() => parseBound('next tuesday', 'since', now)).toThrow(/use an ISO date/);
    expect(() => parseBound('2026-02-31', 'since', now)).toThrow(DateError);
    expect(() => parseBound('2026-11-20 09:30', 'since', now)).toThrow(DateError);
  });
});

describe('outline', () => {
  it('lists prompts, files and commits, scrubbed, relative to the repo', () => {
    writeSession(projects, {
      id: '88888888-outline',
      cwd: repo.root,
      start: '2026-11-22T09:00:00Z',
      edits: [`${repo.root}/a.py`],
      prompt: `First ask with ${KEY}`,
      resultText: `[feature/x ${repo.hashes[0]?.slice(0, 7)}] add a.py`,
    });
    const outline = sessionOutline('claude-code:88888888', {
      config,
      sources: sourcesFor(config),
      repoPath: repo.root,
    });
    expect(outline).toMatchObject({
      ref: 'claude-code:88888888',
      title: `First ask with [redacted: aws-access-key]`,
      user_turns: 1,
      subagents: 0,
      prompts: [{ n: 1, text: 'First ask with [redacted: aws-access-key]' }],
      prompts_omitted: 0,
      files_written: ['a.py'],
      commits_made: [repo.hashes[0]?.slice(0, 7)],
      git_branch: 'feature/x',
    });
  });

  it('scrubs a prompt before cutting it, so a key across the cut is still caught', () => {
    // The key starts at character 190 and the outline keeps 200.
    writeSession(projects, {
      id: '99999999-straddle',
      cwd: repo.root,
      start: '2026-11-22T09:00:00Z',
      prompt: `${'word '.repeat(38)}${KEY} and more`,
    });
    const outline = sessionOutline('claude-code:99999999', { config, sources: sourcesFor(config) });
    expect(outline.prompts[0]?.text).toMatch(/ \[redacted…$/);
    expect(outline.prompts[0]?.text).not.toContain('AKIA');
  });

  it('numbers prompts as the HTML does, skipping a prompt with no text but not its number', () => {
    // A turn holding only a context note is prompt 1 in the HTML, so the first text is prompt 2.
    const conv = conversationForTest({
      sessionId: 'abcdef12-context',
      turns: [
        { id: 'u1', role: 'user', blocks: [context('Selected lines', 'a.ts:1-4')] },
        { id: 'u2', role: 'user', blocks: [text('Explain this')] },
      ],
    });
    const summary: SessionSummary = {
      store: 'claude-code',
      format: 'claude-code',
      sessionId: conv.sessionId,
      path: '/x',
      sizeBytes: 1,
      paths: [],
    };
    const source: TranscriptSource = {
      store: 'claude-code',
      format: 'claude-code',
      displayName: 'Claude Code',
      root: '/x',
      available: () => true,
      listSessions: () => [summary],
      load: () => conv,
    };
    const outline = sessionOutline('claude-code:abcdef12', { config, sources: [source] });
    expect(outline.user_turns).toBe(2);
    expect(outline.prompts).toEqual([{ n: 2, text: 'Explain this' }]);
    expect(outline.prompts_omitted).toBe(0);
  });
});
