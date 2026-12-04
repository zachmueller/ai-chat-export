// The review page for a preview bundle (docs/usage.md "The review page"). Plain HTML with no
// JavaScript: each keep/drop toggle and the Done button is a one-field form that POSTs back to
// the review server. Every value from the manifest is escaped, since titles come from
// transcripts.
import type { Manifest } from '../export.js';
import { refOf } from '../model.js';
import { formatBytes, formatName } from './html.js';
import { escape } from './markdown.js';
import type { ReviewSummary } from '../review.js';
import { VERSION } from '../version.js';

/** The review page's own policy: no scripts or loads, forms back to the review server only. */
export const REVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const STYLE = `
:root { --bg:#fff; --bg2:#f6f8fa; --text:#1f2328; --muted:#656d76; --border:#d0d7de; --accent:#0969da; --ok:#1a7f37; --warn:#9a6700; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --bg2:#161b22; --text:#e6edf3; --muted:#8b949e; --border:#30363d; --accent:#58a6ff; --ok:#3fb950; --warn:#d29922; } }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--text); background: var(--bg); }
main { max-width: 1100px; margin: 0 auto; padding: 32px 24px; }
h1 { font-size: 1.5em; margin: 0 0 4px; }
.sub, .note, footer { color: var(--muted); font-size: 0.88em; }
.note { margin: 12px 0; }
.banner { margin: 16px 0; padding: 12px 16px; border: 1px solid var(--ok); border-radius: 8px; }
.empty { border-color: var(--warn); }
table { width: 100%; border-collapse: collapse; margin: 16px 0; }
th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
tr.dropped td { opacity: 0.5; }
tr.dropped td.keep { opacity: 1; }
.title a { font-weight: 600; overflow-wrap: anywhere; }
code { font: 0.85em ui-monospace, SFMono-Regular, Menlo, monospace; }
form { margin: 0; }
button { font: inherit; cursor: pointer; border: 1px solid var(--border); border-radius: 6px; background: var(--bg2); color: var(--text); padding: 4px 10px; }
button.check { font-size: 1.2em; line-height: 1; padding: 4px 8px; }
button.done { background: var(--ok); border-color: var(--ok); color: #fff; padding: 8px 16px; }
a { color: var(--accent); }
footer { margin-top: 24px; }
`;

function page(title: string, body: string): string {
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${REVIEW_CSP}">\n` +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta name="referrer" content="same-origin">\n' +
    `<title>${escape(title)}</title>\n<style>${STYLE}</style>\n</head>\n<body>\n<main>\n` +
    `${body}\n<footer>ai-chat-export ${escape(VERSION)} · served from this machine only</footer>\n` +
    '</main>\n</body>\n</html>\n'
  );
}

function when(value: string | null): string {
  return value ? `${value.slice(0, 10)} ${value.slice(11, 16)} UTC` : '';
}

function bundleTitle(m: Manifest): string {
  if (m.change) return m.change.label ?? m.change.branch ?? 'Change bundle';
  return m.adhoc?.label ?? 'Sessions';
}

/**
 * The review page. `base` is the absolute URL of the bundle's page, ending in `/`
 * (`http://127.0.0.1:<port>/b/<name>/`); links and forms are built from it.
 */
export function renderReviewPage(manifest: Manifest, review: ReviewSummary, base: string): string {
  const dropped = new Set(review.excluded.map((e) => e.file));
  const total = manifest.sessions.length;
  const kept = total - dropped.size;
  const head: string[] = [`<h1>Review: ${escape(bundleTitle(manifest))}</h1>`];
  const sub: string[] = [];
  if (manifest.change) {
    sub.push(
      `Branch <code>${escape(manifest.change.branch ?? '(detached)')}</code> against <code>${escape(manifest.change.base)}</code>, ${manifest.change.commits.length} commit(s)`,
    );
  } else if (manifest.adhoc?.description) {
    sub.push(escape(manifest.adhoc.description));
  }
  sub.push(`${kept} of ${total} session(s) will be delivered`);
  head.push(`<p class="sub">${sub.join(' · ')}</p>`);
  head.push(
    '<p class="note">Open each session to read it in full, and uncheck any that shouldn\'t be ' +
      'exported. Each change is saved as you make it. Redaction covers credentials only, and ' +
      "images can't be scrubbed, so check sessions with images closely. When you've finished, " +
      'press Done: nothing is delivered until you do.</p>',
  );
  if (kept === 0) {
    head.push(
      '<p class="banner empty">Every session is unchecked, so there is nothing to deliver. Check at least one, or tell your assistant to discard this export.</p>',
    );
  } else if (review.done) {
    head.push(
      `<p class="banner">Selection saved: ${kept} of ${total} kept. You can close this tab and tell your assistant you're done.</p>`,
    );
  }

  const rows = manifest.sessions.map((s) => {
    const off = dropped.has(s.file);
    const redactions = Object.entries(s.redactions).filter(([, n]) => n > 0);
    const redactionText = redactions.length
      ? redactions.map(([k, n]) => `${escape(k)} ${n}`).join(', ')
      : 'none';
    const ref = refOf({ store: s.store, sessionId: s.session_id });
    return (
      `<tr class="${off ? 'dropped' : 'kept'}">` +
      `<td class="keep"><form method="post" action="${escape(base)}toggle">` +
      `<input type="hidden" name="file" value="${escape(s.file)}">` +
      `<input type="hidden" name="include" value="${off ? '1' : '0'}">` +
      `<button class="check" type="submit" aria-pressed="${off ? 'false' : 'true'}" title="${off ? 'Check to include' : 'Uncheck to leave out'}">${off ? '☐' : '☑'}</button>` +
      '</form></td>' +
      `<td class="title"><a href="${escape(base + s.file)}" target="_blank" rel="noopener noreferrer">${escape(s.title || '(untitled)')}</a><br><code>${escape(ref)}</code></td>` +
      `<td>${escape(formatName(s.format))}</td>` +
      `<td>${escape(when(s.started_at))}</td>` +
      `<td class="num">${s.size_bytes !== undefined ? formatBytes(s.size_bytes) : ''}</td>` +
      `<td class="num">${s.user_turns}</td>` +
      `<td class="num">${s.images}</td>` +
      `<td>${redactionText}</td>` +
      '</tr>'
    );
  });

  const table =
    '<table>\n<thead><tr><th>Keep</th><th>Session</th><th>Harness</th><th>Started</th>' +
    '<th>Size</th><th>Prompts</th><th>Images</th><th>Redactions</th></tr></thead>\n<tbody>\n' +
    `${rows.join('\n')}\n</tbody>\n</table>`;
  const done =
    `<form method="post" action="${escape(base)}done">` +
    `<button class="done" type="submit"${kept === 0 ? ' disabled' : ''}>Done: keep ${kept} of ${total}</button></form>`;
  return page(`Review: ${bundleTitle(manifest)}`, `${head.join('\n')}\n${table}\n${done}`);
}

export interface ReviewIndexEntry {
  url: string;
  title: string;
  kept: number;
  total: number;
  done: boolean;
}

/** The list of bundles this server is reviewing. */
export function renderReviewIndex(entries: readonly ReviewIndexEntry[]): string {
  const items = entries.length
    ? `<ul>\n${entries
        .map(
          (e) =>
            `<li><a href="${escape(e.url)}">${escape(e.title)}</a> · ${e.kept} of ${e.total} kept${e.done ? ' · done' : ''}</li>`,
        )
        .join('\n')}\n</ul>`
    : '<p class="note">No exports to review yet.</p>';
  return page('ai-chat-export review', `<h1>Exports to review</h1>\n${items}`);
}
