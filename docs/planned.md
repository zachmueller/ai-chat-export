# Planned changes

Changes that are designed but not built. Each section says what to build and why, what's still
to decide, and what to update. When one is built, delete its section: the user docs then
describe the behavior.

The one below exists for a harness on a remote machine, which needs the review page to be
reachable from a browser on your own machine.

## A fixed port for the review page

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
