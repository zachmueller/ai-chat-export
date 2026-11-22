import CoreGraphics
import Foundation
import ImageIO
import Testing

@testable import ChatExportCore

// MARK: - Markdown

@Suite struct MarkdownHTMLTests {
    @Test func rendersGFM() {
        let html = MarkdownHTML.render("""
            # Title

            Some *em*, **strong**, ~~gone~~, and `code`.

            | a | b |
            |:--|--:|
            | 1 | 2 |

            - [x] done
            - [ ] todo

            ```swift
            let x = 1 < 2
            ```
            """)
        #expect(html.contains("<h1>Title</h1>"))
        #expect(html.contains("<em>em</em>, <strong>strong</strong>, <del>gone</del>, and <code>code</code>"))
        #expect(html.contains("<th style=\"text-align: left\">a</th><th style=\"text-align: right\">b</th>"))
        #expect(html.contains("<li><input type=\"checkbox\" disabled checked> done</li>"))
        #expect(html.contains("<pre><code class=\"language-swift\">let x = 1 &lt; 2\n</code></pre>"))
    }

    @Test func rawHTMLIsShownAsText() {
        let html = MarkdownHTML.render("<script>alert(1)</script>\n\nInline <img src=x onerror=alert(1)> and <b>bold</b>.")
        #expect(!html.contains("<script"))
        #expect(!html.contains("<img"))
        #expect(!html.contains("<b>"))
        #expect(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"))
        #expect(html.contains("&lt;img src=x onerror=alert(1)&gt;"))
    }

    @Test func linksAreAllowListed() {
        let html = MarkdownHTML.render("[ok](https://example.com/?a=1&b=\"2\") [bad](javascript:alert(1)) [file](/etc/passwd) <https://auto.example>")
        #expect(html.contains("<a href=\"https://example.com/?a=1&amp;b=&quot;2&quot;\" rel=\"noopener noreferrer\">ok</a>"))
        #expect(!html.contains("javascript:"))
        #expect(html.contains("bad"))
        #expect(!html.contains("href=\"/etc/passwd\""))
    }

    @Test func imagesNeverLoad() {
        let html = MarkdownHTML.render("![chart](https://example.com/chart.png) ![local](file:///tmp/x.png)")
        #expect(!html.contains("<img"))
        #expect(html.contains("<a href=\"https://example.com/chart.png\" rel=\"noopener noreferrer\">[image: chart]</a>"))
        #expect(html.contains("[image: local]"))
    }

    @Test func rawHTMLInTableCellsAndCodeLanguageIsEscaped() {
        let html = MarkdownHTML.render("""
            | x |
            |---|
            | <iframe src=evil> |

            ```"><script>
            body
            ```
            """)
        #expect(!html.contains("<iframe"))
        #expect(!html.contains("<script"))
        #expect(html.contains("<code class=\"language-script\">"))
    }
}

// MARK: - Renderer

@Suite struct HTMLRendererTests {
    static let renderer = HTMLRenderer(
        timeZone: TimeZone(identifier: "UTC")!, locale: Locale(identifier: "en_US_POSIX"))

    func parse(_ name: String, subagents: Bool = false) throws -> Conversation {
        let directory = TranscriptParserTests.directory
        return try TranscriptParser(
            subagentDirectory: subagents ? directory.appendingPathComponent("subagent/subagents") : nil
        ).parse(fileURL: directory.appendingPathComponent("\(name).jsonl"), id: name)
    }

    static let goldenFixtures: [(name: String, subagents: Bool)] = [
        ("basic", false), ("regroup", false), ("tools", false), ("subagent", true),
        ("compaction", false), ("slash", false),
    ]

