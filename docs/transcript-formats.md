# Transcript formats

Notes on the on-disk session formats ai-chat-export reads, and the rules its parsers follow. This
page is for contributors: read it before changing a source in `src/core/sources/`.

Every format here is **private and undocumented**, and changes between harness versions. The
rules apply to all of them:
- Ignore unknown records and fields.
- Skip malformed lines, and count them.
- Degrade instead of failing.

When a new shape turns up, update this page and add a fixture.

## Claude Code (observed November 2026)

### Layout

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

**`compact_boundary` records** carry `logicalParentUuid` (confirmed) and `compactMetadata`
(`trigger`, `preTokens`, `postTokens`, `durationMs`, …). In one observed case the
`logicalParentUuid` didn't resolve within the same file, so the walk must end cleanly there.

### Harness-injected user messages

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

### Record details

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
    and `status`. For `AskUserQuestion` and `ExitPlanMode`, see rule 10. On a refused call it is
    a string (`"User rejected tool use"`, or `"Error: "` and the result text).
  - `permissionDecision`, on the result of a call that went through a permission prompt:
    `{decision, source, grantScope?, reasonCode}`. `decision: "accept"` with `source:
    "user_temporary"` is the human allowing it once; `decision: "reject"` with `source:
    "user_reject"` is the human refusing it. `source: "config"` and `"user_permanent"` (a saved
    rule) mean no one was asked.
  - `toolDenialKind` on a refused call: `user-rejected` (the human), or `automode-blocked`,
    `automode-unavailable`, `permission-rule` (automatic, unless `permissionDecision` says the
    human rejected it). `toolDenialBeforeRun: true` when it was refused before running.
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

