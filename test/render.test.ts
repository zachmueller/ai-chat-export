// Renderer: escaping and the user-first layout, on hand-built conversations. Every rendered
// document goes through the safety check.
import { describe, expect, it } from 'vitest';
import { problems } from '../src/core/render/check.js';
import {
  HtmlRenderer,
  renderHtml,
  type ChangeContext,
  type RenderOptions,
} from '../src/core/render/html.js';
import {
  ask,
  compaction,
  context,
  conversationForTest,
  image,
  notice,
  planDecision,
  promptOutline,
  slashCommand,
  text,
  thinking,
  toolResult,
  toolUse,
  type Block,
  type Conversation,
  type Format,
  type Turn,
  userTurnCount,
} from './support/core.js';
import { utc } from './support/fixtures.js';

const MINUTE = 60_000;

/** Renders in UTC and fails on any safety problem. */
function rendered(
  c: Conversation,
  options: Partial<RenderOptions> = {},
  change?: ChangeContext,
  timeZone = 'UTC',
): string {
  const html = new HtmlRenderer(options, timeZone).render(c, change);
  expect(problems(html)).toEqual([]);
  return html;
}

const turn = (
  id: string,
  role: Turn['role'],
  blocks: Block[],
  extra: Partial<Turn> = {},
): Turn => ({
  id,
  role,
  blocks,
  ...extra,
});

/** The text between `<summary>Agent work` and the end of that `<details>`. */
const agentWork = (html: string): string =>
  (html.split('<summary>Agent work', 2)[1] ?? '').split('</details>', 1)[0] ?? '';

