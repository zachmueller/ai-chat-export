// Shared e2e harness. Each test gets its own copy of the fixture stores, a config pointing at
// them, and the built MCP server (dist/bin.js mcp) on stdio, spawned the way a harness spawns
// it. Nothing here reads the user's real stores, config, or cache.
import { test as base, expect, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const BIN = join(ROOT, 'dist', 'bin.js');
const FIXTURES = join(ROOT, 'test', 'fixtures');

/** Two fixture sessions in different harnesses, used by most tests. */
export const KIRO = 'kiro-v3:2a05a1d7';
export const KIRO_CLI = 'kiro-cli-v2:3089cdb1';
/** The hand-written hostile session below. */
export const HOSTILE = 'claude-code:e2e0bad1';

/**
 * A Claude Code session whose title, prompt, reply, and tool call all carry markup that would
 * run, load, or navigate if any of it reached the page unescaped.
 */
export const HOSTILE_PROMPT =
  'Render this: <script>window.__pwned = 1</script> and <img src=x onerror="window.__pwned = 2"> ' +
  'and [a link](javascript:window.__pwned=3) and ![pic](https://example.invalid/x.png)';
export const HOSTILE_TITLE = '<img src=x onerror="window.__pwned=4">Hostile <b>title</b>';
const HOSTILE_REPLY =
  'Done. <iframe src="https://example.invalid/"></iframe>\n\n' +
  '<style>body{background:url(https://example.invalid/bg.png)}</style>\n\n' +
  'See [the docs](https://example.invalid/docs).';

/** A question, its options, and a typed answer, each carrying markup. */
export const HOSTILE_QUESTION = 'Pick <b>one</b><script>window.__pwned = 5</script>';
export const HOSTILE_ANSWER = '<img src=x onerror="window.__pwned=6"> my own words';
const HOSTILE_QUESTIONS = [
  {
    question: HOSTILE_QUESTION,
    header: '<i>Head</i>',
    multiSelect: false,
    options: [
      {
        label: '<b>Label</b>',
        description: '<iframe src="https://example.invalid/q"></iframe>',
        preview: '<style>body{background:red}</style>',
      },
      { label: 'Plain', description: 'A plain option.' },
    ],
  },
];

function hostileTranscript(): { id: string; body: string } {
  const id = 'e2e0bad1-0000-4000-8000-000000000001';
  const at = (s: number) => `2026-11-20T09:00:0${s}.000Z`;
  const common = { isSidechain: false, cwd: '/tmp/hostile', sessionId: id };
  const records = [
    { type: 'ai-title', aiTitle: HOSTILE_TITLE, sessionId: id },
    {
      type: 'user',
      uuid: 'u1',
      parentUuid: null,
      timestamp: at(0),
      ...common,
      message: { role: 'user', content: HOSTILE_PROMPT },
    },
    {
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'u1',
      timestamp: at(1),
      ...common,
      message: {
        id: 'm1',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [
          { type: 'tool_use', id: 'T1', name: 'Bash', input: { command: 'echo "<b>bold</b>"' } },
        ],
      },
    },
    {
      type: 'user',
      uuid: 'r1',
      parentUuid: 'a1',
      timestamp: at(2),
      ...common,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'T1', content: '<b>bold</b>' }],
      },
    },
    {
      type: 'assistant',
      uuid: 'q1',
      parentUuid: 'r1',
      timestamp: at(3),
      ...common,
      message: {
        id: 'mq',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [
          {
            type: 'tool_use',
            id: 'Q1',
            name: 'AskUserQuestion',
            input: { questions: HOSTILE_QUESTIONS },
          },
        ],
      },
    },
    {
      type: 'user',
      uuid: 'qr1',
      parentUuid: 'q1',
      timestamp: at(4),
      ...common,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'Q1', content: 'Your questions have been answered.' },
        ],
      },
      toolUseResult: {
        questions: HOSTILE_QUESTIONS,
        answers: { [HOSTILE_QUESTION]: HOSTILE_ANSWER },
      },
    },
    {
      type: 'assistant',
      uuid: 'a2',
      parentUuid: 'qr1',
      timestamp: at(5),
      ...common,
      message: {
        id: 'm2',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [{ type: 'text', text: HOSTILE_REPLY }],
      },
    },
  ];
  return { id, body: records.map((r) => JSON.stringify(r)).join('\n') + '\n' };
}

export interface Session {
  ref: string;
  file: string;
  file_url: string;
  title: string;
}

export interface Exported {
  bundle: string;
  review_url: string;
  sessions: Session[];
}

export interface Review {
  done: boolean;
  review_url: string;
  included: { ref: string }[];
  excluded: { ref: string }[];
}

