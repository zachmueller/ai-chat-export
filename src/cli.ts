import { parseArgs } from 'node:util';
import { availableSourcesFor, loadConfig, storeStatus, type Config } from './core/config.js';
import {
  BUILT_IN_RULES,
  ExportError,
  exportSessions,
  findSession,
  HtmlRenderer,
  htmlProblems,
  iterToolUses,
  scrub,
  SessionNotFound,
  VERSION,
  type RenderOptions,
  type TranscriptSource,
} from './core/index.js';

/** Where the CLI writes. Tests pass their own; `bin.ts` passes the process streams. */
export interface CliIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIO: CliIO = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** Commands from docs/ROADMAP.md that aren't built yet, with the phase that builds them. */
const PLANNED: Record<string, number> = {
  find: 4,
  outline: 4,
  deliver: 5,
  mcp: 5,
};

const USAGE = `Usage: ai-chat-export <command> [options]

Commands:
  export REF [REF ...]   scrub and render sessions into a new preview bundle
      --out DIR            parent directory for the bundle (default: a new temp directory)
      --label TEXT         bundle label (also names the bundle directory)
      --description TEXT   one-line description, kept in the manifest
      --meta KEY=VALUE     copied into the manifest's extensions (repeatable)
      --no-thinking --no-subagents --no-truncate
  stores                 the resolved stores, where each came from, and config warnings
  smoke                  parse and render every local session; counts only
  version                print the version as JSON
  help                   show this help

Every command except version and help takes --config PATH (default: $CHAT_EXPORT_CONFIG, then
~/.config/ai-chat-export/config.toml; the file is optional).

A REF is <store>:<id prefix>, e.g. claude-code:0e75e567, or a bare id prefix.
Planned (see docs/ROADMAP.md): ${Object.keys(PLANNED).join(', ')}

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
    if (e instanceof ExportError) {
      error(io, 'export_failed', e.message);
      return 1;
    }
    throw e;
  }
  const phase = PLANNED[command];
  if (phase !== undefined) {
    error(io, 'not_implemented', `'${command}' arrives in Phase ${phase} (see docs/ROADMAP.md).`);
    return 1;
  }
  error(io, 'unknown_command', `Unknown command '${command}'. Run 'ai-chat-export help'.`);
  return 2;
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
    options: { config: { type: 'string' } },
  });
  if (positionals.length > 0)
    throw new UsageError(`unexpected arguments: ${positionals.join(' ')}`);
  return { config: loadConfig(values.config !== undefined ? { path: values.config } : {}) };
}

function storesReport(config: Config) {
  return {
    config: {
      file: config.file ?? null,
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
    export: { dir: config.export.dir ?? null },
    scrub_patterns: config.scrub.patterns.map((p) => p.name),
  };
}

function exportCommand(args: string[], io: CliIO): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      out: { type: 'string' },
      label: { type: 'string' },
      description: { type: 'string' },
      meta: { type: 'string', multiple: true },
      'no-thinking': { type: 'boolean' },
      'no-subagents': { type: 'boolean' },
      'no-truncate': { type: 'boolean' },
    },
  });
  if (positionals.length === 0) throw new UsageError('export needs at least one session REF');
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
  const config = loadConfig(values.config !== undefined ? { path: values.config } : {});
  const sources = availableSourcesFor(config);
  const selections = positionals.map((ref) => findSession(ref, sources));
  const renderer = new HtmlRenderer(options);
  const rules = [...BUILT_IN_RULES, ...config.scrub.patterns];
  const preview = exportSessions(
    {
      selections,
      ...(values.out !== undefined ? { outDir: values.out } : {}),
      ...(config.export.dir !== undefined ? { exportDir: config.export.dir } : {}),
      ...(values.label !== undefined ? { label: values.label } : {}),
      ...(values.description !== undefined ? { description: values.description } : {}),
      metadata,
    },
    { scrub: (c) => scrub(c, rules), render: (c, change) => renderer.render(c, change) },
  );
  json(io, { ...preview, warnings: [...config.warnings, ...preview.warnings] });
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
