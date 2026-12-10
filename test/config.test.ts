import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyPathMap,
  availableSourcesFor,
  checkPattern,
  configPath,
  defaultExportDir,
  fromDocument,
  projectConfigPath,
  projectKey,
  loadConfig,
  SEARCH_DEFAULTS,
  sourcesFor,
  storeStatus,
  type Config,
} from '../src/core/config.js';
import { BUILT_IN_RULES, scrub } from '../src/core/scrub.js';
import { conversationForTest, findSession, refOf, text } from './support/core.js';
import { fixture, tempDir } from './support/fixtures.js';

let home: string;
let env: NodeJS.ProcessEnv;
const saved = { ...process.env };

beforeEach(() => {
  home = tempDir();
  env = { CHAT_EXPORT_HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  // Sources built from the config write the Claude Code index cache; keep it out of the real one.
  process.env.XDG_CACHE_HOME = join(home, '.cache');
});

afterEach(() => {
  process.env = { ...saved };
});

function writeConfig(toml: string, file = join(home, '.config', 'ai-chat-export', 'config.toml')) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, toml);
  return file;
}

const names = (c: Config) => c.stores.map((s) => s.name);

describe('loading', () => {
  it('uses the default stores and settings with no config file', () => {
    const c = loadConfig({ env });
    expect(c.file).toBeUndefined();
    expect(c.warnings).toEqual([]);
    expect(c.stores).toEqual([
      expect.objectContaining({
        name: 'claude-code',
        format: 'claude-code',
        root: join(home, '.claude', 'projects'),
        origin: 'default',
        enabled: true,
      }),
      expect.objectContaining({ name: 'kiro-v3', root: join(home, '.kiro', 'sessions') }),
      expect.objectContaining({
        name: 'kiro-cli-v2',
        root: join(home, '.kiro', 'sessions', 'cli'),
      }),
    ]);
    expect(c.search).toEqual(SEARCH_DEFAULTS);
    expect(c.export).toEqual({
      dir: join(home, '.ai-chat-export', 'delivered'),
      origin: 'default',
    });
    expect(c.scrub.patterns).toEqual([]);
  });

  it('looks in --config, then CHAT_EXPORT_CONFIG, then XDG', () => {
    expect(configPath({ env })).toEqual({
      path: join(home, '.config', 'ai-chat-export', 'config.toml'),
      explicit: false,
    });
    expect(configPath({ env: { ...env, CHAT_EXPORT_CONFIG: '/etc/x.toml' } }).path).toBe(
      '/etc/x.toml',
    );
    expect(
      configPath({ env: { ...env, CHAT_EXPORT_CONFIG: '/etc/x.toml' }, path: '~/y.toml' }).path,
    ).toBe(join(home, 'y.toml'));
    expect(configPath({ env: { CHAT_EXPORT_HOME: home } }).path).toBe(
      join(home, '.config', 'ai-chat-export', 'config.toml'),
    );
  });

  it('reads the XDG file and records which file it read', () => {
    const file = writeConfig('[search]\ndefault_limit = 5\n');
    const c = loadConfig({ env });
    expect(c.file).toBe(file);
    expect(c.search.defaultLimit).toBe(5);
  });

  it('warns about a missing explicit file and uses the defaults', () => {
    const c = loadConfig({ env, path: join(home, 'nope.toml') });
    expect(c.warnings).toEqual([
      `config file ${join(home, 'nope.toml')} not found; using the defaults`,
    ]);
    expect(names(c)).toEqual(['claude-code', 'kiro-v3', 'kiro-cli-v2']);
  });

  it('warns about invalid TOML and uses the defaults', () => {
    writeConfig('[search\n');
    const c = loadConfig({ env });
    expect(c.file).toBeUndefined();
    expect(c.warnings[0]).toMatch(/isn't valid TOML/);
    expect(names(c)).toHaveLength(3);
  });
});

describe('per-project config', () => {
  it('keys projects by their absolute path, like Claude Code', () => {
    expect(projectKey('/Users/me/src/app')).toBe('-Users-me-src-app');
    expect(projectConfigPath('/Users/me/src/app', env)).toBe(
      join(home, '.config', 'ai-chat-export', 'projects', '-Users-me-src-app', 'config.toml'),
    );
  });

  it('uses --project after --config, ahead of CHAT_EXPORT_CONFIG and the user file', () => {
    const project = '/Users/me/src/app';
    const withEnv = { ...env, CHAT_EXPORT_CONFIG: '/etc/x.toml' };
    expect(configPath({ env: withEnv, project })).toEqual({
      path: projectConfigPath(project, env),
      explicit: false,
    });
    expect(configPath({ env: withEnv, project, path: '/tmp/y.toml' }).path).toBe('/tmp/y.toml');
  });

  it('reads the project file, and never falls back to the user-level one', () => {
    writeConfig('[search]\ndefault_limit = 5\n'); // the user-level file
    const project = join(home, 'src', 'app');
    const missing = loadConfig({ env, project });
    expect(missing.warnings).toEqual([]);
    expect(missing.file).toBeUndefined();
    expect(missing.path).toBe(projectConfigPath(project, env));
    expect(missing.search.defaultLimit).toBe(SEARCH_DEFAULTS.defaultLimit);
    writeConfig('[search]\ndefault_limit = 9\n', projectConfigPath(project, env));
    expect(loadConfig({ env, project }).search.defaultLimit).toBe(9);
  });
});

describe('stores', () => {
  it('overrides a default root, adds a store, and disables one', () => {
    const c = fromDocument(
      {
        store: [
          { name: 'claude-code', root: '~/custom/claude' },
          { name: 'claude-work', format: 'claude-code', root: '/data/work/projects' },
          { name: 'kiro-cli-v2', enabled: false },
        ],
      },
      { env },
    );
    expect(c.warnings).toEqual([]);
    expect(c.stores.map((s) => [s.name, s.format, s.root, s.enabled, s.origin])).toEqual([
      ['claude-code', 'claude-code', join(home, 'custom', 'claude'), true, 'config'],
      ['kiro-v3', 'kiro-v3', join(home, '.kiro', 'sessions'), true, 'default'],
      ['kiro-cli-v2', 'kiro-cli-v2', join(home, '.kiro', 'sessions', 'cli'), false, 'config'],
      ['claude-work', 'claude-code', '/data/work/projects', true, 'config'],
    ]);
    expect(sourcesFor(c).map((s) => s.store)).toEqual(['claude-code', 'kiro-v3', 'claude-work']);
  });

  it('keeps only configured stores without auto-discovery', () => {
    const c = fromDocument(
      { auto_discover: false, store: [{ name: 'work', format: 'kiro-v3', root: '/k' }] },
      { env },
    );
    expect(names(c)).toEqual(['work']);
  });

  it('warns about and skips bad store entries', () => {
    const c = fromDocument(
      {
        auto_discover: 'yes',
        store: [
          'nope',
          { format: 'claude-code', root: '/x' },
          { name: 'Bad Name', format: 'claude-code', root: '/x' },
          { name: 'extra', format: 'cursor', root: '/x' },
          { name: 'extra2', root: '/x' },
          { name: 'extra3', format: 'kiro-v3' },
          { name: 'extra4', format: 'kiro-v3', root: 7 },
          { name: 'ok', format: 'kiro-v3', root: '/k', colour: 'blue', enabled: 'no' },
          { name: 'ok', format: 'kiro-v3', root: '/k2' },
        ],
        surprise: 1,
      },
      { env },
    );
    expect(c.warnings).toEqual([
      "unknown config key 'surprise' is ignored",
      'auto_discover must be true or false; using true',
      "[[store]] #1 isn't a table; skipped",
      '[[store]] #2 needs a name of lowercase letters, digits and dashes; skipped',
      '[[store]] #3 needs a name of lowercase letters, digits and dashes; skipped',
      "store 'extra' has an unknown format; expected one of claude-code, kiro-v3, kiro-cli-v2; skipped",
      "store 'extra2' needs a format (claude-code, kiro-v3, kiro-cli-v2); skipped",
      "store 'extra3' needs a root; skipped",
      "store 'extra4' has a root that isn't a path; skipped",
      "unknown config key 'store.colour' is ignored",
      "store 'ok': enabled must be true or false; using true",
      "store 'ok' is defined twice; the first definition wins",
    ]);
    expect(c.stores.find((s) => s.name === 'ok')?.root).toBe('/k');
  });

  it('reports each store as ok, missing or disabled', () => {
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
    const c = fromDocument({ store: [{ name: 'kiro-cli-v2', enabled: false }] }, { env });
    expect(c.stores.map((s) => [s.name, storeStatus(s)])).toEqual([
      ['claude-code', 'ok'],
      ['kiro-v3', 'missing'],
      ['kiro-cli-v2', 'disabled'],
    ]);
    expect(availableSourcesFor(c).map((s) => s.store)).toEqual(['claude-code']);
  });

  it('resolves refs across two stores of the same format', () => {
    const a = join(home, 'a');
    const b = join(home, 'b');
    cpSync(fixture('claude-code', 'index'), a, { recursive: true });
    cpSync(fixture('claude-code', 'index'), b, { recursive: true });
    const c = fromDocument(
      {
        auto_discover: false,
        store: [
          { name: 'claude-code', root: a },
          { name: 'claude-work', format: 'claude-code', root: b },
        ],
      },
      { env },
    );
    const sources = availableSourcesFor(c);
    const [first] = sources[0]?.listSessions() ?? [];
    expect(first).toBeDefined();
    const id = first?.sessionId.slice(0, 8) as string;
    expect(refOf(findSession(`claude-work:${id}`, sources).summary)).toBe(
      `claude-work:${first?.sessionId.slice(0, 8)}`,
    );
    expect(findSession(`claude-code:${id}`, sources).source.store).toBe('claude-code');
    expect(() => findSession(id, sources)).toThrow(/ambiguous/);
  });
});

describe('path_map', () => {
  it('parses absolute prefixes, longest first, and warns about bad entries', () => {
    const c = fromDocument(
      {
        store: [
          {
            name: 'devbox',
            format: 'kiro-v3',
            root: '/m',
            path_map: {
              '/home/me': '/Users/me',
              '/home/me/src/': '/Volumes/src',
              relative: '/x',
              '/y': 3,
            },
          },
        ],
      },
      { env },
    );
    const devbox = c.stores.find((s) => s.name === 'devbox');
    expect(devbox?.pathMap).toEqual([
      ['/home/me/src', '/Volumes/src'],
      ['/home/me', '/Users/me'],
    ]);
    expect(c.warnings).toEqual([
      "store 'devbox': path_map entry 'relative' needs absolute paths on both sides; ignored",
      "store 'devbox': path_map entry '/y' needs absolute paths on both sides; ignored",
    ]);
  });

  it('rewrites the longest prefix on a component boundary', () => {
    const map: [string, string][] = [
      ['/home/me/src', '/Volumes/src'],
      ['/home/me', '/Users/me'],
    ];
    expect(applyPathMap('/home/me/src/app/a.py', map)).toBe('/Volumes/src/app/a.py');
    expect(applyPathMap('/home/me/notes', map)).toBe('/Users/me/notes');
    expect(applyPathMap('/home/me', map)).toBe('/Users/me');
    expect(applyPathMap('/home/meow/x', map)).toBe('/home/meow/x');
    expect(applyPathMap('/elsewhere', map)).toBe('/elsewhere');
  });
});

describe('settings', () => {
  it('reads search and export settings', () => {
    const c = fromDocument(
      {
        search: { default_base: 'develop', window_days: 14, pad: '3d', default_limit: 30 },
        export: { dir: '~/outbox' },
      },
      { env },
    );
    expect(c.warnings).toEqual([]);
    expect(c.search).toEqual({
      defaultBase: 'develop',
      windowDays: 14,
      pad: '3d',
      padMs: 3 * 86_400_000,
      defaultLimit: 30,
    });
    expect(c.export).toEqual({ dir: join(home, 'outbox'), origin: 'config' });
  });

  it('delivers to ~/.ai-chat-export/delivered when [export] dir is unset', () => {
    const fallback = { dir: join(home, '.ai-chat-export', 'delivered'), origin: 'default' };
    expect(defaultExportDir(env)).toBe(fallback.dir);
    expect(fromDocument({}, { env }).export).toEqual(fallback);
    expect(fromDocument({ export: {} }, { env }).export).toEqual(fallback);
  });

  it('warns about bad settings and keeps the defaults', () => {
    const c = fromDocument(
      {
        search: { default_base: '', window_days: -1, pad: 'soon', default_limit: 99, extra: 1 },
        export: { dir: 3 },
      },
      { env },
    );
    expect(c.search).toEqual(SEARCH_DEFAULTS);
    expect(c.export).toEqual({
      dir: join(home, '.ai-chat-export', 'delivered'),
      origin: 'default',
    });
    expect(c.warnings).toEqual([
      "unknown config key 'search.extra' is ignored",
      'search.default_base must be a branch name; ignored',
      'search.window_days must be a positive number; using 7',
      'search.pad must be a duration such as 48h, 2d or 90m; using 48h',
      'search.default_limit must be a whole number from 1 to 50; using 15',
      'export.dir must be a path; using ~/.ai-chat-export/delivered',
    ]);
  });

  it('reads the review port, and warns about anything but a whole number from 1024 to 65535', () => {
    expect(fromDocument({}, { env }).review).toEqual({});
    for (const port of [1024, 8377, 65535]) {
      const c = fromDocument({ review: { port } }, { env });
      expect(c.warnings).toEqual([]);
      expect(c.review).toEqual({ port });
    }
    const bad = 'review.port must be a whole number from 1024 to 65535; using a free port';
    for (const port of [0, 80, 1023, 65536, 8377.5, '8377', true]) {
      const c = fromDocument({ review: { port } }, { env });
      expect(c.review).toEqual({});
      expect(c.warnings).toEqual([bad]);
    }
    expect(fromDocument({ review: 8377 }, { env }).warnings).toEqual([
      '[review] must be a table; ignored',
    ]);
    const extra = fromDocument({ review: { port: 8377, host: '0.0.0.0' } }, { env });
    expect(extra.review).toEqual({ port: 8377 });
    expect(extra.warnings).toEqual(["unknown config key 'review.host' is ignored"]);
  });
});

describe('scrub patterns', () => {
  it('adds valid patterns, which then redact under their own names', () => {
    const c = fromDocument(
      {
        scrub: {
          patterns: [
            { name: 'internal-token', regex: 'itk_[A-Za-z0-9]{8}' },
            { name: 'ticket', regex: 'secret-ticket-\\d+', flags: 'i' },
          ],
        },
      },
      { env },
    );
    expect(c.warnings).toEqual([]);
    const conv = conversationForTest({
      turns: [
        { id: 'u', role: 'user', blocks: [text('use itk_ABCD1234 and SECRET-TICKET-42 please')] },
      ],
    });
    expect(scrub(conv, [...BUILT_IN_RULES, ...c.scrub.patterns])).toEqual({
      'internal-token': 1,
      ticket: 1,
    });
    expect(conv.turns[0]?.blocks[0]).toEqual(
      text('use [redacted: internal-token] and [redacted: ticket] please'),
    );
  });

  it('rejects bad, empty-matching and catastrophic patterns with warnings', () => {
    const c = fromDocument(
      {
        scrub: {
          patterns: [
            { name: 'Bad Name', regex: 'x' },
            { name: 'no-regex' },
            { name: 'bad-flags', regex: 'x', flags: 'gy' },
            { name: 'broken', regex: '([a-z' },
            { name: 'empty', regex: 'a*' },
            { name: 'lookbehind', regex: '(?<=a)' },
            { name: 'catastrophic', regex: '(a+)+$' },
            { name: 'fine', regex: 'tok_[0-9]+' },
            { name: 'fine', regex: 'dup' },
          ],
        },
      },
      { env },
    );
    expect(c.scrub.patterns.map((p) => p.name)).toEqual(['fine']);
    expect(c.warnings[0]).toBe(
      'scrub pattern #1 needs a name of lowercase letters, digits and dashes; skipped',
    );
    expect(c.warnings[1]).toBe("scrub pattern 'no-regex' needs a regex; skipped");
    expect(c.warnings[2]).toBe(
      "scrub pattern 'bad-flags': flags may only use i, m, s and u; skipped",
    );
    expect(c.warnings[3]).toMatch(/^scrub pattern 'broken' doesn't compile/);
    expect(c.warnings[4]).toBe("scrub pattern 'empty' can match an empty string; skipped");
    expect(c.warnings[5]).toBe("scrub pattern 'lookbehind' can match an empty string; skipped");
    expect(c.warnings[6]).toBe(
      "scrub pattern 'catastrophic' is too slow (over 50 ms on long input); skipped",
    );
    expect(c.warnings[7]).toBe("scrub pattern 'fine' is defined twice; skipped");
  });

  it('times patterns without hanging on catastrophic backtracking', () => {
    const started = performance.now();
    expect(checkPattern('(x+x+)+y').problem).toMatch(/too slow/);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(checkPattern('AKIA[0-9A-Z]{16}').regex).toBeInstanceOf(RegExp);
  });
});