describe('escaping', () => {
  it('escapes hostile transcript content', () => {
    const hostile = '</title><script>alert(1)</script>';
    const result = toolResult('t', [text('</pre><img src=x onerror=1>')]);
    result.completions.push({
      taskId: 'a',
      status: '<s>',
      summary: '<sum>',
      result: '<script>r</script>',
    });
    const use = {
      ...toolUse('t', '<Tool>', { command: '</pre><script>x</script>' }),
      result,
      filesWritten: ['/tmp/<b>/x<y>.py'],
      approval: '<ok>',
    };
    const c = conversationForTest({
      store: '<h>',
      format: '<h>' as Format,
      sessionId: 'x"><script>',
      title: hostile,
      cwd: '/tmp/<b>',
      models: ['<model>'],
      gitBranch: '<i>branch</i>',
      turns: [
        turn('1', 'user', [text(hostile), slashCommand('/<x>', '<y>', '<z>')]),
        turn('2', 'assistant', [thinking('<think>', 2500), use, text('<final>')], { model: '<m>' }),
        turn('3', 'system', [
          notice('taskEvent', '<event>'),
          notice('interrupted', '[<int>]'),
          compaction('<script>s</script>', '<t>'),
        ]),
      ],
    });
    const html = rendered(c, {}, { label: '<change>' });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>');
    expect(html).toContain('&lt;/pre&gt;&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('<dt>Harness</dt><dd>&lt;h&gt;</dd>');
    expect(html).toContain('<dt>Change</dt><dd>&lt;change&gt; · no overlap');
  });
});

function loopConversation(): Conversation {
  const t0 = utc('2026-11-20T09:00:00Z');
  const at = (minutes: number): Date => new Date(t0.getTime() + minutes * MINUTE);
  const edit = {
    ...toolUse('e1', 'Edit', { file_path: '/repo/src/a.py' }),
    result: toolResult('e1', [text('ok')]),
    filesWritten: ['/repo/src/a.py'],
  };
  const bash = {
    ...toolUse('b1', 'Bash', { command: 'pytest' }),
    result: toolResult('b1', [text('1 passed')]),
  };
  return conversationForTest({
    sessionId: 's1',
    title: 'Loop',
    cwd: '/repo',
    paths: ['/repo'],
    startedAt: t0,
    updatedAt: at(7),
    turns: [
      turn('u1', 'user', [text('Fix the bug\nsecond line')], { timestamp: t0 }),
      turn('a1', 'assistant', [thinking('', 4000), text('Looking.'), edit], {
        timestamp: at(1),
        model: 'm',
      }),
      turn('a2', 'assistant', [bash], { timestamp: at(3), model: 'm' }),
      turn('a3', 'assistant', [text('Fixed it.')], { timestamp: at(6), model: 'm' }),
      turn('u2', 'user', [slashCommand('/clear')], { timestamp: at(7) }),
    ],
  });
}

describe('user-first layout', () => {
  it('outlines prompts, collapses agent work, and keeps the final text expanded', () => {
    const html = rendered(loopConversation());
    // The outline lists the first line of every prompt, linked to the turn.
    expect(html).toContain('<li><a href="#prompt-1">Fix the bug</a></li>');
    expect(html).toContain('<li><a href="#prompt-2">/clear</a></li>');
    expect(html).toContain('id="prompt-1"');
    expect(html).toContain('id="prompt-2"');
    // Agent work collapses, with counts and the loop duration; the final text stays expanded.
    expect(html).toContain(
      '<summary>Agent work · 2 tool calls · 1 message · edited 1 file · 6 min</summary>',
    );
    const work = agentWork(html);
    expect(work).toContain('Looking.');
    expect(work).not.toContain('Fixed it.');
    expect(html).toContain(
      '<div class="message-role">Assistant<span class="message-model">m</span>',
    );
    expect(html.indexOf('Fixed it.')).toBeGreaterThan(html.indexOf('Agent work'));
    // Files edited are listed outside the collapsed part, relative to the project.
    expect(html).toContain('<div class="loop-files">Edited 1 file: <code>src/a.py</code></div>');
  });

  it('always shows interruption and approval notices, and API notices only on request', () => {
    const c = loopConversation();
    c.turns.splice(
      4,
      0,
      turn('n', 'system', [
        notice('interrupted', 'Interrupted'),
        notice('approval', 'Changes accepted'),
        notice('apiRetry', 'Overloaded'),
      ]),
    );
    const html = rendered(c);
    expect(html).toContain('<div class="notice notice-interrupted">Interrupted</div>');
    expect(html).toContain('<div class="notice notice-approval">Changes accepted</div>');
    expect(html).not.toContain('Overloaded');
    expect(rendered(c, { includeSystemNotices: true })).toContain('Overloaded');
  });

  it('splits agent work at a visible notice, with the duration on the first part only', () => {
    const c = loopConversation();
    const a2 = c.turns[2] as Turn;
    a2.blocks.unshift(notice('taskEvent', 'Build finished'));
    const html = rendered(c);
    expect(html).toContain(
      '<summary>Agent work · 1 tool call · 1 message · edited 1 file · 6 min</summary>',
    );
    expect(html).toContain('<summary>Agent work · 1 tool call</summary>');
    expect(html).toContain(
      '<div class="notice notice-task"><span class="notice-label">Task</span> Build finished</div>',
    );
    expect(html.indexOf('Build finished')).toBeLessThan(html.indexOf('pytest'));
  });

  it('counts a user turn holding only orphaned results as agent work', () => {
    const c = conversationForTest({
      turns: [
        turn('u1', 'user', [text('Go')]),
        turn('u2', 'user', [toolResult('gone', [text('late output')])]),
        turn('a1', 'assistant', [text('Done.')]),
      ],
    });
    const html = rendered(c);
    expect(html).toContain('<dt>Prompts</dt><dd>1</dd>');
    expect(agentWork(html)).toContain('for a call not in this conversation');
  });
});

function decisionConversation(): Conversation {
  const format = {
    text: 'Which **format**?',
    header: 'Format',
    multiSelect: false,
    answer: 'YAML',
    options: [
      { label: 'JSON', description: 'Matches the manifest.', chosen: false },
      { label: 'YAML', chosen: true, preview: '+--+\n|  |' },
    ],
  };
  const flag = {
    text: 'Where should the flag live?',
    multiSelect: true,
    answer: 'CLI flag, both please',
    other: 'both please',
    notes: 'Keep it short',
    options: [
      { label: 'CLI flag', chosen: true },
      { label: 'Config file', chosen: false },
    ],
  };
  const denied = {
    ...toolUse('b1', 'Bash', { command: 'git push' }),
    result: toolResult('b1', [text('rejected')], true),
    approval: 'reject',
    approvalReason: 'Not on main',
  };
  const always = {
    ...toolUse('b2', 'execute_bash', { command: 'ls' }),
    result: toolResult('b2', [text('a.txt')]),
    approval: 'always-accept',
  };
  const once = {
    ...toolUse('b3', 'execute_bash', { command: 'pwd' }),
    result: toolResult('b3', [text('/repo')]),
    approval: 'accept',
  };
  return conversationForTest({
    turns: [
      turn('u1', 'user', [text('Add an export option')]),
      turn('a1', 'assistant', [
        text('Checking.'),
        toolUse('r1', 'Read', { file_path: '/repo/a.ts' }),
        ask('k1', [format, flag], 'answered'),
        text('Writing it.'),
      ]),
      turn('a2', 'assistant', [
        planDecision('p1', '# Plan\n\nWrite YAML.', 'rejected', 'Two commits'),
      ]),
      turn('a3', 'assistant', [denied, always, once, text('Done.')]),
      turn('u2', 'user', [text('Again')]),
      turn('a4', 'assistant', [ask('k2', [{ ...format, options: [] }], 'dismissed')]),
      turn('a5', 'assistant', [planDecision('p2', '', 'approved')]),
    ],
  });
}

describe('human decisions', () => {
  const c = decisionConversation();
  const html = rendered(c);

  it('shows questions and answers outside agent work, every option listed', () => {
    const card = html.split('<section class="decision decision-ask" id="decision-1">', 2)[1] ?? '';
    expect(card).not.toBe('');
    expect(agentWork(html)).not.toContain('decision-ask');
    expect(card).toContain('<div class="ask-header">Format</div>');
    expect(card).toContain('<strong>format</strong>');
    expect(card).toContain(
      '<li class="ask-option"><span class="ask-marker">○</span><span class="ask-label">JSON</span><div class="ask-description">Matches the manifest.</div></li>',
    );
    expect(card).toContain(
      '<li class="ask-option ask-chosen"><span class="ask-marker">◉</span><span class="ask-label">YAML</span><span class="ask-tag ask-tag-chosen">chosen</span>',
    );
    expect(card).toContain('<summary>Preview</summary>');
    expect(card).toContain(
      '<span class="ask-label">Other: </span><span class="ask-typed">both please</span>',
    );
    expect(card).toContain(
      '<div class="decision-answer"><span class="decision-label">User answered</span>YAML</div>',
    );
    expect(card).toContain(
      '<span class="decision-label">User answered</span>CLI flag, both please<div class="decision-reason">Note: Keep it short</div>',
    );
    // Text before the question is agent work; text after it is the final answer.
    expect(html.indexOf('Checking.')).toBeLessThan(html.indexOf('id="decision-1"'));
  });

  it('shows plan decisions with the plan collapsed and the reason visible', () => {
    expect(html).toContain('<section class="decision decision-plan" id="decision-2">');
    expect(html).toContain('<summary>Proposed plan · 4 words</summary>');
    expect(html).toContain(
      '<span class="decision-label">User rejected the plan</span><div class="decision-reason">Two commits</div>',
    );
    expect(html).toContain('<span class="decision-label">User approved the plan</span></div>');
    expect(html).toContain('<span class="decision-label">User dismissed the question</span>');
  });

  it('shows denials and "always" choices as a line, one-off approvals only as a badge', () => {
    expect(html).toContain(
      '<div class="decision-row"><span class="decision-label">User denied</span><code>Bash</code> <span class="decision-summary">git push</span><div class="decision-reason">Not on main</div></div>',
    );
    expect(html).toContain(
      '<span class="decision-label">User chose Always allow</span><code>execute_bash</code>',
    );
    expect(html).not.toContain('<code>execute_bash</code> <span class="decision-summary">pwd');
    expect(html).toContain('<span class="tool-approval">always allowed</span>');
  });

  it('lists questions and plans in the outline under their prompt', () => {
    expect(html).toContain(
      '<li><a href="#prompt-1">Add an export option</a>\n<ul class="outline-decisions">\n' +
        '<li><a href="#decision-1">answered: YAML; CLI flag, both please</a></li>\n' +
        '<li><a href="#decision-2">plan rejected: Two commits</a></li>\n</ul></li>',
    );
    expect(html).toContain('<li><a href="#decision-3">question dismissed</a></li>');
    expect(html).toContain('<li><a href="#decision-4">plan approved</a></li>');
  });

  it('leaves prompt numbering alone', () => {
    expect([...html.matchAll(/ id="(prompt-[^"]*)"/g)].map((m) => m[1])).toEqual([
      'prompt-1',
      'prompt-2',
    ]);
    expect(userTurnCount(c)).toBe(2);
  });

  it('escapes every string in a question, a plan and a denial', () => {
    const x = '<script>x</script>';
    const q = {
      text: x,
      header: x,
      multiSelect: false,
      answer: x,
      other: x,
      notes: x,
      options: [
        {
          label: x,
          description: x,
          preview: x,
          chosen: true,
          subOptionsLabel: x,
          subOptions: [{ label: x, description: x, chosen: true }],
        },
      ],
    };
    const denied = { ...toolUse('b', x, { command: x }), approval: 'reject', approvalReason: x };
    const hostile = conversationForTest({
      turns: [
        turn('u', 'user', [text('Go')]),
        turn('a', 'assistant', [
          ask('k', [q], 'answered'),
          planDecision('p', x, 'rejected', x),
          denied,
        ]),
      ],
    });
    const out = rendered(hostile);
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;script&gt;x&lt;/script&gt;');
  });
});

