import { VERSION } from './core/index.js';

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
  stores: 3,
  find: 4,
  outline: 4,
  export: 2,
  deliver: 5,
  smoke: 2,
  mcp: 5,
};

const USAGE = `Usage: ai-chat-export <command> [options]

Commands:
  version        print the version as JSON
  help           show this help

Planned (see docs/ROADMAP.md): ${Object.keys(PLANNED).join(', ')}

Every command prints JSON to stdout. Errors are JSON too, with a non-zero exit code.
`;

function json(io: CliIO, value: unknown): void {
  io.out(`${JSON.stringify(value, null, 2)}\n`);
}

function error(io: CliIO, code: string, message: string): void {
  json(io, { error: { code, message } });
}

/** Runs one CLI invocation and returns the exit code. Never calls `process.exit`. */
export async function run(argv: readonly string[], io: CliIO = defaultIO): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    io.out(USAGE);
    return command === undefined ? 2 : 0;
  }
  if (command === 'version' || command === '--version' || command === '-v') {
    if (rest.length > 0) {
      error(io, 'unexpected_arguments', `version takes no arguments, got: ${rest.join(' ')}`);
      return 2;
    }
    json(io, { name: 'ai-chat-export', version: VERSION });
    return 0;
  }
  const phase = PLANNED[command];
  if (phase !== undefined) {
    error(io, 'not_implemented', `'${command}' arrives in Phase ${phase} (see docs/ROADMAP.md).`);
    return 1;
  }
  error(io, 'unknown_command', `Unknown command '${command}'. Run 'ai-chat-export help'.`);
  return 2;
}
