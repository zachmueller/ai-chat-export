// The loopback review server (docs/privacy.md "The review page"): what it serves, and the guards
// that keep other sites and other paths out.
import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { createServer as createTcpServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest, readReview, reviewSummary } from '../src/core/index.js';
import { startReviewServer, type ReviewServer } from '../src/review/server.js';
import { previewBundle } from './support/bundle.js';
import { tempDir } from './support/fixtures.js';

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: options.method ?? 'GET', headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

const servers: ReviewServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function serve(titles = ['One', 'Two']) {
  const server = await startReviewServer({ log: () => {} });
  servers.push(server);
  const bundle = previewBundle(tempDir(), titles);
  const url = server.register(bundle);
  const files = readManifest(bundle).sessions.map((s) => s.file);
  return { server, bundle, url, files };
}

const form = (origin: string, fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
  body: new URLSearchParams(fields).toString(),
});

describe('review server', () => {
  it('listens on 127.0.0.1 only and serves the review page', async () => {
    const { server, url } = await serve();
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(url).toMatch(new RegExp(`^${server.origin}/b/[A-Za-z0-9_-]+/$`));
    const r = await send(url);
    expect(r.status).toBe(200);
    expect(r.body).toContain('2 of 2 session(s) will be delivered');
    expect(r.headers['content-security-policy']).toContain("form-action 'self'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    const index = await send(`${server.origin}/`);
    expect(index.body).toContain(url);
  });

  it("serves the bundle's session files with the export's CSP, and nothing else", async () => {
    const { server, url, files } = await serve();
    const r = await send(`${url}${files[0]}`);
    expect(r.status).toBe(200);
    expect(r.body).toContain('<title>One</title>');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect((await send(`${url}manifest.json`)).status).toBe(404);
    expect((await send(`${url}other.html`)).status).toBe(404);
    expect((await send(`${url}..%2Fmanifest.json`)).status).toBe(404);
    expect((await send(`${url}../../etc/passwd`)).status).toBe(404);
    expect((await send(`${server.origin}/b/unregistered/`)).status).toBe(404);
  });

  it('refuses a foreign Host header (DNS rebinding)', async () => {
    const { url } = await serve();
    const r = await send(url, { headers: { Host: 'attacker.example:80' } });
    expect(r.status).toBe(403);
  });

  it('refuses POSTs from other origins, or with no origin', async () => {
    const { server, bundle, url, files } = await serve();
    const fields = { file: files[0] as string, include: '0' };
    expect((await send(`${url}toggle`, form('http://attacker.example', fields))).status).toBe(403);
    const noOrigin = { ...form(server.origin, fields), headers: { 'Content-Type': 'x' } };
    expect((await send(`${url}toggle`, noOrigin)).status).toBe(403);
    // A page can force `Origin: null` (no-referrer, sandboxed frames), so null never passes,
    // even alongside a claimed Sec-Fetch-Site.
    const plainNull = form('null', fields);
    const nullOrigin = {
      ...plainNull,
      headers: { ...plainNull.headers, 'Sec-Fetch-Site': 'same-origin' },
    };
    expect((await send(`${url}toggle`, nullOrigin)).status).toBe(403);
    expect(readReview(bundle).excluded).toEqual([]);
    expect((await send(url, { method: 'DELETE' })).status).toBe(405);
  });

  it("sends a referrer policy under which browsers keep the page's own Origin", async () => {
    // Under no-referrer, browsers send `Origin: null` on the page's own form POSTs, so every
    // toggle was refused (e2e/review-page.spec.ts runs the real thing).
    const { url } = await serve();
    const r = await send(url);
    expect(r.headers['referrer-policy']).toBe('same-origin');
    expect(r.body).toContain('<meta name="referrer" content="same-origin">');
    expect(r.body).not.toContain('no-referrer"');
  });

  it('saves a same-origin toggle and Done, then redirects back to the page', async () => {
    const { server, bundle, url, files } = await serve();
    const r = await send(
      `${url}toggle`,
      form(server.origin, { file: files[1] as string, include: '0' }),
    );
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(url);
    expect(readReview(bundle).excluded).toEqual([files[1]]);
    expect((await send(url)).body).toContain('1 of 2 session(s) will be delivered');

    expect((await send(`${url}done`, form(server.origin, {}))).status).toBe(303);
    expect(reviewSummary(bundle).done).toBe(true);
  });

  it('rejects bad toggles and oversized bodies', async () => {
    const { server, url, files } = await serve();
    const bad = await send(
      `${url}toggle`,
      form(server.origin, { file: 'nope.html', include: '0' }),
    );
    expect(bad.status).toBe(400);
    const flag = await send(
      `${url}toggle`,
      form(server.origin, { file: files[0] as string, include: 'x' }),
    );
    expect(flag.status).toBe(400);
    const big = await send(
      `${url}toggle`,
      form(server.origin, { file: 'a'.repeat(5000), include: '0' }),
    );
    expect(big.status).toBe(413);
  });

  it('reports a bundle that has been delivered as gone', async () => {
    const { url, bundle } = await serve();
    rmSync(bundle, { recursive: true });
    expect((await send(url)).status).toBe(410);
  });

  it('refuses to register a folder that is not a bundle', async () => {
    const server = await startReviewServer({ log: () => {} });
    servers.push(server);
    expect(() => server.register(tempDir())).toThrow(/no readable manifest.json/);
  });
});

/** Holds a port on 127.0.0.1, as another process would. */
async function holdPort(port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  const blocker: Server = createTcpServer();
  await new Promise<void>((ready) => blocker.listen(port, '127.0.0.1', ready));
  return {
    port: (blocker.address() as { port: number }).port,
    close: () => new Promise((done) => blocker.close(() => done())),
  };
}

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const held = await holdPort();
  await held.close();
  return held.port;
}

describe('review server port', () => {
  it('listens on the port asked for', async () => {
    const port = await freePort();
    const server = await startReviewServer({ port, log: () => {} });
    servers.push(server);
    expect(server.port).toBe(port);
    expect(server.origin).toBe(`http://127.0.0.1:${port}`);
    expect(server.requestedPort).toBeUndefined();
  });

  it('fails when the port is taken and fallback is off, as `review --port` does', async () => {
    const held = await holdPort();
    try {
      await expect(startReviewServer({ port: held.port, log: () => {} })).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
    } finally {
      await held.close();
    }
  });

  it('falls back to a free port when asked, says so, and keeps the Host check on the real port', async () => {
    const held = await holdPort();
    const logs: string[] = [];
    try {
      const server = await startReviewServer({
        port: held.port,
        fallback: true,
        log: (l) => logs.push(l),
      });
      servers.push(server);
      expect(server.port).not.toBe(held.port);
      expect(server.requestedPort).toBe(held.port);
      expect(server.origin).toBe(`http://127.0.0.1:${server.port}`);
      expect(logs).toEqual([
        `ai-chat-export: review page port ${held.port} is in use; serving on port ${server.port} instead`,
      ]);
      const url = server.register(previewBundle(tempDir(), ['One']));
      expect((await send(url)).status).toBe(200);
      // A forward of the configured port can't be made to reach the fallback.
      const forwarded = await send(url, { headers: { Host: `127.0.0.1:${held.port}` } });
      expect(forwarded.status).toBe(403);
    } finally {
      await held.close();
    }
  });
});
