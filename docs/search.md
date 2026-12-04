# How search works

`find_sessions` (the `find` command in the CLI) is one search with optional filters that combine
freely: "this change, the parser part" is a change search with a query. It searches every store
on this machine, whichever harness is asking, because one piece of work often spans harnesses.

The search ranks sessions and gives the reasons for each one. It never picks: you decide on the
[review page](usage.md#the-review-page).

## Filters

| Parameter | CLI | Meaning |
|---|---|---|
| `repo_path` | `--repo PATH` | An absolute path inside a git repo. Keeps sessions whose recorded project path or workspace paths are the repo root, inside it, or inside one of its worktrees. Required with `change`. |
| `change` | `--change` | Rank against the change on the repo's current branch. See [Searching by change](#searching-by-change). |
| `query` | `--query TEXT` | Every term must appear, and `"quoted phrases"` match as a unit. See [Text](#text). |
| `scope` | `--scope user\|all` | What the query searches. `user` (the default) or `all`. |
| `since`, `until` | `--since D`, `--until D` | A time window. See [Dates](#dates). |
| `stores` | `--store NAME` | Only these stores (repeatable in the CLI). |
| `session_id` | `--session-id ID` | The caller's own session id, if its harness tells it. See [This session](#this-session). |
| `limit` | `--limit N` | Rows to return. Default 15 (configurable), at most 50. |

- **Sessions started outside the repo** don't pass the repo filter, even if they edited files in
  it, for example a session started in a parent folder. Search without `repo_path` to find them.
- **A `repo_path` outside git** is matched as the path given, with a warning. Only a change
  search needs git.
- **Sessions from another machine** match a local repo only through
  [`path_map`](configuration.md#stores).

## Time window

The window comes from the first rule that applies:

1. If `since` or `until` is given, it's used, with or without `change`.
2. With `change`, it runs from the first commit on the branch minus `pad` (default 48 h) to now.
   If the branch has no commits yet, it's the last `pad`, with a note saying so.
3. Otherwise, it's the last 7 days (`window_days` in the config).

A session is in the window if any part of it, from its start to its last update, overlaps the
window.

### Dates

| Form | Examples | Meaning |
|---|---|---|
| ISO date | `2026-11-20` | Local midnight. For `until`, the end of that day. |
| ISO date-time | `2026-11-20T09:30`, `2026-11-20T09:30:00Z`, `…+13:00` | Local time when there's no offset |
| Duration | `30m`, `48h`, `7d`, `2w` | That long before now. `pad` only takes this form. |
| Keyword | `now`, `today`, `yesterday` | `today` and `yesterday` mean local midnight, or the end of the day for `until` |

Anything else is an error that lists the accepted forms.

## Searching by change

With `change`, search works out what your branch changed, and ranks sessions by the evidence that
they did that work.

**The base** is the first of these that exists:

1. `base`, if you pass one (`--base` in the CLI). It's an error if it doesn't resolve.
2. `default_base` from the config. A warning if it doesn't resolve, then the next rule.
3. The remote's default branch, `origin/HEAD`.
4. `main`, then `master`.

Each is tried as given, then as `origin/<name>`. The result always reports the base it used and
where it came from, so a wrong guess shows up right away. Check it on a stacked branch.

**The changed files** are the files changed between the merge base and `HEAD`, plus uncommitted
changes (on by default; turn off with `include_uncommitted: false` or `--no-uncommitted`).
Untracked files count only with `include_untracked: true` or `--untracked`, because they often
include build output and scratch files.

### Reasons

Each candidate lists the evidence found, as plain sentences:

| Signal | Example | What it means |
|---|---|---|
| Files touched | `edited 4 of 11 changed files: a.py, b.md, …` (and `(2 uncommitted)`) | The session, or one of its subagents, edited files your branch changed. Failed or denied edits don't count. |
| Commit made | `made 2 of 6 commits: 1a2b3c4d, …` | The session's `git commit` output names commits on the branch. Claude Code agents often commit with `-q`, which prints nothing, so this fires mostly for Kiro. |
| Branch | `branch feature/x matches`, `branch y differs`, `branch unknown (store doesn't record it)` | Only Claude Code records the branch. |
| Commit mentioned | `mentions 2 of 6 commits: …` | The session mentions a commit hash on the branch, for example in `git log` output. It talked about the commit, but didn't necessarily make it. |
| Activity | `active 2026-11-20 09:10–11:45 (3 commits in range)` | Always shown, in local time. |

Edits are recognized from the harness's file-editing tools. Files changed by shell commands
(`sed -i`, a code generator) aren't seen.

### Tiers

| Tier | Rule |
|---|---|
| **strong** | Made a commit on the branch, or edited a changed file. |
| **possible** | Not strong, but the branch matches or the session mentions a commit. |
| **time_only** | Only the time window overlaps. |

Rows sort by tier, then by the number of changed files touched, then commits made during the
session, then the most recently updated. There's no numeric score. A branch mismatch is reported
but never demotes a row.

When the list is cut at `limit`, it's cut from the bottom, and `omitted_by_tier` says how many
rows of each tier were left out. Raise the limit or narrow the filters rather than paging.

## Text

- **Matching.** Every term must appear somewhere in the session's searched text. Matching is
  case- and accent-insensitive (`resume` finds `Résumé`, `strasse` finds `Straße`), and terms
  match inside words. There are no regexes and no relevance scoring.
- **Scope.** `user` searches the title, the first prompt, and your prompts. `all` adds the
  agent's text and thinking, tool input and output, and subagents.
- **With `change`,** the query filters the candidates and never changes their order.
- **Without `change`,** rows sort by the number of hits, then by recency.
- **What comes back:** total hits, hits per field (`title`, `first_prompt`, `user_turns`, plus
  `assistant` and `tools` with `scope=all`), and one snippet of about 120 characters around the
  first hit in your own text. There's no snippet when every hit is in the agent's text.

The calling agent is the smart part: it can retry with synonyms, or read outlines to tell
sessions apart.

## This session

Each row has `likely_current`, which flags the session that's probably the one asking, so the
agent can tell its own conversation apart from the others.

- If `session_id` is given, only the row with that id is flagged. A prefix of the id is
  enough, with or without Kiro's `sess_` in front.
- Otherwise a row is flagged when it was written by the calling harness, updated in the last
  10 minutes, and inside `repo_path` when one is given. Several rows can qualify, and the agent
  then asks you which one.

The calling harness is recognized from the name it sends when it connects. Claude Code and Kiro
(on either of its engines) are recognized. For other harnesses nothing is flagged unless
`session_id` is given. See the [harness notes](mcp.md#harness-notes) for which agents know
their own id.

## Outline

`get_session_outline` (the `outline` command) tells sessions apart without exporting them. It
returns:

- the title, store, time range, project path, branch, and models
- the number of prompts and subagents
- your prompts, numbered and cut to about 200 characters each, at most 50 of them. Each prompt
  has the same number as in the exported HTML, where `#prompt-<n>` opens it. A prompt with no
  text, such as one holding only an IDE context note, is left out but keeps its number, so the
  numbers can skip. `prompts_omitted` counts the prompts with text past the 50.
- the files the session wrote, relative to `repo_path` when one is given
- the commits it made, as its `git commit` output printed them

## What results contain

Search results and outlines carry only titles, first prompts, snippets, paths, reasons, and
outline prompts, and all of it is [scrubbed](privacy.md#scrubbing) first. Nothing else from a
transcript is returned. Paths are shown as the harness recorded them, even when `path_map`
rewrote them for matching.

A session that can't be parsed stays in a plain or change search with `parse_error: true` and
the reason "could not be parsed". With a query it's dropped, since it can't be checked.

When more than 500 sessions pass the filters, the search still runs, with a warning suggesting a
narrower window or a repo. On a laptop with about 180 sessions, a search takes 0.3–1.5 s.

The full result shape is in the [MCP reference](mcp.md#find_sessions).
