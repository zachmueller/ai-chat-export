// Stores and settings (docs/configuration.md).
//
// The config file is optional and sits on top of auto-discovery: with no file, every default
// store that exists is searched. Problems in the file become warnings and the rest still
// applies; a bad config never stops the CLI or the MCP server from starting.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parse as parseToml } from 'smol-toml';
import { FORMATS, type Format } from './model.js';
import type { ScrubRule } from './scrub.js';
import { parseDuration } from './search/dates.js';
import { home, statOrUndefined, type TranscriptSource } from './sources/base.js';
import { ClaudeCodeSource } from './sources/claude-code.js';
import { isObject, type JsonObject } from './sources/json.js';
import { KiroCliV2Source } from './sources/kiro-cli-v2.js';
import { KiroV3Source } from './sources/kiro-v3.js';

export const STORE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const RULE_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** A user scrub pattern that takes longer than this on the probe strings is rejected. */
export const PATTERN_BUDGET_MS = 50;

export interface StoreSpec {
  name: string;
  format: Format;
  root: string;
  enabled: boolean;
  /** `[from, to]` path prefixes, longest `from` first. Used by search before repo matching. */
  pathMap: [string, string][];
  origin: 'default' | 'config';
}

export interface SearchSettings {
  defaultBase?: string;
  windowDays: number;
  /** As written (`48h`); `padMs` is the parsed value. */
  pad: string;
  padMs: number;
  defaultLimit: number;
}

export interface Config {
  /** The config file that was read, if any. */
  file?: string;
  /** The config file that was looked for, whether or not it exists (set by `loadConfig`). */
  path?: string;
  autoDiscover: boolean;
  /** Every store: defaults and configured ones, disabled ones included (with `enabled: false`). */
  stores: StoreSpec[];
  search: SearchSettings;
  /** `dir`: where delivery puts reviewed bundles. `origin` says whether the config set it. */
  export: { dir: string; origin: 'default' | 'config' };
  /** `port`: the review page's port. Unset means a free port picked at start. */
  review: { port?: number };
  scrub: { patterns: ScrubRule[] };
  warnings: string[];
}

export interface LoadOptions {
  /** `--config PATH`. Wins over everything else. */
  path?: string;
  /**
   * `--project DIR`: use that project's own config file under the user's config folder (see
   * `projectConfigPath`). A missing file means the defaults; it never falls back to the
   * user-level file.
   */
  project?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * A project's key: its absolute path with every separator (and `:`) replaced by `-`, as Claude
 * Code names its project folders (`/Users/me/src/app` → `-Users-me-src-app`).
 */
export function projectKey(dir: string): string {
  return resolve(dir).replace(/[\\/:]/g, '-');
}

/** `$XDG_CONFIG_HOME/ai-chat-export/projects/<project key>/config.toml` (default `~/.config`). */
export function projectConfigPath(dir: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || join(home(env), '.config');
  return join(base, 'ai-chat-export', 'projects', projectKey(dir), 'config.toml');
}

export const SEARCH_DEFAULTS: SearchSettings = {
  windowDays: 7,
  pad: '48h',
  padMs: 48 * 3_600_000,
  defaultLimit: 15,
};

/** The default stores, named after their formats, at their default roots. */
export function defaultStoreSpecs(env: NodeJS.ProcessEnv = process.env): StoreSpec[] {
  const h = home(env);
  const spec = (format: Format, root: string): StoreSpec => ({
    name: format,
    format,
    root,
    enabled: true,
    pathMap: [],
    origin: 'default',
  });
  return [
    spec('claude-code', join(h, '.claude', 'projects')),
    spec('kiro-v3', join(h, '.kiro', 'sessions')),
    spec('kiro-cli-v2', join(h, '.kiro', 'sessions', 'cli')),
  ];
}

/** The delivery folder when `[export] dir` isn't set: `~/.ai-chat-export/delivered`. */
export function defaultExportDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(home(env), '.ai-chat-export', 'delivered');
}

/** Where the config file is looked for: `--config`, `--project`, `CHAT_EXPORT_CONFIG`, then XDG. */
export function configPath(options: LoadOptions = {}): { path: string; explicit: boolean } {
  const env = options.env ?? process.env;
  if (options.path) return { path: expandHome(options.path, env), explicit: true };
  if (options.project)
    return { path: projectConfigPath(expandHome(options.project, env), env), explicit: false };
  if (env.CHAT_EXPORT_CONFIG)
    return { path: expandHome(env.CHAT_EXPORT_CONFIG, env), explicit: true };
  const base = env.XDG_CONFIG_HOME || join(home(env), '.config');
  return { path: join(base, 'ai-chat-export', 'config.toml'), explicit: false };
}

