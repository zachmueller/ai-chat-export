// Helpers shared by the sources. They reproduce the Python engine's semantics where JavaScript
// differs: truthiness, `os.path.normpath`, and lenient-but-not-forgiving base64. Also the check
// that an id from a transcript is safe to use as a file name.

import { closeSync, openSync, readSync } from 'node:fs';
import { posix } from 'node:path';

/** Python truthiness for a JSON value: null, false, 0, "", [] and {} are falsy. */
export function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

/** A record type as Python's `str()` spells it, for the unknown-type counters. */
export function typeName(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return JSON.stringify(value) ?? String(value);
}

export function countUnknown(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/**
 * Python's `posixpath.normpath`: `posix.normalize` without the trailing slash, keeping a
 * leading `//` (but not `///`).
 */
export function normpath(value: string): string {
  if (value === '') return '.';
  let out = posix.normalize(value);
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  if (value.startsWith('//') && !value.startsWith('///')) out = `/${out}`;
  return out;
}

/** A relative `file` joined onto `base` and normalized; absolute paths (or no base) unchanged. */
export function resolveAgainst(file: string, base: string | undefined): string {
  if (!file.startsWith('/') && base) return normpath(posix.join(base, file));
  return file;
}

// Alphabet value per char code, -1 for anything else.
const B64_VALUES = new Int8Array(128).fill(-1);
[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].forEach((ch, i) => {
  B64_VALUES[ch.charCodeAt(0)] = i;
});

/**
 * Python's `base64.b64decode(text, validate=False)`: characters outside the alphabet are
 * skipped, a complete pad sequence ends the data, and non-ASCII text or a bad length is an error
 * (undefined). `Buffer.from(text, 'base64')` would silently decode broken data instead.
 */
export function b64decode(textValue: string): Uint8Array | undefined {
  const out = new Uint8Array(Math.ceil((textValue.length * 3) / 4));
  let n = 0;
  let quad = 0;
  let pads = 0;
  let left = 0;
  for (let i = 0; i < textValue.length; i += 1) {
    const code = textValue.charCodeAt(i);
    if (code > 0x7f) return undefined;
    if (code === 0x3d /* = */) {
      // CPython counts a pad only after two data characters of the quad.
      if (quad >= 2) {
        pads += 1;
        if (quad + pads >= 4) return out.slice(0, n);
      }
      continue;
    }
    const v = B64_VALUES[code] ?? -1;
    if (v < 0) continue;
    pads = 0;
    if (quad === 1) out[n++] = (left << 2) | (v >> 4);
    else if (quad === 2) out[n++] = (left << 4) | (v >> 2);
    else if (quad === 3) out[n++] = (left << 6) | v;
    left = quad === 1 ? v & 0x0f : quad === 2 ? v & 0x03 : v;
    quad = (quad + 1) % 4;
  }
  return quad === 0 ? out.slice(0, n) : undefined;
}

/**
 * Lines of a file (newline excluded), read in chunks so a caller that stops early doesn't read
 * the rest. Listing needs only the first prompt, which is near the top of a long log.
 */
export function* readLines(file: string, chunkSize = 64 * 1024): Generator<Buffer> {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return;
  }
  try {
    let parts: Buffer[] = []; // the current line so far, across chunks
    for (;;) {
      const buf = Buffer.allocUnsafe(chunkSize);
      let n: number;
      try {
        n = readSync(fd, buf, 0, chunkSize, null);
      } catch {
        return;
      }
      if (n === 0) break;
      const chunk = buf.subarray(0, n);
      let start = 0;
      for (let end = chunk.indexOf(0x0a); end >= 0; end = chunk.indexOf(0x0a, start)) {
        parts.push(chunk.subarray(start, end));
        yield Buffer.concat(parts);
        parts = [];
        start = end + 1;
      }
      if (start < n) parts.push(chunk.subarray(start));
    }
    if (parts.length > 0) yield Buffer.concat(parts);
  } finally {
    closeSync(fd);
  }
}

/** Copies `obj` without its undefined-valued keys, so optional fields are absent. */
export function withoutUndefined<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) if (value !== undefined) out[key] = value;
  return out as T;
}

/**
 * An id taken from a transcript that will become part of a file name must be one plain path
 * component: no separators and no `..`, so a crafted id can't open a file elsewhere.
 */
export function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.includes('..');
}
