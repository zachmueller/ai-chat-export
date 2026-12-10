# Internals

How ai-chat-export is built, for contributors. The user-facing behavior is described in the other
pages under `docs/`: they're the reference for what the code does, so keep them in sync with it.
The on-disk session formats have their own page, [Transcript formats](transcript-formats.md).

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
  `process.exit`, `process.argv`, or `process.exitCode`. `eslint.config.js` enforces this, and
  `test/boundary.test.ts` proves the rule fires.
- **Front ends are thin.**
  - `src/cli.ts` exports `run(argv, io)`, which returns an exit code. Arguments are parsed with
    `util.parseArgs`.
  - `src/bin.ts` is the executable. It checks the Node version before loading anything else.
  - `src/mcp/` registers the tools. Every tool is one core call: `findSessions`,
    `sessionOutline`, `exportWithConfig`, `reviewSummary`, or `deliverReviewed`.
  - `src/review/` serves the review page over loopback HTTP.
- **One export path.** `exportWithConfig` in `src/core/actions.ts` is shared by the CLI and MCP.
  With a change, each session's signals are computed before scrubbing, because scrubbing can
  rewrite the paths they compare, and their file lists are then scrubbed into the manifest.
- **One normalized model.** Each source produces a `Conversation`. Scrubbing, rendering, and
  search only know that model, so adding a harness means adding a source and nothing else.
- **Formats vs. stores.** A *format* is an on-disk transcript format with a parser in code. A
  *store* is one directory read by one format's parser.
- **Runtime dependencies are deliberately few:** `markdown-it`, `@modelcontextprotocol/sdk` with
  `zod`, and `smol-toml`. The SDK brings about 85 transitive packages, mostly for HTTP transports
  that aren't used. That's accepted for the official SDK.
- **Git runs through `child_process.execFileSync` with argument arrays,** never through a shell,
  and file lists come from `git … -z`.

```
src/
├── core/                    no MCP SDK, no argument parsing, no process control
│   ├── index.ts             what ai-chat-export/core exports
│   ├── version.ts           VERSION, the one place it's set
│   ├── model.ts             normalized model and walk helpers
│   ├── describe.ts          one-line turn and block descriptions, for tests
│   ├── config.ts            stores and settings
│   ├── sources/             base.ts, common.ts, json.ts, registry.ts, claude-code.ts,
│   │                        claude-markup.ts, kiro-v3.ts, kiro-cli-v2.ts
│   ├── scrub.ts
│   ├── render/              html.ts, markdown.ts, styles.ts, check.ts, tool-summary.ts, review.ts
│   ├── search/              find.ts, git.ts, paths.ts, signals.ts, text.ts, dates.ts, outline.ts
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
e2e/                         Playwright browser tests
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
  | { kind: 'context'; title: string; detail?: string }      // IDE context, steering files
  | Ask                                          // the agent asked, the human answered
  | PlanDecision;                                // the human approved or rejected a plan

interface Ask { kind: 'ask'; id: string; questions: AskQuestion[];
                outcome: 'answered' | 'dismissed' | 'unanswered' }
interface AskQuestion { text: string;            // markdown
                        header?: string; multiSelect: boolean; options: AskOption[];
                        answer?: string;         // as the harness recorded it
                        other?: string;          // the part that matches no option: typed text
                        notes?: string }
interface AskOption { label: string; description?: string; preview?: string;
                      recommended?: boolean; chosen: boolean;
                      subOptionsLabel?: string;
                      subOptions?: { label: string; description?: string; chosen: boolean }[] }
interface PlanDecision { kind: 'plan'; id: string; plan: string;   // markdown, may be empty
                         outcome: 'approved' | 'rejected' | 'unanswered'; reason?: string }

type NoticeKind = 'apiError' | 'apiRetry' | 'interrupted' | 'taskEvent' | 'commandOutput'
                | 'approval';

interface ToolUse {
  kind: 'toolUse'; id: string; name: string;
  title?: string;                 // the harness's label for the call (Kiro); summary fallback
  input: JsonValue;
  result?: ToolResult;            // attached by the parser, so the renderer never pairs
  approval?: string;              // how a permission prompt was answered: accept, reject, no answer
  approvalReason?: string;        // what the human typed when denying it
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
- **`ask` and `plan` blocks sit in assistant turns**, where the agent asked, so they never count
  as prompts. Claude Code makes them in place of the `AskUserQuestion` and `ExitPlanMode` calls;
  Kiro v3 makes `ask` from its `user_input` interaction rows, which have no tool call. A shape a
  source doesn't recognize stays an ordinary tool call. `src/core/sources/ask.ts` matches an
  answer string back to the options. `decisionLine()` words one for the outline.
- **The source API is synchronous.** The CLI and the stdio MCP server handle one request at a
  time.
- **Sources list sessions directly, with no project level.** Search filters by path itself, and
  Kiro CLI v2 keeps every session in one flat folder.
- **Ids from transcripts pass `isSafeId`** before they become part of a file name (Claude Code
  agent ids, Kiro subagent ids), so a crafted id such as `../x` can't open a file outside the
  session folder.

## Session indexing

A full parse of every session is too slow for listing, so each source builds `SessionSummary`
cheaply. Search does full parses only for the sessions that pass its filters, and parsed
conversations aren't cached.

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
- **Format version.** Bump `formatVersion` whenever indexing logic changes.
- **Cleanup and saving.** Each store prunes only its own deleted sessions. Saving re-reads the
  file and writes back only the stores that changed, so two stores in one process don't
  overwrite each other. A corrupt file, or an entry with the wrong shape, counts as a miss.
- **Only Claude Code uses the cache.** The Kiro stores read their own index files, which are
  already cheap.

**Performance** on about 180 real sessions: parsing and rendering all of them takes about 2 s,
and the largest (about 20 MB) exports in 0.06 s. A plain search takes 1.1 s, a `scope=all` text
search 1.4 s, and a change search on one repo 0.3 s.

## Search internals

`src/core/search/`: `find.ts` is the entry point, built on `git.ts`, `paths.ts`, `signals.ts`,
`text.ts`, `dates.ts`, and `outline.ts`. The behavior is in [How search works](search.md).

```
stores ─▶ SessionSummary index (cheap) ─▶ filter: store, repo, time window
       ─▶ full parse of each survivor ─▶ change signals and/or text match
       ─▶ tier and sort ─▶ compact rows (scrubbed) ─▶ caller