    /// Golden snapshots in `Expected/`. Regenerate with `CHAT_EXPORT_UPDATE_GOLDEN=1 swift test`.
    @Test(arguments: goldenFixtures.map(\.name))
    func matchesGolden(_ name: String) throws {
        let subagents = Self.goldenFixtures.first { $0.name == name }?.subagents ?? false
        let html = Self.renderer.render(try parse(name, subagents: subagents))
        try assertSelfContained(html)

        let expectedURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("Expected/\(name).html")
        if ProcessInfo.processInfo.environment["CHAT_EXPORT_UPDATE_GOLDEN"] == "1" {
            try FileManager.default.createDirectory(
                at: expectedURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try html.write(to: expectedURL, atomically: true, encoding: .utf8)
            return
        }
        let expected = try String(contentsOf: expectedURL, encoding: .utf8)
        #expect(html == expected, "Rendered \(name) differs from Expected/\(name).html")
    }

    @Test func escapesHostileTranscriptContent() throws {
        let hostile = "</title><script>alert(1)</script>"
        let conversation = Conversation(
            id: "x\"><script>", title: hostile, cwd: "/tmp/<b>", models: ["<model>"],
            gitBranch: "<i>branch</i>",
            turns: [
                Turn(id: "1", role: .user, blocks: [.text(hostile), .slashCommand(name: "/<x>", args: "<y>", output: "<z>")]),
                Turn(id: "2", role: .assistant, model: "<m>", blocks: [
                    .thinking("<think>", durationMs: 2500),
                    .toolUse(ToolUse(
                        id: "t", name: "<Tool>", input: .object(["command": .string("</pre><script>x</script>")]),
                        result: ToolResult(toolUseID: "t", content: [.text("</pre><img src=x onerror=1>")], completions: [
                            TaskCompletion(taskID: "a", status: "<s>", summary: "<sum>", result: "<script>r</script>", timestamp: nil),
                        ]))),
                ]),
                Turn(id: "3", role: .system, blocks: [
                    .notice(.taskEvent, "<event>"), .notice(.interrupted, "[<int>]"),
                    .compaction(summary: "<script>s</script>", trigger: "<t>"),
                ]),
            ])
        let html = Self.renderer.render(conversation)
        try assertSelfContained(html)
        #expect(!html.contains("<script"))
        #expect(!html.contains("<img src=x"))
        #expect(html.contains("<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>"))
        #expect(html.contains("&lt;/pre&gt;&lt;script&gt;x&lt;/script&gt;"))
    }

    @Test func optionsControlThinkingSubagentsAndNotices() throws {
        let subagentConversation = try parse("subagent", subagents: true)
        let noise = try parse("noise")
        let thinking = Conversation(id: "t", title: "t", turns: [
            Turn(id: "1", role: .assistant, blocks: [.thinking("", durationMs: 4200), .thinking("Visible plan", durationMs: 800), .text("Answer")]),
        ])

        let defaults = Self.renderer
        #expect(defaults.render(thinking).contains("Thought for 4s"))
        #expect(defaults.render(thinking).contains("<summary>Thinking (under 1s)</summary>"))
        #expect(defaults.render(subagentConversation).contains("Subagent: Explore — Find files · 3 turns"))
        #expect(!defaults.render(noise).contains("Overloaded"))

        var off = defaults
        off.options = ExportOptions(includeThinking: false, includeSubagents: false, includeSystemNotices: true)
        #expect(!off.render(thinking).contains("Thought"))
        #expect(!off.render(thinking).contains("Visible plan"))
        #expect(!off.render(subagentConversation).contains("Subagent:"))
        #expect(off.render(noise).contains("API error, retry 1 of 10: Overloaded"))
        #expect(off.render(noise).contains("API Error: 529 Overloaded"))
    }

    @Test func truncatesLongToolOutput() throws {
        let output = (1...250).map { "line \($0)" }.joined(separator: "\n")
        let conversation = Conversation(id: "t", title: "t", turns: [
            Turn(id: "1", role: .assistant, blocks: [.toolUse(ToolUse(
                id: "t", name: "Bash", input: .object(["command": .string("seq 250")]),
                result: ToolResult(toolUseID: "t", content: [.text(output)])))]),
        ])
        let truncated = Self.renderer.render(conversation)
        #expect(truncated.contains("line 200</pre>"))
        #expect(!truncated.contains("line 201"))
        #expect(truncated.contains("50 more lines not shown"))

        var full = Self.renderer
        full.options.truncateToolOutput = false
        #expect(full.render(conversation).contains("line 250</pre>"))
        #expect(!full.render(conversation).contains("not shown"))
    }

    @Test func toolSummaries() {
        func summary(_ name: String, _ input: [String: JSONValue]) -> String? {
            ToolSummary.oneLine(ToolUse(id: "t", name: name, input: .object(input)))
        }
        #expect(summary("Bash", ["command": .string("git status\n  --short")]) == "git status --short")
        #expect(summary("Read", ["file_path": .string("/a/b.swift")]) == "/a/b.swift")
        #expect(summary("Grep", ["pattern": .string("TODO"), "path": .string("Sources")]) == "TODO in Sources")
        #expect(summary("Agent", ["subagent_type": .string("Explore"), "description": .string("Find it")]) == "Explore: Find it")
        #expect(summary("TodoWrite", ["todos": .array([.null, .null])]) == "2 items")
        #expect(summary("mcp__x__y", ["query": .string("q")]) == "q")
        #expect(summary("Unknown", ["count": .number(3)]) == nil)
    }
}

/// Checks the guarantees in CLAUDE.md: no scripts, no external requests, a CSP, and balanced tags.
/// Every `<` in the output must come from the renderer, so unbalanced tags would mean an escape
/// was missed. Failures report booleans and tag names only, never document text, because the
/// real-data tests run this on private transcripts.
func assertSelfContained(_ html: String, sourceLocation: SourceLocation = #_sourceLocation) throws {
    let lowered = html.lowercased()
    let hasScript = lowered.contains("<script")
    let hasLink = lowered.contains("<link")
    let style = html.firstRange(of: "<style>").flatMap { open in
        html[open.upperBound...].firstRange(of: "</style>").map { html[open.upperBound..<$0.lowerBound] }
    } ?? ""
    let styleLoadsURL = style.contains("url(") || style.contains("@import")
    let hasCSP = html.contains("http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'")
    let nonDataSources = html.matches(of: /src="([^"]*)"/).filter { !$0.1.hasPrefix("data:image/") }.count
    #expect(!hasScript, sourceLocation: sourceLocation)
    #expect(!hasLink, sourceLocation: sourceLocation)
    #expect(!styleLoadsURL, sourceLocation: sourceLocation)
    #expect(hasCSP, sourceLocation: sourceLocation)
    #expect(nonDataSources == 0, sourceLocation: sourceLocation)

