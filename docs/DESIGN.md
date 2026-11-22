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
struct SessionSummary { id, projectID, fileURL, title?, firstPrompt?, startedAt, updatedAt,
                        fileSize, hasSubagents }
struct Conversation   { id, title, project, startedAt, updatedAt, models: [String],
                        gitBranch?, totalCostUSD?, turns: [Turn] }
struct Turn           { id, role (.user | .assistant | .system), timestamp, model?, blocks: [Block] }
enum Block {
    case text(String)                    // markdown
    case thinking(String, durationMs: Int?)
    case image(ImageData)                // mediaType + bytes
    case toolUse(id, name, inputJSON)
    case toolResult(toolUseID, content: [Block], isError: Bool, subagent: Conversation?)
    case compaction(summary: String)     // marker plus collapsed summary
    case notice(kind, String)            // e.g. api_error, interrupted
}
```

Tool results are attached under their `toolUse` when rendering, matched by id. In the transcript
they arrive in the next user record.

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
| `assistant` | Keep. Holds **exactly one content block per record** (`text`, `thinking`, or `tool_use`). Regroup by `message.id`. |
| `system` | Partly keep. `subtype: compact_boundary` gives a compaction marker, `api_error` gives an optional notice, others are dropped. |
| `ai-title` | Metadata. `aiTitle` gets rewritten during a session, so **the last one wins**. |
| `last-prompt` | Metadata. `lastPrompt`, `leafUuid`. |
| `cost-state` | Metadata. `totalCostUSD`, durations, lines added/removed. |
| `attachment`, `api-request`, `api-request-blob`, `api-request-shape`, `atis-latch`, `tools-used`, `queue-operation`, `file-history-snapshot`, `file-history-delta` | Drop. These are noise. |

Useful fields on `user`/`assistant` records: `uuid`, `parentUuid`, `isSidechain`, `isMeta`,
`timestamp`, `cwd`, `gitBranch`, `sessionId`, `agentId` (subagents), `message.model`,
`message.id`, `message.usage`, `thinkingDurationMs`, `toolUseResult` (structured tool output; for
the Agent tool it includes `agentId`).

### Parsing rules

1. **Filtering.** Drop the noise types above. Drop `user` records with `isMeta: true`. Remove
   `<system-reminder>…</system-reminder>` spans and other harness-injected wrappers from user text.
   If nothing is left, drop the record. Keep the list of stripped tags in one place so it's easy to
   extend.
2. **Branching.** Records form a tree through `parentUuid`, because rewinds and retries create
   siblings. Build `uuid → record` and pick the leaf: the last `user`/`assistant` record in the file
   with `isSidechain == false`. Walk `parentUuid` back to the root and reverse. That gives the
   conversation as it ended. Abandoned branches are left out in v1.
3. **Compaction.** A `compact_boundary` restarts the chain. If the walk reaches it, continue through
   its logical parent (verify the field name against a fixture, likely `logicalParentUuid`) so
   history before the compaction is kept. Render a compaction marker. The following synthetic
   `user` message ("This session is being continued from a previous conversation…") becomes the
   marker's collapsed summary, not a user turn.
4. **Regrouping.** Merge consecutive `assistant` records that share `message.id` into one assistant
   turn, keeping block order. Consecutive assistant turns (separate API calls in one agentic loop)
   stay separate turns but can share a visual group.
5. **Tool pairing.** Match `tool_result.tool_use_id` to the earlier `tool_use.id`. A `tool_result`
   with no match is rendered on its own instead of dropped.
6. **Subagents.** When a tool result's `toolUseResult.agentId` is present and
   `subagents/agent-<agentId>.jsonl` exists, parse it with the same pipeline (no branch walk is
   needed, since its records chain on their own). Attach it to that tool result. Use
   `meta.json`'s `agentType` as the label.
7. **Robustness.** A malformed line is logged and skipped. A missing parent ends the walk at that
   point.

### Cheap session indexing (for the list and search)

A full parse of every session would be too slow. To build a `SessionSummary`:

- **Head scan.** Read the first ~64 KB. Find the first real user prompt (after filtering) for
  `firstPrompt`, plus `startedAt` and `cwd`.
- **Tail scan.** Read the last ~64 KB. Find the last `ai-title` for `title`, plus `updatedAt`.
  If none is found, fall back to a streaming full scan for `ai-title` only.
- Use file `mtime` and size from the filesystem. `hasSubagents` comes from checking whether the
  `subagents/` directory exists.
- **Cache** summaries keyed by `(path, mtime, size)` in `~/Library/Caches/ai-chat-export/`, so
  later launches only re-scan changed files.
- If there's no title, display the first prompt truncated to a sensible length.

Search is a case-insensitive, diacritic-insensitive substring match on `title + firstPrompt`,
filtered in memory as the user types.

## HTML output

- **One file.** CSS is inline in `<style>`. Images are `data:` URIs. Nothing loads from the
  network. Collapsing uses native `<details>`, so no JavaScript is needed. A small inline script is
  allowed only for optional nice-to-haves, and the page must be fully readable without it.
- **Look.** Port the visual design of Notor's HTML exporter
  (`/Volumes/workplace/notor/src/export/html-exporter.ts`: message blocks, role labels,
  timestamps, collapsible tool calls and results, token info). Follow light and dark mode with
  `prefers-color-scheme`.
- **Header.** Title, project path, git branch, date range, models used, total cost (if known).
- **Turns.**
  - User text is rendered as markdown.
  - Assistant text is rendered as markdown, with fenced code blocks.
  - Thinking goes in a collapsed `<details>` labeled "Thinking (Ns)".
  - Tool calls are collapsed `<details>` with the tool name and a one-line summary (for example
    the Bash `command`, or the Read/Edit `file_path`). The body shows the pretty-printed input
    JSON and the paired result. Results longer than about 200 lines are truncated with a note
    (this is an option).
  - Subagent results get a nested collapsible section labeled with the agent type, containing the
    rendered subagent transcript.
  - Compaction gets a divider plus a collapsible summary.
- **Escaping.** Escape all text. Markdown output must not pass through raw HTML from the
  transcript. Configure the Markdown renderer to escape inline HTML.
- **Filename.** `<sanitized title>_<yyyyMMdd_HHmmss of session start>.html`. Add ` (2)` and so on
  when the name already exists.

## Images

Rescaling is on by default; the export options sheet can switch it off.

| Option | Behavior |
|---|---|
| **Scaled (default)** | Decode with ImageIO. If the long edge is over **1568 px**, downscale with `CGImageSourceCreateThumbnailAtIndex`. That's the size Claude's vision pipeline downscales to, so the export stays as legible as what the model saw. Re-encode: keep PNG for images with alpha or that are already small, otherwise JPEG at quality 0.8. Keep whichever of original and re-encoded is smaller. |
| **Full size** | Embed the original bytes unchanged. |
| **Omit** | Replace each image with a placeholder "[image: WxH, media type]". |

Process images during render, not during indexing.

## Export options (sheet)

| Option | Default |
|---|---|
| Include thinking | on (collapsed) |
| Include subagent transcripts | on (collapsed) |
| Image size | Scaled / Full size / Omit, default Scaled |
| Truncate long tool output | on (~200 lines) |
| Include system notices (API errors, etc.) | off |

The app remembers the last-used options with `@AppStorage`.

## App UI

- **Window.** `NavigationSplitView`.
  - **Sidebar.** Lists projects by display path, with the last-activity date and session count.
    Sorted by most recent activity.
  - **Content.** Lists sessions for the selected project: title, first-prompt snippet, updated
    date, and size. Multi-select is allowed. A `.searchable` field filters as you type. Sorted
    newest first.
- **Export.** A toolbar button (⌘E) opens the export options sheet, then an `NSSavePanel` for a
  single session or an `NSOpenPanel` folder picker for batch export. Show progress for batches.
  Report per-file failures at the end without stopping the batch.
- **Source root.** The default is `~/.claude/projects`. Settings can override it (useful for
  fixtures and backups).

## Platform and packaging

- macOS 14+ (Sonoma), Swift 6, SwiftUI with Observation (`@Observable`).
- **Not sandboxed.** This is a personal tool, and it needs read access to `~/.claude`. If
  sandboxing is ever needed, switch to a user-selected folder plus a security-scoped bookmark.
- Signed with "Sign to Run Locally" or a personal team. No notarization needed for personal use.
- **Project layout** (to confirm in Phase 0):
  - `Package.swift` defines `ChatExportCore` and `ChatExportCoreTests`.
  - The app target is generated by **XcodeGen** from `project.yml`, so there is no hand-edited
    `.pbxproj`. The generated `.xcodeproj` is gitignored.

## Testing

- Core logic is unit-tested with `swift test`.
- Fixtures live in `Tests/ChatExportCoreTests/Fixtures/claude-code/`. Each is a small JSONL file
  covering one behavior: basic turn, string vs. array content, multi-block assistant regroup, tool
  pairing, rewind branch, compaction, subagent, image, isMeta and system-reminder stripping,
  malformed line, unknown record type.
- Fixtures are **hand-written or scrubbed**. Never copy real transcripts into the repo.
- Use golden HTML snapshots for a few fixtures (`Expected/*.html`).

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
