// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// The core must stay usable as a plain library: no MCP SDK, no front-end code, no argument
// parsing, and no process control. Front ends (src/cli.ts, src/bin.ts, src/mcp/) sit on top.
const coreBoundary = {
  files: ['src/core/**/*.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [
          {
            name: 'node:util',
            importNames: ['parseArgs'],
            message: 'Argument parsing belongs in the CLI, not the core.',
          },
          {
            name: 'util',
            importNames: ['parseArgs'],
            message: 'Argument parsing belongs in the CLI, not the core.',
          },
        ],
        patterns: [
          {
            group: ['@modelcontextprotocol/*'],
            message: 'The core must not depend on the MCP SDK. Put MCP code in src/mcp/.',
          },
          {
            regex: '(^|/)(mcp)(/|$)|(^|/)(cli|bin)(\\.js)?$',
            message: 'The core must not import front-end code (src/cli.ts, src/bin.ts, src/mcp/).',
          },
        ],
      },
    ],
    'no-restricted-properties': [
      'error',
      { object: 'process', property: 'exit', message: 'Return errors; let the front end exit.' },
      { object: 'process', property: 'argv', message: 'Take arguments as parameters.' },
      {
        object: 'process',
        property: 'exitCode',
        message: 'Return errors; let the front end exit.',
      },
    ],
  },
};

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'coverage/', 'build/', '.build/', '.claude/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  coreBoundary,
  prettier,
);
