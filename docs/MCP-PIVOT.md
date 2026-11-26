# Spec: pivot from the macOS app to an MCP server

Status: **draft (2026-11-27).** Nothing here has been built yet.

- Every open question (Q1–Q22) is answered. The outcomes are folded into the text and listed in
  [Resolved questions](#resolved-questions).
- Once the spec settles, its content moves into [DESIGN.md](DESIGN.md) and
  [ROADMAP.md](ROADMAP.md), and this file is deleted.

## Summary

ai-chat-export stops being a SwiftUI app and becomes a **TypeScript** package. One core sits
behind three front ends:

- a library
- a CLI
- an MCP server

Any MCP-capable harness (Claude Code, Kiro IDE, Kiro CLI, and others) can then find, preview and
export sessions from **every** harness store on the machine, not only its own. The Swift app is
tagged and removed from `main`.

**Where the code comes from.** A Python port of this repo's Swift core already exists. Its
author is this repo's author. On top of the Swift core, the Python port adds Kiro sources,
credential scrubbing, a user-first HTML view, and ranking of the sessions behind a change. The
TypeScript code ports the generic part of that Python engine. The Python engine serves as the
reference implementation while the port is under way (see
[Checking against the Python engine](#checking-against-the-python-engine)).

**What it doesn't do.** Publishing is not part of this package and never will be. It's a
separate, standalone process. This package exports a preview bundle. Once the user has checked
it, the package delivers it to a configured local directory, and whatever publishes reads from
there (see [Export target and the bundle contract](#export-target-and-the-bundle-contract)).

## Why

- **Why MCP.**
  - Teams use several AI harnesses, and one piece of work often spans more than one of them.
    A harness-neutral front end has to be something every harness can call, and MCP is that.
  - A macOS-only app leaves out Linux machines and remote dev environments, where agents also
    run.
- **Why TypeScript.**
  - The official MCP SDK is TypeScript, and the other SDKs follow it.
  - Node is common wherever MCP servers run.
  - Notor's exporter, the visual reference for the HTML, is TypeScript.
- **Why one engine.**
  - Keeping more than one engine means fixing every transcript-format change in each of them.
    The format is private and changes between versions, so that cost never goes away.
  - After the port, the Python engine is retired.

## Goals and non-goals

**Goals**

- One TypeScript core: sources, normalized model, scrubbing, rendering, search, and bundles.
- An MCP server (stdio) exposing search, outline and export tools, plus a workflow prompt.
- A CLI with the same capabilities, printing JSON, for scripts and debugging.
- Configurable transcript stores, on top of auto-discovery.
- Runs on macOS and Linux with Node 24 or later.
- A documented, versioned bundle format that a separate publishing process, in any language, can
  read.
- Every existing rule still holds:
  - tolerance of format drift
  - no network calls
  - self-contained, escaped HTML
  - no real transcripts in the repo

**Non-goals**

- Keeping the SwiftUI app working on `main`.
- Network transports for MCP (HTTP or SSE). The server is local and stdio only.
- Publishing, uploading, remote manifests, or code-review integration, ever.
- Semantic or embedding search, or any LLM call from the server.
- Distribution through the npm registry. The package is distributed from GitHub only.
- CI.
- Windows support. Not ruled out, but not tested.

## Phase 0: tag and freeze the Swift app

- Create the annotated tag `macos-app-v0.1.0` on `20c003c`. `ChatExportCore.version` is `0.1.0`.
- Create a GitHub release on that tag with build-from-source notes and no `.app` attached. The
  app is ad-hoc signed, so a downloaded copy would be quarantined (DESIGN.md "Platform and
  packaging").
- Add a short "Looking for the macOS app?" section to the README on `main`, pointing at the
  release.
- Before pushing, check that commits are authored with the GitHub address, as for every push to
  this repo.

## Phase 1: scaffold, and remove the Swift code

### What gets removed

These go, and stay reachable through the tag:

- `Package.swift` and `Package.resolved`
- `Sources/` and `Tests/`
- `scripts/bundle.sh`, `scripts/install.sh` and `scripts/make-icon.swift`
- the Swift and Xcode entries in `.gitignore`

### Package

One npm package named `ai-chat-export`, ESM only (`"type": "module"`).

**Subpath exports:**

| Export | What it is |
|---|---|
| `ai-chat-export` | The library entry point. Re-exports the core. |
| `ai-chat-export/core` | The core on its own. |
| `ai-chat-export/manifest-schema` | The JSON Schema file for the bundle manifest. |

- **Binary:** `ai-chat-export`, pointing at `dist/cli.js`.
- **Engines:** `"node": ">=24"`.
- **Version:** the first TypeScript release is `v0.2.0`, continuing from the app's `0.1.0`.
  Releases are git tags `vX.Y.Z`.

### Distribution: GitHub only

The recommended install is global, pinned to a release tag:

```bash
npm install -g github:zachmueller/ai-chat-export#v0.2.0
```

After that, every harness's MCP config launches `ai-chat-export mcp`. Starts are fast, and the
version only changes when you reinstall.

The alternative runs without installing:

```bash
npx -y github:zachmueller/ai-chat-export#v0.2.0 mcp
```

That works too, but each cold start fetches and builds the package.

**Build on install.**

- `dist/` isn't committed.
- When npm installs a package from git, it installs the dev dependencies and runs the
  `prepare` script. So `prepare` runs `tsc`.
- A build step is needed even on Node 24. Node's built-in type stripping refuses to run files
  under `node_modules`, so an installed package has to ship JavaScript.

### Toolchain

| Concern | Choice |
|---|---|
| Package manager | npm |
| Build | Plain `tsc` to `dist/`. There's nothing to bundle, since there are only three runtime dependencies. |
| Tests | Vitest |
| Lint | ESLint. Its `no-restricted-imports` rule blocks `@modelcontextprotocol/*` and argument parsing anywhere under `src/core/`. |
| Format | Prettier |
| CLI parsing | `util.parseArgs`, built into Node |
| File globbing | `fs.glob`, built into Node |

### Layout

```
package.json, tsconfig.json, eslint.config.js, .prettierrc
src/
├── core/                    no MCP SDK, no argument parsing, no process.exit
│   ├── index.ts             what ai-chat-export/core exports
│   ├── version.ts           VERSION, the one place it's set
│   ├── model.ts             normalized model (types) and walk helpers
│   ├── describe.ts          one-line turn and block descriptions for tests
│   ├── config.ts            stores and settings (Phase 3)
│   ├── sources/             one TranscriptSource per on-disk format
│   │   ├── base.ts          protocol, registry, ref lookup, JSONL helpers
│   │   ├── claude-code.ts, claude-markup.ts
│   │   ├── kiro-v3.ts, kiro-cli-v2.ts
│   ├── scrub.ts
│   ├── render/              html.ts, markdown.ts, styles.ts, check.ts, tool-summary.ts
│   ├── search/              git.ts, signals.ts, text.ts, dates.ts, find.ts, outline.ts (Phase 4)
│   └── export.ts            bundles and the manifest
├── cli.ts                   JSON-printing CLI
└── mcp/                     thin MCP front end (Phase 5)
schemas/manifest.v2.json     JSON Schema for the bundle contract
test/
├── fixtures/<format>/       hand-written or scrubbed
├── expected/                golden HTML
└── *.test.ts
docs/DESIGN.md, docs/ROADMAP.md
```

**Core and front ends stay separate**, and lint enforces it. This replaces the old rule of "no
SwiftUI in core".

### Runtime dependencies

- **`markdown-it`** for Markdown.
  - It's mature, CommonMark-compliant, has tables and strikethrough built in, and is what VS
    Code's Markdown preview uses.
  - It has the hooks this renderer needs: `html: false`, `validateLink`, and replaceable render
    rules, which are used to turn images into text.
  - `marked` was considered and rejected. It isn't safe by default and no longer sanitizes.
  - `remark`/`micromark` was also considered. It's excellent for syntax trees, but it would mean
    writing a second renderer.
- **`@modelcontextprotocol/sdk`**, plus **`zod`** for its tool schemas.
- **`smol-toml`** for the config file.

Git is called through `child_process.execFile` with argument arrays, never through a shell.

### Porting notes

- **No `mmap` in Node.** The cheap index reads the head and tail of each file in chunks and finds
  tokens with `Buffer.indexOf`.
- **No `casefold` in JavaScript.** Normalize with `normalize('NFKD')`, strip combining marks,
  then `toLocaleLowerCase('und')`. Test with `ß`, `İ` and accented Latin.
- **Reading JSONL.** Read line by line. Skip and count malformed lines. Never throw.
- **Time zones.** Pin the time zone in tests, and format dates with an explicit zone.

### Docs in the same phase

- **DESIGN.md** is rewritten as a merge of the two design docs.
  - Kept from this repo, made language-neutral: the normalized model, the Claude Code format
    notes and parsing rules, cheap indexing, the HTML safety rules, the testing rules, and the
    decision log.
  - Taken from the Python port: the Kiro format notes, the user-first view, scrubbing, and
    search.
  - New: stores and config, search, the MCP server, the export target, and the bundle contract.
  - Removed: App UI, the export options sheet, and Swift platform and packaging.
  - The decision log keeps every past entry and gains entries for the pivot.
- **ROADMAP.md** is replaced by this spec's phases. The old v1 phases collapse into one line:
  "v1: macOS app (tag `macos-app-v0.1.0`)".
- **CLAUDE.md** keeps its rules and swaps the commands (`npm run build`, `npm test`,
  `npm run lint`).
  - `CHAT_EXPORT_REAL_DATA=1` and `CHAT_EXPORT_UPDATE_GOLDEN=1` keep working.
  - The real-data run stays counts-only.
  - The Notor reference note now says it's the same language, but it's still to be ported, not
    imported.
- **README.md** covers installing, harness setup snippets, the CLI, and the pointer to the old
  app.

**Done when** `npm run build`, `npm test` and `npm run lint` pass, lint enforces the core
boundary, the docs are rewritten, and no Swift files remain.

## Phase 2: port the core

The Python engine is the reference. Each module is ported together with its tests.

| Python module | TypeScript | Notes |
|---|---|---|
| `model.py`, `describe.py` | `model.ts`, `describe.ts` | Dataclasses become types and discriminated unions on `kind` |
| `sources/base.py`, `claude_code.py`, `claude_markup.py` | `sources/*` | Includes the index cache, kept under `$XDG_CACHE_HOME/ai-chat-export/` |
| `sources/kiro_v3.py`, `kiro_cli_v2.py` | `sources/kiro-*.ts` | |
| `scrub.py` | `scrub.ts` | Rule names and comments become generic |
| `render/*` | `render/*` | User-first view only; `markdown.ts` is rebuilt on `markdown-it` |
| `bundle.py` (local bundle and manifest only) | `export.ts` | No storage location, no remote manifest, no merge |
| `candidates.py` | `search/*` | Reworked in Phase 4 |
| `upload.py`, `cr_link.py` | **Not ported** | Publishing is out of scope |

**Rendering stays the same as the Python port:**

- The user-first view only.
- Images over 2 MB are replaced by a placeholder. Images are never rescaled.
- Tool output is truncated at 200 lines or 100K characters.

### Clean-room review

The code is the author's and is MIT-licensable. Still, the Python port sits next to private
material, so everything that crosses over gets checked: translated code, copied fixtures, and
merged docs.

- Grep for internal hostnames, bucket names, tool names, team names, absolute workspace paths,
  and personal identifiers.
- Rewrite absolute paths in fixtures in place, for example to `/home/user/project/...`. The Kiro
  fixtures are known to contain workspace paths.
- Copy files, never history.

### Checking against the Python engine

The checks are about behavior, not exact bytes.

1. **Fixture parity.** Every Python fixture test has a TypeScript equivalent with the same
   expectations about turns, blocks, tool pairing, signals and redactions. These are written with
   the `describe` helpers.
2. **New goldens.** Expected HTML is generated by the TypeScript renderer and reviewed by hand.
   - It doesn't have to match the Python output byte for byte, since the Markdown parser differs.
   - Every safety rule must hold, checked by `check.ts` and the escaping tests.
   - Every Swift parsing-rule fixture must have an equivalent.
3. **Local real-data comparison** (`CHAT_EXPORT_PARITY=1`, opt-in).
   - The path to the Python engine comes from an environment variable and never appears in the
     repo.
   - Both engines run over every local session. The run compares turn and block counts, tool
     pairing, redaction counts per rule, and search signals.
   - It prints only counts, plus session ids for mismatches.
   - The test is deleted once the counts match and the Python engine is retired.

**Done when** all three checks hold, and the real-data run passes on this machine's Claude Code
and Kiro stores.

## Phase 3: stores and configuration

The config is optional and sits on top of auto-discovery. With no config file, every default store
that exists on the machine is searched.

### Terms

- A **format** is an on-disk transcript format with a parser in code. There are three:
  - `claude-code`
  - `kiro-v3`, used by the Kiro IDE and the Kiro CLI v3 engine
  - `kiro-cli-v2`
- A **store** is one directory read by one format's parser. It has a unique **name**, and the
  name prefixes session refs (`<store>:<id prefix>`).
- The **default stores** are named after their formats and sit at their default roots. With no
  config, refs look exactly as they do today, for example `claude-code:0e75e567`.

### Config file

The file is looked up in this order:

1. `--config PATH`
2. the `CHAT_EXPORT_CONFIG` environment variable
3. `$XDG_CONFIG_HOME/ai-chat-export/config.toml`, which defaults to `~/.config/...`

A missing file is fine. There's one shared config file rather than settings in each harness's MCP
launch arguments, so the harnesses can't drift apart.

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
name    = "kiro-cli-v2"
format  = "kiro-cli-v2"
enabled = false                      # never search this store

[search]
default_base  = "main"               # used when no base is given and origin/HEAD is unset
window_days   = 7                    # ad-hoc default window
pad           = "48h"                # change-mode padding before the first commit
default_limit = 15

[export]
dir = "~/chat-exports/outbox"        # optional delivery target for deliver_bundle; previews always go to temp

[scrub]
patterns = [                         # extra redaction rules: name and regex
  { name = "internal-token", regex = "itk_[A-Za-z0-9]{32}" },
]
```

**Store rules**

- Names match `[a-z0-9][a-z0-9-]*` and must be unique. A configured store with the same name as a
  default store replaces it.
- `path_map` rewrites path prefixes before any repo matching. It applies to a session's `cwd`,
  its workspace paths, and the paths of files it wrote.
- `root` expands `~`. A root that doesn't exist isn't an error. The store reports `missing`.
- The summary index cache is keyed per store as well as per file.

**Scrub rules**

- The `[scrub] patterns` rules run after the built-in rules.
- Each one redacts as `[redacted: <name>]` and is counted under its name.
- A pattern that doesn't compile becomes a warning and is skipped.
- To guard against slow regexes, each pattern is checked against a long synthetic string when it's
  loaded. A pattern that takes longer than 50 ms is rejected with a warning.

**Errors and testing hooks**

- Config problems become **warnings** in every search and export result, and the rest of the
  config is still used. That covers unknown keys, bad format names, duplicate names, and bad
  patterns.
- A bad config never stops the server from starting.
- `CHAT_EXPORT_HOME`, which tests use to fake `$HOME`, keeps working.

**Safety property:** stores are fixed when the server starts. No tool argument takes a store path.

**Done when** config tests cover the defaults, an override, an extra store, a disabled store, a
`path_map`, scrub patterns (including a rejected one), and every warning case. Refs must also
resolve unambiguously across two stores of the same format.

## Phase 4: search

All of this lives in the core and is exposed by both the CLI and MCP.

### Pipeline

```
stores ─▶ SessionSummary index (cheap) ─▶ filter: store, repo, time window
       ─▶ full parse of each survivor ─▶ change signals and/or text match
       ─▶ tier and sort ─▶ compact rows (scrubbed) ─▶ caller
```

- **No caching of parsed conversations.** Each call parses every session that passes the filter.
  The summary index cache stays.
- **Parse failures.** A session that fails to parse stays in the list with `parse_error: true` and
  the reason "could not be parsed".
- **Warning, never refusal.** When many sessions pass the filter, the call still runs and adds a
  warning suggesting a narrower window or a repo. The threshold is set from a real-data timing
  run, with 500 as a placeholder.

### `find_sessions`: one operation with optional filters

| Parameter | Meaning |
|---|---|
| `repo_path` | An absolute path inside a git repo. Keeps sessions whose `cwd` or workspace paths (after `path_map`) are the repo root, inside it, or inside one of its `git worktree list` worktrees. Omit it to search every repo. Required when `change` is given. |
| `change` | An object. When present, it turns on change signals and tiers. Fields: `base?`, `pad?`, `include_uncommitted` (default true), `include_untracked` (default false). |
| `query` | Text. Every term must appear (AND), and `"quoted phrases"` match as a unit. When `change` is also given, the query **filters**: it never changes ranking. |
| `scope` | `user` (default) searches the title, first prompt and user turns. `all` adds assistant text, thinking, tool inputs and results, and subagents. |
| `since`, `until` | Any supported [date form](#dates). |
| `stores` | Store names to limit the search to. |
| `session_id` | The caller's own session id, if its harness exposes one. |
| `limit` | Default 15 (configurable), maximum 50. |

Sessions started outside the repo (in a parent directory, say) fail the repo filter even if they
edit files inside it. They're found by searching without `repo_path`.

### Dates

`since`, `until` and `pad` accept these forms. All are parsed in `search/dates.ts`.

| Form | Examples | Meaning |
|---|---|---|
| ISO date | `2026-11-20` | Local midnight. When used for `until`, it means the end of that day. |
| ISO date-time | `2026-11-20T09:30`, `2026-11-20T09:30:00Z`, `...+13:00` | Local time when there's no offset |
| Relative duration | `30m`, `48h`, `7d`, `2w` | That long before now. `pad` only accepts this form. |
| Keyword | `now`, `today`, `yesterday` | `today` and `yesterday` are local midnight, and end of day when used for `until` |

An input it can't parse is an error that lists the accepted forms. It's never silently ignored.

### Time window

- If `since` or `until` is given, it's used, with or without `change`.
- Otherwise, with `change`, the window runs from the first commit's author time minus `pad`
  (default 48 h) to now.
  - If the branch has no commits yet, the window is the last `pad`, with the note "no commits on
    this branch yet; window is the last 48 h".
- Otherwise, the window is the last `window_days`.

A session is in the window if `[started_at, updated_at]` overlaps it.

### Change signals

**Base.** The base branch comes from the first of these that's available:

1. the `change.base` argument
2. `default_base` in the config
3. `git symbolic-ref --short refs/remotes/origin/HEAD`
4. the first of `main` or `master` that exists

Each name is tried as given, then as `origin/<name>`. The result always reports the resolved base
and where it came from: `argument`, `config`, `origin_head` or `fallback`.

**Range.**

- Commits are `merge-base..HEAD`.
- Committed files come from `git diff --name-only <merge-base>..HEAD`.
- With `include_uncommitted`, working-tree and index changes are added as a separate list:
  `git diff --name-only <merge-base>` minus the committed set.
- With `include_untracked`, `git ls-files --others --exclude-standard` is added as well.

| Signal | Evidence string (example) | Notes |
|---|---|---|
| Files touched | `edited 4 of 11 changed files: a.py, b.md, ...` and `(2 uncommitted)` when it applies | The session's repo-relative `files_written`, intersected with the changed files. Includes subagents, excludes failed edits. |
| Commit made | `made 2 of 6 commits: 1a2b3c4d, ...` | `[branch hash]` lines in tool output that match a commit in range |
| Branch | `branch feature/x matches`, `branch y differs`, `branch unknown (store doesn't record it)` | Only Claude Code records the branch |
| Commit mentioned | `mentions 2 of 6 commits: ...` | Any other hex prefix of 7 or more characters that matches a commit in range |
| Activity | `active 2026-11-20 09:10–11:45 (3 commits in range)` | Always shown |

### Tiers

| Tier | Rule |
|---|---|
| **strong** | Made a commit in range, or touched a changed file (committed or uncommitted). |
| **possible** | Not strong, and either the branch matches or the session mentions a commit. |
| **time_only** | Only the time window overlaps. |

- Rows sort by tier. Within a tier, they sort by number of changed files touched, then commits
  during the session, then `updated_at`, all descending.
- There's no numeric score. A branch mismatch is reported but never demotes a row.
- Without `change`, `tier` is null. Rows then sort by text hits when there's a `query`, then by
  recency.

### Text matching

- Text and terms are normalized the same way (see the porting notes), and whitespace is collapsed.
- Terms match as substrings. A session matches when every term appears somewhere in its scoped
  text.
- `text_match` reports:
  - total hits
  - hits per field: `title`, `first_prompt` and `user_turns`, plus `assistant` and `tools` when
    `scope=all`. Thinking counts under `assistant`.
  - **one snippet** of about 120 characters around the first hit. It always comes from user text.
    If every hit is in agent text, there's no snippet.
- No regex, no relevance scoring, no embeddings. The calling agent is the semantic layer.

### "This session"

The server reads the client's name from the initialize handshake (`getClientVersion()`). A table
maps known client names to store formats. Filling in that table is a manual Phase 5 step.

A row gets `likely_current: true` when either of these holds:

- `session_id` was given and matches the row. Then only that row is flagged.
- No `session_id` was given, the row's format matches the client's, it was updated in the last
  10 minutes, and it's inside `repo_path` if one was given.

If several rows qualify, all are flagged and the prompt tells the agent to ask.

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
- **Truncation cuts from the bottom.** `omitted_by_tier` says how many rows were cut from each
  tier.
- **Everything returned is scrubbed**, including the built-in rules and config patterns. That
  covers titles, first prompts, snippets and outlines.
- **No other transcript content is returned.**

### Outline

`get_session_outline(ref, repo_path?)` returns:

- the title, store, time range, `cwd`, branch and models
- user-turn and subagent counts
- the numbered user prompts, each truncated to about 200 characters, with at most 50 and a note
  when some were cut
- `files_written`, repo-relative when `repo_path` is given
- the commit hashes the session made

It's scrubbed the same way as search results.

**Done when** search tests cover:

- a temp git repo with committed, uncommitted and untracked changes
- a branch with no commits
- all four sources of the base branch
- tiers and their ordering
- AND matching, phrases and accents
- query-as-filter together with `change`
- every date form, including the end-of-day rule for `until` and bad input
- snippets that never come from agent text, and that are scrubbed
- `likely_current`
- `path_map`
- a parse failure

There's also a counts-only real-data search run.

## Phase 5: MCP server

### Launch

```
ai-chat-export mcp [--config PATH]
```

- The transport is stdio only (`StdioServerTransport`).
- Logs go to stderr, never to stdout, which carries the protocol.
- There's no network listener.
- The config is read once at startup.
- The README gets setup snippets for Claude Code, Kiro IDE and Kiro CLI, all launching the same
  command and reading the same config file.

### Tools

The tools are registered with `McpServer.registerTool`, with zod input and output schemas.

| Tool | Purpose | Annotations | Safe to auto-approve? |
|---|---|---|---|
| `find_sessions` | [Search](#phase-4-search) | `readOnlyHint` | Yes |
| `get_session_outline` | [Outline](#outline) | `readOnlyHint` | Yes |
| `export_sessions` | Scrub, render, and write a preview bundle, then return the preview summary | none (writes only to a new local directory) | Yes |
| `deliver_bundle` | Check a preview bundle, then move it into the delivery target | `destructiveHint: false`, `idempotentHint: false` | **No.** This is the step where the user confirms the preview. |

`export_sessions(refs, out_dir?, label?, description?, change?, metadata?, options?)`:

| Argument | Meaning |
|---|---|
| `refs` | Required and explicit. The tool never picks sessions itself. |
| `out_dir` | Optional. Where the preview bundle goes. It defaults to a new temp directory. It's refused if it's inside `[export] dir`, so a preview can never land in the pickup location. |
| `change` | Same shape as in search, plus `repo_path`. Records the change context in the manifest and each session's overlap with the commit window. |
| `metadata` | A flat object of strings, copied into the manifest's `extensions` untouched. Use it to pass details a publisher needs, such as a review id, without changing the schema. |
| `options` | `include_thinking`, `include_subagents`, `truncate_tool_output` |

It returns:

- the bundle path, and a `file://` path for each session
- for each session: size, user turns, image count, and redactions per rule
- the manifest path and `bundle_digest`
- warnings

It doesn't open a browser or a folder.

`deliver_bundle(bundle_path)`:

- **Checks before moving anything:**
  - `bundle_path` must be a bundle that `export_sessions` produced: it has a manifest that passes
    schema validation.
  - `bundle_digest` must still match, so nothing changed after the preview.
  - `[export] dir` must be configured. If it isn't, the error says to set it.
- **Moves it into place atomically:**
  - It copies the bundle into a `.partial-<name>` folder inside `[export] dir`, then renames it
    into place.
  - It deletes the preview copy only after the rename succeeds.
  - A copy is used rather than a plain rename because the temp directory may be on a different
    filesystem.
- **It never overwrites anything.** If a bundle with the same name is already there, it fails.
- **It returns** the delivered path and the digest.

### Workflow prompt and instructions

- **The server's `instructions` field** sets the hard rules:
  - Never export sessions the user didn't pick.
  - Show `reasons` verbatim.
  - Repeat the chosen refs back before exporting.
  - Tell the user that images can't be scrubbed.
  - Never paste transcript content into chat beyond what the tools return.
- **The `export-chats` MCP prompt** carries the full workflow: find, present, pick, export,
  preview, then deliver only after the user explicitly says go.

### Human checkpoints

- **Choosing sessions.** The agent asks the user, and `export_sessions` only accepts explicit
  refs.
- **Elicitation.** Where the client supports it, MCP elicitation (`elicitInput`) can show the
  session checklist or the confirmation itself. It's an extra, never the only gate.
- **Reviewing before an export is picked up.** Exports always land in a preview location first.
  Only `deliver_bundle` puts a bundle where a publisher can see it.
  - `deliver_bundle` isn't read-only, so clients ask before running it. Users shouldn't
    auto-approve it.
  - Where the client supports elicitation, it also asks for confirmation itself.
  - Its digest check guarantees that what's delivered is exactly what was previewed.

### Manual investigation (maintainer)

These steps need a person at real harnesses and can't be automated. Record the results in
DESIGN.md.

- [ ] **Client names.** Temporarily log the client's name and version to stderr, and nothing
      else. Record what Claude Code, Kiro IDE and Kiro CLI report, and fill in the
      `likely_current` mapping table.
- [ ] **Own session id.** For each harness, find out whether the agent can learn its own
      session id, and how. That feeds the `session_id` parameter and the prompt text.
- [ ] **Capability matrix.** For each harness, check whether it:
  - shows MCP prompts to the user
  - honors the server's `instructions`
  - shows `structuredContent`, or only text
  - respects tool annotations for auto-approve
  - supports elicitation
- [ ] **Adjust to the results.** Decide how much the text table, the instructions and the tool
      descriptions have to carry on their own, and update them.
- [ ] **End-to-end check.** In each harness, run a search, pick sessions, and export to a
      preview.

**Done when** MCP tests pass and the manual checklist is complete. The tests use the SDK's
in-memory transport pair to list the tools, call each one against fixtures, and check
`structuredContent` against the output schemas.

## Export target and the bundle contract

Publishing is a separate, standalone process forever. This package's job ends when a complete
bundle is in the export directory.

### Where bundles go

There are two steps:

1. **Preview.** `export_sessions` writes to `out_dir` if one is given, otherwise to a new temp
   directory. Never inside `[export] dir`.
2. **Delivery.** `deliver_bundle` moves a previewed bundle into `[export] dir`, the pickup
   location a publisher reads from. Without that setting, bundles stay where they were
   previewed, which covers purely local use.

Each bundle has its own directory, named
`<yyyymmdd-HHMMSS>_<label-slug or "sessions">_<4 random hex>`. The name stays the same from
preview to delivery.

### Atomic writes

A bundle never appears half-written under its final name, either in the preview location or in
the pickup location:

- It's written into a dot-prefixed sibling, `.partial-<name>`, with `manifest.json` last.
- Then that directory is renamed into place. The rename is atomic because the two are siblings
  on the same filesystem.

A publisher should ignore dot-prefixed entries.

### The bundle

One HTML file per session, plus `manifest.json`. The manifest is described by
`schemas/manifest.v2.json` and versioned by `format_version`. Breaking changes bump the version
and get a decision-log entry.

| Field | Contents |
|---|---|
| `format_version` | `2` |
| `kind` | `"change"` or `"adhoc"` |
| `change` | For change bundles: `label?`, `repo`, `branch`, `base`, `merge_base`, `commits` |
| `adhoc` | For ad-hoc bundles: `label`, `description` |
| `created_at`, `generator` | Generator name and version |
| `created_by` | Optional, and never filled in automatically |
| `sessions[]` | One entry per session (below) |
| `extensions` | The `metadata` argument, copied untouched |
| `bundle_digest` | SHA-256 over every session file plus the manifest with `bundle_digest` removed |

Each `sessions[]` entry holds: `file`, `store`, `format`, `session_id`, `title`, `cwd`,
`git_branch`, `started_at`, `updated_at`, `exported_at`, `user_turns`, `models`, `overlap`,
`signals`, `redactions` and `images`.

### What's left to the publisher

- **Remote state.** Remote layout, remote manifests, append-only merging across exports, and
  deciding what to re-upload.
- **Verification.** It should check `bundle_digest` before publishing.
- **Safety flags.** A publisher that's an MCP tool should be marked `destructiveHint` and
  `openWorldHint`, so clients don't auto-approve it.

The Python port's append-only merge and remote-manifest logic move to the publisher. They aren't
ported.

## CLI

Every command prints JSON, and `--config PATH` is accepted everywhere.

```bash
ai-chat-export stores                                  # resolved stores, origins, status, config warnings
ai-chat-export find [--repo PATH] [--change [--base REF] [--pad 48h] [--untracked] [--no-uncommitted]] \
    [--query TEXT] [--scope user|all] [--since D] [--until D] [--store NAME ...] [--limit N]
ai-chat-export outline REF [--repo PATH]
ai-chat-export export REF [REF ...] [--out DIR] [--label TEXT] [--description TEXT] \
    [--change --repo PATH [--base REF]] [--meta KEY=VALUE ...] [--no-thinking] [--no-subagents] [--no-truncate]
ai-chat-export deliver BUNDLE_DIR                      # verify the digest, move into [export] dir
ai-chat-export smoke                                   # parse and render every session; counts only
ai-chat-export mcp
```

## Testing

- **Fixtures and goldens.** Vitest, with fixtures per format that are hand-written or scrubbed.
  Golden HTML is produced by the TypeScript renderer, with the time zone and locale pinned.
- **Self-containment checks** run on every rendered document. A failure reports booleans and tag
  names, never document text.
- **Scrubber tests:**
  - a positive and a negative case for each built-in rule
  - config patterns, including a rejected slow pattern
  - every block type walked
  - search and outline output scrubbed
- **Phase tests:**
  - Phase 2: checks against the Python engine.
  - Phase 3: config tests.
  - Phase 4: search tests against temp git repos.
  - Phase 5: MCP in-memory transport tests.
- **Export and delivery tests:**
  - a preview goes to `out_dir` or a temp directory
  - an `out_dir` inside `[export] dir` is refused
  - delivery checks the digest and refuses a tampered bundle
  - delivery fails clearly without `[export] dir`
  - delivery never overwrites an existing bundle
  - delivery works across filesystems by copying and then renaming
  - no partial directory is ever visible under its final name
  - the digest
  - `metadata` passed through to `extensions`
  - the manifest validated against its schema
- **Real data.** `CHAT_EXPORT_REAL_DATA=1` runs index, parse, render, search and export (to a
  temp directory) over every configured store. It prints counts and timings only.
- **No CI.** Everything runs locally.

## Phases at a glance

| Phase | Work | Open questions |
|---|---|---|
| 0 | Tag `macos-app-v0.1.0`, GitHub release, README pointer | none |
| 1 | Scaffold TypeScript, remove Swift, rewrite docs | none |
| 2 | Port the core with clean-room review and checks against the Python engine | none |
| 3 | Stores and config, including export target and scrub patterns | none |
| 4 | Search (`find`, `outline`) in core and CLI | none |
| 5 | MCP server, prompt, `deliver_bundle`, harness docs, manual investigation | none |

## Decisions so far

| # | Decision | Chosen |
|---|---|---|
| D0 | Swift app | Tag `macos-app-v0.1.0` with a GitHub release, then remove from `main` |
| D1 | Search tool shape | One `find_sessions` with combinable optional filters |
| D2 | Full-parse cost | Parse on every call, with no conversation cache |
| D3 | Text matching | `scope` is `user` (default) or `all`, and `all` includes thinking. AND terms plus phrases, insensitive to case and accents. One snippet, from user text. |
| D4 | Ranking | Tiers (strong, possible, time_only) with an ordered tiebreak, and no score |
| D5 | Change detection | Base from the argument, then config, then origin/HEAD, then fallback, and always reported. Uncommitted files on by default, untracked opt-in. A note when the branch has no commits. |
| D6 | This session | Client-name mapping plus recency, with an optional `session_id` |
| D7 | Handles and paging | Stateless refs, `limit`, counts omitted per tier, and `get_session_outline` |
| D8 | Human checkpoints | The agent confirms refs, export takes explicit refs, and elicitation is an extra |
| D9 | Stores | Optional TOML config on top of auto-discovery, in one shared file, fixed at launch. Unique store names in refs. `path_map` ships in Phase 3. |
| D10 | Publishing | Never part of this package. Bundles go atomically to an export directory, under a schema-versioned manifest contract. |
| D11 | Language | TypeScript, checked against the Python engine on behavior |
| D12 | Package and distribution | One npm package `ai-chat-export` with subpath exports, GitHub only, installed from release tags, built on install by `prepare` |
| D13 | Toolchain | Node 24 or later, npm, `tsc`, Vitest, ESLint with the core boundary, Prettier, no CI |
| D14 | Rendering | User-first view only. 2 MB image cap, no rescaling. `markdown-it`. Goldens regenerated, no byte parity with Python. |
| D15 | Query with change | The query filters and never boosts |
| D16 | Dates | ISO date, ISO date-time, relative durations, and `now`/`today`/`yesterday` |
| D17 | Large searches | Warn only, with the threshold set from a timing run |
| D18 | Config extras | TOML via `smol-toml`, `[export] dir`, and `[scrub] patterns` with a regex-speed check |
| D19 | Fixtures | Rewrite absolute paths in place |
| D20 | Sessions outside the repo | Keep the `cwd` and workspace filter, and find them by searching without `repo_path` |
| D21 | Preview and delivery | `export_sessions` always writes a preview outside the pickup location. `deliver_bundle` checks the digest and moves the bundle atomically into `[export] dir`. Clients ask before it runs. |
| D22 | Publisher boundary | Remote manifests and append-only merging belong to the publisher and aren't ported. Bundles are written atomically through `.partial-` siblings. `metadata` is copied through to `extensions`. |

## Open questions

None at the moment. New ones go here as they come up during the work.

## Resolved questions

| Q | Topic | Answer (2026-11-27) |
|---|---|---|
| Q1 | Publishing the code under MIT | Safe. All code is the author's own. |
| Q2 | Package and distribution | `ai-chat-export`, one package with subpath exports, GitHub only |
| Q3 | Toolchain | Node 24 or later, otherwise as recommended (npm, `tsc`, Vitest, ESLint, Prettier) |
| Q4 | Publishing integration | Always a separate process. This package only exports to a configurable location. |
| Q5 | Bundles and manifest in the core | Yes |
| Q6 | HTML views | User-first only, to start |
| Q7 | Images | 2 MB cap only |
| Q8 | Client names | Manual step in Phase 5 |
| Q9 | Client capabilities | Manual step in Phase 5 |
| Q10 | Query with change | Filter |
| Q11 | Thinking in `scope=all` | Yes |
| Q12 | Date formats | Accept all forms |
| Q13 | Export location and cache | Temp by default, plus an optional config target. The cache goes under XDG. |
| Q14 | Large-search guardrail | Warn only |
| Q15 | Config format and scrub rules | TOML, and user scrub patterns |
| Q16 | CI | None |
| Q17 | Golden parity | Not strict. Use the best-practice TypeScript Markdown parser (`markdown-it`). |
| Q18 | Fixture scrubbing | Rewrite paths in place |
| Q19 | Tag and release | `macos-app-v0.1.0` with a GitHub release |
| Q20 | `path_map` | Ship it in Phase 3 |
| Q21 | Sessions outside the repo | Keep the `cwd` filter |
| Q22 | Preview when the export directory is a pickup location | Preview first, then `deliver_bundle` |
