// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// The core must stay usable as a plain library: no MCP SDK, no front-end code, no argument
// parsing, no networking, and no process control. Front ends (src/cli.ts, src/bin.ts, src/mcp/,
// src/review/) sit on top.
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
          ...['http', 'https', 'http2', 'net', 'dgram', 'tls'].flatMap((m) =>
            [m, `node:${m}`].map((name) => ({
              name,
              message:
                'The core makes no network connections. The review server is in src/review/.',
            })),
          ),
        ],
        patterns: [
          {
            group: ['@modelcontextprotocol/*'],
            message: 'The core must not depend on the MCP SDK. Put MCP code in src/mcp/.',
          },
          {
            regex: '(^|/)(mcp|review)(/|$)|(^|/)(cli|bin)(\\.js)?$',
            message:
              'The core must not import front-end code (src/cli.ts, src/bin.ts, src/mcp/, src/review/).',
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
  {
    ignores: [
      'dist/',
      'node_modules/',
      'coverage/',
      'test-results/',
      'playwright-report/',
      'build/',
      '.build/',
      '.claude/',
    ],
  },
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
