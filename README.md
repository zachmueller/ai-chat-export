# ai-chat-export

Find, preview, and export your local AI coding-assistant sessions as self-contained HTML files.
You can do it from any MCP-capable harness, and it searches every other harness's sessions too.

It reads the sessions that Claude Code, Kiro IDE, and Kiro CLI keep on disk, so a Kiro session
can find and export the Claude Code sessions behind the same piece of work. Each export is one
HTML file per session. The files use inline CSS and images, make no network requests, and are
readable without JavaScript. Credentials are scrubbed before rendering. You pick what to keep on
a small review page in your browser, served from your own machine.

## Status

**Built, and waiting on checks in real harnesses before the first release (`v0.2.0`).** It has
three parts: a core library, a JSON-printing CLI, and an MCP server that any harness can launch.
The design is in [docs/DESIGN.md](docs/DESIGN.md), and the plan in
[docs/ROADMAP.md](docs/ROADMAP.md).

What it does:

1. **Find sessions** by text, by time, or by the change you're working on, across every
   harness's sessions on this machine. For a change, it ranks the sessions that edited your
   changed files or made your commits, and shows the evidence for each one.
2. **Export a preview.** Each likely session becomes a scrubbed HTML file, laid out user-first:
   your prompts stand out, and the agent's work is collapsed.
3. **Review it in your browser.** The agent gives you a link to a local page
   (`http://127.0.0.1:…`) listing every exported session. Open each one to read it in full, and
   uncheck any that shouldn't go out. Your choices are saved as you click.
4. **Deliver it,** once you tell the agent you're done, to a folder you configure. Only the
   sessions you kept are delivered. Any separate process can pick them up from there. This
   package never uploads anything itself.

## Install

The package is distributed from GitHub only, and needs Node 24 or later. Each release has a
prebuilt package attached. Install it globally:

```bash
npm install -g https://github.com/zachmueller/ai-chat-export/releases/download/v0.2.0/ai-chat-export-0.2.0.tgz
ai-chat-export version
```

Until `v0.2.0` is released, install from a clone:

```bash
git clone https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
npm install          # builds dist/
npm install -g .     # links the ai-chat-export command to this checkout
```

`npm install -g github:zachmueller/ai-chat-export` doesn't work. npm can't build a global git
install, so use the release package or a clone.

## Set up your harness

The easiest way to set up is to ask your agent to do it: open the project you want to use it in,
and paste the prompt for your harness into a new session there.

