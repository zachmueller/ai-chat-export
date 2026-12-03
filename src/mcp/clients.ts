// Which store format a calling harness writes, from the `clientInfo.name` it sends in the MCP
// initialize handshake. It feeds `likely_current` (docs/search.md "This session").
//
// Kiro's name depends on its agent engine, not on the app, and so does the format it writes
// (docs/transcript-formats.md "Kiro"). Keys are lower case. To add a harness, run the server
// with CHAT_EXPORT_LOG_CLIENT=1 and read the name it reports on stderr.
import type { Format } from '../core/index.js';

export const CLIENT_FORMATS: Readonly<Record<string, Format>> = {
  'claude-code': 'claude-code',
  // Kiro's v3 engine: kiro-cli 3.8.1 with --v3 (the default for interactive chat).
  kiro: 'kiro-v3',
  // Kiro CLI's v2 engine: kiro-cli 3.8.1 with --v2 (the default for --no-interactive).
  'q dev cli': 'kiro-cli-v2',
};

/** The format for a client name, matched case-insensitively; undefined when unknown. */
export function formatForClient(name: string | undefined): Format | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase();
  return Object.hasOwn(CLIENT_FORMATS, key) ? CLIENT_FORMATS[key] : undefined;
}
