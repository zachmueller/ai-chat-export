# Roadmap

The phased plan for the TypeScript MCP server. The design for each item is in
[DESIGN.md](DESIGN.md).

- Check items off as they land, and add new items as they come up.
- Each phase runs on its own branch.
- **v1, the macOS app, is done.** It's preserved at
  [`macos-app-v0.1.0`](https://github.com/zachmueller/ai-chat-export/releases/tag/macos-app-v0.1.0),
  where that version of this file lists its phases.

## Phase 0: tag and freeze the Swift app

- [x] Annotated tag `macos-app-v0.1.0` on `20c003c`, pushed.
- [x] GitHub release on the tag, with build-from-source notes and no `.app` attached.
- [x] README: "Looking for the macOS app?" section, with install steps that build from the tag.
- [x] Commit authorship checked for the GitHub address before pushing.

## Phase 1: scaffold, and remove the Swift code

- [x] Remove `Package.swift`, `Package.resolved`, `Sources/`, `Tests/`, and `scripts/`, plus
      the Swift and Xcode entries in `.gitignore`.
- [x] `package.json`:
  - `ai-chat-export`, ESM, `private`, `engines >=24`
  - subpath exports `.` and `./core`
  - bin `ai-chat-export`
  - `prepare` runs the build
- [x] `.node-version` (24), `tsconfig.json` (type-checks `src` and `test`), and
      `tsconfig.build.json` (`src` to `dist/`).
- [x] ESLint with the core-boundary rule, and Prettier. Markdown, fixtures, and goldens are
      excluded from Prettier.
- [x] Vitest, with the time zone pinned to UTC.
- [x] `src/core/version.ts` (`VERSION`, checked against `package.json` by a test),
      `src/core/index.ts`, and `src/index.ts`.
- [x] `src/cli.ts`, with `run(argv, io)` returning an exit code. It has `version` and `help`,
      and planned commands return a `not_implemented` JSON error naming their phase.
- [x] `src/bin.ts` as the executable.
- [x] `test/boundary.test.ts`, which proves the core-boundary rule fires.
- [x] Docs:
  - DESIGN.md merged from the Swift design, the Python port's design (scrubbed), and the pivot
    spec
  - this roadmap
  - CLAUDE.md
  - README.md
  - the spec deleted
- [x] Done when `npm run build`, `npm run typecheck`, `npm run lint`, and `npm test` pass, and
      no Swift files remain.

## Phase 2: port the core

The Python engine is the reference. Port each module together with its tests.

- [ ] `model.ts` and `describe.ts`: types, discriminated unions on `kind`, and walk helpers
      (`iterBlocks`, `iterToolUses`, `filesWritten`, `userTurnCount`).
- [ ] `sources/base.ts`: the `TranscriptSource` interface, the registry, ref lookup (with
      ambiguity errors), JSONL line reading (skip and count malformed lines), and chunked
      head/tail reads.
- [ ] `sources/claude-markup.ts` and `sources/claude-code.ts`: parsing rules 1–9, the cheap
      index, and the index cache under `$XDG_CACHE_HOME/ai-chat-export/`.
- [ ] `sources/kiro-v3.ts` and `sources/kiro-cli-v2.ts`.
- [ ] `scrub.ts`: the built-in rules with generic names.
- [ ] `render/`:
  - `markdown.ts` on `markdown-it`
  - the user-first view in `html.ts`
  - `styles.ts`, `tool-summary.ts`, and `check.ts`
  - the 2 MB image cap
- [ ] `export.ts`: a local bundle with `manifest.json` (format version 2), file names, and
      `bundle_digest`. No storage location, remote manifest, or merging.
- [ ] CLI: `export` and `smoke`.
- [ ] Clean-room review:
  - grep everything that crosses over for internal hostnames, bucket names, tool names, team
    names, absolute workspace paths, and personal identifiers
  - rewrite absolute paths in fixtures
  - copy files, never history
- [ ] Fixture parity: every Python fixture test has a TypeScript equivalent, and every Swift
      parsing-rule fixture has an equivalent.
- [ ] New goldens, reviewed by hand. Escaping and `check.ts` tests.
- [ ] `CHAT_EXPORT_PARITY=1` real-data comparison: counts only, with the engine path from an
      environment variable.
- [ ] Real-data run (`CHAT_EXPORT_REAL_DATA=1`) passes on this machine's Claude Code and Kiro
      stores.

## Phase 3: stores and configuration

- [ ] `config.ts`, built on `smol-toml`:
  - lookup order: `--config`, then `CHAT_EXPORT_CONFIG`, then XDG
  - `auto_discover`, `[[store]]`, `enabled`, `path_map`, `[search]`, `[export] dir`, and
    `[scrub] patterns`
  - config problems become warnings and never stop startup
- [ ] Store names in refs, and resolution across two stores of the same format.
- [ ] Scrub patterns, with the load-time speed check (reject over 50 ms).
- [ ] CLI: `stores`.
- [ ] Tests:
  - the defaults
  - an override, an extra store, and a disabled store
  - `path_map`
  - scrub patterns, including a rejected one
  - every warning case

## Phase 4: search

- [ ] `search/git.ts`:
  - repo root and worktrees
  - base resolution (argument, then config, then origin/HEAD, then fallback)
  - merge base, commits, and committed, uncommitted, and untracked files
- [ ] `search/dates.ts`: every date form, the end-of-day rule for `until`, and errors for bad
      input.
- [ ] `search/signals.ts`: files touched (with uncommitted files), commit made, branch, commit
      mentioned, and activity, plus `reasons` strings.
- [ ] `search/text.ts`: normalization, AND terms and phrases, `scope`, hits per field, and a
      snippet from user text.
- [ ] `search/find.ts`:
  - the filter: store, repo, and window
  - full parses, with `parse_error` rows
  - tiers and their ordering, with query as a filter
  - `limit` and `omitted_by_tier`
  - `likely_current`
  - scrubbed output
  - the large-search warning
- [ ] `search/outline.ts`.
- [ ] CLI: `find` and `outline`.
- [ ] Tests against temp git repos, covering the cases listed in DESIGN.md "Search".
- [ ] A counts-only real-data search run. Set the large-search threshold from its timings.

## Phase 5: MCP server

- [ ] `src/mcp/`:
  - `McpServer` over `StdioServerTransport`, logging to stderr only
  - `find_sessions`, `get_session_outline`, `export_sessions`, and `deliver_bundle`, with zod
    input and output schemas and annotations
  - `structuredContent` plus a text table
- [ ] `deliver_bundle`:
  - schema and digest checks
  - fails clearly without `[export] dir`
  - copy into `.partial-`, then rename
  - never overwrites
  - deletes the preview copy after the rename
- [ ] The server's `instructions` (the hard rules) and the `export-chats` prompt.
- [ ] Elicitation for confirmation where the client supports it.
- [ ] `schemas/manifest.v2.json` and the `ai-chat-export/manifest-schema` export.
- [ ] CLI: `deliver` and `mcp`.
- [ ] MCP tests over the SDK's in-memory transport pair:
  - list the tools
  - call each one against fixtures
  - check `structuredContent` against the output schemas
- [ ] README: setup snippets for Claude Code, Kiro IDE, and Kiro CLI.
- [ ] Release `v0.2.0`: tag, and test the GitHub install (`npm install -g github:…#v0.2.0`).

**Manual investigation (maintainer).** These need a person at the real harnesses. Record the
results in DESIGN.md under "Client support".

- [ ] Client names:
  - temporarily log the client's name and version to stderr, nothing else
  - record what Claude Code, Kiro IDE, and Kiro CLI report
  - fill in the `likely_current` mapping table
- [ ] Own session id: for each harness, find out whether and how the agent can learn its own
      session id. Update `session_id` and the prompt text to match.
- [ ] Capability matrix. For each harness, check whether:
  - MCP prompts are shown to the user
  - `instructions` are honored
  - `structuredContent` is shown, or only text
  - tool annotations are respected for auto-approve
  - elicitation is supported
- [ ] Adjust how much the text table, instructions, and tool descriptions carry on their own.
- [ ] End to end in each harness: search, pick, export to a preview, then deliver.

## Future

- [ ] Render or switch between abandoned branches.
- [ ] Richer tool rendering: Edit and Write as diffs, Bash with exit status, TodoWrite as a
      checklist.
- [ ] More sources, for example Codex CLI or Notor's own JSONL.
- [ ] An optional embedded data block in the HTML, compatible with Notor's HTML importer.
- [ ] A full chronological view alongside the user-first view, if anyone asks.
- [ ] Image rescaling through an optional `sharp` dependency, if bundles get big.
