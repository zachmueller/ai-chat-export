// A small preview bundle written by the real exporter, for delivery and review tests.
import { exportSessions, type ExportDeps } from '../../src/core/index.js';
import {
  conversationForTest,
  text,
  type Conversation,
  type SessionSummary,
  type TranscriptSource,
} from './core.js';
import { tempDir, utc } from './fixtures.js';

const deps: ExportDeps = {
  scrub: () => ({}),
  render: (c) => `<!doctype html><title>${c.title}</title>`,
};

/** A preview bundle with `titles.length` sessions (default one). Returns its path. */
export function previewBundle(
  outDir = tempDir(),
  titles: readonly string[] = ['Test session'],
): string {
  const selections = titles.map((title, i) => {
    const conv: Conversation = conversationForTest({
      sessionId: `0e75e5${String(i).padStart(2, '0')}-aaaa`,
      title,
      startedAt: utc(`2026-11-20T09:1${i}:00Z`),
      updatedAt: utc('2026-11-20T10:00:00Z'),
      turns: [{ id: 'u', role: 'user', blocks: [text('hi')] }],
    });
    const source: TranscriptSource = {
      store: 'claude-code',
      format: 'claude-code',
      displayName: 'Claude Code',
      root: '/x',
      available: () => true,
      listSessions: () => [],
      load: () => structuredClone(conv),
    };
    const summary: SessionSummary = {
      store: 'claude-code',
      format: 'claude-code',
      sessionId: conv.sessionId,
      path: '/x',
      sizeBytes: 1,
      paths: [],
    };
    return { source, summary };
  });
  return exportSessions(
    { selections, outDir, label: 'Demo', now: utc('2026-11-27T09:00:00Z') },
    deps,
  ).bundle;
}
