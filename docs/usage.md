# Using ai-chat-export

Once the server is [set up](setup.md), you work through your agent. You say which chats you
want, and the agent finds them, exports a preview, and gives you a link to review it in your
browser. Nothing leaves the preview until you've reviewed it and told the agent to deliver.

## The workflow

1. **Ask.** For example:
   - "Export the chats for my branch."
   - "Find yesterday's Kiro chat about the parser."
   - "Export the sessions where I worked on the release notes last week."

   In clients that show MCP prompts, the `export-chats` prompt starts the same workflow. In
   Claude Code it's `/mcp__ai-chat-export__export-chats`.
2. **Candidates.** The agent searches every harness's sessions on this machine, not only its own
   harness's, and shows you the candidates. Each one has a ref such as `claude-code:0e75e567`
   and the reasons it matched, for example `edited 4 of 11 changed files: …`. See
   [How search works](search.md) for what the reasons and tiers mean.
3. **Preview.** The agent exports the strong and possible candidates as one preview, in a new
   temp folder. It asks you first only when the search is ambiguous.
4. **Review.** The agent gives you a link to a review page on your own machine
   (`http://127.0.0.1:<port>/b/<bundle>/`). Open each session, read it, and uncheck any that
   shouldn't go out. Then press **Done** and tell the agent you're done. Nothing can be
   delivered until you press it.
5. **Confirm.** The agent repeats back which sessions you kept and which you dropped.
6. **Deliver.** When you say go, the agent moves only the kept sessions into your delivery
   folder. Any separate process can pick them up from there. ai-chat-export never uploads
   anything itself.