export function expandHome(p: string, env: NodeJS.ProcessEnv = process.env): string {
  if (p === '~') return home(env);
  if (p.startsWith('~/')) return join(home(env), p.slice(2));
  return resolve(p);
}

/** Reads and validates the config. Never throws: every problem becomes a warning. */
export function loadConfig(options: LoadOptions = {}): Config {
  const env = options.env ?? process.env;
  const { path, explicit } = configPath(options);
  const warnings: string[] = [];
  let doc: JsonObject = {};
  let file: string | undefined;
  let text: string | undefined;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    if (explicit) warnings.push(`config file ${path} not found; using the defaults`);
  }
  if (text !== undefined) {
    try {
      doc = parseToml(text) as JsonObject;
      file = path;
    } catch (e) {
      const where = e instanceof Error ? e.message.split('\n')[0] : 'parse error';
      warnings.push(`config file ${path} isn't valid TOML (${where}); using the defaults`);
    }
  }
  const config = fromDocument(doc, { env, warnings, ...(file ? { file } : {}) });
  config.path = path;
  return config;
}

/** Builds a config from an already-parsed document. Exposed for tests. */
export function fromDocument(
  doc: JsonObject,
  context: { env?: NodeJS.ProcessEnv; warnings?: string[]; file?: string } = {},
): Config {
  const env = context.env ?? process.env;
  const warnings = context.warnings ?? [];
  const warn = (msg: string) => warnings.push(msg);
  unknownKeys(doc, ['auto_discover', 'store', 'search', 'export', 'review', 'scrub'], '', warn);

  let autoDiscover = true;
  if ('auto_discover' in doc) {
    if (typeof doc.auto_discover === 'boolean') autoDiscover = doc.auto_discover;
    else warn('auto_discover must be true or false; using true');
  }

  const defaults = defaultStoreSpecs(env);
  const byName = new Map<string, StoreSpec>();
  if (autoDiscover) for (const d of defaults) byName.set(d.name, d);
  const configured = new Set<string>();
  const rawStores =
    doc.store === undefined ? [] : Array.isArray(doc.store) ? doc.store : [doc.store];
  if (doc.store !== undefined && !Array.isArray(doc.store))
    warn('use [[store]] (an array of tables) for stores');
  rawStores.forEach((raw, i) => {
    const spec = storeSpec(raw, i, defaults, env, warn);
    if (spec === undefined) return;
    if (configured.has(spec.name)) {
      warn(`store '${spec.name}' is defined twice; the first definition wins`);
      return;
    }
    configured.add(spec.name);
    byName.set(spec.name, spec);
  });

  const config: Config = {
    autoDiscover,
    stores: [...byName.values()],
    search: searchSettings(doc.search, warn),
    export: exportSettings(doc.export, env, warn),
    review: reviewSettings(doc.review, warn),
    scrub: { patterns: scrubPatterns(doc.scrub, warn) },
    warnings,
  };
  if (context.file) config.file = context.file;
  return config;
}

function unknownKeys(obj: JsonObject, known: string[], where: string, warn: (m: string) => void) {
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) warn(`unknown config key '${where}${key}' is ignored`);
  }
}

function storeSpec(
  raw: unknown,
  index: number,
  defaults: StoreSpec[],
  env: NodeJS.ProcessEnv,
  warn: (m: string) => void,
): StoreSpec | undefined {
  const at = `[[store]] #${index + 1}`;
  if (!isObject(raw)) {
    warn(`${at} isn't a table; skipped`);
    return undefined;
  }
  unknownKeys(raw, ['name', 'format', 'root', 'enabled', 'path_map'], `store.`, warn);
  const name = raw.name;
  if (typeof name !== 'string' || !STORE_NAME.test(name)) {
    warn(`${at} needs a name of lowercase letters, digits and dashes; skipped`);
    return undefined;
  }
  const fallback = defaults.find((d) => d.name === name);
  let format: Format | undefined = fallback?.format;
  if (raw.format !== undefined) {
    if (typeof raw.format === 'string' && (FORMATS as readonly string[]).includes(raw.format)) {
      format = raw.format as Format;
    } else {
      warn(`store '${name}' has an unknown format; expected one of ${FORMATS.join(', ')}; skipped`);
      return undefined;
    }
  }
  if (format === undefined) {
    warn(`store '${name}' needs a format (${FORMATS.join(', ')}); skipped`);
    return undefined;
  }
  let root: string | undefined = fallback?.format === format ? fallback.root : undefined;
  if (raw.root !== undefined) {
    if (typeof raw.root === 'string' && raw.root.trim() !== '') root = expandHome(raw.root, env);
    else {
      warn(`store '${name}' has a root that isn't a path; skipped`);
      return undefined;
    }
  }
  if (root === undefined) {
    warn(`store '${name}' needs a root; skipped`);
    return undefined;
  }
  let enabled = true;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled === 'boolean') enabled = raw.enabled;
    else warn(`store '${name}': enabled must be true or false; using true`);
  }
  return {
    name,
    format,
    root,
    enabled,
    pathMap: pathMap(raw.path_map, name, warn),
    origin: 'config',
  };
}

function trimSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function pathMap(raw: unknown, store: string, warn: (m: string) => void): [string, string][] {
  if (raw === undefined) return [];
  if (!isObject(raw)) {
    warn(`store '${store}': path_map must be a table of "from" = "to" paths; ignored`);
    return [];
  }
  const out: [string, string][] = [];
  for (const [from, to] of Object.entries(raw)) {
    if (typeof to !== 'string' || !from.startsWith('/') || !to.startsWith('/')) {
      warn(
        `store '${store}': path_map entry '${from}' needs absolute paths on both sides; ignored`,
      );
      continue;
    }
    out.push([trimSlash(from), trimSlash(to)]);
  }
  return out.sort((a, b) => b[0].length - a[0].length);
}

/**
 * Rewrites a recorded path with a store's `path_map`: the longest matching prefix, on a path
 * component boundary, wins. Paths with no matching prefix come back unchanged.
 */
export function applyPathMap(path: string, map: readonly [string, string][]): string {
  for (const [from, to] of map) {
    if (path === from) return to;
    if (path.startsWith(from === '/' ? '/' : `${from}/`)) {
      return from === '/' ? `${trimSlash(to)}${path}` : `${to}${path.slice(from.length)}`;
    }
  }
  return path;
}

function searchSettings(raw: unknown, warn: (m: string) => void): SearchSettings {
  const s: SearchSettings = { ...SEARCH_DEFAULTS };
  if (raw === undefined) return s;
  if (!isObject(raw)) {
    warn('[search] must be a table; using the defaults');
    return s;
  }
  unknownKeys(raw, ['default_base', 'window_days', 'pad', 'default_limit'], 'search.', warn);
  if (raw.default_base !== undefined) {
    if (typeof raw.default_base === 'string' && raw.default_base.trim() !== '') {
      s.defaultBase = raw.default_base.trim();
    } else warn('search.default_base must be a branch name; ignored');
  }
  if (raw.window_days !== undefined) {
    if (typeof raw.window_days === 'number' && raw.window_days > 0) s.windowDays = raw.window_days;
    else warn(`search.window_days must be a positive number; using ${SEARCH_DEFAULTS.windowDays}`);
  }
  if (raw.pad !== undefined) {
    const ms = typeof raw.pad === 'string' ? parseDuration(raw.pad) : undefined;
    if (ms !== undefined) {
      s.pad = (raw.pad as string).trim();
      s.padMs = ms;
    } else
      warn(`search.pad must be a duration such as 48h, 2d or 90m; using ${SEARCH_DEFAULTS.pad}`);
  }
  if (raw.default_limit !== undefined) {
    const n = raw.default_limit;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 50) s.defaultLimit = n;
    else
      warn(
        `search.default_limit must be a whole number from 1 to 50; using ${SEARCH_DEFAULTS.defaultLimit}`,
      );
  }
  return s;
}

function exportSettings(
  raw: unknown,
  env: NodeJS.ProcessEnv,
  warn: (m: string) => void,
): Config['export'] {
  const fallback: Config['export'] = { dir: defaultExportDir(env), origin: 'default' };
  if (raw === undefined) return fallback;
  if (!isObject(raw)) {
    warn('[export] must be a table; ignored');
    return fallback;
  }
  unknownKeys(raw, ['dir'], 'export.', warn);
  if (raw.dir === undefined) return fallback;
  if (typeof raw.dir === 'string' && raw.dir.trim() !== '')
    return { dir: expandHome(raw.dir, env), origin: 'config' };
  warn('export.dir must be a path; using ~/.ai-chat-export/delivered');
  return fallback;
}

/** Below 1024 is reserved for system services on most hosts. */
export const REVIEW_PORT_MIN = 1024;

function reviewSettings(raw: unknown, warn: (m: string) => void) {
  const out: { port?: number } = {};
  if (raw === undefined) return out;
  if (!isObject(raw)) {
    warn('[review] must be a table; ignored');
    return out;
  }
  unknownKeys(raw, ['port'], 'review.', warn);
  if (raw.port !== undefined) {
    const n = raw.port;
    if (typeof n === 'number' && Number.isInteger(n) && n >= REVIEW_PORT_MIN && n <= 65535)
      out.port = n;
    else
      warn(
        `review.port must be a whole number from ${REVIEW_PORT_MIN} to 65535; using a free port`,
      );
  }
  return out;
}