```

- **Text normalization.** Text and terms are normalized the same way: `normalize('NFKD')`,
  combining marks removed, `toLocaleLowerCase('und')`, `ß` as `ss`, and whitespace collapsed.
  These are whole-string native operations, so matching stays fast on megabytes of tool output.
  Folding character by character was about 45 times slower. JavaScript has no `casefold`, so
  tests cover `ß`, `İ`, ligatures, and accented Latin.
- **Snippets** are cut from the original text. The position comes from folding one code point at
  a time with a position map, but only for the one piece of user text the snippet is taken from.
- **"Commit made"** matches `[branch hash]` lines in tool output against commits in range.
  **"Commit mentioned"** is any other hex prefix of 7+ characters that matches one.
- **Client names** for `likely_current` come from the MCP initialize handshake
  (`getClientVersion()`), mapped to formats in `src/mcp/clients.ts`. Kiro's name follows its
  engine, as its format does: `kiro` on v3, `Q DEV CLI` on v2. Add a harness there once its
  name is known (`CHAT_EXPORT_LOG_CLIENT=1` logs it).

## Rendering

`src/core/render/html.ts` turns a `Conversation` into one HTML string, laid out as described in
[What an export looks like](usage.md#what-an-export-looks-like). The safety rules are in
[Privacy and security](privacy.md#exported-html).

- **Markdown** is parsed with `markdown-it` (`markdown.ts`): the `commonmark` preset plus tables
  and strikethrough, `html: false`, no linkify, a `validateLink` allowing only `http`, `https`,
  and `mailto`, and an `image` render rule that emits `[image: alt]` text. Raw HTML becomes
  visible escaped text. Code-fence languages are filtered to safe characters.
- **Escaping.** Every piece of transcript text is HTML-escaped (`& < > " '`).
- **`check.ts`** verifies every rendered document: no `<script>` or `<link>`, no `url(` or
  `@import` in the CSS, only `data:image/` sources, the CSP, and balanced tags. Because all text
  is escaped, an unbalanced tag would mean an escape was missed. Its failures report booleans and
  tag names, never document text.
- **The look** is ported from Notor's HTML exporter: its color variables, message blocks and role
  labels, `<details>` styling, and status badges. Light and dark mode follow
  `prefers-color-scheme`. The CSS lives in `styles.ts`.
