# Design

This document is the reference for how ai-chat-export works. Keep it in sync with the code, and
record every changed decision in the [decision log](#decision-log) at the bottom.

**Status.** v1 was a SwiftUI macOS app, preserved at the tag
[`macos-app-v0.1.0`](https://github.com/zachmueller/ai-chat-export/releases/tag/macos-app-v0.1.0).
The project is now a TypeScript package: a core library with a CLI and an MCP server on top.

- Everything described here is built. The one exception is the client support table, which is
  waiting on manual checks in real harnesses.
- [ROADMAP.md](ROADMAP.md) tracks which phase builds what.
- The parsing knowledge comes from two earlier implementations, measured against real data:
  - the Swift app, for Claude Code
  - a Python port by the same author, for Kiro, scrubbing, search, and the user-first view

  The TypeScript core was ported from the Python engine. In Phase 2 it matched that engine on
  every local session, by per-session counts and hashes.

## Goals and non-goals

**Goals**

- Turn any local AI coding-assistant session into one self-contained HTML file. The file has
  inline CSS and images, makes no external requests, and is readable in any browser without
  JavaScript.
- Let any MCP-capable harness (Claude Code, Kiro IDE, Kiro CLI, and others) find, preview, and
  export sessions from **every** harness store on the machine, not only its own. One piece of
  work often spans harnesses.
- Find the sessions behind a change (a branch, PR, or code review), and show the evidence for
  each match. The human decides what to include, on a local review page where each session can
  be read in full.
- Scrub obvious credentials automatically, and let the user preview before anything leaves the
  preview location.
- One core with three front ends: a library, a JSON-printing CLI, and an MCP server. The CLI and
  the MCP server share a fourth, small one: the review page.
- Run on macOS and Linux with Node 24 or later.

**Non-goals**

- Publishing, uploading, remote manifests, or code-review integration. That's always a separate
  process, which reads the bundles this package delivers (see
  [Export, delivery, and the bundle contract](#export-delivery-and-the-bundle-contract)).
- Network transports for MCP (HTTP or SSE). MCP is local and stdio only. The one listener is
  the [review page](#review-in-the-browser), on `127.0.0.1`.
- Semantic or embedding search, or any LLM call from the package.
- Editing, resuming, or replaying conversations.
- Exporting part of a session. Sessions are exported whole.
- Distribution through the npm registry, CI, and Windows support (Windows isn't ruled out, but
  isn't tested).

## Architecture

```
 harness stores                      ai-chat-export
 ──────────────                      ┌──────────────────────────────────────────────────────────┐
 ~/.claude/projects/  ──┐            │ src/core/                                                │
 ~/.kiro/sessions/    ──┼─ stores ──▶│   config ─▶ sources/ (one per on-disk format)            │
 ~/.kiro/sessions/cli ──┘  (config)  │               │ SessionSummary (cheap) │ Conversation    │
                                     │               ▼                        ▼                 │
                                     │   search/ (filter, signals, tiers)   scrub ─▶ render/    │
                                     │                                         │                │
                                     │                                export (preview bundle)   │
                                     │                                         │ deliver        │
                                     └─────────────────────────────────────────┼────────────────┘
 front ends: src/cli.ts (JSON) · src/mcp/ (stdio MCP) · src/review/ (loopback) ▼
                                                                   [export] dir ─▶ publisher
                                                                   (a separate process)
```

- **The core (`src/core/`) is a plain library.** It has no MCP SDK, no front-end imports, no
  argument parsing, no networking modules (`node:http`, `node:net`, and the like), and no
  `process.exit`, `process.argv`, or `process.exitCode`.
  `eslint.config.js` enforces this, and `test/boundary.test.ts` proves the rule fires.
- **Front ends are thin.**
  - `src/cli.ts` exports `run(argv, io)`, which returns an exit code.
  - `src/bin.ts` is the executable.
  - `src/mcp/` registers the tools.
  - `src/review/` serves the review page over loopback HTTP.
- **One normalized model.** Each source produces a `Conversation`. Scrubbing, rendering, and
  search only know that model, so adding a harness means adding a source and nothing else.
- **Formats vs. stores.**
  - A *format* is an on-disk transcript format with a parser in code.
  - A *store* is one directory read by one format's parser.
  - Several stores can share a format, for example two Claude Code profiles.
- **Runtime dependencies are deliberately few:**
  - `markdown-it`
  - `@modelcontextprotocol/sdk` with `zod`
  - `smol-toml`
- **Git is run with `child_process.execFile` and argument arrays, never through a shell.**

```
src/
├── core/                    no MCP SDK, no argument parsing, no process control
│   ├── index.ts             what ai-chat-export/core exports
│   ├── version.ts           VERSION, the one place it's set
│   ├── model.ts             normalized model and walk helpers
│   ├── describe.ts          one-line turn and block descriptions, for tests
│   ├── config.ts            stores and settings
│   ├── sources/             base.ts, claude-code.ts, claude-markup.ts, kiro-v3.ts, kiro-cli-v2.ts
│   ├── scrub.ts
│   ├── render/              html.ts, markdown.ts, styles.ts, check.ts, tool-summary.ts, review.ts
│   ├── search/              git.ts, signals.ts, text.ts, dates.ts, find.ts, outline.ts
│   ├── export.ts            bundles, manifest, delivery
│   ├── review.ts            review state beside a preview bundle
│   └── actions.ts           export and delivery wired to a loaded config
├── index.ts                 what ai-chat-export exports (re-exports the core)
├── cli.ts                   JSON-printing CLI: run(argv, io)
├── bin.ts                   executable entry
├── mcp/                     thin MCP front end
└── review/                  thin loopback review server (server.ts)
schemas/manifest.v2.json     JSON Schema for the bundle contract
test/                        *.test.ts, fixtures/<format>/, expected/
```

## Normalized model

The model doesn't depend on any harness. It roughly follows the Anthropic content-block
vocabulary. TypeScript fields are camelCase. JSON that leaves the package (CLI output, MCP
`structuredContent`, the manifest) is snake_case.

```ts
type Format = 'claude-code' | 'kiro-v3' | 'kiro-cli-v2';

interface SessionSummary {        // cheap: no full parse
  store: string;                  // store name, e.g. "claude-code" or "claude-work"
  format: Format;
  sessionId: string;
  path: string;                   // main file or folder in the store
  title?: string;
  firstPrompt?: string;
  cwd?: string;                   // the project path the harness recorded
  paths: string[];                // every recorded workspace path, cwd included
  gitBranch?: string;             // last recorded, where the harness records it
  startedAt?: Date;
  updatedAt?: Date;
  sizeBytes: number;
}                                 // ref = `${store}:${first 8 of sessionId}`

interface Conversation {
  store: string; format: Format; sessionId: string;
  title: string; cwd?: string; paths: string[]; gitBranch?: string;
  startedAt?: Date; updatedAt?: Date;
  models: string[]; totalCostUsd?: number;
  turns: Turn[];
}

interface Turn { id: string; role: 'user' | 'assistant' | 'system'; timestamp?: Date;
                 model?: string; blocks: Block[] }

type Block =                                     // discriminated on `kind`
  | { kind: 'text'; text: string }               // markdown (plain text inside tool results)
  | { kind: 'thinking'; text: string; durationMs?: number }   // text is often empty
  | { kind: 'image'; mediaType: string; data: Uint8Array }
  | ToolUse
  | ToolResult                                   // only for results whose call isn't in the conversation
  | { kind: 'slashCommand'; name: string; args: string; output?: string }
  | { kind: 'compaction'; summary?: string; trigger?: string }
  | { kind: 'notice'; notice: NoticeKind; text: string }
  | { kind: 'context'; title: string; detail?: string };     // IDE context, steering files

type NoticeKind = 'apiError' | 'apiRetry' | 'interrupted' | 'taskEvent' | 'commandOutput'
                | 'approval';

interface ToolUse {
  kind: 'toolUse'; id: string; name: string;
  title?: string;                 // the harness's label for the call (Kiro); summary fallback
  input: JsonValue;
  result?: ToolResult;            // attached by the parser, so the renderer never pairs
  approval?: string;              // how a permission prompt was answered: accept, reject, no answer
  filesWritten: string[];         // see below
}
interface ToolResult  { kind: 'toolResult'; toolUseId: string; content: Block[]; isError: boolean;
                        subagent?: Subagent; completions: TaskCompletion[];
                        savedOutput?: SavedOutput }
interface SavedOutput { size?: string; isComplete: boolean }   // output saved outside the transcript
interface Subagent    { agentId: string; agentType?: string; description?: string;
                        conversation: Conversation }
interface TaskCompletion { taskId?: string; status?: string; summary?: string; result?: string;
                           timestamp?: Date }

interface TranscriptSource {
  readonly store: string; readonly format: Format; readonly displayName: string;
  readonly root: string;
  available(): boolean;                           // the store exists on this machine
  listSessions(): SessionSummary[];               // cheap, every project
  load(summary: SessionSummary): Conversation;    // full, subagents included
}
```

- **`filesWritten`** is filled by each source from the tool names it knows edit files:
  - Claude Code: `Edit`, `MultiEdit`, `Write`, `NotebookEdit`.
  - Kiro v3: `str_replace` and `fs_write`, preferring the `filePath` that `kind: edit` results
    carry.
  - Kiro CLI v2: `write`. The `command` values seen were `insert` and `strReplace`; `create`,
    `str_replace`, `append`, and `overwrite` are accepted too.

  A call whose result is an error writes nothing, since a denied or failed edit didn't change the
  file. Shell commands aren't parsed for writes. Search signals and the HTML's "edited N files"
  line both use this field.
- **The source API is synchronous.** The CLI and the stdio MCP server handle one request at a
  time, and synchronous file reads keep the port from the Python engine direct.
- **Sources list sessions directly, with no project level.** Search filters by path itself, and
  Kiro CLI v2 keeps every session in one flat folder.

## Transcript formats

Every format here is **private and undocumented**. The rules apply to all of them:
- Ignore unknown records and fields.
- Skip malformed lines, and count them.
- Degrade instead of failing.

When a new shape turns up, update this section and add a fixture.

### Claude Code (observed November 2026)

#### Layout

```
~/.claude/projects/
  <encoded-cwd>/                    e.g. -Users-me-src-myapp
    <sessionId>.jsonl               one session (main thread)
    <sessionId>/subagents/
      agent-<agentId>.jsonl         subagent transcript (isSidechain: true)
      agent-<agentId>.meta.json     {"agentType": "general-purpose", ...}
    <sessionId>/tool-results/
      <id>.txt, <toolu_id>.json     tool output too large for the transcript (rule 5b)
      mcp-…-<n>.png                 images from tool results, already inline in the transcript
    memory/                         Claude Code memory files, not transcripts (ignore)
```

- **Don't decode the folder name.** `<encoded-cwd>` replaces `/` with `-`, which loses
  information, since paths can contain `-`. Take the project path from the `cwd` field of any
  record in the session, and fall back to the folder name.
- **The real data is large.** One machine had 33 projects totaling 473 MB, and single sessions
  reach 15 MB+. Most of that is `api-request-blob` records and base64 images.

#### Record types

Each line is a JSON object with `type`. Records seen so far:

| `type` | Use |
|---|---|
| `user` | Keep. A human prompt (`text`, `image` blocks) or tool results (`tool_result` blocks). `message.content` can be a **string or an array**. |
| `assistant` | Keep. Holds **one content block per record** (`text`, `thinking`, or `tool_use`; 4 of 25,000 records had more). Regroup by `message.id`. |
| `system` | Partly keep. `subtype: compact_boundary` gives a compaction marker, `api_error` gives a retry notice, others (e.g. `informational`) are dropped. |
| `attachment` | **Keep for the walk**: attachments sit inside the `parentUuid` chain. `attachment.type` says what it is. `queued_command` is kept (rule 6d). The rest are harness context for the model and are dropped: `total_tokens_reminder`, `batching_reminder_sent`, `environment`, `prompt_snapshot`, `edited_text_file`, `deferred_tools_delta`, `mcp_instructions_delta`, `skill_listing`, `session_context`, `file` (an @-mentioned file's contents), `plan_mode`, `plan_mode_exit`, `read_truncation_notice`, `compact_file_reference`, and more. |
| `ai-title` | Metadata. `aiTitle` gets rewritten during a session, so **the last one wins**. |
| `custom-title` | Metadata. `customTitle`, set when the user renames the session. **Wins over `ai-title`**; the last one wins. |
| `last-prompt` | Metadata. `lastPrompt`, `leafUuid`. |
| `cost-state` | Metadata. `totalCostUSD`, `modelUsage`, durations, lines added/removed. |
| `api-request`, `api-request-blob`, `api-request-shape` | Drop without decoding. They have no `uuid`, and they're about 20% of all bytes. |
| `atis-latch`, `tools-used`, `queue-operation`, `file-history-snapshot`, `file-history-delta`, `mode`, `fork-context-ref` | Drop. These are noise. |

**`compact_boundary` records** carry `logicalParentUuid` (confirmed) and `compactMetadata`
(`trigger`, `preTokens`, `postTokens`, `durationMs`, …). In one observed case the
`logicalParentUuid` didn't resolve within the same file, so the walk must end cleanly there.

#### Harness-injected user messages

Some `user` records aren't typed by the human. Their text starts with a wrapper tag:

| Leading tag | Meaning | Handling |
|---|---|---|
| `<system-reminder>` | Harness context | Strip the span. |
| `<local-command-caveat>` | Boilerplate preceding local command output | Strip. |
| `<command-name>`, `<command-message>`, `<command-args>` | A slash command the user ran | `slashCommand` block. |
| `<local-command-stdout>` | Output of a local slash command | `output` of the preceding `slashCommand`. |
| `<task-notification>` | An async or background task finished, or an event fired (has `origin`) | See parsing rule 6b. |
| `<fork-boilerplate>` | Rules prepended to a forked agent's directive | Strip. The directive after it stays. |
| `<ide_opened_file>`, `<ide_selection>` | IDE extension context, as separate text blocks before the prompt | `context` blocks (rule 6e). Not part of the prompt or the first prompt. |

Tool results carry two more:

| Shape | Meaning | Handling |
|---|---|---|
| `<persisted-output>` with "Output too large (57.2KB). Full output saved to: <path>", then "Preview (first 2KB):" and the preview | The output was saved to `<sessionId>/tool-results/`, and the model saw only the preview | Rule 5b. |
| A text item `[Image: source: <path>]` next to an `image` item | The local path where the harness saved the image | Drop. The image itself is inline. |

**`<task-notification>` children** seen:
- `task-id`, `summary`, `status`, `tool-use-id`, `output-file`, `result`, `usage`, `note`, and
  `event`.
- When present, `tool-use-id` matches the `tool_use.id` that launched the task.
- For async agents, `task-id` equals the agent's `agentId`.
- Notifications with `event` and no `tool-use-id` are standalone events.

#### Record details

- **Common fields** on `user`, `assistant`, `system`, and `attachment` records: `uuid`,
  `parentUuid`, `isSidechain`, `timestamp`, `cwd`, `gitBranch`, `sessionId`, `version`.
- **`assistant` fields.** `message.id`, `message.model`, `message.usage`, `requestId`, and
  `apiBlockIndex`, which is the block's position in the API message. `thinkingDurationMs` is on
  records with a thinking block.
- **The same block can be written twice.** The copies have identical content, the same
  `requestId`, and the same `apiBlockIndex` (469 cases). Only those repeats put the file order
  out of block order.
- **API errors.** `isApiErrorMessage: true` with `message.model: "<synthetic>"` is an error that
  the harness showed as an assistant message.
- **Thinking text is usually empty.** About 75% of thinking blocks have only a `signature`, so the
  only information is the duration.
- **`user` fields.**
  - `isMeta`.
  - `origin`, on task notifications.
  - `sourceToolAssistantUUID`, on tool results.
  - `toolUseResult`, the structured tool output. For the Agent tool it has `agentId`, `isAsync`,
    and `status`.
  - `isCompactSummary: true`, with `isVisibleInTranscriptOnly`, marks the continuation summary
    after a compaction.
- **`tool_result.content`** is a string or an array of `text`, `image`, and `tool_reference`
  (`tool_name`) items. `is_error` marks failures.
- **`system` `api_error`** has `error` (`message`, `status`, …), `retryAttempt`, `maxRetries`,
  and `retryInMs`.
- **Parallel tool calls branch.** Each `tool_result` hangs off its own `tool_use` record, so the
  results of parallel calls are siblings. The walk passes through only one of them (1,742 results
  were off the path), so pairing must be by id, not by chain position.
- **Repeated uuids.** One resumed session rewrote 922 earlier records with the same `uuid`, but
  with a different `cwd` and `slug`. The first occurrence is the original.
- **Queued messages.** A message the user types while the assistant is working arrives mid-turn
  as an `attachment` with `type: queued_command`, never as a `user` record.
  - `prompt` is a string or a content list (text and images).
  - `commandMode` is `prompt` (with `origin.kind` `human`). For task notifications that finish
    mid-turn it's `task-notification` (155 of 203).
  - It has its own `timestamp`.
- **Subagent files.**
  - Every record is `isSidechain: true`, and the file chains to its own root.
  - `meta.json` has `agentType`, `description`, `toolUseId`, `model`, `isFork`, and
    `spawnDepth`.
  - A forked agent's transcript can contain the call that launched it.

#### Parsing rules

1. **Filtering.**
   - Skip `api-request*` lines by checking their first 200 bytes, without decoding them.
   - Drop the other noise types after decoding.
   - Drop `user` records with `isMeta: true`.
   - Remove `<system-reminder>` and other injected spans from user text and tool output, using
     `claude-markup.ts`, the one list of injected tags. If nothing is left, drop the record.
2. **Branching.**
   - Records form a tree through `parentUuid`, because rewinds and retries create siblings.
   - Build `uuid → record` from every record that has a `uuid`, including attachments and system
     records. Keep the **first occurrence** of a repeated uuid.
   - The leaf is the last `user` or `assistant` record of the thread. Walk `parentUuid` back to
     the root and reverse. That gives the conversation as it ended.
   - Abandoned branches are left out.
3. **Compaction.**
   - A `compact_boundary` has no `parentUuid`. The walk continues through its
     `logicalParentUuid`, so history before the compaction is kept.
   - The boundary becomes a `compaction` marker with `compactMetadata.trigger`.
   - The next `isCompactSummary` user record becomes the marker's summary, not a user turn.
4. **Regrouping.**
   - At the first path record of a `message.id`, collect **every** record of that message in the
     file, including blocks that branched off the path.
   - Drop repeats of an `apiBlockIndex`, sort by it, and emit one assistant turn.
   - Later path records of the same message are skipped.
   - Separate API calls stay separate turns.
5. **Tool pairing.**
   - Index every `tool_result` in the thread by `tool_use_id` (first occurrence wins), and attach
     it to its `tool_use`, wherever either sits in the tree.
   - A result on the path whose call isn't in the conversation becomes a standalone `toolResult`.
   - A call with no result anywhere (interrupted or still pending) has none.
   - **5b. Saved output.**
     - A result that is wholly one `<persisted-output>` span is read back from
       `<sessionId>/tool-results/<file name>`. A `.txt` file is plain text, and a `.json` file is
       a list of content items.
     - Only the last path component of the saved path is used, so a path in the transcript can't
       point outside that folder.
     - If the file is gone, the preview stands in.
     - Either way, `savedOutput` records the size and whether the content is complete.
6. **Subagents.**
   - Find the agent id from the result's `toolUseResult.agentId`, or else from a `meta.json`
     whose `toolUseId` is this call.
   - If `subagents/agent-<id>.jsonl` exists, parse it with the same pipeline, taking every record
     as the agent's thread. Attach it with `meta.json`'s `agentType` (the label) and
     `description` (the title).
   - Nesting is capped at 3 levels. An agent is never attached inside itself or an ancestor,
     which stops a fork from nesting itself.
   - Most agents are launched async (`isAsync: true`, `status: "async_launched"`), so the final
     answer comes from rule 6b.
   - **6b. Task notifications.**
     - Parse `<task-notification>` messages.
     - If `tool-use-id` matches a tool call in the conversation, append the notification to that
       call's result as a `TaskCompletion` (status, summary, result) and drop it from the
       timeline. This covers async agents and background Bash alike, and one call can get
       several.
     - A notification that doesn't match becomes a `taskEvent` notice at its place in the
       timeline.
   - **6c. Slash commands.**
     - A `<command-name>` message becomes a `slashCommand` in a user turn.
     - A `<local-command-stdout>` right after it becomes its `output`.
     - Stray output becomes a `commandOutput` notice.
   - **6d. Queued messages.**
     - A `queued_command` attachment on the path is handled like a `user` record, with its
       `prompt` as the content, at the attachment's own timestamp.
     - A queued prompt becomes a user turn where it was delivered, between assistant turns.
     - A queued task notification goes through rule 6b.
   - **6e. IDE context.**
     - `<ide_opened_file>` becomes the context "Opened in the IDE: <path>".
     - `<ide_selection>` becomes the context "Selected in the IDE: lines 3–4 of <path>", with
       the lines as its detail.
     - Both are matched on the extension's wording. When that wording changes, they fall back to
       "IDE context" or "IDE selection" with the whole text.
7. **Notices.**
   - `[Request interrupted by user…]` text becomes an `interrupted` notice.
   - An `isApiErrorMessage` assistant record becomes an `apiError` notice.
   - A `system` `api_error` becomes an `apiRetry` notice.
   - Notices go in `system` turns.
8. **Metadata.**
   - `cwd` is the first one on the path, and `gitBranch` the last.
   - `startedAt` and `updatedAt` are the first and last path timestamps.
   - `models` lists models in order of first use, excluding `<synthetic>`.
   - Cost is the last `cost-state`'s `totalCostUSD`.
   - The title is the custom title, else the AI title, else the first prompt shortened.
9. **Robustness.**
   - A malformed line is skipped.
   - A missing parent or a cycle ends the walk at that point.
   - Unknown record types, block types, and fields are ignored.

**Measured in the Swift app** on 166 real sessions (406 MB):
- All of them parse in 3.6 s, and the slowest (11 MB) takes 0.19 s.
- Of 13,689 tool calls, 44 have no result and none are orphaned.
- Of the task notifications, 195 fold into calls. The other 140 are standalone events with no
  `tool-use-id`, so every notification that names a call is matched.
- All 31 subagent files attach.
- 137 saved outputs are restored, and 16 fall back to the preview.
- No user text is left starting with a tag.

### Kiro (observed November 2026)

Observed with Kiro IDE and `kiro-cli` 3.6.2, in a scratch repo. Kiro has two on-disk formats,
split by **agent engine, not by app**:

| Format | Written by | Store |
|---|---|---|
| **`kiro-v3`** | Kiro IDE, and `kiro-cli` on the v3 engine (`--v3`, the default for interactive chat) | `~/.kiro/sessions/<workspace hash>/sess_<uuid>/` |
| **`kiro-cli-v2`** | `kiro-cli` on the v2 engine (`--v2`, and the default for `--no-interactive`) | `~/.kiro/sessions/cli/<uuid>.{json,jsonl}` |

- **Listing sessions.** `kiro-cli chat --list-sessions` lists sessions from both stores for the
  current directory, labels each one `v2` or `v3`, and includes IDE sessions.
- **The SQLite database isn't a store.** The CLI's database
  (`~/Library/Application Support/kiro-cli/data.sqlite3` on macOS) has `conversations` and
  `conversations_v2` tables, but both were empty after these sessions.
- **The older layout isn't read.** Older Kiro versions used
  `globalStorage/kiro.kiroagent/workspace-sessions/` plus execution blobs. Current Kiro doesn't
  write it (only `profile.json` is there), so neither source reads it.

#### Kiro v3

**Layout**

```
~/.kiro/sessions/
  <workspace hash>/                 first 16 hex chars of sha256(workspace path)
    .index/index.json               {entries: [{id, title, createdAt, lastModifiedAt,
                                     workspacePaths, rootPaths, status, ...}]}
    sess_<uuid>/
      session.json                  id, title, workspacePaths, rootPaths, createdAt,
                                    lastModifiedAt, modelId, agentMode, status, settings
      messages.jsonl                event log, one {id, timestamp, payload} per line
      sub-executions/<subSessionId>.jsonl   one subagent's event log, same line shape
      snapshots/<8 hex>/<file>, .hash       file contents before and after the agent's edits
                                            (Kiro checkpoints); not read
~/.kiro/session-index/<workspace hash>.jsonl   {op: "add", sessionPath, at} journal
```

- **Index.**
  - Read `.index/index.json` for each workspace folder. It gives the title, dates, and
    workspace paths without opening any session.
  - Fall back to each `session.json` if the index is missing or stale (it records
    `dirMtimeMs`).
  - The folder name is a hash, so **the path comes from `workspacePaths`, never from the name**.
  - A session can have more than one workspace path, and the repo filter matches any of them.
- **IDE vs. CLI.**
  - Nothing reliably says which app wrote a session.
  - `session.json` differs only in a few settings fields: `autopilot` on the IDE session, and
    `autoMoveToBackground` and `universalBackgroundTool` on the CLI one.
  - The display name is "Kiro", with no attempt to tell the two apps apart.

**`payload.type` values**

| Type | Use |
|---|---|
| `user` | Keep. `content` (string), `documents`, `images`. A user turn. `images` is a list of `{data, mimeType}` with base64 `data` (a pasted 450 KB PNG was 600 KB of base64). `_meta.kiro.userMessageTag` matches the next `turn_start`. |
| `assistant` | Keep. `operationType: "Say"` is visible text. `operationType: "Reasoning"` has placeholder content (`"..."`) plus a signature, so it becomes an empty thinking block. Several `Say` records in one turn are one assistant message. |
| `tool_call` | Keep. `toolCallId`, `toolName`, `args` (an object), `title` ("Run Command", "Replace in File"), `status` (`pending` when written). |
| `tool_result` | Keep. `toolCallId`, `content` (string), `success`, `status` (`completed`, `approved`, `failed`), `kind` (`execute`, `read`, `edit`), and `filePath` on `edit` results. Pair it with its call by `toolCallId`. A shell command with a non-zero exit is `status: failed`, `success: false`, and renders as an error. |
| `pending_interaction`, `interaction_resolved` | Keep as a badge on the tool call. They're tool-approval prompts and answers. Their `toolCallId` is sometimes prefixed (`run_command_<id>`), so match on `modelToolUseId` when present and strip the prefix otherwise. `selectedOption` (`accept`, ...) shows whether the call was allowed. **Approvals for a subagent's tool calls are written here in the parent log, not in the subagent's file**, so matching runs across both. A `toolCallId` of `turn_approval_<...>` with `question: "Review changes"` and options `accept` / `reject` is an approval of the turn's file edits as a whole, tied to no single call. It renders as an `approval` notice in the loop ("Changes accepted"). |
| `sub_agent_start`, `sub_agent_complete` | Keep. A subagent (see the parsing rules). `start` has `subSessionId`, `subAgentName` (e.g. `general-task-execution`), `prompt`, `explanation`, `toolName` (`invoke_sub_agent`) and `toolArgs` (a JSON string). `complete` has `subSessionId`, `response`, `status` (`success` or `error`) and `errorMessage`. |
| `turn_start`, `turn_end` | Turn boundaries (`turnId`, `executionId`, `stopReason`: `end_turn` or `cancelled`). Used to group a loop. Not rendered, except that `cancelled` becomes an `interrupted` notice. |
| `session_start` | Drop. It holds the system prompt (`content`) and `agentType`. It was present in CLI v3 sessions and missing from the interactive IDE one, so nothing may depend on it. |
| `agent_note` | Drop. Injected `<session_context>`. |
| `steering_inclusion` | Render as a small `context` note ("Steering: product.md, ..."). It lists the steering files included in the turn. |
| `session_metadata`, `usage_summary`, `session_event` | Drop. `usage_summary` credit totals could go in the header later. |

**Parsing rules**

- **Order by line, not by timestamp.** Timestamps aren't monotonic within a turn: `turn_end` was
  written 7 ms before `usage_summary` but appears after it.
- **Tools seen.**
  - `execute_bash` (`command`, `cwd`, optional `description`)
  - `read_file` (`path`)
  - `str_replace` (`path`, `oldStr`, `newStr`)
  - `fs_write` (`path`, `text`), which creates a file

  The tool summary uses `description` or `title` for tools it doesn't know.
- **Tool results are plain strings.** Shell output has the form `Output:\n...\n\nExit Code: N`.
  It includes `git commit` output, so commit hashes in it count as authorship evidence.
- **A message sent mid-turn cancels the running turn.** Kiro doesn't queue it the way Claude
  Code does.
  - The running turn ends with `turn_end` `stopReason: cancelled`, and its `usage_summary` says
    `aborted`.
  - The new `user` record follows about 20 ms later and starts a new turn.
  - Render a cancelled turn as its partial work plus an "Interrupted" notice, then the new user
    turn. The format doesn't say whether the user pressed stop or sent a message, so the notice
    claims neither.
- **Subagents.**
  - The parent log has no `tool_call` for `invoke_sub_agent`. The source makes a `ToolUse` at
    the `sub_agent_start` record: name `invoke_sub_agent`, input parsed from `toolArgs`, and id
    `subSessionId`.
  - Its result is the `sub_agent_complete` with the same `subSessionId`. `response` is the
    result text, and `status: error` makes it an error. A cancelled subagent reports
    `"Sub-agent execution was cancelled"`.
  - The subagent's conversation is `sub-executions/<subSessionId>.jsonl`, parsed with the same
    rules. That file has **no `user` record**, so its first turn is made from
    `sub_agent_start.prompt`. Its records carry `subExecutionId`. It's labeled with
    `subAgentName` and titled with `explanation`.
  - Subagents can run in parallel, so their `start`, `complete`, and approval records interleave
    in the parent log. Pair them by `subSessionId`, never by order.
- **No git branch** is recorded anywhere.
- **Models** come from `session.json` `modelId`. For example, `auto` means the server picks.
- **Reasoning comes after its message.** A message's `Reasoning` record is written after its
  `Say` or `tool_call` records.
  - Assistant records are grouped per response message (`responseMessageId`, or the `Say` id
    without `-say`), with the thinking block first.
  - A Kiro turn therefore becomes several assistant turns, like Claude Code API calls.
- **Approval keys.** `str_replace` approvals use the bare `toolCallId`, with no
  `modelToolUseId`. An approval matches a call when its key equals the call id or ends in
  `_<call id>`.
- **Edit results** have `status: approved`, not `completed`, and carry
  `_meta.kiro.checkpoint`.
- **Turn-level approvals** show as `_meta.kiro.type: turn_approval`, with a `files` list, on the
  pending record. On the resolved record they show as `askKind: turn_approval`.
- **Subagent logs** have no `turn_start` or `turn_end`. Each starts with its own
  `steering_inclusion`.
- **A cancelled subagent can still finish its answer** in its own log. The parent's
  `sub_agent_complete` decides the result.
- **IDE tool output contains `\r\n`.** It's left as is.
- **Neither index has the first prompt.** Listing reads `messages.jsonl` up to the first `user`
  record.
- **Not observed:**
  - compaction (impractical to trigger by hand)
  - a rejected approval
  - a denied tool call
  - nested subagents

  The unknown-record rule keeps the parser from failing. The real-data smoke test reports every
  payload type it doesn't know, which is how the first compacted session will get noticed.

#### Kiro CLI v2

**Layout**

```
~/.kiro/sessions/cli/
  <uuid>.json      session_id, cwd, created_at, updated_at, title (the first prompt),
                   session_created_reason, session_state {conversation_metadata,
                   rts_model_state {model_info, ...}, permissions, agent_name}
  <uuid>.jsonl     event log, one {version: "v1", kind, data} per line
```

**Index.** Read the `.json` files, which hold the `cwd`, the dates, and the title. The `.json`
also has a copy of the conversation (`user_turn_metadatas`), but the parser uses the `.jsonl`.

**`kind` values** (`data.content` is a list of `{kind, data}` items)

| Kind | Use |
|---|---|
| `Prompt` | A user turn. Items of kind `text`. `data.meta.timestamp` is Unix seconds, and **it's the only per-record timestamp in the format**. |
| `AssistantMessage` | An assistant turn. Items of kind `thinking` (empty `text`; the content is only `redactedContent` bytes, so it becomes an empty thinking block), `text`, and `toolUse` (`toolUseId`, `name`, `input`). One message can hold several `toolUse` items. |
| `ToolResults` | Results. Items of kind `toolResult` with `toolUseId`, `status` (`success` or `error`), and `content` as a list of `text` or `json` items. A denied call is an `error` result whose text starts "Permission request failed". |

**Parsing rules**

- **Pairing.** Results pair with calls by `toolUseId`.
- **Tools seen.**
  - `glob` (`pattern`, `path`)
  - `read` (`operations`)
  - `write` (`command`, `path`, `content` or `oldStr`/`newStr`)
  - `shell` (`command`, `working_dir`). Its results are `json` items with `exit_status`,
    `stdout`, and `stderr`, and they include `git commit` output.
- **Timestamps.**
  - Each user turn gets its `Prompt` timestamp.
  - Assistant turns take the timestamp of the prompt before them.
  - The session's start and end come from `created_at` and `updated_at`.
- **No git branch** is recorded anywhere.
- **Models** come from `session_state.rts_model_state.model_info.model_id`.
- **A failing command isn't marked failed.** A shell call that exits 1 still has `status:
  success`, and only the JSON item's `exit_status` (`"exit status: 1"`) shows the failure. The
  source treats a non-zero exit as an error, which matches Kiro v3 and Claude Code.
- **Shell results** render as stdout verbatim, then stderr, then `Exit status: N` when it isn't
  0. Other `json` items render as pretty JSON.
- **Call labels.** A tool input can carry `__tool_use_purpose`, which becomes `ToolUse.title`.
- **No separate title.** The `.json` `title` is the first prompt, so the summary has no `title`
  and uses it as `firstPrompt`.
- **`ToolResults` records** also have a `results` map with the structured kind (`ExecuteCmd`,
  `FileWrite`, ...) and the outcome. It isn't read.
- **Not seen:** images, a result with no call, and compaction.

### Fixtures from real sessions

Kiro fixtures come from scratch-repo sessions that hold no private data. Before committing:
- Rewrite absolute paths to neutral ones, such as `/home/user/project/...`.
- Cut the `session_start` system prompt and steering paths down.
- Swap pasted screenshots for a tiny PNG.

| Session | Format | Covers |
|---|---|---|
| `3089cdb1` | Kiro CLI v2 | glob, read, edit, a denied shell call, then shell and `git commit` on resume |
| `f9824f35` | Kiro CLI v2 | a failing command, then editing two files |
| `sess_2a05a1d7` | Kiro v3 (CLI) | a question, then `str_replace` and `git commit` on resume |
| `sess_08069dec` | Kiro v3 (IDE) | a pasted image, a message sent mid-turn (cancelled turn), a failed shell command, two parallel subagents (one cancelled), `fs_write` creating a file, a turn-level "Review changes" approval |

## Cheap session indexing

A full parse of every session is too slow for listing, so each source builds `SessionSummary`
cheaply. Search does full parses only for the sessions that pass its filters.

### Claude Code

Three cheap passes over the file. Node has no `mmap`, and the title search touches the whole file
anyway, so `LoadedFile` reads it into one buffer.

- **Head.** Read lines from the start until the first prompt, `cwd`, and `startedAt` (the first
  `timestamp` on any record) are known.
  - There's no fixed byte budget, because real first prompts end as far as 1.1 MB into the file,
    behind pasted images.
  - Once `cwd` and `startedAt` are known, only lines containing `"user"` are decoded.
- **Titles.**
  - Search the whole file with `Buffer.indexOf` for the tokens `"custom-title"` and
    `"ai-title"`, quotes included, and decode only the matching lines.
  - Inside JSON string content every `"` is escaped as `\"`, so transcript text that mentions
    these record types can't match.
  - The last `custom-title` wins, else the last `ai-title`.
- **Tail.** Read lines backwards from the end until one has a top-level `timestamp`, which gives
  `updatedAt`.
- **First prompt.** The first `user` record that isn't `isMeta`, a sidechain, or a tool result,
  and that still has text after injected spans and IDE context are stripped.
  - If its only content is images, the prompt is `[Image]`.
  - Slash commands and task notifications don't count. But if a session has nothing else, the
    first slash command (`/name args`) is used.
  - It's capped at 1,000 characters.
- **Filesystem data.** `sizeBytes` and `mtime` come from the filesystem, and `mtime` is the
  fallback for missing timestamps.
- **Display title.** The title, else the first prompt on one line cut to 100 characters, else
  "Untitled session".
- **Folders.** A folder with no top-level `*.jsonl` is skipped. Many real folders only hold a
  `memory/` directory.

**Measured in the Swift app** on 166 real sessions (406 MB): 0.28 s cold, and 0.02 s from the
cache.

### Kiro

- **Kiro v3** reads each workspace's `.index/index.json`, falling back to `session.json`. It then
  reads `messages.jsonl` only up to the first `user` record, for the first prompt.
- **Kiro CLI v2** reads each `<uuid>.json`.

### Cache

- **Location.** Summaries are cached in `$XDG_CACHE_HOME/ai-chat-export/session-index.json`,
  which defaults to `~/.cache/...` on both platforms.
- **Layout.** One file serves every store:
  `{formatVersion, entries: {<store>: {<path>: {mtimeMs, size, summary}}}}`. An entry is used only
  when its mtime and size still match.
- **Format version.** The file carries a `formatVersion`. Bump it whenever indexing logic
  changes.
- **Cleanup and saving.** Each store prunes only its own deleted sessions. Saving re-reads the
  file and writes back only the stores that changed, so two stores in one process don't
  overwrite each other. A corrupt file, or an entry with the wrong shape, counts as a miss.
- **Only Claude Code uses the cache.** The Kiro stores read their own index files, which are
  already cheap.

**Measured in TypeScript** on 175 real Claude Code sessions: parsing and rendering all of them
takes 2.2 s, about the same as the Python engine. The largest session (19.8 MB) exports in
0.06 s.

Parsed conversations aren't cached. Each search parses again, and a few seconds is fine for this
workflow.

## Stores and configuration

The config is optional and sits on top of auto-discovery. With no config file, every default
store that exists on the machine is searched.

- **Default stores** are named after their formats and sit at their default roots:
  - `claude-code` at `~/.claude/projects`
  - `kiro-v3` at `~/.kiro/sessions`
  - `kiro-cli-v2` at `~/.kiro/sessions/cli`

  With no config, refs look like `claude-code:0e75e567`.
- **The config file** is found in this order:
  1. `--config PATH`
  2. `--project DIR`: that project's own file,
     `$XDG_CONFIG_HOME/ai-chat-export/projects/<project key>/config.toml`
  3. `CHAT_EXPORT_CONFIG`
  4. `$XDG_CONFIG_HOME/ai-chat-export/config.toml` (default `~/.config/...`)

  A missing file is fine.
- **Per-project config.** The setup prompts in the README register the server per project, with
  `mcp --project <root>`.
  - The project key is the absolute path with `/`, `\` and `:` replaced by `-`, as Claude Code
    names its project folders: `/Users/me/src/app` becomes `-Users-me-src-app`.
  - A missing project file means the defaults. It never falls back to the user-level file, so
    one project's settings can't leak into another's.
  - `stores` reports the path it looked for as `config.path`, which is how an agent finds the
    file to edit.
- **One file for every harness.** It's a file, not settings in each harness's MCP launch
  arguments, so the harnesses can't drift apart. With `--project`, every harness set up in that
  project reads the same project file.

```toml
auto_discover = true                 # include default stores that exist (default true)

[[store]]                            # a second Claude Code profile
name   = "claude-work"
format = "claude-code"
root   = "~/.claude-work/projects"

[[store]]                            # same name as a default: overrides its root
name   = "claude-code"
format = "claude-code"
root   = "~/custom/claude/projects"

[[store]]                            # sessions synced from another machine
name     = "devbox"
format   = "kiro-v3"
root     = "~/mnt/devbox/.kiro/sessions"
path_map = { "/home/me/src" = "/Users/me/src" }

[[store]]
name    = "kiro-cli-v2"                # a default's name: format and root may be left out
enabled = false                      # never search this store

[search]
default_base  = "main"               # used when no base is given and origin/HEAD is unset
window_days   = 7                    # default window without a change
pad           = "48h"                # change-mode padding before the first commit
default_limit = 15

[export]
dir = "~/chat-exports/outbox"        # delivery target for deliver_bundle; previews always go to temp

[scrub]
patterns = [                         # extra redaction rules: name, regex, optional flags (imsu)
  { name = "internal-token", regex = "itk_[A-Za-z0-9]{32}" },
  { name = "ticket", regex = "secret-ticket-[0-9]+", flags = "i" },
]
```

**Store rules**
- Names match `[a-z0-9][a-z0-9-]*` and must be unique. A configured store with the same name as a
  default replaces the default. For a default's name, `format` and `root` may be left out, which
  is how `enabled = false` turns a default store off. With `auto_discover = false`, only
  configured stores exist.
- **`path_map` maps paths for matching only.** Search uses it to rewrite path prefixes in a
  session's `cwd`, workspace paths, and written-file paths before repo matching. Without it,
  sessions from another machine never match a local repo. The longest prefix wins, and it must
  end on a path component (`/home/me` doesn't match `/home/meow`). Exports still show paths as
  the harness recorded them.
- `root` expands `~`. A root that doesn't exist reports `missing` and isn't an error.
- **Stores are fixed when the server starts.** No tool argument takes a store path, so an agent
  can't point the server at an arbitrary directory.

**Scrub patterns**
- `[scrub] patterns` run after the built-in rules. Each redacts as `[redacted: <name>]` and is
  counted under its name.
- Patterns use JavaScript regex syntax. Python-style inline flags such as a leading `(?i)` don't
  compile, so use `flags = "i"` instead.
- A pattern is skipped with a warning when:
  - it doesn't compile
  - it can match an empty string, which would put a redaction mark between every character
  - it's too slow
- **The speed check.** When the config loads, each pattern runs against long synthetic strings
  that make backtracking blow up. It runs in a `node:vm` context with a deadline, so a
  catastrophic pattern such as `(a+)+$` is cut off rather than hanging. Taking over 50 ms means
  rejection.
- The check can't prove a pattern is fast on every input, but it catches the usual culprits.

**Config problems**
- Problems become **warnings** in every search and export result, and the rest of the config
  still applies. That covers unknown keys, bad format names, duplicate names, and bad patterns.
- A bad config never stops the server from starting. That includes a missing `--config` file
  and invalid TOML, both of which give a warning and the defaults.
- `ai-chat-export stores` shows the resolved stores, where each came from (`default` or
  `config`), whether each is `ok`, `missing`, or `disabled`, and the warnings.

`CHAT_EXPORT_HOME`, which tests use to fake `$HOME`, applies to every default path.
`test/support/setup.ts` points `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` at a throwaway directory
for every test, so no test reads the real config or writes the real cache.

## Search

All of this lives in the core (`src/core/search/`), and the CLI and MCP both expose it.
`find.ts` is the entry point, built on `git.ts`, `paths.ts`, `signals.ts`, `text.ts`,
`dates.ts`, and `outline.ts`.

```
stores ─▶ SessionSummary index (cheap) ─▶ filter: store, repo, time window
       ─▶ full parse of each survivor ─▶ change signals and/or text match
       ─▶ tier and sort ─▶ compact rows (scrubbed) ─▶ caller
```

- **A failed parse doesn't sink the search.** The session stays in the list with
  `parse_error: true` and the reason "could not be parsed". With a query, it's dropped instead,
  since it can't be checked against the terms. With a change, it's `time_only`.
- **Large searches get a warning, never a refusal.** When more than 500 sessions pass the
  filter, the call still runs and adds a warning suggesting a narrower window or a repo.
  - **Measured** on 180 real sessions: a plain search takes 1.1 s, a `scope=all` text search
    1.4 s, and a change search on one repo 0.3 s.
  - At that rate, 500 sessions is a few seconds.
- **A `repo_path` outside git** is matched as the path given, with a warning, rather than being
  an error. A change search does need git.
- **Every store is searched, whichever harness is calling.**
- **The agent ranks, with reasons, and the human decides.** Nothing is included automatically.

### `find_sessions`: one operation with optional filters

| Parameter | Meaning |
|---|---|
| `repo_path` | An absolute path inside a git repo. Keeps sessions whose `cwd` or workspace paths (after `path_map`) are the repo root, inside it, or inside one of its `git worktree list` worktrees. Omit it to search every repo. Required when `change` is given. |
| `change` | An object. Its presence turns on change signals and tiers. Fields: `base?`, `pad?`, `include_uncommitted` (default true), `include_untracked` (default false). |
| `query` | Text. Every term must appear (AND), and `"quoted phrases"` match as a unit. With `change`, the query **filters** and never changes ranking. |
| `scope` | `user` (default) searches the title, first prompt, and user turns. `all` adds assistant text, thinking, tool inputs and results, and subagents. |
| `since`, `until` | Any supported [date form](#dates). |
| `stores` | Store names to limit the search to. |
| `session_id` | The caller's own session id, if its harness exposes one. |
| `limit` | Default 15 (configurable), maximum 50. |

**Sessions started outside the repo** fail the repo filter even if they edit files inside it. A
session started in a parent directory is an example. They're found by searching without
`repo_path`.

### Dates

`since`, `until`, and `pad` are parsed in `search/dates.ts`.

| Form | Examples | Meaning |
|---|---|---|
| ISO date | `2026-11-20` | Local midnight. For `until`, the end of that day. |
| ISO date-time | `2026-11-20T09:30`, `2026-11-20T09:30:00Z`, `...+13:00` | Local time when there's no offset |
| Relative duration | `30m`, `48h`, `7d`, `2w` | That long before now. `pad` only accepts this form. |
| Keyword | `now`, `today`, `yesterday` | `today` and `yesterday` are local midnight, and the end of the day when used for `until` |

Input that can't be parsed is an error that lists the accepted forms. It's never silently
ignored.

### Time window

The window comes from the first rule that applies:
1. If `since` or `until` is given, it's used, with or without `change`.
2. With `change`, the window runs from the first commit's author time minus `pad` (default 48 h)
   to now. If the branch has no commits yet, it's the last `pad`, with the note "no commits on
   this branch yet; window is the last 48 h".
3. Otherwise, it's the last `window_days`.

A session is in the window if `[startedAt, updatedAt]` overlaps it.

### Change signals

**Base.** The base comes from the first source available:
1. `change.base`
2. `default_base` from the config
3. `git symbolic-ref --short refs/remotes/origin/HEAD`
4. the first of `main` and `master` that exists

Each candidate is tried as given, then as `origin/<name>`. The result always reports the resolved
base and where it came from (`argument`, `config`, `origin_head`, or `fallback`), so a wrong guess
shows up right away. That matters most for a stacked change.

**Range.**
- Commits are `merge-base..HEAD`.
- Committed files are `git diff --name-only <merge-base>..HEAD`.
- With `include_uncommitted`, working-tree and index changes are added as a separate list:
  `git diff --name-only <merge-base>` minus the committed set.
- With `include_untracked`, `git ls-files --others --exclude-standard` is added as well. It's
  off by default because it picks up build output and scratch files.

| Signal | Evidence string (example) | Notes |
|---|---|---|
| Files touched | `edited 4 of 11 changed files: a.py, b.md, ...`, plus `(2 uncommitted)` when it applies | The session's repo-relative `filesWritten`, intersected with the changed files. Includes subagents and excludes failed edits. |
| Commit made | `made 2 of 6 commits: 1a2b3c4d, ...` | `[branch hash]` lines in tool output that match a commit in range. This is authorship evidence. Both Kiro formats keep this output. Claude Code agents often commit with `git commit -q`, which prints no such line, so this rarely fires for Claude Code. |
| Branch | `branch feature/x matches`, `branch y differs`, `branch unknown (store doesn't record it)` | Only Claude Code records the branch. |
| Commit mentioned | `mentions 2 of 6 commits: ...` | Any other hex prefix of 7+ characters that matches a commit in range: `git log` output, later sessions, or injected git status. It shows the session talked about the commit, not that it made it. |
| Activity | `active 2026-11-20 09:10–11:45 (3 commits in range)` | Always shown, in local time. |

**Base resolution errors.**
- A `change.base` that doesn't resolve is an error, because the caller asked for it.
- A `default_base` from the config that doesn't resolve gives a warning, and resolution moves
  on to `origin/HEAD`.
- File lists come from `git ... -z`, so unusual file names aren't quoted or mangled.

### Tiers

| Tier | Rule |
|---|---|
| **strong** | Made a commit in range, or touched a changed file (committed or uncommitted). |
| **possible** | Not strong, and either the branch matches or the session mentions a commit. |
| **time_only** | Only the time window overlaps. |

- **Sorting.** Rows sort by tier. Within a tier, they sort by the number of changed files touched,
  then commits during the session, then `updatedAt`, all descending.
- **No numeric score.** Every row carries its `reasons` instead. A branch mismatch is reported
  but never demotes a row.
- **Without `change`,** `tier` is null. Rows then sort by text hits when there's a query, and
  then by recency.

### Text matching

- **Normalization.** Text and terms are normalized the same way: `normalize('NFKD')`, combining
  marks removed, `toLocaleLowerCase('und')`, `ß` as `ss`, and whitespace collapsed.
  - These are whole-string native operations, so matching stays fast on megabytes of tool
    output. Folding character by character took 64 s for a `scope=all` search over 180 sessions;
    this takes 1.4 s.
  - JavaScript has no `casefold`, so tests cover `ß`, `İ`, ligatures, and accented Latin.
- **Snippets.** A snippet is cut from the original text. Its position comes from folding one
  code point at a time with a position map, but only for the one piece of user text it's taken
  from.
- **Matching.** Terms match as substrings. A session matches when every term appears somewhere
  in its scoped text.
- **`text_match`** reports:
  - total hits
  - hits per field: `title`, `first_prompt`, and `user_turns`, plus `assistant` and `tools`
    when `scope=all`. Thinking counts under `assistant`.
  - **One snippet** of about 120 characters around the first hit. It always comes from user
    text, and there's none when every hit is in agent text.
- **No regex, relevance scoring, or embeddings.** The calling agent is the semantic layer: it can
  retry with synonyms, or read outlines.

### "This session"

- **The client name.** The MCP server reads it from the initialize handshake
  (`getClientVersion()`). A table maps known client names to formats. Filling it in is a manual
  Phase 5 step.
- **When a row gets `likely_current: true`:**
  - `session_id` was given and matches the row. Then only that row is flagged.
  - Or no `session_id` was given, and all of these hold:
    - the row's format matches the client's
    - it was updated in the last 10 minutes
    - it's inside `repo_path`, when one is given
- **Several matches.** If several rows qualify, all are flagged, and the agent is told to ask.

### Results

The CLI prints this as JSON. MCP returns it as `structuredContent` plus a short text table.

```json
{
  "searched": {
    "stores": [{"name": "claude-code", "format": "claude-code", "root": "~/.claude/projects",
                "origin": "default", "status": "ok", "sessions": 412}],
    "repo": {"root": "...", "worktrees": ["..."], "branch": "feature/x"},
    "window": {"from": "...", "to": "...", "derived_from": "first_commit_minus_pad"},
    "change": {"base": "origin/main", "base_source": "origin_head", "merge_base": "1a2b3c4d",
               "commits": 6, "committed_files": 11, "uncommitted_files": 2, "note": null},
    "query": {"terms": ["export", "parser"], "scope": "user"}
  },
  "total": 23,
  "returned": 15,
  "omitted_by_tier": {"strong": 0, "possible": 2, "time_only": 6},
  "candidates": [
    {
      "ref": "claude-code:0e75e567", "store": "claude-code", "format": "claude-code",
      "title": "...", "first_prompt": "... (≤160 chars)",
      "started_at": "...", "updated_at": "...", "user_turns": 14, "size_bytes": 812345,
      "paths": ["..."], "tier": "strong", "likely_current": false,
      "reasons": ["edited 4 of 11 changed files: ...", "branch feature/x matches", "active ..."],
      "signals": {"files_touched": ["..."], "files_touched_uncommitted": ["..."],
                  "commits_made": [], "commits_mentioned": ["..."], "branch_match": true,
                  "commits_during": 3},
      "text_match": {"hits": 5, "where": {"title": 1, "user_turns": 4}, "snippet": "..."},
      "parse_error": false
    }
  ],
  "warnings": []
}
```

- **Refs are the handles.** Ranks aren't, and there are no cursors or offsets.
- **Truncation cuts from the bottom**, and `omitted_by_tier` says what was cut. Without a change
  it's null, and `total` minus `returned` gives the count.
- **`window.derived_from`** is one of `since_until`, `first_commit_minus_pad`,
  `pad_before_now`, or `window_days`.
- `searched.change` also carries `branch`. `searched.repo` is null without a `repo_path`.
- **Everything returned is scrubbed**, with the built-in rules and the config patterns. That
  covers titles, first prompts, snippets, paths, reasons, and signal file lists, and outlines
  too. Other than those, no transcript content is returned.
- **Paths are shown as recorded**, even when `path_map` rewrote them for matching.

### Outline

`get_session_outline(ref, repo_path?)` returns:
- the title, store, time range, `cwd`, branch, and models
- the user-turn and subagent counts
- the numbered user prompts, each truncated to about 200 characters, at most 50 of them, with a
  note when some are cut
- `filesWritten`, repo-relative when `repo_path` is given
- the commit hashes the session made, as its `git commit` output printed them (short)
- warnings, such as a `repo_path` outside git

It's scrubbed like search results. Prompts include slash commands (`/name args`) and `[Image]`
for pasted images.

## Scrubbing

`scrub.ts` runs on the normalized model **before rendering**. It walks every text field:
- the title, `cwd`, workspace paths, and git branch
- user and assistant text
- tool inputs (every JSON string value), call labels, and the paths in `filesWritten`
- tool results
- subagents
- notifications
- command output

Each match is replaced with `[redacted: <rule>]`. Per-rule counts go into the manifest and the
preview summary.

**Built-in rules**

- AWS access key ids (`\b(AKIA|ASIA)[0-9A-Z]{16}\b`)
- AWS secret keys and session tokens: values after `aws_secret_access_key`, `SecretAccessKey`,
  `aws_session_token`, or `SessionToken`, in key=value, YAML, and JSON shapes
- `Authorization:` and `X-Amz-Security-Token:` header values, and `Bearer <token>`
- `Cookie:` and `Set-Cookie:` header values
- JWTs (`eyJ…\.eyJ…\.…`)
- PEM private key blocks
- Pre-signed URL signatures (`X-Amz-Signature=`, `X-Amz-Credential=`)

Users add organization-specific formats through `[scrub] patterns`.

**What scrubbing doesn't cover**

- **Images can't be scrubbed.** The preview summary gives each session's image count, so the user
  can check them.
- **Scrubbing targets credentials, not confidentiality.** Internal paths, code, and command
  output stay in. Whoever delivers a bundle decides whether its audience may see that.

## HTML output

`render/html.ts` turns a `Conversation` into one HTML string.

### Safety rules

- **One file.** CSS is inline in `<style>`, and images are `data:` URIs. Nothing loads from the
  network. Collapsing uses native `<details>`, so there's no JavaScript at all.
- **Content-Security-Policy.** A `<meta>` CSP blocks every request and script, as a second guard
  behind the escaping:
  `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`
- **Escaping.** Every piece of transcript text is HTML-escaped (`& < > " '`). Raw HTML in
  markdown becomes **visible escaped text**, so it's neither executed nor silently dropped.
- **Links.** Link destinations must be `http`, `https`, or `mailto`. Anything else renders as
  text.
- **Markdown images never load.** They become "[image: alt]", linked when the URL is safe.
- **Code-fence languages** are filtered to safe characters.
- **`check.ts`** verifies every rendered document. It checks for:
  - no `<script>` or `<link>`
  - no `url(` or `@import` in the CSS
  - only `data:image/` sources
  - the CSP
  - balanced tags

  Because all text is escaped, an unbalanced tag would mean an escape was missed. Its failures
  report booleans and tag names, never document text.

### Markdown

Markdown is parsed with `markdown-it`:
- the `commonmark` preset, plus tables and strikethrough
- `html: false`
- no linkify
- `validateLink` allowing only the three schemes
- an `image` render rule that emits the `[image: alt]` text

markdown-it is mature and CommonMark-compliant, and it's what VS Code's markdown preview uses.
Other options were rejected:
- `marked` isn't safe by default and no longer sanitizes.
- `remark`/`micromark` would mean writing a second renderer.

### Look

The look is ported from Notor's HTML exporter:
- its color variables
- message blocks and role labels
- `<details>` styling
- status badges

Light and dark mode follow `prefers-color-scheme`, and the CSS lives in `render/styles.ts`.

### The user-first view

This is the only view. It's laid out for someone reviewing what the human directed.

- **Header.** The title, then rows for Harness, Project(s), Branch, Date, Model(s), Cost, and
  Prompts (the human-turn count). For a change bundle there's also a Change row: its label and
  the overlap of the session with the commit window. Rows show only when known. The date range
  names the exporter's time zone (e.g. `PST`).
- **Prompt outline.** A numbered list at the top with the first line of every user turn, each
  linked to its turn. This is the skim path.
- **User turns** are full width, visually prominent, and always expanded. They include:
  - queued mid-turn messages, shown where they were delivered
  - slash commands, as a monospace `/name args` line with collapsed output
  - IDE context, as a small muted line (a selection is a collapsed `<details>`)
  - pasted images

  A user turn holding only orphaned tool results counts as agent work, not a human turn.
- **Each agent loop** is everything between two user turns.
  - The loop's **final assistant text is shown expanded**, since that's what the user read before
    replying. It's the loop's last assistant text block.
  - Everything before it goes in one collapsed `<details>`, in order: intermediate text,
    thinking, tool calls, and subagents. A tool call after the final text goes there too, which
    is unusual and normally means the loop was interrupted.
  - The summary line reads like `Agent work · 23 tool calls · edited 4 files · 2 subagents · 6 min`.
    The duration runs from the human turn to the loop's last timestamp, and spans under 30 s
    aren't shown.
  - **"Edited N files: …"** shows above the loop, not collapsed. Paths inside the session's
    project are relative to it.
- **Notices.** An always-visible block in the middle of a loop splits the agent work there, so it
  shows where it happened. That covers compaction, interruption, task events, and approvals.
  - Each part gets its own `<details>`.
  - Only the first part's summary carries the loop's duration.
  - API errors and retries show only with the `include_system_notices` option.
- **Inside agent work:**
  - Thinking with text is a collapsed "Thinking (Ns)". Empty thinking, the usual case, is a
    one-line "Thought for Ns".
  - Tool calls are collapsed `<details>`. The summary line has the tool name, a one-line summary,
    and a status badge (`error`, `no result`, an approval, or the last completion's status).
    - The one-line summary comes from `tool-summary.ts`: the command, the file path, the pattern,
      the agent type and description, or the harness's title for unknown tools.
    - The body has the input (pretty JSON), then the result or error, then each folded
      completion, then the subagent.
  - Saved output gets a note: it was too large for the transcript, the model saw only a preview,
    and it's shown in full from the saved copy, or it's the preview when the copy is gone.
  - Subagents render inside their tool call, with "Prompt" and "Assistant" boxes rather than the
    user-first layout.
  - Compaction is a dashed divider ("Context compacted automatically") with a collapsed summary.
- **Truncation** (on by default) applies to tool input, tool output, and command output. It keeps
  the first 200 lines and at most 100,000 characters, then adds "N more lines not shown".
- **Times** use the exporter's local time zone. Each carries an ISO 8601 `<time datetime>`. Tests
  pin UTC.
- **Footer.** It names the generator version and the session id.

### Images

- **Size cap.** Images are embedded at their original size. Any single image over 2 MB is replaced
  by a placeholder giving its size and media type.
- **Allowed types.** Only PNG, JPEG, GIF, and WebP are embedded. Other types (SVG can carry
  script) get the placeholder.
- **No rescaling.** In Node it would need `sharp`, a heavy native dependency.

### Render options

| Option | Default |
|---|---|
| `include_thinking` | on (collapsed) |
| `include_subagents` | on (collapsed) |
| `truncate_tool_output` | on |
| `include_system_notices` | off |

### File names

Each file is named `<store>_<yyyymmdd-HHMMSS of session start>_<first 8 of session id>.html`, for
example `claude-code_20261120-091000_1a2b3c4d.html`.

## Export, delivery, and the bundle contract

Publishing is always a separate, standalone process. This package's job ends when a complete,
previewed bundle is in the delivery directory.

### Preview, then deliver

1. **Preview.** `export_sessions` scrubs and renders the chosen sessions into a new bundle
   directory. That directory goes inside `out_dir` when one is given (created if missing),
   otherwise inside a new temp directory. `out_dir` is a parent, so several previews can share
   it.
   - It never writes inside `[export] dir`, and an `out_dir` there is refused.
   - It returns a preview summary and a `review_url`.
2. **Review.** The user opens the [review page](#review-in-the-browser), reads each session, and
   unchecks the ones to leave out. Their choices are saved beside the bundle.
3. **Deliver.** `deliver_bundle(bundle_path)` moves the kept sessions of a previewed bundle into
   `[export] dir`, where a publisher picks them up. Before moving anything it checks that:
   - the manifest passes schema validation
   - `bundle_digest` and every file's `sha256` still match, and there are no stray files, so
     nothing changed after the preview (`verifyBundle` in `export.ts`)
   - `[export] dir` is configured, and fails with a message saying to set it if not
   - at least one session is still checked

   With sessions unchecked, it copies only the kept files and writes a manifest listing just
   those, with a fresh `bundle_digest`, after verifying the *whole* preview. With nothing
   unchecked, the manifest and digest are delivered untouched. Either way the delivered bundle is
   a plain format 2 bundle; nothing in it records what was dropped.

   It copies the bundle into a `.partial-<name>` sibling inside the target, renames it into
   place, and only then deletes the preview copy. It copies rather than renames because the
   temp directory may be on another filesystem.
   - It never overwrites an existing bundle.
   - It removes the review state along with the preview.
   - Without `[export] dir`, bundles simply stay where they were previewed, which suits purely
     local use.

**Bundle names** are `<yyyymmdd-HHMMSS>_<label slug or "sessions">_<4 random hex>`. The name stays
the same from preview to delivery.

**Atomic writes.** A bundle never appears half-written under its final name, in either location.
It's written into a dot-prefixed sibling, `.partial-<name>`, with `manifest.json` last, and then
renamed. Publishers should ignore dot-prefixed entries.

### Review in the browser

Picking from a table in chat is the weak step: sessions are hard to tell apart until they've been
read. So the agent exports a permissive set (the strong and possible candidates) as one preview,
and the user picks on a local page where every session can be read in full.

- **The page.** `http://127.0.0.1:<port>/b/<bundle name>/` lists the bundle's sessions: title and
  ref, harness, start time, prompts, images, and redactions, each with a checkbox. Every session
  starts checked. A title opens the rendered file in a new tab. A Done button records that the
  user finished, and says to close the tab and tell the assistant.
  - It's plain HTML with no JavaScript. Each checkbox and the Done button is a small form that
    POSTs back and redirects to the page (`src/core/render/review.ts`).
  - Every value is escaped, as in the exports, and the page has its own CSP: nothing loads, and
    forms go back to the page's own origin only.
- **Review state** sits beside the bundle, never inside it, in
  `<parent>/.review-<bundle name>.json` (`src/core/review.ts`), so the bundle and its digest are
  untouched until delivery.
  - It holds `format` (1), the bundle name and `bundle_digest`, the `excluded` file names,
    `updated_at`, and `done_at`. Writes are atomic.
  - No file means everything is kept.
  - A state saved for another digest, or naming files the manifest doesn't list, is an error,
    never a silent reset.
  - Any change after Done clears `done_at`.
- **The server** (`src/review/server.ts`) is a front end, like the CLI and MCP.
  - The MCP server starts it on the first `export_sessions` or `get_review` call, on a free port,
    and closes it when the MCP connection closes. The link works as long as the chat's MCP server
    runs. After a restart, `get_review` serves the bundle again and returns a new URL, and the
    choices survive on disk.
  - `ai-chat-export review BUNDLE_DIR` serves one bundle in the foreground for CLI use.
  - It serves only bundles registered by its own process, by name, and only files their manifest
    lists, each with the export CSP as a header too. URLs never carry paths.
- **Guards.** It binds `127.0.0.1` only and makes no outbound requests.
  - The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, against DNS rebinding.
  - A POST must carry this origin in `Origin` (or `Sec-Fetch-Site: same-origin`), against
    cross-site form posts. Bodies are capped at 4 KB.
  - `Origin: null` is always refused. A page can force it, with `no-referrer` or a sandboxed
    frame.
  - Responses send `nosniff`, `Referrer-Policy: same-origin`, `no-store`, and no CORS headers, and
    refuse framing. The policy is `same-origin`, not `no-referrer`, because under `no-referrer`
    browsers send `Origin: null` on the page's own form POSTs, so the Origin check would refuse
    every toggle. Other sites still get no `Referer`.
  - There's no token in the URL. Anything running as the user can already read the bundle on
    disk. Other OS accounts on the same machine can reach `127.0.0.1` and so could view the page
    while it runs; that's accepted for a single-user workstation.

### The bundle

A bundle is one HTML file per session plus `manifest.json`. The manifest is described by
`schemas/manifest.v2.json` and versioned by `format_version`. A breaking change bumps the
version and gets a decision-log entry.
- **One source of truth.** The schema is defined once, in zod, in `src/core/manifest.ts`.
  Delivery validates against it, and the published JSON Schema is generated from it. A test
  fails if the committed file is stale; regenerate it with `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test`.
- **Delivery.** `deliverBundle` in `export.ts` re-verifies the copy inside `.partial-<name>`
  before renaming it, so a failed copy never appears under the final name.

| Field | Contents |
|---|---|
| `format_version` | `2` |
| `kind` | `"change"` or `"adhoc"` |
| `change` | `label?`, `repo`, `branch`, `base`, `merge_base`, `commits` (change bundles) |
| `adhoc` | `label`, `description` (ad-hoc bundles) |
| `created_at`, `generator` | Generator name and version |
| `created_by` | Optional, and never filled in automatically |
| `sessions[]` | `file`, `sha256` (of the file's bytes), `store`, `format`, `session_id`, `title`, `cwd`, `git_branch`, `started_at`, `updated_at`, `exported_at`, `user_turns`, `models`, `overlap`, `signals` (change bundles; null for ad-hoc ones), `redactions`, `images` |
| `extensions` | The `metadata` argument, copied untouched, so a publisher can receive details such as a review id without a schema change |
| `bundle_digest` | `sha256:<hex>` of the canonical manifest without `bundle_digest`. Each session entry carries its file's `sha256`, so this one digest covers every file. |

- **Checking a bundle in any language:**
  1. Hash each listed file and compare it with its entry's `sha256`.
  2. Make sure there are no files other than those and `manifest.json`.
  3. Drop `bundle_digest` from the manifest and serialize the rest canonically: keys sorted at
     every level and no whitespace, which is what Python's
     `json.dumps(m, sort_keys=True, separators=(",", ":"), ensure_ascii=False)` produces.
  4. Compare `sha256:` plus the hex digest of those UTF-8 bytes with `bundle_digest`.
- **`overlap`** is the session's span intersected with the span of the change's commit author
  times. It's null when they don't meet, for example a planning session before the first commit.
- **What a publisher owns:** remote layout, remote manifests, append-only merging across exports,
  and what to re-upload. It should check `bundle_digest` before publishing. An MCP publish tool
  should be marked `destructiveHint` and `openWorldHint`, so clients don't auto-approve it.

## MCP server

```
ai-chat-export mcp [--config PATH]
```

- **Code.** `src/mcp/server.ts` (`createServer`), `stdio.ts`, `clients.ts`, and `text.ts`. Every
  tool is a core call: `findSessions`, `sessionOutline`, `exportWithConfig`, `reviewSummary`,
  `deliverReviewed`.
- **Transport.** stdio only (`StdioServerTransport`). Logs go to stderr, never stdout, because
  stdout carries the protocol. The only listener is the
  [review page](#review-in-the-browser) on `127.0.0.1`, started on first use.
  - The server stops when the client closes the connection or stdin ends. The SDK transport
    doesn't treat end-of-stdin as a close by itself.
  - A test drives the built binary over real stdio, so stray stdout output would fail it.
- **Config.** It's read once at startup, and its warnings go to stderr as well as into every
  result.
- **Node check.** `bin.ts` checks the Node version before loading anything. A harness's `PATH`
  may find an older `node`, and that's then a clear message on stderr rather than a confusing
  failure.
- **Client logging.** `CHAT_EXPORT_LOG_CLIENT=1` logs the client's name and version to stderr
  once, as soon as they're known. This is for filling in `src/mcp/clients.ts`.
- **SDK weight.** `@modelcontextprotocol/sdk` brings about 85 transitive packages, mostly for
  its HTTP transports, which aren't used. That's accepted for the official SDK.

| Tool | Purpose | Annotations | Auto-approve? |
|---|---|---|---|
| `find_sessions` | [Search](#search) | `readOnlyHint` | Safe |
| `get_session_outline` | [Outline](#outline) | `readOnlyHint` | Safe |
| `export_sessions` | Scrub, render, and write a preview bundle. Returns the preview summary and `review_url`. | none (writes only to a new local directory) | Safe |
| `get_review` | The kept and unchecked sessions of a preview, whether the user pressed Done, and `review_url` | `readOnlyHint` | Safe |
| `deliver_bundle` | Check a preview, then move its kept sessions into `[export] dir` | `destructiveHint: false`, `idempotentHint: false` | **No.** This is the user's confirmation step. |

The tools are registered with `McpServer.registerTool`, with zod input and output schemas.
- **Results.** Each result has `structuredContent` (the JSON documented above) plus a short text
  table, for clients that show the model text only.
- **Errors.** Known errors come back as tool errors (`isError`) with a code prefix the agent can
  act on: `invalid_request:`, `session_not_found:`, `export_failed:`, `git_failed:`, or
  `not_confirmed:`.

**`export_sessions(refs, out_dir?, label?, description?, change?, metadata?, options?)`**
- `refs` must be explicit. The tool never picks sessions. The agent passes the strong and
  possible candidates, and the user picks among them on the review page.
- `change` takes the search shape plus `repo_path`. It records the change context and each
  session's overlap in the manifest.
- `metadata` is a flat object of strings, copied into `extensions`.
- `options` are the [render options](#render-options).
- It returns:
  - the bundle path, `review_url` (null, with a warning, if the page couldn't start), and a
    `file://` path per session
  - per session: size, user turns, image count, and redactions per rule
  - the manifest path, `bundle_digest`, and warnings

  It doesn't open a browser or a folder. The agent gives the user the link.

**`get_review(bundle_path)`** returns `included` and `excluded` (each `ref`, `file`, `title`),
`done`, `updated_at`, and `review_url`. It registers the bundle with the review server again, so
it also recovers the link after a restart. The agent calls it when the user says they're done,
and repeats the result back before delivering.

**Instructions and prompt**
- **The server's `instructions` field** sets the hard rules:
  - never deliver sessions the user didn't keep
  - show `reasons` verbatim
  - export the strong and possible candidates, and ask first only when the search is ambiguous
    (several `likely_current` rows, or nothing above `time_only`)
  - give the user `review_url`, say that redaction covers credentials only and that images can't
    be scrubbed, and wait until they say they're done
  - call `get_review` and repeat the kept and dropped refs before `deliver_bundle`
  - never paste transcript content into chat beyond what the tools return
- **The `export-chats` MCP prompt** carries the workflow: find, export a permissive preview, link
  the review page, read the review back, and deliver only after an explicit go-ahead.

**Human checkpoints**
- `export_sessions` takes only explicit refs, and writes only a local preview.
- The user picks on the review page. `get_review` reads their choices back for the agent to
  repeat.
- Only `deliver_bundle` puts a bundle where a publisher can see it, and only its kept sessions.
  Clients ask before running it, and it checks that every delivered file is exactly what was
  previewed.
- **Done confirms delivery.** Pressing Done on the review page is the user's confirmation of
  the selection. It's tied to the bundle digest, and any later toggle clears it, so it confirms
  exactly what gets delivered. With Done pressed, `deliver_bundle` doesn't ask again.
- **Elicitation.** Without Done, where the client supports MCP elicitation, `deliver_bundle`
  asks through `elicitInput` (a form with one `deliver` boolean). Anything but an accept moves
  nothing, and the `not_confirmed` error points at the review page's Done button. It's an extra,
  never the only gate: without elicitation, the client's tool approval is the gate. Its message
  says how many sessions are kept and how many were unchecked. Selection doesn't use
  elicitation; it happens on the review page.

**Client support.** These are filled in by the maintainer's manual checks (ROADMAP Phase 5).
`?` means not checked yet.

| | Claude Code | Kiro IDE | Kiro CLI |
|---|---|---|---|
| `clientInfo.name` | `claude-code` (assumed) | ? | ? |
| The agent can learn its own session id | ? | ? | ? |
| MCP prompts shown to the user | ? | ? | ? |
| Server `instructions` honored | ? | ? | ? |
| `structuredContent` shown, or text only | ? | ? | ? |
| Tool annotations respected for auto-approve | ? | ? | ? |
| Elicitation supported | advertised; the delivery form came back unconfirmed in the VS Code extension though the user had pressed Done | ? | ? |

`src/mcp/clients.ts` maps client names to formats for `likely_current`. Only `claude-code` is in
it so far.

## CLI

Every command prints JSON to stdout. Errors are JSON too
(`{"error": {"code", "message"}}`), with a non-zero exit code: 1 for a failure, 2 for a usage
error. Bad search input (a date, a store name, a limit) is `invalid_request` with exit 2. A git
failure is `git_failed` with exit 1. `--config PATH` is accepted by every command except
`version`, `help`, and `review`.

```bash
ai-chat-export version
ai-chat-export stores                                  # resolved stores, origins, status, config warnings
ai-chat-export find [--repo PATH] [--change [--base REF] [--pad 48h] [--untracked] [--no-uncommitted]] \
    [--query TEXT] [--scope user|all] [--since D] [--until D] [--store NAME ...] [--limit N] \
    [--session-id ID]
ai-chat-export outline REF [--repo PATH]
ai-chat-export export REF [REF ...] [--out DIR] [--label TEXT] [--description TEXT] \
    [--change --repo PATH [--base REF]] [--meta KEY=VALUE ...] [--no-thinking] [--no-subagents] [--no-truncate]
ai-chat-export review BUNDLE_DIR [--port N]            # serve its review page on 127.0.0.1
ai-chat-export deliver BUNDLE_DIR                      # verify, move kept sessions to [export] dir
ai-chat-export smoke                                   # parse and render every session; counts only
ai-chat-export mcp
```

Arguments are parsed with `util.parseArgs`, so no dependency is needed.
- **`--repo` defaults.** With `--change` and no `--repo`, the current directory is the repo.
- **One shared export path.** `export` calls `exportWithConfig` in `src/core/actions.ts`, which
  the MCP server will share. With `--change`, each session's signals are computed before
  scrubbing, because scrubbing can rewrite the paths they compare. Their file lists are then
  scrubbed into the manifest.

## Platform and packaging

- **The package.**
  - One npm package, `ai-chat-export`, ESM only.
  - Subpath exports: `ai-chat-export` (re-exports the core), `ai-chat-export/core`, and
    `ai-chat-export/manifest-schema` (`schemas/manifest.v2.json`).
  - The bin is `ai-chat-export` (`dist/bin.js`).
  - `"private": true` guards against an accidental registry publish.
- **Node 24 or later.**
  - `engines` says `>=24`, and `.node-version` pins 24 for nvm, fnm, and mise.
  - The toolchain is TypeScript (`tsc` to `dist/`), Vitest, ESLint (with the core boundary), and
    Prettier.
- **Distribution is GitHub only.** Each release attaches the `npm pack` tarball as a GitHub
  release asset. The recommended install is global, from that URL:
  `npm install -g https://github.com/zachmueller/ai-chat-export/releases/download/vX.Y.Z/ai-chat-export-X.Y.Z.tgz`.
  Each harness then launches `ai-chat-export mcp`.
  - **The tarball already contains `dist/`**, so installing it runs no build and needs no dev
    dependencies.
  - **`npm install -g github:…` doesn't work.** With `-g`, npm prepares a git dependency
    without its dev dependencies, so `prepare` fails with `tsc: command not found`. Found while
    testing Phase 5.
  - **From a clone:** `npm install`, then `npm install -g .`, which links the checkout. This is
    how the manual checks run.
  - **`dist/` isn't committed.** `prepare` builds it for clones and for non-global git
    installs.
  - A build is needed even on Node 24, because Node's type stripping refuses files under
    `node_modules`.
- **Versioning.** `VERSION` in `src/core/version.ts` is the one place it's set, and a test checks
  `package.json` against it. Releases are `vX.Y.Z` tags. The first TypeScript release is `v0.2.0`.

## Testing

- **Vitest, with no CI.** Everything runs locally.
- **Fixtures** live under `test/fixtures/<format>/`, one behavior per file where possible. They
  are **hand-written or scrubbed**. Never copy real transcripts into the repo.
- **Claude Code fixtures** cover:
  - a basic turn, and string vs. array content
  - multi-block assistant regrouping, tool pairing, and a rewind branch
  - compaction, including an unresolvable `logicalParentUuid`
  - a subagent, and an async agent with a matching task notification
  - an unmatched task event, and a slash command with local stdout
  - `custom-title` overriding `ai-title`
  - an image, `isMeta` and system-reminder stripping, a malformed line, and an unknown record
    type
  - queued prompts and notifications
  - saved output: restored, missing, and a path that tries to leave `tool-results/`
  - IDE context and fork boilerplate
- **Kiro fixtures** are listed under
  [Fixtures from real sessions](#fixtures-from-real-sessions).
- **Golden HTML** in `test/expected/` is produced by the TypeScript renderer and reviewed by hand,
  with the time zone pinned to UTC. Regenerate it with `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test`
  after an intended change, and review the diff.
- **Markdown escaping tests:** inline `<script>`, an HTML block, `javascript:` links, and raw HTML
  in table cells.
- **`check.ts`** runs on every rendered document.
- **Scrubber tests:**
  - a positive and a negative case per rule
  - config patterns, including a rejected slow one
  - every block type walked
  - search and outline output scrubbed
- **Boundary test.** `test/boundary.test.ts` lints probe code as if it lived in `src/core/`, and
  proves the boundary rule fires.
- **Real data.** `CHAT_EXPORT_REAL_DATA=1 npm test` indexes, parses, renders, searches, and exports
  (to a temp directory) every configured store.
  - It prints counts and timings only, never titles, prompts, or HTML. That includes assertion
    failure messages, which print the values they compare.
  - Among the counts are "user text starting with a tag" and unknown record and payload types.
    These are canaries for format drift.
- **Browser tests** (`e2e/`, Playwright) run with `npm run test:e2e`. They run in Chromium,
  Firefox, and WebKit, because the review server's guards depend on what each engine sends in
  `Origin` and `Sec-Fetch-Site`. The global setup rebuilds `dist/`, and each test starts
  `dist/bin.js mcp` on stdio the way a harness does. It runs against copies of the fixture
  stores, under throwaway XDG directories. The tests cover:
  - the review page: toggles, Done, the empty state, persistence, the index, and JavaScript off
  - the whole loop: find, export, review in the browser, `get_review`, and `deliver_bundle`
    (only the kept files, byte for byte), then the page answers 410
  - the CLI: `export`, `review` across two processes, and `deliver`
  - attacks from a page on another port:
    - form posts, with and without `Origin: null`
    - a no-cors `fetch`
    - framing
    - DNS rebinding (Chromium only, which can remap a hostname)
  - a hand-written hostile session: markup in its title, prompt, reply, and tool call stays
    inert text, and nothing loads
  - the exported files opened from `file://`: no requests, readable without JavaScript, outline
    links, and the dark color scheme

  Browsers come from `npx playwright install chromium firefox webkit`.
- **Checks against the Python engine** ran during the port (Phase 2):
  - Fixture parity: every Python fixture test has a TypeScript equivalent with the same
    expectations.
  - Behavior, not bytes: the goldens are new, since the markdown parser differs.
  - A one-off comparison ran both engines over all 180 local sessions. It compared turn and
    block counts, tool pairing, redaction counts, and hashes of titles and paths, and they all
    matched. The test was then deleted.

## Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-11-23 | SwiftUI native app | Simple, small, and native. The renderer is ported from Notor's TypeScript exporter instead of reused. |
| 2026-11-23 | Name `ai-chat-export` and a `TranscriptSource` protocol | Leaves room for harnesses other than Claude Code. |
| 2026-11-23 | Search covers title and first prompt only | Cheap head and tail scans keep the list fast. Full-text search comes later. |
| 2026-11-23 | v1 flow: batch export and an options sheet. No in-app preview or auto-open. | Matches the user's chosen scope. |
| 2026-11-23 | Images scaled to 1568 px long edge by default, with full size as an option | Keeps files small while staying as legible as what the model saw. |
| 2026-11-23 | Render only the final branch | Matches how the conversation ended. Alternate branches may come later. |
| 2026-11-23 | Tolerate format drift | It's a personal tool on a private format, so it gets fixed as things break. |
| 2026-11-23 | SwiftPM only, with `scripts/bundle.sh` to build the `.app`. No XcodeGen or `.xcodeproj`. | Xcode isn't installed, so this works with Command Line Tools alone and keeps one build system. Costs Xcode previews and asset catalogs. |
| 2026-11-23 | Markdown: `swift-markdown` parser plus our own HTML visitor | GFM support through cmark-gfm, and full control over escaping. Raw HTML shows as escaped text instead of being dropped or passed through. |
| 2026-11-23 | Fold `<task-notification>` results into the launching tool call by `tool-use-id` | 30 of 31 observed agents were async, so the real answer only arrives in the notification. Unmatched events become collapsed notices. |
| 2026-11-23 | Slash commands render as a `/name args` chip with collapsed local output | Shows what the user did without cluttering the transcript. |
| 2026-11-23 | `custom-title` beats `ai-title` | A title the user set by renaming the session reflects their intent. |
| 2026-11-23 | Index with a memory map: head lines until found, `memmem` token search for titles, reverse lines for `updatedAt`. No fixed 64 KB head or tail. | Real first prompts sit as deep as 1.1 MB, and a `custom-title` anywhere must win. The token search covers the whole file cheaply (0.22 s cold for 386 MB). |
| 2026-11-23 | A slash command is the fallback first prompt | Some sessions contain only slash commands, and `/name args` still identifies them. |
| 2026-11-23 | Pair tool results by id across the whole file, and collect a message's blocks by `message.id` across the whole file | Parallel tool calls branch the tree, and a single walk from the leaf dropped 1,742 results and 160 blocks. |
| 2026-11-23 | The tool result lives inside `ToolUse`, and `completions` is a list | The renderer gets pairs ready-made. One call got 3 notifications. |
| 2026-11-23 | Never attach a subagent inside itself or an ancestor | A forked agent's transcript contains its own launching call, which nested it 3 levels deep. |
| 2026-11-23 | CSP `<meta>` in every export | A second guard: even a missed escape can't load anything or run a script. |
| 2026-11-23 | Consecutive assistant turns share one message box | They're one agentic loop, and separate boxes per API call made long sessions noisy. |
| 2026-11-23 | Markdown images become text links and never load | Loading them would be an external request. |
| 2026-11-23 | Opaque images try both JPEG and PNG when scaled | With JPEG only, flat screenshots came out larger than the original PNG, so the full-size original was kept. |
| 2026-11-23 | Unreadable or unsupported images get a placeholder | A broken-image icon tells the reader nothing, and SVG can carry script. |
| 2026-11-23 | Export logic lives in the core (`ConversationExporter`). The app only shows panels and progress. | Keeps the app thin and the export path unit-tested, as CLAUDE.md requires. |
| 2026-11-23 | Background index of all projects instead of progressive row fill | A cold index of every session takes 0.22 s, and the prewarm makes project switching instant. |
| 2026-11-23 | No `@State`, `@Entry`, or `@Animatable` in the app | They're macros in this SDK, and their plugin ships only with Xcode. |
| 2026-11-23 | Save and folder panels open as sheets, after the options sheet has closed | Free-floating panels looked foreign, and a panel begun during the sheet's close never appeared. |
| 2026-11-23 | Explicit `-plugin-path` for Swift Testing macros in the test target | Works around intermittent plugin lookup failures when only Command Line Tools are installed. |
| 2026-11-23 | Queued messages (`queued_command` attachments) become user turns where they were delivered | 43 real prompts existed only there and were missing from exports, along with 155 task notifications. |
| 2026-11-23 | Restore saved tool output from `tool-results/`, with a note that the model saw only a preview | The file sits in the session folder like a subagent transcript, so it's part of the session. A 2 KB preview cut mid-line, with a local path, told the reader little. Only the file name is trusted. |
| 2026-11-23 | `<persisted-output>` and IDE tags count only at the start of the text | The harness always puts them first. Matching anywhere misread 13 real results, Reads of files that mention the tags, as saved output. |
| 2026-11-23 | IDE context renders as a small context note, not as prompt text and not stripped | A selection can be what "what does this do?" refers to, but it isn't something the user typed. It also mustn't become the session's first prompt. |
| 2026-11-23 | Root-level errors and the empty state show in the detail column | The sidebar was too narrow for `ContentUnavailableView`, which clipped the message. |
| 2026-11-23 | The icon is drawn by a script at bundle time | Reviewable source instead of a binary, and no Xcode tools needed. |
| 2026-11-23 | The version lives only in `ChatExportCore.version`. `bundle.sh` reads it from there. | Two copies kept "in sync" by a comment drift apart. |
| 2026-11-23 | `scripts/install.sh` installs to `~/Applications` by default, with `--system` for `/Applications`. Users build from source, and no prebuilt `.app` is published. | `~/Applications` needs no admin rights, and Spotlight and Launchpad index it. A downloaded ad-hoc-signed app is quarantined and blocked, and notarization needs a paid Developer ID. |
| 2026-11-26 | (Python port) Sources are per on-disk format, not per app: `claude-code`, `kiro-v3` (IDE and CLI v3 engine), `kiro-cli-v2` | The IDE and the CLI's v3 engine write the same store in the same format, and nothing reliably tells them apart. The CLI's v2 engine writes a different one. |
| 2026-11-26 | (Python port) Ignore the older Kiro `globalStorage` layout | Current Kiro doesn't write it (only `profile.json` is there). |
| 2026-11-26 | (Python port) Kiro v3 subagents become a synthesized `invoke_sub_agent` tool call, built from `sub_agent_start` / `sub_agent_complete` and the `sub-executions/` file | The parent log has no tool call for them, and the subagent file has no user turn, so both halves have to be joined by `subSessionId`. Approvals are matched across both logs, since Kiro writes the subagent's approvals in the parent. |
| 2026-11-26 | (Python port) A Kiro turn with `stopReason: cancelled` renders as partial work plus a neutral "Interrupted" notice | Kiro cancels the running turn when a message is sent mid-turn, and doesn't record whether the user pressed stop or sent a new message. |
| 2026-11-26 | (Python port) Compaction stays untested for Kiro | Driving a conversation long enough to compact isn't worth the time. The unknown-record rule and the smoke test's type report cover it. |
| 2026-11-26 | (Python port) "Commit made" and "commit mentioned" are separate signals | Both Kiro formats keep `git commit` output, which is authorship evidence. A bare mention isn't. |
| 2026-11-26 | (Python port) Search every store, whichever harness asks | One change's work can span harnesses. |
| 2026-11-26 | (Python port) Session matching: rank with reasons, and the human decides | Exact automatic matching is hard and not needed. A human check is cheap and catches what heuristics miss. |
| 2026-11-26 | (Python port) Signals: repo path and time window filter; files touched, branch, and commit hashes rank | Files touched is the strongest content signal. In the Claude Code transcripts tested, hashes only showed up as mentions, never as commit output. |
| 2026-11-26 | (Python port) Whole sessions, not turn ranges | Nothing is hidden from the reader and there's no curation step. The manifest notes the overlap with the change instead. |
| 2026-11-26 | (Python port) User-first view with no LLM step: prompt outline, prominent user turns, agent work collapsed per loop | It shows a reviewer first what they want most, what the human directed, and the output stays deterministic and testable. |
| 2026-11-26 | (Python port) Automatic credential scrubbing plus a local preview | Transcripts carry credentials in tool output. Scrubbing targets credentials, not confidentiality. |
| 2026-11-26 | (Python port) No image rescaling, 2 MB cap per image | Avoids a native imaging dependency. Supersedes the 1568 px scaling. |
| 2026-11-26 | (Python port) Edits whose result is an error don't count in `filesWritten` | A denied or failed edit didn't change the file, so it isn't evidence for "files touched". |
| 2026-11-26 | (Python port) Kiro CLI v2: a non-zero shell exit is an error, even though the record says `success` | It matches Kiro v3 and Claude Code, where a failing command shows as an error. |
| 2026-11-27 | Pivot: replace the SwiftUI app with an MCP server, tag the app as `macos-app-v0.1.0` with a GitHub release, and don't keep both | Teams work across several harnesses, and MCP is the front end they all share. Two engines would mean fixing every format change twice. Supersedes the SwiftUI, SwiftPM, app UI, and options-sheet decisions above. |
| 2026-11-27 | TypeScript, ported from the Python engine, which is the reference until parity holds | The official MCP SDK is TypeScript, Node is common where MCP servers run, and Notor's exporter is TypeScript. Checking against the Python engine keeps the real-data hardening. |
| 2026-11-27 | One npm package `ai-chat-export` with subpath exports, distributed from GitHub only, installed from release tags, built on install by `prepare` | Simple to install in every harness, with no registry account. A build is needed because Node won't strip types under `node_modules`. Superseded for global installs by the release tarball (below). |
| 2026-11-27 | Node 24+, npm, `tsc`, Vitest, ESLint with a core-boundary rule, Prettier, no CI | Current LTS and plain tools. The lint rule replaces "no SwiftUI in core". |
| 2026-11-27 | `markdown-it` for markdown, and goldens regenerated rather than matched byte for byte with Python | It's the mature, safe-by-default choice. Parity is checked on behavior. Supersedes `swift-markdown`. |
| 2026-11-27 | User-first view only | One renderer and one set of goldens. A full chronological view can come back if anyone asks. |
| 2026-11-27 | One `find_sessions` with optional filters that combine | Filters combine freely ("this change, the parser part") with one code path. |
| 2026-11-27 | Parse on every search, with no conversation cache | A few seconds per search is fine for this workflow, and there's no cache to invalidate. |
| 2026-11-27 | Text matching: `scope` user (default) or all, with thinking included in all. AND terms and phrases, case- and accent-insensitive. One snippet from user text. Query filters, never boosts. | Predictable and deterministic. The agent supplies semantic matching. |
| 2026-11-27 | Tiers (strong, possible, time_only) with an ordered tiebreak, and no numeric score | The yes/no weights tied often and ignored magnitude. Tiers read naturally and make truncation explainable. |
| 2026-11-27 | Change detection: base from the argument, then config, then origin/HEAD, then a fallback, always reported. Uncommitted files on by default, untracked opt-in. | Agents edit long before anything is committed, and a wrong base must be visible. |
| 2026-11-27 | "This session": client-name mapping plus recency, with an optional `session_id` | The harness rarely tells the agent its own id. Flag ambiguity instead of guessing. |
| 2026-11-27 | Stateless refs, `limit` with counts omitted per tier, plus `get_session_outline` | Ranks shift between queries. Short lists need loosened filters, not pages. |
| 2026-11-27 | Dates: ISO date, ISO date-time, relative durations, `now`/`today`/`yesterday`. Unparseable input is an error. | Agents naturally produce all of these. |
| 2026-11-27 | Large searches warn and never refuse | The user can always narrow. The threshold comes from a timing run. |
| 2026-11-27 | Optional TOML config on top of auto-discovery, in one shared file, fixed at launch, with unique store names in refs and `path_map` | No setup for the common case. Every harness reads the same file. Agents can't redirect the server. |
| 2026-11-27 | `[scrub] patterns` with a load-time speed check | Organization-specific token formats stay out of this repo, and a slow regex can't stall searches. |
| 2026-11-27 | Publishing is never part of this package. Export writes a preview, and `deliver_bundle` checks the digest and moves it atomically into `[export] dir`. | Nothing reaches a publisher's pickup location unpreviewed, and the client's tool approval is the gate. |
| 2026-11-27 | Remote manifests and append-only merging belong to the publisher. `metadata` passes through to `extensions`. | Keeps this package local-only, and lets publishers carry their own fields. |
| 2026-11-27 | Keep the `cwd` and workspace repo filter, even for sessions started outside the repo | Cheap. Those sessions are still found by searching without `repo_path`. |
| 2026-11-27 | Fixtures get their absolute paths rewritten in place | They keep their coverage and lose private paths. |
| 2026-11-27 | Index cache under `$XDG_CACHE_HOME/ai-chat-export/` on both platforms | One rule for macOS and Linux. Supersedes `~/Library/Caches`. |
| 2026-11-27 | The source API is synchronous, and `LoadedFile` reads each file into one buffer | The CLI and the stdio MCP server handle one request at a time, and the port from Python stays direct. The title search touches the whole file anyway. |
| 2026-11-27 | `out_dir` is a parent directory. Each session entry carries its file's `sha256`, and `bundle_digest` hashes the canonical manifest. | Several previews can share a parent. A publisher in any language can verify a bundle with a standard hash and sorted-key JSON, without a custom scheme. |
| 2026-11-27 | Kiro v3: a failed or denied edit writes nothing, unlike the Python engine | DESIGN.md already required it, but the Python only did it for Kiro CLI v2. |
| 2026-11-27 | Ids from transcripts must pass `isSafeId` before they become part of a file name (Claude Code agent ids, Kiro subagent ids) | A crafted id such as `../x` could otherwise open a file outside the session folder. |
| 2026-11-27 | Behavior parity where JavaScript differs from Python: CPython-compatible base64 decoding, `posixpath.normpath`, Unicode-aware word boundaries in scrub rules, and Python's half-to-even rounding in the renderer | Redaction counts, placeholders, and paths then match the reference engine exactly, so the real-data comparison stays meaningful. |
| 2026-11-27 | Kiro CLI v2 displays as "Kiro CLI (v2)" | The CLI's v3 engine writes the `kiro-v3` format, so "Kiro CLI" alone would mislabel those sessions' sibling format. |
| 2026-11-27 | Delete the parity check once all local sessions matched | All 180 matched. From here on, this repo's own fixtures and real-data run are the reference, not the Python engine. |
| 2026-11-27 | `path_map` is applied by search only, and exports show recorded paths | It exists so sessions from another machine match a local repo. Rewriting what the HTML shows would misstate where the work happened. |
| 2026-11-27 | User scrub patterns are checked at load time: compile, no empty matches, and a `node:vm` deadline on adversarial strings | A JavaScript regex can't be interrupted once it runs on the main thread, so a catastrophic pattern must be caught before it reaches real transcripts. |
| 2026-11-27 | The scrubber also covers `cwd`, workspace paths, the git branch, and `filesWritten` | They appear in the header, the "Edited N files" lines, and the manifest. A user pattern for an internal hostname in a path has to reach them. |
| 2026-11-27 | Tests run with a throwaway `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` | No test may read the user's real config or write the real cache. |
| 2026-11-27 | Text matching normalizes whole strings with native operations, and builds a per-character position map only for the snippet's piece | Folding character by character made a `scope=all` search over 180 real sessions take 64 s. It now takes 1.4 s, with the same matches. |
| 2026-11-27 | A `change.base` argument that doesn't resolve is an error, while a config `default_base` that doesn't resolve is a warning | The caller asked for that base, so silently using another would mislead. A config default applies to every repo and may not exist in some. |
| 2026-11-27 | A `repo_path` outside git matches the path as given, with a warning | Non-git folders are still useful filters, and only a change search needs git. |
| 2026-11-27 | Export with a change computes signals before scrubbing, and scrubs their file lists into the manifest | Scrubbing can rewrite paths. The manifest is published, so the file lists need the same rules. |
| 2026-11-27 | `exportWithConfig` in `src/core/actions.ts` is the one export path for the CLI and MCP | Both front ends stay thin and behave the same. |
| 2026-11-27 | The manifest schema is defined once in zod, and `schemas/manifest.v2.json` is generated from it, with a test for staleness | Delivery and publishers check the same contract, and the two can't drift. |
| 2026-11-27 | Elicitation is used only to confirm delivery, not to pick sessions | Delivery is the step that can't be undone. Picking stays a conversation, which works in every client. |
| 2026-11-27 | `bin.ts` checks the Node version before loading anything | Harnesses launch servers with their own `PATH`, and an older `node` would otherwise fail obscurely. |
| 2026-11-27 | The stdio server also stops when stdin ends | The SDK transport doesn't, which left an unsettled top-level await and a non-zero exit. |
| 2026-11-27 | Tool errors carry a code prefix (`invalid_request:`, `session_not_found:`, ...) | The agent can tell a bad request from a missing session or a failed delivery without parsing prose. |
| 2026-11-27 | Releases attach the `npm pack` tarball, and the documented global install uses its URL | `npm install -g github:…` fails: npm prepares global git dependencies without dev dependencies, so `tsc` is missing. The tarball carries `dist/`, so it installs without a build and stays GitHub-only. |
| 2026-11-27 | The setup prompts register the server per project only: Claude Code `--scope local`, Kiro's workspace `.kiro/settings/mcp.json` listed in `.git/info/exclude`. The package still installs once per machine with npm. | The maintainer's rule for the team: never register at the user level. Local scope and the git exclude keep machine-specific absolute paths out of the repo. |
| 2026-11-27 | Per-project config at `~/.config/ai-chat-export/projects/<project key>/config.toml`, found through `--project`, with no fallback to the user-level file | It lives under the home folder, like Claude Code's per-project folders, and keeps one project's settings from leaking into another. |
| 2026-11-27 | The user picks sessions on a local review page, and the agent exports a permissive preview (strong and possible candidates) | Sessions are hard to tell apart from a table in chat. Reading each one in full is the real check, and unchecking is cheap. Supersedes picking refs in chat before export. |
| 2026-11-27 | Every session starts checked on the review page | The export is already the agent's shortlist, and the user's job is to drop what doesn't belong. |
| 2026-11-27 | Done on the review page confirms delivery, and elicitation asks only when Done isn't pressed | Claude Code advertises elicitation, but in its VS Code extension the delivery form came back unconfirmed while the user had pressed Done, so delivery was refused. Done is the confirmation the user already gives, in a page the server controls, and it's cleared by any change. |
| 2026-11-27 | A loopback HTTP server for the review page, in its own front end (`src/review/`), started on first use inside the MCP process | A browser is the natural viewer for the HTML, and only a server can take the user's choices back. It lives as long as the chat. The core stays free of networking, enforced by lint. Amends "stdio only": MCP stays stdio. |
| 2026-11-27 | Review state in a dot-prefixed sidecar beside the bundle, not inside it | The bundle, its digest, and `verifyBundle` stay exactly as previewed until delivery, and publishers already ignore dot-prefixed entries. |
| 2026-11-27 | Delivery verifies the whole preview, then writes only the kept files under a manifest with a fresh digest; with nothing unchecked it's untouched | Every delivered byte is still what was previewed, and the result is a plain format 2 bundle, so publishers need no change. |
| 2026-11-27 | The review server is guarded by the loopback bind, a Host check, and an Origin check, with no URL token | These stop other machines, DNS rebinding, and cross-site form posts. A token would only add protection from other OS accounts on the same machine, and a self-minted secret is homemade auth. The maintainer accepted that trade-off. |
| 2026-11-27 | The review server sends `Referrer-Policy: same-origin`, not `no-referrer` | Under `no-referrer`, Chromium, Firefox, and WebKit all send `Origin: null` on same-origin form POSTs, so the Origin check refused every toggle. `same-origin` keeps the real Origin on the page's own requests and still sends no `Referer` to other sites. `Origin: null` is still refused, since an attacking page can force it. |
| 2026-11-27 | Browser tests with Playwright, in all three engines, against the built binary | Node-built requests set `Origin` by hand, so the unit tests couldn't see what a browser really sends. That gap hid a bug that broke every toggle. |