// Inputs that make backtracking-prone patterns blow up: long runs of one character class
// followed by something that forces the match to fail.
const PROBES = [
  `${'a'.repeat(4096)}!`,
  `${'A1'.repeat(2048)}!`,
  `${' '.repeat(4096)}x`,
  `${'a-'.repeat(2048)}@`,
  `${'0'.repeat(4096)}z`,
  `token=${'x'.repeat(4090)}\n`,
];

/**
 * Compiles a user pattern and times it against the probe strings in a VM with a deadline, so
 * a catastrophic pattern is cut off instead of hanging. Returns why it was rejected, if it was.
 */
export function checkPattern(source: string, flags = ''): { regex?: RegExp; problem?: string } {
  let regex: RegExp;
  try {
    regex = new RegExp(source, flags.includes('g') ? flags : `${flags}g`);
  } catch (e) {
    return { problem: `doesn't compile (${e instanceof Error ? e.message : 'invalid'})` };
  }
  const tooSlow = { problem: `is too slow (over ${PATTERN_BUDGET_MS} ms on long input)` };
  const sandbox = {
    re: new RegExp(regex.source, regex.flags),
    probes: [...PROBES, ''],
    empty: false,
  };
  try {
    const started = performance.now();
    // An empty match would insert a redaction mark between every character, so it's rejected
    // (and the loop steps past it rather than spinning).
    runInNewContext(
      `for (const p of probes) {
         re.lastIndex = 0;
         let m;
         while ((m = re.exec(p)) !== null) { if (m[0] === '') { empty = true; break; } }
         if (empty) break;
       }`,
      sandbox,
      { timeout: PATTERN_BUDGET_MS * 4 },
    );
    if (performance.now() - started > PATTERN_BUDGET_MS) return tooSlow;
  } catch {
    return tooSlow;
  }
  if (sandbox.empty) return { problem: 'can match an empty string' };
  regex.lastIndex = 0;
  return { regex };
}

function scrubPatterns(raw: unknown, warn: (m: string) => void): ScrubRule[] {
  if (raw === undefined) return [];
  if (!isObject(raw)) {
    warn('[scrub] must be a table; ignored');
    return [];
  }
  unknownKeys(raw, ['patterns'], 'scrub.', warn);
  if (raw.patterns === undefined) return [];
  if (!Array.isArray(raw.patterns)) {
    warn('scrub.patterns must be an array of { name, regex } tables; ignored');
    return [];
  }
  const out: ScrubRule[] = [];
  const names = new Set<string>();
  raw.patterns.forEach((p, i) => {
    const at = `scrub pattern #${i + 1}`;
    if (!isObject(p)) return warn(`${at} isn't a table; skipped`);
    unknownKeys(p, ['name', 'regex', 'flags'], 'scrub.patterns.', warn);
    const { name, regex, flags } = p;
    if (typeof name !== 'string' || !RULE_NAME.test(name)) {
      return warn(`${at} needs a name of lowercase letters, digits and dashes; skipped`);
    }
    if (names.has(name)) return warn(`scrub pattern '${name}' is defined twice; skipped`);
    if (typeof regex !== 'string' || regex === '')
      return warn(`scrub pattern '${name}' needs a regex; skipped`);
    if (flags !== undefined && (typeof flags !== 'string' || !/^[imsu]*$/.test(flags))) {
      return warn(`scrub pattern '${name}': flags may only use i, m, s and u; skipped`);
    }
    const checked = checkPattern(regex, (flags as string | undefined) ?? '');
    if (checked.regex === undefined) {
      return warn(`scrub pattern '${name}' ${checked.problem ?? 'is invalid'}; skipped`);
    }
    names.add(name);
    out.push({ name, regex: checked.regex });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sources from stores

/** One source per enabled store, whether or not its root exists. */
export function sourcesFor(config: Config): TranscriptSource[] {
  return config.stores.filter((s) => s.enabled).map(sourceFor);
}

/** The enabled stores whose root exists on this machine. */
export function availableSourcesFor(config: Config): TranscriptSource[] {
  return sourcesFor(config).filter((s) => s.available());
}

export function sourceFor(spec: StoreSpec): TranscriptSource {
  const options = { store: spec.name, root: spec.root };
  switch (spec.format) {
    case 'claude-code':
      return new ClaudeCodeSource(options);
    case 'kiro-v3':
      return new KiroV3Source(options);
    case 'kiro-cli-v2':
      return new KiroCliV2Source(options);
  }
}

export type StoreStatus = 'ok' | 'missing' | 'disabled';

export function storeStatus(spec: StoreSpec): StoreStatus {
  if (!spec.enabled) return 'disabled';
  return statOrUndefined(spec.root)?.isDirectory() ? 'ok' : 'missing';
}
