# Planned changes

Changes that are designed but not built. Each section says what to build and why, what's still
to decide, and what to update. When one is built, delete its section: the user docs then
describe the behavior.

All three exist for the same reason. A publisher that hosts delivered bundles wants to list
them, search them, and link to a place inside a session, without depending on anything that
isn't in the [bundle contract](bundles.md). And a harness on a remote machine needs the review
page to be reachable.

## 1. A prompt outline in the manifest

**Why.** A publisher that lists or searches bundles needs each session's prompts. Today the
only place they exist is the HTML, whose markup isn't a contract.

**What.** A new optional field on each `sessions[]` entry:

```json
"outline": {
  "prompts": [
    {"n": 1, "text": "Add a --since option to the report command"},
    {"n": 2, "text": "/review src/report.ts"},
    {"n": 4, "text": "[Image] Why is the header misaligned?"}
  ],
  "omitted": 0
}
```

- **`n`** is the prompt's number in the HTML, so `#prompt-<n>` opens it (see section 2).
- **`text`** is built the way `get_session_outline` builds it: text blocks joined, a slash
  command as its name and arguments, an image as `[Image]`, whitespace collapsed, cut to 200
  characters.
- **`omitted`** counts prompts left out by the limit.
- **Scrubbing.** The outline is taken from the conversation after export has scrubbed it, so it
  has the same redactions as the HTML, including the config's own patterns.
- **Delivery.** The outline travels inside its session's entry, so a delivery that drops
  sessions needs no extra work.

**One numbering, shared.** The numbers disagree today in rare sessions:

- The HTML numbers every human turn (`isHumanTurn`), including one with no text, such as a
  turn that holds only a context note.
- `get_session_outline` numbers only the prompts that have text.

Add one helper in the core that yields each human turn with its number, and use it in the
renderer, in `get_session_outline`, and here. A turn with no text keeps its number and is left
out of the outline, so `n` can skip (as 3 does in the example). This changes
`get_session_outline`'s numbers in those sessions, which is a fix.

**To decide.**

| Question | Lean |
|---|---|
| How many prompts? The tool stops at 50. | 200 in the manifest, with `omitted`. A publisher wants more than a glance, and 200 prompts is about 40 KB at most. |
| Is this a new `format_version`? The published JSON Schema is strict, so a consumer holding an older copy rejects a manifest with the new field. | Stay on 2. The field is optional, so new consumers read old bundles. Write the rule into [bundles.md](bundles.md): optional fields can be added within a version, and the schema file for a version is always the latest. |
| Should a config setting turn it off? | No. The prompts are already in the HTML in full, and the manifest goes wherever the HTML goes. |

**To update.**

- `src/core/manifest.ts`, then regenerate `schemas/manifest.v2.json`
- `src/core/export.ts`, `src/core/search/outline.ts`, and `src/core/render/html.ts` (the shared
  helper)
- Tests: the outline in an exported manifest, a delivered subset, and one that pins `n` to the
  HTML's anchor ids
- [bundles.md](bundles.md) (the field table), [privacy.md](privacy.md) (the manifest now
  carries outline prompts), and a row in the design decisions in [internals.md](internals.md)

## 2. Prompt anchors as part of the bundle contract

**Why.** A publisher that links to one prompt in a session ("look at prompt 12") relies on the
HTML's anchor ids. They work today, but nothing promises them.

**What.** Document in [bundles.md](bundles.md) that:

- every user prompt in a session's HTML is an element with the id `prompt-<n>`
- `n` starts at 1 and counts the user's prompts in order
- it's the same `n` as in the manifest's outline
- changing this is a breaking change to the bundle format

Add a unit test that pins the ids. The browser tests already check that the outline's links
jump to each prompt.

Build this with section 1, since they share the numbering helper.

## 3. A fixed port for the review page

**Why.** When the harness runs on a remote machine over SSH, the review page listens on
`127.0.0.1` there. Reaching it from a browser on your own machine means forwarding the port,
and a port that's picked at random each time can't be forwarded in advance.

**What.** A config setting:

```toml
[review]
port = 8377
```

- **The MCP server** starts its review page on that port. The default stays a free port picked
  at start.
- **If the port is taken** (two sessions in one project, for example), the server falls back to
  a free port. It says so in the tool result's `warnings` and on stderr, and names both ports,
  so a user who forwarded the configured one knows why the link doesn't open.
- **The guards don't change.** The page still binds `127.0.0.1` only and still refuses a
  request whose `Host` isn't `127.0.0.1:<port>` or `localhost:<port>`. So the forward has to
  keep the port number: `ssh -L 8377:127.0.0.1:8377 <host>`. Don't add a setting that allows
  other host names.
- **Validation.** An integer from 1024 to 65535. Anything else is a config warning, and the
  default applies.

**To decide.**

| Question | Lean |
|---|---|
| Should `ai-chat-export review` use the setting when `--port` isn't given? It takes no `--config` or `--project` today. | No. It already has `--port`. |
| Is it needed in an IDE's remote session, which can forward ports itself? | Check before building. If the IDE forwards the random port when the link is opened, this is only for plain SSH. |

**A caution to document.** A fixed port is predictable. On a machine with other users, someone
else's process could take it first. The server then falls back, and the link it gives is still
its own page. Follow the link the agent gives each time, not a saved one.

**To update.**

- `src/core/config.ts` (a `review` section), `src/mcp/server.ts`, and `src/review/server.ts`
  (the fallback)
- Tests: the setting and its validation, the configured port in use, and the fallback with its
  warning
- [configuration.md](configuration.md), [usage.md](usage.md) (a short "On a remote machine"
  part), [mcp.md](mcp.md), and one line in [privacy.md](privacy.md) saying the guards are
  unchanged