// The bundle contract (docs/bundles.md "Prompt anchors"): changing these ids breaks publishers.
describe('prompt anchors', () => {
  const c = conversationForTest({
    turns: [
      turn('u1', 'user', [text('First')]),
      turn('a1', 'assistant', [text('One.')]),
      turn('r1', 'user', [toolResult('gone', [text('late output')])]),
      turn('u2', 'user', [context('Selected lines', 'a.ts:1-4')]),
      turn('u3', 'user', [slashCommand('/review', 'x')]),
      turn('a2', 'assistant', [text('Two.')]),
    ],
  });
  const html = rendered(c);
  const ids = [...html.matchAll(/ id="(prompt-[^"]*)"/g)].map((m) => m[1]);

  it('gives every prompt the id prompt-<n>, n from 1, a text-less one included', () => {
    expect(ids).toEqual(['prompt-1', 'prompt-2', 'prompt-3']);
    expect(ids).toHaveLength(userTurnCount(c));
    expect(html).toMatch(/<section class="turn-user" id="prompt-2">[\s\S]*?Selected lines/);
  });

  it('links the in-page outline to the same ids', () => {
    const links = [...html.matchAll(/<a href="#(prompt-[^"]*)"/g)].map((m) => m[1]);
    expect(links).toEqual(ids);
  });

  it("uses the manifest outline's numbers", () => {
    const outline = promptOutline(c, { limit: 200 });
    expect(outline.prompts.map((p) => p.n)).toEqual([1, 3]);
    for (const { n } of outline.prompts) expect(ids).toContain(`prompt-${n}`);
  });
});

