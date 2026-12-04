// Short text versions of tool results, for clients that show the model text content only. The
// full result is always in `structuredContent`.
import {
  formatBytes,
  type Delivery,
  type FindResult,
  type Outline,
  type Preview,
  type ReviewSummary,
} from '../core/index.js';

const cell = (s: string | null | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');

function warnings(list: readonly string[]): string {
  return list.length ? `\n\nWarnings:\n${list.map((w) => `- ${w}`).join('\n')}` : '';
}

export function findText(r: FindResult): string {
  const s = r.searched;
  const head: string[] = [];
  if (s.change) {
    head.push(
      `Change: ${s.change.branch ?? '(detached)'} against ${s.change.base} (${s.change.base_source}), ` +
        `${s.change.commits} commits, ${s.change.committed_files} committed and ` +
        `${s.change.uncommitted_files} uncommitted files${s.change.note ? `. ${s.change.note}` : ''}`,
    );
  }
  head.push(`Window: ${s.window.from} to ${s.window.to} (${s.window.derived_from})`);
  head.push(
    `Stores: ${s.stores.map((st) => `${st.name} (${st.status}, ${st.sessions} sessions)`).join(', ')}`,
  );
  head.push(`Showing ${r.returned} of ${r.total}.`);
  if (r.candidates.length === 0)
    return `${head.join('\n')}\n\nNo sessions matched.${warnings(r.warnings)}`;
  const rows = r.candidates.map(
    (c, i) =>
      `| ${i + 1} | ${c.ref}${c.likely_current ? ' (likely this session)' : ''} | ${c.tier ?? ''} | ` +
      `${cell(c.title)} | ${c.started_at ?? ''} | ${c.user_turns ?? ''} | ${cell(c.reasons.join('; '))} |`,
  );
  return (
    `${head.join('\n')}\n\n| # | ref | tier | title | started | prompts | reasons |\n|---|---|---|---|---|---|---|\n` +
    `${rows.join('\n')}${warnings(r.warnings)}`
  );
}

export function outlineText(o: Outline): string {
  const lines = [
    `${o.ref}: ${o.title}`,
    `${o.started_at ?? '?'} to ${o.updated_at ?? '?'} · ${o.user_turns} prompts · ${o.subagents} subagents`,
    ...(o.cwd ? [`Project: ${o.cwd}${o.git_branch ? ` (${o.git_branch})` : ''}`] : []),
    '',
    'Prompts:',
    ...o.prompts.map((p) => `${p.n}. ${p.text}`),
    ...(o.prompts_omitted ? [`(${o.prompts_omitted} more not shown)`] : []),
  ];
  if (o.files_written.length) lines.push('', `Files written: ${o.files_written.join(', ')}`);
  if (o.commits_made.length) lines.push(`Commits made: ${o.commits_made.join(', ')}`);
  return lines.join('\n') + warnings(o.warnings);
}

export function previewText(p: Preview & { review_url: string | null }): string {
  const rows = p.sessions.map(
    (s) =>
      `| ${s.ref} | ${cell(s.title)} | ${formatBytes(s.size_bytes)} | ${s.user_turns} | ${s.images} | ` +
      `${
        Object.entries(s.redactions)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ') || 'none'
      } |`,
  );
  const review = p.review_url
    ? `Review page: ${p.review_url}\nGive the user this link. There they read each session, uncheck any to leave out, and press Done; every session starts checked.`
    : `No review page is available. The files are in ${p.bundle}; the user can serve the page themselves with: ai-chat-export review ${p.bundle}`;
  return (
    `${review}\n\nPreview bundle: ${p.bundle}\nDigest: ${p.bundle_digest}\n\n` +
    `| ref | title | size | prompts | images | redactions |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n\n` +
    `Total: ${formatBytes(p.sessions.reduce((n, s) => n + s.size_bytes, 0))} in ${p.sessions.length} session file(s).\n\n` +
    `Redaction covers credentials only. Images can't be scrubbed${p.total_images ? `, and this bundle has ${p.total_images}: check them` : ''}. ` +
    `Wait until the user says they're done, then call get_review and repeat the kept and dropped refs before deliver_bundle. deliver_bundle refuses until they have pressed Done on the review page.${warnings(p.warnings)}`
  );
}

export function reviewText(
  r: ReviewSummary & { review_url: string | null; warnings: string[] },
): string {
  const list = (entries: ReviewSummary['included']) =>
    entries.length
      ? entries.map((e) => `- ${e.ref}: ${e.title.replace(/\s+/g, ' ')}`).join('\n')
      : '- none';
  const status = r.done
    ? 'The user pressed Done on the review page.'
    : 'The user has not pressed Done on the review page. deliver_bundle refuses until they do: ask them to press Done there.';
  const nothing =
    r.included.length === 0 ? '\n\nEvery session is unchecked: there is nothing to deliver.' : '';
  return (
    `${status}\nBundle: ${r.bundle}${r.review_url ? `\nReview page: ${r.review_url}` : ''}\n\n` +
    `Kept (${r.included.length}):\n${list(r.included)}\n\nDropped (${r.excluded.length}):\n${list(r.excluded)}` +
    `${nothing}${warnings(r.warnings)}`
  );
}

export function deliveryText(d: Delivery): string {
  const dropped = d.excluded ? `, leaving out ${d.excluded} unchecked` : '';
  const files = d.files.map((f) => `- ${f.name}: ${f.size_bytes} bytes`).join('\n');
  return (
    `Delivered ${d.sessions} session(s)${dropped} to ${d.delivered}\nDigest: ${d.bundle_digest}\n\n` +
    `Files (${d.files.length}, ${d.total_bytes} bytes in all):\n${files}`
  );
}
