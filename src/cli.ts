import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { deliverReviewed, exportWithConfig } from './core/actions.js';
import {
  availableSourcesFor,
  loadConfig,
  sourcesFor,
  storeStatus,
  type Config,
} from './core/config.js';
import {
  DateError,
  ExportError,
  findSessions,
  GitError,
  HtmlRenderer,
  htmlProblems,
  iterToolUses,
  NotConfirmedError,
  SearchError,
  sessionOutline,
  SessionNotFound,
  VERSION,
  type FindRequest,
  type RenderOptions,
  type TranscriptSource,
} from './core/index.js';
import { serveStdio } from './mcp/stdio.js';
import { startReviewServer } from './review/server.js';

/** Where the CLI writes. Tests pass their own; `bin.ts` passes the process streams. */
export interface CliIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIO: CliIO = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

const USAGE = `Usage: ai-chat-export <command> [options]

Commands:
  find                   ranked candidate sessions, with the reasons for each
      --repo PATH          only sessions in this repo (and its worktrees)
      --change             rank by the current branch's change (needs --repo; default: this dir)
        --base REF --pad 48h --untracked --no-uncommitted
      --query TEXT         every term must appear; "quoted phrases" match as a unit
      --scope user|all     search user text (default) or everything
      --since D --until D  ISO date or date-time, 48h/7d, now, today, yesterday
      --store NAME         only this store (repeatable)
      --limit N            rows to return (default 15, at most 50)
      --session-id ID      flag this session as the current one
  outline REF            a session's prompts, files written and commits
      --repo PATH          show files relative to this repo
  export REF [REF ...]   scrub and render sessions into a new preview bundle
      --out DIR            parent directory for the bundle (default: a new temp directory)
      --label TEXT         bundle label (also names the bundle directory)
      --description TEXT   one-line description, kept in the manifest
      --meta KEY=VALUE     copied into the manifest's extensions (repeatable)
      --no-thinking --no-subagents --no-truncate
      --change --repo PATH [--base REF]   record the change and each session's signals
  review BUNDLE_DIR      serve the bundle's review page on 127.0.0.1 until interrupted;
                         prints {"url"} first. Unchecked sessions are left out on delivery.
      --port N             port to listen on (default: any free port)
  deliver BUNDLE_DIR     verify a reviewed preview and move the kept sessions into [export] dir
                         (default ~/.ai-chat-export/delivered); refused until Done is pressed on
                         the review page
  mcp                    run the MCP server on stdio (CHAT_EXPORT_LOG_CLIENT=1 logs the client
                         name and version to stderr; CHAT_EXPORT_LOG_CLIENT=/path appends them to
                         that file)
  stores                 the resolved stores, where each came from, and config warnings
  smoke                  parse and render every local session; counts only
  version                print the version as JSON
  help                   show this help

Every command except version, help, and review takes --config PATH, or --project DIR to use that
project's own config at ~/.config/ai-chat-export/projects/<project key>/config.toml (the key is
the absolute path with / replaced by -). Otherwise: $CHAT_EXPORT_CONFIG, then
~/.config/ai-chat-export/config.toml. The file is optional.

A REF is <store>:<id prefix>, e.g. claude-code:0e75e567, or a bare id prefix.

Every command prints JSON to stdout. Errors are JSON too, with a non-zero exit code
(1 for a failure, 2 for a usage error).
`;

function json(io: CliIO, value: unknown): void {
  io.out(`${JSON.stringify(value, null, 2)}\n`);
}

function error(io: CliIO, code: string, message: string): void {
  json(io, { error: { code, message } });
}

class UsageError extends Error {}

