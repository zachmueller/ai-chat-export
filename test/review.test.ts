// Review state beside a preview bundle, the review page, and delivery with the review applied
// (docs/bundles.md "Review state").
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deliverBundle,
  deliverReviewed,
  ExportError,
  htmlProblems,
  manifestProblems,
  markDone,
  NotConfirmedError,
  MANIFEST,
  readManifest,
  readReview,
  renderReviewPage,
  reviewPath,
  reviewSummary,
  setIncluded,
  verifyBundle,
  type Manifest,
} from '../src/core/index.js';
import { previewBundle } from './support/bundle.js';
import { tempDir, utc } from './support/fixtures.js';

const files = (bundle: string) => readManifest(bundle).sessions.map((s) => s.file);
const BASE = 'http://127.0.0.1:4000/b/demo/';

describe('review state', () => {
  it('keeps everything until the user unchecks something', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    expect(existsSync(reviewPath(bundle))).toBe(false);
    const s = reviewSummary(bundle);
    expect(s.included.map((e) => e.title)).toEqual(['One', 'Two']);
    expect(s.excluded).toEqual([]);
    expect(s.done).toBe(false);
    expect(s.included[0]?.ref).toBe('claude-code:0e75e500');
  });

  it('saves toggles and Done beside the bundle, never inside it', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two', 'Three']);
    const [a, b, c] = files(bundle) as [string, string, string];
    setIncluded(bundle, c, false, utc('2026-11-27T10:00:00Z'));
    setIncluded(bundle, a, false);
    setIncluded(bundle, a, true);
    expect(dirname(reviewPath(bundle))).toBe(dirname(bundle));
    expect(reviewPath(bundle).split('/').pop()).toMatch(/^\.review-/);
    expect(verifyBundle(bundle)).toEqual([]); // the bundle itself is untouched
    expect(readReview(bundle).excluded).toEqual([c]);

    markDone(bundle, utc('2026-11-27T10:05:00Z'));
    const done = reviewSummary(bundle);
    expect(done.done).toBe(true);
    expect(done.included.map((e) => e.file)).toEqual([a, b]);
    expect(done.excluded.map((e) => e.title)).toEqual(['Three']);

    setIncluded(bundle, b, false); // a later change means not done any more
    expect(reviewSummary(bundle).done).toBe(false);
  });

  it('refuses files the bundle does not list', () => {
    const bundle = previewBundle();
    expect(() => setIncluded(bundle, '../manifest.html', false)).toThrow(ExportError);
    expect(() => setIncluded(bundle, 'other.html', false)).toThrow(/not a session/);
  });

  it('treats a state saved for another digest, or a damaged one, as an error', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    setIncluded(bundle, files(bundle)[0] as string, false);
    const state = JSON.parse(readFileSync(reviewPath(bundle), 'utf8'));
    writeFileSync(reviewPath(bundle), JSON.stringify({ ...state, bundle_digest: 'sha256:00' }));
    expect(() => readReview(bundle)).toThrow(/different bundle digest/);
    writeFileSync(reviewPath(bundle), JSON.stringify({ ...state, excluded: ['x.html'] }));
    expect(() => readReview(bundle)).toThrow(/doesn't list/);
    writeFileSync(reviewPath(bundle), '{');
    expect(() => readReview(bundle)).toThrow(/unreadable/);
  });
});

describe('review page', () => {
  it('escapes transcript text and stays free of scripts and external loads', () => {
    const bundle = previewBundle(tempDir(), ['<script>alert(1)</script>', 'Two']);
    setIncluded(bundle, files(bundle)[1] as string, false);
    const html = renderReviewPage(readManifest(bundle), reviewSummary(bundle), BASE);
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(htmlProblems(html)).toEqual([]);
    expect(html).toContain(`action="${BASE}toggle"`);
    expect(html).toContain('1 of 2 session(s) will be delivered');
    expect(html).toContain('class="dropped"');
  });

  it("shows each session's size, and leaves it blank for a bundle without one", () => {
    const bundle = previewBundle();
    const manifest = readManifest(bundle);
    const size = manifest.sessions[0]?.size_bytes as number;
    expect(size).toBeLessThan(1024);
    const html = renderReviewPage(manifest, reviewSummary(bundle), BASE);
    expect(html).toContain('<th>Size</th>');
    expect(html).toContain(`<td class="num">${size} B</td>`);
    delete manifest.sessions[0]?.size_bytes;
    expect(renderReviewPage(manifest, reviewSummary(bundle), BASE)).toContain(
      '<td class="num"></td>',
    );
  });

  it('says so when the user is done, or when nothing is left', () => {
    const bundle = previewBundle();
    markDone(bundle);
    let html = renderReviewPage(readManifest(bundle), reviewSummary(bundle), BASE);
    expect(html).toContain('You can close this tab');
    setIncluded(bundle, files(bundle)[0] as string, false);
    html = renderReviewPage(readManifest(bundle), reviewSummary(bundle), BASE);
    expect(html).toContain('nothing to deliver');
    expect(html).toContain(' disabled>');
  });
});

