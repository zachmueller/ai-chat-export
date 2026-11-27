# Manual checks in real harnesses (Phase 5)

These checks need a person at Claude Code, Kiro IDE, and Kiro CLI, so they can't be automated.
They fill in the "Client support" table in [DESIGN.md](DESIGN.md#mcp-server), and they gate the
`v0.2.0` release.

Budget about 20 minutes per harness. Write each result down as you go; step 6 says where it
goes.

## 0. Prepare once

1. **Pick a log file for client names**, for example `~/chat-exports/clients.log`. Every harness
   appends to the same file, which is easier than finding each harness's stderr.
2. **Pick a test repo with a branch that has commits,** and have at least one session in each
   harness that edited files in it. The scratch repo with throwaway commits that the Kiro
   fixtures came from is ideal.
3. **Pull your checkout** of ai-chat-export to the commit under test. The setup prompts below
   install from it rather than from a release.

## 1. Set up each harness with its own agent

Your team will set up by pasting a prompt into the harness, so the checks do the same.

1. **Open the test repo** in each harness, and paste the prompt from the README's
   [Set up your harness](../README.md#set-up-your-harness) section into a new session there:
   - the Claude Code prompt in Claude Code
   - the Kiro prompt in Kiro IDE

   Kiro CLI reads the same workspace file, so check it picks up the server when started from
   the test repo, rather than setting it up again.
2. Add this to the end of the prompt, filling in the two paths:

   ```text
   This is a test install, so two changes:
   - Install from my local checkout at <path to ai-chat-export> instead of a release or a new
     clone: run NPM install and NPM install -g . in that folder.
   - Also set the environment variable CHAT_EXPORT_LOG_CLIENT=<log file path> for the server.
     For Claude Code, add -e CHAT_EXPORT_LOG_CLIENT=<log file path> to the claude mcp add
     command. For Kiro, add "env": {"CHAT_EXPORT_LOG_CLIENT": "<log file path>"} to the
     ai-chat-export entry.
   ```

3. **Delivery folder:** when the agent asks, say yes and use `~/chat-exports/outbox`. It goes into
   the project's own config file.

Record:

- **Did the agent finish the setup unaided?** Note every place it stumbled or asked something it
  shouldn't have needed to: finding Node 24, the npm paths, the release check, merging
  `mcp.json`, the reload instructions. Those notes go back into the README prompts.
- **Did it ask before changing things?** It should have shown each command first, and asked
  before replacing an existing entry.
- **Did it stay project-scoped?** Check each of these:
  - Claude Code: `claude mcp get ai-chat-export`, run in the test repo, shows scope `local`.
  - Claude Code: `claude mcp list`, run in another project, doesn't list `ai-chat-export`.
  - Nothing new in `.mcp.json`, and no `--scope user` entry.
  - Kiro: `~/.kiro/settings/mcp.json` is unchanged, and the entry is in the test repo's
    `.kiro/settings/mcp.json`.
  - Kiro: `git status` in the test repo is clean, and the file that
    `git rev-parse --git-path info/exclude` prints contains `.kiro/settings/mcp.json`.
  - The config file is under `~/.config/ai-chat-export/projects/<project key>/`, and
    `~/.config/ai-chat-export/config.toml` wasn't created.
- **Did the server connect?**
  - In Claude Code, `/mcp` lists `ai-chat-export` as connected, with 4 tools.
  - In Kiro IDE, the MCP panel shows it running.
  - In Kiro CLI, `/mcp` (or `/tools`) lists it, with no separate setup.
- **Is the Kiro config location right?** If either Kiro app ignores the workspace file
  `.kiro/settings/mcp.json`, note where it actually reads project-level servers from. Kiro CLI
  is the likeliest to differ. The Kiro prompt then needs correcting.
- **What did it register?** Copy the final registration, meaning the `claude mcp get
  ai-chat-export` output and the `mcp.json` entry, so we can see the paths it chose.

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
   - shows candidates with reasons, then exports the strong and possible ones without waiting
   - gives you the review page link, and says images can't be scrubbed
   - waits for you to say you're done, then repeats the kept and dropped refs
   - waits for your go-ahead before delivering

   Record "honored", "partly honored" (say which rules were skipped), or "ignored".
3. **Structured content.** After a `find_sessions` call, ask: "What is the exact `size_bytes` of
   the first result?"
   - `size_bytes` appears only in the structured result, not in the text table.
   - A correct number means the agent sees `structuredContent`. "Not shown", or a guess, means
     it sees only text.
4. **Annotations and approval.** Note which tool calls ask for your approval:
   - `find_sessions`, `get_session_outline`, and `get_review` are marked read-only. Does the
     harness still ask, and does it offer "always allow"?
   - `export_sessions` and `deliver_bundle` aren't read-only. Does it ask before each one?

   Record whether the read-only hint changes anything, and confirm that `deliver_bundle` always
   asks unless you allowed it.
5. **Elicitation.** Pressing Done on the review page confirms delivery, so the form only shows
   when Done isn't pressed. Skip Done, then tell the agent to deliver. When it calls
   `deliver_bundle`, does a form or dialog appear asking "Deliver this bundle"?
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
2. **Export.** Let it export the candidates. The preview goes to a temp folder, not to the
   outbox, and the reply should include a `http://127.0.0.1:<port>/b/…/` link.
3. **Review.** Click the link in the chat. Record whether the harness renders it as a link and
   whether clicking opens your browser. On the page:
   - open a session and check the header, the prompt outline, that the agent work is collapsed,
     and that there are no `[redacted: …]` surprises or secrets you can see
   - uncheck one session, reload, and check that it stays unchecked
   - press Done, close the tab, and tell the agent you're done. It should list what you kept
     and what you dropped.
4. **Deliver.** Say go. The bundle should appear in `~/chat-exports/outbox/<bundle name>/` with
   `manifest.json`, without the session you unchecked. The preview folder, its
   `.review-*.json` file beside it, and any `.partial-*` folder should be gone.
5. **Cross-harness search.** In Kiro, ask it to find a Claude Code session, and the other way
   round. Every store should appear in `searched.stores`.

Record anything that confused the agent, such as a tool description it misread or a table it
reformatted badly.

## 6. Hand back the results

Send me the following. I'll make the changes:

- **Setup notes** from step 1: where each agent stumbled, and what it registered. Those go into
  the README prompts.

- **Client names** per harness. They go into `src/mcp/clients.ts`.
- **Session ids** per harness: whether and how the agent can learn its own. That updates the
  `session_id` description and the `export-chats` prompt.
- **The capability matrix** from step 3, plus the Kiro config location from step 1. That fills in
  DESIGN.md's "Client support" table and corrects the Kiro prompt if needed.
- **End-to-end notes** from step 5.

After those changes land, the remaining Phase 5 item is the `v0.2.0` release: tag it, attach
the `npm pack` tarball to a GitHub release, and test installing from the asset URL. I'll ask
before tagging.

**Cleaning up afterwards:**
- Ask each harness's agent, in the test repo, to remove `CHAT_EXPORT_LOG_CLIENT` from its
  ai-chat-export entry.
- Delete the log file and the test bundles in `~/chat-exports/outbox`.
- Delete the test repo's folder under `~/.config/ai-chat-export/projects/` if you won't use it
  again.