- **Tool summaries** (`tool-summary.ts`) give each call's one-line summary: the command, the file
  path, the pattern, the agent type and description, or the harness's title for unknown tools.
- **Agent loops.** A loop is everything between two user turns. Its last assistant text block is
  shown expanded, and everything before it goes in one `<details>`. A notice in the middle of a
  loop splits it, and only the first part's summary carries the duration. Durations under 30 s
  aren't shown. A user turn holding only orphaned tool results counts as agent work.
- **Human decisions.** An `ask` or `plan` block splits the loop like a notice and renders as an
  always-visible card (`section.decision`) with every option listed, the chosen ones marked by a
  filled radio button or checkbox and a "chosen" tag, not by colour alone. A call whose
  `approval` is `reject`, `always-reject` or `always-accept` stays in agent work, with a one-line
  `decision-row` after it. Top-level cards get `decision-<k>` ids, which the outline links to;
  they are not part of the bundle contract. Inside a subagent the same cards render, without ids.
- **Prompt numbers** come from `numberedPrompts` in `model.ts`, the one numbering behind the
  `prompt-<n>` ids, the in-page outline, `get_session_outline`, and the manifest's `outline`
  (`promptOutline`). The ids are part of the [bundle contract](bundles.md#prompt-anchors).
- **The review page** (`review.ts`) is plain HTML. Each checkbox and the Done button is a small
  form that POSTs back and redirects to the page.

## Review server

`src/review/server.ts` is a front end like the CLI and MCP. The MCP server starts it on the
first `export_sessions` or `get_review` call, on `[review] port` or else a free port, and closes
it when the MCP connection closes. If the configured port is taken it falls back to a free one
(`fallback`), and `ReviewServer.requestedPort` lets each tool result say so. `ai-chat-export review` runs one in the foreground. The guards are listed in
[Privacy and security](privacy.md#the-review-page).

- It serves only bundles registered by its own process, by name, under `/b/<bundle name>/`, and
  only files their manifest lists, each with the export CSP as a header too.
- The `Referrer-Policy` is `same-origin`, not `no-referrer`. Under `no-referrer`, browsers send
  `Origin: null` on the page's own form POSTs, so the Origin check would refuse every toggle.
- Review state lives in `src/core/review.ts`. See [Review state](bundles.md#review-state).

## MCP server

`src/mcp/server.ts` (`createServer`), `stdio.ts`, `clients.ts`, and `text.ts`. The tools are
registered with `McpServer.registerTool`, with zod input and output schemas. The reference is
[MCP reference](mcp.md).

- **Never write to stdout** from server code: it carries the protocol. Logs go to stderr. A test
  drives the built binary over real stdio, so stray output fails it.
- **The server stops when stdin ends,** as well as when the client closes the connection. The SDK
  transport doesn't treat end-of-stdin as a close by itself.
- **The config** is read once at startup. Its warnings go to stderr as well as into every result.
- **The server's `instructions`**, the `export-chats` prompt, and the tool descriptions all
  carry the workflow's hard rules. Change them together. Kiro CLI's v2 engine drops the
  instructions, so the descriptions have to stand alone.
- **Every result's text is complete by itself.** Kiro's v3 engine shows the model the text and
  never `structuredContent`, so anything the agent must act on (refs, reasons, the review link,
  the bundle path, what was kept and dropped) goes into the text too.
- **Kiro's v3 engine probes first.** Before connecting, it starts the server once more and sends
  a `server/discover` request without initializing. The SDK answers "Method not found", and Kiro
  carries on.

## Packaging

- One npm package, `ai-chat-export`, ESM only, `"private": true` to guard against a registry
  publish. Subpath exports: `ai-chat-export` (re-exports the core), `ai-chat-export/core`, and
  `ai-chat-export/manifest-schema` (`schemas/manifest.v2.json`). The bin is `dist/bin.js`.
- **Node 24 or later.** `engines` says `>=24`, and `.node-version` pins 24. A build is needed even
  on Node 24, because Node's type stripping refuses files under `node_modules`.
- **`dist/` isn't committed.** `prepare` builds it for clones and non-global git installs.
- **Install is clone and build.** `npm install` in a checkout builds `dist/`, and
  `npm install -g .` links the command to it. There are no release packages to produce.
  `npm install -g github:…` doesn't work: npm prepares global git dependencies without dev
  dependencies, so `tsc` is missing.
- **The version** is set only in `src/core/version.ts`. A test checks `package.json` against it.
- **The manifest schema** is defined once, in zod, in `src/core/manifest.ts`, and
  `schemas/manifest.v2.json` is generated from it. A test fails if the committed file is stale;
  regenerate it with `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test`. A breaking change bumps
  `format_version`. An optional field can be added within a version, and the schema file is
  then regenerated in place (see [Versions](bundles.md#the-manifest)). Any change to its shape
  also bumps `VERSION` and sets `MANIFEST_REVISED_IN` in `src/core/manifest.ts` to it; a test in
  `test/deliver.test.ts` pins the schema's hash, and its pin is updated by hand.
- **Dependency advisories.** Run `npm run audit` (the whole tree, dev dependencies included,
  since a clone's `npm install` reports those too) before tagging a version. When a fixed
  version fits a dependency's range but the lock doesn't pick it up, bump the lock with
  `npm audit fix` and add a floor under `overrides` in `package.json`, so a regenerated lock
  can't fall back. The audit needs the network, so it isn't part of `lint` or `test`.

## Testing

Everything runs locally, with Vitest. There's no CI.

- **Fixtures** live under `test/fixtures/<format>/`, one behavior per file where possible. They
  are **hand-written or scrubbed**. Never copy real transcripts into the repo. The Kiro fixtures
  are listed in [Transcript formats](transcript-formats.md#fixtures-from-real-sessions).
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
  - the human's decisions (`ask.jsonl`): answers to `AskUserQuestion`, plan approvals and
    rejections, and denials, against automatic refusals and a call stopped mid-run
- **Golden HTML** in `test/expected/` is reviewed by hand, with the time zone pinned to UTC.
  Regenerate it with `CHAT_EXPORT_UPDATE_GOLDEN=1 npm test` after an intended change, and review
  the diff.
- **Escaping tests:** inline `<script>`, an HTML block, `javascript:` links, and raw HTML in table
  cells. `check.ts` runs on every rendered document.
- **Scrubber tests:** a positive and a negative case per rule, config patterns (including a
  rejected slow one), every block type walked, and search and outline output scrubbed.
- **Isolation.** `test/support/setup.ts` points `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` at a
  throwaway directory for every test, so no test reads the real config or writes the real cache.
  `CHAT_EXPORT_HOME` fakes `$HOME` for every default path.
- **Real data.** `CHAT_EXPORT_REAL_DATA=1 npm test` indexes, parses, renders, searches, and exports
  (to a temp directory) every configured store.
  - It prints counts and timings only, never titles, prompts, or HTML. That includes assertion
    failure messages, which print the values they compare.
  - Among the counts are "user text starting with a tag", unknown record and payload types, and
    `AskUserQuestion` or `ExitPlanMode` calls left as ordinary calls. These are canaries for
    format drift.
- **Browser tests** (`e2e/`, Playwright) run with `npm run test:e2e`, in Chromium, Firefox, and
  WebKit, because the review server's guards depend on what each engine sends in `Origin` and
  `Sec-Fetch-Site`. The global setup rebuilds `dist/`, and each test starts `dist/bin.js mcp` on
  stdio the way a harness does, against copies of the fixture stores under throwaway XDG
  directories. They cover:
  - the review page: toggles, Done, the empty state, persistence, the index, and JavaScript off
  - the whole loop: find, export, review in the browser, `get_review`, and `deliver_bundle`
    (only the kept files, byte for byte), then the page answers 410
  - the CLI: `export`, `review` across two processes, and `deliver`
  - attacks from a page on another port: form posts with and without `Origin: null`, a no-cors
    `fetch`, framing, and DNS rebinding (Chromium only, which can remap a hostname)
  - a hand-written hostile session: markup in its title, prompt, reply, tool call, and a
    question with a typed answer stays inert text, and nothing loads
  - the exported files opened from `file://`: no requests, readable without JavaScript, outline
    links, and the dark color scheme

  Get the browsers with `npx playwright install chromium firefox webkit`.

## Design decisions

The choices that shape the code, and why. Record a new row when a decision changes, and remove
the row it replaces.

### Scope

| Decision | Why |
|---|---|
| An MCP server, not an app per harness | Work spans several harnesses, and MCP is the front end they all share. One engine means fixing each format change once. |
| TypeScript on Node 24 | The official MCP SDK is TypeScript, and Node is common where MCP servers run. |
| One core with thin front ends (CLI, MCP, review page), enforced by lint | The front ends behave the same, and the core stays testable and free of process and network concerns. |
| Publishing is never part of this package. Remote manifests and merging belong to the publisher, and `metadata` passes through to `extensions`. | Keeps the package local-only, and lets publishers carry their own fields. |
| GitHub-only distribution, installed by cloning and building. No release packages. | The users are developers who can build it. One install path, no registry account, and no release step per version. |
| Register per project only, with per-project config and no fallback to the user-level file | Keeps machine-specific paths out of repos, and one project's settings out of another. |
| Whole sessions, never turn ranges | Nothing is hidden from the reader, and there's no curation step. The manifest records the overlap with the change instead. |

### Parsing

| Decision | Why |
|---|---|
| One source per on-disk format (`claude-code`, `kiro-v3`, `kiro-cli-v2`), not per app | Kiro IDE and the CLI's v3 engine write the same format, and nothing reliably tells them apart. The CLI's v2 engine writes a different one. |
| Tolerate format drift: ignore the unknown, skip the malformed | The formats are private and change between versions. |
| Render only the branch the conversation ended on | Matches how the conversation ended. |
| Pair tool results by id across the whole file, and collect a message's blocks by `message.id` across the whole file | Parallel tool calls branch the tree, and a single walk from the leaf dropped 1,742 results and 160 blocks on real data. |
| The tool result lives inside `ToolUse`, and `completions` is a list | The renderer gets pairs ready-made. One call can get several notifications. |
| Fold `<task-notification>` results into the launching call by `tool-use-id` | Most agents run async, so the real answer only arrives in the notification. |
| Never attach a subagent inside itself or an ancestor | A forked agent's transcript contains its own launching call. |
| Queued messages become user turns where they were delivered | Real prompts existed only there and were missing from exports. |
| Restore saved tool output from `tool-results/`, trusting only the file name | The file is part of the session, and a 2 KB preview told the reader little. |
| `<persisted-output>` and IDE tags count only at the start of the text | The harness always puts them first. Matching anywhere misread Reads of files that mention the tags. |
| IDE context is a context note, not prompt text, and never the first prompt | A selection can be what a prompt refers to, but the user didn't type it. |
| `custom-title` beats `ai-title`, and a slash command is the fallback first prompt | A title the user set reflects their intent, and some sessions contain only slash commands. |
| Kiro v3 subagents become a synthesized `invoke_sub_agent` call, joined by `subSessionId` | The parent log has no tool call for them, and the subagent log has no user turn. |
| A cancelled Kiro turn renders as partial work plus a neutral "Interrupted" notice | Kiro doesn't record whether the user pressed stop or sent a new message. |
| A non-zero Kiro CLI v2 shell exit is an error, though the record says `success` | It matches Kiro v3 and Claude Code. |
| Failed or denied edits don't count in `filesWritten` | They didn't change the file, so they aren't evidence of touching it. |
| Questions to the human and plan decisions are their own block kinds (`ask`, `plan`), not fields on `ToolUse` | Kiro writes no tool call for a question, and a new kind makes every exhaustive switch (render, scrub, search) handle it before it compiles. |
| Claude Code answers come from `toolUseResult.answers`, never from the `tool_result` string | The string embeds typed text unescaped and appends previews, so it can't be parsed back. |
| A refusal counts as the human's only on `user-rejected` or a `user_reject` permission decision, with the boilerplate as a fallback for records that have neither | Auto mode and permission rules refuse calls too, and showing those as the human's choice would misstate who decided. |
| Kiro's synthetic "continue" user row is a notice, not a prompt | Nobody typed it. Counting it gave the human a prompt they never sent, and shifted the numbers of the prompts after it. |
| The older Kiro `globalStorage` layout isn't read | Current Kiro doesn't write it. |
| Base64 decoding and path normalization follow CPython's rules | The parsers were verified against a Python implementation on real data, and matching its edge cases keeps redaction counts, placeholders, and paths stable. |
| A synchronous source API, with each file read into one buffer | One request at a time, and the title search touches the whole file anyway. |
| Index with head, token, and tail scans, with no fixed byte budget | Real first prompts sit as deep as 1.1 MB, and a `custom-title` anywhere must win. |
| Cache summaries under `$XDG_CACHE_HOME`, and never cache parsed conversations | One rule for macOS and Linux. A few seconds per search is fine, and there's no cache to invalidate. |

### Search

| Decision | Why |
|---|---|
| Search every store, whichever harness asks | One change's work can span harnesses. |
| Rank with reasons, and the human decides | Exact automatic matching is hard and not needed. A human check is cheap. |
| Tiers with an ordered tiebreak, and no numeric score | Weights tied often and ignored magnitude. Tiers read naturally and make truncation explainable. |
| "Commit made" and "commit mentioned" are separate signals | `git commit` output is authorship evidence. A bare mention isn't. |
| One `find_sessions` with optional filters that combine | "This change, the parser part" works with one code path. |
| The query filters and never boosts; one snippet, from user text | Predictable and deterministic. The agent supplies semantic matching. |
| Normalize whole strings with native operations | Folding character by character made a `scope=all` search take over a minute. |
| Base from the argument, then config, then `origin/HEAD`, then a fallback, always reported. Uncommitted files on by default, untracked opt-in. | Agents edit long before anything is committed, and a wrong base must be visible. |
| A bad `change.base` is an error, a bad config `default_base` a warning | The caller asked for that base. A config default applies to every repo and may not exist in some. |
| A `repo_path` outside git matches as given, with a warning | Non-git folders are still useful filters. |
| Keep the repo filter on recorded paths, even though it misses sessions started outside the repo | Cheap, and those sessions are found by searching without `repo_path`. |
| "This session" from the client name plus recency, with an optional `session_id` | Only Kiro's v3 engine tells the agent its own id. Flag ambiguity instead of guessing. |
| The server never takes a session id from its own environment | Claude Code (`CLAUDE_CODE_SESSION_ID`) and Kiro CLI's v2 engine (`KIRO_SESSION_ID`) set one, but only when the server process starts. It would name the wrong session if the harness began a new conversation without restarting the server. |
| Stateless refs, `limit` with counts omitted per tier, plus `get_session_outline` | Ranks shift between queries. Short lists need narrower filters, not pages. |
| Unparseable dates are errors | Silently ignoring a filter misleads. |
| Large searches warn and never refuse | The user can always narrow. |
| `path_map` applies to matching only | It exists so sessions from another machine match a local repo. Rewriting what the HTML shows would misstate where the work happened. |

### Configuration and scrubbing

| Decision | Why |
|---|---|
| Optional TOML on top of auto-discovery, one file per project, fixed at launch | No setup for the common case, every harness in a project reads the same file, and agents can't redirect the server. |
| Config problems are warnings, never failures | A typo shouldn't take the tools away. |
| `[scrub] patterns`, checked at load time: compile, no empty matches, and a `node:vm` deadline | Organization-specific formats stay out of this repo. A JavaScript regex can't be interrupted once it runs, so a catastrophic pattern must be caught before it meets real transcripts. |
| The scrubber also covers `cwd`, workspace paths, the branch, and `filesWritten` | They appear in the header, the "edited N files" lines, and the manifest. |
| Scrubbing targets credentials, not confidentiality | Deciding what an audience may see is the human's job, on the review page. |

### Rendering

| Decision | Why |
|---|---|
| The user-first view only | It shows a reviewer first what the human directed, and one renderer means one set of goldens. |
| No LLM step | The output stays deterministic and testable. |
| `markdown-it`, with raw HTML shown as escaped text | Mature, CommonMark-compliant, and safe by default. `marked` no longer sanitizes, and `remark` would mean a second renderer. |
| A CSP `<meta>` in every export | A second guard: even a missed escape can't load anything or run a script. |
| Markdown images become text and never load | Loading them would be an external request. |
| No image rescaling, a 2 MB cap per image, and a placeholder for unsupported types | Avoids a native imaging dependency, and SVG can carry script. |
| The human's decisions inside a loop (answers, plan decisions, denials, "always" permission choices) show outside the collapsed agent work, and answers and plan decisions are listed in the in-page outline under their prompt | They are input the human gave, as much as a prompt is, and a reader skimming the prompts would otherwise miss them. A one-off "Allow" stays a badge: it is the default and would crowd the page. |
| Answers are listed in the HTML's outline only, not in the manifest's `outline` | The manifest's shape stays the same, so publishers need nothing new. |
| One prompt numbering (`numberedPrompts`) for the HTML's `prompt-<n>` ids, `get_session_outline`, and the manifest, with every human turn numbered, a text-less one included | A publisher's link to prompt 12 must open the prompt the outline calls 12. The HTML already numbered every human turn, so keeping that left the ids of every existing export unchanged. |

### Export, review, and delivery

| Decision | Why |
|---|---|
| Export writes a preview; only delivery reaches the pickup folder, after checking the digest, atomically | Nothing reaches a publisher unpreviewed. |
| The delivery folder defaults to `~/.ai-chat-export/delivered`, one flat folder for every project, created `0700` | A skipped setup step or an unset key no longer makes delivery fail at the last step, and the config is read only at start, so fixing it mid-session didn't help. One folder keeps the publisher's contract to a single place to watch, and bundle names are already unique. The folder holds transcripts, so it's private. |
| `out_dir` is a parent. Each session entry carries its file's `sha256`, and `bundle_digest` hashes the canonical manifest. | Several previews can share a parent, and a publisher in any language can verify a bundle with a standard hash and sorted-key JSON. |
| The manifest schema is defined once, in zod, and the JSON Schema generated from it | Delivery and publishers check the same contract. |
| Optional manifest fields are added within a format version, and the schema file for a version is always its latest | New consumers still read old bundles, and an optional field doesn't make every consumer handle two versions. A consumer with a strict older copy of the schema must refresh it. |
| Every change to the manifest's shape bumps the package version and `MANIFEST_REVISED_IN`, and a test pins the schema's hash to it | A publisher can tell from `generator.version` which fields a bundle can have, and whether its own schema copy is behind. The pin makes a silent schema change fail the tests. |
| Each session entry carries its file's `size_bytes`, and delivery returns every delivered file with its size | A publisher can check size limits and plan an upload from the manifest or the delivery result, without listing the folder. The sizes are covered by the digest. |
| The manifest carries each session's scrubbed prompt outline (200 prompts, `omitted` for the rest), with no setting to turn it off | A publisher can list and search bundles without reading the HTML, whose markup isn't a contract. The prompts are already in the HTML in full, and the manifest goes wherever the HTML goes. |
| The user picks on a review page, from a permissive preview where every session starts checked | Sessions are hard to tell apart from a table in chat. The export is the agent's shortlist, and unchecking is cheap. |
| A loopback HTTP server in its own front end, inside the MCP process | A browser is the natural viewer, and only a server can take the user's choices back. The core stays free of networking. |
| Review state in a dot-prefixed sidecar beside the bundle | The bundle and its digest stay exactly as previewed, and publishers already ignore dot-prefixed entries. |
| Delivery verifies the whole preview, then writes only the kept files under a fresh digest | Every delivered byte is still what was previewed, and the result is a plain format 2 bundle. |
| Done on the review page is the only delivery confirmation, enforced in the core for every front end. No form in the harness, and no reliance on the harness's tool approval. | Done is in a page the server controls, and it's tied to the digest. Kiro IDE ran every tool without asking, and Kiro CLI's v2 engine can't show a form, so neither could be the gate. The form also misled: in Kiro IDE, submitting it with its checkbox unticked counted as a refusal, and Claude Code's VS Code extension returned it unconfirmed too. |
| Loopback bind, Host check, and Origin check, with no URL token | These stop other machines, DNS rebinding, and cross-site posts. A token would only add protection from other accounts on the same machine. |
| An optional fixed review port (`[review] port`), falling back to a free port with a warning when it's taken. No setting for other bind addresses or host names. | Over plain SSH a port must be known in advance to be forwarded. Two sessions in one project share a config, so failing on a taken port would take the review page away. The Host check stays tied to the bound port, so the forward must keep the number. |

### MCP server

| Decision | Why |
|---|---|
| `bin.ts` checks the Node version before loading anything | Harnesses launch servers with their own `PATH`, and an older `node` would fail obscurely. |
| Tool errors carry a code prefix (`invalid_request:`, …) | The agent can tell a bad request from a missing session without parsing prose. |

### Testing

| Decision | Why |
|---|---|
| Fixtures get their absolute paths and private names rewritten in place | They keep their coverage and lose private data. |
| Tests run with throwaway `XDG_CONFIG_HOME` and `XDG_CACHE_HOME` | No test may read the real config or write the real cache. |
| Browser tests in all three engines, against the built binary | Node-built requests set `Origin` by hand, so unit tests can't see what a browser sends. That gap once hid a bug that broke every toggle. |
