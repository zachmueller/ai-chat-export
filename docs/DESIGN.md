# Design

This document is the reference for how ai-chat-export works. Keep it in sync with the code. When
a decision changes, update the decision log at the bottom.

## Goals and non-goals

**Goals**

- Convert one Claude Code session into one self-contained HTML file: inline CSS, inline images,
  no external requests, readable in any modern browser.
- Make it quick to find a session: pick a project, then search titles and first prompts.
- Support batch export of several sessions to a folder.
- Keep the app small and native with few dependencies.

**Non-goals (for v1)**

- Editing, resuming, or replaying conversations.
- Full-text search across transcript bodies (see the roadmap's future section).
- Supporting other harnesses. The architecture allows it, but v1 ships Claude Code only.
- A stable output format for machine consumption. The HTML is for humans.

## Architecture

```
┌──────────────── App (SwiftUI) ─────────────────┐
│ ProjectPicker → SessionList(+search) → Export  │
│                       │          options sheet │
└───────────────────────┼────────────────────────┘
                        │ uses
┌──────────────── ChatExportCore (library) ──────┐
│ TranscriptSource (protocol)                    │
│   └─ ClaudeCodeSource                          │
│        ├─ ProjectDiscovery                     │
│        ├─ SessionIndexer   (cheap metadata)    │
│        └─ TranscriptParser (full load)         │
│ Normalized model: Conversation / Turn / Block  │
│ HTMLRenderer + ImageProcessor + Markdown       │
└────────────────────────────────────────────────┘
```

- **`ChatExportCore`** is a Swift package library with no SwiftUI imports, so it can be tested
  with `swift test` against fixtures.
- **App target** is thin SwiftUI on top of the core.
- **`TranscriptSource`** is the seam for future harnesses. Each source produces the normalized
  model, and the renderer only knows the normalized model.

```swift
protocol TranscriptSource {
    var id: String { get }                       // "claude-code"
    var displayName: String { get }              // "Claude Code"
    func listProjects() throws -> [ProjectRef]
    func listSessions(in project: ProjectRef) throws -> [SessionSummary]   // cheap
    func loadConversation(_ session: SessionSummary) throws -> Conversation // full
}
```

## Normalized model

The model is harness-agnostic and roughly follows the Anthropic content-block vocabulary.

```swift
struct ProjectRef     { id, displayName (real cwd path), url, sessionCount, lastActivity }
struct SessionSummary { id, projectID, fileURL, title?, firstPrompt?, cwd?, startedAt,
                        updatedAt, fileSize, hasSubagents }   // + displayTitle, matches(query)
struct Conversation   { id, title, cwd?, startedAt?, updatedAt?, models: [String],
                        gitBranch?, totalCostUSD?, turns: [Turn] }
struct Turn           { id, role (.user | .assistant | .system), timestamp, model?, blocks: [Block] }
enum Block {
    case text(String)                    // markdown (plain text inside tool results)
    case thinking(String, durationMs: Int?)   // text is often empty
    case image(ImageData)                // mediaType + bytes
    case toolUse(ToolUse)                // { id, name, input: JSONValue, result: ToolResult? }
    case toolResult(ToolResult)          // only for results whose call isn't in the conversation
    case slashCommand(name: String, args: String, output: String?)
    case compaction(summary: String?, trigger: String?)
    case notice(NoticeKind, String)      // apiError, apiRetry, interrupted, taskEvent, commandOutput
    case context(title: String, detail: String?)   // IDE context attached to a prompt
}
struct ToolResult     { toolUseID, content: [Block], isError, subagent: Subagent?,
                        completions: [TaskCompletion], savedOutput: SavedOutput? }
struct SavedOutput    { size?, isComplete }   // output the harness saved outside the transcript
struct Subagent       { agentID, agentType?, description?, conversation: Conversation }
struct TaskCompletion { taskID?, status?, summary?, result?, timestamp? }
```

The parser attaches each tool result to its `toolUse`, matched by id (rule 5), so the renderer
never has to pair them.

## Claude Code transcript format (observed November 2026)

This format is Claude Code's **private** on-disk format. It isn't a public contract and it changes
between versions. The parser must **ignore unknown record types and fields** and degrade instead of
failing. When something breaks, fix the parser and add a fixture.

### Layout

```
~/.claude/projects/
  <encoded-cwd>/                    e.g. -Volumes-workplace-notor
    <sessionId>.jsonl               one session (main thread)
    <sessionId>/subagents/
      agent-<agentId>.jsonl         subagent transcript (isSidechain: true)
      agent-<agentId>.meta.json     {"agentType": "general-purpose", ...}
    <sessionId>/tool-results/
      <id>.txt, <toolu_id>.json     tool output too large for the transcript (rule 5b)
      mcp-…-<n>.png                 images from tool results, already inline in the transcript
    memory/                         Claude Code memory files, not transcripts (ignore)
```

- The `<encoded-cwd>` folder name is `/` → `-`, which loses information because paths can contain
  `-`. **Don't decode it.** Read the `cwd` field from any record in a session for the display name,
  and fall back to the folder name.
- The real data is large. One machine had 33 projects totaling 473 MB, and single sessions reach
  15 MB+, mostly from `api-request-blob` records and base64 images.

### Record types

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

`compact_boundary` records carry `logicalParentUuid` (confirmed) and `compactMetadata`
(`trigger`, `preTokens`, `postTokens`, `durationMs`, …). In one observed case the
`logicalParentUuid` did not resolve within the same file, so the walk must end cleanly there.

### Harness-injected user messages

Some `user` records aren't typed by the human. Their text starts with a wrapper tag:

| Leading tag | Meaning | Handling |
|---|---|---|
| `<system-reminder>` | Harness context | Strip the span. |
| `<local-command-caveat>` | Boilerplate preceding local command output | Strip. |
| `<command-name>`, `<command-message>`, `<command-args>` | A slash command the user ran | `.slashCommand` block. |
| `<local-command-stdout>` | Output of a local slash command | `output` of the preceding `.slashCommand`. |
| `<task-notification>` | Async/background task finished, or an event fired (has `origin`) | See parsing rule 6b. |
| `<fork-boilerplate>` | Rules prepended to a forked agent's directive | Strip. The directive after it stays. |
| `<ide_opened_file>`, `<ide_selection>` | IDE extension context, as separate text blocks before the prompt | `.context` blocks (rule 6e). Not part of the prompt or the first prompt. |

Tool results carry two more:

| Shape | Meaning | Handling |
|---|---|---|
| `<persisted-output>` with "Output too large (57.2KB). Full output saved to: <path>", then "Preview (first 2KB):" and the preview | The output was saved to `<sessionId>/tool-results/` and the model saw only the preview | Rule 5b. |
| A text item `[Image: source: <path>]` next to an `image` item | The local path where the harness saved the image | Drop. The image itself is inline. |

`<task-notification>` children seen: `task-id`, `summary`, `status`, `tool-use-id`,
`output-file`, `result`, `usage`, `note`, `event`. When present, `tool-use-id` matches the
`tool_use.id` that launched the task. For async agents, `task-id` equals the agent's `agentId`.
Notifications with `event` and no `tool-use-id` are standalone events.

### Record details

- **Common fields** on `user`, `assistant`, `system`, and `attachment` records: `uuid`,
  `parentUuid`, `isSidechain`, `timestamp`, `cwd`, `gitBranch`, `sessionId`, `version`.
- **`assistant`.** `message.id`, `message.model`, `message.usage`, `requestId`, and
  `apiBlockIndex` (the block's position in the API message). `thinkingDurationMs` is on records
  with a thinking block. **The same block can be written twice**: identical content, the same
  `requestId`, and the same `apiBlockIndex` (469 cases). Only those repeats put the file order out
  of block order. `isApiErrorMessage: true` with `message.model: "<synthetic>"` is an error that
  the harness showed as an assistant message.
- **Thinking text is usually empty.** About 75% of thinking blocks have only a `signature`, so the
  only information is the duration.
- **`user`.** `isMeta`, `origin` (on task notifications), `sourceToolAssistantUUID` (on tool
  results), and `toolUseResult` (structured tool output; for the Agent tool it has `agentId`,
  `isAsync`, and `status`). `isCompactSummary: true` (with `isVisibleInTranscriptOnly`) marks the
  continuation summary after a compaction.
- **`tool_result.content`** is a string or an array of `text`, `image`, and `tool_reference`
  (`tool_name`) items. `is_error` marks failures.
- **`system` `api_error`** has `error` (`message`, `status`, …), `retryAttempt`, `maxRetries`,
  and `retryInMs`.
- **Parallel tool calls branch.** Each `tool_result` hangs off its own `tool_use` record, so
  results of parallel calls are siblings, and the walk only passes through one of them (1,742
  results were off the path). Pairing must be by id, not by chain position.
- **Repeated uuids.** One resumed session rewrote 922 earlier records with the same `uuid`, but
  with a different `cwd` and `slug`. The first occurrence is the original.
- **Queued messages.** A message the user types while the assistant is working is delivered
  mid-turn as an `attachment` with `type: queued_command`, never as a `user` record. `prompt` is a
  string or a content list (text and images), and `commandMode` is `prompt` (with `origin.kind`
  `human`), or `task-notification` for task notifications that finish mid-turn (155 of 203). It
  also has its own `timestamp`.
- **Subagent files** are all `isSidechain: true` and chain to their own root. `meta.json` has
  `agentType`, `description`, `toolUseId`, `model`, `isFork`, and `spawnDepth`. A forked agent's
  transcript can contain the call that launched it.

### Parsing rules

1. **Filtering.** Skip `api-request*` lines by checking their first 200 bytes, without decoding
   them. Drop the other noise types after decoding. Drop `user` records with `isMeta: true`.
   Remove `<system-reminder>` and other injected spans from user text and tool output
   (`HarnessMarkup`, the one list of injected tags). If nothing is left, drop the record.
2. **Branching.** Records form a tree through `parentUuid`, because rewinds and retries create
   siblings. Build `uuid → record` from every record that has a `uuid`, including attachments and
   system records, keeping the **first occurrence** of a repeated uuid. The leaf is the last
   `user`/`assistant` record of the thread. Walk `parentUuid` back to the root and reverse. That
   gives the conversation as it ended. Abandoned branches are left out in v1.
3. **Compaction.** A `compact_boundary` has no `parentUuid`. The walk continues through its
   `logicalParentUuid`, so history before the compaction is kept. The boundary becomes a
   `.compaction` marker with `compactMetadata.trigger`. The next `isCompactSummary` user record
   becomes the marker's summary, not a user turn.
4. **Regrouping.** At the first path record of a `message.id`, collect **every** record of that
   message in the file, including blocks that branched off the path. Drop repeats of an
   `apiBlockIndex`, sort by it, and emit one assistant turn. Later path records of the same message
   are skipped. Separate API calls stay separate turns.
5. **Tool pairing.** Index every `tool_result` in the thread by `tool_use_id` (first occurrence
   wins) and attach it to its `tool_use`, wherever either sits in the tree. A result on the path
   whose call isn't in the conversation becomes a standalone `.toolResult`. A call with no result
   anywhere (interrupted or still pending) has none.
   - **5b. Saved output.** A result that is wholly one `<persisted-output>` span is read back from
     `<sessionId>/tool-results/<file name>`, as plain text or, for `.json`, as a list of content
     items. Only the last path component of the saved path is used, so a path in the transcript
     can't point outside that folder. If the file is gone, the preview stands in. Either way
     `savedOutput` records the size and whether the content is complete.
6. **Subagents.** Find the agent id from the result's `toolUseResult.agentId`, or else from a
   `meta.json` whose `toolUseId` is this call. If `subagents/agent-<id>.jsonl` exists, parse it
   with the same pipeline, taking every record as the agent's thread. Attach it with `meta.json`'s
   `agentType` (the label) and `description` (the title). Nesting is capped at 3 levels, and an
   agent is never attached inside itself or an ancestor, which prevents a fork from nesting itself.
   Most agents are launched async (`isAsync: true`, `status: "async_launched"`), so the final
   answer comes from rule 6b.
   - **6b. Task notifications.** Parse `<task-notification>` messages. If `tool-use-id` matches a
     tool call in the conversation, append the notification to that call's result as a
     `TaskCompletion` (status, summary, result) and drop it from the timeline. This covers async
     agents and background Bash alike; one call can get several. A notification that doesn't
     match becomes a `.notice(taskEvent)` at its place in the timeline.
   - **6c. Slash commands.** A `<command-name>` message becomes a `.slashCommand` in a user turn.
     A `<local-command-stdout>` right after it becomes its `output`. Stray output becomes a
     `.notice(commandOutput)`.
   - **6d. Queued messages.** A `queued_command` attachment on the path is handled like a `user`
     record with its `prompt` as the content, at the attachment's own timestamp. A queued prompt
     becomes a user turn where it was delivered, between assistant turns. A queued task
     notification goes through rule 6b.
   - **6e. IDE context.** `<ide_opened_file>` becomes `.context("Opened in the IDE: <path>")`.
     `<ide_selection>` becomes `.context("Selected in the IDE: lines 3–4 of <path>", detail:
     <the lines>)`. Both are matched on the extension's wording, and fall back to "IDE context" or
     "IDE selection" with the whole text when it changes.
7. **Notices.** `[Request interrupted by user…]` text becomes `.notice(interrupted)`. An
   `isApiErrorMessage` assistant record becomes `.notice(apiError)`, and a `system` `api_error`
   becomes `.notice(apiRetry)`. Notices go in `.system` turns.
8. **Metadata.** `cwd` is the first on the path, and `gitBranch` the last. `startedAt` and
   `updatedAt` are the first and last path timestamps. `models` lists models in order of first
   use, excluding `<synthetic>`. Cost is the last `cost-state`'s `totalCostUSD`. The title is the
   custom title, else the AI title, else the first prompt shortened.
9. **Robustness.** A malformed line is skipped. A missing parent or a cycle ends the walk at that
   point. Unknown record types, block types, and fields are ignored.

**Measured** on 166 real sessions (406 MB, debug build): all parse in 3.6 s total, and the slowest
(11 MB) takes 0.19 s. Of 13,689 tool calls, 44 have no result and none are orphaned. 195
notifications fold into calls. The other 140 are standalone events with no `tool-use-id`, so every
notification that names a call is matched. All 31 subagent files attach. 137 saved outputs are
restored, and 16 fall back to the preview. No user text is left starting with a tag. (Before
Phase 5, the 46 queued prompts and 155 queued notifications were dropped.)

### Cheap session indexing (for the list and search)

A full parse of every session would be too slow. `SessionIndexer` memory-maps the file and makes
three cheap passes to build a `SessionSummary`:

- **Head.** Read lines from the start until it has the first prompt, `cwd`, and `startedAt` (the
  first `timestamp` on any record). There's no fixed byte budget, because real first prompts end as
  far as 1.1 MB into the file, behind pasted images. Once `cwd` and `startedAt` are known, only
  lines containing `"user"` are decoded.
- **Titles.** Search the whole mapped file with `memmem` for the tokens `"custom-title"` and
  `"ai-title"`, quotes included, and decode only the matching lines. Inside JSON string content
  every `"` is escaped as `\"`, so transcript text that mentions these record types can't match.
  The last `custom-title` wins, else the last `ai-title`.
- **Tail.** Read lines backwards from the end until one has a top-level `timestamp`, which gives
  `updatedAt`.
- **First prompt.** This is the first `user` record that isn't `isMeta`, a sidechain, or a tool
  result, and that still has text after injected spans are stripped (`HarnessMarkup`). If its only
  content is images, the prompt is `[Image]`. IDE context blocks are stripped too. Slash commands and task notifications don't count,
  but if a session has nothing else, the first slash command (`/name args`) is used. Capped at
  1,000 characters.
- `fileSize` and `mtime` come from the filesystem. `mtime` is the fallback for missing
  timestamps. `hasSubagents` is true when `<sessionId>/subagents/` exists.
- **Cache.** Summaries are keyed by `(path, mtime, size)` in
  `~/Library/Caches/ai-chat-export/session-index.json`, so later launches only re-scan changed
  files. The file carries a `formatVersion`; bump it whenever the indexing logic changes. Entries
  for deleted sessions are pruned when their project is listed. A corrupt cache file is ignored.
- **Display title.** `displayTitle` is the title, else the first prompt on one line cut to 100
  characters, else "Untitled session".
- **Projects.** `listProjects` counts top-level `*.jsonl` files and takes the newest `mtime` as
  `lastActivity`. The display name is the `cwd` from the newest session, read from the cache when
  possible. Folders with no top-level `*.jsonl` are left out. Real data has many that only hold a
  `memory/` directory.
- **Measured** on 166 real sessions (406 MB): 0.28 s cold and 0.02 s from the disk cache.

Search is a case-insensitive, diacritic-insensitive substring match on `title + firstPrompt`,
filtered in memory as the user types.

## HTML output

`HTMLRenderer` (in `ChatExportCore/Render/`) turns a `Conversation` into one HTML string.

- **One file.** CSS is inline in `<style>`. Images are `data:` URIs. Nothing loads from the
  network. Collapsing uses native `<details>`, so there's no JavaScript at all.
- **Content-Security-Policy.** A `<meta>` CSP (`default-src 'none'; img-src data:;
  style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`) blocks every request and
  script, as a second guard behind the escaping.
- **Look.** Ported from Notor's HTML exporter
  (`/Volumes/workplace/notor/src/export/html-exporter.ts`): its color variables, message blocks,
  role labels, `<details>` styling, and status badges, extended for this model. Light and dark
  follow `prefers-color-scheme`. The CSS lives in `HTMLStyles.swift`.
- **Header.** Title, then a list of project path, git branch, date range, models, and total cost,
  each shown only when known. The footer names the generator version and session id.
- **Dates.** Message times show only the time on the session's first day, and date and time
  after that. Each also carries an ISO 8601 `<time datetime>`. Formatting uses the renderer's
  `timeZone` and `locale`, which the golden tests pin to UTC and `en_US_POSIX`.
- **Turns.**
  - User text and assistant text are rendered as Markdown. Inside a subagent the user role reads
    "Prompt".
  - **Consecutive assistant turns share one message box**, since they're one agentic loop. The
    model name shows in the role line when it changes.
  - Thinking with text goes in a collapsed "Thinking (Ns)" `<details>`. Thinking with empty text
    (the usual case) is a one-line "Thought for Ns". Both are dropped when thinking is off.
  - **Tool calls** are collapsed `<details>`. The summary line has the tool name, a one-line
    summary (`ToolSummary`: the Bash `command`, the Read/Edit `file_path`, the Grep pattern, the
    Agent type and description, and so on), and a status badge: `error`, `no result`, or the last
    completion's status. The body has Input (pretty-printed JSON), then Result or Error, then each
    folded completion ("Finished · status · time", its summary, and its result as Markdown), then
    the subagent.
  - **Subagents** are a nested `<details>` ("Subagent: Explore — description · N turns") holding
    the subagent's turns, rendered the same way.
  - A tool result whose call isn't in the conversation gets the same box, labeled "Tool result".
  - **Saved output** gets a note above the result: it was too large for the transcript and the
    model saw only a preview, and it's shown in full from the saved copy (or, when the copy is
    gone, that this is the preview).
  - **IDE context** is a small muted line in the user message ("↳ Opened in the IDE: …"). A
    selection is a collapsed `<details>` holding the selected lines.
  - Slash commands render as a monospace `/name args` line, with local output in a collapsed
    `<details>`.
  - Compaction is a dashed divider ("Context compacted automatically") plus a collapsed summary.
  - Notices: interruptions, task events, and stray command output always show. API errors and
    retries show only with the system-notices option.
- **Truncation** (on by default) applies to tool input, tool output, and command output: the
  first 200 lines, at most 100,000 characters, then "N more lines not shown".
- **Markdown.** Parse with Apple's `swift-markdown` (cmark-gfm underneath, with tables,
  strikethrough, and task lists; there's no autolinking). Render with our own `MarkupVisitor`
  (`MarkdownHTML`), not the built-in `HTMLFormatter`, which passes raw HTML through.
- **Escaping.** Every piece of transcript text goes through `HTML.escape`, which escapes
  `& < > " '`. `InlineHTML` and `HTMLBlock` nodes become **visible escaped text**, so they're
  neither executed nor silently dropped. Link destinations must be `http`, `https`, or `mailto`;
  anything else renders as text. **Markdown images never load**: they become "[image: alt]",
  linked when the URL is safe. Code-fence languages are filtered to safe characters.
- **Filename.** `ExportFilename.make` gives `<sanitized title>_<yyyyMMdd_HHmmss of session
  start>.html`. Sanitizing turns `/ \ : * ? " < > |` into `-` and control characters into
  spaces, collapses whitespace, strips leading dots, and caps the title at 80 characters.
  `ExportFilename.unique` adds ` (2)` and so on, avoiding existing files and names already
  chosen in the same batch, ignoring case.

## Performance

Measured on the real data in Phase 5 (166 sessions, 406 MB, debug build, so release is faster):

| Step | Target | Measured |
|---|---|---|
| Index all projects, warm (disk cache) | a few seconds | 0.02 s (0.28 s cold) |
| Export the largest session end to end: load, parse, render with default options, write | under ~2 s for 15 MB | 0.67 s for 19 MB in, 8 MB out |

`RealDataTests.exportsLargestSession` measures the second row.

## Images

Rescaling is on by default; the export options sheet can switch it off. `ImageProcessor` runs
during render, not during indexing.

| Option | Behavior |
|---|---|
| **Scaled (default)** | Decode with ImageIO. Images up to 1568 px and 200 KB are embedded unchanged. If the long edge is over **1568 px**, downscale with `CGImageSourceCreateThumbnailAtIndex`. That's the size Claude's vision pipeline downscales to, so the export stays as legible as what the model saw. Re-encode: images with alpha as PNG, opaque images as both JPEG (quality 0.8) and PNG. Keep the smallest of the candidates and the original. Flat UI screenshots usually win as PNG and photos as JPEG. GIFs are kept as is, since re-encoding would drop animation. |
| **Full size** | Embed the original bytes unchanged. |
| **Omit** | Replace each image with a placeholder "[image: W×H, media type]". |

In every mode, only PNG, JPEG, GIF, and WebP are embedded. Other types (for example SVG) and
images ImageIO can't read get the placeholder instead of a broken icon.

## Export options (sheet)

| Option | Default |
|---|---|
| Include thinking | on (collapsed) |
| Include subagent transcripts | on (collapsed) |
| Image size | Scaled / Full size / Omit, default Scaled |
| Truncate long tool output | on (~200 lines) |
| Include system notices (API errors, etc.) | off |

The app remembers the last-used options with `@AppStorage`. The keys are listed once in
`PreferenceKey` (`export.includeThinking` and so on), and `ExportPreferences.load` reads the same
keys.

## App UI

The app target (`Sources/AIChatExport/`) is thin SwiftUI over the core. `AppModel` is a
main-actor `@Observable` that runs indexing and exporting in detached tasks. Export logic lives
in the core's `ConversationExporter`, so it's unit-tested.

- **Window.** A single `Window` scene (not `WindowGroup`) with a two-column
  `NavigationSplitView`.
  - **Sidebar.** Projects by folder name, then the full display path (truncated in the middle),
    then the session count and last-activity date. Sorted by most recent activity. The first
    project is selected on launch. While loading it shows a spinner. When the root has a problem or
    no projects, the sidebar says only "No projects" and the detail column explains (see Errors).
  - **Content.** Sessions for the selected project, newest first: title, a two-line first-prompt
    snippet when the title isn't the prompt itself, updated date, size, and a Subagents badge.
    Multi-select. A toolbar `.searchable` field filters title and first prompt as you type, and
    the subtitle shows "N of M sessions, K selected". A context menu and double-click export the
    clicked sessions.
  - **Indexing.** Projects, then the selected project's sessions, load off the main actor. After
    the projects load, every project is indexed in the background at utility priority, so
    switching projects is instant. That replaces the planned progressive fill: a cold index of
    all 164 real sessions takes 0.22 s, so filling rows in gradually would add complexity for no
    visible gain.
- **Export.** ⌘E (File ▸ Export…), the toolbar button, the context menu, or a double-click opens
  the options sheet. Then:
  - one session: an `NSSavePanel` with the suggested `ExportFilename` name.
  - several: an `NSOpenPanel` folder picker, with unique names chosen by `exportBatch`.

  Both panels open as sheets on the main window. They wait for the options sheet to finish
  closing first, because a panel begun while another sheet is attached never appeared. A
  progress sheet with Cancel runs during the export. A report sheet at the end lists the count,
  any per-file failures (the batch keeps going), and has Show in Finder. Nothing opens
  automatically.
- **Errors.** Errors carry a headline (`errorDescription`) and what to do about it
  (`recoverySuggestion`). The app shows both in a `ContentUnavailableView` in the detail column,
  because the sidebar is too narrow for one.
  - Root missing: "There's no folder at ~/.claude/projects." Claude Code creates it after the
    first session, or the folder moved or is on a disconnected drive. Try Again and Choose Another
    Folder….
  - Root is a file, or can't be listed (permissions, or a privacy-protected location): its own
    headline, with the same buttons.
  - Root has no sessions: "No Sessions Yet", with Refresh and Choose Another Folder….
  - A project folder that vanished after listing: "Can't read the project folder …", with Refresh.
  - Export failures name the cause (`ConversationExporter.Failure`): the session file is gone (it
    was deleted since the list loaded), no permission to read it, no disk space, no permission to
    save in the folder, or the folder is no longer available. Anything else falls back to the
    system message.
- **About.** The standard About panel, with `ChatExportCore.version`, the build number (bundled
  app only), and a line on what the app does and that it makes no network requests.
- **Keyboard.** ⌘E export, ⌘F focuses the search field (`searchFocused`, macOS 15 and later; on
  14 the field still works by clicking), ⌘R refresh (View menu and toolbar).
- **Source root.** The default is `~/.claude/projects`. Settings (⌘,) can choose another folder
  or go back to the default. It's stored as `sourceRootPath`, empty meaning the default. Changing
  it reloads everything.
- **SwiftUI macros.** The Command Line Tools ship no `SwiftUIMacros` plugin, and in this SDK
  `@State`, `@Entry`, and `@Animatable` are macros, so they don't build. The app owns its model
  with a plain `let` in the `App` struct (created once) and avoids those three. `@Observable`
  (ObservationMacros), `@AppStorage`, `@FocusState`, and `@Bindable` work.

## Platform and packaging

- macOS 14+ (Sonoma), Swift 6, SwiftUI with Observation (`@Observable`).
- **Not sandboxed.** This is a personal tool, and it needs read access to `~/.claude`. If
  sandboxing is ever needed, switch to a user-selected folder plus a security-scoped bookmark.
- Ad-hoc signed (`codesign --sign -`). No notarization needed for personal use.
- **SwiftPM only. No Xcode project.** This builds with Command Line Tools alone.
  - `Package.swift` defines the `ChatExportCore` library, `ChatExportCoreTests`, and the
    `AIChatExport` executable target (the SwiftUI app).
  - Layout: `Sources/ChatExportCore/`, `Sources/AIChatExport/`, `Tests/ChatExportCoreTests/`.
  - `scripts/bundle.sh` runs `swift build -c release` and assembles `build/AI Chat Export.app`
    (`Contents/MacOS/`, `Info.plist`, and `Resources/AppIcon.icns`), then ad-hoc signs it. It
    reads the version from `ChatExportCore.version`, the one place it's set, and uses the commit
    count as the build number. The bundle ID is `local.ai-chat-export`. The script fails if any
    SwiftPM resource bundles appear, because `Bundle.module` looks for them at the `.app` root,
    where codesign rejects them. Handle that when a target first needs resources.
  - `scripts/install.sh` runs `bundle.sh`, quits any running copy, and copies the app with
    `ditto` into `~/Applications`, or into `/Applications` with `--system`. It then registers
    the app with `lsregister -f` and runs `mdimport`, so Spotlight finds it right away.
    `--uninstall` unregisters the app and removes it from both locations. A local build has no
    quarantine attribute, so Gatekeeper accepts the ad-hoc signature. A copied or downloaded
    `.app` would be quarantined, so every user builds from source.
  - Tests use Swift Testing, because XCTest ships only with Xcode.
  - The app sets `NSApp.setActivationPolicy(.regular)` at launch so that `swift run` gives it a
    Dock icon, a menu bar, and keyboard focus.
  - The icon is drawn by `scripts/make-icon.swift` (CoreGraphics), which `bundle.sh` compiles
    and runs to write an `.iconset`, and `iconutil` packs that into `.icns`. No image file is
    committed. There's no asset catalog, because `actool` needs Xcode. Under `swift run` the Dock
    shows the generic icon.
  - Trade-off: no Xcode previews or asset catalogs. If those are ever wanted, add an XcodeGen
    `project.yml` that consumes the same package.

## Testing

- Core logic is unit-tested with `swift test`.
- Fixtures live in `Tests/ChatExportCoreTests/Fixtures/claude-code/`: `index/` is a fake projects
  root for indexing, and `parse/` has one file per parsing rule. Each is a small JSONL file
  covering one behavior: basic turn, string vs. array content, multi-block assistant regroup, tool
  pairing, rewind branch, compaction (including an unresolvable `logicalParentUuid`), subagent,
  async agent with a matching task-notification, unmatched task event, slash command with local
  stdout, `custom-title` overriding `ai-title`, image, isMeta and system-reminder stripping,
  malformed line, unknown record type. Phase 5 added `queued` (queued prompt and notifications),
  `persisted` (saved output restored, missing, and a path that tries to leave `tool-results/`,
  plus an image's path label), and `ide` (IDE context and fork boilerplate). A fixture's session
  folder (`subagents/`, `tool-results/`) is the folder of the same name beside it.
- Markdown escaping tests: inline `<script>`, an HTML block, `javascript:` links, and raw HTML
  inside table cells.
- Fixtures are **hand-written or scrubbed**. Never copy real transcripts into the repo.
- Golden HTML snapshots of six parse fixtures live in `Tests/ChatExportCoreTests/Expected/`.
  Regenerate them with `CHAT_EXPORT_UPDATE_GOLDEN=1 swift test` after an intended output change,
  and review the diff.
- `assertSelfContained` checks every rendered document (fixtures and, in the real-data run,
  every real session) for no `<script>` or `<link>`, no `url(` or `@import` in the CSS, only
  `data:image/` sources, the CSP, and balanced tags. Because all text is escaped, an unbalanced
  tag would mean an escape was missed. Its failures report booleans and tag names, never document
  text.
- `RealDataTests` indexes, parses, renders, and exports the real `~/.claude/projects` when run
  with `CHAT_EXPORT_REAL_DATA=1`. It prints counts and timings only, never titles or prompts, and
  the export goes to a temp file that's deleted. It's skipped otherwise. Among the counts is "user
  text starting with a tag", a canary for harness markup the parser doesn't know yet.
- Tests use Swift Testing. `Package.swift` passes the Command Line Tools `TestingMacros` plugin
  folder explicitly, because without it about 3 of 4 test builds fail with "plugin for module
  'TestingMacros' not found".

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
