// The MCP server over the SDK's in-memory transport pair, and over real stdio with the built
// binary (docs/mcp.md).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultExportDir, fromDocument, type Config } from '../src/core/config.js';
import { formatForClient } from '../src/mcp/clients.js';
import { MANIFEST, markDone, readManifest, reviewPath, setIncluded } from '../src/core/index.js';
import { createServer, INSTRUCTIONS } from '../src/mcp/server.js';
import { lazyReviewServer, type LazyReviewServer } from '../src/review/server.js';
import { previewBundle } from './support/bundle.js';
import { fixture, tempDir, utc } from './support/fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let stores: string;
let outbox: string;
let config: Config;
let review: LazyReviewServer;

afterEach(async () => {
  await review.close();
});

beforeEach(() => {
  review = lazyReviewServer({ log: () => {} });
  stores = tempDir();
  cpSync(fixture('claude-code', 'index'), join(stores, 'claude'), { recursive: true });
  cpSync(fixture('kiro-v3'), join(stores, 'kiro'), { recursive: true });
  cpSync(fixture('kiro-cli-v2'), join(stores, 'kiro-cli'), { recursive: true });
  outbox = join(tempDir(), 'outbox');
  config = fromDocument({
    auto_discover: false,
    store: [
      { name: 'claude-code', format: 'claude-code', root: join(stores, 'claude') },
      { name: 'kiro-v3', format: 'kiro-v3', root: join(stores, 'kiro') },
      { name: 'kiro-cli-v2', format: 'kiro-cli-v2', root: join(stores, 'kiro-cli') },
    ],
    export: { dir: outbox },
  });
});

