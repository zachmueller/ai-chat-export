// Opt-in comparison with the Python reference engine over this machine's real stores:
//
//   CHAT_EXPORT_PARITY=1 CHAT_EXPORT_REFERENCE=<engine src dir> \
//     [CHAT_EXPORT_REFERENCE_PYTHON=<python>] npm test -- test/parity.test.ts
//
// Both sides compute counts and hashes per session (test/parity/), never content. Mismatches
// are reported by store, session id and field name only. Deleted once the port matches.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { availableSources, scrub } from '../src/core/index.js';
import { conversationMetrics, summaryMetrics } from './parity/metrics.js';

const ENABLED = process.env.CHAT_EXPORT_PARITY === '1';
const SCRIPT = fileURLToPath(new URL('./parity/reference_counts.py', import.meta.url));

interface Row {
  store: string;
  session_id: string;
  summary: unknown;
  conversation?: unknown;
  redactions?: Record<string, number>;
  error?: string;
}

/** Field names (dotted) where two JSON values differ. */
function diff(a: unknown, b: unknown, prefix = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b as object)]);
    return [...keys].flatMap((k) =>
      diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${prefix}${k}.`),
    );
  }
  return [prefix.replace(/\.$/, '') || '(root)'];
}

const sorted = (o: Record<string, number> = {}) =>
  Object.fromEntries(Object.entries(o).sort(([x], [y]) => x.localeCompare(y)));

describe.skipIf(!ENABLED)('parity with the Python engine', () => {
  it('matches per-session counts on every local session', () => {
    const reference = process.env.CHAT_EXPORT_REFERENCE;
    expect(reference, 'set CHAT_EXPORT_REFERENCE to the engine src directory').toBeTruthy();
    const python = process.env.CHAT_EXPORT_REFERENCE_PYTHON || 'python3';
    const out = execFileSync(python, [SCRIPT, reference as string], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
    const expected = new Map<string, Row>();
    for (const line of out.split('\n').filter(Boolean)) {
      const row = JSON.parse(line) as Row;
      expected.set(`${row.store}\0${row.session_id}`, row);
    }

    const mismatches: { store: string; session: string; fields: string[] }[] = [];
    let compared = 0;
    const seen = new Set<string>();
    for (const source of availableSources()) {
      for (const s of source.listSessions()) {
        const key = `${s.store}\0${s.sessionId}`;
        seen.add(key);
        const ref = expected.get(key);
        const session = s.sessionId.slice(0, 13);
        if (!ref) {
          mismatches.push({ store: s.store, session, fields: ['missing in reference'] });
          continue;
        }
        const mine: Row = { store: s.store, session_id: s.sessionId, summary: summaryMetrics(s) };
        try {
          const c = source.load(s);
          mine.conversation = conversationMetrics(c);
          mine.redactions = sorted(scrub(c));
        } catch (e) {
          mine.error = e instanceof Error ? e.name : 'error';
        }
        const fields = diff(
          { ...ref, redactions: sorted(ref.redactions) },
          { ...mine, redactions: mine.redactions },
        );
        compared += 1;
        if (fields.length) mismatches.push({ store: s.store, session, fields });
      }
    }
    for (const key of expected.keys()) {
      if (!seen.has(key)) {
        const [store = '', id = ''] = key.split('\0');
        mismatches.push({ store, session: id.slice(0, 13), fields: ['missing in port'] });
      }
    }
    console.log(
      JSON.stringify(
        { compared, reference_sessions: expected.size, mismatches: mismatches.length },
        null,
        2,
      ),
    );
    if (mismatches.length) console.log(JSON.stringify(mismatches, null, 2));
    expect(mismatches.length).toBe(0);
  }, 600_000);
});
