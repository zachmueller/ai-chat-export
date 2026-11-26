import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, type CliIO } from '../src/cli.js';
import { VERSION } from '../src/core/index.js';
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

  it('reports planned commands as not implemented, naming the phase', async () => {
    const r = await cli('find');
    expect(r.code).toBe(1);
    const body = JSON.parse(r.out);
    expect(body.error.code).toBe('not_implemented');
    expect(body.error.message).toContain('Phase 4');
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
    process.env.XDG_CACHE_HOME = join(home, '.cache');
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
