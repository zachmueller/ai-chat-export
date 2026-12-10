# ai-chat-export: agent guide

A TypeScript package that finds, previews, and exports local AI-assistant sessions to
self-contained HTML. It covers Claude Code, Kiro IDE, and Kiro CLI. It has a core library and
two front ends: a JSON-printing CLI and an MCP server. v1 was a SwiftUI macOS app, preserved at
the tag `macos-app-v0.1.0`.

Read these before making changes:

- [docs/internals.md](docs/internals.md): architecture, the normalized model, indexing,
  rendering, testing, packaging, and the design decisions.
- [docs/transcript-formats.md](docs/transcript-formats.md): the on-disk formats and the parsing
  rules.
- The user docs are the source of truth for behavior. Keep them in sync with the code:
  - [setup.md](docs/setup.md) and [usage.md](docs/usage.md)
  - [search.md](docs/search.md) and [configuration.md](docs/configuration.md)
  - [privacy.md](docs/privacy.md): scrubbing, HTML safety, and the review page's guards
  - [cli.md](docs/cli.md) and [mcp.md](docs/mcp.md)
  - [bundles.md](docs/bundles.md): the bundle contract
- [docs/planned.md](docs/planned.md): changes that are designed but not built. Delete a section
  there when you build it.
- The README stays short: an overview, a quick start, and links into `docs/`.

## Rules

- **Core and front ends stay separate.** Parsing, indexing, search, scrubbing, rendering, and
  export live in `src/core/`.
  - The core has no MCP SDK, no front-end imports, and no argument parsing. It never touches
    `process.exit`, `process.argv`, or `process.exitCode`.
  - The core has no networking modules (`node:http`, `node:net`, and the like).
  - `src/cli.ts`, `src/bin.ts`, `src/mcp/`, and `src/review/` stay thin.
  - ESLint enforces the boundary, and `test/boundary.test.ts` proves the rule fires. Don't
    weaken either one.
- **Tolerate format drift.** Every transcript format is private and changes between versions.
  - Ignore unknown record types and fields, and skip malformed lines.
  - When you find a new shape, update docs/transcript-formats.md and add a fixture.
- **Privacy.**
  - The package makes no outbound network calls. MCP is stdio only. The one listener is the
    review page (`src/review/`), bound to `127.0.0.1` with Host and Origin checks. Never widen
    the bind.
  - Never commit real transcripts or exported HTML. Fixtures under `test/fixtures/` are
    hand-written or scrubbed.
  - Search and outline results are scrubbed and carry no transcript content beyond titles,
    first prompts, snippets, and outline prompts. The manifest's `outline` is taken from the
    scrubbed conversation, like the HTML.
- **Public repo.** This repo is public on GitHub, so nothing from private workspaces goes in
  it: no internal hostnames, buckets, tool names, team names, or absolute workspace paths. When
  porting from the Python reference engine, copy files, never history, and scrub fixtures.
- **Self-contained output.** Exported HTML must make zero external requests and be readable
  without JavaScript.
- **Escape everything.** Transcript text is untrusted, so raw HTML in it must never reach the
  output unescaped.
- **Publishing is out of scope.** Export writes a preview. `deliver_bundle` moves it into the
  configured pickup directory. Nothing in this package uploads.
- When a design choice changes, update the "Design decisions" tables in docs/internals.md: add
  the new row and remove the one it replaces.

## Commands

Node 24 or later (`.node-version` pins 24). On this machine, mise has it: prefix commands with
`mise exec node@24 --` if the default `node` is older.

```bash
npm install                # also builds, via prepare
npm run build              # tsc → dist/
npm run typecheck          # type-check src and test
npm run lint               # ESLint (core boundary included) and Prettier --check
npm run format             # Prettier --write
npm test                   # Vitest
npm run test:e2e           # Playwright: rebuilds dist/, then drives Chromium, Firefox, WebKit
npm run audit              # npm audit over the whole tree; run before tagging a version
node dist/bin.js version   # run the built CLI
node dist/bin.js mcp       # run the MCP server on stdio (CHAT_EXPORT_LOG_CLIENT=1 or =/path logs the client name)
node dist/bin.js review BUNDLE_DIR   # serve a bundle's review page on 127.0.0.1
```

- **The MCP server** (`src/mcp/`) is thin: every tool calls the core (`findSessions`,
  `sessionOutline`, `exportWithConfig`, `reviewSummary`, `deliverReviewed`). It starts the
  review server (`src/review/`) on first use and closes it with the connection. Never write to
  stdout from server code, because stdout carries the protocol. `test/mcp.test.ts` includes a
  stdio round trip against `dist/`, so run `npm run build` before `npm test` when you change it.
- **Browser tests** (`e2e/`) cover what a browser really does: the review page, its guards
  against other origins, escaping, and the find → export → review → deliver loop. Run them when
  you change `src/review/`, `src/core/render/`, export, or delivery. Run
  `npx playwright install chromium firefox webkit` once to get the browsers.
- **Harness behavior** found by testing in a real harness goes into docs/mcp.md "Harness notes".
  Client names go into `src/mcp/clients.ts`.
- **Schema and goldens.** `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test` also regenerates
  `schemas/manifest.v2.json` from `src/core/manifest.ts`. Any change to the manifest's shape
  bumps `VERSION` (and `package.json`) and sets `MANIFEST_REVISED_IN` to it. Then add the field
  to the "Written from" table in docs/bundles.md, and update the schema pin in
  `test/deliver.test.ts` by hand.

- **Real data.** `CHAT_EXPORT_REAL_DATA=1 npm test` runs the opt-in real-data tests against this
  machine's stores, printing counts and timings. Never make it print titles, prompts, or HTML.
  That includes assertion failure messages, which print the values they compare.
- **Goldens.** `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test` rewrites `test/expected/*.html`. Review the
  diff before committing.
- **Seeing the counts.** Add `--disableConsoleIntercept` to the Vitest command to see what the
  opt-in runs print.
- **Prettier** skips Markdown, fixtures, and goldens on purpose. Docs are wrapped by hand at 100
  columns.

## Reference

- **Python reference engine.** The core was ported from the author's Python engine, which lives
  in a private workspace outside this repo. The port is complete, so this repo's fixtures and
  real-data run are now the reference. The user gives its path if it's needed.
- **Visual reference.** Notor's exporter, `/Volumes/workplace/notor/src/export/html-exporter.ts`,
  is the visual reference for the HTML. It's TypeScript, but port it rather than import it.
- **Real transcripts.** These are in `~/.claude/projects/` and `~/.kiro/sessions/` for manual
  testing. Read them, never copy them in.
