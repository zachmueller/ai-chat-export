// The review web page (docs/privacy.md "The review page"): a loopback-only HTTP server that
// shows a preview bundle, serves its session files, and saves the user's keep/drop choices.
// Thin, like src/mcp/: routing and HTTP here, every action a core call.
//
// Guards: it binds 127.0.0.1 only; it serves only bundles registered by this process, by name;
// the Host header must be this server's (DNS rebinding); a POST must come from this origin
// (CSRF); bodies are capped. Nothing here makes an outbound request.
import { readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join, resolve } from 'node:path';
import {
  CSP,
  ExportError,
  markDone,
  readManifest,
  renderReviewIndex,
  renderReviewPage,
  REVIEW_CSP,
  reviewSummary,
  setIncluded,
} from '../core/index.js';

export const REVIEW_HOST = '127.0.0.1';
const MAX_BODY = 4096;
const NAME = /^[A-Za-z0-9_-]+$/;
const ROUTE = /^\/b\/([A-Za-z0-9_-]+)\/(?:([A-Za-z0-9_-]+\.html)|(toggle|done))?$/;

export interface ReviewServer {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  readonly port: number;
  /** The port asked for, set only when it was in use and the server fell back to a free one. */
  readonly requestedPort?: number;
  /** Starts serving a bundle and returns its review page URL. Throws `ExportError` if it isn't one. */
  register(bundleDir: string): string;
  close(): Promise<void>;
}

export interface ReviewServerOptions {
  /** 0 (default) picks a free port. */
  port?: number;
  /**
   * If `port` is in use, listen on a free port instead of failing, and set `requestedPort`. The
   * MCP server uses it for the configured port; `ai-chat-export review --port` doesn't.
   */
  fallback?: boolean;
  log?: (line: string) => void;
}

const BASE_HEADERS: OutgoingHttpHeaders = {
  'X-Content-Type-Options': 'nosniff',
  // same-origin, not no-referrer: under no-referrer, browsers send `Origin: null` on the page's
  // own form POSTs, and the Origin check below refuses them. Other sites still get no Referer.
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  headers: OutgoingHttpHeaders = {},
): void {
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': REVIEW_CSP,
    ...headers,
  });
  res.end(body);
}

function plain(res: ServerResponse, status: number, message: string): void {
  send(res, status, `${message}\n`, { 'Content-Type': 'text/plain; charset=utf-8' });
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { ...BASE_HEADERS, Location: location });
  res.end();
}

function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      else if (size > MAX_BODY * 256) req.destroy(); // not a form: stop reading
    });
    req.on('end', () =>
      resolveBody(size > MAX_BODY ? undefined : Buffer.concat(chunks).toString('utf8')),
    );
    req.on('error', reject);
  });
}

