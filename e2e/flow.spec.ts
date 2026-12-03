// The whole loop a harness runs (docs/mcp.md, docs/bundles.md "Delivery"): find, export,
// the user's review in the browser, get_review, deliver_bundle. The same through the CLI. And
// the exported files themselves, opened straight from disk.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  expect,
  HOSTILE,
  KIRO,
  KIRO_CLI,
  recordRequests,
  row,
  spawnCli,
  test,
  toggle,
  type Session,
} from './support.js';

const textOf = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

test.describe('find, export, review, deliver', () => {
  test('delivers exactly the sessions the user kept on the page', async ({ page, harness }) => {
    const found = await harness.call<{ candidates: { ref: string; reasons: string[] }[] }>(
      'find_sessions',
      { since: '3650d' },
    );
    const refs = found.candidates.map((c) => c.ref);
    expect(refs).toEqual(expect.arrayContaining([KIRO, KIRO_CLI, HOSTILE]));
    expect(found.candidates.every((c) => c.reasons.length > 0)).toBe(true);

    const exported = await harness.exportRefs([KIRO, KIRO_CLI, HOSTILE], 'Calc work');
    expect(exported.review_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/b\/[A-Za-z0-9_-]+\/$/);

    await page.goto(exported.review_url);
    await expect(page.getByRole('heading', { name: 'Review: Calc work' })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await toggle(page, HOSTILE).click();
    await expect(row(page, HOSTILE)).toHaveClass('dropped');
    await page.getByRole('button', { name: 'Done: keep 2 of 3' }).click();
    await expect(page.getByText('Selection saved: 2 of 3 kept.')).toBeVisible();

    const review = await harness.review(exported.bundle);
    expect(review.done).toBe(true);
    expect(review.included.map((s) => s.ref).sort()).toEqual([KIRO, KIRO_CLI].sort());
    expect(review.excluded.map((s) => s.ref)).toEqual([HOSTILE]);

    const delivered = await harness.call<{ sessions: number; excluded: number }>('deliver_bundle', {
      bundle_path: exported.bundle,
    });
    expect(delivered).toMatchObject({ sessions: 2, excluded: 1 });

    // The outbox holds one bundle with the kept files, each byte for byte what was previewed.
    const name = basename(exported.bundle);
    expect(readdirSync(harness.outbox)).toEqual([name]);
    const out = join(harness.outbox, name);
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as {
      sessions: { file: string; sha256: string }[];
    };
    const kept = exported.sessions.filter((s) => s.ref !== HOSTILE).map((s) => s.file);
    expect(manifest.sessions.map((s) => s.file).sort()).toEqual(kept.sort());
    for (const s of manifest.sessions) expect(sha256(join(out, s.file))).toBe(s.sha256);
    const dropped = exported.sessions.find((s) => s.ref === HOSTILE) as Session;
    expect(existsSync(join(out, dropped.file))).toBe(false);
    expect(existsSync(exported.bundle)).toBe(false);

    // The page now says the export is gone, rather than offering stale toggles.
    const gone = await page.goto(exported.review_url);
    expect(gone?.status()).toBe(410);
    await expect(page.locator('body')).toContainText('This export is gone');
  });

  test('refuses to deliver when the user unchecked everything', async ({ page, harness }) => {
    const { bundle, review_url } = await harness.exportRefs([KIRO]);
    await page.goto(review_url);
    await toggle(page, KIRO).click();
    await expect(page.getByText('Every session is unchecked')).toBeVisible();
    const r = await harness.raw('deliver_bundle', { bundle_path: bundle });
    expect(textOf(r)).toBe('export_failed: every session is unchecked; nothing to deliver');
    expect(existsSync(bundle)).toBe(true);
    expect(existsSync(harness.outbox)).toBe(false);
  });
});

test.describe('the CLI', () => {
  test('exports, serves the review page, and delivers the kept sessions', async ({
    page,
    harness,
  }) => {
    const exported = await spawnCli(
      ['export', KIRO, KIRO_CLI, '--config', harness.configPath, '--out', harness.previews],
      harness.env,
    );
    const bundle = exported.first.bundle as string;
    expect(existsSync(join(bundle, 'manifest.json'))).toBe(true);

    const serve = async () => {
      const { child, first } = await spawnCli(['review', bundle], harness.env);
      expect(first.bundle).toBe(bundle);
      return { child, url: first.url as string };
    };
    const stop = (child: Awaited<ReturnType<typeof serve>>['child']) =>
      new Promise<number | null>((done) => {
        child.once('exit', (code) => done(code));
        child.kill('SIGTERM');
      });

    const first = await serve();
    await page.goto(first.url);
    await toggle(page, KIRO_CLI).click();
    await expect(page.getByText('1 of 2 session(s) will be delivered')).toBeVisible();
    expect(await stop(first.child)).toBe(0);

    // A new process, on a new port, shows the choice saved beside the bundle.
    const second = await serve();
    expect(second.url).not.toBe(first.url);
    await page.goto(second.url);
    await expect(row(page, KIRO_CLI)).toHaveClass('dropped');
    // Delivery is refused until Done is pressed.
    await page.getByRole('button', { name: 'Done: keep 1 of 2' }).click();
    await expect(page.getByText('Selection saved: 1 of 2 kept.')).toBeVisible();
    expect(await stop(second.child)).toBe(0);

    const delivered = await spawnCli(
      ['deliver', bundle, '--config', harness.configPath],
      harness.env,
    );
    expect(delivered.first).toMatchObject({ sessions: 1, excluded: 1 });
    expect(readdirSync(harness.outbox)).toEqual([basename(bundle)]);
  });
});

test.describe('exported files on disk', () => {
  async function openExport(page: Page, session: Session) {
    const requests = recordRequests(page);
    await page.goto(session.file_url);
    return requests;
  }

  test('load nothing but themselves, and read fully without JavaScript', async ({
    browser,
    harness,
  }) => {
    const { sessions } = await harness.exportRefs([KIRO, KIRO_CLI, HOSTILE]);
    const context = await browser.newContext({ javaScriptEnabled: false });
    for (const session of sessions) {
      expect(session.file_url).toMatch(/^file:\/\//);
      const page = await context.newPage();
      const requests = await openExport(page, session);
      // (Firefox doesn't report the file:// navigation itself, so compare everything else.)
      expect(requests.filter((u) => u !== session.file_url)).toEqual([]);
      await expect(page.locator('nav.outline li').first()).toBeVisible();
      await expect(page.locator('section.turn-user').first()).toBeVisible();
      await expect(page.locator('footer')).toContainText('ai-chat-export');
      // Collapsing is native <details>, so it works with scripts off.
      const work = page.locator('details').first();
      if ((await work.count()) > 0) {
        await expect(work).not.toHaveAttribute('open');
        await work.locator('summary').first().click();
        await expect(work).toHaveAttribute('open');
      }
      await page.close();
    }
    await context.close();
  });

  test('the prompt outline links jump to each prompt', async ({ page, harness }) => {
    const { sessions } = await harness.exportRefs([KIRO]);
    await openExport(page, sessions[0] as Session);
    const links = page.locator('nav.outline a');
    const n = await links.count();
    expect(n).toBeGreaterThan(0);
    const last = links.nth(n - 1);
    const target = (await last.getAttribute('href')) as string;
    expect(target).toMatch(/^#prompt-\d+$/);
    await last.click();
    await expect(page).toHaveURL(new RegExp(`${target}$`));
    await expect(page.locator(target)).toBeInViewport();
  });

  test('follow the system color scheme', async ({ page, harness }) => {
    const { sessions } = await harness.exportRefs([KIRO]);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.emulateMedia({ colorScheme: 'light' });
    await openExport(page, sessions[0] as Session);
    const light = await background();
    await page.emulateMedia({ colorScheme: 'dark' });
    const dark = await background();
    expect(dark).not.toBe(light);
  });
});
