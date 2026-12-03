// Review state for a preview bundle (docs/bundles.md "Review state"): which sessions the user
// kept. It lives in a dot-prefixed sidecar file beside the bundle, never inside it, so the bundle
// contract and its digest are untouched until delivery prunes the excluded sessions.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { ExportError, MANIFEST, type Manifest } from './export.js';
import { iso, refOf } from './model.js';

export const REVIEW_FORMAT = 1;

/** Delivery was asked for before the user pressed Done on the review page. */
export class NotConfirmedError extends ExportError {
  override name = 'NotConfirmedError';
}

export interface ReviewState {
  format: typeof REVIEW_FORMAT;
  bundle: string;
  bundle_digest: string;
  /** File names of the sessions the user unchecked. Everything else is kept. */
  excluded: string[];
  updated_at: string | null;
  /** When the user pressed Done; cleared again by any later change. */
  done_at: string | null;
}

export interface ReviewEntry {
  ref: string;
  file: string;
  title: string;
}

export interface ReviewSummary {
  bundle: string;
  bundle_digest: string;
  included: ReviewEntry[];
  excluded: ReviewEntry[];
  done: boolean;
  updated_at: string | null;
}

/** `<parent>/.review-<bundle name>.json`, beside the bundle. */
export function reviewPath(bundleDir: string): string {
  const dir = resolve(bundleDir);
  return join(dirname(dir), `.review-${basename(dir)}.json`);
}

/** The bundle's manifest, or an `ExportError` saying it isn't a bundle. */
export function readManifest(bundleDir: string): Manifest {
  const dir = resolve(bundleDir);
  try {
    return JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
  } catch {
    throw new ExportError(`${dir} has no readable ${MANIFEST}; is it a bundle from export?`);
  }
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * The saved review state, or the default (everything kept) when there's none. A state saved for
 * a different digest, or naming files the manifest doesn't list, is an error: never a silent
 * reset of the user's choices.
 */
export function readReview(bundleDir: string, manifest?: Manifest): ReviewState {
  const path = reviewPath(bundleDir);
  const m = manifest ?? readManifest(bundleDir);
  const name = basename(resolve(bundleDir));
  if (!existsSync(path)) {
    return {
      format: REVIEW_FORMAT,
      bundle: name,
      bundle_digest: m.bundle_digest,
      excluded: [],
      updated_at: null,
      done_at: null,
    };
  }
  let raw: Partial<ReviewState>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<ReviewState>;
  } catch {
    throw new ExportError(
      `the review state for ${name} is unreadable; delete ${path} to start over`,
    );
  }
  if (raw.format !== REVIEW_FORMAT || !isStringArray(raw.excluded)) {
    throw new ExportError(
      `the review state for ${name} has the wrong shape; delete ${path} to start over`,
    );
  }
  if (raw.bundle_digest !== m.bundle_digest) {
    throw new ExportError(
      `the review state for ${name} was saved for a different bundle digest; delete ${path} to start over`,
    );
  }
  const files = new Set(m.sessions.map((s) => s.file));
  if (raw.excluded.some((f) => !files.has(f))) {
    throw new ExportError(`the review state for ${name} names files the bundle doesn't list`);
  }
  return {
    format: REVIEW_FORMAT,
    bundle: name,
    bundle_digest: m.bundle_digest,
    excluded: [...new Set(raw.excluded)],
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    done_at: typeof raw.done_at === 'string' ? raw.done_at : null,
  };
}

function writeReview(bundleDir: string, state: ReviewState): void {
  const path = reviewPath(bundleDir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** Keeps or drops one session, by its file name in the manifest. Clears Done. */
export function setIncluded(
  bundleDir: string,
  file: string,
  included: boolean,
  now: Date = new Date(),
): ReviewState {
  const manifest = readManifest(bundleDir);
  if (!manifest.sessions.some((s) => s.file === file)) {
    throw new ExportError(`${file} is not a session in this bundle`);
  }
  const state = readReview(bundleDir, manifest);
  const excluded = new Set(state.excluded);
  if (included) excluded.delete(file);
  else excluded.add(file);
  const order = manifest.sessions.map((s) => s.file);
  const next: ReviewState = {
    ...state,
    excluded: order.filter((f) => excluded.has(f)),
    updated_at: iso(now) as string,
    done_at: null,
  };
  writeReview(bundleDir, next);
  return next;
}

/** Records that the user finished reviewing. */
export function markDone(bundleDir: string, now: Date = new Date()): ReviewState {
  const state = readReview(bundleDir);
  const stamp = iso(now) as string;
  const next: ReviewState = { ...state, updated_at: stamp, done_at: stamp };
  writeReview(bundleDir, next);
  return next;
}

/** The kept and dropped sessions, by ref, in manifest order. */
export function reviewSummary(bundleDir: string, manifest?: Manifest): ReviewSummary {
  const m = manifest ?? readManifest(bundleDir);
  const state = readReview(bundleDir, m);
  const excluded = new Set(state.excluded);
  const entry = (s: Manifest['sessions'][number]): ReviewEntry => ({
    ref: refOf({ store: s.store, sessionId: s.session_id }),
    file: s.file,
    title: s.title,
  });
  return {
    bundle: resolve(bundleDir),
    bundle_digest: m.bundle_digest,
    included: m.sessions.filter((s) => !excluded.has(s.file)).map(entry),
    excluded: m.sessions.filter((s) => excluded.has(s.file)).map(entry),
    done: state.done_at !== null,
    updated_at: state.updated_at,
  };
}

/** Deletes the sidecar, if any. */
export function removeReview(bundleDir: string): void {
  rmSync(reviewPath(bundleDir), { force: true });
}
