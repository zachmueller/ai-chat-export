// Checks the HTML safety guarantees on a rendered document.
//
// No scripts or external loads, the CSP, only `data:` images, safe links, and balanced tags.
// Because every piece of transcript text is escaped, an unbalanced tag would mean an escape was
// missed. Problems name tags and rules only, never document text, since this runs on real
// transcripts in the smoke test.

const VOID = new Set(['meta', 'br', 'img', 'hr', 'input']);
const RAW_TEXT = new Set(['script', 'style']);
const SRC = /\ssrc="([^"]*)"/g;
const HREF = /\shref="([^"]*)"/g;
const SAFE_HREF = ['#', 'http://', 'https://', 'mailto:'];

// Comments, declarations, end tags, and start tags (attribute values may be quoted). Anything
// else, a lone `<` included, is text, as in an HTML parser.
const TAG =
  /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][^\s/>]*)\s*>|<([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** Unbalanced tags, as `unexpected </tag>` errors and the stack left open at the end. */
function balance(html: string): { errors: string[]; stack: string[] } {
  const stack: string[] = [];
  const errors: string[] = [];
  const lowered = html.toLowerCase();
  TAG.lastIndex = 0;
  for (let m = TAG.exec(html); m !== null; m = TAG.exec(html)) {
    const [, end, start, , selfClosing] = m;
    if (end !== undefined) {
      const tag = end.toLowerCase();
      if (stack.at(-1) !== tag) errors.push(`unexpected </${tag}>`);
      else stack.pop();
    } else if (start !== undefined) {
      const tag = start.toLowerCase();
      if (selfClosing) continue; // <hr />: self-contained, nothing to balance
      if (!VOID.has(tag)) stack.push(tag);
      if (RAW_TEXT.has(tag)) {
        // Style and script content is raw text up to the closing tag.
        const close = lowered.indexOf(`</${tag}`, TAG.lastIndex);
        TAG.lastIndex = close < 0 ? html.length : close;
      }
    }
  }
  return { errors, stack };
}

const pyList = (items: string[]): string => `[${items.map((i) => `'${i}'`).join(', ')}]`;

export function problems(html: string): string[] {
  const out: string[] = [];
  const lowered = html.toLowerCase();
  if (lowered.includes('<script')) out.push('has <script>');
  if (lowered.includes('<link')) out.push('has <link>');
  const open = html.indexOf('<style>');
  const style = open < 0 ? '' : (html.slice(open + 7).split('</style>', 1)[0] ?? '');
  if (style.includes('url(') || style.includes('@import')) out.push('CSS loads something');
  if (!html.includes('Content-Security-Policy')) out.push('missing CSP');
  if ([...html.matchAll(SRC)].some((m) => !(m[1] ?? '').startsWith('data:image/'))) {
    out.push('non-data image source');
  }
  if ([...html.matchAll(HREF)].some((m) => !SAFE_HREF.some((p) => (m[1] ?? '').startsWith(p)))) {
    out.push('unsafe href');
  }
  const { errors, stack } = balance(html);
  out.push(...errors.slice(0, 3));
  if (stack.length > 0) out.push(`unclosed ${pyList(stack.slice(-3))}`);
  return out;
}