/** Runs one CLI invocation and returns the exit code. Never calls `process.exit`. */
export async function run(argv: readonly string[], io: CliIO = defaultIO): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    io.out(USAGE);
    return command === undefined ? 2 : 0;
  }
  try {
    switch (command) {
      case 'version':
      case '--version':
      case '-v':
        if (rest.length > 0) {
          throw new UsageError(`version takes no arguments, got: ${rest.join(' ')}`);
        }
        json(io, { name: 'ai-chat-export', version: VERSION });
        return 0;
      case 'export':
        return exportCommand(rest, io);
      case 'find':
        return findCommand(rest, io);
      case 'deliver': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: { config: { type: 'string' }, project: { type: 'string' } },
        });
        if (positionals.length !== 1) throw new UsageError('deliver takes exactly one BUNDLE_DIR');
        const config = loadFrom(values);
        json(io, deliverReviewed(resolve(positionals[0] as string), config.export.dir));
        return 0;
      }
      case 'review':
        return await reviewCommand(rest, io);
      case 'mcp': {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: { config: { type: 'string' }, project: { type: 'string' } },
        });
        if (positionals.length > 0) throw new UsageError('mcp takes no arguments besides --config');
        // CHAT_EXPORT_LOG_CLIENT=1 logs the client's name to stderr; a path appends it to that
        // file instead, since where a harness puts a server's stderr varies.
        const target = process.env.CHAT_EXPORT_LOG_CLIENT;
        const toFile = target !== undefined && target !== '1' && target !== '';
        await serveStdio({
          config: loadFrom(values),
          logClient: target === '1' || toFile,
          log: (line) => {
            if (toFile) appendFileSync(resolve(target), `${new Date().toISOString()} ${line}\n`);
            else process.stderr.write(`${line}\n`);
          },
        });
        return 0;
      }
      case 'outline':
        return outlineCommand(rest, io);
      case 'stores': {
        const { config } = parseCommon(rest);
        json(io, storesReport(config));
        return 0;
      }
      case 'smoke': {
        const { config } = parseCommon(rest);
        json(io, { ...smoke(availableSourcesFor(config)), warnings: config.warnings });
        return 0;
      }
    }
  } catch (e) {
    if (e instanceof UsageError || isParseArgsError(e)) {
      error(io, 'usage', (e as Error).message);
      return 2;
    }
    if (e instanceof SessionNotFound) {
      error(io, 'session_not_found', e.message);
      return 1;
    }
    if (e instanceof NotConfirmedError) {
      error(
        io,
        'not_confirmed',
        `${e.message}. Run 'ai-chat-export review BUNDLE_DIR', open the link, and press Done`,
      );
      return 1;
    }
    if (e instanceof ExportError) {
      error(io, 'export_failed', e.message);
      return 1;
    }
    if (e instanceof SearchError || e instanceof DateError) {
      error(io, 'invalid_request', e.message);
      return 2;
    }
    if (e instanceof GitError) {
      error(io, 'git_failed', e.message);
      return 1;
    }
    throw e;
  }
  error(io, 'unknown_command', `Unknown command '${command}'. Run 'ai-chat-export help'.`);
  return 2;
}

/** Serves one bundle's review page in the foreground until SIGINT or SIGTERM. */
async function reviewCommand(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: { port: { type: 'string' } },
  });
  if (positionals.length !== 1) throw new UsageError('review takes exactly one BUNDLE_DIR');
  const port = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new UsageError('--port must be a port number');
  const server = await startReviewServer({ port, log: (line) => io.err(`${line}\n`) });
  try {
    const url = server.register(resolve(positionals[0] as string));
    json(io, { url, bundle: resolve(positionals[0] as string) });
  } catch (e) {
    await server.close();
    throw e;
  }
  await new Promise<void>((done) => {
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
  await server.close();
  return 0;
}

function isParseArgsError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS_');
}

/** Parses a command that takes only `--config`, and loads the config. */
function parseCommon(args: string[]): { config: Config } {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: { config: { type: 'string' }, project: { type: 'string' } },
  });
  if (positionals.length > 0)
    throw new UsageError(`unexpected arguments: ${positionals.join(' ')}`);
  return { config: loadFrom(values) };
}

function storesReport(config: Config) {
  return {
    config: {
      file: config.file ?? null,
      path: config.path ?? null,
      auto_discover: config.autoDiscover,
      warnings: config.warnings,
    },
    stores: config.stores.map((spec) => {
      const status = storeStatus(spec);
      return {
        name: spec.name,
        format: spec.format,
        root: spec.root,
        origin: spec.origin,
        status,
        path_map: Object.fromEntries(spec.pathMap),
      };
    }),
    search: {
      default_base: config.search.defaultBase ?? null,
      window_days: config.search.windowDays,
      pad: config.search.pad,
      default_limit: config.search.defaultLimit,
    },
    export: { dir: config.export.dir, origin: config.export.origin },
    review: { port: config.review.port ?? null },
    scrub_patterns: config.scrub.patterns.map((p) => p.name),
  };
}

function loadFrom(values: { config?: string | undefined; project?: string | undefined }): Config {
  return loadConfig({
    ...(values.config !== undefined ? { path: values.config } : {}),
    ...(values.project !== undefined ? { project: resolve(values.project) } : {}),
  });
}