**Everything is scoped to that one project.**
- The MCP server is registered for that project only, never at the user level.
- The project gets its own config file, at
  `~/.config/ai-chat-export/projects/<project key>/config.toml` (see [Configure](#configure)).
- Only the package itself is installed once per machine, with npm. Repeat the prompt in each
  project where you want the tools.

**What the prompt has the agent do.**
- It finds Node 24, and registers the server with absolute paths, so the harness's own `PATH`
  can't pick an older Node.
- It checks that everything works.
- It asks before replacing anything or installing Node.

**Claude Code** (registers with `--scope local`: this project only, private to you, nothing
written into the repo)

```text
Set up the ai-chat-export MCP server for this project only. Never register it at the user level
or anywhere outside this project.

1. PROJECT is the absolute path of this project's root: `git rev-parse --show-toplevel`, or
   the current folder if this isn't a git repo (confirm that with me).
2. Node: ai-chat-export needs Node 24 or later. Check `node --version`. If it's older, look for
   a Node 24+ binary from a version manager (mise, nvm, fnm, volta) or Homebrew (`node@24`). If
   there isn't one, stop and ask me how I want to install Node 24; don't install it yourself.
   From here on, NODE is the absolute path to that Node 24+ binary, and NPM is the npm in the
   same folder.
3. Install the package with NPM, unless `NPM ls -g ai-chat-export` shows it's already there:
   - If the latest release at https://github.com/zachmueller/ai-chat-export/releases has an
     `ai-chat-export-<version>.tgz` asset, run `NPM install -g <that asset's URL>`.
   - Otherwise clone https://github.com/zachmueller/ai-chat-export.git into
     ~/.local/share/ai-chat-export (or `git pull` there if it already exists), then run
     `NPM install` and `NPM install -g .` in that folder.
   - Don't use `npm install -g github:...`: it can't build this package.
4. Set BIN to the absolute path of `dist/bin.js` in the installed package
   (`$(NPM root -g)/ai-chat-export/dist/bin.js`). Check it with `NODE BIN version`, then run
   `NODE BIN stores --project PROJECT`. Summarize the stores it found and their status, and
   note `config.path`: that's this project's own config file.
5. Register the server for this project only. From PROJECT, run
   `claude mcp add --scope local ai-chat-export -- NODE BIN mcp --project PROJECT`, with NODE,
   BIN and PROJECT as absolute paths.
   - Use --scope local only. Never use --scope user. Don't use --scope project either: that
     writes .mcp.json into the repo, with paths that only work on this machine.
   - First run `claude mcp get ai-chat-export`. If an entry already exists, show me its scope
     and settings and ask before changing anything. Never modify or remove a user-scoped entry.
6. Ask me whether I want a delivery folder for this project, where checked exports go for a
   publishing process to pick up. If yes, set `dir` under `[export]` in the file at
   `config.path` from step 4. Create the file and its folders if needed, and keep anything
   already in it. Never edit ~/.config/ai-chat-export/config.toml.
7. Tell me to start a new Claude Code session in this project (or check /mcp) so the server
   loads, and that I can then ask for things like "export the chats for my branch".
```

**Kiro IDE and Kiro CLI** (registers in the project's `.kiro/settings/mcp.json`, kept out of git
with `.git/info/exclude`; both apps read that file when they work in this project)

```text
Set up the ai-chat-export MCP server for this project only. Never register it at the user level
or anywhere outside this project. Work step by step, and show me each command or file change
before you make anything that changes my machine.

1. PROJECT is the absolute path of this project's root: `git rev-parse --show-toplevel`, or
   the current folder if this isn't a git repo (confirm that with me).
2. Node: ai-chat-export needs Node 24 or later. Check `node --version`. If it's older, look for
   a Node 24+ binary from a version manager (mise, nvm, fnm, volta) or Homebrew (`node@24`). If
   there isn't one, stop and ask me how I want to install Node 24; don't install it yourself.
   From here on, NODE is the absolute path to that Node 24+ binary, and NPM is the npm in the
   same folder.
3. Install the package with NPM, unless `NPM ls -g ai-chat-export` shows it's already there:
   - If the latest release at https://github.com/zachmueller/ai-chat-export/releases has an
     `ai-chat-export-<version>.tgz` asset, run `NPM install -g <that asset's URL>`.
   - Otherwise clone https://github.com/zachmueller/ai-chat-export.git into
     ~/.local/share/ai-chat-export (or `git pull` there if it already exists), then run
     `NPM install` and `NPM install -g .` in that folder.
   - Don't use `npm install -g github:...`: it can't build this package.
4. Set BIN to the absolute path of `dist/bin.js` in the installed package
   (`$(NPM root -g)/ai-chat-export/dist/bin.js`). Check it with `NODE BIN version`, then run
   `NODE BIN stores --project PROJECT`. Summarize the stores it found and their status, and
   note `config.path`: that's this project's own config file.
5. Register the server in this project's workspace config, PROJECT/.kiro/settings/mcp.json, and
   nowhere else. Never edit ~/.kiro/settings/mcp.json.
   - Create the file as {"mcpServers": {}} if it doesn't exist.
   - Add this entry under "mcpServers", with NODE, BIN and PROJECT as absolute paths:
     "ai-chat-export": {"command": "NODE", "args": ["BIN", "mcp", "--project", "PROJECT"]}
   - Keep every other server exactly as it is. If an ai-chat-export entry already exists, show
     it to me and ask before replacing it.
   - After writing, check the file is still valid JSON.
   - Keep the file out of git, because it holds paths that only work on this machine. If
     PROJECT is a git repo:
     - Check whether git already tracks it with
       `git ls-files --error-unmatch .kiro/settings/mcp.json`. If it does, stop and ask me.
     - Otherwise, add the line `.kiro/settings/mcp.json` to the file that
       `git rev-parse --git-path info/exclude` prints, unless that line is already there.
     - Don't edit .gitignore.
6. Ask me whether I want a delivery folder for this project, where checked exports go for a
   publishing process to pick up. If yes, set `dir` under `[export]` in the file at
   `config.path` from step 4. Create the file and its folders if needed, and keep anything
   already in it. Never edit ~/.config/ai-chat-export/config.toml.
7. Tell me how to load the server: in Kiro IDE, with this project open, reconnect it from the
   MCP panel (or restart the IDE); in Kiro CLI, start a new chat from PROJECT and check that
   /mcp lists it. Then I can ask for things like "export the chats for my branch".
```

**Any other MCP-capable harness.** Use the Claude Code prompt, but replace step 5 with:
"Register a stdio MCP server named ai-chat-export in this harness's project-level (workspace)
MCP config for PROJECT only, with command NODE and arguments [BIN, "mcp", "--project",
PROJECT]. Keep it out of git with `.git/info/exclude`. Keep other servers as they are, and ask
before replacing an existing ai-chat-export entry. If this harness has no project-level MCP
config, stop and tell me; never register it at the user level."

**Doing it by hand.** Install as in [Install](#install). Then register a stdio server named
`ai-chat-export` for the project, with command `/path/to/node24/bin/node` and args
`["<npm root -g>/ai-chat-export/dist/bin.js", "mcp", "--project", "/abs/path/to/project"]`:
- Claude Code: `claude mcp add --scope local ...`, run from the project.
- Kiro: `<project>/.kiro/settings/mcp.json`, listed in `.git/info/exclude`.

If the harness finds an older Node, the server exits with a message saying so on stderr.

**Using it.** Ask your agent to "export the chats for my branch" or "find yesterday's Kiro chat
about the parser". In clients that show MCP prompts, the `export-chats` prompt walks through the
whole workflow. The agent shows you candidates with their reasons and exports the likely ones as
a preview. It gives you a review page link, where you read each session and uncheck any you
don't want. When you tell it you're done, it repeats back what you kept, and delivers only after
you say so.

Without a harness, `ai-chat-export review BUNDLE_DIR` serves the same page for a bundle made
with `ai-chat-export export`, and `ai-chat-export deliver BUNDLE_DIR` delivers what you kept.

## Configure

No configuration is needed: every default store that exists is searched. These are
`~/.claude/projects`, `~/.kiro/sessions`, and `~/.kiro/sessions/cli`.

**Where the config file lives.** Each project set up with the prompts above has its own optional
config file, at `~/.config/ai-chat-export/projects/<project key>/config.toml`.
- The project key is the project's absolute path with `/` replaced by `-`, the way Claude Code
  names its project folders. For example, `/Users/me/src/app` becomes `-Users-me-src-app`.
- The server finds the file through `--project`. If it doesn't exist, the defaults apply; there's
  no fallback to a shared file.
- `ai-chat-export stores --project <dir>` prints the exact path as `config.path`, and shows any
  problems with the file.
- Without `--project`, the lookup is `--config PATH`, then `CHAT_EXPORT_CONFIG`, then
  `~/.config/ai-chat-export/config.toml`.

```toml
[[store]]                     # a second Claude Code profile
name   = "claude-work"
format = "claude-code"
root   = "~/.claude-work/projects"

[[store]]                     # turn a default store off
name    = "kiro-cli-v2"
enabled = false

[scrub]                       # extra redaction rules on top of the built-in credential rules
patterns = [{ name = "internal-token", regex = "itk_[A-Za-z0-9]{32}" }]

[export]
dir = "~/chat-exports/outbox" # where checked previews are delivered for a publisher to pick up
```

Problems are warnings: a bad config never stops the tool. The full reference is in
[docs/DESIGN.md](docs/DESIGN.md#stores-and-configuration).

## Develop

```bash
git clone https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
npm install          # installs dev dependencies and builds dist/
npm test
npm run lint
```

## Looking for the macOS app?

v1 was a SwiftUI app for Claude Code. It's preserved at the tag
[`macos-app-v0.1.0`](https://github.com/zachmueller/ai-chat-export/releases/tag/macos-app-v0.1.0).
It gets no further updates.

You build it yourself from source. You need macOS 14 or later and Apple's Command Line Tools.
Xcode isn't required.

```bash
xcode-select --install          # skip if you already have Swift (`swift --version`)
git clone --branch macos-app-v0.1.0 https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
scripts/install.sh
```

- Git warns that the checkout is in "detached HEAD" state. That's expected, since you're
  building a fixed release.
- This installs `~/Applications/AI Chat Export.app`. Open it from Spotlight or Launchpad.
- `scripts/install.sh --system` installs to `/Applications` instead, and `--uninstall` removes
  the app.
- The app is ad-hoc signed and not notarized, so build it on each Mac rather than copying the
  `.app`. A copied or downloaded copy is quarantined.

## Privacy

Everything runs locally. The package makes no outbound network calls, and the MCP server talks
to its harness over stdio only. The review page is served on `127.0.0.1` only, while the chat
that exported it is open, and refuses requests from other sites. Transcripts contain private code
and prompts, so real transcripts and exported HTML must never be committed. Test fixtures are
small, and either hand-written or scrubbed.

## License

[MIT](LICENSE)
