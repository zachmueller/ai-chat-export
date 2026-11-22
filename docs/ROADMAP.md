# Roadmap

Phased plan for v1. The design details for each item are in [DESIGN.md](DESIGN.md). Check items
off as they land, and add new items as they come up.

## Phase 0: Scaffolding

- [x] Choose the Markdown → HTML library: `swift-markdown` with our own HTML visitor (see
      DESIGN.md decision log).
- [x] Choose the build setup: SwiftPM only, with `scripts/bundle.sh` (see DESIGN.md "Platform
      and packaging").
- [x] `Package.swift` with the `ChatExportCore` library, `ChatExportCoreTests`, and the
      `AIChatExport` executable target. Swift 6 language mode, macOS 14, `swift-markdown`
      dependency.
- [x] `scripts/bundle.sh`: release build, `.app` layout with `Info.plist`, ad-hoc codesign.
- [x] Empty `NavigationSplitView` window that builds, runs with `swift run`, and launches from
      the bundled `.app`.
- [x] `CLAUDE.md` build and test commands verified (`swift build`, `swift test`, `swift run
      AIChatExport`, `scripts/bundle.sh`).

## Phase 1: Discovery and session index (core)

- [x] `TranscriptSource` protocol and normalized `ProjectRef` / `SessionSummary` types.
      (`loadConversation` joins the protocol in Phase 2.)
- [x] `ClaudeCodeSource.listProjects()`: enumerate `~/.claude/projects/*`, take the display path
      from the newest session's `cwd`, compute session count and last activity. Folders without
      sessions (such as `memory/`-only folders) are excluded.
- [x] `listSessions(in:)`: memory-mapped head scan (first prompt, start time), whole-file token
      search for the last `custom-title` or `ai-title`, and a reverse scan for the updated time.
- [x] Summary cache keyed by `(path, mtime, size)` in `~/Library/Caches/ai-chat-export/`, with
      a format version and pruning.
- [x] Tests: fixtures with no title, multiple `ai-title` records, a `custom-title` overriding
      `ai-title`, a string-content prompt, a first prompt that is only a system-reminder, a
      slash-command-only session, an image-only prompt, and malformed lines. Plus an opt-in
      real-data run (`CHAT_EXPORT_REAL_DATA=1`).
- [x] Search helper `SessionSummary.matches(_:)` (case- and diacritic-insensitive).

## Phase 2: Transcript parsing (core)

- [x] Streaming JSONL reader that tolerates malformed lines and ignores unknown types and fields.
- [x] Noise filtering: drop record types, `isMeta`, and `<system-reminder>` and other injected
      wrappers.
- [x] Branch resolution: find the leaf and walk `parentUuid` to the root.
- [x] Compaction: walk across `compact_boundary` and turn the continuation summary into a
      `.compaction` block.
- [x] Regroup assistant records by `message.id` into turns.
- [x] Pair tool uses with tool results.
- [x] Load subagent transcripts (`subagents/agent-<id>.jsonl` plus `meta.json`) and attach them
      to their tool result.
- [x] Parse `<task-notification>` messages. Fold matched ones (by `tool-use-id`) into the
      launching tool result's `completions`. Turn unmatched ones into `.notice(taskEvent)`.
- [x] Parse slash commands (`<command-name>`/`<command-args>`) into `.slashCommand`, attaching
      the following `<local-command-stdout>` as output. Strip `<local-command-caveat>`.
- [x] Conversation metadata: models, git branch, cost (`cost-state`), time range.
- [x] Fixture tests for each rule in DESIGN.md "Parsing rules", plus an opt-in real-data parse
      of every session (counts only).
- [x] Found in real data and handled: parallel tool results off the path, repeated blocks and
      uuids, blocks of one message on different branches, and a forked agent nesting itself.

## Phase 3: HTML rendering (core)

- [x] Port Notor's embedded CSS and message-block structure to a Swift template, with light and
      dark mode.
- [x] Render the header, user and assistant markdown, collapsible thinking, tool call and result
      pairs with one-line summaries, nested subagents, compaction markers, and notices.
- [x] `swift-markdown` → HTML visitor: GFM tables, fenced code, raw HTML nodes emitted as
      escaped text, link schemes allow-listed.
- [x] Escape all text, with raw HTML in the markdown neutralized.
- [x] Render folded task completions on tool calls, and slash-command chips with collapsed
      output.
- [x] `ImageProcessor`: Scaled (1568 px long edge, PNG or JPEG chosen by size and alpha), Full
      size, and Omit.
- [x] Truncate long tool output (option).
- [x] Filename sanitizing and collision handling.
- [x] Golden-file snapshot tests for a few fixtures.
- [x] Self-containment check on every output (no scripts or external loads, CSP, balanced tags),
      including an opt-in render of every real session.

## Phase 4: App UI

- [x] Sidebar with projects, sorted by last activity, with a loading state.
- [x] Session list with title, first-prompt snippet, date, and size. Multi-select. `.searchable`
      filter on title and first prompt.
- [x] Indexing runs off the main actor. Instead of a progressive fill, all projects are indexed
      in the background (a cold index takes 0.22 s; see DESIGN.md).
- [x] Export options sheet with persistence via `@AppStorage`.
- [x] Single export with `NSSavePanel`. Batch export with a folder picker, progress, and a
      per-file error summary.
- [x] Settings: override the source root folder.
- [x] Toolbar and keyboard: ⌘E to export, ⌘F to focus search, a refresh command (⌘R).
- [x] Verified by driving the bundled app: single and batch export, search, Settings override,
      Use Default, missing-root error, cancelling the save sheet.

## Phase 5: Hardening

- [x] Run against all real local projects (without committing them). Fix parse gaps and add a
      scrubbed fixture for each one. Found and fixed:
      - `queued_command` attachments: 46 messages typed while the assistant was working, plus 155
        queued task notifications, were dropped. (`queued` fixture)
      - `<persisted-output>`: 153 large results showed the raw tag and a 2 KB preview. The full
        output is now restored from `tool-results/`. (`persisted` fixture)
      - `<ide_opened_file>` and `<ide_selection>` showed as escaped tags, and could have become a
        session's first prompt. (`ide` fixture, `a4-reminder-first`)
      - `<fork-boilerplate>` in forked agents, and `[Image: source: <path>]` labels in tool
        results. (`ide` and `persisted` fixtures)
- [x] Performance check: index all projects in under a few seconds when warm, and export a 15 MB
      session in under ~2 s. Measured 0.02 s warm, and 0.67 s for the largest (19 MB) session, in
      a debug build.
- [x] Friendly errors for an unreadable or missing source root. Also covered: a root that's a
      file, an empty root, a project that vanished, and export read and write failures.
- [x] App icon and About box with the version.

## Future (post-v1)

- [ ] In-app preview (`WKWebView`) of the rendered HTML.
- [ ] Open the file in the default browser after export (option).
- [ ] Full-text search, using an index built in the background.
- [ ] Render or switch between abandoned branches.
- [ ] Richer tool rendering: Edit/Write as diffs, Bash with exit status, TodoWrite as a checklist.
- [ ] Additional `TranscriptSource`s for other harnesses (for example Kiro, Codex CLI, Notor's
      own JSONL).
- [ ] Optional embedded data block in the HTML, compatible with Notor's HTML importer.
- [ ] Simple in-page search or a table of contents (a small inline script with no-JS fallback).
