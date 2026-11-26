import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Proves the core boundary in eslint.config.js actually fires. The probes are linted as if they
// lived at the given path; no file is written.
const cwd = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd });

async function ruleIds(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? `fatal: ${m.message}`);
}

const core = 'src/core/probe.ts';

describe('core boundary', () => {
  it.each([
    ['the MCP SDK', `import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';`],
    ['MCP front-end code', `import { x } from '../mcp/server.js';`],
    ['the CLI', `import { run } from '../cli.js';`],
    ['the bin entry', `import '../bin.js';`],
    ['parseArgs', `import { parseArgs } from 'node:util';`],
    ['a re-export from the SDK', `export * from '@modelcontextprotocol/sdk/types.js';`],
  ])('blocks %s in the core', async (_label, code) => {
    expect(await ruleIds(core, `${code}\nexport {};\n`)).toContain('no-restricted-imports');
  });

  it.each([
    ['process.exit', 'process.exit(1);'],
    ['process.argv', 'export const a = process.argv;'],
    ['process.exitCode', 'process.exitCode = 1;'],
  ])('blocks %s in the core', async (_label, code) => {
    expect(await ruleIds(core, code)).toContain('no-restricted-properties');
  });

  it('allows ordinary core imports', async () => {
    const code = `import { inspect } from 'node:util';\nimport { VERSION } from './version.js';\nexport const v = inspect(VERSION);\n`;
    expect(await ruleIds(core, code)).toEqual([]);
  });

  it('allows the SDK outside the core', async () => {
    const code = `import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';\nexport const s = McpServer;\n`;
    expect(await ruleIds('src/mcp/server.ts', code)).toEqual([]);
  });
});
