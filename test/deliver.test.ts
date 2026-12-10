import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  deliverBundle,
  ExportError,
  MANIFEST_REVISED_IN,
  manifestJsonSchema,
  manifestProblems,
  MANIFEST,
  VERSION,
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

  it('lists every delivered file with its size, the manifest last', () => {
    const bundle = preview(tempDir(), ['One', 'Two']);
    const d = deliverBundle(bundle, join(tempDir(), 'outbox'));
    const manifest = JSON.parse(readFileSync(join(d.delivered, MANIFEST), 'utf8'));
    expect(d.files.map((f) => f.name)).toEqual([
      ...manifest.sessions.map((s: { file: string }) => s.file),
      MANIFEST,
    ]);
    expect(d.files.map((f) => f.name).sort()).toEqual(readdirSync(d.delivered).sort());
    for (const f of d.files) expect(f.size_bytes).toBe(statSync(join(d.delivered, f.name)).size);
    expect(d.total_bytes).toBe(d.files.reduce((n, f) => n + f.size_bytes, 0));
  });

  it('creates a missing delivery folder, and its parents, private to the user', () => {
    const parent = join(tempDir(), 'dot');
    const outbox = join(parent, 'delivered');
    deliverBundle(preview(), outbox);
    expect(statSync(parent).mode & 0o777).toBe(0o700);
    expect(statSync(outbox).mode & 0o777).toBe(0o700);
  });

  it('leaves an existing delivery folder as it is', () => {
    const outbox = tempDir();
    chmodSync(outbox, 0o755);
    deliverBundle(preview(), outbox);
    expect(statSync(outbox).mode & 0o777).toBe(0o755);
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

  it('accepts a session entry with no outline or size, as older bundles have', () => {
    const m = JSON.parse(readFileSync(join(preview(), MANIFEST), 'utf8'));
    expect(m.sessions[0].outline).toBeDefined();
    expect(m.sessions[0].size_bytes).toBeGreaterThan(0);
    delete m.sessions[0].outline;
    delete m.sessions[0].size_bytes;
    expect(manifestProblems(m)).toEqual([]);
    m.sessions[0].size_bytes = -1;
    expect(manifestProblems(m)[0]).toMatch(/^sessions\.0\.size_bytes:/);
    delete m.sessions[0].size_bytes;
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

  // The schema's shape, pinned to the version it last changed in (docs/bundles.md "Versions").
  // Publishers compare a bundle's generator.version with their copy of the schema, so a shape
  // change must come with a new version. Update this pin by hand, never with UPDATE_GOLDEN.
  const SCHEMA_PIN = {
    revisedIn: '0.3.0',
    sha256: 'c2cbf13ea1353720f90b02d427e8328cef41c4b66f07d8f7055df261b7d006f8',
  };

  it('changes shape only with a new MANIFEST_REVISED_IN', () => {
    const schema = manifestJsonSchema();
    delete schema.description;
    const hash = createHash('sha256').update(JSON.stringify(schema)).digest('hex');
    expect(
      hash === SCHEMA_PIN.sha256
        ? 'same'
        : `the manifest schema changed (now ${hash}): bump VERSION, set MANIFEST_REVISED_IN to it, ` +
            "note the field's version in docs/bundles.md, then update SCHEMA_PIN",
    ).toBe('same');
    expect(MANIFEST_REVISED_IN).toBe(SCHEMA_PIN.revisedIn);
    const parts = (v: string) => v.split('.').map(Number);
    const [a, b] = [parts(MANIFEST_REVISED_IN), parts(VERSION)];
    const cmp = a.map((x, i) => x - (b[i] ?? 0)).find((x) => x !== 0) ?? 0;
    expect(cmp <= 0 ? 'ok' : `MANIFEST_REVISED_IN ${MANIFEST_REVISED_IN} is above ${VERSION}`).toBe(
      'ok',
    );
  });
});
