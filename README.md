# ai-chat-export

A small native macOS app that turns local AI coding-assistant conversation transcripts into
self-contained HTML files you can open in any browser, archive, or share.

The first (and for now only) supported source is **Claude Code**, which keeps its transcripts under
`~/.claude/projects/`. The architecture leaves room for other tools later. That's why the name
isn't Claude-specific.

## What it does (v1 target)

1. Pick a Claude Code project. The list shows the project's real working directory, not the
   encoded folder name.
2. Browse that project's conversations by title, date, and first prompt. Filter them with a text
   search.
3. Select one or more conversations and export each to a single `.html` file with inline CSS and
   images, so it needs no network and no other files.
4. Set export options: include thinking, include subagent transcripts, and image size (scaled
   down by default, full size optional).

## Status

v1, the macOS app, is complete. The project is now moving to a TypeScript MCP server, which
will let any MCP-capable AI harness search and export sessions from every harness on the
machine. The plan is in [docs/MCP-PIVOT.md](docs/MCP-PIVOT.md). Until that work lands, `main`
still holds the macOS app. Afterwards, the app lives only at its release tag (see below).

- [docs/ROADMAP.md](docs/ROADMAP.md) lists the v1 phased plan and checklists.
- [docs/DESIGN.md](docs/DESIGN.md) covers architecture, the data model, Claude Code transcript
  format notes, and HTML output rules.

## Looking for the macOS app?

The SwiftUI app is preserved at the tag
[`macos-app-v0.1.0`](https://github.com/zachmueller/ai-chat-export/releases/tag/macos-app-v0.1.0).
The install steps below build it from that tag, so they keep working after `main` moves on.

## Install (macOS app)

You build it yourself from source. There's no prebuilt download. You need macOS 14 or later and
Apple's Command Line Tools. Xcode isn't required.

```bash
xcode-select --install          # skip if you already have Swift (`swift --version`)
git clone --branch macos-app-v0.1.0 https://github.com/zachmueller/ai-chat-export.git
cd ai-chat-export
scripts/install.sh
```

Git warns that the checkout is in "detached HEAD" state. That's expected, since you're building
a fixed release.

This builds a release copy of the app and installs it to `~/Applications/AI Chat Export.app`.
Then press ⌘Space, type "AI Chat Export", and press Return. The app also appears in Launchpad.

- **Reinstall:** run `scripts/install.sh` again. If the app is running, the script quits it
  before replacing it. The app gets no further updates.
- **Install for all users:** `scripts/install.sh --system` installs to `/Applications`
  instead. Your account needs write access to that folder (admin accounts have it by default).
- **Uninstall:** `scripts/install.sh --uninstall`.
- **Build without installing:** `scripts/bundle.sh` writes `build/AI Chat Export.app`.

The app is ad-hoc signed, not notarized. macOS doesn't block it because a copy you build
yourself isn't quarantined. If you copy the `.app` to another Mac (for example by AirDrop or as
a download), that Mac will quarantine it and refuse to open it. Build it on each Mac instead.

## Stack

SwiftUI, macOS 14+, built with SwiftPM alone (no Xcode project). The only dependency beyond Apple
frameworks is Apple's [swift-markdown](https://github.com/swiftlang/swift-markdown).

## Privacy

Everything runs locally. The app makes no network calls. Transcripts contain private code and
prompts, so real transcripts must never be committed. Test fixtures are small and hand-written or
scrubbed.

## License

[MIT](LICENSE)
