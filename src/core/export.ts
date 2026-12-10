// Bundles: session HTML files plus `manifest.json` (docs/bundles.md). `exportSessions` writes a
// preview bundle; delivery moves a checked preview into the configured pickup directory. Nothing
// here uploads.

import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  imageCount,
  iso,
  promptOutline,
  refOf,
  shortId,
  userTurnCount,
  type Conversation,
  type Format,
  type PromptOutline,
  type SessionSummary,
} from './model.js';
import { manifestProblems } from './manifest.js';
import type { ChangeContext } from './render/html.js';
import type { TranscriptSource } from './sources/base.js';
import { VERSION } from './version.js';

export type { ChangeContext };

export const MANIFEST = 'manifest.json';
export const FORMAT_VERSION = 2;
/** Prompts per session in the manifest's outline; the rest are counted in `omitted`. */
export const MANIFEST_OUTLINE_PROMPTS = 200;
const PARTIAL_PREFIX = '.partial-';

export class ExportError extends Error {
  override name = 'ExportError';
}

/** The change a bundle belongs to. Phase 4's git code fills this in. */
export interface ChangeInfo {
  label?: string;
  repo: string;
  branch?: string;
  base: string;
  mergeBase: string;
  /** Full commit hashes, oldest first. */
  commits: string[];
  /** Span of the commits' author times, for each session's overlap. */
  commitWindow?: [Date, Date];
}

/** The renderer and scrubber, injected so this module stays testable on its own. */
export interface ExportDeps {
  /** Mutates the conversation in place and returns redaction counts per rule. */
  scrub: (conversation: Conversation) => Record<string, number>;
  render: (conversation: Conversation, change?: ChangeContext) => string;
  /** Scrubs one string with the same rules (for the signals' file lists). */
  scrubText?: (value: string) => string;
}

export interface ExportRequest {
  selections: readonly { source: TranscriptSource; summary: SessionSummary }[];
  /** Parent directory for the bundle. Created if missing. Default: a new temp directory. */
  outDir?: string;
  label?: string;
  description?: string;
  change?: ChangeInfo;
  /**
   * Per-session search signals for the manifest (change bundles). Called on the loaded
   * conversation before scrubbing, since scrubbing can rewrite the paths the signals compare.
   */
  signals?: (conversation: Conversation) => Record<string, unknown>;
  /** Copied into the manifest's `extensions` untouched. */
  metadata?: Record<string, string>;
  createdBy?: string;
  /** The delivery directory (`config.export.dir`). A preview may never be written inside it. */
  exportDir?: string;
  now?: Date;
}

export interface SessionEntry {
  file: string;
  sha256: string;
  /** The file's size in bytes. Absent in older bundles. */
  size_bytes?: number;
  store: string;
  format: Format;
  session_id: string;
  title: string;
  cwd: string | null;
  git_branch: string | null;
  started_at: string | null;
  updated_at: string | null;
  exported_at: string;
  user_turns: number;
  models: string[];
  overlap: { from: string; to: string } | null;
  /** Search signals for change bundles; null for ad-hoc ones. */
  signals: Record<string, unknown> | null;
  redactions: Record<string, number>;
  images: number;
  /** The prompts, scrubbed, numbered as the HTML's `prompt-<n>` anchors. Absent in older bundles. */
  outline?: PromptOutline;
}

export interface Manifest {
  format_version: typeof FORMAT_VERSION;
  kind: 'change' | 'adhoc';
  change: {
    label: string | null;
    repo: string;
    branch: string | null;
    base: string;
    merge_base: string;
    commits: string[];
  } | null;
  adhoc: { label: string | null; description: string | null } | null;
  created_at: string;
  created_by?: string;
  generator: { name: 'ai-chat-export'; version: string };
  sessions: SessionEntry[];
  extensions: Record<string, string>;
  bundle_digest: string;
}

export interface PreviewSession {
  ref: string;
  file: string;
  file_url: string;
  title: string;
  size_bytes: number;
  user_turns: number;
  images: number;
  redactions: Record<string, number>;
}

export interface Preview {
  bundle: string;
  manifest: string;
  bundle_digest: string;
  kind: Manifest['kind'];
  sessions: PreviewSession[];
  total_redactions: number;
  total_images: number;
  warnings: string[];
}

