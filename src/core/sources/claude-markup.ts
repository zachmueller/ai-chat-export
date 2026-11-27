// Content Claude Code injects into `user` messages and tool results (docs/transcript-formats.md
// "Harness-injected user messages"). This is the one place that lists those tags, so extend it
// here.

import type { Context } from '../model.js';
import { context } from '../model.js';

export const STRIPPED_TAGS = ['system-reminder', 'local-command-caveat', 'fork-boilerplate'];
export const IDE_TAGS = ['ide_opened_file', 'ide_selection'];

export type Classified =
  | { kind: 'empty' }
  | { kind: 'prompt'; text: string }
  | { kind: 'slash'; name: string; args: string }
  | { kind: 'output'; text: string }
  | { kind: 'notification'; text: string };

/** What a user text block is, once injected spans and leading IDE context are removed. */
export function classify(raw: string): Classified {
  const value = splitIdeContext(stripInjectedSpans(raw))[1].trim();
  if (!value) return { kind: 'empty' };
  if (value.startsWith('<task-notification>')) return { kind: 'notification', text: value };
  if (value.startsWith('<local-command-stdout>')) {
    return { kind: 'output', text: innerText('local-command-stdout', value) ?? '' };
  }
  if (value.startsWith('<command-name>') || value.startsWith('<command-message>')) {
    const name = innerText('command-name', value);
    if (name !== undefined) {
      return { kind: 'slash', name, args: innerText('command-args', value) ?? '' };
    }
  }
  return { kind: 'prompt', text: value };
}

/** Every `tags` span removed. An unterminated span is left as is. */
export function stripInjectedSpans(value: string, tags: readonly string[] = STRIPPED_TAGS): string {
  let out = value;
  for (const tag of tags) {
    const open = `<${tag}>`;
    const close = `</${tag}>`;
    let start = 0;
    for (;;) {
      const o = out.indexOf(open, start);
      if (o < 0) break;
      const c = out.indexOf(close, o + open.length);
      if (c < 0) break;
      out = out.slice(0, o) + out.slice(c + close.length);
      start = o;
    }
  }
  return out;
}

/** IDE context spans split off the start of `value`. Spans further in are left alone. */
export function splitIdeContext(value: string): [Context[], string] {
  const contexts: Context[] = [];
  let rest = value;
  for (;;) {
    const trimmed = rest.trimStart();
    const tag = IDE_TAGS.find((t) => trimmed.startsWith(`<${t}>`));
    if (tag === undefined) break;
    const close = trimmed.indexOf(`</${tag}>`);
    if (close < 0) break;
    const inner = trimmed.slice(tag.length + 2, close).trim();
    contexts.push(tag === 'ide_selection' ? selection(inner) : openedFile(inner));
    rest = trimmed.slice(close + tag.length + 3);
  }
  return [contexts, rest];
}

// Matched on the IDE extension's wording; anything else falls back to the whole text.
const UNRELATED = 'This may or may not be related to the current task.';
const OPENED = /^The user opened the file (.+?) in the IDE\./;
const SELECTED = /^The user selected the lines (\d+) to (\d+) from (.+?):\n/;

function openedFile(value: string): Context {
  const m = OPENED.exec(value);
  if (m) return context(`Opened in the IDE: ${m[1] ?? ''}`);
  return context('IDE context', value);
}

function selection(value: string): Context {
  const m = SELECTED.exec(value);
  if (!m) return context('IDE selection', value);
  let lines = value.slice(m.index + m[0].length);
  if (lines.endsWith(UNRELATED)) lines = lines.slice(0, -UNRELATED.length);
  const [, a = '', b = '', file = ''] = m;
  const span = a === b ? `line ${a}` : `lines ${a}–${b}`;
  return context(`Selected in the IDE: ${span} of ${file}`, lines.replace(/^\n+|\n+$/g, ''));
}

/** Trimmed contents of the first `<tag>…</tag>`. */
export function innerText(tag: string, value: string): string | undefined {
  const o = value.indexOf(`<${tag}>`);
  if (o < 0) return undefined;
  const start = o + tag.length + 2;
  const c = value.indexOf(`</${tag}>`, start);
  if (c < 0) return undefined;
  return value.slice(start, c).trim();
}

export interface PersistedOutput {
  size?: string;
  path?: string;
  preview: string;
}

const PERSISTED_HEAD = /^Output too large \(([^)\n]+)\)\. Full output saved to: (.+)$/m;
const PREVIEW_HEAD = /^Preview \([^)\n]*\):\n/m;

/** A result wholly wrapped in `<persisted-output>`. A result that only mentions the tag is left
 * alone. */
export function parsePersisted(value: string): PersistedOutput | undefined {
  const trimmed = value.trim();
  if (!(trimmed.startsWith('<persisted-output>') && trimmed.endsWith('</persisted-output>'))) {
    return undefined;
  }
  const inner = innerText('persisted-output', trimmed);
  if (inner === undefined) return undefined;
  const out: PersistedOutput = { preview: inner };
  const m = PERSISTED_HEAD.exec(inner);
  if (m) {
    out.size = m[1] ?? '';
    out.path = (m[2] ?? '').trim();
  }
  const h = PREVIEW_HEAD.exec(inner);
  if (h) out.preview = inner.slice(h.index + h[0].length);
  return out;
}

export interface TaskNotification {
  taskId?: string;
  toolUseId?: string;
  status?: string;
  summary?: string;
  result?: string;
  event?: string;
}

/** The timeline text for a notification that belongs to no tool call. */
export function eventText(n: TaskNotification): string {
  return n.summary || n.event || n.result || 'Task notification';
}

/** The children of a `<task-notification>`. Empty tags count as absent. */
export function parseNotification(value: string): TaskNotification {
  const out: TaskNotification = {};
  const tags = [
    ['taskId', 'task-id'],
    ['toolUseId', 'tool-use-id'],
    ['status', 'status'],
    ['summary', 'summary'],
    ['result', 'result'],
    ['event', 'event'],
  ] as const;
  for (const [key, tag] of tags) {
    const inner = innerText(tag, value);
    if (inner) out[key] = inner;
  }
  return out;
}
