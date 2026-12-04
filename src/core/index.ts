// Public surface of `ai-chat-export/core`. The core has no MCP, CLI or process-control code
// (enforced by eslint.config.js), so it can be used as a plain library.
export { VERSION } from './version.js';
export * from './model.js';
export * from './describe.js';
export * from './sources/base.js';
export * from './sources/json.js';
export { ClaudeCodeSource } from './sources/claude-code.js';
export { KiroV3Source } from './sources/kiro-v3.js';
export { KiroCliV2Source } from './sources/kiro-cli-v2.js';
export { BUILT_IN_RULES, scrub, Scrubber, type RedactionCounts, type ScrubRule } from './scrub.js';
export {
  DEFAULT_RENDER_OPTIONS,
  HtmlRenderer,
  CSP,
  formatBytes,
  renderHtml,
  type RenderOptions,
} from './render/html.js';
export { problems as htmlProblems } from './render/check.js';
export * from './export.js';
export {
  MANIFEST_REVISED_IN,
  manifestJsonSchema,
  manifestProblems,
  manifestSchema,
} from './manifest.js';
export { deliverReviewed, exportWithConfig, type ExportAction } from './actions.js';
export * from './config.js';
export { DateError, DATE_FORMS, parseBound, parseDuration } from './search/dates.js';
export {
  changeContext,
  GitError,
  repoContext,
  resolveBase,
  toChangeInfo,
  type GitChange,
} from './search/git.js';
export { computeSignals, signalsJson, tierOf, type Signals, type Tier } from './search/signals.js';
export { normalize, parseQuery, type Scope, type TextMatch } from './search/text.js';
export {
  findSessions,
  SearchError,
  type ChangeRequest,
  type FindRequest,
  type FindResult,
} from './search/find.js';
export { sessionOutline, type Outline } from './search/outline.js';
export { availableSources, defaultSources } from './sources/registry.js';
export {
  markDone,
  readManifest,
  NotConfirmedError,
  readReview,
  removeReview,
  REVIEW_FORMAT,
  reviewPath,
  reviewSummary,
  setIncluded,
  type ReviewEntry,
  type ReviewState,
  type ReviewSummary,
} from './review.js';
export {
  renderReviewIndex,
  renderReviewPage,
  REVIEW_CSP,
  type ReviewIndexEntry,
} from './render/review.js';
