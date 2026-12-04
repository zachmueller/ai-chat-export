// Conversation to one self-contained HTML document, laid out user-first (docs/usage.md "What an
// export looks like").
//
// Safety rules: one file, inline CSS, images as `data:` URIs, no JavaScript (collapsing is
// `<details>`), a CSP `<meta>`, and every piece of transcript text escaped.
//
// Layout: header, a numbered prompt outline, then each human turn full width and expanded. Each
// agent loop (everything between two human turns) shows its final assistant text expanded; the
// work before it sits in one collapsed "Agent work" `<details>`. Compaction markers,
// interruptions, task events and approvals always show. So does every decision the human made
// inside a loop: a question they answered, a plan they approved or rejected, a tool call they
// denied, an "always" permission choice. Questions and plans are also listed in the outline.

import type {
  Ask,
  AskOption,
  AskQuestion,
  Block,
  Compaction,
  Conversation,
  Decision,
  Format,
  Image,
  Notice,
  NoticeKind,
  PlanDecision,
  SavedOutput,
  Subagent,
  TaskCompletion,
  ToolResult,
  ToolUse,
  Turn,
} from '../model.js';
import {
  FORMAT_NAMES,
  answerLine,
  decisionLine,
  isDecision,
  iterBlocks,
  numberedPrompts,
  prettyJson,
  truncate,
} from '../model.js';
import { VERSION } from '../version.js';
import { escape, render as markdown } from './markdown.js';
import { CSS } from './styles.js';
import { oneLine } from './tool-summary.js';

export const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
/** SVG can carry script, so only raster types are embedded. */
export const EMBEDDABLE_IMAGES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];
const SUBAGENT_TOOLS = new Set(['Agent', 'Task', 'invoke_sub_agent']);
const ALWAYS_VISIBLE = new Set<NoticeKind>([
  'interrupted',
  'taskEvent',
  'commandOutput',
  'approval',
]);
const OUTLINE_LIMIT = 140;
const GENERATOR = 'ai-chat-export';

export interface RenderOptions {
  includeThinking: boolean;
  includeSubagents: boolean;
  truncateToolOutput: boolean;
  toolOutputLineLimit: number;
  truncatedCharacterLimit: number;
  /** API errors and retries. */
  includeSystemNotices: boolean;
  maxImageBytes: number;
}

export const DEFAULT_RENDER_OPTIONS: Readonly<RenderOptions> = {
  includeThinking: true,
  includeSubagents: true,
  truncateToolOutput: true,
  toolOutputLineLimit: 200,
  truncatedCharacterLimit: 100_000,
  includeSystemNotices: false,
  maxImageBytes: 2 * 1024 * 1024,
};

/** Shown in the header as a "Change" row when the session is exported as part of a change. */
export interface ChangeContext {
  /** How the change is named, e.g. a branch, a pull request, or a commit range. */
  label?: string;
  /** When the session overlaps the change's commit times. */
  overlap?: [Date, Date];
}

/** The display name of a format, or the raw value for one this version doesn't know. */
export function formatName(format: Format | string): string {
  return (FORMAT_NAMES as Partial<Record<string, string>>)[format] ?? format;
}

/** The process's IANA time zone, the default for rendered times. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export class HtmlRenderer {
  readonly options: RenderOptions;
  private readonly clock: Clock;

  /** Throws a RangeError for a time zone `Intl` doesn't know. */
  constructor(options: Partial<RenderOptions> = {}, timeZone: string = localTimeZone()) {
    // Options passed as `undefined` keep their defaults.
    const given = Object.entries(options).filter(([, v]) => v !== undefined);
    this.options = { ...DEFAULT_RENDER_OPTIONS, ...Object.fromEntries(given) };
    this.clock = new Clock(timeZone);
  }

  render(conversation: Conversation, change?: ChangeContext): string {
    return new Builder(this.options, this.clock, conversation).document(change);
  }
}

/** One-shot render with default options in the given (or local) time zone. */
export function renderHtml(
  conversation: Conversation,
  settings: { options?: Partial<RenderOptions>; timeZone?: string; change?: ChangeContext } = {},
): string {
  return new HtmlRenderer(settings.options, settings.timeZone).render(
    conversation,
    settings.change,
  );
}

/** One block in a loop's timeline, with the turn it came from. */
interface Entry {
  block: Block;
  turn: Turn;
}

class Builder {
  private readonly reference: Date | undefined;
  /** Top-level decisions, numbered from 1 for their `decision-<k>` ids. Not bundle contract. */
  private readonly decisionIds = new Map<Block, number>();

  constructor(
    private readonly o: RenderOptions,
    private readonly clock: Clock,
    private readonly c: Conversation,
  ) {
    this.reference = c.startedAt;
    for (const turn of c.turns) {
      for (const block of turn.blocks) {
        if (isDecision(block)) this.decisionIds.set(block, this.decisionIds.size + 1);
      }
    }
  }

