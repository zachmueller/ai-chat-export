# Setup

ai-chat-export runs as an MCP server that your harness (Claude Code, Kiro IDE, Kiro CLI, or any
other MCP client) launches on demand. Setting it up takes two steps:

1. Install the package once per machine, with npm.
2. Register the server in each project where you want the tools. Registration is always
   per project, never at the user level.

The quickest way is to let your agent do both: see
[Set up with your agent](#set-up-with-your-agent).

## Requirements

- macOS or Linux. Windows isn't tested.
- Node 24 or later. A harness launches the server with its own `PATH`, which may find an older
  `node`, so the setup registers the absolute path of a Node 24 binary. If an older Node does
  start the server, it exits with a message saying so on stderr.
- Git, for searching by the change you're working on.

## Install

You install it by cloning the repo and building it. There are no prebuilt packages, and it isn't
on the npm registry.

```bash
git clone https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
npm install          # builds dist/
npm install -g .     # links the ai-chat-export command to this checkout
ai-chat-export version
```

- Keep the checkout. The global command is a link to it, not a copy.
- `npm install -g github:zachmueller/ai-chat-export` doesn't work, because npm can't build a
  global git install.

## Set up with your agent

Open the project you want to use it in, and paste the prompt for your harness into a new session
there.

**Everything is scoped to that one project.**
- The MCP server is registered for that project only, never at the user level.
- The project gets its own config file, at
  `~/.config/ai-chat-export/projects/<project key>/config.toml` (see
  [Configuration](configuration.md#where-the-config-file-lives)).
- Only the package itself is installed once per machine. Repeat the prompt in each project where
  you want the tools.

**What the prompt has the agent do.**
- It finds Node 24, and registers the server with absolute paths, so the harness's own `PATH`
  can't pick an older Node.
- It checks that everything works.
- It asks before replacing anything or installing Node.

### Claude Code

Registers with `--scope local`: this project only, private to you, and nothing written into the
repo.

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
   - Clone https://github.com/zachmueller/ai-chat-export.git into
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

### Kiro IDE and Kiro CLI

Registers in the project's `.kiro/settings/mcp.json`, kept out of git with `.git/info/exclude`.
Both apps read that file when they work in this project. Kiro IDE reads it only once you've
trusted the workspace.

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
   - Clone https://github.com/zachmueller/ai-chat-export.git into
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
7. Tell me how to load the server: in Kiro IDE, with this project open and its workspace
   trusted, reconnect it from the MCP panel (or restart the IDE); in Kiro CLI, start a new chat
   from PROJECT and check that /mcp lists it. Then I can ask for things like "export the chats
   for my branch".
8. For Kiro CLI, run `kiro-cli mcp list` from PROJECT and check that ai-chat-export is listed
   under the agent I chat with by default. If it's listed only under kiro_default, tell me that
   my default agent doesn't load this project's servers, and that
   `kiro-cli chat --agent kiro_default` does. Don't edit any agent's config.
```

#### If Kiro doesn't load the server

**Kiro IDE: trust the workspace.** The IDE ignores a project's `.kiro/settings/mcp.json` until
you trust the workspace, and it may not ask. Run **Workspaces: Manage Workspace Trust** from the
Command Palette and choose Trust. The MCP panel then lists `ai-chat-export`.

**Kiro CLI: check your agent.** The CLI loads the file for its built-in agent, `kiro_default`.
A custom agent is different:

- It loads the file when its config says `"includeMcpJson": true` (or
  `"useLegacyMcpJson": true` in older configs).
- It never loads it when its config sets either one to `false`.
- When its config sets neither, only the v3 engine loads it.

`kiro-cli mcp list`, run from the project, shows which agents have the server.

If your default agent is one of those, pick one of these:

- Start the chat with the built-in agent: `kiro-cli chat --agent kiro_default`.
- Use an agent that sets `"includeMcpJson": true`. If the agent is managed for you, make your
  own instead of editing it.

### Any other MCP-capable harness

Use the Claude Code prompt, but replace step 5 with:

```text
5. Register a stdio MCP server named ai-chat-export in this harness's project-level (workspace)
   MCP config for PROJECT only, with command NODE and arguments [BIN, "mcp", "--project",
   PROJECT]. Keep it out of git with `.git/info/exclude`. Keep other servers as they are, and
   ask before replacing an existing ai-chat-export entry. If this harness has no project-level
   MCP config, stop and tell me; never register it at the user level.
```

## Set up by hand

1. [Install](#install) the package.
2. Find the three absolute paths you need:
   - NODE: your Node 24 binary, for example from `mise which node` or `which node`
   - BIN: the entry point, `$(npm root -g)/ai-chat-export/dist/bin.js`
   - PROJECT: the project's root folder
3. Register a stdio server named `ai-chat-export` for the project, with NODE as the command and
   `[BIN, "mcp", "--project", PROJECT]` as the args.
   - **Claude Code:** run this from the project:

     ```bash
     claude mcp add --scope local ai-chat-export -- NODE BIN mcp --project PROJECT
     ```

   - **Kiro:** add the entry under `mcpServers` in `<project>/.kiro/settings/mcp.json`, and list
     that file in `.git/info/exclude`.
4. Optionally, set a delivery folder in the project's config file. `ai-chat-export stores
   --project PROJECT` prints its path as `config.path`. See
   [Configuration](configuration.md).

## Check that it works

- `ai-chat-export stores --project <project>` lists the stores it found, with `ok`, `missing`,
  or `disabled` for each, and any config warnings.
- In the harness, start a new session in the project. Claude Code and Kiro CLI list the server
  under `/mcp`, and Kiro IDE shows it in the MCP panel. It has five tools: `find_sessions`,
  `get_session_outline`, `export_sessions`, `get_review`, and `deliver_bundle`. If Kiro CLI
  doesn't list it, see [If Kiro doesn't load the server](#if-kiro-doesnt-load-the-server).
- Ask the agent "use find_sessions to list my sessions from today".

Then see [Using ai-chat-export](usage.md).

## Update

Run `git pull`, then `npm install`, in the checkout. The global link already points at it.

The registered paths don't change, so there's nothing to redo in the harness. Start a new
session so it relaunches the server.

## Remove

- **Claude Code:** `claude mcp remove --scope local ai-chat-export`, run from the project.
- **Kiro:** delete the `ai-chat-export` entry from `<project>/.kiro/settings/mcp.json`.
- **The package:** `npm uninstall -g ai-chat-export`.
- **Settings:** delete the project's folder under `~/.config/ai-chat-export/projects/`, and the
  index cache at `~/.cache/ai-chat-export/`.