/** Starts the review server on 127.0.0.1. */
export async function startReviewServer(options: ReviewServerOptions = {}): Promise<ReviewServer> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const bundles = new Map<string, string>();
  let port = 0;

  const allowedHosts = () => new Set([`${REVIEW_HOST}:${port}`, `localhost:${port}`]);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = req.headers.host ?? '';
    if (!allowedHosts().has(host)) return plain(res, 403, 'unexpected Host header');
    const origin = `http://${host}`;
    const path = new URL(req.url ?? '/', origin).pathname;
    const method = req.method ?? 'GET';

    if (method === 'POST') {
      const from = req.headers.origin;
      const sameOrigin =
        from !== undefined ? from === origin : req.headers['sec-fetch-site'] === 'same-origin';
      if (!sameOrigin) return plain(res, 403, 'cross-origin request refused');
    } else if (method !== 'GET') {
      return plain(res, 405, 'method not allowed');
    }

    if (path === '/') {
      if (method !== 'GET') return plain(res, 405, 'method not allowed');
      const entries = [...bundles].flatMap(([name, dir]) => {
        try {
          const manifest = readManifest(dir);
          const summary = reviewSummary(dir, manifest);
          return [
            {
              url: `${origin}/b/${name}/`,
              title: manifest.change?.label ?? manifest.adhoc?.label ?? name,
              kept: summary.included.length,
              total: manifest.sessions.length,
              done: summary.done,
            },
          ];
        } catch {
          return []; // delivered or removed since
        }
      });
      return send(res, 200, renderReviewIndex(entries));
    }

    const bare = /^\/b\/([A-Za-z0-9_-]+)$/.exec(path);
    if (bare && method === 'GET') return redirect(res, `${origin}${path}/`);
    const m = ROUTE.exec(path);
    const dir = m ? bundles.get(m[1] as string) : undefined;
    if (!m || dir === undefined) return plain(res, 404, 'not found');
    const [, name, file, action] = m;
    const base = `${origin}/b/${name}/`;

    let manifest;
    try {
      manifest = readManifest(dir);
    } catch {
      return plain(res, 410, 'This export is gone: it was delivered or removed.');
    }

    if (action !== undefined) {
      if (method !== 'POST') return plain(res, 405, 'method not allowed');
      const body = await readBody(req);
      if (body === undefined) return plain(res, 413, 'request too large');
      const form = new URLSearchParams(body);
      try {
        if (action === 'toggle') {
          const target = form.get('file') ?? '';
          const include = form.get('include');
          if (include !== '0' && include !== '1') return plain(res, 400, 'include must be 0 or 1');
          setIncluded(dir, target, include === '1');
        } else {
          markDone(dir);
        }
      } catch (e) {
        if (e instanceof ExportError) return plain(res, 400, e.message);
        throw e;
      }
      return redirect(res, base);
    }

    if (method !== 'GET') return plain(res, 405, 'method not allowed');
    if (file !== undefined) {
      // Only files the manifest lists; the route regex already rules out separators.
      if (!manifest.sessions.some((s) => s.file === file)) return plain(res, 404, 'not found');
      let data: Buffer;
      try {
        data = readFileSync(join(dir, file));
      } catch {
        return plain(res, 404, 'not found');
      }
      return send(res, 200, data, { 'Content-Security-Policy': `${CSP}; frame-ancestors 'none'` });
    }
    try {
      return send(res, 200, renderReviewPage(manifest, reviewSummary(dir, manifest), base));
    } catch (e) {
      if (e instanceof ExportError) return plain(res, 409, e.message);
      throw e;
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      log(`ai-chat-export: review server error: ${e instanceof Error ? e.name : 'unknown'}`);
      if (!res.headersSent) plain(res, 500, 'internal error');
      else res.destroy();
    });
  });
  const listen = (on: number) =>
    new Promise<void>((ready, fail) => {
      server.once('error', fail);
      server.listen(on, REVIEW_HOST, () => {
        server.off('error', fail);
        ready();
      });
    });
  const wanted = options.port ?? 0;
  let requestedPort: number | undefined;
  try {
    await listen(wanted);
  } catch (e) {
    const inUse = (e as NodeJS.ErrnoException).code === 'EADDRINUSE';
    if (!(options.fallback && inUse && wanted !== 0)) throw e;
    await listen(0);
    requestedPort = wanted;
  }
  // The Host check reads this, so it always names the port actually bound.
  port = (server.address() as AddressInfo).port;
  const origin = `http://${REVIEW_HOST}:${port}`;
  if (requestedPort !== undefined)
    log(
      `ai-chat-export: review page port ${requestedPort} is in use; serving on port ${port} instead`,
    );

  return {
    origin,
    port,
    ...(requestedPort !== undefined ? { requestedPort } : {}),
    register(bundleDir: string): string {
      const dir = resolve(bundleDir);
      const name = basename(dir);
      if (!NAME.test(name)) throw new ExportError(`${name} is not a bundle name`);
      readManifest(dir); // throws if it isn't a bundle
      bundles.set(name, dir);
      return `${origin}/b/${name}/`;
    },
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** Starts the server on first use, so a session that never exports opens no port. */
export interface LazyReviewServer {
  get(): Promise<ReviewServer>;
  close(): Promise<void>;
}

export function lazyReviewServer(options: ReviewServerOptions = {}): LazyReviewServer {
  let started: Promise<ReviewServer> | undefined;
  return {
    get: () =>
      (started ??= startReviewServer(options).catch((e: unknown) => {
        started = undefined; // let the next call try again
        throw e;
      })),
    close: async () => {
      if (!started) return;
      const s = started;
      started = undefined;
      await (await s).close();
    },
  };
}