  // Document ------------------------------------------------------------------------------

  document(change: ChangeContext | undefined): string {
    const title = escape(this.c.title);
    const prompts = numberedPrompts(this.c.turns);
    return (
      '<!DOCTYPE html>\n' +
      '<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n` +
      `<meta name="generator" content="${GENERATOR} ${VERSION}">\n` +
      `<title>${title}</title>\n<style>\n${CSS}</style>\n</head>\n<body>\n` +
      '<div class="container">\n' +
      this.header(change, prompts.length) +
      this.outline(prompts) +
      `<main class="messages">\n${this.topLevel(this.c.turns, prompts)}</main>\n` +
      `<footer class="conversation-footer">Exported with ${GENERATOR} ${VERSION} · ` +
      `${escape(formatName(this.c.format))} session <code>${escape(this.c.sessionId)}</code></footer>\n` +
      '</div>\n</body>\n</html>\n'
    );
  }

  header(change: ChangeContext | undefined, promptCount: number): string {
    const rows: [string, string][] = [['Harness', escape(formatName(this.c.format))]];
    const paths = this.projectPaths();
    if (paths.length > 0) {
      rows.push([
        paths.length === 1 ? 'Project' : 'Projects',
        paths.map((p) => `<code>${escape(p)}</code>`).join(', '),
      ]);
    }
    if (this.c.gitBranch) rows.push(['Branch', `<code>${escape(this.c.gitBranch)}</code>`]);
    const span = this.dateRange(this.c.startedAt, this.c.updatedAt);
    if (span) rows.push(['Date', span]);
    if (this.c.models.length > 0) {
      rows.push([
        this.c.models.length === 1 ? 'Model' : 'Models',
        this.c.models.map(escape).join(', '),
      ]);
    }
    if (this.c.totalCostUsd !== undefined) rows.push(['Cost', `$${fixed(this.c.totalCostUsd, 2)}`]);
    rows.push(['Prompts', String(promptCount)]);
    if (change !== undefined) rows.push(['Change', this.changeRow(change)]);
    const meta = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('\n');
    return (
      `<header class="conversation-header">\n<h1>${escape(this.c.title)}</h1>\n` +
      `<dl class="meta">\n${meta}\n</dl>\n</header>\n`
    );
  }

  changeRow(change: ChangeContext): string {
    const overlap = change.overlap
      ? `overlaps its commits ${this.dateRange(...change.overlap) ?? ''}`
      : 'no overlap with its commit times';
    if (change.label) return `${escape(change.label)} · ${overlap}`;
    return overlap.charAt(0).toUpperCase() + overlap.slice(1);
  }

  /** Each prompt, with the questions and plans the human answered in the loop after it. */
  outline(prompts: { n: number; turn: Turn }[]): string {
    if (prompts.length === 0 && this.decisionIds.size === 0) return '';
    const numbers = new Map(prompts.map(({ n, turn }) => [turn, n]));
    const before: Decision[] = [];
    const after = new Map<number, Decision[]>();
    let current: number | undefined;
    for (const turn of this.c.turns) {
      const n = numbers.get(turn);
      if (n !== undefined) current = n;
      for (const block of turn.blocks) {
        if (!isDecision(block)) continue;
        if (current === undefined) before.push(block);
        else after.set(current, [...(after.get(current) ?? []), block]);
      }
    }
    const items = prompts.map(
      ({ n, turn }) =>
        `<li><a href="#prompt-${n}">${escape(firstLine(turn))}</a>${this.outlineDecisions(after.get(n) ?? [])}</li>`,
    );
    const list = items.length > 0 ? `<ol>\n${items.join('\n')}\n</ol>\n` : '';
    return `<nav class="outline">\n<h2>Prompts</h2>\n${this.outlineDecisions(before)}${list}</nav>\n`;
  }

  outlineDecisions(decisions: Decision[]): string {
    if (decisions.length === 0) return '';
    const items = decisions.map((d) => {
      const line = escape(truncate(decisionLine(d), OUTLINE_LIMIT));
      return `<li><a href="#decision-${this.decisionIds.get(d) ?? 0}">${line}</a></li>`;
    });
    return `\n<ul class="outline-decisions">\n${items.join('\n')}\n</ul>`;
  }

  // Top level: human turns and agent loops ------------------------------------------------

  /** `prompts` is `numberedPrompts(turns)`: the `prompt-<n>` ids come from it (docs/bundles.md). */
  topLevel(turns: Turn[], prompts: { n: number; turn: Turn }[]): string {
    const numbers = new Map(prompts.map(({ n, turn }) => [turn, n]));
    const html: string[] = [];
    let loop: Turn[] = [];
    let lastHuman: Turn | undefined;
    for (const turn of turns) {
      const n = numbers.get(turn);
      if (n !== undefined) {
        html.push(this.loop(loop, lastHuman));
        loop = [];
        lastHuman = turn;
        html.push(this.humanTurn(turn, n));
      } else {
        loop.push(turn);
      }
    }
    html.push(this.loop(loop, lastHuman));
    return html.join('');
  }