    let voidElements: Set<String> = ["meta", "img", "br", "hr", "input"]
    var stack: [String] = []
    for match in html.matches(of: /<(\/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*>/) {
        let name = match.2.lowercased()
        if name == "html" && match.1.isEmpty && stack.isEmpty { stack.append(name); continue }
        if voidElements.contains(name) { continue }
        if match.1.isEmpty {
            stack.append(name)
        } else {
            let open = stack.popLast()
            #expect(open == name, "</\(name)> closes <\(open ?? "nothing")>", sourceLocation: sourceLocation)
            if open != name { return }
        }
    }
    #expect(stack.isEmpty, "unclosed: \(stack)", sourceLocation: sourceLocation)
}

// MARK: - Images

@Suite struct ImageProcessorTests {
    /// A PNG of per-pixel noise (`noise: true`, like a photo: JPEG wins) or flat bands (like a
    /// UI screenshot: PNG wins).
    func makeImage(width: Int, height: Int, alpha: Bool, noise: Bool = true) -> Data {
        let bytesPerRow = width * 4
        var pixels = [UInt8](repeating: 0, count: bytesPerRow * height)
        if noise {
            pixels.withUnsafeMutableBytes { arc4random_buf($0.baseAddress, $0.count) }
        } else {
            for row in 0..<height { pixels[(row * bytesPerRow)..<((row + 1) * bytesPerRow)].withUnsafeMutableBytes {
                memset($0.baseAddress, Int32((row / 50) % 2 * 200), $0.count)
            } }
        }
        let image = pixels.withUnsafeMutableBytes { buffer in
            CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: bytesPerRow, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: alpha ? CGImageAlphaInfo.premultipliedLast.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
            )!.makeImage()!
        }
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, image, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    @Test func scalesFlatScreenshotsAsPNG() throws {
        let original = makeImage(width: 3200, height: 2000, alpha: false, noise: false)
        guard case .embed(let type, let data, let width, let height) = ImageProcessor.render(
            ImageData(mediaType: "image/png", data: original), mode: .scaled)
        else { Issue.record("expected an embedded image"); return }
        #expect(type == "image/png")
        #expect(width == 1568)
        #expect(height == 980)
        #expect(data.count < original.count)
    }

