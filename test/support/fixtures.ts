import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vitest';

/** `test/fixtures/` */
export const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** `test/fixtures/<format>/...` */
export function fixture(...parts: string[]): string {
  return join(FIXTURES, ...parts);
}

/** The neutral repo path the scrubbed Kiro fixtures were rewritten to. */
export const SAMPLE_REPO = '/home/user/project';

const temps: string[] = [];

/** A fresh temp directory, removed after the current test. */
export function tempDir(prefix = 'ace-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Copies a fixture folder into a fresh temp directory (for tests that touch files or mtimes). */
export function copyFixture(...parts: string[]): string {
  const dir = tempDir();
  cpSync(fixture(...parts), dir, { recursive: true });
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** `new Date(iso)` that fails loudly on a typo. */
export function utc(value: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`bad test date ${value}`);
  return d;
}