  humanTurn(turn: Turn, n: number): string {
    const body = turn.blocks.map((b) => this.messageBlock(b)).join('');
    return (
      `<section class="turn-user" id="prompt-${n}">\n` +
      `<div class="message-role">User<span class="turn-number">#${n}</span>${this.timestamp(turn.timestamp)}</div>\n` +
      `${body}</section>\n`
    );
  }

  loop(turns: Turn[], after: Turn | undefined): string {
    if (turns.length === 0) return '';
    const timeline: Entry[] = turns.flatMap((turn) =>
      turn.blocks.map((block) => ({ block, turn })),
    );
    const final = timeline.findLastIndex(
      (e) => e.turn.role === 'assistant' && e.block.kind === 'text',
    );

    const out: string[] = [];
    const files = loopFiles(turns);
    if (files.length > 0) {
      const shown = files.map((p) => `<code>${escape(this.displayPath(p))}</code>`).join(', ');
      out.push(
        `<div class="loop-files">Edited ${files.length} file${files.length !== 1 ? 's' : ''}: ${shown}</div>\n`,
      );
    }

    const duration = loopDuration(after?.timestamp, turns);
    let chunk: Entry[] = [];
    let firstChunk = true;
    const flush = (): void => {
      const html = this.chunk(chunk, firstChunk ? duration : undefined);
      if (html) {
        out.push(html);
        firstChunk = false;
      }
      chunk = [];
    };

    timeline.forEach((entry, i) => {
      const block = entry.block;
      if (i === final) {
        flush();
        out.push(this.finalText(entry));
      } else if (isDecision(block)) {
        flush();
        out.push(this.decision(block, entry.turn.timestamp));
      } else if (block.kind === 'toolUse' && isVisibleApproval(block)) {
        // The call stays in agent work; the human's choice shows right after it.
        chunk.push(entry);
        flush();
        out.push(this.approvalRow(block));
      } else if (
        entry.turn.role === 'system' ||
        block.kind === 'compaction' ||
        block.kind === 'notice'
      ) {
        // API notices are dropped unless the option is on.
        if (this.visibleSystem(block)) {
          flush();
          out.push(this.systemBlock(block));
        }
      } else {
        chunk.push(entry);
      }
    });
    flush();
    if (out.length === 0) return '';
    return `<section class="loop">\n${out.join('')}</section>\n`;
  }

  visibleSystem(block: Block): boolean {
    if (block.kind === 'notice') {
      return ALWAYS_VISIBLE.has(block.notice) || this.o.includeSystemNotices;
    }
    return true;
  }

  chunk(chunk: Entry[], duration: number | undefined): string {
    const entries = chunk.filter((e) => this.renders(e.block));
    if (entries.length === 0) return '';
    const uses = entries.flatMap((e) => walkUses(e.block));
    const topUses = entries.flatMap((e) => (e.block.kind === 'toolUse' ? [e.block] : []));
    const texts = entries.filter((e) => e.block.kind === 'text').length;
    const files = new Set(uses.flatMap((u) => u.filesWritten));
    const subagents = topUses.filter(
      (u) => SUBAGENT_TOOLS.has(u.name) || u.result?.subagent !== undefined,
    ).length;
    const parts = ['Agent work'];
    if (topUses.length > 0) parts.push(plural(topUses.length, 'tool call'));
    if (texts > 0) parts.push(plural(texts, 'message'));
    if (files.size > 0) parts.push(`edited ${plural(files.size, 'file')}`);
    if (subagents > 0) parts.push(plural(subagents, 'subagent'));
    if (duration !== undefined) parts.push(formatDuration(duration));
    const body = entries.map((e) => this.workBlock(e.block)).join('');
    return details(escape(parts.join(' · ')), body, 'agent-work');
  }

  renders(block: Block): boolean {
    if (block.kind === 'thinking') return this.o.includeThinking && block.text.trim() !== '';
    return true;
  }

  finalText(entry: Entry): string {
    const text = entry.block.kind === 'text' ? entry.block.text : '';
    const model = entry.turn.model
      ? `<span class="message-model">${escape(entry.turn.model)}</span>`
      : '';
    return (
      '<section class="message message-assistant">\n' +
      `<div class="message-role">Assistant${model}${this.timestamp(entry.turn.timestamp)}</div>\n` +
      `<div class="message-content">\n${markdown(text)}</div>\n</section>\n`
    );
  }

  workBlock(block: Block): string {
    if (block.kind === 'text') {
      return `<div class="message-content work-text">\n${markdown(block.text)}</div>\n`;
    }
    return this.messageBlock(block);
  }

