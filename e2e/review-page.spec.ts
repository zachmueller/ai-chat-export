// The review page as a user drives it in a real browser (DESIGN.md "Review in the browser"):
// toggles, Done, the empty state, persistence, and the session links.
import { expect, KIRO, KIRO_CLI, recordRequests, row, test, toggle } from './support.js';

test.describe('review page', () => {
  test('unchecking and rechecking a session saves each choice', async ({ page, harness }) => {
    const { bundle, review_url } = await harness.exportRefs([KIRO, KIRO_CLI]);
    await page.goto(review_url);
    await expect(page.getByText('2 of 2 session(s) will be delivered')).toBeVisible();
    await expect(toggle(page, KIRO)).toHaveAttribute('aria-pressed', 'true');

    await toggle(page, KIRO).click();
    await expect(page).toHaveURL(review_url); // the POST redirects back, never to an error page
    await expect(page.getByText('1 of 2 session(s) will be delivered')).toBeVisible();
    await expect(row(page, KIRO)).toHaveClass('dropped');
    await expect(toggle(page, KIRO)).toHaveAttribute('aria-pressed', 'false');
    expect((await harness.review(bundle)).excluded.map((e) => e.ref)).toEqual([KIRO]);

    await page.reload(); // the choice lives on disk, not in the page
    await expect(row(page, KIRO)).toHaveClass('dropped');

    await toggle(page, KIRO).click();
    await expect(page.getByText('2 of 2 session(s) will be delivered')).toBeVisible();
    await expect(row(page, KIRO)).toHaveClass('kept');
    expect((await harness.review(bundle)).excluded).toEqual([]);
  });

  test('Done records the selection, and a later change clears it', async ({ page, harness }) => {
    const { bundle, review_url } = await harness.exportRefs([KIRO, KIRO_CLI]);
    await page.goto(review_url);
    await toggle(page, KIRO_CLI).click();
    await page.getByRole('button', { name: 'Done: keep 1 of 2' }).click();
    await expect(page.getByText('Selection saved: 1 of 2 kept.')).toBeVisible();
    expect((await harness.review(bundle)).done).toBe(true);

    await toggle(page, KIRO_CLI).click();
    await expect(page.getByText('Selection saved')).toHaveCount(0);
    expect((await harness.review(bundle)).done).toBe(false);
  });

  test('with every session unchecked, Done is disabled and says why', async ({ page, harness }) => {
    const { review_url } = await harness.exportRefs([KIRO, KIRO_CLI]);
    await page.goto(review_url);
    await toggle(page, KIRO).click();
    await expect(page.getByText('1 of 2 session(s)')).toBeVisible();
    await toggle(page, KIRO_CLI).click();
    await expect(page.getByText('Every session is unchecked')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Done/ })).toBeDisabled();

    await toggle(page, KIRO).click();
    await expect(page.getByRole('button', { name: 'Done: keep 1 of 2' })).toBeEnabled();
  });

  test('a session title opens the rendered session in a new tab', async ({
    page,
    context,
    harness,
  }) => {
    const { review_url, sessions } = await harness.exportRefs([KIRO, KIRO_CLI]);
    const kiro = sessions.find((s) => s.ref === KIRO);
    await page.goto(review_url);
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      row(page, KIRO).locator('.title a').click(),
    ]);
    const requests = recordRequests(tab);
    await tab.waitForLoadState();
    expect(tab.url()).toBe(`${review_url}${kiro?.file}`);
    await expect(tab.locator('nav.outline')).toBeVisible();
    await expect(tab.locator('section.turn-user').first()).toBeVisible();
    // noopener: the session tab can't reach back into the review page.
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    // The session file loads nothing else, not even from the review server.
    expect(requests.filter((u) => u !== tab.url())).toEqual([]);
  });

  test('the page loads nothing but itself, and works with JavaScript off', async ({
    browser,
    harness,
  }) => {
    const { bundle, review_url } = await harness.exportRefs([KIRO, KIRO_CLI]);
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const requests = recordRequests(page);
    await page.goto(review_url);
    // The keyboard, not the mouse: Playwright's WebKit sometimes drops a synthetic click when
    // JavaScript is off (no POST is sent at all). Enter on the focused button never does, and
    // it covers keyboard use of the page.
    await toggle(page, KIRO).press('Enter');
    await expect(page.getByText('1 of 2 session(s) will be delivered')).toBeVisible();
    await page.getByRole('button', { name: 'Done: keep 1 of 2' }).press('Enter');
    await expect(page.getByText('Selection saved')).toBeVisible();
    expect((await harness.review(bundle)).done).toBe(true);
    const origin = new URL(review_url).origin;
    expect(requests.filter((u) => !u.startsWith(`${origin}/`))).toEqual([]);
    await context.close();
  });

  test('the index lists the bundles under review', async ({ page, harness }) => {
    const first = await harness.exportRefs([KIRO], 'First');
    const second = await harness.exportRefs([KIRO_CLI, KIRO], 'Second');
    await page.goto(`${new URL(first.review_url).origin}/`);
    await expect(page.getByRole('heading', { name: 'Exports to review' })).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(2);
    await page.getByRole('link', { name: 'Second' }).click();
    await expect(page).toHaveURL(second.review_url);
  });
});
