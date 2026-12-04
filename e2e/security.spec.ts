// The review server's guards and the escaping, attacked from a real browser: another origin
// posting forms, a page that hides its Origin, framing, DNS rebinding, and a session full of
// markup that would run if any of it reached the page unescaped.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from '@playwright/test';
import {
  expect,
  HOSTILE,
  HOSTILE_ANSWER,
  HOSTILE_PROMPT,
  HOSTILE_QUESTION,
  HOSTILE_TITLE,
  KIRO,
  recordRequests,
  row,
  test,
} from './support.js';

/** A one-page site on another loopback port: another origin, as far as the browser cares. */
async function attackerSite(html: string): Promise<{ url: string; server: Server }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, server };
}

const autoSubmit = (action: string, fields: Record<string, string>, head = '') =>
  `<!doctype html><html><head>${head}</head><body><form id="f" method="post" action="${action}">` +
  Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`)
    .join('') +
  '</form><script>document.getElementById("f").submit()</script></body></html>';

test.describe('cross-origin guards', () => {
  const variants = [
    { name: 'a plain form post', head: '' },
    // An attacker page can make the browser send `Origin: null`; that must never pass.
    { name: 'a form post with Origin: null', head: '<meta name="referrer" content="no-referrer">' },
  ];
  for (const { name, head } of variants) {
    test(`refuses ${name} from another origin, to toggle and to Done`, async ({
      page,
      harness,
    }) => {
      const { bundle, review_url, sessions } = await harness.exportRefs([KIRO]);
      const file = sessions[0]?.file as string;
      for (const [action, fields] of [
        ['toggle', { file, include: '0' }],
        ['done', {}],
      ] as const) {
        const attacker = await attackerSite(autoSubmit(`${review_url}${action}`, fields, head));
        try {
          const [response] = await Promise.all([
            page.waitForResponse(`${review_url}${action}`),
            page.goto(attacker.url),
          ]);
          expect(response.status()).toBe(403);
          expect((await response.text()).trim()).toBe('cross-origin request refused');
        } finally {
          attacker.server.close();
        }
      }
      const state = await harness.review(bundle);
      expect(state.excluded).toEqual([]);
      expect(state.done).toBe(false);
    });
  }

  test('refuses a cross-origin fetch, even one the page cannot read', async ({ page, harness }) => {
    const { bundle, review_url, sessions } = await harness.exportRefs([KIRO]);
    const file = sessions[0]?.file as string;
    const attacker = await attackerSite('<!doctype html><title>x</title>');
    try {
      await page.goto(attacker.url);
      // The response is opaque, and CORP blocks it outright in some engines, so check that the
      // request went out and that the server saved nothing.
      const [request] = await Promise.all([
        page.waitForRequest(`${review_url}toggle`),
        page.evaluate(
          ({ url, file }) =>
            fetch(url, {
              method: 'POST',
              mode: 'no-cors',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ file, include: '0' }),
            }).then(
              () => 'settled',
              () => 'settled',
            ),
          { url: `${review_url}toggle`, file },
        ),
      ]);
      expect(request.method()).toBe('POST');
    } finally {
      attacker.server.close();
    }
    expect((await harness.review(bundle)).excluded).toEqual([]);
  });

  test('refuses to be framed by another site', async ({ page, harness }) => {
    const { review_url } = await harness.exportRefs([KIRO]);
    const attacker = await attackerSite(
      `<!doctype html><iframe id="f" src="${review_url}" width="800" height="600"></iframe>`,
    );
    try {
      await page.goto(attacker.url);
      await page.waitForLoadState('load');
      // Engines leave a refused frame differently: an error page, an empty document, or one
      // that never gets a context (Firefox). Any of those counts as no review page.
      const buttons = async () => {
        let total = 0;
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          const n = await Promise.race([
            frame.evaluate(() => document.querySelectorAll('button.check').length).catch(() => 0),
            new Promise<number>((done) => setTimeout(() => done(0), 2000)),
          ]);
          total += n;
        }
        return total;
      };
      expect(page.frames().length).toBe(2);
      expect(await buttons()).toBe(0);
    } finally {
      attacker.server.close();
    }
  });

  test('works under the localhost name too', async ({ page, harness }) => {
    const { bundle, review_url } = await harness.exportRefs([KIRO]);
    const url = review_url.replace('127.0.0.1', 'localhost');
    await page.goto(url);
    await row(page, KIRO).locator('button.check').click();
    await expect(page).toHaveURL(url);
    await expect(page.getByText('0 of 1 session(s) will be delivered')).toBeVisible();
    expect((await harness.review(bundle)).excluded.map((e) => e.ref)).toEqual([KIRO]);
  });

  test('refuses a rebound hostname (DNS rebinding)', async ({ harness }, info) => {
    // Only Chromium can map a hostname to 127.0.0.1 from the test; the server check is the same.
    test.skip(info.project.name !== 'chromium', 'needs --host-resolver-rules');
    const { review_url } = await harness.exportRefs([KIRO]);
    const browser = await chromium.launch({
      args: ['--host-resolver-rules=MAP rebind.example 127.0.0.1'],
    });
    try {
      const page = await browser.newPage();
      const response = await page.goto(review_url.replace('127.0.0.1', 'rebind.example'));
      expect(response?.status()).toBe(403);
      await expect(page.locator('body')).toHaveText('unexpected Host header');
    } finally {
      await browser.close();
    }
  });
});

test.describe('hostile transcript content', () => {
  test('stays inert text on the review page', async ({ page, harness }) => {
    const { review_url } = await harness.exportRefs([HOSTILE]);
    const requests = recordRequests(page);
    await page.goto(review_url);
    const title = row(page, HOSTILE).locator('.title a');
    await expect(title).toHaveText(HOSTILE_TITLE);
    await expect(row(page, HOSTILE).locator('.title img, .title b')).toHaveCount(0);
    expect(await page.evaluate(() => (window as { __pwned?: unknown }).__pwned)).toBeUndefined();
    const origin = new URL(review_url).origin;
    expect(requests.filter((u) => !u.startsWith(`${origin}/`))).toEqual([]);
  });

  test('stays inert text in the rendered session', async ({ page, harness }) => {
    const { review_url, sessions } = await harness.exportRefs([HOSTILE]);
    let dialogs = 0;
    page.on('dialog', (d) => {
      dialogs += 1;
      void d.dismiss();
    });
    const requests = recordRequests(page);
    const url = `${review_url}${sessions[0]?.file}`;
    await page.goto(url);

    const prompt = page.locator('section.turn-user').first();
    await expect(prompt).toContainText('<script>window.__pwned = 1</script>');
    await expect(prompt).toContainText('<img src=x onerror="window.__pwned = 2">');
    await expect(page.locator('body')).toContainText(
      '<iframe src="https://example.invalid/"></iframe>',
    );
    // Nothing the transcript wrote became an element that runs, loads, or frames.
    expect(await page.locator('body script, body iframe, body img, body style').count()).toBe(0);
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
    // A markdown image becomes "[image: alt]" text, and a safe link stays a plain link.
    await expect(page.locator('body')).toContainText('[image: pic]');
    await expect(page.locator('a[href="https://example.invalid/docs"]')).toHaveCount(1);

    // The question and the typed answer show without opening anything, as text.
    const asked = page.locator('section.decision-ask');
    await expect(asked).toBeVisible();
    await expect(asked).toContainText(HOSTILE_QUESTION);
    await expect(asked.locator('.decision-answer')).toContainText(HOSTILE_ANSWER);
    await expect(asked).toContainText('<b>Label</b>');

    // The tool call is collapsed; opening it shows its markup as text.
    const tool = page.locator('details', { has: page.locator('.tool-name', { hasText: 'Bash' }) });
    await expect(tool.first()).not.toHaveAttribute('open');
    await page.locator('summary', { hasText: 'Agent work' }).first().click();
    await tool.first().locator('summary').first().click();
    await expect(tool.first()).toContainText('echo "<b>bold</b>"');

    expect(await page.evaluate(() => (window as { __pwned?: unknown }).__pwned)).toBeUndefined();
    expect(dialogs).toBe(0);
    expect(requests).toEqual([url]);
    expect(HOSTILE_PROMPT).toContain('javascript:'); // the fixture really did try
  });
});
