import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, type CliIO } from '../src/cli.js';
import { markDone, VERSION } from '../src/core/index.js';
import { fixture, tempDir } from './support/fixtures.js';

async function cli(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const io: CliIO = { out: (t) => (out += t), err: (t) => (err += t) };
  const code = await run(argv, io);
  return { code, out, err };
}

describe('cli', () => {
  it('prints the version as JSON', async () => {
    const r = await cli('--version');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ name: 'ai-chat-export', version: VERSION });
  });

  it('rejects arguments to version', async () => {
    const r = await cli('version', 'extra');
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).error.code).toBe('usage');
  });

  it('reports a deliver of a folder that is not a bundle, or with no bundle', async () => {
    const r = await cli('deliver', '/nowhere');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).error.code).toBe('export_failed');
    expect((await cli('deliver')).code).toBe(2);
  });

  it('refuses review without exactly one bundle, a bad port, or a folder that is not a bundle', async () => {
    expect(JSON.parse((await cli('review')).out).error.code).toBe('usage');
    expect(JSON.parse((await cli('review', '/x', '--port', 'abc')).out).error.code).toBe('usage');
    const r = await cli('review', '/nowhere');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).error.code).toBe('export_failed');
  });

  it('reports unknown commands as JSON errors', async () => {
    const r = await cli('frobnicate');
    expect(r.code).toBe(2);
    expect(JSON.parse(r.out).error.code).toBe('unknown_command');
  });

  it('shows usage with no command, exiting non-zero', async () => {
    const r = await cli();
    expect(r.code).toBe(2);
    expect(r.out).toContain('Usage: ai-chat-export');
  });

  it('shows usage for help, exiting zero', async () => {
    expect((await cli('help')).code).toBe(0);
  });
});

