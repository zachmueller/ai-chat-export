# ai-chat-export

Find, preview, and export your local AI coding-assistant sessions as self-contained HTML files.
You can do it from any MCP-capable harness, and it searches every other harness's sessions too.

It reads the sessions that Claude Code, Kiro IDE, and Kiro CLI keep on disk, so a Kiro session
can find and export the Claude Code sessions behind the same piece of work. Each export is one
HTML file per session. The files use inline CSS and images, make no network requests, and are
readable without JavaScript. Credentials are scrubbed before rendering.

## Status

**Under construction.** This is the TypeScript rewrite. It has three parts: a core library, a
JSON-printing CLI, and an MCP server.

- The core is ported: the Claude Code and Kiro parsers, credential scrubbing, the HTML renderer,
  and preview bundles.
- The CLI can already do the following:
  - search sessions: `ai-chat-export find --query "parser"`, or `find --change` for the
    sessions behind your current branch, with the evidence for each
  - outline one session: `ai-chat-export outline REF`
  - export a preview bundle: `ai-chat-export export REF ...`
  - smoke-test every local session: `ai-chat-export smoke`
- Stores are found automatically. An optional config file adds or overrides stores, adds scrub
  patterns, and sets the delivery directory (see [Configure](#configure)).
- The MCP server comes next (see [docs/ROADMAP.md](docs/ROADMAP.md)).

The design is in [docs/DESIGN.md](docs/DESIGN.md).

What it will do:

1. **Find sessions.** You can search by text, by time, or by the change you're working on. For a
   change, it ranks the sessions that edited your changed files or made your commits, and shows
   the evidence for each one.
2. **Export a preview.** Each session you pick becomes a scrubbed HTML file, laid out user-first:
   your prompts stand out, and the agent's work is collapsed.
3. **Deliver it,** once you've checked the preview, to a folder you configure. Any separate
   process can pick it up from there. This package never uploads anything itself.

## Install

The package is distributed from GitHub only, and needs Node 24 or later. There's no release of
the TypeScript version yet. Once `v0.2.0` is tagged:

```bash
npm install -g github:zachmueller/ai-chat-export#v0.2.0
ai-chat-export version
```

Setup snippets for Claude Code, Kiro IDE, and Kiro CLI will arrive with the MCP server. Every
harness will launch the same command, `ai-chat-export mcp`.

## Configure

No configuration is needed: every default store that exists is searched. These are
`~/.claude/projects`, `~/.kiro/sessions`, and `~/.kiro/sessions/cli`.

To change that, create `~/.config/ai-chat-export/config.toml`. You can also point
`CHAT_EXPORT_CONFIG` or `--config` somewhere else. Every harness then reads the same file.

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

`ai-chat-export stores` shows the stores it resolved, and any problems with the file. Problems
are warnings: a bad config never stops the tool. The full reference is in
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

Everything runs locally. The package makes no network calls, and the MCP server talks to its
harness over stdio only. Transcripts contain private code and prompts, so real transcripts and
exported HTML must never be committed. Test fixtures are small, and either hand-written or
scrubbed.

## License

[MIT](LICENSE)
