// Date and duration forms for search (docs/search.md "Dates").

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;

export const DATE_FORMS =
  'an ISO date (2026-11-20), an ISO date-time (2026-11-20T09:30, optionally with Z or +13:00), ' +
  'a duration before now (30m, 48h, 7d, 2w), or now, today or yesterday';

export class DateError extends Error {
  override name = 'DateError';
}

/** `30m`, `48h`, `7d`, `2w` (decimals allowed) as milliseconds, or undefined if not a duration. */
export function parseDuration(text: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([mhdw])\s*$/i.exec(text);
  if (!m) return undefined;
  const unit = (m[2] as string).toLowerCase() as keyof typeof UNIT_MS;
  return Number(m[1]) * UNIT_MS[unit];
}

function localDay(year: number, month: number, day: number, end: boolean): Date | undefined {
  const d = end
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  // Reject rollovers such as 2026-02-31.
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day
    ? d
    : undefined;
}

/**
 * Parses one bound of a time window. A date (or `today`/`yesterday`) means local midnight, or
 * the end of that day when `bound` is `until`. Throws `DateError` listing the accepted forms.
 */
export function parseBound(text: string, bound: 'since' | 'until', now: Date): Date {
  const t = text.trim();
  const lower = t.toLowerCase();
  const end = bound === 'until';
  if (lower === 'now') return new Date(now);
  if (lower === 'today' || lower === 'yesterday') {
    const ref = new Date(now);
    if (lower === 'yesterday') ref.setDate(ref.getDate() - 1);
    return localDay(ref.getFullYear(), ref.getMonth() + 1, ref.getDate(), end) as Date;
  }
  const ms = parseDuration(t);
  if (ms !== undefined) return new Date(now.getTime() - ms);
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (date) {
    const d = localDay(Number(date[1]), Number(date[2]), Number(date[3]), end);
    if (d) return d;
  }
  // Date-times without an offset are local time in JavaScript, which is what's wanted here.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(t)) {
    const d = new Date(t.length === 16 ? `${t}:00` : t);
    if (!Number.isNaN(d.getTime())) return d;
  }
  throw new DateError(`can't read ${bound} '${text}'; use ${DATE_FORMS}`);
}
