// Opt-in run over this machine's real stores: `CHAT_EXPORT_REAL_DATA=1 npm test`.
//
// It prints counts and timings only, never titles, prompts or HTML. Assertions compare numbers
// only, because a failing `expect` prints the values it compares.
import { describe, expect, it } from 'vitest';
import {
  availableSources,
  exportSessions,
  HtmlRenderer,
  htmlProblems,
  isHumanTurn,
  iterBlocks,
  iterToolUses,
  scrub,
  type Conversation,
} from '../src/core/index.js';
import { fileURLToPath } from 'node:url';
import { fromDocument } from '../src/core/config.js';
import { findSessions } from '../src/core/search/find.js';
import { tempDir } from './support/fixtures.js';

const ENABLED = process.env.CHAT_EXPORT_REAL_DATA === '1';
const DECISION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** User text that still starts with a tag: a canary for harness markup the parser doesn't know. */
function taggedUserText(c: Conversation): number {
  let n = 0;
  for (const turn of c.turns) {
    if (!isHumanTurn(turn)) continue;
    for (const b of turn.blocks) if (b.kind === 'text' && /^\s*<[a-z][\w-]*>/i.test(b.text)) n += 1;
  }
  return n;
}

describe.skipIf(!ENABLED)('real data', () => {
  it('indexes, parses, scrubs, renders and exports every session', () => {
    const renderer = new HtmlRenderer();
    const report: Record<string, unknown>[] = [];
    let totalFailures = 0;
    let totalUnsafe = 0;
    for (const source of availableSources()) {
      let t = performance.now();
      const sessions = source.listSessions();
      const indexSeconds = (performance.now() - t) / 1000;
      t = performance.now();
      const warm = source.listSessions().length;
      const warmSeconds = (performance.now() - t) / 1000;

      let failures = 0;
      let unsafe = 0;
      let calls = 0;
      let withoutResult = 0;
      const decisions: Record<string, number> = {};
      let decisionsLeftAsCalls = 0;
      let denied = 0;
      let tagged = 0;
      let redactions = 0;
      let slowest = 0;
      let largest: (typeof sessions)[number] | undefined;
      t = performance.now();
      for (const s of sessions) {
        const one = performance.now();
        try {
          const c = source.load(s);
          redactions += Object.values(scrub(c)).reduce((a, b) => a + b, 0);
          if (htmlProblems(renderer.render(c)).length > 0) unsafe += 1;
          tagged += taggedUserText(c);
          for (const use of iterToolUses(c)) {
            calls += 1;
            if (use.result === undefined) withoutResult += 1;
            if (DECISION_TOOLS.has(use.name)) decisionsLeftAsCalls += 1;
            if (use.approval === 'reject') denied += 1;
          }
          for (const b of iterBlocks(c.turns)) {
            if (b.kind === 'ask' || b.kind === 'plan') {
              const key = `${b.kind}:${b.outcome}`;
              decisions[key] = (decisions[key] ?? 0) + 1;
            }
          }
        } catch {
          failures += 1;
          continue;
        }
        slowest = Math.max(slowest, performance.now() - one);
        if (!largest || s.sizeBytes > largest.sizeBytes) largest = s;
      }
      const parseSeconds = (performance.now() - t) / 1000;

      let exportSeconds: number | null = null;
      if (largest) {
        t = performance.now();
        exportSessions(
          { selections: [{ source, summary: largest }], outDir: tempDir() },
          { scrub: (c) => scrub(c), render: (c) => renderer.render(c) },
        );
        exportSeconds = (performance.now() - t) / 1000;
      }
      const unknown = (source as { unknownTypes?: Map<string, number> }).unknownTypes;
      totalFailures += failures;
      totalUnsafe += unsafe;
      report.push({
        store: source.store,
        sessions: sessions.length,
        warm_sessions: warm,
        failures,
        unsafe_html: unsafe,
        tool_calls: calls,
        without_result: withoutResult,
        decisions: Object.fromEntries(Object.entries(decisions).sort()),
        // A shape the parser didn't recognize falls back to an ordinary call: a drift canary.
        decision_tools_left_as_calls: decisionsLeftAsCalls,
        denied_by_human: denied,
        user_text_starting_with_a_tag: tagged,
        redactions,
        unknown_types: unknown ? Object.fromEntries([...unknown].sort()) : {},
        index_seconds: +indexSeconds.toFixed(2),
        warm_index_seconds: +warmSeconds.toFixed(2),
        parse_render_seconds: +parseSeconds.toFixed(2),
        slowest_session_seconds: +(slowest / 1000).toFixed(2),
        largest_mb: largest ? +(largest.sizeBytes / 1e6).toFixed(1) : null,
        export_largest_seconds: exportSeconds === null ? null : +exportSeconds.toFixed(2),
      });
    }
    console.log(JSON.stringify(report, null, 2));
    expect(totalFailures).toBe(0);
    expect(totalUnsafe).toBe(0);
  }, 600_000);

  it('searches every session, and this repo as a change, with counts only', () => {
    const config = fromDocument({});
    let t = performance.now();
    const all = findSessions({ since: '3650d', limit: 50 }, { config });
    const allSeconds = (performance.now() - t) / 1000;
    t = performance.now();
    const query = findSessions(
      { since: '3650d', query: 'test', scope: 'all', limit: 50 },
      { config },
    );
    const querySeconds = (performance.now() - t) / 1000;
    const repo = fileURLToPath(new URL('..', import.meta.url));
    t = performance.now();
    const change = findSessions({ repoPath: repo, change: {}, limit: 50 }, { config });
    const changeSeconds = (performance.now() - t) / 1000;
    const tiers: Record<string, number> = {};
    for (const c of change.candidates) tiers[String(c.tier)] = (tiers[String(c.tier)] ?? 0) + 1;
    console.log(
      JSON.stringify(
        {
          all_sessions: all.total,
          all_seconds: +allSeconds.toFixed(2),
          scope_all_query_matches: query.total,
          scope_all_query_seconds: +querySeconds.toFixed(2),
          change_commits: change.searched.change?.commits,
          change_candidates: change.total,
          change_tiers_returned: tiers,
          change_seconds: +changeSeconds.toFixed(2),
          parse_errors: all.candidates.filter((c) => c.parse_error).length,
        },
        null,
        2,
      ),
    );
    expect(all.candidates.filter((c) => c.parse_error).length).toBe(0);
  }, 600_000);
});