### Parsing rules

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
10. **Human decisions** (`claude-decisions.ts`; observed in 2.1.317 to 2.1.336, CLI and VS Code).
    - **`AskUserQuestion`** becomes an `ask` block in place of the tool call.
      - Input: `{questions: [{question, header, multiSelect, options: [{label, description,
        preview?}]}]}`, with 1 to 4 questions of 2 to 4 options.
      - Answers come from the result record's `toolUseResult: {questions, answers,
        annotations?}`. `answers` maps the full question text to a string.
      - A multi-select answer is the chosen labels joined by `, `. Text the human typed instead of
        picking is the value itself, with no marker: it is whatever matches no label. Labels and
        typed text are also joined by `, `, on single-select questions too. Matching takes runs
        of `, `-separated pieces, longest label first, so a label containing `, ` stays whole.
      - `annotations[<question text>]` can carry `preview` (the chosen option's preview) and
        `notes` (declared by the tool; not observed).
      - **Never parse the `tool_result` string for answers.** It is `Your questions have been
        answered: "<q>"="<a>", ... You can now continue with these answers in mind.`, or `The
        user answered: ...` when an answer has typed text, with the text embedded unescaped and
        previews appended.
      - Refused (the human dismissed the picker) gives `dismissed`; no result gives
        `unanswered`.
    - **`ExitPlanMode`** becomes a `plan` block. Input `{plan, planFilePath}` (once `{}`).
      - Approved: `toolUseResult: {plan, filePath, isAgent}`. Its `plan` is what the human
        approved, edits included, so it wins over the input's.
      - Rejected: a refused call. A typed reason is the tail of the result text after `The user
        provided the following reason for the rejection:` (two spaces follow).
    - **A refused call** is the human's when `toolDenialKind` is `user-rejected`, or
      `permissionDecision` is `{decision: "reject", source: "user_reject"}`, or, on a record with
      neither field, when the result text starts `The user doesn't want to proceed with this tool
      use.` It sets `ToolUse.approval` to `reject`, and the typed reason, if any, to
      `approvalReason`.
    - A result whose text includes `this call was stopped while running` was interrupted, not
      refused, so it is left alone.
    - The `[Request interrupted by user for tool use]` marker that follows a refusal shown this
      way is dropped. A plain `[Request interrupted by user]` stays.
    - Any other shape (no `questions` array, no `answers` map, an error that isn't a refusal)
      stays an ordinary tool call.

## Kiro (observed November and December 2026)

Observed with Kiro IDE (up to 1.6.42) and `kiro-cli` 3.6.2 to 3.8.2, in a scratch repo. Kiro has
two on-disk formats, split by **agent engine, not by app**:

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

### Kiro v3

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
| `user` | Keep. `content` (string), `documents`, `images`. A user turn. `images` is a list of `{data, mimeType}` with base64 `data` (a pasted 450 KB PNG was 600 KB of base64). `_meta.kiro.userMessageTag` matches the next `turn_start`. **A row with `_meta.kiro.syntheticUserMessageReason`** (`fallback-continuation`, content "The previous response was interrupted. Continue from the recorded response; do not repeat completed work.") is Kiro resuming an interrupted response, not the human: it becomes an `interrupted` notice and gets no prompt number. |
| `assistant` | Keep. `operationType: "Say"` is visible text. `operationType: "Reasoning"` has placeholder content (`"..."`) plus a signature, so it becomes an empty thinking block. Several `Say` records in one turn are one assistant message. |
| `tool_call` | Keep. `toolCallId`, `toolName`, `args` (an object), `title` ("Run Command", "Replace in File"), `status` (`pending` when written). MCP tools are wrapped: see [MCP tools](#mcp-tools-in-kiro-v3). |
| `tool_result` | Keep. `toolCallId`, `content` (string), `success`, `status` (`completed`, `approved`, `failed`, `denied`), `kind` (`execute`, `read`, `edit`), and `filePath` on `edit` results. Pair it with its call by `toolCallId`. A shell command with a non-zero exit is `status: failed`, `success: false`, and renders as an error. |
| `pending_interaction`, `interaction_resolved` | **Questions** (`interactionType: "user_input"`) become `ask` blocks: see the parsing rules. Everything else is a tool approval, kept as a badge on the tool call. Their `toolCallId` is sometimes prefixed (`run_command_<id>`), so match on `modelToolUseId` when present and strip the prefix otherwise. `selectedOption` (`accept`, `always-accept`, `reject`, `always-reject`) shows the answer; `reject` and the two `always-` answers also show as a line after the call. A call asked about again carries `consentRound` 2 or 3 under the same ids; the last answer wins. **Approvals for a subagent's tool calls are written here in the parent log, not in the subagent's file**, so matching runs across both. A `toolCallId` of `turn_approval_<...>` with `question: "Review changes"` and options `accept` / `reject` is an approval of the turn's file edits as a whole, tied to no single call. It renders as an `approval` notice in the loop ("Changes accepted"). |
| `sub_agent_start`, `sub_agent_complete` | Keep. A subagent (see the parsing rules). `start` has `subSessionId`, `subAgentName` (e.g. `general-task-execution`), `prompt`, `explanation`, `toolName` (`invoke_sub_agent`) and `toolArgs` (an object, or a JSON string). `complete` has `subSessionId`, `response`, `status` (`success` or `error`) and `errorMessage`. |
| `turn_start`, `turn_end` | Turn boundaries (`turnId`, `executionId`, `stopReason`: `end_turn` or `cancelled`). Used to group a loop. Not rendered, except that `cancelled` becomes an `interrupted` notice. |
| `session_start` | Drop. It holds the system prompt (`content`) and `agentType`. It was present in CLI v3 sessions and missing from the interactive IDE one, so nothing may depend on it. |
| `agent_note` | Drop. Injected `<session_context>`. |
| `steering_inclusion` | Render as a small `context` note ("Steering: product.md, ..."). It lists the steering files included in the turn. |
| `session_metadata`, `usage_summary`, `session_event` | Drop. |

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
- **Questions to the human** (Kiro IDE 1.6.42, spec mode).
  - Vibe mode and `kiro-cli` have no question tool: the agent asks in plain text and the answer
    is an ordinary prompt. In spec mode the agent has `user_input`.
  - A question is a `pending_interaction` with `interactionType: "user_input"`,
    `_meta.kiro.askKind: "question"`, `toolCallId`, `question` (Markdown), and `options`:
    `[{title, description?, recommended?, subOptionsLabel?, subOptions?: [{title,
    description?}]}]`. Kiro's schema also allows plain strings. One question per row.
  - There is **no `tool_call` or `tool_result` row** for it, and no `responseMessageId`, so the
    `ask` block goes in the current assistant turn.
  - The answer is an `interaction_resolved` with the same `toolCallId`, `outcome: "answered"`,
    and `selectedOption`: an option `title`, or `Title [Sub, Sub]` with the chosen
    sub-options. Anything that matches no title is taken as typed text. Any other `outcome` is
    a dismissal; no `interaction_resolved` leaves it unanswered.
  - The IDE offered no text box and no skip, so typed and skipped answers are not observed.
    Kiro's code says a skip answers "User is ready to move on to the next phase", and declares
    `askKind: "requirements_question"` and `interaction_resolved.rejectionReason`; none was seen.
  - Spec mode asked for no approval of the spec documents: it wrote them once the questions were
    answered.
- **A denied call** (`selectedOption: "reject"`) has a `tool_result` with `status: "denied"`,
  `success: false`, and `Output:\nThe user rejected this tool call.\n\nExit Code: -1`. No typed
  reason is recorded. A `denied` result with `_meta.kiro.policyDenial` and no pending row was
  refused by a permission rule, not the human, and stays an ordinary error.
- **Subagent logs** have no `turn_start` or `turn_end`. Each starts with its own
  `steering_inclusion`.
- **A cancelled subagent can still finish its answer** in its own log. The parent's
  `sub_agent_complete` decides the result.
- **IDE tool output contains `\r\n`.** It's left as is.
- **Neither index has the first prompt.** Listing reads `messages.jsonl` up to the first `user`
  record.
- **Not observed:**
  - compaction (impractical to trigger by hand)
  - a typed or skipped answer to a question, or a typed reason for a denial
  - nested subagents

  The unknown-record rule keeps the parser from failing. The real-data smoke test reports every
  payload type it doesn't know, which is how the first compacted session will get noticed.

### MCP tools in Kiro v3

Seen from `kiro-cli` 3.8.1 and Kiro IDE 1.5.49. The v3 engine loads MCP tools on demand, so an
MCP call is recorded as two generic tools, never under its own name:

| `toolName` | `args` | `title` | Use |
|---|---|---|---|
| `load_resource` | `{id: "tool::<server>::<tool>"}` | "Load Resource" on the call, "Tool Load" on the result | Keep as it is. It loads the tool's schema, and the summary line shows the `id`. |
| `tool_call` | `{tool_id: "tool::<server>::<tool>", arguments: {…}}` | "Tool Call" | Unwrap. The tool use is named `@<server>/<tool>`, with `arguments` as its input and no title. |

- **The name** `@<server>/<tool>` is what Kiro shows, and it's the `title` of the call's
  `tool_result`. A `tool_id` in any other form is used as the name unchanged. A `tool_call`
  with no `tool_id` stays as recorded.
- **The result** is an ordinary `tool_result` with `kind: other` and an `actionType` such as
  `mcp_<server>_<tool>`. A tool error is `success: false`, `status: failed`.
- **No approval records** were written for these calls. Kiro approved them itself, which the
  result records as `_meta.kiro.classifierApproved: true`.
- **Kiro CLI v2 doesn't wrap.** There an MCP call is recorded under the tool's own name.

### Kiro CLI v2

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

## Fixtures from real sessions

Kiro fixtures come from scratch-repo sessions that hold no private data. Before committing:
- Rewrite absolute paths to neutral ones, such as `/home/user/project/...`.
- Cut the `session_start` system prompt and steering paths down.
- Swap pasted screenshots for a tiny PNG.

| Session | Format | Covers |
|---|---|---|
| `sess_6f3a9c1e` | Kiro v3, hand-written (`kiro-v3-mcp/`) | MCP tools loaded on demand: a `load_resource`, then two `tool_call` wrappers, one of them failing |
| `sess_4b1e7c9a` | Kiro v3, hand-written (`kiro-v3-ask/`) | spec-mode questions: answered by option, with a sub-option, with typed text, dismissed, unanswered; a denied command, an "Always allow", and Kiro resuming an interrupted response |
| `ask.jsonl` | Claude Code, hand-written (`claude-code/parse/`) | `AskUserQuestion` answered (multi-select, a label with a comma, typed text, a note, previews), dismissed, unanswered, and in a shape it doesn't know; `ExitPlanMode` approved with edits and rejected with and without a reason; denials by the human, by auto mode, and a call stopped mid-run |
| `3089cdb1` | Kiro CLI v2 | glob, read, edit, a denied shell call, then shell and `git commit` on resume |
| `f9824f35` | Kiro CLI v2 | a failing command, then editing two files |
| `sess_2a05a1d7` | Kiro v3 (CLI) | a question, then `str_replace` and `git commit` on resume |
| `sess_08069dec` | Kiro v3 (IDE) | a pasted image, a message sent mid-turn (cancelled turn), a failed shell command, two parallel subagents (one cancelled), `fs_write` creating a file, a turn-level "Review changes" approval |
