import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bundleName,
  canonicalJson,
  exportSessions,
  ExportError,
  fileName,
  manifestDigest,
  MANIFEST,
  slugify,
  verifyBundle,
  type ExportDeps,
  type Manifest,
} from '../src/core/export.js';
import {
  conversationForTest,
  image,
  text,
  type Conversation,
  type SessionSummary,
  type TranscriptSource,
} from './support/core.js';
import { tempDir, utc } from './support/fixtures.js';

const NOW = utc('2026-11-27T09:30:00Z');

function session(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return conversationForTest({
    sessionId: id,
    title: `Session ${id}`,
    cwd: '/home/user/project',
    startedAt: utc('2026-11-20T09:10:00Z'),
    updatedAt: utc('2026-11-20T11:45:00Z'),
    models: ['claude-opus-5-5'],
    turns: [
      { id: 'u', role: 'user', blocks: [text('token AKIAABCDEFGHIJKLMNOP please')] },
      { id: 'a', role: 'assistant', blocks: [text('done')] },
    ],
    ...overrides,
  });
}

function sourceOf(convs: Conversation[]): TranscriptSource {
  const summaries: SessionSummary[] = convs.map((c) => ({
    store: c.store,
    format: c.format,
    sessionId: c.sessionId,
    path: `/x/${c.sessionId}`,
    sizeBytes: 1,
    paths: [],
  }));
  return {
    store: 'claude-code',
    format: 'claude-code',
    displayName: 'Claude Code',
    root: '/x',
    available: () => true,
    listSessions: () => summaries,
    load: (s) => structuredClone(convs.find((c) => c.sessionId === s.sessionId) as Conversation),
  };
}

const deps: ExportDeps = {
  scrub: (c) => {
    let n = 0;
    for (const t of c.turns)
      for (const b of t.blocks)
        if (b.kind === 'text' && b.text.includes('AKIA')) {
          b.text = b.text.replace(/AKIA[A-Z0-9]{16}/, '[redacted: aws-access-key]');
          n += 1;
        }
    const counts: Record<string, number> = {};
    if (n) counts['aws-access-key'] = n;
    return counts;
  },
  render: (c, change) =>
    `<!doctype html><title>${c.title}</title>${change ? `<p>change ${change.label ?? ''} ${change.overlap?.map((d) => d.toISOString()).join('–') ?? 'none'}</p>` : ''}${c.turns.map((t) => t.blocks.map((b) => (b.kind === 'text' ? b.text : '')).join('')).join('')}`,
};

function selections(convs: Conversation[]) {
  const source = sourceOf(convs);
  return source.listSessions().map((summary) => ({ source, summary }));
}

describe('names', () => {
  it('names session files by store, UTC start and short id', () => {
    expect(fileName(session('0e75e567-aaaa'))).toBe('claude-code_20261120-091000_0e75e567.html');
    expect(fileName({ store: 'kiro-v3', sessionId: 'sess_2a05a1d7-x' })).toBe(
      'kiro-v3_00000000-000000_2a05a1d7.html',
    );
  });

  it('names bundles by time, label slug and a random suffix', () => {
    expect(bundleName(NOW, 'Excel Workbook v2!', () => 'ab12')).toBe(
      '20261127-093000_excel-workbook-v2_ab12',
    );
    expect(bundleName(NOW, undefined, () => 'ab12')).toBe('20261127-093000_sessions_ab12');
    expect(slugify('Café  — déjà vu')).toBe('cafe-deja-vu');
  });

  it('canonicalizes JSON with sorted keys and no whitespace', () => {
    expect(canonicalJson({ b: [{ d: 1, c: 2 }], a: 'é' })).toBe('{"a":"é","b":[{"c":2,"d":1}]}');
  });
});

