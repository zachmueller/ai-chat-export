// The TranscriptSource interface and helpers shared by sources (DESIGN.md "Transcript formats").
//
// Every harness format is private and undocumented. Sources ignore unknown records and fields,
// skip malformed lines, and degrade instead of failing.
//
// The source API is synchronous. The CLI and the stdio MCP server handle one request at a time,
// and synchronous file reads keep the port from the Python engine direct.

import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Conversation, Format, SessionSummary } from '../model.js';
import { refOf, removePrefix } from '../model.js';
import { parseObject, type JsonObject } from './json.js';

export interface TranscriptSource {
  /** Store name: the format name for default stores, or a configured name. */
  readonly store: string;
  readonly format: Format;
  readonly displayName: string;
  /** The store's root directory. */
  readonly root: string;
  /** The store exists on this machine. */
  available(): boolean;
  /** Cheap summaries of every session in the store, every project. */
  listSessions(): SessionSummary[];
  /** The full conversation, subagents included. */
  load(summary: SessionSummary): Conversation;
}

/** Options every source constructor accepts. Both default to the format's default store. */
export interface SourceOptions {
  store?: string;
  root?: string;
}

export class SessionNotFound extends Error {
  override name = 'SessionNotFound';
}

/** `$CHAT_EXPORT_HOME` (tests use it to fake the home directory), else the real home. */
export function home(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHAT_EXPORT_HOME || homedir();
}

/** `$XDG_CACHE_HOME`, else `<home>/.cache`. */
export function cacheHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_CACHE_HOME || `${home(env)}/.cache`;
}

/**
 * Resolves `<store>:<id prefix>` (or a bare id prefix) to one session. A `sess_` prefix on the
 * id is optional. Throws `SessionNotFound` when nothing or more than one session matches.
 */
export function findSession(
  ref: string,
  sources: readonly TranscriptSource[],
): { source: TranscriptSource; summary: SessionSummary } {
  const colon = ref.lastIndexOf(':');
  const store = colon >= 0 ? ref.slice(0, colon) : '';
  const prefix = removePrefix(colon >= 0 ? ref.slice(colon + 1) : ref, 'sess_');
  if (prefix === '') throw new SessionNotFound(`empty session reference '${ref}'`);
  const matches: { source: TranscriptSource; summary: SessionSummary }[] = [];
  for (const source of sources) {
    if (store && source.store !== store) continue;
    for (const summary of source.listSessions()) {
      if (removePrefix(summary.sessionId, 'sess_').startsWith(prefix)) {
        matches.push({ source, summary });
      }
    }
  }
  const [first] = matches;
  if (first === undefined) throw new SessionNotFound(`no session matches '${ref}'`);
  if (matches.length > 1) {
    const refs = matches
      .slice(0, 5)
      .map((m) => refOf(m.summary))
      .join(', ');
    throw new SessionNotFound(`'${ref}' is ambiguous: ${refs}`);
  }
  return first;
}

// ---------------------------------------------------------------------------------------------
// JSON and JSONL

/** The parsed JSON in a file, or undefined when it's missing or malformed. */
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Counts of what `iterJsonl` dropped, for the real-data canaries. */
export interface JsonlStats {
  malformed: number;
  skipped: number;
}

const NEWLINE = 0x0a;

/** Splits a buffer into [start, end) line ranges, without the newline. Empty lines are dropped. */
export function* lineRanges(data: Uint8Array): Generator<[number, number]> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let start = 0;
  const n = buf.length;
  while (start < n) {
    let end = buf.indexOf(NEWLINE, start);
    if (end < 0) end = n;
    if (end > start) yield [start, end];
    start = end + 1;
  }
}

/**
 * Decoded JSON objects, one per line. Blank and malformed lines are skipped. `skip(head)` sees
 * the first 200 bytes of a line (as latin1 text, so it's cheap) and can drop it undecoded.
 */
export function* iterJsonl(
  file: string,
  options: { skip?: (head: string) => boolean; stats?: JsonlStats } = {},
): Generator<JsonObject> {
  let data: Buffer;
  try {
    data = readFileSync(file);
  } catch {
    return;
  }
  for (const [start, end] of lineRanges(data)) {
    let s = start;
    let e = end;
    while (s < e && isSpace(data[s])) s += 1;
    while (e > s && isSpace(data[e - 1])) e -= 1;
    if (s === e) continue;
    if (options.skip?.(data.toString('latin1', s, Math.min(e, s + 200)))) {
      if (options.stats) options.stats.skipped += 1;
      continue;
    }
    const obj = parseObject(data.toString('utf8', s, e));
    if (obj === undefined) {
      if (options.stats) options.stats.malformed += 1;
      continue;
    }
    yield obj;
  }
}

function isSpace(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a;
}

/**
 * A whole file in memory, with line helpers for the cheap index (DESIGN.md "Cheap session
 * indexing"). Node has no `mmap`; the title-token search reads the whole file anyway, so one
 * read is the cheapest option. `indexOf` on the buffer stands in for `memmem`.
 */
export class LoadedFile {
  readonly size: number;

  private constructor(readonly data: Buffer) {
    this.size = data.length;
  }

  static read(file: string): LoadedFile {
    return new LoadedFile(readFileSync(file));
  }

  static fromBuffer(data: Buffer): LoadedFile {
    return new LoadedFile(data);
  }

  lines(): Generator<[number, number]> {
    return lineRanges(this.data);
  }

  *linesReversed(): Generator<[number, number]> {
    let end = this.size;
    while (end > 0) {
      const start = end > 0 ? this.data.lastIndexOf(NEWLINE, end - 1) + 1 : 0;
      if (start < end) yield [start, end];
      end = start - 1;
    }
  }

  /** Line ranges containing `token`, each line at most once, in file order. */
  *linesContaining(token: string): Generator<[number, number]> {
    const needle = Buffer.from(token, 'utf8');
    let pos = 0;
    while (pos < this.size) {
      const hit = this.data.indexOf(needle, pos);
      if (hit < 0) return;
      const start = hit > 0 ? this.data.lastIndexOf(NEWLINE, hit - 1) + 1 : 0;
      let end = this.data.indexOf(NEWLINE, hit);
      if (end < 0) end = this.size;
      yield [start, end];
      pos = end + 1;
    }
  }

  contains(start: number, end: number, token: string): boolean {
    return this.data.subarray(start, end).indexOf(token, 0, 'utf8') >= 0;
  }

  text(start: number, end: number): string {
    return this.data.toString('utf8', start, end);
  }

  obj(start: number, end: number): JsonObject | undefined {
    return parseObject(this.text(start, end));
  }
}

/** The first `bytes` of a file (fewer if it's shorter), or undefined if it can't be read. */
export function readHead(file: string, bytes: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** `stat` that returns undefined instead of throwing. */
export function statOrUndefined(file: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}
