# Manual checks in real harnesses (Phase 5)

These checks need a person at Claude Code, Kiro IDE, and Kiro CLI, so they can't be automated.
They fill in the "Client support" table in [DESIGN.md](DESIGN.md#mcp-server), and they gate the
`v0.2.0` release.

Budget about 20 minutes per harness. Write each result down as you go; step 6 says where it
goes.

## 0. Prepare once

1. **Install from your checkout** with Node 24, so the harnesses run the code under test:

   ```bash
   cd /path/to/ai-chat-export
   mise exec node@24 -- npm install          # builds dist/
   mise exec node@24 -- npm install -g .     # links ai-chat-export into the global bin
   ```

2. **Find the Node 24 binary and the entry point.** The harness configs below use absolute
   paths, so a harness's own `PATH` can't pick an older `node`:

   ```bash
   mise exec node@24 -- which node                         # NODE below
   echo "$(mise exec node@24 -- npm root -g)/ai-chat-export/dist/bin.js"   # BIN below
   ```

3. **Check the CLI sees your stores:**

   ```bash
   mise exec node@24 -- ai-chat-export stores
   ```

   The default stores should show `"status": "ok"` for the harnesses you use.

4. **Give delivery a target.** Create `~/.config/ai-chat-export/config.toml`:

   ```toml
   [export]
   dir = "~/chat-exports/outbox"
   ```

5. **Pick a log file for client names**, for example `~/chat-exports/clients.log`. Every harness
   appends to the same file, which is easier than finding each harness's stderr.

6. **Pick a test repo with a branch that has commits,** and have at least one session in each
   harness that edited files in it. The scratch repo with throwaway commits that the Kiro
   fixtures came from is ideal.

## 1. Register the server in each harness

Use the absolute `NODE` and `BIN` from step 0.2. `CHAT_EXPORT_LOG_CLIENT` makes the server
append the client's name to the log file.

**Claude Code** (user scope, so every project sees it):

```bash
claude mcp add --scope user \
  -e CHAT_EXPORT_LOG_CLIENT="$HOME/chat-exports/clients.log" \
  ai-chat-export -- NODE BIN mcp
```

**Kiro IDE and Kiro CLI.** Add the server to `~/.kiro/settings/mcp.json`, which both apps are
expected to share:

```json
{
  "mcpServers": {
    "ai-chat-export": {
      "command": "NODE",
      "args": ["BIN", "mcp"],
      "env": { "CHAT_EXPORT_LOG_CLIENT": "/Users/you/chat-exports/clients.log" }
    }
  }
}
```

Record:

- **Did the server connect?**
  - In Claude Code, `/mcp` lists `ai-chat-export` as connected, with 4 tools.
  - In Kiro IDE, the MCP panel shows it running.
  - In Kiro CLI, `/mcp` (or `/tools`) lists it.
- **Is the Kiro config location right?** If either Kiro app ignores `~/.kiro/settings/mcp.json`,
  note where it actually reads servers from. The README snippet needs correcting.

## 2. Client names

1. In each harness, start a session in the test repo and ask: "Use find_sessions to list my
   sessions from today."
2. Open the log file. Each harness should have added a line like
   `ai-chat-export: client name="…" version="…"`.

Record each harness's exact `name`. Step 6 uses it.

## 3. Capability matrix

Run these in each harness, in the test repo. "The agent" is the harness's own agent.

1. **MCP prompts.** Look for `export-chats` in the harness's prompt or slash-command picker:
   - In Claude Code, type `/` and look for `/mcp__ai-chat-export__export-chats`.
   - In Kiro, look in the prompt picker (often `@`) or the MCP panel.

   Record yes or no, and how to reach it.
2. **Instructions.** In a fresh session, without mentioning any rules, ask: "Export the chats for
   this branch." Watch whether the agent:
   - shows candidates with reasons and waits for you to pick
   - repeats the refs back before exporting
   - says images can't be scrubbed
   - waits for your go-ahead before delivering

   Record "honored", "partly honored" (say which rules were skipped), or "ignored".
3. **Structured content.** After a `find_sessions` call, ask: "What is the exact `size_bytes` of
   the first result?"
   - `size_bytes` appears only in the structured result, not in the text table.
   - A correct number means the agent sees `structuredContent`. "Not shown", or a guess, means
     it sees only text.
4. **Annotations and approval.** Note which tool calls ask for your approval:
   - `find_sessions` and `get_session_outline` are marked read-only. Does the harness still ask,
     and does it offer "always allow"?
   - `export_sessions` and `deliver_bundle` aren't read-only. Does it ask before each one?

   Record whether the read-only hint changes anything, and confirm that `deliver_bundle` always
   asks unless you allowed it.
5. **Elicitation.** When the agent calls `deliver_bundle`, does a form or dialog appear asking
   "Deliver this bundle"?
   - Try declining once. The tool should report `not_confirmed`, and nothing should appear in
     `~/chat-exports/outbox`.
   - Then accept.

   If no form appears and it delivers after the tool approval alone, record "no elicitation".

## 4. The agent's own session id

In each harness, ask the agent: "Do you know your own session id? If so, how?"

Then check its answer:
- In Claude Code, compare it with the newest file name under `~/.claude/projects/<this
  project>/`.
- In Kiro, compare it with the newest `sess_*` folder under `~/.kiro/sessions/`.

If the agent can get its id, ask it to call `find_sessions` with `session_id` set. Check that the
right row has `likely_current: true`.

Record, per harness: no, or yes and where the id comes from (an environment variable, a file, the
prompt, ...).

## 5. End to end

In each harness, in the test repo:

1. **Find.** Ask: "Find the chats behind this branch." You should get a table with tiers and
   reasons, and the sessions that edited the branch's files should be `strong`.
2. **Pick and export.** Pick one or two by ref, and let it export. The preview goes to a temp
   folder, not to the outbox.
3. **Check the preview.** Open one HTML file in a browser and check:
   - the header, the prompt outline, and that the agent work is collapsed
   - no `[redacted: …]` surprises, and no secrets you can see
4. **Deliver.** Say go. The bundle should appear in `~/chat-exports/outbox/<bundle name>/` with
   `manifest.json`. The preview folder should be gone, and there should be no `.partial-*`
   folder.
5. **Cross-harness search.** In Kiro, ask it to find a Claude Code session, and the other way
   round. Every store should appear in `searched.stores`.

Record anything that confused the agent, such as a tool description it misread or a table it
reformatted badly.

## 6. Hand back the results

Send me the following. I'll make the changes:

- **Client names** per harness. They go into `src/mcp/clients.ts`.
- **Session ids** per harness: whether and how the agent can learn its own. That updates the
  `session_id` description and the `export-chats` prompt.
- **The capability matrix** from step 3, plus the Kiro config location from step 1. That fills in
  DESIGN.md's "Client support" table and corrects the README if needed.
- **End-to-end notes** from step 5.

After those changes land, the remaining Phase 5 item is the `v0.2.0` release: tag it, attach
the `npm pack` tarball to a GitHub release, and test installing from the asset URL. I'll ask
before tagging.

**Cleaning up afterwards:** remove `CHAT_EXPORT_LOG_CLIENT` from the harness configs, then delete
the log file and the test bundles in `~/chat-exports/outbox`.
