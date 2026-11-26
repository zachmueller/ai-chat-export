import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/core/index.js';
import * as root from '../src/index.js';

describe('version', () => {
  it('package.json matches the one VERSION constant', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(pkg.version).toBe(VERSION);
  });

  it('the package root re-exports the core', () => {
    expect(root.VERSION).toBe(VERSION);
  });
});
