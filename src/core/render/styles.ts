// The embedded stylesheet: the look ported from Notor's HTML exporter (docs/internals.md
// "Rendering"), plus the user-first additions. Light and dark follow `prefers-color-scheme`. No
// `url(` or `@import`: check.ts rejects any CSS that loads something.

export const CSS = String.raw`
:root {
  --bg: #ffffff;
  --bg-secondary: #f6f8fa;
  --bg-code: #f0f2f5;
  --text: #1f2328;
  --text-muted: #656d76;
  --border: #d0d7de;
  --accent-user: #0969da;
  --accent-assistant: #1a7f37;
  --accent-tool: #8250df;
  --accent-success: #1a7f37;
  --accent-error: #cf222e;
  --accent-warning: #9a6700;
  --bg-user: #ddf4ff;
  --radius: 8px;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117;
    --bg-secondary: #161b22;
    --bg-code: #1c2128;
    --text: #e6edf3;
    --text-muted: #8b949e;
    --border: #30363d;
    --accent-user: #58a6ff;
    --accent-assistant: #3fb950;
    --accent-tool: #bc8cff;
    --accent-success: #3fb950;
    --accent-error: #f85149;
    --accent-warning: #d29922;
    --bg-user: #0f2340;
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: var(--font-sans); font-size: 15px; line-height: 1.6; color: var(--text); background: var(--bg); }
.container { max-width: 860px; margin: 0 auto; padding: 32px 24px; }
code, pre { font-family: var(--font-mono); }
a { color: var(--accent-user); }

/* Header and footer */
.conversation-header { margin-bottom: 32px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
.conversation-header h1 { font-size: 1.6em; font-weight: 600; margin-bottom: 8px; overflow-wrap: anywhere; }
.meta { display: grid; grid-template-columns: max-content 1fr; gap: 2px 16px; color: var(--text-muted); font-size: 0.85em; }
.meta dt { font-weight: 600; }
.meta dd { overflow-wrap: anywhere; }
.conversation-footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 0.82em; color: var(--text-muted); }

/* Message blocks */
.message { margin-bottom: 24px; padding: 16px; border-radius: var(--radius); border: 1px solid var(--border); }
.message-role { font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; }
.message-model, .message-timestamp { font-size: 0.95em; color: var(--text-muted); font-weight: 400; margin-left: 8px; text-transform: none; letter-spacing: normal; }
.message-user { background: var(--bg); }
.message-user > .message-role { color: var(--accent-user); }
.message-assistant { background: var(--bg-secondary); }
.message-assistant > .message-role { color: var(--accent-assistant); }
.message > * + * { margin-top: 8px; }

/* Markdown */
.message-content { overflow-wrap: anywhere; }
.message-content p, .message-content ul, .message-content ol, .message-content blockquote,
.message-content table, .message-content pre, .message-content h1, .message-content h2,
.message-content h3, .message-content h4, .message-content h5, .message-content h6 { margin: 0.6em 0; }
.message-content > :first-child { margin-top: 0; }
.message-content > :last-child { margin-bottom: 0; }
.message-content h1 { font-size: 1.3em; }
.message-content h2 { font-size: 1.2em; }
.message-content h3 { font-size: 1.1em; }
.message-content h4, .message-content h5, .message-content h6 { font-size: 1em; }
.message-content pre { background: var(--bg-code); border-radius: 6px; padding: 12px; overflow-x: auto; font-size: 0.88em; }
.message-content code { font-size: 0.9em; background: var(--bg-code); padding: 2px 5px; border-radius: 3px; }
.message-content pre code { background: none; padding: 0; font-size: inherit; }
.message-content ul, .message-content ol { padding-left: 1.5em; }
.message-content li > ul, .message-content li > ol { margin: 0.2em 0; }
.message-content li > p { margin: 0; }
.message-content li > p + p { margin-top: 0.4em; }
.message-content blockquote { border-left: 3px solid var(--border); padding-left: 12px; color: var(--text-muted); }
.message-content table { border-collapse: collapse; display: block; overflow-x: auto; }
.message-content th, .message-content td { border: 1px solid var(--border); padding: 6px 12px; text-align: left; }
.message-content th { background: var(--bg-secondary); font-weight: 600; }
.message-content hr { border: none; border-top: 1px solid var(--border); margin: 1em 0; }
pre.raw-html { white-space: pre-wrap; }
.inline-image { max-width: 100%; height: auto; border-radius: 6px; border: 1px solid var(--border); }
.image-placeholder { color: var(--text-muted); font-style: italic; }

/* Collapsible sections */
details { border: 1px solid var(--border); border-radius: 6px; overflow: hidden; background: var(--bg); }
details + details { margin-top: 6px; }
details summary { padding: 6px 12px; cursor: pointer; font-size: 0.85em; color: var(--text-muted); background: var(--bg-secondary); user-select: none; list-style: none; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
details summary::-webkit-details-marker { display: none; }
details summary::before { content: "\25B6"; font-size: 0.7em; display: inline-block; transition: transform 0.15s ease; flex: none; }
details[open] > summary::before { transform: rotate(90deg); }
details .details-body { padding: 8px 12px; font-size: 0.92em; }
details .details-body > * + * { margin-top: 8px; }
details pre { background: var(--bg-code); border-radius: 4px; padding: 10px; overflow-x: auto; font-size: 0.88em; }
pre.tool-input, pre.tool-output { white-space: pre-wrap; overflow-wrap: anywhere; }

/* Thinking */
pre.thinking-content { white-space: pre-wrap; font-family: inherit; font-size: 0.95em; opacity: 0.75; background: none; padding: 0; }
.thinking-empty { font-size: 0.82em; color: var(--text-muted); font-style: italic; }

/* Tool calls */
details.tool-call { border-left: 3px solid var(--accent-tool); }
details.tool-error { border-left-color: var(--accent-error); }
.tool-name { font-weight: 600; font-family: var(--font-mono); color: var(--accent-tool); flex: none; }
.tool-summary { font-family: var(--font-mono); color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1; }
.tool-label { font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
.tool-note, .truncated-note { font-size: 0.82em; color: var(--text-muted); font-style: italic; }
.context-note { font-size: 0.82em; color: var(--text-muted); margin: 4px 0; }
div.context-note::before { content: "↳ "; }
.truncated-note { margin-top: 4px !important; }
.status-badge { font-size: 0.85em; padding: 0 8px; border-radius: 10px; font-weight: 500; flex: none; margin-left: auto; }
.status-success { background: #dafbe1; color: #1a7f37; }
.status-error { background: #ffebe9; color: #cf222e; }
.status-pending { background: #fff8c5; color: #9a6700; }
@media (prefers-color-scheme: dark) {
  .status-success { background: #0d2818; color: #3fb950; }
  .status-error { background: #2d0e0e; color: #f85149; }
  .status-pending { background: #2d2200; color: #d29922; }
}
.completion { border-left: 2px solid var(--accent-success); padding-left: 10px; }
.completion-summary { color: var(--text-muted); }

/* Subagents */
details.subagent { border-left: 3px solid var(--accent-assistant); }
.subagent-conversation .message { margin-bottom: 12px; padding: 10px 12px; }
.subagent-conversation .message:last-child { margin-bottom: 0; }

/* Slash commands, compaction, and notices */
.slash-command code { font-size: 0.9em; background: var(--bg-code); padding: 2px 8px; border-radius: 4px; color: var(--accent-tool); }
.compaction { margin: 24px 0; }
.compaction-divider { display: flex; align-items: center; gap: 12px; color: var(--text-muted); font-size: 0.82em; text-transform: uppercase; letter-spacing: 0.05em; }
.compaction-divider::before, .compaction-divider::after { content: ""; flex: 1; border-top: 1px dashed var(--border); }
.compaction details { margin-top: 8px; }
.notice { margin: 0 0 16px; padding: 6px 12px; font-size: 0.85em; color: var(--text-muted); border-left: 3px solid var(--border); }
details.notice { padding: 0; }
.notice-interrupted { border-left-color: var(--accent-warning); }
.notice-error { border-left-color: var(--accent-error); }
.notice-task { border-left-color: var(--accent-tool); }
.notice-label { font-weight: 600; text-transform: uppercase; font-size: 0.85em; letter-spacing: 0.05em; margin-right: 6px; }

/* User-first view */
.container { max-width: 940px; }
.outline { margin: 0 0 32px; padding: 12px 16px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-secondary); }
.outline h2 { font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 6px; }
.outline ol { padding-left: 2.2em; font-size: 0.92em; }
.outline li { overflow-wrap: anywhere; }
.outline li + li { margin-top: 2px; }
.outline a { text-decoration: none; }
.outline a:hover { text-decoration: underline; }
.turn-user { margin: 32px 0 12px; padding: 16px 18px; border: 2px solid var(--accent-user); border-radius: var(--radius); background: var(--bg); }
.turn-user > .message-role { color: var(--accent-user); }
.turn-user > * + * { margin-top: 8px; }
.turn-number { color: var(--text-muted); font-weight: 400; margin-left: 4px; }
.loop { margin: 0 0 12px 24px; }
.loop > * + * { margin-top: 8px; }
.loop-files { font-size: 0.82em; color: var(--text-muted); overflow-wrap: anywhere; }
.loop-files code { font-size: 0.95em; background: var(--bg-code); padding: 1px 5px; border-radius: 3px; }
details.agent-work { border-left: 3px solid var(--accent-assistant); }
details.agent-work > summary { font-weight: 500; }
details.agent-work > .details-body .message-content { font-size: 0.97em; }
.work-text { padding: 2px 0; }
.loop .message { margin-bottom: 0; }
.tool-approval { font-size: 0.85em; color: var(--text-muted); flex: none; }
.notice-approval { border-left-color: var(--accent-user); background: var(--bg-user); color: var(--text); }

/* Human decisions inside agent loops */
.outline-decisions { list-style: none; padding-left: 0.4em; font-size: 0.92em; }
.outline-decisions li::before { content: "↳ "; color: var(--text-muted); }
.outline-decisions a { color: var(--text-muted); }
.decision { padding: 12px 16px; border: 1px solid var(--border); border-left: 3px solid var(--accent-user); border-radius: var(--radius); background: var(--bg); }
.decision > * + * { margin-top: 10px; }
.decision-role { font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
.ask-question > * + * { margin-top: 6px; }
.ask-question + .ask-question { border-top: 1px solid var(--border); padding-top: 10px; }
.ask-header { display: inline-block; font-size: 0.75em; font-weight: 600; padding: 0 8px; border: 1px solid var(--border); border-radius: 10px; color: var(--text-muted); }
.ask-text { font-weight: 600; }
.ask-options { list-style: none; font-size: 0.95em; }
.ask-option { position: relative; padding: 1px 0 1px 1.6em; overflow-wrap: anywhere; }
.ask-marker { position: absolute; left: 0; color: var(--text-muted); }
.ask-chosen > .ask-marker, .ask-chosen > .ask-label { color: var(--accent-user); font-weight: 600; }
.ask-typed { color: var(--accent-user); white-space: pre-wrap; }
.ask-tag { font-size: 0.75em; margin-left: 8px; padding: 0 6px; border: 1px solid var(--border); border-radius: 10px; color: var(--text-muted); }
.ask-tag-chosen { border-color: var(--accent-user); color: var(--accent-user); }
.ask-description { font-size: 0.85em; color: var(--text-muted); }
.ask-suboptions { margin-top: 2px; }
details.ask-preview { margin-top: 4px; }
.decision-answer { padding: 8px 12px; border-radius: 6px; background: var(--bg-user); overflow-wrap: anywhere; }
.decision-label { font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent-user); margin-right: 8px; }
.decision-reason { white-space: pre-wrap; margin-top: 4px; }
.decision-row { padding: 6px 12px; font-size: 0.85em; border-left: 3px solid var(--accent-user); background: var(--bg-user); border-radius: 0 6px 6px 0; overflow-wrap: anywhere; }
.decision-row code { font-size: 0.95em; }
.decision-summary { font-family: var(--font-mono); color: var(--text-muted); }

@media print {
  details > summary::before { display: none; }
  .message, .decision { break-inside: avoid-page; }
}
`;
