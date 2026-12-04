// Text matching for search (docs/search.md "Text"): every term must appear (AND), quoted
// phrases match as a unit, and matching ignores case and accents. There's no regex and no
// relevance scoring; the calling agent is the semantic layer.
import {
  collapseWhitespace,
  decisionStrings,
  isHumanTurn,
  type Block,
  type Conversation,
  type SessionSummary,
  type ToolResult,
  type Turn,
} from '../model.js';

export type Scope = 'user' | 'all';
export type Field = 'title' | 'first_prompt' | 'user_turns' | 'assistant' | 'tools';

export interface TextMatch {
  hits: number;
  where: Partial<Record<Field, number>>;
  /** About 120 characters around the first hit in user text; absent if every hit is elsewhere. */
  snippet?: string;
}

const COMBINING = /\p{M}/u;

/** One code point, normalized: NFKD, combining marks removed, lowercased, ß as ss. */
function foldChar(ch: string): string {
  let out = '';
  for (const c of ch.normalize('NFKD')) if (!COMBINING.test(c)) out += c;
  return out.toLocaleLowerCase('und').replace(/ß/g, 'ss');
}

/** The normalized form used for matching: folded and whitespace-collapsed. */
export function normalize(value: string): string {
  // Whole-string native operations, so this stays fast on megabytes of tool output.
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase('und')
    .replace(/ß/g, 'ss')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Folds a string and records, for each output unit, the index of the source code point. */
function fold(value: string): { text: string; origin: number[] } {
  let text = '';
  const origin: number[] = [];
  let i = 0;
  for (const ch of value) {
    const f = foldChar(ch);
    text += f;
    for (let k = 0; k < f.length; k += 1) origin.push(i);
    i += ch.length;
  }
  return { text, origin };
}

/** Terms from a query: words, and "quoted phrases" as one term. Normalized; empty ones dropped. */
export function parseQuery(query: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(query); m !== null; m = re.exec(query)) {
    const term = normalize(m[1] ?? m[2] ?? '');
    if (term && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

function countIn(haystack: string, needle: string): number {
  let n = 0;
  for (
    let at = haystack.indexOf(needle);
    at >= 0;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    n += 1;
  }
  return n;
}

interface Piece {
  field: Field;
  text: string;
}

/** The searchable text of a session, by field, in reading order. */
export function pieces(summary: SessionSummary, c: Conversation, scope: Scope): Piece[] {
  const out: Piece[] = [{ field: 'title', text: c.title }];
  if (summary.firstPrompt) out.push({ field: 'first_prompt', text: summary.firstPrompt });
  for (const turn of c.turns) {
    if (isHumanTurn(turn)) {
      for (const b of turn.blocks)
        if (b.kind === 'text') out.push({ field: 'user_turns', text: b.text });
      if (scope === 'all')
        for (const b of turn.blocks) if (b.kind === 'toolResult') agentPieces(b, out);
    } else if (scope === 'all') {
      for (const b of turn.blocks) agentPieces(b, out);
    }
  }
  return out;
}

function agentPieces(block: Block, out: Piece[]): void {
  switch (block.kind) {
    case 'text':
    case 'thinking':
    case 'notice':
      out.push({ field: 'assistant', text: block.text });
      break;
    case 'toolUse':
      if (block.title) out.push({ field: 'tools', text: block.title });
      for (const s of jsonStrings(block.input)) out.push({ field: 'tools', text: s });
      if (block.result) resultPieces(block.result, out);
      break;
    case 'toolResult':
      resultPieces(block, out);
      break;
    case 'slashCommand':
      out.push({ field: 'tools', text: `${block.name} ${block.args} ${block.output ?? ''}` });
      break;
    case 'compaction':
      if (block.summary) out.push({ field: 'assistant', text: block.summary });
      break;
    case 'ask':
    case 'plan':
      // Where the tool call's input and result went before these had their own kinds.
      for (const s of decisionStrings(block)) out.push({ field: 'tools', text: s });
      break;
    case 'context':
    case 'image':
      break;
  }
}

function resultPieces(result: ToolResult, out: Piece[]): void {
  for (const b of result.content) if (b.kind === 'text') out.push({ field: 'tools', text: b.text });
  for (const c of result.completions) {
    if (c.summary) out.push({ field: 'tools', text: c.summary });
    if (c.result) out.push({ field: 'tools', text: c.result });
  }
  if (result.subagent) {
    for (const turn of result.subagent.conversation.turns as Turn[]) {
      for (const b of turn.blocks) agentPieces(b, out);
    }
  }
}

function* jsonStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const v of value) yield* jsonStrings(v);
  else if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) yield* jsonStrings(v);
  }
}

const SNIPPET = 120;
const USER_FIELDS: readonly Field[] = ['title', 'first_prompt', 'user_turns'];

/** Matches `terms` (from `parseQuery`) against a session; undefined unless every term appears. */
export function matchSession(
  summary: SessionSummary,
  c: Conversation,
  terms: readonly string[],
  scope: Scope,
): TextMatch | undefined {
  if (terms.length === 0) return undefined;
  const found = new Set<string>();
  const where: Partial<Record<Field, number>> = {};
  let hits = 0;
  let snippet: string | undefined;
  for (const piece of pieces(summary, c, scope)) {
    const normal = normalize(piece.text);
    let pieceHits = 0;
    for (const term of terms) {
      const n = countIn(normal, term);
      if (n === 0) continue;
      found.add(term);
      pieceHits += n;
    }
    if (pieceHits === 0) continue;
    hits += pieceHits;
    where[piece.field] = (where[piece.field] ?? 0) + pieceHits;
    if (snippet === undefined && USER_FIELDS.includes(piece.field)) {
      snippet = snippetOf(piece.text, terms);
    }
  }
  if (found.size < terms.length) return undefined;
  const match: TextMatch = { hits, where };
  if (snippet !== undefined) match.snippet = snippet;
  return match;
}

/**
 * The text around the earliest hit of any term, cut from the original text. Folding with a
 * position map is slow, so it runs only on the one piece the snippet comes from.
 */
function snippetOf(text: string, terms: readonly string[]): string {
  const original = collapseWhitespace(text);
  const folded = fold(original);
  let first = -1;
  let len = 0;
  for (const term of terms) {
    const at = folded.text.indexOf(term);
    if (at >= 0 && (first < 0 || at < first)) {
      first = at;
      len = term.length;
    }
  }
  // Context-sensitive lowercasing (a final sigma, say) can differ per character; fall back to
  // the start of the piece rather than guess.
  if (first < 0) return around(original, 0, 0);
  return around(original, folded.origin[first] ?? 0, folded.origin[first + len - 1] ?? 0);
}

/** About SNIPPET code points of `text` around [start, end], with "…" where it was cut. */
function around(text: string, start: number, end: number): string {
  const chars = Array.from(text);
  // Convert UTF-16 indexes to code point indexes.
  const cp = (unit: number) => Array.from(text.slice(0, unit)).length;
  const s = cp(start);
  const e = cp(end) + 1;
  const pad = Math.max(0, Math.floor((SNIPPET - (e - s)) / 2));
  const from = Math.max(0, Math.min(s - pad, chars.length - SNIPPET));
  const to = Math.min(chars.length, Math.max(e + pad, from + SNIPPET));
  return `${from > 0 ? '…' : ''}${chars.slice(from, to).join('').trim()}${to < chars.length ? '…' : ''}`;
}
