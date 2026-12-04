import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  deliverBundle,
  ExportError,
  manifestJsonSchema,
  manifestProblems,
  MANIFEST,
} from '../src/core/index.js';
import { previewBundle as preview } from './support/bundle.js';
import { tempDir } from './support/fixtures.js';

describe('deliverBundle', () => {
  it('moves a verified preview into the delivery directory and removes the preview', () => {
    const bundle = preview();
    const outbox = join(tempDir(), 'outbox');
    const d = deliverBundle(bundle, outbox);
    expect(d.delivered).toBe(join(outbox, bundle.split('/').pop() as string));
    expect(d.sessions).toBe(1);
    expect(existsSync(bundle)).toBe(false);
    expect(readdirSync(outbox)).toEqual([bundle.split('/').pop()]); // no .partial- left
    expect(JSON.parse(readFileSync(join(d.delivered, MANIFEST), 'utf8')).bundle_digest).toBe(
      d.bundle_digest,
    );
  });

  it('needs a delivery directory', () => {
    expect(() => deliverBundle(preview(), undefined)).toThrow(/set \[export\] dir/);
  });

  it('refuses anything that changed since the preview', () => {
    const bundle = preview();
    const file = readdirSync(bundle).find((f) => f.endsWith('.html')) as string;
    writeFileSync(join(bundle, file), 'tampered');
    expect(() => deliverBundle(bundle, tempDir())).toThrow(/changed since it was previewed/);
    expect(existsSync(bundle)).toBe(true);
  });

  it('refuses a manifest of the wrong shape', () => {
    const bundle = preview();
    const m = JSON.parse(readFileSync(join(bundle, MANIFEST), 'utf8'));
    m.kind = 'other';
    writeFileSync(join(bundle, MANIFEST), JSON.stringify(m));
    expect(() => deliverBundle(bundle, tempDir())).toThrow(/doesn't match format 2: kind/);
  });

  it('refuses folders that are not bundles, partial folders, and bundles already delivered', () => {
    const empty = join(tempDir(), 'not-a-bundle');
    mkdirSync(empty);
    expect(() => deliverBundle(empty, tempDir())).toThrow(/no readable manifest.json/);
    const hidden = join(tempDir(), '.partial-x');
    mkdirSync(hidden);
    expect(() => deliverBundle(hidden, tempDir())).toThrow(/partial or hidden/);
    const outbox = tempDir();
    const inside = preview(outbox);
    expect(() => deliverBundle(inside, outbox)).toThrow(/already in the delivery directory/);
  });

  it('never overwrites a delivered bundle', () => {
    const outbox = tempDir();
    const bundle = preview();
    mkdirSync(join(outbox, bundle.split('/').pop() as string));
    expect(() => deliverBundle(bundle, outbox)).toThrow(ExportError);
    expect(existsSync(bundle)).toBe(true);
  });
});

describe('manifest schema', () => {
  it('accepts what export writes, and reports problems by path', () => {
    const m = JSON.parse(readFileSync(join(preview(), MANIFEST), 'utf8'));
    expect(manifestProblems(m)).toEqual([]);
    expect(manifestProblems({ ...m, sessions: [] })[0]).toMatch(/^sessions:/);
    expect(manifestProblems({ ...m, kind: 'change' })).toEqual([
      '(manifest): a change bundle has change and no adhoc; an adhoc bundle the reverse',
    ]);
  });

  it('accepts a session entry with no outline, as older bundles have', () => {
    const m = JSON.parse(readFileSync(join(preview(), MANIFEST), 'utf8'));
    expect(m.sessions[0].outline).toBeDefined();
    delete m.sessions[0].outline;
    expect(manifestProblems(m)).toEqual([]);
    m.sessions[0].outline = { prompts: [{ n: 0, text: 'x' }], omitted: 0 };
    expect(manifestProblems(m)[0]).toMatch(/^sessions\.0\.outline\.prompts\.0\.n:/);
  });

  it('matches the published schemas/manifest.v2.json', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas', 'manifest.v2.json');
    const generated = `${JSON.stringify(manifestJsonSchema(), null, 2)}\n`;
    if (process.env.CHAT_EXPORT_UPDATE_GOLDEN === '1') {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, generated);
    }
    expect(
      readFileSync(file, 'utf8') === generated
        ? 'same'
        : 'stale: run CHAT_EXPORT_UPDATE_GOLDEN=1 npm test',
    ).toBe('same');
  });
});