export interface Harness {
  /** The temp folder holding everything below. */
  root: string;
  /** The config file the server was started with. */
  configPath: string;
  /** `[export] dir`: where delivered bundles land. */
  outbox: string;
  /** Where previews are written (`out_dir`). */
  previews: string;
  /** Env for spawned binaries: throwaway XDG dirs, no inherited config. */
  env: Record<string, string>;
  /** Calls a tool and returns its structured content; fails the test on a tool error. */
  call<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T>;
  /** Calls a tool and returns the raw result, errors included. */
  raw(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  /** export_sessions into `previews`. */
  exportRefs(refs: string[], label?: string): Promise<Exported>;
  review(bundle: string): Promise<Review>;
}

function makeStores(): Omit<Harness, 'call' | 'raw' | 'exportRefs' | 'review'> {
  const root = mkdtempSync(join(tmpdir(), 'ace-e2e-'));
  const stores = join(root, 'stores');
  cpSync(join(FIXTURES, 'claude-code', 'index'), join(stores, 'claude'), { recursive: true });
  cpSync(join(FIXTURES, 'kiro-v3'), join(stores, 'kiro'), { recursive: true });
  cpSync(join(FIXTURES, 'kiro-cli-v2'), join(stores, 'kiro-cli'), { recursive: true });
  const hostile = hostileTranscript();
  mkdirSync(join(stores, 'claude', '-tmp-hostile'), { recursive: true });
  writeFileSync(join(stores, 'claude', '-tmp-hostile', `${hostile.id}.jsonl`), hostile.body);

  const outbox = join(root, 'outbox');
  const previews = join(root, 'previews');
  mkdirSync(previews);
  const q = (s: string) => JSON.stringify(s); // a TOML basic string, for these plain paths
  const configPath = join(root, 'config.toml');
  writeFileSync(
    configPath,
    [
      'auto_discover = false',
      '[[store]]',
      'name = "claude-code"',
      'format = "claude-code"',
      `root = ${q(join(stores, 'claude'))}`,
      '[[store]]',
      'name = "kiro-v3"',
      'format = "kiro-v3"',
      `root = ${q(join(stores, 'kiro'))}`,
      '[[store]]',
      'name = "kiro-cli-v2"',
      'format = "kiro-cli-v2"',
      `root = ${q(join(stores, 'kiro-cli'))}`,
      '[export]',
      `dir = ${q(outbox)}`,
      '',
    ].join('\n'),
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'CHAT_EXPORT_CONFIG') env[k] = v;
  }
  env.XDG_CONFIG_HOME = join(root, 'xdg-config');
  env.XDG_CACHE_HOME = join(root, 'xdg-cache');
  return { root, configPath, outbox, previews, env };
}

async function startHarness(): Promise<{ harness: Harness; stop: () => Promise<void> }> {
  const h = makeStores();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '--config', h.configPath],
    env: h.env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'e2e-harness', version: '1.0' });
  await client.connect(transport);

  const raw = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await raw(name, args);
    const text = (r.content[0] as { text?: string } | undefined)?.text ?? '';
    expect(r.isError, `${name} failed: ${text}`).toBeFalsy();
    return r.structuredContent as T;
  };
  const harness: Harness = {
    ...h,
    raw,
    call,
    exportRefs: (refs, label = 'E2E') =>
      call<Exported>('export_sessions', { refs, label, out_dir: h.previews }),
    review: (bundle) => call<Review>('get_review', { bundle_path: bundle }),
  };
  return {
    harness,
    stop: async () => {
      await client.close();
      rmSync(h.root, { recursive: true, force: true });
    },
  };
}

/** Spawns the CLI (`node dist/bin.js ...args`) and resolves with its first JSON line on stdout. */
export async function spawnCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ child: ChildProcess; first: Record<string, unknown> }> {
  const child = spawn(process.execPath, [BIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stderr?.on('data', (c: Buffer) => (err += c.toString()));
  const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
    child.stdout?.on('data', (c: Buffer) => {
      out += c.toString();
      try {
        resolve(JSON.parse(out) as Record<string, unknown>);
      } catch {
        // not a whole document yet
      }
    });
    child.once('exit', (code) => reject(new Error(`cli exited ${code}: ${err}`)));
  });
  return { child, first };
}

/** Records every request a page makes, so tests can assert nothing left the review origin. */
export function recordRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  return urls;
}

/** The session row on the review page whose ref cell shows `ref`. */
export function row(page: Page, ref: string) {
  return page.locator('tbody tr').filter({ has: page.locator('code', { hasText: ref }) });
}

/** The keep/drop toggle in a session row. */
export function toggle(page: Page, ref: string) {
  return row(page, ref).locator('button.check');
}

export const test = base.extend<{ harness: Harness }>({
  // Playwright reads a fixture's dependencies from this pattern, so it must be written out.
  // eslint-disable-next-line no-empty-pattern
  harness: async ({}, use) => {
    const { harness, stop } = await startHarness();
    await use(harness);
    await stop();
  },
});

export { expect };
