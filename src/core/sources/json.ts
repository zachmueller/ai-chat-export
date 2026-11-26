// Narrowing helpers for untrusted JSON. Transcript records are private formats that drift, so
// sources read every field through these instead of trusting shapes.

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const asObject = (value: unknown): JsonObject | undefined =>
  isObject(value) ? value : undefined;

export const asArray = (value: unknown): unknown[] | undefined =>
  Array.isArray(value) ? value : undefined;

export const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** A finite number. Booleans are not numbers (unlike Python, where `True == 1`). */
export const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

/** `obj[key]` when `obj` is an object; undefined otherwise. Chain with the `as*` helpers. */
export function field(obj: unknown, key: string): unknown {
  return isObject(obj) ? obj[key] : undefined;
}

/** Walks `obj[k1][k2]...`, stopping at the first non-object. */
export function path(obj: unknown, ...keys: string[]): unknown {
  let cur: unknown = obj;
  for (const key of keys) {
    if (!isObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Parses one JSON object; anything else (arrays, scalars, malformed text) gives undefined. */
export function parseObject(textValue: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(textValue);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
