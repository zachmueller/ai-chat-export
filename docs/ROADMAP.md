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

The Python engine is the reference. Each module was ported together with its tests.

- [x] `model.ts` and `describe.ts`: types, discriminated unions on `kind`, constructors, and
      walk helpers (`iterBlocks`, `iterToolUses`, `filesWritten`, `userTurnCount`).
- [x] `sources/base.ts`, `json.ts`, and `common.ts`:
  - the synchronous `TranscriptSource` interface
  - ref lookup, with ambiguity errors
  - JSONL reading that skips and counts malformed lines
  - `LoadedFile` for the cheap index
  - JSON narrowing helpers
  - CPython-compatible `b64decode` and `normpath`
  - `isSafeId` for ids that become file names
- [x] `sources/claude-markup.ts` and `sources/claude-code.ts`:
  - parsing rules 1–9
  - the cheap index
  - the index cache in `$XDG_CACHE_HOME/ai-chat-export/`, one file shared by every store
- [x] `sources/kiro-v3.ts` and `sources/kiro-cli-v2.ts`.
- [x] `sources/registry.ts`: the default stores.
- [x] `scrub.ts`: built-in rules with generic names, and an injectable rule list.
- [x] `render/`:
  - `markdown.ts` on `markdown-it`
  - the user-first view in `html.ts`
  - `styles.ts`, `tool-summary.ts`, and `check.ts`
  - the 2 MB cap and the image type allow-list
- [x] `export.ts`:
  - an atomic preview bundle with `manifest.json` (format 2)
  - a per-file `sha256` and `bundle_digest`
  - `verifyBundle`
  - no storage location, remote manifest, or merging
- [x] CLI: `export` and `smoke`.
- [x] Clean-room review:
  - fixtures copied with absolute paths and private names rewritten
  - Python comments not carried over
  - copied files only, never history
  - a final `git grep` sweep
- [x] Fixture parity: every Python fixture test is ported with the same expectations (Claude Code
      29, Kiro v3 21, Kiro CLI v2 7, scrub, and render). The Swift parsing-rule fixtures are all
      among them.
- [x] Goldens regenerated and reviewed. They match the Python goldens byte for byte, except:
  - the generator name
  - a CSS comment
  - the `<time datetime>` format
- [x] Escaping and `check.ts` tests.
- [x] `CHAT_EXPORT_PARITY=1` real-data comparison: 180 of 180 local sessions match, and a planted
      difference was caught.
- [x] Real-data run (`CHAT_EXPORT_REAL_DATA=1`) on this machine's stores (2026-11-27):
  - Claude Code: 175 sessions, 13,915 tool calls, no failures, no unsafe HTML, no unknown types,
    no user text starting with a tag. Parsing and rendering everything takes 2.2 s, and the
    largest session (19.8 MB) exports in 0.06 s.
  - Kiro v3: 3 sessions. Kiro CLI v2: 2 sessions. Both clean.
- [x] Parity check deleted once every local session matched.

## Phase 3: stores and configuration

- [x] `config.ts`, built on `smol-toml`:
  - lookup order: `--config`, then `CHAT_EXPORT_CONFIG`, then XDG
  - `auto_discover`, `[[store]]`, `enabled`, `path_map`, `[search]`, `[export] dir`, and
    `[scrub] patterns`
  - config problems become warnings and never stop startup
- [x] Store names in refs, and resolution across two stores of the same format.
- [x] `applyPathMap`: the longest prefix wins, on component boundaries. Search uses it in
      Phase 4.
- [x] Scrub patterns: compile check, empty-match check, and a `node:vm` deadline speed check
      (reject over 50 ms).
- [x] The scrubber also covers paths, the branch, and `filesWritten`.
- [x] CLI: `stores`, plus `--config` on every command. `export` and `smoke` use the configured
      stores, scrub patterns, and delivery directory, and pass config warnings through.
- [x] Tests:
  - the defaults and the lookup order
  - an override, an extra store, a disabled store, and `auto_discover = false`
  - every warning case
  - `path_map`
  - scrub patterns, including catastrophic and empty-matching ones
  - refs across two stores
  - CLI `stores` and `export` with a config file
- [x] Tests isolate `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` (`test/support/setup.ts`).

## Phase 4: search

- [x] `search/git.ts`:
  - repo root and worktrees
  - base resolution (argument, then config, then origin/HEAD, then fallback)
  - merge base, commits, and committed, uncommitted, and untracked files (`-z`)
  - `toChangeInfo`
- [x] `search/dates.ts`: every date form, the end-of-day rule for `until`, rollover checks, and
      errors that list the accepted forms.
- [x] `search/signals.ts`:
  - files touched, including uncommitted ones and `path_map`
  - commit made, branch, commit mentioned, and activity
  - `reasons` strings and tiers
- [x] `search/text.ts`:
  - fast whole-string normalization, with `ß`, ligatures, and accents
  - AND terms and phrases, `scope`, and hits per field
  - a snippet from user text
- [x] `search/find.ts`:
  - the filter: store, repo, and window
  - full parses, with `parse_error` rows
  - tiers and ordering, with the query as a filter
  - `limit` and `omitted_by_tier`
  - `likely_current`
  - scrubbed output
  - the large-search warning
  - a non-git `repo_path` falls back with a warning
- [x] `search/outline.ts`.
- [x] `src/core/actions.ts`: `exportWithConfig`, shared by the CLI and (next) MCP.
      `export --change` records the change and each session's signals.
