# Configuration

No configuration is needed. With no config file, every default store that exists on the machine
is searched, and previews stay where they were written. A config file adds stores, changes
search defaults, sets a delivery folder, and adds scrub patterns.

## Where the config file lives

The file is TOML, and it's found in this order:

1. `--config PATH`.
2. `--project DIR`: that project's own file, at
   `~/.config/ai-chat-export/projects/<project key>/config.toml`.
3. The `CHAT_EXPORT_CONFIG` environment variable.
4. `~/.config/ai-chat-export/config.toml`.

`~/.config` is `$XDG_CONFIG_HOME` when that's set.

**Per-project config.** The [setup prompts](setup.md) register the server with
`mcp --project <project root>`, so each project reads its own file.
- The project key is the project's absolute path with `/` (and `\` and `:`) replaced by `-`, the
  way Claude Code names its project folders. `/Users/me/src/app` becomes `-Users-me-src-app`.
- If the project's file doesn't exist, the defaults apply. It never falls back to the user-level
  file, so one project's settings can't leak into another's.
- Every harness set up in the same project reads the same file.

`ai-chat-export stores --project <dir>` prints the exact path it looked for as `config.path`, and
`config.file` when it found one.

The config is read once, when the server starts. Start a new harness session after editing it.

## Example

```toml
auto_discover = true                 # include default stores that exist (default true)

[[store]]                            # a second Claude Code profile
name   = "claude-work"
format = "claude-code"
root   = "~/.claude-work/projects"

[[store]]                            # sessions synced from another machine
name     = "devbox"
format   = "kiro-v3"
root     = "~/mnt/devbox/.kiro/sessions"
path_map = { "/home/me/src" = "/Users/me/src" }

[[store]]                            # turn a default store off
name    = "kiro-cli-v2"
enabled = false

[search]
default_base  = "main"               # base for change searches when origin/HEAD isn't set
window_days   = 7                    # default window without a change
pad           = "48h"                # how far before the first commit a change search looks
default_limit = 15                   # rows returned when no limit is given

[export]
dir = "~/chat-exports/outbox"        # where delivery puts reviewed bundles
                                     # (default ~/.ai-chat-export/delivered)

[review]
port = 8377                          # the review page's port (default: a free one)

[scrub]
patterns = [                         # extra redaction rules
  { name = "internal-token", regex = "itk_[A-Za-z0-9]{32}" },
  { name = "ticket", regex = "secret-ticket-[0-9]+", flags = "i" },
]
```

## Stores

A *store* is one folder of sessions, read in one *format*. Several stores can share a format,
for example two Claude Code profiles.

| Format | Written by | Default store and root |
|---|---|---|
| `claude-code` | Claude Code, in the terminal or an IDE extension | `claude-code` at `~/.claude/projects` |
| `kiro-v3` | Kiro IDE, and Kiro CLI on its v3 engine (the default for interactive chat) | `kiro-v3` at `~/.kiro/sessions` |
| `kiro-cli-v2` | Kiro CLI on its v2 engine (`--v2`, and the default for `--no-interactive`) | `kiro-cli-v2` at `~/.kiro/sessions/cli` |

Sessions are referred to as `<store>:<first 8 of session id>`, for example
`claude-code:0e75e567`, so store names show up in refs.

Each `[[store]]` takes:

| Key | Meaning |
|---|---|
| `name` | Required. Lowercase letters, digits, and `-`, starting with a letter or digit. Unique. |
| `format` | One of the formats above. May be left out when `name` is a default store's name. |
| `root` | The store's folder. `~` is expanded. May be left out when `name` is a default store's name. |
| `enabled` | `false` never searches this store. Default `true`. |
| `path_map` | Path prefixes to rewrite before matching sessions to a repo. See below. |

- **Overriding a default.** A store with a default's name replaces that default, for example to
  move `claude-code` to another root, or to turn it off with `enabled = false`.
- **`auto_discover = false`** leaves out the default stores, so only the configured ones exist.
- **A missing root** shows as `missing` in `stores`, and isn't an error.
- **`path_map`** makes sessions recorded on another machine match a local repo. It rewrites the
  start of the session's project path, workspace paths, and edited-file paths, for matching only.
  The longest matching prefix wins, and it must end on a path component: `/home/me` doesn't match
  `/home/meow`. Exports still show paths as the harness recorded them.