    @Test func scalesLargeOpaqueImagesToJPEG() throws {
        let original = makeImage(width: 3000, height: 2000, alpha: false)
        guard case .embed(let type, let data, let width, let height) = ImageProcessor.render(
            ImageData(mediaType: "image/png", data: original), mode: .scaled)
        else { Issue.record("expected an embedded image"); return }
        #expect(type == "image/jpeg")
        #expect(width == 1568)
        #expect(height == 1045)
        #expect(data.count < original.count)
    }

    @Test func keepsAlphaAsPNG() throws {
        let original = makeImage(width: 2000, height: 1000, alpha: true)
        guard case .embed(let type, _, let width, _) = ImageProcessor.render(
            ImageData(mediaType: "image/png", data: original), mode: .scaled)
        else { Issue.record("expected an embedded image"); return }
        #expect(type == "image/png")
        #expect(width == 1568)
    }

    @Test func smallImagesAndFullSizeAreUnchanged() {
        let small = makeImage(width: 64, height: 32, alpha: false)
        #expect(ImageProcessor.render(ImageData(mediaType: "image/png", data: small), mode: .scaled)
            == .embed(mediaType: "image/png", data: small, width: 64, height: 32))
        let large = makeImage(width: 3000, height: 2000, alpha: false)
        #expect(ImageProcessor.render(ImageData(mediaType: "image/png", data: large), mode: .fullSize)
            == .embed(mediaType: "image/png", data: large, width: 3000, height: 2000))
    }

    @Test func omitAndUnsupportedTypesGivePlaceholders() {
        let image = makeImage(width: 640, height: 480, alpha: false)
        #expect(ImageProcessor.render(ImageData(mediaType: "image/png", data: image), mode: .omit)
            == .placeholder("[image: 640×480, image/png]"))
        #expect(ImageProcessor.render(ImageData(mediaType: "image/svg+xml", data: Data("<svg/>".utf8)), mode: .fullSize)
            == .placeholder("[image: image/svg+xml]"))
    }

    @Test func undecodableImagesGetPlaceholders() {
        let junk = Data([0x89, 0x50, 0x4E, 0x47])
        for mode in ExportOptions.ImageMode.allCases {
            #expect(ImageProcessor.render(ImageData(mediaType: "image/png", data: junk), mode: mode)
                == .placeholder("[image: image/png]"))
        }
    }
}

// MARK: - File names

@Suite struct ExportFilenameTests {
    @Test func sanitizesTitleAndAddsStartTime() {
        let start = date("2026-11-15T10:05:09Z")
        let utc = TimeZone(identifier: "UTC")!
        #expect(ExportFilename.make(title: "Fix: the build/CI\tnow", startedAt: start, timeZone: utc)
            == "Fix- the build-CI now_20261115_100509.html")
        #expect(ExportFilename.make(title: "...hidden", startedAt: nil) == "hidden.html")
        #expect(ExportFilename.make(title: "  \n ", startedAt: nil) == "Untitled session.html")
        #expect(ExportFilename.make(title: String(repeating: "a", count: 200), startedAt: nil).count == 80 + 5)
    }

    @Test func avoidsExistingAndReservedNames() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("names-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data().write(to: directory.appendingPathComponent("Chat.html"))

        #expect(ExportFilename.unique("New.html", in: directory) == "New.html")
        #expect(ExportFilename.unique("Chat.html", in: directory) == "Chat (2).html")
        #expect(ExportFilename.unique("Chat.html", in: directory, reserved: ["chat (2).html"]) == "Chat (3).html")
    }
}