describe('exportSessions', () => {
  it('writes a scrubbed, verifiable ad-hoc bundle and returns the preview', () => {
    const out = tempDir();
    const convs = [session('0e75e567-aaaa'), session('9f8e7d6c-bbbb', { store: 'claude-code' })];
    const preview = exportSessions(
      {
        selections: selections(convs),
        outDir: out,
        label: 'Parser work',
        metadata: { review: 'R-1' },
        now: NOW,
      },
      deps,
    );
    expect(preview.kind).toBe('adhoc');
    expect(preview.bundle.startsWith(join(out, '20261127-093000_parser-work_'))).toBe(true);
    expect(readdirSync(out)).toHaveLength(1); // no .partial- left behind
    expect(preview.sessions.map((s) => s.ref)).toEqual([
      'claude-code:0e75e567',
      'claude-code:9f8e7d6c',
    ]);
    expect(preview.total_redactions).toBe(2);
    expect(preview.sessions[0]?.file_url.startsWith('file://')).toBe(true);

    const manifest = JSON.parse(readFileSync(preview.manifest, 'utf8')) as Manifest;
    expect(manifest.format_version).toBe(2);
    expect(manifest.adhoc).toEqual({ label: 'Parser work', description: null });
    expect(manifest.change).toBeNull();
    expect(manifest.extensions).toEqual({ review: 'R-1' });
    expect(manifest.generator.name).toBe('ai-chat-export');
    expect(manifest).not.toHaveProperty('created_by');
    expect(manifest.sessions[0]).toMatchObject({
      file: 'claude-code_20261120-091000_0e75e567.html',
      store: 'claude-code',
      format: 'claude-code',
      session_id: '0e75e567-aaaa',
      started_at: '2026-11-20T09:10:00Z',
      exported_at: '2026-11-27T09:30:00Z',
      user_turns: 1,
      redactions: { 'aws-access-key': 1 },
      overlap: null,
      signals: null,
      // Taken after scrubbing, so it has the HTML's redactions.
      outline: { prompts: [{ n: 1, text: 'token [redacted: aws-access-key] please' }], omitted: 0 },
    });
    expect(manifest.bundle_digest).toBe(preview.bundle_digest);
    expect(manifestDigest(manifest)).toBe(manifest.bundle_digest);
    for (const [i, entry] of manifest.sessions.entries()) {
      const bytes = readFileSync(join(preview.bundle, entry.file)).length;
      expect(entry.size_bytes).toBe(bytes);
      expect(preview.sessions[i]?.size_bytes).toBe(bytes);
    }

    const html = readFileSync(join(preview.bundle, manifest.sessions[0]?.file as string), 'utf8');
    expect(html).not.toContain('AKIA');
    expect(verifyBundle(preview.bundle)).toEqual([]);
  });

  it('records the change and each session overlap', () => {
    const preview = exportSessions(
      {
        selections: selections([session('0e75e567-aaaa')]),
        outDir: tempDir(),
        now: NOW,
        change: {
          label: 'feature/x',
          repo: '/home/user/project',
          branch: 'feature/x',
          base: 'origin/main',
          mergeBase: '1a2b3c4d',
          commits: ['aaa', 'bbb'],
          commitWindow: [utc('2026-11-20T10:00:00Z'), utc('2026-11-21T10:00:00Z')],
        },
      },
      deps,
    );
    const manifest = JSON.parse(readFileSync(preview.manifest, 'utf8')) as Manifest;
    expect(manifest.kind).toBe('change');
    expect(manifest.adhoc).toBeNull();
    expect(manifest.change).toEqual({
      label: 'feature/x',
      repo: '/home/user/project',
      branch: 'feature/x',
      base: 'origin/main',
      merge_base: '1a2b3c4d',
      commits: ['aaa', 'bbb'],
    });
    expect(manifest.sessions[0]?.overlap).toEqual({
      from: '2026-11-20T10:00:00Z',
      to: '2026-11-20T11:45:00Z',
    });
    const html = readFileSync(join(preview.bundle, manifest.sessions[0]?.file as string), 'utf8');
    expect(html).toContain('change feature/x 2026-11-20T10:00:00.000Z–2026-11-20T11:45:00.000Z');
  });

  it('skips duplicate selections and warns about images', () => {
    const withImage = session('0e75e567-aaaa', {
      turns: [{ id: 'u', role: 'user', blocks: [image('image/png', new Uint8Array(8))] }],
    });
    const sel = selections([withImage]);
    const preview = exportSessions(
      { selections: [...sel, ...sel], outDir: tempDir(), now: NOW },
      deps,
    );
    expect(preview.sessions).toHaveLength(1);
    expect(preview.total_images).toBe(1);
    expect(preview.warnings[0]).toMatch(/1 image\(s\); images can't be scrubbed/);
  });

  it('defaults to a new temp directory', () => {
    const preview = exportSessions(
      { selections: selections([session('0e75e567-aaaa')]), now: NOW },
      deps,
    );
    expect(existsSync(preview.bundle)).toBe(true);
  });

  it('refuses previews inside the delivery directory', () => {
    const exportDir = tempDir();
    expect(() =>
      exportSessions(
        {
          selections: selections([session('a')]),
          outDir: join(exportDir, 'sub', 'new'),
          exportDir,
          now: NOW,
        },
        deps,
      ),
    ).toThrow(ExportError);
    expect(() =>
      exportSessions(
        { selections: selections([session('a')]), outDir: exportDir, exportDir, now: NOW },
        deps,
      ),
    ).toThrow(/delivery directory/);
  });

  it('leaves nothing behind when rendering fails', () => {
    const out = tempDir();
    const failing: ExportDeps = {
      ...deps,
      render: () => {
        throw new Error('boom');
      },
    };
    expect(() =>
      exportSessions({ selections: selections([session('a')]), outDir: out, now: NOW }, failing),
    ).toThrow('boom');
    expect(readdirSync(out)).toEqual([]);
  });

  it('refuses an empty selection', () => {
    expect(() => exportSessions({ selections: [], now: NOW }, deps)).toThrow(/at least one/);
  });
});

describe('verifyBundle', () => {
  function bundle() {
    return exportSessions(
      { selections: selections([session('0e75e567-aaaa')]), outDir: tempDir(), now: NOW },
      deps,
    ).bundle;
  }

  it('detects a changed session file', () => {
    const dir = bundle();
    const file = readdirSync(dir).find((f) => f.endsWith('.html')) as string;
    writeFileSync(join(dir, file), 'tampered');
    expect(verifyBundle(dir)).toEqual([`${file} changed since export`]);
  });

  it('detects an edited manifest', () => {
    const dir = bundle();
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
    manifest.extensions = { sneaky: 'yes' };
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
    expect(verifyBundle(dir)).toEqual(['bundle_digest does not match the manifest']);
  });

  it('detects a size that does not match the file, even under a fresh digest', () => {
    const dir = bundle();
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
    const entry = manifest.sessions[0] as Manifest['sessions'][number];
    const real = entry.size_bytes as number;
    entry.size_bytes = real + 1;
    manifest.bundle_digest = manifestDigest(manifest);
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
    expect(verifyBundle(dir)).toEqual([
      `${entry.file} is ${real} bytes, but the manifest says ${real + 1}`,
    ]);
  });

  it('accepts an entry with no size, as older bundles have', () => {
    const dir = bundle();
    const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
    delete manifest.sessions[0]?.size_bytes;
    manifest.bundle_digest = manifestDigest(manifest);
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest));
    expect(verifyBundle(dir)).toEqual([]);
  });

  it('detects missing and unexpected files', () => {
    const dir = bundle();
    const file = readdirSync(dir).find((f) => f.endsWith('.html')) as string;
    writeFileSync(join(dir, 'extra.html'), 'x');
    mkdirSync(join(dir, 'sub'));
    expect(verifyBundle(dir)).toEqual(['unexpected file extra.html', 'unexpected file sub']);
    expect(verifyBundle(join(dir, 'sub'))).toEqual(['no readable manifest.json']);
    writeFileSync(join(dir, file), ''); // still present, but changed
    expect(verifyBundle(dir)).toContain(`${file} changed since export`);
  });
});
