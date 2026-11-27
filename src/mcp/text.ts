// Short text versions of tool results, for clients that show the model text content only. The
// full result is always in `structuredContent`.
import type { Delivery, FindResult, Outline, Preview } from '../core/index.js';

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

export function previewText(p: Preview): string {
  const rows = p.sessions.map(
    (s) =>
      `| ${s.ref} | ${cell(s.title)} | ${s.user_turns} | ${s.images} | ` +
      `${
        Object.entries(s.redactions)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ') || 'none'
      } | ${s.file_url} |`,
  );
  return (
    `Preview bundle: ${p.bundle}\nDigest: ${p.bundle_digest}\n\n` +
    `| ref | title | prompts | images | redactions | file |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n\n` +
    `Redaction covers credentials only. Images can't be scrubbed${p.total_images ? `, and this bundle has ${p.total_images}: check them` : ''}. ` +
    `Ask the user to open the files and confirm before calling deliver_bundle.${warnings(p.warnings)}`
  );
}

export function deliveryText(d: Delivery): string {
  return `Delivered ${d.sessions} session(s) to ${d.delivered}\nDigest: ${d.bundle_digest}`;
}