describe('delivery with a review', () => {
  it('delivers only the kept sessions, under a fresh, valid manifest', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two', 'Three']);
    const before = readManifest(bundle);
    const [, dropped] = files(bundle) as [string, string, string];
    setIncluded(bundle, dropped, false);
    markDone(bundle);
    const outbox = join(tempDir(), 'outbox');
    const d = deliverReviewed(bundle, outbox);
    expect(d).toMatchObject({ sessions: 2, excluded: 1 });
    expect(d.bundle_digest).not.toBe(before.bundle_digest);
    const delivered = JSON.parse(readFileSync(join(d.delivered, MANIFEST), 'utf8')) as Manifest;
    expect(manifestProblems(delivered)).toEqual([]);
    expect(verifyBundle(d.delivered)).toEqual([]);
    expect(delivered.bundle_digest).toBe(d.bundle_digest);
    expect(delivered.sessions.map((s) => s.title)).toEqual(['One', 'Three']);
    // Each kept entry travels whole, its outline included.
    expect(delivered.sessions).toEqual(before.sessions.filter((s) => s.file !== dropped));
    expect(delivered.sessions[0]?.outline).toEqual({ prompts: [{ n: 1, text: 'hi' }], omitted: 0 });
    expect(readdirSync(d.delivered).sort()).toEqual(
      [MANIFEST, ...delivered.sessions.map((s) => s.file)].sort(),
    );
    expect(d.files.map((f) => f.name)).toEqual([
      ...delivered.sessions.map((s) => s.file),
      MANIFEST,
    ]);
    expect(existsSync(bundle)).toBe(false);
    expect(existsSync(reviewPath(bundle))).toBe(false);
  });

  it('keeps the digest when nothing was unchecked', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    const digest = readManifest(bundle).bundle_digest;
    markDone(bundle);
    const d = deliverReviewed(bundle, join(tempDir(), 'outbox'));
    expect(d).toMatchObject({ sessions: 2, excluded: 0, bundle_digest: digest });
    expect(existsSync(reviewPath(bundle))).toBe(false);
  });

  it('refuses until Done is pressed, and again after a later change', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    const outbox = join(tempDir(), 'outbox');
    expect(() => deliverReviewed(bundle, outbox)).toThrow(NotConfirmedError);
    markDone(bundle);
    setIncluded(bundle, files(bundle)[0] as string, false);
    expect(() => deliverReviewed(bundle, outbox)).toThrow(/hasn't pressed Done/);
    expect(existsSync(bundle)).toBe(true);
    expect(existsSync(outbox)).toBe(false);
    markDone(bundle);
    expect(deliverReviewed(bundle, outbox)).toMatchObject({ sessions: 1, excluded: 1 });
  });

  it('reports a missing delivery folder before asking for Done', () => {
    expect(() => deliverReviewed(previewBundle(), undefined)).toThrow(/no delivery directory/);
  });

  it('delivers nothing when every session is unchecked', () => {
    const bundle = previewBundle();
    setIncluded(bundle, files(bundle)[0] as string, false);
    const outbox = join(tempDir(), 'outbox');
    expect(() => deliverReviewed(bundle, outbox)).toThrow(/nothing to deliver/);
    expect(existsSync(bundle)).toBe(true);
    expect(existsSync(outbox)).toBe(false);
    expect(existsSync(reviewPath(bundle))).toBe(true);
  });

  it('still refuses a kept file that changed since the preview', () => {
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    const [kept, dropped] = files(bundle) as [string, string];
    setIncluded(bundle, dropped, false);
    markDone(bundle);
    writeFileSync(join(bundle, kept), 'tampered');
    expect(() => deliverReviewed(bundle, tempDir())).toThrow(/changed since it was previewed/);
  });

  it('refuses exclusions the bundle does not list', () => {
    const bundle = previewBundle();
    expect(() => deliverBundle(bundle, tempDir(), { exclude: ['nope.html'] })).toThrow(
      /not sessions in this bundle/,
    );
  });
});