function findCommand(args: string[], io: CliIO): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      project: { type: 'string' },
      repo: { type: 'string' },
      change: { type: 'boolean' },
      base: { type: 'string' },
      pad: { type: 'string' },
      untracked: { type: 'boolean' },
      'no-uncommitted': { type: 'boolean' },
      query: { type: 'string' },
      scope: { type: 'string' },
      since: { type: 'string' },
      until: { type: 'string' },
      store: { type: 'string', multiple: true },
      limit: { type: 'string' },
      'session-id': { type: 'string' },
    },
  });
  if (positionals.length > 0)
    throw new UsageError(`unexpected arguments: ${positionals.join(' ')}`);
  const changeOnly = ['base', 'pad', 'untracked', 'no-uncommitted'] as const;
  if (!values.change && changeOnly.some((k) => values[k] !== undefined)) {
    throw new UsageError('--base, --pad, --untracked and --no-uncommitted need --change');
  }
  if (values.scope !== undefined && values.scope !== 'user' && values.scope !== 'all') {
    throw new UsageError('--scope must be user or all');
  }
  let limit: number | undefined;
  if (values.limit !== undefined) {
    limit = Number(values.limit);
    if (!Number.isInteger(limit)) throw new UsageError('--limit must be a whole number');
  }
  const repoPath = values.repo ?? (values.change ? process.cwd() : undefined);
  const request: FindRequest = {
    ...(repoPath !== undefined ? { repoPath: resolvePath(repoPath) } : {}),
    ...(values.change
      ? {
          change: {
            ...(values.base !== undefined ? { base: values.base } : {}),
            ...(values.pad !== undefined ? { pad: values.pad } : {}),
            includeUntracked: values.untracked === true,
            includeUncommitted: !values['no-uncommitted'],
          },
        }
      : {}),
    ...(values.query !== undefined ? { query: values.query } : {}),
    ...(values.scope !== undefined ? { scope: values.scope as 'user' | 'all' } : {}),
    ...(values.since !== undefined ? { since: values.since } : {}),
    ...(values.until !== undefined ? { until: values.until } : {}),
    ...(values.store !== undefined ? { stores: values.store } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(values['session-id'] !== undefined ? { sessionId: values['session-id'] } : {}),
  };
  json(io, findSessions(request, { config: loadFrom(values) }));
  return 0;
}

function outlineCommand(args: string[], io: CliIO): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: { config: { type: 'string' }, project: { type: 'string' }, repo: { type: 'string' } },
  });
  if (positionals.length !== 1) throw new UsageError('outline takes exactly one session REF');
  const config = loadFrom(values);
  json(
    io,
    sessionOutline(positionals[0] as string, {
      config,
      sources: sourcesFor(config).filter((s) => s.available()),
      ...(values.repo !== undefined ? { repoPath: resolvePath(values.repo) } : {}),
    }),
  );
  return 0;
}

function resolvePath(p: string): string {
  return resolve(p);
}

function exportCommand(args: string[], io: CliIO): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      project: { type: 'string' },
      out: { type: 'string' },
      label: { type: 'string' },
      description: { type: 'string' },
      meta: { type: 'string', multiple: true },
      'no-thinking': { type: 'boolean' },
      'no-subagents': { type: 'boolean' },
      'no-truncate': { type: 'boolean' },
      change: { type: 'boolean' },
      repo: { type: 'string' },
      base: { type: 'string' },
    },
  });
  if (positionals.length === 0) throw new UsageError('export needs at least one session REF');
  if (!values.change && (values.repo !== undefined || values.base !== undefined)) {
    throw new UsageError('--repo and --base need --change');
  }
  const metadata: Record<string, string> = {};
  for (const pair of values.meta ?? []) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new UsageError(`--meta takes KEY=VALUE, got '${pair}'`);
    metadata[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const options: Partial<RenderOptions> = {
    includeThinking: !values['no-thinking'],
    includeSubagents: !values['no-subagents'],
    truncateToolOutput: !values['no-truncate'],
  };
  const preview = exportWithConfig(
    {
      refs: positionals,
      ...(values.out !== undefined ? { outDir: values.out } : {}),
      ...(values.label !== undefined ? { label: values.label } : {}),
      ...(values.description !== undefined ? { description: values.description } : {}),
      metadata,
      options,
      ...(values.change
        ? {
            change: {
              repoPath: resolvePath(values.repo ?? process.cwd()),
              ...(values.base !== undefined ? { base: values.base } : {}),
            },
          }
        : {}),
    },
    loadFrom(values),
  );
  json(io, preview);
  return 0;
}

/** Parses and renders every session in every store. Counts and timings only, never content. */
export function smoke(sources: readonly TranscriptSource[]) {
  const renderer = new HtmlRenderer();
  const report = sources.map((source) => {
    const started = performance.now();
    const sessions = source.listSessions();
    const failures: Record<string, number> = {};
    let calls = 0;
    let withoutResult = 0;
    let unsafe = 0;
    let slowest = 0;
    for (const summary of sessions) {
      const t = performance.now();
      try {
        const conversation = source.load(summary);
        if (htmlProblems(renderer.render(conversation)).length > 0) unsafe += 1;
        for (const use of iterToolUses(conversation)) {
          calls += 1;
          if (use.result === undefined) withoutResult += 1;
        }
      } catch (e) {
        const name = e instanceof Error ? e.name : typeof e;
        failures[name] = (failures[name] ?? 0) + 1;
        continue;
      }
      slowest = Math.max(slowest, performance.now() - t);
    }
    const unknown = (source as { unknownTypes?: Map<string, number> }).unknownTypes;
    return {
      store: source.store,
      format: source.format,
      sessions: sessions.length,
      failures,
      tool_calls: calls,
      without_result: withoutResult,
      unsafe_html: unsafe,
      unknown_types: unknown ? Object.fromEntries([...unknown].sort()) : {},
      seconds: round2((performance.now() - started) / 1000),
      slowest_session_seconds: round2(slowest / 1000),
    };
  });
  return { version: VERSION, stores: report };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