  // Nested conversations (subagents): plain Prompt and Assistant boxes --------------------

  flatTurns(turns: Turn[]): string {
    const html: string[] = [];
    let lastModel: string | undefined;
    let i = 0;
    while (i < turns.length) {
      const turn = turns[i] as Turn;
      if (turn.role === 'user') {
        const body = turn.blocks.map((b) => this.messageBlock(b)).join('');
        if (body)
          html.push(this.message('message-user', 'Prompt', undefined, turn.timestamp, body));
        i += 1;
      } else if (turn.role === 'system') {
        html.push(...turn.blocks.map((b) => this.systemBlock(b)));
        i += 1;
      } else {
        let end = i + 1;
        while (end < turns.length && turns[end]?.role === 'assistant') end += 1;
        const group = turns.slice(i, end);
        const model = turn.model;
        const body = group.flatMap((t) => t.blocks.map((b) => this.messageBlock(b))).join('');
        if (body) {
          const show = model && model !== lastModel ? model : undefined;
          html.push(this.message('message-assistant', 'Assistant', show, turn.timestamp, body));
        }
        lastModel = model || lastModel;
        i = end;
      }
    }
    return html.join('');
  }

  message(
    cls: string,
    role: string,
    detail: string | undefined,
    at: Date | undefined,
    body: string,
  ): string {
    const detailHtml = detail ? `<span class="message-model">${escape(detail)}</span>` : '';
    return (
      `<section class="message ${cls}">\n` +
      `<div class="message-role">${role}${detailHtml}${this.timestamp(at)}</div>\n${body}</section>\n`
    );
  }

  // Blocks --------------------------------------------------------------------------------

  messageBlock(block: Block): string {
    switch (block.kind) {
      case 'text':
        return `<div class="message-content">\n${markdown(block.text)}</div>\n`;
      case 'thinking': {
        if (!this.o.includeThinking) return '';
        const time = block.durationMs !== undefined ? seconds(block.durationMs) : undefined;
        if (block.text.trim() === '') {
          return `<div class="thinking-empty">${time ? `Thought for ${time}` : 'Thought'}</div>\n`;
        }
        const label = time ? `Thinking (${time})` : 'Thinking';
        return details(
          label,
          `<pre class="thinking-content">${escape(block.text)}</pre>\n`,
          'thinking',
        );
      }
      case 'image':
        return `<div class="message-content">${this.image(block)}</div>\n`;
      case 'toolUse':
        return this.toolUse(block);
      case 'toolResult':
        return this.orphanResult(block);
      case 'slashCommand': {
        const command = block.args ? `${block.name} ${block.args}` : block.name;
        let html = `<div class="slash-command"><code>${escape(command)}</code></div>\n`;
        if (block.output !== undefined) {
          html += details('Output', this.pre(block.output, 'tool-output'), 'command-output');
        }
        return html;
      }
      case 'context':
        if (!block.detail) return `<div class="context-note">${escape(block.title)}</div>\n`;
        return details(escape(block.title), this.pre(block.detail, 'tool-output'), 'context-note');
      case 'compaction':
      case 'notice':
        return this.systemBlock(block);
      case 'ask':
      case 'plan':
        return this.decision(block, undefined);
    }
  }

  // Human decisions -----------------------------------------------------------------------

  decision(block: Decision, at: Date | undefined): string {
    const k = this.decisionIds.get(block);
    const id = k !== undefined ? ` id="decision-${k}"` : '';
    const body = block.kind === 'ask' ? this.askBody(block) : this.planBody(block);
    const role = block.kind === 'ask' ? 'Agent asked' : 'Agent proposed a plan';
    return (
      `<section class="decision decision-${block.kind}"${id}>\n` +
      `<div class="decision-role">${role}${this.timestamp(at)}</div>\n${body}</section>\n`
    );
  }

  askBody(block: Ask): string {
    let html = block.questions.map((q) => this.question(q, block.outcome)).join('');
    if (block.outcome === 'dismissed') {
      html += answer('User dismissed the question', '');
    } else if (block.outcome === 'unanswered') {
      html += '<div class="tool-note">No answer was recorded.</div>\n';
    }
    return html;
  }

  question(q: AskQuestion, outcome: Ask['outcome']): string {
    let html = '<div class="ask-question">\n';
    if (q.header) html += `<div class="ask-header">${escape(q.header)}</div>\n`;
    html += `<div class="message-content ask-text">\n${markdown(q.text)}</div>\n`;
    const items = q.options.map((o) => this.option(o, q.multiSelect));
    if (q.other !== undefined) {
      items.push(
        `<li class="ask-option ask-chosen"><span class="ask-marker">${marker(q.multiSelect, true)}</span>` +
          `<span class="ask-label">Other: </span><span class="ask-typed">${escape(q.other)}</span>` +
          `<span class="ask-tag ask-tag-chosen">typed</span></li>`,
      );
    }
    if (items.length > 0) html += `<ul class="ask-options">\n${items.join('\n')}\n</ul>\n`;
    if (outcome === 'answered') {
      let detail = escape(answerLine(q) || '(no answer)');
      if (q.notes) detail += `<div class="decision-reason">Note: ${escape(q.notes)}</div>`;
      html += answer('User answered', detail);
    }
    return `${html}</div>\n`;
  }