async function connect(
  options: { name?: string; elicitation?: boolean; config?: Config; now?: Date } = {},
): Promise<{ client: Client; logs: string[]; asked: { count: number } }> {
  const logs: string[] = [];
  const asked = { count: 0 };
  const server = createServer({
    config: options.config ?? config,
    now: () => options.now ?? utc('2026-11-27T09:00:00Z'),
    logClient: true,
    log: (l) => logs.push(l),
    review,
  });
  const client = new Client(
    { name: options.name ?? 'test-client', version: '1.0' },
    { capabilities: options.elicitation ? { elicitation: { form: {} } } : {} },
  );
  if (options.elicitation) {
    // A client that would say yes to any form, to show the server never sends one.
    client.setRequestHandler(ElicitRequestSchema, async () => {
      asked.count += 1;
      return { action: 'accept', content: { deliver: true } };
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, logs, asked };
}

const call = async (client: Client, name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult & {
    structuredContent?: Record<string, unknown>;
  };

const textOf = (r: CallToolResult) => (r.content[0] as { text: string }).text;

describe('mcp server', () => {
  it('lists the tools with annotations, the instructions and the prompt', async () => {
    const { client, logs } = await connect();
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual([
      'deliver_bundle',
      'export_sessions',
      'find_sessions',
      'get_review',
      'get_session_outline',
    ]);
    expect(byName.get_review?.annotations?.readOnlyHint).toBe(true);
    expect(byName.find_sessions?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_session_outline?.annotations?.readOnlyHint).toBe(true);
    expect(byName.export_sessions?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(byName.deliver_bundle?.annotations?.readOnlyHint).toBe(false);
    expect(byName.find_sessions?.outputSchema).toBeDefined();
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(client.getServerVersion()?.name).toBe('ai-chat-export');
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['export-chats']);
    const prompt = await client.getPrompt({
      name: 'export-chats',
      arguments: { what: 'the parser chats' },
    });
    const body = (prompt.messages[0]?.content as { text: string }).text;
    expect(body).toContain('Wait until I explicitly confirm');
    expect(body).toContain('review_url');
    expect(INSTRUCTIONS).toContain("Never deliver sessions the user didn't keep");
    expect(body).toContain('What I want to export: the parser chats');
    expect(logs).toEqual(['ai-chat-export: client name="test-client" version="1.0"']);
  });

  it('finds sessions across stores, with a text table and structured rows', async () => {
    const { client } = await connect();
    const r = await call(client, 'find_sessions', {
      since: '2026-11-01',
      until: '2026-12-01',
      query: 'median',
    });
    expect(r.isError).toBeFalsy();
    const rows = r.structuredContent?.candidates as { ref: string; text_match: { hits: number } }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((c) => c.text_match.hits > 0)).toBe(true);
    expect(textOf(r)).toContain('| # | ref | tier | title | started | prompts | reasons |');
  });

  it('flags the likely current session for a known client', async () => {
    expect(formatForClient('Claude-Code')).toBe('claude-code');
    expect(formatForClient('kiro')).toBe('kiro-v3');
    expect(formatForClient('Q DEV CLI')).toBe('kiro-cli-v2');
    expect(formatForClient('somebody')).toBeUndefined();
    const first = await call((await connect()).client, 'find_sessions', {
      since: '3650d',
      stores: ['claude-code'],
    });
    const row = (first.structuredContent?.candidates as { ref: string; updated_at: string }[])[0];
    expect(row).toBeDefined();
    const soon = new Date(utc(row?.updated_at as string).getTime() + 60_000);
    const { client } = await connect({ name: 'claude-code', now: soon });
    const r = await call(client, 'find_sessions', { since: '3650d', stores: ['claude-code'] });
    const flagged = (
      r.structuredContent?.candidates as { ref: string; likely_current: boolean }[]
    ).filter((c) => c.likely_current);
    expect(flagged.map((c) => c.ref)).toContain(row?.ref);
  });

  it('outlines a session', async () => {
    const { client } = await connect();
    const r = await call(client, 'get_session_outline', { ref: 'kiro-v3:2a05a1d7' });
    expect(r.structuredContent?.ref).toBe('kiro-v3:2a05a1d7');
    expect(textOf(r)).toContain('Prompts:\n1. ');
  });

  it('exports a preview, then delivers it once the user has pressed Done', async () => {
    const { client } = await connect();
    const exported = await call(client, 'export_sessions', {
      refs: ['kiro-v3:2a05a1d7', 'kiro-cli-v2:3089cdb1'],
      label: 'Calc work',
      metadata: { review: 'R-1' },
    });
    expect(exported.isError).toBeFalsy();
    const bundle = exported.structuredContent?.bundle as string;
    expect(existsSync(bundle)).toBe(true);
    expect(bundle.startsWith(outbox)).toBe(false);
    expect(textOf(exported)).toContain("Images can't be scrubbed");
    expect(textOf(exported)).toContain('| ref | title | size | prompts | images | redactions |');
    expect(textOf(exported)).toMatch(/\nTotal: [\d.]+ (B|KB|MB) in 2 session file\(s\)\./);
    expect(exported.structuredContent?.review_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/b\//);

    markDone(bundle);
    const delivered = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(delivered.isError).toBeFalsy();
    expect(delivered.structuredContent?.sessions).toBe(2);
    const files = delivered.structuredContent?.files as { name: string; size_bytes: number }[];
    expect(files.map((f) => f.name).at(-1)).toBe(MANIFEST);
    expect(files).toHaveLength(3);
    for (const f of files)
      expect(textOf(delivered)).toContain(`- ${f.name}: ${f.size_bytes} bytes`);
    expect(textOf(delivered)).toContain(
      `Files (3, ${delivered.structuredContent?.total_bytes as number} bytes in all):`,
    );
    expect(readdirSync(outbox)).toEqual([bundle.split('/').pop()]);
    expect(existsSync(bundle)).toBe(false);
  });

  it('links a review page, reads the choices back, and delivers only the kept sessions', async () => {
    const { client } = await connect();
    const exported = await call(client, 'export_sessions', {
      refs: ['kiro-v3:2a05a1d7', 'kiro-cli-v2:3089cdb1'],
    });
    const bundle = exported.structuredContent?.bundle as string;
    const url = exported.structuredContent?.review_url as string;
    expect(textOf(exported).split('\n')[0]).toBe(`Review page: ${url}`);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    const sessions = exported.structuredContent?.sessions as { ref: string; file: string }[];
    const drop = sessions.find((s) => s.ref === 'kiro-v3:2a05a1d7') as { file: string };
    const origin = new URL(url).origin;
    const toggled = await fetch(`${url}toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
      body: new URLSearchParams({ file: drop.file, include: '0' }),
      redirect: 'manual',
    });
    expect(toggled.status).toBe(303);
    await fetch(`${url}done`, { method: 'POST', headers: { Origin: origin }, redirect: 'manual' });

    const r = await call(client, 'get_review', { bundle_path: bundle });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ done: true, review_url: url });
    expect((r.structuredContent?.excluded as { ref: string }[]).map((e) => e.ref)).toEqual([
      'kiro-v3:2a05a1d7',
    ]);
    expect(textOf(r)).toContain('Dropped (1):\n- kiro-v3:2a05a1d7');

    const delivered = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(delivered.structuredContent).toMatchObject({ sessions: 1, excluded: 1 });
    expect(textOf(delivered)).toContain('leaving out 1 unchecked');
    const name = bundle.split('/').pop() as string;
    const manifest = JSON.parse(readFileSync(join(outbox, name, MANIFEST), 'utf8'));
    expect(manifest.sessions.map((s: { store: string }) => s.store)).toEqual(['kiro-cli-v2']);
    expect(existsSync(reviewPath(bundle))).toBe(false);
    expect((await fetch(url)).status).toBe(410);
  });

  it('serves a bundle again from get_review, after a restart', async () => {
    const bundle = previewBundle(tempDir(), ['One']);
    const { client } = await connect();
    const r = await call(client, 'get_review', { bundle_path: bundle });
    expect(r.structuredContent?.included).toHaveLength(1);
    expect((await fetch(r.structuredContent?.review_url as string)).status).toBe(200);
    expect(textOf(await call(client, 'get_review', { bundle_path: '/nowhere' }))).toMatch(
      /^export_failed:/,
    );
  });

  it('refuses to deliver a bundle with every session unchecked', async () => {
    const bundle = previewBundle(tempDir(), ['One']);
    setIncluded(bundle, readManifest(bundle).sessions[0]?.file as string, false);
    const { client } = await connect();
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(textOf(r)).toBe('export_failed: every session is unchecked; nothing to deliver');
    expect(existsSync(bundle)).toBe(true);
  });

  it('moves nothing until the user has pressed Done on the review page', async () => {
    const { client } = await connect();
    const exported = await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] });
    const bundle = exported.structuredContent?.bundle as string;
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^not_confirmed:/);
    expect(textOf(r)).toMatch(/press Done there \(http:\/\/127\.0\.0\.1:\d+\/b\//);
    expect(existsSync(bundle)).toBe(true);
    expect(existsSync(outbox)).toBe(false);
  });

  it('takes only Done as the confirmation, and never asks in the harness', async () => {
    const { client, asked } = await connect({ elicitation: true });
    const bundle = (await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] }))
      .structuredContent?.bundle as string;
    const refused = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(textOf(refused)).toMatch(/^not_confirmed:/);
    expect(existsSync(outbox)).toBe(false);
    markDone(bundle);
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(r.isError).toBeFalsy();
    expect(asked.count).toBe(0);
    expect(readdirSync(outbox)).toEqual([bundle.split('/').pop()]);
  });

  it('delivers to the default folder when [export] dir is unset', async () => {
    const { client } = await connect({ config: fromDocument({ auto_discover: false }) });
    const bundle = previewBundle(tempDir(), ['One']);
    markDone(bundle);
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent?.delivered).toBe(
      join(defaultExportDir(), bundle.split('/').pop() as string),
    );
  });

  it('refuses again when a change after Done cleared it', async () => {
    const { client } = await connect();
    const bundle = previewBundle(tempDir(), ['One', 'Two']);
    markDone(bundle);
    setIncluded(bundle, readManifest(bundle).sessions[0]?.file as string, false);
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(textOf(r)).toMatch(/^not_confirmed:/);
    expect(existsSync(bundle)).toBe(true);
  });

  it('returns tool errors the agent can act on', async () => {
    const { client } = await connect();
    expect(textOf(await call(client, 'find_sessions', { since: 'whenever' }))).toMatch(
      /^invalid_request:/,
    );
    expect(textOf(await call(client, 'get_session_outline', { ref: 'kiro-v3:ffffffff' }))).toMatch(
      /^session_not_found:/,
    );
    expect(textOf(await call(client, 'find_sessions', { change: {} }))).toMatch(/needs repo_path/);
    expect(textOf(await call(client, 'deliver_bundle', { bundle_path: '/nowhere' }))).toMatch(
      /^export_failed:/,
    );
    const bad = await client.callTool({ name: 'find_sessions', arguments: { limit: 99 } });
    expect(bad.isError).toBe(true);
  });
});

/** A server that starts its own review page, as in a harness, on the configured port. */
async function connectWithPort(port: number) {
  const logs: string[] = [];
  const server = createServer({
    config: { ...config, review: { port } },
    now: () => utc('2026-11-27T09:00:00Z'),
    log: (l) => logs.push(l),
  });
  const client = new Client({ name: 'test-client', version: '1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, logs };
}

/** Holds a port on 127.0.0.1 until closed; port 0 picks a free one. */
async function holdPort(port = 0) {
  const blocker = createTcpServer();
  await new Promise<void>((ready) => blocker.listen(port, '127.0.0.1', ready));
  return {
    port: (blocker.address() as { port: number }).port,
    close: () => new Promise<void>((done) => blocker.close(() => done())),
  };
}

describe('configured review port', () => {
  it('serves the review page on [review] port', async () => {
    const free = await holdPort();
    await free.close();
    const { client } = await connectWithPort(free.port);
    try {
      const r = await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] });
      const url = r.structuredContent?.review_url as string;
      expect(url.startsWith(`http://127.0.0.1:${free.port}/b/`)).toBe(true);
      expect(r.structuredContent?.warnings).toEqual([]);
      expect((await fetch(url)).status).toBe(200);
    } finally {
      await client.close();
    }
  });

  it('falls back to a free port when it is taken, and says so in every result with a link', async () => {
    const held = await holdPort();
    const { client, logs } = await connectWithPort(held.port);
    try {
      const exported = await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] });
      const url = new URL(exported.structuredContent?.review_url as string);
      expect(url.port).not.toBe(String(held.port));
      expect((await fetch(url)).status).toBe(200);
      const note =
        `the review page's configured port ${held.port} is in use, so it's on port ${url.port} ` +
        `instead; a forward of port ${held.port} won't reach it`;
      expect(exported.structuredContent?.warnings).toEqual([note]);
      expect(textOf(exported)).toContain(note);
      expect(logs).toContain(
        `ai-chat-export: review page port ${held.port} is in use; serving on port ${url.port} instead`,
      );

      const bundle = exported.structuredContent?.bundle as string;
      const review = await call(client, 'get_review', { bundle_path: bundle });
      expect(review.structuredContent?.warnings).toEqual([note]);
      const refused = await call(client, 'deliver_bundle', { bundle_path: bundle });
      expect(textOf(refused)).toMatch(/^not_confirmed:/);
      expect(textOf(refused)).toContain(`Note: ${note}`);
    } finally {
      await client.close();
      await held.close();
    }
  });
});

describe.skipIf(!existsSync(join(ROOT, 'dist', 'bin.js')))('mcp over stdio (built binary)', () => {
  it('serves tools over stdio and keeps stdout clean', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(ROOT, 'dist', 'bin.js'), 'mcp', '--config', join(tempDir(), 'none.toml')],
      env: { ...process.env, CHAT_EXPORT_HOME: tempDir() } as Record<string, string>,
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(5);
    // The review page starts on first use and must not keep the process alive after close.
    const bundle = previewBundle(tempDir(), ['One']);
    const reviewed = (await client.callTool({
      name: 'get_review',
      arguments: { bundle_path: bundle },
    })) as CallToolResult & { structuredContent?: { review_url: string } };
    expect((await fetch(reviewed.structuredContent?.review_url as string)).status).toBe(200);
    const r = (await client.callTool({ name: 'find_sessions', arguments: {} })) as CallToolResult;
    expect(r.isError).toBeFalsy();
    expect(
      (r as { structuredContent?: { warnings: string[] } }).structuredContent?.warnings[0],
    ).toMatch(/not found/);
    await client.close();
  }, 30_000);
});
