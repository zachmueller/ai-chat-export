# MCP reference

`ai-chat-export mcp` is a local MCP server on stdio. Your harness launches it (see
[Setup](setup.md)), and it stops when the harness closes the connection. It makes no network
connections. The one thing it listens on is the [review page](usage.md#the-review-page), on
`127.0.0.1`, started the first time a tool needs it and closed with the connection. It uses the
[configured port](configuration.md#review-page) if there is one, and a free port otherwise.

You don't normally call these tools yourself: your agent does, following the server's rules. This
page is for checking what the agent is doing, and for anyone building on the server.

## Tools

| Tool | Purpose | Annotations |
|---|---|---|
| [`find_sessions`](#find_sessions) | Search every store, and rank candidates with reasons | read-only |
| [`get_session_outline`](#get_session_outline) | One session's prompts, files written, and commits | read-only |
| [`export_sessions`](#export_sessions) | Scrub and render sessions into a local preview, and return the review link | none; it writes only to a new local folder |
| [`get_review`](#get_review) | What the user kept and dropped on the review page | read-only |
| [`deliver_bundle`](#deliver_bundle) | Verify the preview, then move its kept sessions into the delivery folder | not read-only, not idempotent |

It's safe to let your harness run the first four without asking. `deliver_bundle` is the step
that puts sessions where a publisher can see them, and it refuses until you've pressed Done on
the review page, whether or not your harness asks before running it.

Each result has `structuredContent` with the JSON described below, plus a short text table for
clients that show the model text only.

### find_sessions

Parameters are described in [How search works](search.md#filters): `repo_path`, `change`
(`base`, `pad`, `include_uncommitted`, `include_untracked`; pass `{}` for the defaults),
`query`, `scope`, `since`, `until`, `stores`, `session_id`, and `limit`.

```json
{
  "searched": {
    "stores": [{"name": "claude-code", "format": "claude-code", "root": "~/.claude/projects",
                "origin": "default", "status": "ok", "sessions": 412}],
    "repo": {"root": "…", "worktrees": ["…"], "branch": "feature/x"},
    "window": {"from": "…", "to": "…", "derived_from": "first_commit_minus_pad"},
    "change": {"base": "origin/main", "base_source": "origin_head", "merge_base": "1a2b3c4d",
               "branch": "feature/x", "commits": 6, "committed_files": 11,
               "uncommitted_files": 2, "note": null},
    "query": {"terms": ["export", "parser"], "scope": "user"}
  },
  "total": 23,
  "returned": 15,
  "omitted_by_tier": {"strong": 0, "possible": 2, "time_only": 6},
  "candidates": [
    {
      "ref": "claude-code:0e75e567", "store": "claude-code", "format": "claude-code",
      "title": "…", "first_prompt": "… (up to 160 characters)",
      "started_at": "…", "updated_at": "…", "user_turns": 14, "size_bytes": 812345,
      "paths": ["…"], "tier": "strong", "likely_current": false,
      "reasons": ["edited 4 of 11 changed files: …", "branch feature/x matches", "active …"],
      "signals": {"files_touched": ["…"], "files_touched_uncommitted": ["…"],
                  "commits_made": [], "commits_mentioned": ["…"], "branch_match": true,
                  "commits_during": 3},
      "text_match": {"hits": 5, "where": {"title": 1, "user_turns": 4}, "snippet": "…"},
      "parse_error": false
    }
  ],
  "warnings": []
}
```

- **Refs are the handles.** Ranks change between searches, so refer to sessions by ref. There are
  no pages or cursors: narrow the search, or raise `limit`.
- **`searched.repo`** and **`searched.change`** are null when not used. `base_source` is
  `argument`, `config`, `origin_head`, or `fallback`.
- **`window.derived_from`** is `since_until`, `first_commit_minus_pad`, `pad_before_now`, or
  `window_days`.
- **Without `change`,** `tier` and `omitted_by_tier` are null, and `total` minus `returned` is
  the number cut.

### get_session_outline

Takes `ref`, and optionally `repo_path` to show files relative to it. Returns the title, store,
time range, project path, branch, models, prompt and subagent counts, the numbered prompts
(`[{n, text}]`, at most 50, with `prompts_omitted`), `files_written`, `commits_made`, and
`warnings`. `n` is the prompt's number in the exported HTML (`#prompt-<n>`), so it can skip a
prompt with no text. See [Outline](search.md#outline).

### export_sessions

| Parameter | Meaning |
|---|---|
| `refs` | Required. The sessions to export. The tool never picks sessions itself. |
| `out_dir` | The parent folder for the preview, created if missing. Default: a new temp folder. Never inside the delivery folder. |
| `label` | A label for the bundle. It also names the bundle folder. |
| `description` | One line, kept in the manifest. |
| `change` | The [change](search.md#searching-by-change) fields plus `repo_path`. Records the change and each session's signals and overlap in the manifest. |
| `metadata` | A flat object of strings, copied into the manifest's `extensions`, for example a review id. |
| `options` | `include_thinking`, `include_subagents`, `truncate_tool_output`, `include_system_notices`. See [Export options](usage.md#export-options). |

It returns `bundle`, `manifest`, `bundle_digest`, `kind` (`change` or `adhoc`), `review_url`,
the totals of redactions and images, `warnings`, and per session its `ref`, `file`, a `file_url`,
its size (`size_bytes`), prompts, images, and redactions per rule. The text version shows each
session's size and the total, so a client that shows the model text only still has them.

`review_url` is null, with a warning, if the review page couldn't start. If the configured port
was taken and the page started on another one, `warnings` says so, naming both ports, in
`export_sessions` and `get_review` results and in `deliver_bundle`'s `not_confirmed` message.

It doesn't open a browser. The agent gives you the link.

### get_review

Takes `bundle_path`. Returns `included` and `excluded` (each with `ref`, `file`, and `title`),
`done` (whether you pressed Done), `updated_at`, `bundle_digest`, `review_url`, and `warnings`.

It also serves the bundle again if the review page was restarted, so it's how the agent gets a
working link after the harness relaunches the server.

### deliver_bundle

Takes `bundle_path`. It checks the preview, then moves its kept sessions into the delivery folder
(`[export] dir`, default `~/.ai-chat-export/delivered`; see [Delivery](bundles.md#delivery)). It
returns the `delivered` path, the new `bundle_digest`, how many sessions were delivered and left
out, `files` (each delivered file's `name` and `size_bytes`, the manifest last), and
`total_bytes`. The text version lists each file with its exact size.

**Confirmation.** Pressing Done on the review page is the confirmation, and the only one.
Without it, `deliver_bundle` moves nothing and returns a `not_confirmed` error with the review
link. Nothing you say in chat replaces it, and the server never asks with a form in the harness.
Changing a checkbox after Done clears it, so press Done again.

## Errors

Errors come back as tool errors, with a code at the start of the message:

| Prefix | Meaning |
|---|---|
| `invalid_request:` | Bad input, such as a date that doesn't parse or an unknown store |
| `session_not_found:` | No session has that ref, or the prefix is ambiguous |
| `export_failed:` | Export or delivery failed, for example because the bundle changed after the preview |
| `git_failed:` | A git command failed during a change search |
| `not_confirmed:` | Delivery was asked for before you pressed Done on the review page |

## The `export-chats` prompt

An MCP prompt that walks the agent through the whole workflow: find, export a preview, give you
the review link, read your choices back, and deliver only after you say go. Its optional `what`
argument says which chats, for example "the chats for my branch".

## Rules the server gives the agent

The server sends these as its instructions, so the agent follows them without being told:

- Never deliver sessions you didn't keep. Only `deliver_bundle` puts anything where a publisher
  can see it.
- Show the search reasons verbatim, and refer to sessions by ref.
- Export the strong and possible candidates as one preview. Ask first only when the search is
  ambiguous: several `likely_current` rows, or nothing above `time_only`.
- Give you the review link, and say that redaction covers credentials only and that images can't
  be scrubbed. Ask you to press Done there, then wait until you say you're done.
- Before delivering, call `get_review` and repeat the kept and dropped refs back to you. Deliver
  only after you explicitly say to go ahead.
- If delivery is refused because Done wasn't pressed, give you the link again and wait.
- Never paste transcript content into the chat beyond what the tools return.

How well a harness follows them is up to the harness and its model.

## Harness notes

What each harness does with the server, as tested. Kiro's behavior follows its agent engine, not
the app. Kiro CLI runs its v3 engine for interactive chat and its v2 engine with
`--no-interactive`, unless `--v2` or `--v3` says otherwise.

| | Claude Code | Kiro, v3 engine | Kiro CLI, v2 engine |
|---|---|---|---|
| Tested with | the VS Code extension | Kiro IDE 1.5.49 and `kiro-cli` 3.8.1 | `kiro-cli` 3.8.1 |
| Client name | `claude-code` | `kiro` | `Q DEV CLI` |
| Sessions it writes | `claude-code` | `kiro-v3` | `kiro-cli-v2` |
| Gives the model the server's rules | yes | yes | no |
| What the model sees of a result | `structuredContent` | the text only | `structuredContent` |
| The agent knows its own session id | only from `CLAUDE_CODE_SESSION_ID` in its shell | yes, and it passes it as `session_id` | no |

- **`likely_current`** works in all three, because each client name is recognized. On Kiro's
  v3 engine the agent passes its own id, so exactly one row is flagged.
- **Rules.** Kiro CLI's v2 engine doesn't pass the server's instructions to the model. The agent
  then has only the tool descriptions, which carry the same steps. In testing it still gave the
  review link, said what redaction covers, and waited before delivering.
- **Text only.** On Kiro's v3 engine the model never sees fields that are only in
  `structuredContent`, such as `size_bytes` and `signals`. Everything the workflow needs,
  including the review link and the bundle path, is in the text as well.
- **Kiro IDE** runs the v3 engine, so it behaves as that column says. In testing it also:
  - offered the `export-chats` prompt in the chat box
  - showed the review link as a link that opens the browser
  - ran every tool without asking, `deliver_bundle` included. That's why delivery needs Done
    on the review page and doesn't count on the harness asking.
- **Prompts in Kiro CLI.** Both engines ask the server for its prompts when they connect.
  Whether the CLI offers `export-chats` in a picker hasn't been checked.
- **When Kiro doesn't load the server,** its agent may find the `ai-chat-export` command and
  run that instead. It then has none of the server's rules, and in testing it picked the
  sessions itself. Delivery still needs Done. The two usual causes, an untrusted workspace and
  a custom agent, are in [Setup](setup.md#if-kiro-doesnt-load-the-server).
- **Other harnesses** work if they support stdio MCP servers. Run the server with
  `CHAT_EXPORT_LOG_CLIENT=1` to see the client name a harness sends.