describe('header', () => {
  it('shows harness, paths, dates, prompts and the change overlap', () => {
    const c = loopConversation();
    const start = c.startedAt as Date;
    const html = rendered(
      c,
      {},
      { label: 'feature-x', overlap: [start, new Date(start.getTime() + 60 * MINUTE)] },
    );
    expect(html).toContain('<dt>Harness</dt><dd>Claude Code</dd>');
    expect(html).toContain('<dt>Project</dt><dd><code>/repo</code></dd>');
    expect(html).toContain('<dt>Date</dt><dd>Nov 20, 2026, 9:00 AM – 9:07 AM UTC</dd>');
    expect(html).toContain(
      '<dt>Change</dt><dd>feature-x · overlaps its commits Nov 20, 2026, 9:00 AM – 10:00 AM UTC</dd>',
    );
    expect(html).toContain('<dt>Prompts</dt><dd>2</dd>');
  });

  it('words the change row without a label or an overlap', () => {
    const c = loopConversation();
    expect(rendered(c, {}, { label: 'feature-x' })).toContain(
      '<dt>Change</dt><dd>feature-x · no overlap with its commit times</dd>',
    );
    expect(rendered(c, {}, {})).toContain(
      '<dt>Change</dt><dd>No overlap with its commit times</dd>',
    );
    expect(rendered(c)).not.toContain('<dt>Change</dt>');
  });

  it('renders times in the given zone, naming it', () => {
    const c = loopConversation();
    c.updatedAt = utc('2026-11-21T18:30:00Z');
    const later = c.turns[3] as Turn;
    later.timestamp = utc('2026-11-21T18:30:00Z');
    const html = rendered(c, {}, undefined, 'America/Los_Angeles');
    expect(html).toContain(
      '<dt>Date</dt><dd>Nov 20, 2026, 1:00 AM – Nov 21, 2026, 10:30 AM PST</dd>',
    );
    // Time only on the first day, date and time after it, each with its ISO instant.
    expect(html).toContain(
      '<time class="message-timestamp" datetime="2026-11-20T09:00:00.000Z">1:00 AM</time>',
    );
    expect(html).toContain('datetime="2026-11-21T18:30:00.000Z">Nov 21, 2026, 10:30 AM</time>');
  });

  it('renders with defaults through renderHtml', () => {
    const html = renderHtml(loopConversation(), { timeZone: 'UTC' });
    expect(problems(html)).toEqual([]);
    expect(html).toContain('<meta name="generator" content="ai-chat-export ');
    expect(html).toContain('Claude Code session <code>s1</code></footer>');
  });
});

