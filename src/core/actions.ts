// The operations the front ends expose, wired to a loaded config: the CLI and the MCP server
// both call these, so they stay thin and behave the same.
import { existsSync } from 'node:fs';
import { availableSourcesFor, type Config } from './config.js';
import { deliverBundle, exportSessions, type Delivery, type Preview } from './export.js';
import { HtmlRenderer, type RenderOptions } from './render/html.js';
import { readReview, removeReview, reviewPath } from './review.js';
import { BUILT_IN_RULES, scrub, Scrubber } from './scrub.js';
import { changeContext, toChangeInfo } from './search/git.js';
import { computeSignals, signalsJson } from './search/signals.js';
import { findSession } from './sources/base.js';

export interface ExportAction {
  refs: readonly string[];
  outDir?: string;
  label?: string;
  description?: string;
  metadata?: Record<string, string>;
  options?: Partial<RenderOptions>;
  /** Records the change on `repoPath`'s current branch, with each session's signals. */
  change?: {
    repoPath: string;
    base?: string;
    includeUncommitted?: boolean;
    includeUntracked?: boolean;
  };
  now?: Date;
}

/** Scrubs and renders the sessions into a preview bundle, using the config's stores and rules. */
export function exportWithConfig(action: ExportAction, config: Config): Preview {
  const sources = availableSourcesFor(config);
  const selections = action.refs.map((ref) => findSession(ref, sources));
  const renderer = new HtmlRenderer(action.options ?? {});
  const rules = [...BUILT_IN_RULES, ...config.scrub.patterns];
  const scrubber = new Scrubber(rules);
  const warnings = [...config.warnings];

  let change;
  let signals;
  if (action.change) {
    const git = changeContext(action.change.repoPath, {
      ...(action.change.base ? { base: action.change.base } : {}),
      ...(config.search.defaultBase ? { configBase: config.search.defaultBase } : {}),
      includeUncommitted: action.change.includeUncommitted ?? true,
      includeUntracked: action.change.includeUntracked ?? false,
    });
    warnings.push(...git.warnings);
    change = toChangeInfo(git, action.label);
    const maps = new Map(config.stores.map((s) => [s.name, s.pathMap]));
    signals = (c: Parameters<typeof computeSignals>[0]) => {
      const s = signalsJson(computeSignals(c, git, maps.get(c.store) ?? []));
      return s as unknown as Record<string, unknown>;
    };
  }

  const preview = exportSessions(
    {
      selections,
      ...(action.outDir !== undefined ? { outDir: action.outDir } : {}),
      ...(config.export.dir !== undefined ? { exportDir: config.export.dir } : {}),
      ...(action.label !== undefined ? { label: action.label } : {}),
      ...(action.description !== undefined ? { description: action.description } : {}),
      ...(change ? { change } : {}),
      ...(signals ? { signals } : {}),
      ...(action.now ? { now: action.now } : {}),
      metadata: action.metadata ?? {},
    },
    {
      scrub: (c) => scrub(c, rules),
      scrubText: (s) => scrubber.text(s),
      render: (c, ctx) => renderer.render(c, ctx),
    },
  );
  return { ...preview, warnings: [...warnings, ...preview.warnings] };
}

/**
 * Delivers a previewed bundle with the user's review applied: sessions unchecked in review are
 * left out, and the review state is removed once the bundle is delivered.
 */
export function deliverReviewed(bundlePath: string, exportDir: string | undefined): Delivery {
  // No review state means everything is kept; deliverBundle then does all the checking.
  const exclude = existsSync(reviewPath(bundlePath)) ? readReview(bundlePath).excluded : [];
  const delivery = deliverBundle(bundlePath, exportDir, { exclude });
  removeReview(bundlePath);
  return delivery;
}