  option(o: AskOption, multiSelect: boolean): string {
    const cls = o.chosen ? 'ask-option ask-chosen' : 'ask-option';
    let html = `<li class="${cls}"><span class="ask-marker">${marker(multiSelect, o.chosen)}</span><span class="ask-label">${escape(o.label)}</span>`;
    if (o.chosen) html += '<span class="ask-tag ask-tag-chosen">chosen</span>';
    if (o.recommended) html += '<span class="ask-tag">recommended</span>';
    if (o.description) html += `<div class="ask-description">${escape(o.description)}</div>`;
    if (o.preview) html += details('Preview', this.pre(o.preview, 'tool-output'), 'ask-preview');
    if (o.subOptions && o.subOptions.length > 0) {
      if (o.subOptionsLabel) {
        html += `<div class="ask-description">${escape(o.subOptionsLabel)}</div>`;
      }
      const subs = o.subOptions.map((s) => {
        const sc = s.chosen ? 'ask-option ask-chosen' : 'ask-option';
        let li = `<li class="${sc}"><span class="ask-marker">${marker(true, s.chosen)}</span><span class="ask-label">${escape(s.label)}</span>`;
        if (s.chosen) li += '<span class="ask-tag ask-tag-chosen">chosen</span>';
        if (s.description) li += `<div class="ask-description">${escape(s.description)}</div>`;
        return `${li}</li>`;
      });
      html += `<ul class="ask-options ask-suboptions">\n${subs.join('\n')}\n</ul>`;
    }
    return `${html}</li>`;
  }

  planBody(block: PlanDecision): string {
    let html = '';
    if (block.plan.trim()) {
      const words = block.plan.split(/\s+/u).filter(Boolean).length;
      html += details(
        `Proposed plan · ${plural(words, 'word')}`,
        `<div class="message-content">\n${markdown(block.plan)}</div>\n`,
        'plan-body',
      );
    }
    if (block.outcome === 'unanswered') {
      return `${html}<div class="tool-note">No answer was recorded.</div>\n`;
    }
    const reason = block.reason ? `<div class="decision-reason">${escape(block.reason)}</div>` : '';
    return html + answer(`User ${block.outcome} the plan`, reason);
  }

  /** A denied call, or an "always" permission choice, as one line after its call. */
  approvalRow(use: ToolUse): string {
    const words = APPROVAL_ROWS[use.approval?.toLowerCase() ?? ''] ?? 'User answered';
    const summary = oneLine(use);
    const what =
      `<code>${escape(use.name)}</code>` +
      (summary ? ` <span class="decision-summary">${escape(summary)}</span>` : '');
    const reason = use.approvalReason
      ? `<div class="decision-reason">${escape(use.approvalReason)}</div>`
      : '';
    return `<div class="decision-row"><span class="decision-label">${words}</span>${what}${reason}</div>\n`;
  }

  systemBlock(block: Block): string {
    if (block.kind === 'compaction') return this.compaction(block);
    if (block.kind === 'notice') return this.notice(block);
    return this.messageBlock(block);
  }

  compaction(block: Compaction): string {
    const how =
      block.trigger === 'auto' ? ' automatically' : block.trigger === 'manual' ? ' manually' : '';
    let html = `<div class="compaction">\n<div class="compaction-divider"><span>Context compacted${how}</span></div>\n`;
    if (block.summary) {
      html += details(
        'Summary given to the model',
        `<div class="message-content">\n${markdown(block.summary)}</div>\n`,
        'compaction-summary',
      );
    }
    return `${html}</div>\n`;
  }

  notice(block: Notice): string {
    switch (block.notice) {
      case 'apiError':
      case 'apiRetry':
        if (!this.o.includeSystemNotices) return '';
        return `<div class="notice notice-error">${escape(block.text)}</div>\n`;
      case 'interrupted':
        return `<div class="notice notice-interrupted">${escape(block.text.replace(/^[[\]]+|[[\]]+$/g, ''))}</div>\n`;
      case 'taskEvent':
        return `<div class="notice notice-task"><span class="notice-label">Task</span> ${escape(block.text)}</div>\n`;
      case 'approval':
        return `<div class="notice notice-approval">${escape(block.text)}</div>\n`;
      case 'commandOutput':
        return details(
          'Command output',
          this.pre(block.text, 'tool-output'),
          'notice command-output',
        );
    }
  }

