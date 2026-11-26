// Markdown safety, the document checker, and tool summaries.
import { describe, expect, it } from 'vitest';
import { problems } from '../src/core/render/check.js';
import { escape, render } from '../src/core/render/markdown.js';
import { oneLine } from '../src/core/render/tool-summary.js';
import { toolUse } from './support/core.js';

describe('markdown', () => {
  it('renders GFM tables, strikethrough and fenced code', () => {
    const html = render(
      '# Title\n\nSome *em*, **strong**, ~~gone~~, and `code`.\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n```swift\nlet x = 1 < 2\n```\n',
    );
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain(
      '<em>em</em>, <strong>strong</strong>, <s>gone</s>, and <code>code</code>',
    );
    expect(html).toContain('<th style="text-align:left">a</th>');
    expect(html).toContain('<pre><code class="language-swift">let x = 1 &lt; 2\n</code></pre>');
  });

  it('shows raw HTML as text', () => {
    const html = render(
      '<script>alert(1)</script>\n\nInline <img src=x onerror=alert(1)> and <b>bold</b>.',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('allow-lists link schemes', () => {
    const html = render(
      '[ok](https://example.com/?a=1) [bad](javascript:alert(1)) [file](/etc/passwd) <https://auto.example>',
    );
    expect(html).toContain('<a href="https://example.com/?a=1" rel="noopener noreferrer">ok</a>');
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('href="/etc/passwd"');
    expect(html).toContain('<a href="https://auto.example" rel="noopener noreferrer">');
  });

  it('never loads images', () => {
    const html = render('![chart](https://example.com/chart.png) ![local](file:///tmp/x.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain(
      '<a href="https://example.com/chart.png" rel="noopener noreferrer">[image: chart]</a>',
    );
    expect(html).not.toContain('href="file:');
  });

  it('escapes raw HTML in table cells and code-fence languages', () => {
    const html = render('| x |\n|---|\n| <iframe src=evil> |\n\n```"><script>\nbody\n```\n');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<script');
    expect(html).toContain('<code class="language-script">');
  });

  it('escapes quotes for attribute values', () => {
    expect(escape(`<a href="x" title='y'>&`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;',
    );
  });
});

describe('problems', () => {
  const ok =
    '<!DOCTYPE html>\n<html><head><meta http-equiv="Content-Security-Policy" content="x">' +
    '<style>a > b { color: red; }</style></head><body><p>a<br>b<hr /></p>' +
    '<img src="data:image/png;base64,AA"><a href="#x">x</a></body></html>';

  it('accepts a safe, balanced document', () => {
    expect(problems(ok)).toEqual([]);
  });

  it('names each broken rule', () => {
    expect(problems('<html><script></script></html>')).toEqual(['has <script>', 'missing CSP']);
    expect(problems(ok.replace('color: red', 'background: url(x)'))).toEqual([
      'CSS loads something',
    ]);
    expect(problems(ok.replace('data:image/png;base64,AA', 'https://x'))).toEqual([
      'non-data image source',
    ]);
    expect(problems(ok.replace('#x', 'javascript:x'))).toEqual(['unsafe href']);
    expect(problems(ok.replace('<head>', '<head><link rel="x"></link>'))).toEqual(['has <link>']);
  });

  it('finds unbalanced tags', () => {
    expect(problems(ok.replace('</p>', '</div></p>'))).toEqual(['unexpected </div>']);
    expect(problems(ok.replace('</body>', '<div><span></body>'))).toEqual([
      'unexpected </body>',
      'unexpected </html>',
      "unclosed ['body', 'div', 'span']",
    ]);
  });
});

describe('tool summaries', () => {
  const s = (name: string, data: unknown): string | undefined => oneLine(toolUse('t', name, data));

  it('picks the field that says what the call did', () => {
    expect(s('Bash', { command: 'git status\n  --short' })).toBe('git status --short');
    expect(s('Read', { file_path: '/a/b.swift' })).toBe('/a/b.swift');
    expect(s('Grep', { pattern: 'TODO', path: 'Sources' })).toBe('TODO in Sources');
    expect(s('Agent', { subagent_type: 'Explore', description: 'Find it' })).toBe(
      'Explore: Find it',
    );
    expect(s('TodoWrite', { todos: [null, null] })).toBe('2 items');
    expect(s('mcp__x__y', { query: 'q' })).toBe('q');
    expect(s('Unknown', { count: 3 })).toBeUndefined();
    expect(oneLine({ ...toolUse('t', 'mystery', {}), title: 'Run Command' })).toBe('Run Command');
  });

  it('summarizes multi-file Kiro writes', () => {
    expect(s('fs_write', { operations: [{ path: 'a' }, { path: 'b' }, { path: 'c' }] })).toBe(
      'a (+2 more)',
    );
  });
});