If no delivery folder is configured, delivery fails with a message saying how to set one, and
the preview stays where it is. That suits purely local use: the preview folder already holds the
HTML files. See [Configuration](configuration.md#delivery-folder) to set one.

## The review page

The review page lists every session in the preview, each with a checkbox. All of them start
checked, since the export is already the agent's shortlist, and your job is to drop what doesn't
belong.

- Each row shows the title and ref, the harness, the start time, the file's size, and how many
  prompts, images, and redactions the session has.
- A title opens the exported HTML in a new tab, exactly as it will be delivered.
- Your choices are saved as you click, so a reload or a closed tab loses nothing.
- **Done** records that you've finished. Pressing it is your confirmation of the selection, and
  delivery is refused without it, whatever is said in chat. Changing any checkbox afterwards
  clears it, so press it again.
- The page works without JavaScript.

The link works while the chat that exported the preview is open, because the server runs inside
that chat's MCP server. If the link stops working, ask the agent for the review again: it serves
the preview again, at a new link unless the port is [set in the config](#on-a-remote-machine),
and your choices are still there.

### On a remote machine

When the harness runs on another machine, for example a Linux host you reach over SSH, the
review page listens on `127.0.0.1` there. To open it in your own browser, forward its port:

1. Set the port in the project's config on the remote machine:

   ```toml
   [review]
   port = 8377
   ```

   Start a new harness session afterwards, since the config is read at start.
2. Connect with the port forwarded, keeping the same number on both ends:

   ```bash
   ssh -L 8377:127.0.0.1:8377 <host>
   ```

   The page accepts only requests addressed to its own port, so a forward to another local
   port (`-L 9000:127.0.0.1:8377`) is refused.
3. Open the link the agent gives you.

Things to know:

- **Follow the link the agent gives each time,** not a saved one. If the configured port is
  taken, for example by a second harness session in the same project, the page starts on
  another port and the agent's result says so. Your forward of the configured port then won't
  reach it.
- **On a machine with other users,** someone else's process could take the port first. You'd
  then get the fallback warning, and the link the agent gives is still your own page.
- **`file_url` and "open the files directly"** point at the remote machine's disk, so they don't
  open in your browser. Use the review page.
- **An IDE's remote session** may forward ports itself. That hasn't been tested with the review
  page.

## What an export looks like

Each session becomes one HTML file. It opens in any browser, makes no network requests, and is
readable without JavaScript. Light and dark mode follow your system setting.

The layout puts what you directed first, for someone reviewing the work:

- **Header.** The title, then the harness, project, branch, date, models, cost, and number of
  prompts, where the harness recorded them. A preview made for a change also shows how the
  session overlaps the change's commits.
- **Prompt outline.** A numbered list of the first line of every prompt you typed, each linked to
  its place in the session. Under each prompt it lists your answers to the agent's questions and
  your plan decisions in the work that followed, such as `answered: YAML; Python` or
  `plan rejected: split it into two commits`. This is the quick way to skim.
- **Your prompts** are full width, prominent, and always expanded. That includes messages you
  sent while the agent was working, slash commands, pasted images, and IDE context such as an
  open file or a selection.
- **The agent's work** between two of your prompts is collapsed into one line, such as
  `Agent work · 23 tool calls · edited 4 files · 2 subagents · 6 min`. Open it to see the
  intermediate text, thinking, tool calls with their input and output, and subagents.
- **Your decisions inside the agent's work** are always shown, at the point you made them, in
  the same blue as your prompts:
  - **A question the agent asked you**, with every option it offered and its description, the
    ones you chose marked, then your answer, including anything you typed instead of picking.
    That covers Claude Code's question picker and Kiro's questions in spec mode. Elsewhere in
    Kiro the agent asks in plain text, and your reply is an ordinary prompt.
  - **A plan you approved or rejected** in Claude Code's plan mode, with the reason you typed.
    The plan itself is collapsed inside the card.
  - **A tool call you denied** at a permission prompt, with your reason when you gave one, and
    Kiro's "Always allow" and "Always deny" choices. A plain one-off "Allow" stays a small badge
    on the call.
- **The agent's final answer** in each loop is shown expanded, since that's what you read before
  replying. "Edited N files" shows above it.
- **Notices** such as compaction, interruptions, background task events, and approvals show
  where they happened.
- Long tool input and output keep the first 200 lines (at most 100,000 characters), with a note
  saying how much was cut.
- Times are in your local time zone.

Files are named `<store>_<yyyymmdd-HHMMSS>_<first 8 of session id>.html`, for example
`claude-code_20261120-091000_1a2b3c4d.html`.

### Export options

The agent can change these when it exports, or you can pass the CLI flags.

| Option | Default | CLI flag |
|---|---|---|
| Include thinking (collapsed) | on | `--no-thinking` |
| Include subagents (collapsed) | on | `--no-subagents` |
| Truncate long tool output | on | `--no-truncate` |
| Show API errors and retries | off | (MCP only: `include_system_notices`) |

## Without a harness

The CLI runs the same workflow from a terminal. Every command prints JSON.

```bash
ai-chat-export find --change --repo .                 # candidates for this branch
ai-chat-export export claude-code:0e75e567 kiro-v3:8d1f2a07 --change --repo .
ai-chat-export review /tmp/…/20261127-101500_sessions_3f9a     # prints {"url"}; Ctrl-C to stop
ai-chat-export deliver /tmp/…/20261127-101500_sessions_3f9a
```

See the [CLI reference](cli.md).

## What to keep in mind

- **Redaction covers credentials only.** Access keys, tokens, auth headers, cookies, JWTs, and
  private keys are scrubbed. Internal paths, code, hostnames, and command output stay in, unless
  you add your own [scrub patterns](configuration.md#scrub-patterns). Read each session before
  you keep it.
- **Images can't be scrubbed.** The review page shows each session's image count, so you can
  check them.
- **Sessions are exported whole.** There's no way to export part of a session.
- **Only the conversation as it ended is shown.** Branches you abandoned by rewinding or
  retrying are left out.
- **Kiro records no git branch,** so Kiro sessions never match on branch.

See [Privacy and security](privacy.md) for the details.
