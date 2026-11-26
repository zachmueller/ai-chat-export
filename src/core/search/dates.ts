// Date and duration forms for search (DESIGN.md "Dates"). Phase 3 needs durations for the
// config's `pad`; Phase 4 adds the date forms.

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;

/** `30m`, `48h`, `7d`, `2w` (decimals allowed) as milliseconds, or undefined if not a duration. */
export function parseDuration(text: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([mhdw])\s*$/i.exec(text);
  if (!m) return undefined;
  const unit = (m[2] as string).toLowerCase() as keyof typeof UNIT_MS;
  return Number(m[1]) * UNIT_MS[unit];
}
