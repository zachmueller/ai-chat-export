# CLI reference

The `ai-chat-export` command runs the same operations as the MCP server, from a terminal or a
script. It also launches the server itself (`ai-chat-export mcp`).

```text
ai-chat-export <command> [options]
```

- **Output.** Every command prints JSON to stdout. `review` prints one JSON line, then keeps
  running.
- **Errors** are JSON too, `{"error": {"code": "…", "message": "…"}}`, with a non-zero exit code:

  | Code | Exit | Cause |
  |---|---|---|
  | `usage` | 2 | Bad arguments |
  | `invalid_request` | 2 | Bad search input: a date, a store name, a limit |
  | `unknown_command` | 2 | No such command |
  | `session_not_found` | 1 | No session has that ref, or the prefix is ambiguous |
  | `export_failed` | 1 | Export or delivery failed, for example a changed bundle |
  | `not_confirmed` | 1 | `deliver` before Done was pressed on the review page |
  | `git_failed` | 1 | A git command failed during a change search |

- **Config.** Every command except `version`, `help`, and `review` takes `--config PATH` or
  `--project DIR`. See [Where the config file lives](configuration.md#where-the-config-file-lives).
- **Refs.** A REF is `<store>:<id prefix>`, for example `claude-code:0e75e567`, or a bare id
  prefix when that's unique across stores.

## find

Ranked candidate sessions, with the reasons for each. See [How search works](search.md).

```text
ai-chat-export find [--repo PATH] [--change [--base REF] [--pad 48h] [--untracked] [--no-uncommitted]]
    [--query TEXT] [--scope user|all] [--since D] [--until D] [--store NAME ...]
    [--limit N] [--session-id ID]
```

| Option | Meaning |
|---|---|
| `--repo PATH` | Only sessions in this repo and its worktrees. With `--change`, it defaults to the current folder. |
| `--change` | Rank by the current branch's change. |
| `--base REF` | The base branch. Default: `default_base` from the config, then `origin/HEAD`, then `main` or `master`. |
| `--pad DURATION` | How far before the first commit to look. Default `48h`. |
| `--untracked` | Count untracked files as changed. |
| `--no-uncommitted` | Don't count uncommitted edits as changed. |
| `--query TEXT` | Every term must appear; `"quoted phrases"` match as a unit. |
| `--scope user\|all` | Search your prompts (default), or everything. |
| `--since D`, `--until D` | ISO date or date-time, a duration such as `48h` or `7d`, `now`, `today`, or `yesterday`. |
| `--store NAME` | Only this store. Repeatable. |
| `--limit N` | Rows to return. Default 15, at most 50. |
| `--session-id ID` | Flag this session as the current one. |

`--base`, `--pad`, `--untracked`, and `--no-uncommitted` need `--change`.

## outline

A session's prompts, files written, and commits made, without exporting it.

```text
ai-chat-export outline REF [--repo PATH]
```

`--repo` shows the files relative to that repo.

## export

Scrubs and renders sessions into a new preview bundle. See [Bundle format](bundles.md).

```text
ai-chat-export export REF [REF ...] [--out DIR] [--label TEXT] [--description TEXT]
    [--meta KEY=VALUE ...] [--no-thinking] [--no-subagents] [--no-truncate]
    [--change [--repo PATH] [--base REF]]
```

| Option | Meaning |
|---|---|
| `--out DIR` | The parent folder for the bundle, created if missing. Default: a new temp folder. It can't be inside the delivery folder. |
| `--label TEXT` | A label for the bundle. It also names the bundle folder. |
| `--description TEXT` | One line, kept in the manifest. |
| `--meta KEY=VALUE` | Copied into the manifest's `extensions`. Repeatable. |
| `--no-thinking` | Leave out thinking. |
| `--no-subagents` | Leave out subagents. |
| `--no-truncate` | Show long tool output in full. |
| `--change` | Record the current branch's change, and each session's signals, in the manifest. `--repo` defaults to the current folder. |

It prints the bundle path, the manifest path, `bundle_digest`, and per session the file, its
size, prompts, images, and redactions per rule. It doesn't start a review page: run `review` for
that.

## review

Serves a bundle's review page on `127.0.0.1` until interrupted (Ctrl-C).

```text
ai-chat-export review BUNDLE_DIR [--port N]
```

It prints `{"url": "http://127.0.0.1:…/b/<bundle>/", "bundle": "…"}` first. `--port` picks the
port; by default any free one is used. If that port is taken, it fails rather than picking
another. It doesn't read the config, so `[review] port` doesn't apply. Your choices are saved
beside the bundle, so you can stop and restart it. See
[The review page](usage.md#the-review-page).

## deliver

Verifies a reviewed preview, and moves its kept sessions into the delivery folder (`[export]
dir`, default `~/.ai-chat-export/delivered`).

```text
ai-chat-export deliver BUNDLE_DIR
```

It fails if the bundle changed after export, or if every session was unchecked. It also
refuses, with `not_confirmed`, until Done has been pressed on the bundle's review page, so run
[`review`](#review) first.

It prints the delivered path, the new `bundle_digest`, how many sessions were delivered and
left out, `files` (each delivered file's `name` and `size_bytes`, the manifest last), and
`total_bytes`. See [Delivery](bundles.md#delivery).

## stores

The resolved stores, where each came from (`default` or `config`), whether each is `ok`,
`missing`, or `disabled`, the search, delivery, and review page settings, and any config
warnings.
`config.path` is the file it looked for, and `config.file` the one it read. `export.dir` is the
delivery folder, and `export.origin` says whether it's the `default` or set in the `config`.

```text
ai-chat-export stores
```

## mcp

Runs the MCP server on stdio. Harnesses launch this; you don't run it by hand. See the
[MCP reference](mcp.md).

```text
ai-chat-export mcp [--project DIR | --config PATH]
```

Logs go to stderr. Set `CHAT_EXPORT_LOG_CLIENT=1` to log the connecting client's name and
version, or `CHAT_EXPORT_LOG_CLIENT=/path/to/file` to append them to a file.

## smoke

Parses and renders every session in every store, and prints counts and timings only, with no
titles or content. Useful for checking that a harness update didn't change its format in a way
that breaks parsing.

```text
ai-chat-export smoke
```

## version, help

```text
ai-chat-export version     # {"name": "ai-chat-export", "version": "…"}
ai-chat-export help
```