- **Stores are fixed when the server starts.** No tool takes a store path, so an agent can't
  point the server at another folder.

## Search defaults

| Key | Default | Meaning |
|---|---|---|
| `default_base` | none | The base branch for change searches, tried after an explicit base and before `origin/HEAD`. See [Searching by change](search.md#searching-by-change). |
| `window_days` | `7` | The time window, in days, when there's no change, `since`, or `until`. |
| `pad` | `"48h"` | How far before the branch's first commit a change search looks. A duration such as `48h` or `3d`. |
| `default_limit` | `15` | Rows returned when no limit is given. At most 50. |

## Delivery folder

`[export] dir` is where `deliver_bundle` (and `ai-chat-export deliver`) puts reviewed bundles, for
a separate publishing process to pick up. `~` is expanded.

- **The default is `~/.ai-chat-export/delivered`,** one folder for every project, so delivery
  works without any setup. Set `dir` to use another folder. A value that isn't a path is a
  warning, and the default applies.
- **A folder that doesn't exist is created when the first bundle is delivered,** with its missing
  parents, readable only by you (mode `0700`), since bundles hold transcripts. An existing folder
  keeps its permissions.
- Previews are never written inside it, and exporting with `--out` inside it is refused.
- `ai-chat-export stores` prints the folder as `export.dir`, with `export.origin` saying whether
  it's the default.

See [Bundle format](bundles.md) for what a publisher finds there.

## Review page

| Key | Default | Meaning |
|---|---|---|
| `port` | none | The port the MCP server's review page listens on. A whole number from 1024 to 65535. Without it, a free port is picked each time the page starts. |

Set it when the harness runs on a remote machine, so you can forward the port in advance. See
[On a remote machine](usage.md#on-a-remote-machine).

- **If the port is taken,** for example by a second harness session in the same project, the
  review page starts on a free port instead. The tool results that carry the link say so in
  `warnings`, naming both ports, and so does a line on stderr.
- **The page still binds `127.0.0.1` only,** and still accepts only `Host: 127.0.0.1:<port>` or
  `localhost:<port>`. There's no setting for other addresses or host names.
- **`ai-chat-export review` doesn't read it.** It takes `--port`, and fails if that port is
  taken.

## Scrub patterns

`[scrub] patterns` adds redaction rules on top of the [built-in ones](privacy.md#scrubbing), for
formats specific to your organization, such as internal token formats or hostnames. Each pattern
has:

- `name`: matches are replaced with `[redacted: <name>]` and counted under it.
- `regex`: JavaScript regex syntax. Python-style inline flags such as a leading `(?i)` don't
  work, so use `flags` instead.
- `flags`: optional, any of `i`, `m`, `s`, and `u`.

A pattern is skipped, with a warning, when it doesn't compile, when it can match an empty
string, or when it's too slow. When the config loads, each pattern runs against strings designed
to make a regex backtrack, with a 50 ms limit, so a pattern such as `(a+)+$` is rejected instead
of hanging a search. That catches the usual culprits, but it can't prove a pattern is fast on
every input.

Patterns apply to exports, search results, and outlines alike.

## Problems

A bad config never stops the tool. Every problem becomes a warning, and the rest of the config
still applies:

- unknown keys, bad format names, and duplicate store names
- a setting out of range, such as a `review.port` below 1024 (the default applies)
- patterns that are rejected
- a `--config` file that doesn't exist, or a file that isn't valid TOML (the defaults apply)

Warnings appear in every search and export result, on stderr when the MCP server starts, and in
`ai-chat-export stores`. That command also shows each store's origin (`default` or `config`) and
status (`ok`, `missing`, or `disabled`).

## Environment variables

| Variable | Meaning |
|---|---|
| `CHAT_EXPORT_CONFIG` | The config file, when neither `--config` nor `--project` is given. |
| `XDG_CONFIG_HOME` | Where config files live. Default `~/.config`. |
| `XDG_CACHE_HOME` | Where the session index cache lives, in `ai-chat-export/`. Default `~/.cache`. |
| `CHAT_EXPORT_LOG_CLIENT` | `1` logs the MCP client's name and version to stderr. A path appends them to that file. |
