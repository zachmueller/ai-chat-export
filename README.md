# ai-chat-export

Find, preview, and export your local AI coding-assistant sessions as self-contained HTML files.
You can do it from any MCP-capable harness, and it searches every other harness's sessions too.

It reads the sessions that Claude Code, Kiro IDE, and Kiro CLI keep on disk, so a Kiro session
can find and export the Claude Code sessions behind the same piece of work. Each export is one
HTML file per session. The files use inline CSS and images, make no network requests, and are
readable without JavaScript. Credentials are scrubbed before rendering. You pick what to keep on
a small review page in your browser, served from your own machine.

## How it works

1. **Find sessions** by text, by time, or by the change you're working on, across every
   harness's sessions on this machine. For a change, it ranks the sessions that edited your
   changed files or made your commits, and shows the evidence for each one.
2. **Export a preview.** Each likely session becomes a scrubbed HTML file, laid out user-first:
   your prompts stand out, and the agent's work is collapsed.
3. **Review it in your browser.** The agent gives you a link to a local page
   (`http://127.0.0.1:…`) listing every exported session. Open each one to read it in full, and
   uncheck any that shouldn't go out.
4. **Deliver it,** once you tell the agent you're done, to a folder you configure. Only the
   sessions you kept are delivered, and any separate process can pick them up from there. This
   package never uploads anything itself.

## Quick start

You need Node 24 or later, on macOS or Linux.

1. Open the project you want to use it in, in Claude Code, Kiro IDE, or Kiro CLI.
2. Paste the setup prompt for your harness from [docs/setup.md](docs/setup.md) into a new
   session. The agent installs the package, registers the server for that project only, and
   checks that it works.
3. Start a new session, and ask for something like "export the chats for my branch" or "find
   yesterday's Kiro chat about the parser".

To install and register it yourself instead, see [Set up by hand](docs/setup.md#set-up-by-hand).

## Documentation

**Using it**
- [Setup](docs/setup.md): install, register the server in your harness, update, and remove.
- [Using ai-chat-export](docs/usage.md): the workflow, the review page, and what an export looks
  like.
- [How search works](docs/search.md): filters, dates, change signals, tiers, and what the reasons
  mean.
- [Configuration](docs/configuration.md): extra stores, search defaults, the delivery folder, and
  scrub patterns.
- [Privacy and security](docs/privacy.md): what's scrubbed and what isn't, and how the exports and
  the review page are locked down.

**Reference**
- [CLI reference](docs/cli.md): every command and option.
- [MCP reference](docs/mcp.md): the tools, their results and errors, and notes per harness.
- [Bundle format](docs/bundles.md): the manifest and how to verify a bundle, for whatever
  publishes them.

**Contributing**
- [Internals](docs/internals.md): architecture, the normalized model, testing, and design
  decisions.
- [Transcript formats](docs/transcript-formats.md): the on-disk formats and parsing rules.
- [Planned changes](docs/planned.md): what's designed but not built yet.

## Privacy

Everything runs locally. The package makes no outbound network calls, and the MCP server talks
to its harness over stdio only. The review page is served on `127.0.0.1` only, while the chat
that exported it is open, and refuses requests from other sites. Redaction covers credentials,
not everything confidential, and images can't be scrubbed, so read each session before you keep
it. See [Privacy and security](docs/privacy.md).

## Develop

```bash
git clone https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
npm install          # installs dev dependencies and builds dist/
npm test
npm run lint
npm run test:e2e     # browser tests; run `npx playwright install chromium firefox webkit` once
```

Real transcripts contain private code and prompts, so never commit them or exported HTML. Test
fixtures are small, and either hand-written or scrubbed. See [Internals](docs/internals.md).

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

## License

[MIT](LICENSE)
