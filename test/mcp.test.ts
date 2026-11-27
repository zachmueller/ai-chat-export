// The MCP server over the SDK's in-memory transport pair, and over real stdio with the built
// binary (DESIGN.md "MCP server").
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { fromDocument, type Config } from '../src/core/config.js';
import { formatForClient } from '../src/mcp/clients.js';
import { createServer, INSTRUCTIONS } from '../src/mcp/server.js';
import { fixture, tempDir, utc } from './support/fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let stores: string;
let outbox: string;
let config: Config;

beforeEach(() => {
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
  options: { name?: string; elicit?: 'accept' | 'decline'; config?: Config; now?: Date } = {},
): Promise<{ client: Client; logs: string[] }> {
  const logs: string[] = [];
  const server = createServer({
    config: options.config ?? config,
    now: () => options.now ?? utc('2026-11-27T09:00:00Z'),
    logClient: true,
    log: (l) => logs.push(l),
  });
  const client = new Client(
    { name: options.name ?? 'test-client', version: '1.0' },
    { capabilities: options.elicit ? { elicitation: { form: {} } } : {} },
  );
  if (options.elicit) {
    const answer = options.elicit;
    client.setRequestHandler(ElicitRequestSchema, async () =>
      answer === 'accept'
        ? { action: 'accept', content: { deliver: true } }
        : { action: 'decline' },
    );
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, logs };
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
      'get_session_outline',
    ]);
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

  it('exports a preview, then delivers it after the user confirms', async () => {
    const { client } = await connect({ elicit: 'accept' });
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

    const delivered = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(delivered.isError).toBeFalsy();
    expect(delivered.structuredContent?.sessions).toBe(2);
    expect(readdirSync(outbox)).toEqual([bundle.split('/').pop()]);
    expect(existsSync(bundle)).toBe(false);
  });

  it('moves nothing when the user declines in the confirmation', async () => {
    const { client } = await connect({ elicit: 'decline' });
    const exported = await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] });
    const bundle = exported.structuredContent?.bundle as string;
    const r = await call(client, 'deliver_bundle', { bundle_path: bundle });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^not_confirmed:/);
    expect(existsSync(bundle)).toBe(true);
    expect(existsSync(outbox)).toBe(false);
  });

  it('delivers without a confirmation when the client has no elicitation (its tool approval is the gate)', async () => {
    const { client } = await connect();
    const bundle = (await call(client, 'export_sessions', { refs: ['kiro-cli-v2:3089cdb1'] }))
      .structuredContent?.bundle as string;
    expect((await call(client, 'deliver_bundle', { bundle_path: bundle })).isError).toBeFalsy();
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
    const noOutbox = await connect({ config: fromDocument({ auto_discover: false }) });
    expect(textOf(await call(noOutbox.client, 'deliver_bundle', { bundle_path: '/x' }))).toMatch(
      /set \[export\] dir/,
    );
    const bad = await client.callTool({ name: 'find_sessions', arguments: { limit: 99 } });
    expect(bad.isError).toBe(true);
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
    expect(tools).toHaveLength(4);
    const r = (await client.callTool({ name: 'find_sessions', arguments: {} })) as CallToolResult;
    expect(r.isError).toBeFalsy();
    expect(
      (r as { structuredContent?: { warnings: string[] } }).structuredContent?.warnings[0],
    ).toMatch(/not found/);
    await client.close();
  }, 30_000);
});
