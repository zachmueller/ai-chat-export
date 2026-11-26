// The default stores, with no config file. Front ends normally load the config instead
// (config.ts); these are for callers that want the defaults only.
import { availableSourcesFor, fromDocument, sourcesFor } from '../config.js';
import type { TranscriptSource } from './base.js';

/** One source per default store, at its default root. */
export function defaultSources(): TranscriptSource[] {
  return sourcesFor(fromDocument({}));
}

/** The default sources whose store exists on this machine. */
export function availableSources(): TranscriptSource[] {
  return availableSourcesFor(fromDocument({}));
}