- [x] CLI: `find`, `outline`, and `export --change`.
- [x] Tests against temp git repos and synthetic sessions (24 search, plus CLI). Git runs with no
      user or system config.
- [x] Real-data search run: 180 sessions searched in 1.1 s, a `scope=all` query in 1.4 s, and a
      change search in 0.3 s. The large-search threshold stays at 500.

## Phase 5: MCP server

- [x] `src/mcp/`:
  - `McpServer` over `StdioServerTransport`, logging to stderr only
  - `find_sessions`, `get_session_outline`, `export_sessions`, and `deliver_bundle`, with zod
    input and output schemas and annotations
  - `structuredContent` plus a text table
  - tool errors with code prefixes
- [x] `deliver_bundle` (`deliverBundle` in the core):
  - schema and digest checks
  - fails clearly without `[export] dir`
  - copy into `.partial-`, verify the copy, then rename
  - never overwrites
  - deletes the preview copy after the rename
- [x] The server's `instructions` (the hard rules) and the `export-chats` prompt.
- [x] Elicitation to confirm delivery where the client supports it. A decline moves nothing.
- [x] Done on the review page confirms delivery, so elicitation asks only when Done isn't
      pressed. A `not_confirmed` error points at the Done button.
- [x] `schemas/manifest.v2.json`, generated from the zod schema in `src/core/manifest.ts`, and
      the `ai-chat-export/manifest-schema` export.
- [x] CLI: `deliver` and `mcp`. `CHAT_EXPORT_LOG_CLIENT=1` logs the client name.
- [x] `bin.ts` checks for Node 24+ before loading anything. The stdio server stops cleanly when
      stdin ends.
- [x] MCP tests over the SDK's in-memory transport pair:
  - list the tools, the instructions, and the prompt
  - call each tool against fixtures
  - elicitation accept and decline
  - errors
  - plus a stdio round trip against the built binary
- [x] README: setup prompts that have each harness's own agent install and register the server
      for one project only (Claude Code `--scope local`; Kiro's workspace `mcp.json` in
      `.git/info/exclude`; any other harness's project-level config), plus manual setup.
- [x] `--project DIR` on every command, with per-project config at
      `~/.config/ai-chat-export/projects/<project key>/config.toml`.
- [x] Install paths tested:
  - the `npm pack` tarball installs globally and serves MCP
  - `npm install -g .` from a clone works
  - `npm install -g github:…` fails (`tsc` missing in npm's global git prepare), so releases
    attach the tarball instead
- [ ] Release `v0.2.0`, after the manual checks:
  - tag it
  - `npm pack`
  - `gh release create v0.2.0 ai-chat-export-0.2.0.tgz`
  - test `npm install -g <release asset URL>`

**Manual investigation (maintainer).** These need a person at the real harnesses.
[manual-checks.md](manual-checks.md) walks through them step by step. Record the results in
DESIGN.md under "Client support", and add client names to `src/mcp/clients.ts`.

- [ ] Client names: record what Claude Code, Kiro IDE, and Kiro CLI report, and fill in the
      `likely_current` mapping table.
- [ ] Own session id: for each harness, find out whether and how the agent can learn its own
      session id. Update the `session_id` description and the prompt text to match.
- [ ] Capability matrix. For each harness, check whether:
  - MCP prompts are shown to the user
  - `instructions` are honored
  - `structuredContent` is shown, or only text
  - tool annotations are respected for auto-approve
  - elicitation is supported
- [ ] Adjust how much the text table, instructions, and tool descriptions carry on their own.
- [ ] End to end in each harness: search, export a preview, review it in the browser, then
      deliver.

## Phase 6: browser review

- [x] Review state beside the bundle (`src/core/review.ts`): `.review-<name>.json`, everything
      kept by default, atomic writes, stale or damaged state is an error.
- [x] Delivery applies the review: verify the whole preview, copy only the kept files under a
      manifest with a fresh digest, refuse when nothing is kept, remove the review state.
- [x] The review page (`src/core/render/review.ts`): no JavaScript, escaped, its own CSP, one
      form per checkbox, and a Done button.
- [x] The loopback server (`src/review/server.ts`): `127.0.0.1` only, registered bundles only,
      Host and Origin checks, capped bodies, closed with the MCP connection.
- [x] MCP: `review_url` from `export_sessions`, a read-only `get_review`, and `deliver_bundle`
      with the review applied. The instructions and the `export-chats` prompt move picking to
      the review page.
- [x] CLI: `review BUNDLE_DIR [--port N]`, and `deliver` applies the review.
- [x] Lint: the core may not import `src/review/` or any networking module.
- [x] Tests for the state, the page, pruned delivery, the server's guards, and the MCP flow.
- [x] Browser tests (Playwright, `e2e/`) in Chromium, Firefox, and WebKit. They found that every
      toggle was refused: `Referrer-Policy: no-referrer` makes browsers send `Origin: null` on
      the page's own POSTs. The policy is now `same-origin`.
- [ ] Manual: in each harness, the review link is clickable and opens the browser (folded into
      [manual-checks.md](manual-checks.md) step 5).

## Future

- [ ] Render or switch between abandoned branches.
- [ ] Richer tool rendering: Edit and Write as diffs, Bash with exit status, TodoWrite as a
      checklist.
- [ ] More sources, for example Codex CLI or Notor's own JSONL.
- [ ] An optional embedded data block in the HTML, compatible with Notor's HTML importer.
- [ ] A full chronological view alongside the user-first view, if anyone asks.
- [ ] Image rescaling through an optional `sharp` dependency, if bundles get big.