describe('options', () => {
  const thinkingConversation = (): Conversation =>
    conversationForTest({
      turns: [
        turn('1', 'assistant', [
          thinking('', 4200),
          thinking('Visible plan', 800),
          thinking('Long', 2500),
          text('Answer'),
        ]),
      ],
    });

  function subagentConversation(): Conversation {
    const sub = conversationForTest({
      sessionId: 'ag1',
      turns: [
        turn('s1', 'user', [text('Find files')]),
        turn('s2', 'assistant', [text('Searching.')], { model: 'small' }),
        turn('s3', 'assistant', [text('Found them.')], { model: 'small' }),
      ],
    });
    const result = toolResult('t1', [text('Found them.')]);
    result.subagent = {
      agentId: 'ag1',
      agentType: 'Explore',
      description: 'Find files',
      conversation: sub,
    };
    const use = {
      ...toolUse('t1', 'Agent', { subagent_type: 'Explore', description: 'Find files' }),
      result,
    };
    return conversationForTest({
      turns: [
        turn('u', 'user', [text('Look around')]),
        turn('a', 'assistant', [use, text('Done.')]),
      ],
    });
  }

  const noiseConversation = (): Conversation =>
    conversationForTest({
      turns: [
        turn('u', 'user', [text('Hi')]),
        turn('n', 'system', [notice('apiRetry', 'API error, retry 1 of 10: Overloaded')]),
        turn('a', 'assistant', [text('Hello.')]),
      ],
    });

  it('include thinking, subagents and no system notices by default', () => {
    const thinkingHtml = rendered(thinkingConversation());
    expect(thinkingHtml).toContain('<summary>Thinking (under 1s)</summary>');
    // Python's round(): 2.5 s rounds to even.
    expect(thinkingHtml).toContain('<summary>Thinking (2s)</summary>');
    // An option passed as undefined keeps its default.
    expect(rendered(thinkingConversation(), { includeThinking: undefined })).toContain('plan');
    const sub = rendered(subagentConversation());
    expect(sub).toContain('Subagent: Explore — Find files · 3 turns');
    expect(sub).toContain('<summary>Agent work · 1 tool call · 1 subagent</summary>');
    // Subagents use plain boxes, and repeat the model only when it changes.
    expect(sub).toContain('<div class="message-role">Prompt</div>');
    expect(sub.match(/message-model">small/g)).toHaveLength(1);
    expect(rendered(noiseConversation())).not.toContain('Overloaded');
  });

  it('turn thinking and subagents off, and system notices on', () => {
    const off = { includeThinking: false, includeSubagents: false, includeSystemNotices: true };
    expect(rendered(thinkingConversation(), off)).not.toContain('Visible plan');
    expect(rendered(subagentConversation(), off)).not.toContain('Subagent:');
    expect(rendered(noiseConversation(), off)).toContain('API error, retry 1 of 10: Overloaded');
  });

  it('show empty thinking in a prompt as a one-line note', () => {
    const c = conversationForTest({ turns: [turn('1', 'user', [text('Hi'), thinking('', 4200)])] });
    expect(rendered(c)).toContain('<div class="thinking-empty">Thought for 4s</div>');
  });
});

describe('tool output', () => {
  it('truncates long tool output', () => {
    const output = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join('\n');
    const use = {
      ...toolUse('t', 'Bash', { command: 'seq 250' }),
      result: toolResult('t', [text(output)]),
    };
    const c = conversationForTest({ turns: [turn('1', 'assistant', [use, text('done')])] });
    const truncated = rendered(c);
    expect(truncated).toContain('line 200</pre>');
    expect(truncated).not.toContain('line 201');
    expect(truncated).toContain('50 more lines not shown');
    const full = rendered(c, { truncateToolOutput: false });
    expect(full).toContain('line 250</pre>');
    expect(full).not.toContain('not shown');
  });

  it('caps characters, counting code points', () => {
    const use = { ...toolUse('t', 'Bash', 'x'), result: toolResult('t', [text('😀'.repeat(5))]) };
    const c = conversationForTest({ turns: [turn('1', 'assistant', [use])] });
    const html = rendered(c, { truncatedCharacterLimit: 3 });
    expect(html).toContain('<pre class="tool-output">😀😀😀…</pre>');
    expect(html).toContain('1 more line not shown');
  });

  it('badges errors, missing results, approvals and completions', () => {
    const failed = {
      ...toolUse('a', 'Bash', { command: 'false' }),
      result: toolResult('a', [text('no')], true),
    };
    const pending = { ...toolUse('b', 'Bash', { command: 'sleep' }), approval: 'reject' };
    const done = { ...toolUse('c', 'Task', {}), result: toolResult('c') };
    done.result.completions.push({ status: 'completed', summary: 'All good' });
    const saved = {
      ...toolUse('d', 'Read', { file_path: '/x' }),
      result: toolResult('d', [text('…')]),
    };
    saved.result.savedOutput = { size: '2 MB', isComplete: false };
    const c = conversationForTest({
      turns: [turn('1', 'assistant', [failed, pending, done, saved])],
    });
    const html = rendered(c);
    expect(html).toContain('<details class="tool-call tool-error">');
    expect(html).toContain('<span class="status-badge status-error">error</span>');
    expect(html).toContain('<div class="tool-label">Error</div>');
    expect(html).toContain(
      '<span class="tool-approval">rejected</span><span class="status-badge status-pending">no result</span>',
    );
    expect(html).toContain('<div class="tool-note">No result was recorded.</div>');
    expect(html).toContain('<span class="status-badge status-success">completed</span>');
    expect(html).toContain('<div class="tool-label">Finished · completed</div>');
    expect(html).toContain(
      'The output (2 MB) was too large for the transcript, and the saved copy is gone.',
    );
  });
});

describe('images', () => {
  it('turns large and unsupported images into placeholders', () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1).fill(120);
    const c = conversationForTest({
      turns: [
        turn('1', 'user', [
          image('image/png', big),
          image('image/svg+xml', new TextEncoder().encode('<svg/>')),
          image('image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
        ]),
      ],
    });
    const html = rendered(c);
    expect(html).toContain('[image: 2.0 MB image/png, too large to embed]');
    expect(html).toContain('[image: image/svg+xml, not embedded]');
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('src="data:image/png;base64,iVBORw=="');
  });

  it('embeds a view into a larger buffer correctly', () => {
    const backing = new Uint8Array([1, 2, 0x89, 0x50, 0x4e, 0x47, 3]);
    const c = conversationForTest({
      turns: [turn('1', 'user', [image('image/PNG', backing.subarray(2, 6))])],
    });
    expect(rendered(c)).toContain('src="data:image/png;base64,iVBORw=="');
  });
});
