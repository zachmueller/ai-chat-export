// Golden HTML for the Claude Code parse fixtures, plus the render options that need parsed
// fixtures. Regenerate with `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test` after an intended output
// change, and review the diff.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { problems } from '../src/core/render/check.js';
import { HtmlRenderer } from '../src/core/render/html.js';
import { TranscriptParser } from '../src/core/sources/claude-code.js';
import type { Conversation } from './support/core.js';
import { fixture } from './support/fixtures.js';

const PARSE = fixture('claude-code', 'parse');
const EXPECTED = fileURLToPath(new URL('./expected/', import.meta.url));
const RENDERER = new HtmlRenderer({}, 'UTC');
const UPDATE = process.env.CHAT_EXPORT_UPDATE_GOLDEN === '1';

function parse(name: string, sessionFolder = false): Conversation {
  const parser = new TranscriptParser(sessionFolder ? join(PARSE, name) : undefined);
  return parser.parseFile(join(PARSE, `${name}.jsonl`), name);
}

const GOLDEN: [string, boolean][] = [
  ['basic', false],
  ['regroup', false],
  ['tools', false],
  ['subagent', true],
  ['compaction', false],
  ['slash', false],
  ['queued', false],
  ['persisted', true],
  ['ide', false],
  ['ask', false],
];

describe('golden HTML', () => {
  it.each(GOLDEN)('%s matches test/expected/%s.html', (name, sessionFolder) => {
    const html = RENDERER.render(parse(name, sessionFolder));
    expect(problems(html)).toEqual([]);
    const file = join(EXPECTED, `${name}.html`);
    if (UPDATE) {
      mkdirSync(EXPECTED, { recursive: true });
      writeFileSync(file, html);
      return;
    }
    // Compare without printing the document on failure: report where it first differs.
    const expected = readFileSync(file, 'utf8');
    let at = 0;
    while (at < html.length && html[at] === expected[at]) at += 1;
    expect(at === html.length && at === expected.length ? 'same' : `differs at ${at}`).toBe('same');
  });
});

describe('options on parsed fixtures', () => {
  it('shows subagents by default and hides them when off', () => {
    const sub = parse('subagent', true);
    expect(RENDERER.render(sub)).toContain('Subagent: Explore — Find files · 3 turns');
    const off = new HtmlRenderer({ includeSubagents: false }, 'UTC');
    expect(off.render(sub)).not.toContain('Subagent:');
  });

  it('hides system notices by default and shows them when on', () => {
    const noise = parse('noise');
    expect(RENDERER.render(noise)).not.toContain('Overloaded');
    const on = new HtmlRenderer({ includeSystemNotices: true }, 'UTC');
    expect(on.render(noise)).toContain('Overloaded');
  });
});
