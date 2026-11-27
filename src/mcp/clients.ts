// Which store format a calling harness writes, from the `clientInfo.name` it sends in the MCP
// initialize handshake. It feeds `likely_current` (DESIGN.md "This session").
//
// Only Claude Code's name is known so far. Filling in the Kiro names is a manual Phase 5 step:
// run the server with CHAT_EXPORT_LOG_CLIENT=1 and read what each harness reports on stderr.
import type { Format } from '../core/index.js';

export const CLIENT_FORMATS: Readonly<Record<string, Format>> = {
  'claude-code': 'claude-code',
};

/** The format for a client name, matched case-insensitively; undefined when unknown. */
export function formatForClient(name: string | undefined): Format | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase();
  return Object.hasOwn(CLIENT_FORMATS, key) ? CLIENT_FORMATS[key] : undefined;
}