/** `<store>_<yyyymmdd-HHMMSS of session start, UTC>_<first 8 of id>.html`. Stable per session. */
export function fileName(c: Pick<Conversation, 'store' | 'sessionId' | 'startedAt'>): string {
  const stamp = c.startedAt ? utcStamp(c.startedAt) : '00000000-000000';
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '-');
  return `${safe(c.store)}_${stamp}_${safe(shortId(c.sessionId))}.html`;
}

/** `<yyyymmdd-HHMMSS>_<label slug or "sessions">_<4 random hex>`. */
export function bundleName(now: Date, label?: string, random = randomHex): string {
  const slug = slugify(label ?? '') || 'sessions';
  return `${utcStamp(now)}_${slug}_${random()}`;
}

export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

function utcStamp(d: Date): string {
  const s = d.toISOString(); // 2026-11-20T09:10:00.000Z
  return `${s.slice(0, 4)}${s.slice(5, 7)}${s.slice(8, 10)}-${s.slice(11, 13)}${s.slice(14, 16)}${s.slice(17, 19)}`;
}

function randomHex(): string {
  return randomBytes(2).toString('hex');
}

const sha256 = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

/** JSON with keys sorted at every level and no whitespace: the form `bundle_digest` hashes. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, (v as Record<string, unknown>)[k]]),
      );
    }
    return v;
  });
}

/**
 * `sha256:<hex>` of the canonical manifest without `bundle_digest`. Each session entry carries
 * its file's SHA-256, so this one digest covers every file in the bundle.
 */
export function manifestDigest(manifest: Omit<Manifest, 'bundle_digest'> | Manifest): string {
  const rest: Record<string, unknown> = { ...manifest };
  delete rest.bundle_digest;
  return `sha256:${sha256(canonicalJson(rest))}`;
}

function isInside(child: string, parent: string): boolean {
  const real = (p: string) => {
    // The child may not exist yet: resolve its nearest existing ancestor.
    let cur = resolve(p);
    const tail: string[] = [];
    while (!existsSync(cur)) {
      const up = resolve(cur, '..');
      if (up === cur) break;
      tail.unshift(cur.slice(up.length + (up.endsWith(sep) ? 0 : 1)));
      cur = up;
    }
    return join(realpathSync(cur), ...tail);
  };
  const rel = relative(real(parent), real(child));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep));
}

function overlapOf(c: Conversation, change?: ChangeInfo): [Date, Date] | undefined {
  const w = change?.commitWindow;
  if (!w || !c.startedAt || !c.updatedAt) return undefined;
  const from = c.startedAt > w[0] ? c.startedAt : w[0];
  const to = c.updatedAt < w[1] ? c.updatedAt : w[1];
  return from <= to ? [from, to] : undefined;
}

/**
 * Loads, scrubs and renders each selected session into a new preview bundle, written atomically
 * (a `.partial-` sibling renamed into place, manifest last). Returns the preview summary.
 */
