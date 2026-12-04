// Credential redaction over the normalized model, before rendering (docs/privacy.md "Scrubbing").
//
// Every text field is walked: user and assistant text, thinking, tool inputs (every JSON string
// value, keys included), tool results, completions, subagents, slash commands, notices, context
// and titles. Each match becomes `[redacted: <rule>]`, and per-rule counts are returned.
//
// Scrubbing targets credentials, not confidential-but-internal content. Images can't be scrubbed,
// so callers report image counts for the developer to check.

import type { AskQuestion, Block, Conversation, ToolResult, Turn } from './model.js';

export interface ScrubRule {
  name: string;
  regex: RegExp;
  /** The capture group replaced; 0 (the default) replaces the whole match. */
  group?: number;
}

export type RedactionCounts = Record<string, number>;

export const mark = (rule: string): string => `[redacted: ${rule}]`;

// Python's `\b` is Unicode-aware (letters and digits of any script are word characters) and JS's
// isn't, so the boundaries are spelled out to keep redaction counts identical to the Python engine.
const W = String.raw`[\p{L}\p{N}_]`;
const START = `(?<!${W})`; // `\b` before a word character
const END = `(?!${W})`; // `\b` after a word character

const SECRET_KEYS = String.raw`aws_secret_access_key|secret_?access_?key|aws_session_token|session_?token|aws_security_token`;

const rx = (source: string, flags = ''): RegExp => new RegExp(source, `gdu${flags}`);

/**
 * The built-in rules. Order matters: whole blocks and specific shapes come first, so a JWT inside
 * a Bearer header is counted once, as a JWT.
 */
export const BUILT_IN_RULES: readonly ScrubRule[] = [
  {
    name: 'private-key',
    regex: rx(
      String.raw`-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----`,
    ),
  },
  {
    name: 'jwt',
    regex: rx(String.raw`${START}eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*`),
  },
  { name: 'aws-access-key', regex: rx(String.raw`${START}(?:AKIA|ASIA)[0-9A-Z]{16}${END}`) },
  // key=value, key: value, "Key": "value", export KEY=value (quotes optional)
  {
    name: 'aws-secret',
    regex: rx(
      String.raw`(?:${START}|_)(?:${SECRET_KEYS})${END}["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{16,})`,
      'i',
    ),
    group: 1,
  },
  {
    name: 'presigned-url',
    regex: rx(
      String.raw`(?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=([^&\s"'<>]+)`,
      'i',
    ),
    group: 1,
  },
  {
    name: 'auth-header',
    regex: rx(String.raw`${START}(?:Authorization|X-Amz-Security-Token)\s*:\s*([^\r\n"'\\]+)`, 'i'),
    group: 1,
  },
  {
    name: 'bearer-token',
    regex: rx(String.raw`${START}Bearer\s+([A-Za-z0-9._~+/=-]{8,})`),
    group: 1,
  },
  {
    name: 'cookie',
    regex: rx(String.raw`${START}(?:Set-Cookie|Cookie)\s*:\s*([^\r\n"'\\]+)`, 'i'),
    group: 1,
  },
];

