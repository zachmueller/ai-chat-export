// The default stores: one source per format at its default root (DESIGN.md "Stores and
// configuration"). Phase 3 layers the optional config file on top of this.
import type { TranscriptSource } from './base.js';
import { ClaudeCodeSource } from './claude-code.js';
import { KiroCliV2Source } from './kiro-cli-v2.js';
import { KiroV3Source } from './kiro-v3.js';

/** One instance of every known source, at its default root. */
export function defaultSources(): TranscriptSource[] {
  return [new ClaudeCodeSource(), new KiroV3Source(), new KiroCliV2Source()];
}

/** The default sources whose store exists on this machine. */
export function availableSources(): TranscriptSource[] {
  return defaultSources().filter((s) => s.available());
}
