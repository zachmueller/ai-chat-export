# ai-chat-export: agent guide

A TypeScript package that finds, previews, and exports local AI-assistant sessions to
self-contained HTML. It covers Claude Code, Kiro IDE, and Kiro CLI. It has a core library and
two front ends: a JSON-printing CLI and an MCP server. v1 was a SwiftUI macOS app, preserved at
the tag `macos-app-v0.1.0`.

Read these before making changes:

- [docs/DESIGN.md](docs/DESIGN.md) is the source of truth. It covers:
  - architecture and the normalized model
  - transcript format notes and parsing rules
  - stores, search, scrubbing, and HTML rules
  - export, delivery, and the bundle contract
  - the MCP server
  - the decision log
- [docs/ROADMAP.md](docs/ROADMAP.md) is the phased plan. Check items off as they land.

## Rules

- **Core and front ends stay separate.** Parsing, indexing, search, scrubbing, rendering, and
  export live in `src/core/`.
  - The core has no MCP SDK, no front-end imports, and no argument parsing. It never touches
    `process.exit`, `process.argv`, or `process.exitCode`.
  - `src/cli.ts`, `src/bin.ts`, and `src/mcp/` stay thin.
  - ESLint enforces the boundary, and `test/boundary.test.ts` proves the rule fires. Don't
    weaken either one.
- **Tolerate format drift.** Every transcript format is private and changes between versions.
  - Ignore unknown record types and fields, and skip malformed lines.
  - When you find a new shape, update DESIGN.md "Transcript formats" and add a fixture.
- **Privacy.**
  - The package makes no network calls. The MCP server is stdio only.
  - Never commit real transcripts or exported HTML. Fixtures under `test/fixtures/` are
    hand-written or scrubbed.
  - Search and outline results are scrubbed and carry no transcript content beyond titles,
    first prompts, snippets, and outline prompts.
- **Public repo.** This repo is public on GitHub, so nothing from private workspaces goes in
  it: no internal hostnames, buckets, tool names, team names, or absolute workspace paths. When
  porting from the Python reference engine, copy files, never history, and scrub fixtures.
- **Self-contained output.** Exported HTML must make zero external requests and be readable
  without JavaScript.
- **Escape everything.** Transcript text is untrusted, so raw HTML in it must never reach the
  output unescaped.
- **Publishing is out of scope.** Export writes a preview. `deliver_bundle` moves it into the
  configured pickup directory. Nothing in this package uploads.
- Keep DESIGN.md's decision log up to date when a design choice changes.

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
node dist/bin.js version   # run the built CLI
```

- **Real data.** `CHAT_EXPORT_REAL_DATA=1 npm test` runs the opt-in real-data tests against this
  machine's stores, printing counts and timings. Never make it print titles, prompts, or HTML.
  That includes assertion failure messages, which print the values they compare.
- **Goldens.** `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test` rewrites `test/expected/*.html`. Review the
  diff before committing.
- **Parity.** `CHAT_EXPORT_PARITY=1 CHAT_EXPORT_REFERENCE=<engine src dir>
  [CHAT_EXPORT_REFERENCE_PYTHON=<python>] npx vitest run test/parity.test.ts` compares every local
  session against the Python reference engine, by counts and hashes only. The paths come from
  the environment and never go in the repo. Ask the user for them.
- **Seeing the counts.** Add `--disableConsoleIntercept` to the Vitest command to see what the
  opt-in runs print.
- **Prettier** skips Markdown, fixtures, and goldens on purpose. Docs are wrapped by hand at 100
  columns.

## Reference

- **Python reference engine.** The core is ported from the author's Python engine, which lives
  in a private workspace outside this repo. The user gives its path when it's needed. Its
  behavior, not its bytes, is the target.
- **Visual reference.** Notor's exporter, `/Volumes/workplace/notor/src/export/html-exporter.ts`,
  is the visual reference for the HTML. It's TypeScript, but port it rather than import it.
- **Real transcripts.** These are in `~/.claude/projects/` and `~/.kiro/sessions/` for manual
  testing. Read them, never copy them in.
