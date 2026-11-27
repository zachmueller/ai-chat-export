// Markdown to HTML with escaping enforced (docs/internals.md "Rendering").
//
// markdown-it, commonmark plus tables and strikethrough, with raw HTML off (it renders as visible
// escaped text), no linkify, links limited to http/https/mailto, images never loaded, and
// code-fence languages filtered to safe characters.

import MarkdownIt from 'markdown-it';

const SAFE_SCHEMES = ['http://', 'https://', 'mailto:'];

/** Escapes `& < > " '`, safe in text and in quoted attribute values. */
export function escape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function isSafeLink(url: string): boolean {
  const lowered = url.trim().toLowerCase();
  return SAFE_SCHEMES.some((scheme) => lowered.startsWith(scheme));
}

const md = new MarkdownIt('commonmark', {
  html: false,
  linkify: false,
  typographer: false,
  xhtmlOut: false,
});
md.enable(['table', 'strikethrough']);
md.validateLink = isSafeLink;

const escapeHtml = md.utils.escapeHtml;
type RenderRule = NonNullable<typeof md.renderer.rules.image>;

// Images never load: the alt text shows instead, linked when the URL is safe.
const image: RenderRule = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (token === undefined) return '';
  const alt = self.renderInlineAsText(token.children ?? [], options, env) || 'image';
  const label = `[image: ${escapeHtml(alt)}]`;
  const src = String(token.attrGet('src') ?? '');
  if (isSafeLink(src)) return `<a href="${escapeHtml(src)}" rel="noopener noreferrer">${label}</a>`;
  return label;
};

const linkOpen: RenderRule = (tokens, idx, options, _env, self) => {
  tokens[idx]?.attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, idx, options);
};

const LANG = /[^A-Za-z0-9+\-_#.]/g;

const fence: RenderRule = (tokens, idx) => {
  const token = tokens[idx];
  if (token === undefined) return '';
  const first = token.info.trim().split(/\s+/)[0] ?? '';
  const lang = first.replace(LANG, '');
  const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
  return `<pre><code${cls}>${escapeHtml(token.content)}</code></pre>\n`;
};

const codeBlock: RenderRule = (tokens, idx) =>
  `<pre><code>${escapeHtml(tokens[idx]?.content ?? '')}</code></pre>\n`;

md.renderer.rules.image = image;
md.renderer.rules.link_open = linkOpen;
md.renderer.rules.fence = fence;
md.renderer.rules.code_block = codeBlock;

export function render(markdown: string): string {
  return md.render(markdown);
}
