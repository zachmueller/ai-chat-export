import { describe, expect, it } from 'vitest';
import { run, type CliIO } from '../src/cli.js';
import { VERSION } from '../src/core/index.js';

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
    expect(JSON.parse(r.out).error.code).toBe('unexpected_arguments');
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