  // Tools ---------------------------------------------------------------------------------

  toolUse(use: ToolUse): string {
    let body = '';
    if (!isEmptyInput(use.input)) {
      const input = typeof use.input === 'string' ? use.input : prettyJson(use.input);
      body += label('Input') + this.pre(input, 'tool-input');
    }
    if (use.approvalReason) {
      body += label('Reason given') + this.pre(use.approvalReason, 'tool-output');
    }
    if (use.result !== undefined) body += this.resultBody(use.result);
    else body += '<div class="tool-note">No result was recorded.</div>\n';
    const summary = oneLine(use);
    const summaryHtml = summary ? `<span class="tool-summary">${escape(summary)}</span>` : '';
    const approval = use.approval
      ? `<span class="tool-approval">${escape(approvalLabel(use.approval))}</span>`
      : '';
    const error = use.result?.isError ? ' tool-error' : '';
    const head = `<span class="tool-name">${escape(use.name)}</span>${summaryHtml}${approval}${statusBadge(use)}`;
    return details(head, body, `tool-call${error}`);
  }

  orphanResult(result: ToolResult): string {
    const head =
      '<span class="tool-name">Tool result</span><span class="tool-summary">for a call not in this conversation</span>';
    const error = result.isError ? ' tool-error' : '';
    return details(head, this.resultBody(result), `tool-call tool-orphan${error}`);
  }

  resultBody(result: ToolResult): string {
    let html = '';
    if (result.savedOutput !== undefined) {
      html += `<div class="tool-note">${savedNote(result.savedOutput)}</div>\n`;
    }
    if (result.content.length > 0) {
      html += label(result.isError ? 'Error' : 'Result');
      for (const block of result.content) {
        if (block.kind === 'text') html += this.pre(block.text, 'tool-output');
        else if (block.kind === 'image') html += `<div>${this.image(block)}</div>\n`;
        else html += this.messageBlock(block);
      }
    }
    for (const completion of result.completions) html += this.completion(completion);
    if (this.o.includeSubagents && result.subagent !== undefined) {
      html += this.subagent(result.subagent);
    }
    return html;
  }

  completion(c: TaskCompletion): string {
    let heading = 'Finished';
    if (c.status) heading += ` · ${escape(c.status)}`;
    if (c.timestamp) heading += ` · ${escape(this.messageDate(c.timestamp))}`;
    let html = `<div class="completion">\n${label(heading)}`;
    if (c.summary) html += `<div class="completion-summary">${escape(c.summary)}</div>\n`;
    if (c.result) html += `<div class="message-content">\n${markdown(c.result)}</div>\n`;
    return `${html}</div>\n`;
  }

  subagent(sub: Subagent): string {
    let summary = 'Subagent';
    if (sub.agentType) summary += `: ${escape(sub.agentType)}`;
    if (sub.description) summary += ` — ${escape(sub.description)}`;
    summary += ` · ${plural(sub.conversation.turns.length, 'turn')}`;
    const body = `<div class="subagent-conversation">\n${this.flatTurns(sub.conversation.turns)}</div>\n`;
    return details(summary, body, 'subagent');
  }

  // Pieces --------------------------------------------------------------------------------

  image(image: Image): string {
    const size = image.data.byteLength;
    const media = image.mediaType.toLowerCase();
    if (!EMBEDDABLE_IMAGES.includes(media)) {
      return `<span class="image-placeholder">${escape(`[image: ${media}, not embedded]`)}</span>`;
    }
    if (size > this.o.maxImageBytes) {
      const text = `[image: ${formatBytes(size)} ${media}, too large to embed]`;
      return `<span class="image-placeholder">${escape(text)}</span>`;
    }
    const data = Buffer.from(image.data.buffer, image.data.byteOffset, size).toString('base64');
    return `<img class="inline-image" src="data:${media};base64,${data}" alt="Image">`;
  }

  pre(text: string, cls: string): string {
    const [shown, hidden] = this.truncate(text);
    let html = `<pre class="${cls}">${escape(shown)}</pre>\n`;
    if (hidden > 0)
      html += `<div class="truncated-note">${plural(hidden, 'more line')} not shown</div>\n`;
    return html;
  }

  /** The first N lines, then at most M characters (code points); returns the hidden line count. */
  truncate(text: string): [string, number] {
    if (!this.o.truncateToolOutput) return [text, 0];
    const limit = Math.max(this.o.toolOutputLineLimit, 1);
    let hidden = 0;
    let shown = text;
    let pos = -1;
    let found = 0;
    while (found < limit) {
      pos = text.indexOf('\n', pos + 1);
      if (pos < 0) break;
      found += 1;
    }
    if (found === limit) {
      const rest = text.slice(pos + 1);
      if (rest) {
        hidden = count(rest, '\n') + (rest.endsWith('\n') ? 0 : 1);
        shown = text.slice(0, pos);
      }
    }
    const cut = codePointIndex(shown, this.o.truncatedCharacterLimit);
    if (cut !== undefined) {
      shown = `${shown.slice(0, cut)}…`;
      hidden = Math.max(hidden, 1);
    }
    return [shown, hidden];
  }

