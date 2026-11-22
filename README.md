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

v1 is complete (roadmap Phases 0–5). Build the app with `scripts/bundle.sh`, which writes
`build/AI Chat Export.app`. The design and plan are in:

- [docs/ROADMAP.md](docs/ROADMAP.md) lists the phased plan and checklists.
- [docs/DESIGN.md](docs/DESIGN.md) covers architecture, the data model, Claude Code transcript
  format notes, and HTML output rules.

## Stack

SwiftUI, macOS 14+, built with SwiftPM alone (no Xcode project). The only dependency beyond Apple
frameworks is Apple's [swift-markdown](https://github.com/swiftlang/swift-markdown).

## Privacy

Everything runs locally. The app makes no network calls. Transcripts contain private code and
prompts, so real transcripts must never be committed. Test fixtures are small and hand-written or
scrubbed.

## License

[MIT](LICENSE)
