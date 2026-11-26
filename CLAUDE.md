# ai-chat-export: agent guide

A native macOS SwiftUI app that exports local AI-assistant transcripts (Claude Code first) to
self-contained HTML. Read these before making changes:

- [docs/DESIGN.md](docs/DESIGN.md) is the source of truth for architecture, the normalized model,
  Claude Code format notes and parsing rules, HTML and image rules, and the decision log.
- [docs/ROADMAP.md](docs/ROADMAP.md) is the phased plan. Check items off as they land.
- [docs/MCP-PIVOT.md](docs/MCP-PIVOT.md) is the agreed spec for replacing the macOS app with a
  TypeScript MCP server. Where it conflicts with the two docs above, it wins. Its content moves
  into them during the pivot.

## Rules

- **Core and UI stay separate.** All parsing, indexing, and rendering logic goes in the
  `ChatExportCore` package, which has no SwiftUI or AppKit imports except ImageIO and
  CoreGraphics for images. The app target is thin UI.
- **Tolerate format drift.** The Claude Code transcript format is private and changes between
  versions. Unknown record types and fields are ignored, and malformed lines are skipped. When you
  find a new shape, update DESIGN.md "Claude Code transcript format" and add a fixture.
- **Privacy.** No network calls. Never commit real transcripts or exported HTML. Fixtures under
  `Tests/**/Fixtures/` are hand-written or scrubbed.
- **Self-contained output.** Exported HTML must make zero external requests and be readable
  without JavaScript.
- **Escape everything.** Transcript text is untrusted, so raw HTML in it must never reach the
  output unescaped.
- Keep DESIGN.md's decision log up to date when a design choice changes.

## Commands

SwiftPM only, with no Xcode project (Command Line Tools are enough).

```bash
swift build                # build core and app
swift test                 # core unit tests (Swift Testing)
swift run AIChatExport     # run the app unbundled
scripts/bundle.sh          # release build → build/AI Chat Export.app (ad-hoc signed)
scripts/install.sh         # bundle, then install to ~/Applications for Spotlight (--system, --uninstall)
```

- Tests use **Swift Testing** (`import Testing`, `@Test`, `#expect`). XCTest isn't available
  without Xcode.
- The linker warnings about `/Library/Developer/CommandLineTools/Developer/...` search paths not
  being found come from the Command Line Tools install. They're harmless, so ignore them.
- Don't use `@State`, `@Entry`, or `@Animatable` in the app. In this SDK they're SwiftUI macros
  whose plugin ships only with Xcode, so the build fails with "plugin for module 'SwiftUIMacros'
  not found". See DESIGN.md "App UI".
- Keep the `-plugin-path` workaround in `Package.swift`. Without it, test builds fail
  intermittently with "plugin for module 'TestingMacros' not found".
- `CHAT_EXPORT_REAL_DATA=1 swift test --filter RealData` indexes, parses, and renders the real
  `~/.claude/projects` and prints counts and timings. Never make it print titles, prompts, or
  HTML, including in `#expect` failure messages, which print the values they compare.
- `CHAT_EXPORT_UPDATE_GOLDEN=1 swift test` rewrites `Tests/ChatExportCoreTests/Expected/*.html`.
  Review the diff before committing.

## Reference

- Visual and structural reference for the HTML output is Notor's exporter:
  `/Volumes/workplace/notor/src/export/html-exporter.ts`. It's TypeScript, so port it rather than
  import it.
- Real transcripts for manual testing are in `~/.claude/projects/`. Read them, never copy them in.