/** Adds the `g` and `d` flags the scrubber needs, so injected rules can be written plainly. */
function prepared(rule: ScrubRule): Required<ScrubRule> {
  const missing = ['g', 'd'].filter((f) => !rule.regex.flags.includes(f)).join('');
  const regex = missing ? new RegExp(rule.regex.source, rule.regex.flags + missing) : rule.regex;
  return { name: rule.name, regex, group: rule.group ?? 0 };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export class Scrubber {
  readonly rules: readonly Required<ScrubRule>[];
  readonly counts = new Map<string, number>();

  constructor(rules: readonly ScrubRule[] = BUILT_IN_RULES) {
    this.rules = rules.map(prepared);
  }

  text(value: string): string {
    if (!value) return value;
    for (const rule of this.rules) value = this.apply(rule, value);
    return value;
  }

  /** Python's `re.sub` with a replacer: matches are left alone when already redacted or blank. */
  private apply(rule: Required<ScrubRule>, value: string): string {
    const replacement = mark(rule.name);
    let out = '';
    let last = 0;
    for (const m of value.matchAll(rule.regex)) {
      const target = m[rule.group];
      const span = m.indices?.[rule.group];
      if (!target || !span || target.includes('[redacted:') || target.trim() === '') continue;
      this.counts.set(rule.name, (this.counts.get(rule.name) ?? 0) + 1);
      out += value.slice(last, span[0]) + replacement;
      last = span[1];
    }
    return out + value.slice(last);
  }

  optional(value: string | undefined): string | undefined {
    return value ? this.text(value) : value;
  }

  /** Every string in decoded JSON, object keys included. */
  json(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) return value.map((v) => this.json(v));
    if (isPlainObject(value)) {
      // fromEntries defines own properties, so a "__proto__" key stays a plain key.
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [this.text(k), this.json(v)]),
      );
    }
    return value;
  }

  /** The counts so far, sorted by rule name. */
  sortedCounts(): RedactionCounts {
    return Object.fromEntries([...this.counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  // Model walk ----------------------------------------------------------------------------

  conversation(c: Conversation): Conversation {
    c.title = this.text(c.title);
    // Paths and the branch show in the header, the "Edited N files" lines and the manifest, so
    // a user pattern aimed at, say, an internal hostname in a path must reach them too.
    setOptional(c, 'cwd', this.optional(c.cwd));
    setOptional(c, 'gitBranch', this.optional(c.gitBranch));
    c.paths = c.paths.map((p) => this.text(p));
    this.turns(c.turns);
    return c;
  }

  turns(turns: Turn[]): void {
    for (const turn of turns) for (const block of turn.blocks) this.block(block);
  }

  block(block: Block): void {
    switch (block.kind) {
      case 'text':
      case 'thinking':
      case 'notice':
        block.text = this.text(block.text);
        break;
      case 'toolUse':
        block.input = this.json(block.input);
        setOptional(block, 'title', this.optional(block.title));
        setOptional(block, 'approvalReason', this.optional(block.approvalReason));
        block.filesWritten = block.filesWritten.map((p) => this.text(p));
        if (block.result !== undefined) this.result(block.result);
        break;
      case 'toolResult':
        this.result(block);
        break;
      case 'slashCommand':
        block.args = this.text(block.args);
        setOptional(block, 'output', this.optional(block.output));
        break;
      case 'compaction':
        setOptional(block, 'summary', this.optional(block.summary));
        break;
      case 'context':
        block.title = this.text(block.title);
        setOptional(block, 'detail', this.optional(block.detail));
        break;
      case 'ask':
        for (const q of block.questions) this.question(q);
        break;
      case 'plan':
        block.plan = this.text(block.plan);
        setOptional(block, 'reason', this.optional(block.reason));
        break;
      case 'image':
        break; // can't be scrubbed; callers report image counts instead
    }
  }

  question(q: AskQuestion): void {
    q.text = this.text(q.text);
    setOptional(q, 'header', this.optional(q.header));
    setOptional(q, 'answer', this.optional(q.answer));
    setOptional(q, 'other', this.optional(q.other));
    setOptional(q, 'notes', this.optional(q.notes));
    for (const o of q.options) {
      o.label = this.text(o.label);
      setOptional(o, 'description', this.optional(o.description));
      setOptional(o, 'preview', this.optional(o.preview));
      setOptional(o, 'subOptionsLabel', this.optional(o.subOptionsLabel));
      for (const s of o.subOptions ?? []) {
        s.label = this.text(s.label);
        setOptional(s, 'description', this.optional(s.description));
      }
    }
  }

  result(result: ToolResult): void {
    for (const inner of result.content) this.block(inner);
    for (const c of result.completions) {
      setOptional(c, 'summary', this.optional(c.summary));
      setOptional(c, 'result', this.optional(c.result));
    }
    if (result.subagent !== undefined) {
      setOptional(result.subagent, 'description', this.optional(result.subagent.description));
      this.conversation(result.subagent.conversation);
    }
  }
}

/** Writes an optional field without turning an absent one into `undefined`. */
function setOptional<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  if (value !== undefined) target[key] = value;
}

/** Redacts in place; returns per-rule counts, sorted by rule name. */
export function scrub(
  conversation: Conversation,
  rules: readonly ScrubRule[] = BUILT_IN_RULES,
): RedactionCounts {
  const s = new Scrubber(rules);
  s.conversation(conversation);
  return s.sortedCounts();
}