describe('cli with a fake home', () => {
  const saved = { ...process.env };
  let home: string;

  beforeEach(() => {
    // A fake home holding the fixture stores, and a cache that isn't the real one.
    home = tempDir();
    mkdirSync(join(home, '.claude'), { recursive: true });
    cpSync(fixture('claude-code', 'index'), join(home, '.claude', 'projects'), { recursive: true });
    mkdirSync(join(home, '.kiro'), { recursive: true });
    cpSync(fixture('kiro-v3'), join(home, '.kiro', 'sessions'), { recursive: true });
    cpSync(fixture('kiro-cli-v2'), join(home, '.kiro', 'sessions', 'cli'), { recursive: true });
    process.env.CHAT_EXPORT_HOME = home;
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it('exports sessions from two stores into one preview bundle', async () => {
    const out = join(home, 'previews');
    const r = await cli(
      'export',
      'kiro-v3:2a05a1d7',
      'kiro-cli-v2:3089cdb1',
      '--out',
      out,
      '--label',
      'Calc work',
      '--meta',
      'review=R-1',
    );
    expect(r.code).toBe(0);
    const preview = JSON.parse(r.out);
    expect(preview.kind).toBe('adhoc');
    expect(preview.sessions.map((s: { ref: string }) => s.ref)).toEqual([
      'kiro-v3:2a05a1d7',
      'kiro-cli-v2:3089cdb1',
    ]);
    expect(existsSync(preview.manifest)).toBe(true);
    const manifest = JSON.parse(readFileSync(preview.manifest, 'utf8'));
    expect(manifest.extensions).toEqual({ review: 'R-1' });
    expect(manifest.adhoc.label).toBe('Calc work');
  });

  it('reports unknown and ambiguous refs as JSON errors', async () => {
    const r = await cli('export', 'kiro-v3:ffffffff');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).error.code).toBe('session_not_found');
  });

  it('rejects bad export arguments as usage errors', async () => {
    expect(JSON.parse((await cli('export')).out).error.code).toBe('usage');
    expect((await cli('export', 'x', '--meta', 'novalue')).code).toBe(2);
    expect((await cli('export', 'x', '--bogus')).code).toBe(2);
  });

  it('finds sessions across stores by query and window', async () => {
    const r = await cli(
      'find',
      '--since',
      '2026-11-01',
      '--until',
      '2026-12-01',
      '--query',
      'median',
    );
    expect(r.code).toBe(0);
    const result = JSON.parse(r.out);
    expect(result.searched.query).toEqual({ terms: ['median'], scope: 'user' });
    expect(result.candidates.length).toBeGreaterThan(0);
    for (const c of result.candidates) {
      expect(['kiro-v3', 'kiro-cli-v2', 'claude-code']).toContain(c.store);
      expect(c.text_match.hits).toBeGreaterThan(0);
    }
  });

  it('rejects bad find arguments', async () => {
    expect(JSON.parse((await cli('find', '--base', 'main')).out).error.code).toBe('usage');
    expect(JSON.parse((await cli('find', '--since', 'whenever')).out).error.code).toBe(
      'invalid_request',
    );
    expect((await cli('find', '--scope', 'some')).code).toBe(2);
    expect((await cli('find', '--limit', 'x')).code).toBe(2);
    expect(JSON.parse((await cli('find', '--store', 'nope')).out).error.code).toBe(
      'invalid_request',
    );
  });

  it('outlines one session', async () => {
    const r = await cli('outline', 'kiro-v3:2a05a1d7');
    expect(r.code).toBe(0);
    const outline = JSON.parse(r.out);
    expect(outline.ref).toBe('kiro-v3:2a05a1d7');
    expect(outline.prompts[0].n).toBe(1);
    expect(outline.files_written).toEqual(['/home/user/project/calc.py']);
    expect((await cli('outline')).code).toBe(2);
  });

  it('records the change and signals when exporting with --change', async () => {
    const repo = join(home, 'repo');
    mkdirSync(repo);
    const g = (...a: string[]) =>
      execFileSync('git', a, {
        cwd: repo,
        env: {
          ...process.env,
          HOME: repo,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'D',
          GIT_AUTHOR_EMAIL: 'd@example.com',
          GIT_COMMITTER_NAME: 'D',
          GIT_COMMITTER_EMAIL: 'd@example.com',
        },
      });
    g('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    g('checkout', '-q', '-b', 'feature/y');
    const r = await cli(
      'export',
      'kiro-cli-v2:3089cdb1',
      '--change',
      '--repo',
      repo,
      '--out',
      join(home, 'p'),
    );
    expect(r.code).toBe(0);
    const manifest = JSON.parse(readFileSync(JSON.parse(r.out).manifest, 'utf8'));
    expect(manifest.kind).toBe('change');
    expect(manifest.change).toMatchObject({
      label: 'feature/y',
      branch: 'feature/y',
      base: 'main',
      commits: [],
    });
    expect(manifest.sessions[0].signals).toMatchObject({ files_touched: [], branch_match: null });
    expect((await cli('export', 'kiro-cli-v2:3089cdb1', '--repo', repo)).code).toBe(2);
  });

  it('smoke-tests every store with counts only', async () => {
    const r = await cli('smoke');
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    const byStore = Object.fromEntries(report.stores.map((s: { store: string }) => [s.store, s]));
    expect(Object.keys(byStore).sort()).toEqual(['claude-code', 'kiro-cli-v2', 'kiro-v3']);
    for (const s of report.stores) {
      expect(s.failures).toEqual({});
      expect(s.unsafe_html).toBe(0);
      expect(s.sessions).toBeGreaterThan(0);
    }
  });
});

describe('cli with a config file', () => {
  const saved = { ...process.env };
  let home: string;
  let config: string;

  beforeEach(() => {
    home = tempDir();
    cpSync(fixture('kiro-cli-v2'), join(home, 'kiro-cli'), { recursive: true });
    process.env.CHAT_EXPORT_HOME = home;
    config = join(home, 'chat-export.toml');
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  const write = (toml: string) => writeFileSync(config, toml);

  it('lists the resolved stores with their origin and status', async () => {
    write(
      [
        '[[store]]',
        'name = "kiro-cli-v2"',
        `root = "${join(home, 'kiro-cli')}"`,
        '[[store]]',
        'name = "kiro-v3"',
        'enabled = false',
        '[[store]]',
        'name = "devbox"',
        'format = "kiro-v3"',
        'root = "/nowhere"',
        'path_map = { "/home/me" = "/Users/me" }',
        '[scrub]',
        'patterns = [{ name = "calc", regex = "calc[.]py" }]',
        '[surprise]',
      ].join('\n'),
    );
    const r = await cli('stores', '--config', config);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.out);
    expect(report.config).toEqual({
      file: config,
      path: config,
      auto_discover: true,
      warnings: ["unknown config key 'surprise' is ignored"],
    });
    expect(
      report.stores.map((s: { name: string; origin: string; status: string }) => [
        s.name,
        s.origin,
        s.status,
      ]),
    ).toEqual([
      ['claude-code', 'default', 'missing'],
      ['kiro-v3', 'config', 'disabled'],
      ['kiro-cli-v2', 'config', 'ok'],
      ['devbox', 'config', 'missing'],
    ]);
    expect(report.stores[3].path_map).toEqual({ '/home/me': '/Users/me' });
    expect(report.scrub_patterns).toEqual(['calc']);
  });

  it('uses a project config from --project, and reports where it looked', async () => {
    const project = join(home, 'src', 'app');
    const key = project.replace(/[\\/:]/g, '-');
    const file = join(
      process.env.XDG_CONFIG_HOME as string,
      'ai-chat-export',
      'projects',
      key,
      'config.toml',
    );
    let r = JSON.parse((await cli('stores', '--project', project)).out);
    expect(r.config).toMatchObject({ file: null, path: file, warnings: [] });
    expect(r.export).toEqual({
      dir: join(process.env.CHAT_EXPORT_HOME as string, '.ai-chat-export', 'delivered'),
      origin: 'default',
    });
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `[export]\ndir = "${join(home, 'outbox')}"\n`);
    r = JSON.parse((await cli('stores', '--project', project)).out);
    expect(r.config.file).toBe(file);
    expect(r.export).toEqual({ dir: join(home, 'outbox'), origin: 'config' });
    expect(r.review).toEqual({ port: null });
    writeFileSync(file, '[review]\nport = 8377\n');
    r = JSON.parse((await cli('stores', '--project', project)).out);
    expect(r.review).toEqual({ port: 8377 });
    writeFileSync(file, '[review]\nport = 80\n');
    r = JSON.parse((await cli('stores', '--project', project)).out);
    expect(r.review).toEqual({ port: null });
    expect(r.config.warnings).toEqual([
      'review.port must be a whole number from 1024 to 65535; using a free port',
    ]);
  });

  it('exports from configured stores with the configured scrub patterns', async () => {
    write(
      [
        'auto_discover = false',
        '[[store]]',
        'name = "cli-sessions"',
        'format = "kiro-cli-v2"',
        `root = "${join(home, 'kiro-cli')}"`,
        '[scrub]',
        'patterns = [{ name = "calc", regex = "calc[.]py" }]',
      ].join('\n'),
    );
    const r = await cli(
      'export',
      'cli-sessions:3089cdb1',
      '--config',
      config,
      '--out',
      join(home, 'previews'),
    );
    expect(r.code).toBe(0);
    const preview = JSON.parse(r.out);
    expect(preview.sessions[0].ref).toBe('cli-sessions:3089cdb1');
    expect(preview.sessions[0].redactions.calc).toBeGreaterThan(0);
    expect(readFileSync(join(preview.bundle, preview.sessions[0].file), 'utf8')).not.toContain(
      'calc.py',
    );
    // The manifest's outline carries the same redactions, the config's own pattern included.
    const manifest = JSON.parse(readFileSync(preview.manifest, 'utf8'));
    const prompts = manifest.sessions[0].outline.prompts;
    expect(prompts.map((p: { n: number }) => p.n)).toEqual([1, 2]);
    expect(prompts[0].text).toContain('[redacted: calc]');
    expect(JSON.stringify(manifest)).not.toContain('calc.py');
  });

  it('refuses a preview inside the configured delivery directory', async () => {
    write(
      [
        '[[store]]',
        'name = "kiro-cli-v2"',
        `root = "${join(home, 'kiro-cli')}"`,
        '[export]',
        `dir = "${join(home, 'outbox')}"`,
      ].join('\n'),
    );
    const r = await cli(
      'export',
      'kiro-cli-v2:3089cdb1',
      '--config',
      config,
      '--out',
      join(home, 'outbox', 'x'),
    );
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).error.code).toBe('export_failed');
  });

  it('delivers only after Done was pressed on the review page', async () => {
    write(
      [
        '[[store]]',
        'name = "kiro-cli-v2"',
        `root = "${join(home, 'kiro-cli')}"`,
        '[export]',
        `dir = "${join(home, 'outbox')}"`,
      ].join('\n'),
    );
    const exported = await cli(
      'export',
      'kiro-cli-v2:3089cdb1',
      '--config',
      config,
      '--out',
      join(home, 'previews'),
    );
    const bundle = JSON.parse(exported.out).bundle as string;
    const refused = await cli('deliver', bundle, '--config', config);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out).error.code).toBe('not_confirmed');
    expect(JSON.parse(refused.out).error.message).toContain('ai-chat-export review');
    expect(existsSync(join(home, 'outbox'))).toBe(false);
    markDone(bundle);
    const delivered = await cli('deliver', bundle, '--config', config);
    expect(delivered.code).toBe(0);
    expect(JSON.parse(delivered.out)).toMatchObject({ sessions: 1, excluded: 0 });
  });

  it('passes config warnings through, and never fails on a bad config', async () => {
    write('[search\n');
    const r = await cli('smoke', '--config', config);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).warnings[0]).toMatch(/isn't valid TOML/);
    expect((await cli('stores', 'extra')).code).toBe(2);
  });
});
