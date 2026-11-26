// One import point for tests: the core's public surface plus small test-only builders.
import type { Conversation } from '../../src/core/index.js';

export * from '../../src/core/index.js';

/** A conversation with sensible defaults, for tests that build models by hand. */
export function conversationForTest(overrides: Partial<Conversation> = {}): Conversation {
  return {
    store: 'claude-code',
    format: 'claude-code',
    sessionId: 'test-session',
    title: 'Test session',
    models: [],
    turns: [],
    paths: [],
    ...overrides,
  };
}