export function exportSessions(request: ExportRequest, deps: ExportDeps): Preview {
  if (request.selections.length === 0) throw new ExportError('choose at least one session');
  const now = request.now ?? new Date();
  const parent = request.outDir
    ? resolve(request.outDir)
    : mkdtempSync(join(tmpdir(), 'ai-chat-export-'));
  if (request.exportDir && isInside(parent, request.exportDir)) {
    throw new ExportError(
      'previews never go inside the delivery directory; choose another out_dir or leave it unset',
    );
  }
  mkdirSync(parent, { recursive: true });

  const name = bundleName(now, request.label);
  const finalDir = join(parent, name);
  if (existsSync(finalDir)) throw new ExportError(`${finalDir} already exists`);
  const partial = join(parent, `${PARTIAL_PREFIX}${name}`);
  mkdirSync(partial);

  try {
    const entries: SessionEntry[] = [];
    const preview: PreviewSession[] = [];
    const seen = new Set<string>();
    const names = new Set<string>();
    const warnings: string[] = [];
    for (const { source, summary } of request.selections) {
      const key = `${summary.store}\0${summary.sessionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const conv = source.load(summary);
      const signals = request.signals ? scrubStrings(request.signals(conv), deps.scrubText) : null;
      const redactions = deps.scrub(conv);
      const overlap = overlapOf(conv, request.change);
      const changeContext: ChangeContext | undefined = request.change
        ? {
            ...(request.change.label ? { label: request.change.label } : {}),
            ...(overlap ? { overlap } : {}),
          }
        : undefined;
      const html = deps.render(conv, changeContext);
      let file = fileName(conv);
      for (let n = 2; names.has(file); n += 1)
        file = fileName(conv).replace(/\.html$/, `-${n}.html`);
      names.add(file);
      const bytes = Buffer.from(html, 'utf8');
      writeFileSync(join(partial, file), bytes);
      const images = imageCount(conv);
      entries.push({
        file,
        sha256: sha256(bytes),
        size_bytes: bytes.length,
        store: conv.store,
        format: conv.format,
        session_id: conv.sessionId,
        title: conv.title,
        cwd: conv.cwd ?? null,
        git_branch: conv.gitBranch ?? null,
        started_at: iso(conv.startedAt) ?? null,
        updated_at: iso(conv.updatedAt) ?? null,
        exported_at: iso(now) as string,
        user_turns: userTurnCount(conv),
        models: conv.models,
        overlap: overlap
          ? { from: iso(overlap[0]) as string, to: iso(overlap[1]) as string }
          : null,
        signals,
        redactions,
        images,
        // From the scrubbed conversation, so it carries the HTML's redactions.
        outline: promptOutline(conv, { limit: MANIFEST_OUTLINE_PROMPTS }),
      });
      preview.push({
        ref: refOf(summary),
        file,
        file_url: pathToFileURL(join(finalDir, file)).href,
        title: conv.title,
        size_bytes: bytes.length,
        user_turns: userTurnCount(conv),
        images,
        redactions,
      });
      if (images > 0)
        warnings.push(
          `${refOf(summary)} has ${images} image(s); images can't be scrubbed, check them`,
        );
    }

    const change = request.change;
    const base: Omit<Manifest, 'bundle_digest'> = {
      format_version: FORMAT_VERSION,
      kind: change ? 'change' : 'adhoc',
      change: change
        ? {
            label: change.label ?? null,
            repo: change.repo,
            branch: change.branch ?? null,
            base: change.base,
            merge_base: change.mergeBase,
            commits: change.commits,
          }
        : null,
      adhoc: change
        ? null
        : { label: request.label ?? null, description: request.description ?? null },
      created_at: iso(now) as string,
      ...(request.createdBy ? { created_by: request.createdBy } : {}),
      generator: { name: 'ai-chat-export', version: VERSION },
      sessions: entries,
      extensions: { ...(request.metadata ?? {}) },
    };
    const manifest: Manifest = { ...base, bundle_digest: manifestDigest(base) };
    writeFileSync(join(partial, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    renameSync(partial, finalDir);

    return {
      bundle: finalDir,
      manifest: join(finalDir, MANIFEST),
      bundle_digest: manifest.bundle_digest,
      kind: manifest.kind,
      sessions: preview,
      total_redactions: preview.reduce(
        (n, p) => n + Object.values(p.redactions).reduce((a, b) => a + b, 0),
        0,
      ),
      total_images: preview.reduce((n, p) => n + p.images, 0),
      warnings,
    };
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

/** Applies `scrub` to every string in a JSON value (arrays and objects included). */
function scrubStrings<T>(value: T, scrub?: (s: string) => string): T {
  if (!scrub) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}

/** Problems with a bundle on disk: digest, per-file hashes, and stray or missing files. */
export function verifyBundle(dir: string): string[] {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest;
  } catch {
    return [`no readable ${MANIFEST}`];
  }
  const problems: string[] = [];
  if (manifest.format_version !== FORMAT_VERSION) {
    problems.push(`unsupported format_version ${String(manifest.format_version)}`);
    return problems;
  }
  if (manifestDigest(manifest) !== manifest.bundle_digest)
    problems.push('bundle_digest does not match the manifest');
  const listed = new Set<string>();
  for (const entry of manifest.sessions ?? []) {
    listed.add(entry.file);
    let data: Buffer;
    try {
      data = readFileSync(join(dir, entry.file));
    } catch {
      problems.push(`missing ${entry.file}`);
      continue;
    }
    if (sha256(data) !== entry.sha256) problems.push(`${entry.file} changed since export`);
    else if (entry.size_bytes !== undefined && entry.size_bytes !== data.length)
      problems.push(
        `${entry.file} is ${data.length} bytes, but the manifest says ${entry.size_bytes}`,
      );
  }
  for (const name of readdirSync(dir)) {
    if (name !== MANIFEST && !listed.has(name)) problems.push(`unexpected file ${name}`);
  }
  return problems;
}

export interface DeliveredFile {
  name: string;
  size_bytes: number;
}

export interface Delivery {
  delivered: string;
  bundle_digest: string;
  sessions: number;
  /** Sessions left out because the user unchecked them in review. */
  excluded: number;
  /** Every file in the delivered bundle: the session files in manifest order, then the manifest. */
  files: DeliveredFile[];
  /** The sum of `files`' sizes. */
  total_bytes: number;
}

export interface DeliverOptions {
  /** File names of sessions to leave out (from review). The rest are delivered. */
  exclude?: readonly string[];
}

/**
 * Moves a checked preview bundle into the delivery directory, where a publisher picks it up
 * (docs/bundles.md "Delivery"). The bundle must pass the manifest schema and
 * `verifyBundle`. It's copied into a `.partial-` sibling, checked again, renamed into place, and
 * only then is the preview removed. It never overwrites a bundle.
 *
 * With `exclude`, the whole preview is still verified first, then only the kept files are copied,
 * under a manifest listing just those sessions with a fresh `bundle_digest`. With nothing
 * excluded the manifest is copied untouched.
 */
export function deliverBundle(
  bundlePath: string,
  exportDir: string,
  options: DeliverOptions = {},
): Delivery {
  const source = resolve(bundlePath);
  const name = basename(source);
  if (name.startsWith('.'))
    throw new ExportError(`${name} is a partial or hidden folder, not a bundle`);
  if (isInside(source, exportDir))
    throw new ExportError(`${source} is already in the delivery directory`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(source, MANIFEST), 'utf8'));
  } catch {
    throw new ExportError(
      `${source} has no readable ${MANIFEST}; is it a bundle from export_sessions?`,
    );
  }
  const shape = manifestProblems(manifest);
  if (shape.length)
    throw new ExportError(
      `the manifest doesn't match format ${FORMAT_VERSION}: ${shape.slice(0, 3).join('; ')}`,
    );
  const problems = verifyBundle(source);
  if (problems.length)
    throw new ExportError(`the bundle changed since it was previewed: ${problems.join('; ')}`);

  const m = manifest as Manifest;
  const exclude = new Set(options.exclude ?? []);
  const unknown = [...exclude].filter((f) => !m.sessions.some((s) => s.file === f));
  if (unknown.length)
    throw new ExportError(`not sessions in this bundle: ${unknown.slice(0, 3).join(', ')}`);
  const kept = m.sessions.filter((s) => !exclude.has(s.file));
  if (kept.length === 0) throw new ExportError('every session is unchecked; nothing to deliver');
  let out: Manifest = m;
  if (exclude.size > 0) {
    const pruned: Manifest = { ...m, sessions: kept };
    out = { ...pruned, bundle_digest: manifestDigest(pruned) };
  }

  // Bundles hold transcripts, so a folder created here is private to the user, like a
  // preview's temp folder. An existing folder keeps its mode.
  mkdirSync(exportDir, { recursive: true, mode: 0o700 });
  const target = join(exportDir, name);
  if (existsSync(target))
    throw new ExportError(`${target} already exists; bundles are never overwritten`);
  const partial = join(exportDir, `${PARTIAL_PREFIX}${name}`);
  rmSync(partial, { recursive: true, force: true });
  try {
    if (exclude.size === 0) {
      cpSync(source, partial, { recursive: true, errorOnExist: true });
    } else {
      mkdirSync(partial);
      for (const s of kept) cpSync(join(source, s.file), join(partial, s.file));
      writeFileSync(join(partial, MANIFEST), `${JSON.stringify(out, null, 2)}\n`, 'utf8');
    }
    const copied = verifyBundle(partial);
    if (copied.length) throw new ExportError(`the copy didn't verify: ${copied.join('; ')}`);
    renameSync(partial, target);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  rmSync(source, { recursive: true, force: true });
  // Sized on disk, since the manifest is rewritten when sessions were left out.
  const files = [...kept.map((s) => s.file), MANIFEST].map((f) => ({
    name: f,
    size_bytes: statSync(join(target, f)).size,
  }));
  return {
    delivered: target,
    bundle_digest: out.bundle_digest,
    sessions: kept.length,
    excluded: exclude.size,
    files,
    total_bytes: files.reduce((n, f) => n + f.size_bytes, 0),
  };
}