  projectPaths(): string[] {
    if (this.c.paths.length > 0) return this.c.paths;
    return this.c.cwd ? [this.c.cwd] : [];
  }

  displayPath(path: string): string {
    for (const base of this.projectPaths()) {
      const prefix = `${base.replace(/\/+$/, '')}/`;
      if (path.startsWith(prefix)) return path.slice(prefix.length);
    }
    return path;
  }

  // Dates ---------------------------------------------------------------------------------

  timestamp(at: Date | undefined): string {
    if (at === undefined) return '';
    return `<time class="message-timestamp" datetime="${escape(at.toISOString())}">${escape(this.messageDate(at))}</time>`;
  }

  /** Time only on the conversation's first day, date and time after that. */
  messageDate(at: Date): string {
    const local = this.clock.parts(at);
    if (this.reference !== undefined && sameDay(local, this.clock.parts(this.reference))) {
      return clockTime(local);
    }
    return dateTime(local);
  }

  dateRange(start: Date | undefined, end: Date | undefined): string | undefined {
    if (start === undefined && end === undefined) return undefined;
    if (start === undefined || end === undefined) {
      const one = (start ?? end) as Date;
      return escape(`${dateTime(this.clock.parts(one))} ${this.clock.zone(one)}`);
    }
    const a = this.clock.parts(start);
    const b = this.clock.parts(end);
    if (end.getTime() <= start.getTime() || dateTime(a) === dateTime(b)) {
      return escape(`${dateTime(a)} ${this.clock.zone(start)}`);
    }
    const last = sameDay(a, b) ? clockTime(b) : dateTime(b);
    return escape(`${dateTime(a)} – ${last} ${this.clock.zone(end)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Dates in the exporter's time zone

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Wall-clock fields and zone labels in one IANA zone. The text is assembled here rather than
 * by `Intl`, so it doesn't change with the ICU version (which, for one, varies the space before
 * AM and PM).
 */
class Clock {
  private readonly fields: Intl.DateTimeFormat;
  private readonly zoneName: Intl.DateTimeFormat;

  constructor(readonly timeZone: string) {
    this.fields = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
    this.zoneName = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' });
  }

  parts(at: Date): LocalParts {
    const out: LocalParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0 };
    for (const part of this.fields.formatToParts(at)) {
      if (part.type in out) out[part.type as keyof LocalParts] = Number(part.value);
    }
    return out;
  }

  /** The short zone name ("PST", "UTC"), or the offset ("GMT+1") where there's no name. */
  zone(at: Date): string {
    return this.zoneName.formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? '';
  }
}

const sameDay = (a: LocalParts, b: LocalParts): boolean =>
  a.year === b.year && a.month === b.month && a.day === b.day;

function clockTime(p: LocalParts): string {
  const hour = p.hour % 12 || 12;
  return `${hour}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'AM' : 'PM'}`;
}

function dateTime(p: LocalParts): string {
  return `${MONTHS[p.month - 1] ?? ''} ${p.day}, ${p.year}, ${clockTime(p)}`;
}

// ---------------------------------------------------------------------------------------------
// Helpers

function details(summary: string, body: string, cls: string): string {
  return `<details class="${cls}">\n<summary>${summary}</summary>\n<div class="details-body">\n${body}</div>\n</details>\n`;
}

function label(text: string): string {
  return `<div class="tool-label">${text}</div>\n`;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** Python's `round()`: ties go to the even neighbor, so counts and times match the Python engine. */
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(x);
}

/** Python's `f"{x:.Nf}"` for the values used here (exact ties round to even, unlike toFixed). */
function fixed(x: number, digits: number): string {
  const scale = 10 ** digits;
  return (roundHalfEven(x * scale) / scale).toFixed(digits);
}

function seconds(ms: number): string {
  return ms < 1000 ? 'under 1s' : `${roundHalfEven(ms / 1000)}s`;
}

/** A size for people: `640 B`, `812 KB`, `3.4 MB`. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  return n >= 1024 * 1024 ? `${fixed(n / 1024 / 1024, 1)} MB` : `${fixed(n / 1024, 0)} KB`;
}

function formatDuration(ms: number): string {
  const minutes = roundHalfEven(ms / 1000 / 60);
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** From the human turn (or the loop's first timestamp) to its last; under 30 s gives undefined. */
function loopDuration(start: Date | undefined, turns: Turn[]): number | undefined {
  const stamps = turns.flatMap((t) => (t.timestamp ? [t.timestamp.getTime()] : []));
  if (stamps.length === 0) return undefined;
  const begin = start?.getTime() ?? Math.min(...stamps);
  const span = Math.max(...stamps) - begin;
  return span >= 30_000 ? span : undefined;
}

function savedNote(saved: SavedOutput): string {
  const size = saved.size ? ` (${escape(saved.size)})` : '';
  if (saved.isComplete) {
    return `The output${size} was too large for the transcript, so the model saw only a preview. It’s shown in full from the saved copy.`;
  }
  return `The output${size} was too large for the transcript, and the saved copy is gone. This is the preview the model saw.`;
}

const APPROVAL_LABELS: Partial<Record<string, string>> = {
  accept: 'approved',
  accepted: 'approved',
  reject: 'rejected',
  rejected: 'rejected',
  'always-accept': 'always allowed',
  'always-reject': 'always denied',
  'no answer': 'not answered',
};

/** Permission answers that show as their own line after the call, not only as its badge. */
const APPROVAL_ROWS: Partial<Record<string, string>> = {
  reject: 'User denied',
  rejected: 'User denied',
  'always-reject': 'User chose Always deny',
  'always-accept': 'User chose Always allow',
};

function isVisibleApproval(use: ToolUse): boolean {
  return use.approval !== undefined && APPROVAL_ROWS[use.approval.toLowerCase()] !== undefined;
}

/** A filled or empty radio button or checkbox, so the choice doesn't rest on colour alone. */
function marker(multiSelect: boolean, chosen: boolean): string {
  if (multiSelect) return chosen ? '☑' : '☐';
  return chosen ? '◉' : '○';
}

/** The human's side of a decision: a label in the user colour, then the detail (already HTML). */
function answer(labelText: string, detailHtml: string): string {
  return `<div class="decision-answer"><span class="decision-label">${escape(labelText)}</span>${detailHtml}</div>\n`;
}

function approvalLabel(approval: string): string {
  return APPROVAL_LABELS[approval.toLowerCase()] ?? approval;
}

function statusBadge(use: ToolUse): string {
  const badge = (text: string, kind: string): string =>
    `<span class="status-badge status-${kind}">${escape(text)}</span>`;
  const result = use.result;
  if (result === undefined) return badge('no result', 'pending');
  if (result.isError) return badge('error', 'error');
  const status = result.completions.at(-1)?.status;
  if (status) {
    const s = status.toLowerCase();
    if (s === 'completed' || s === 'success') return badge(status, 'success');
    if (['failed', 'error', 'killed', 'cancelled'].includes(s)) return badge(status, 'error');
    return badge(status, 'pending');
  }
  return '';
}

/** Python's `input in (None, {}, [], "")`. */
function isEmptyInput(input: unknown): boolean {
  if (input === null || input === undefined || input === '') return true;
  if (Array.isArray(input)) return input.length === 0;
  if (typeof input === 'object') {
    const proto: unknown = Object.getPrototypeOf(input);
    return (proto === Object.prototype || proto === null) && Object.keys(input).length === 0;
  }
  return false;
}

function walkUses(block: Block): ToolUse[] {
  const turn: Turn = { id: 'x', role: 'assistant', blocks: [block] };
  return [...iterBlocks([turn])].filter((b): b is ToolUse => b.kind === 'toolUse');
}

function loopFiles(turns: Turn[]): string[] {
  const seen = new Set<string>();
  for (const b of iterBlocks(turns))
    if (b.kind === 'toolUse') for (const p of b.filesWritten) seen.add(p);
  return [...seen];
}

function count(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) n += 1;
  return n;
}

/** The UTF-16 index of the code point after the first `limit`, or undefined if it's shorter. */
function codePointIndex(text: string, limit: number): number | undefined {
  if (text.length <= limit) return undefined; // UTF-16 length is never below the code point count
  let index = 0;
  for (let n = 0; n < limit; n += 1) {
    if (index >= text.length) return undefined;
    index += (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
  }
  return index < text.length ? index : undefined;
}

// Python's str.splitlines() boundaries, the file and group separators included.
// eslint-disable-next-line no-control-regex
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

function firstLine(turn: Turn): string {
  for (const block of turn.blocks) {
    if (block.kind !== 'text') continue;
    for (const line of block.text.split(LINE_BREAK)) {
      if (line.trim()) return truncate(line.trim(), OUTLINE_LIMIT);
    }
  }
  for (const block of turn.blocks) {
    if (block.kind === 'slashCommand') {
      return truncate(`${block.name} ${block.args}`.trim(), OUTLINE_LIMIT);
    }
    if (block.kind === 'image') return '[Image]';
  }
  for (const block of turn.blocks) {
    if (block.kind === 'context') return truncate(block.title, OUTLINE_LIMIT);
  }
  return '(empty)';
}
