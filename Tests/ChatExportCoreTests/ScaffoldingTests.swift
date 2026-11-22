import Markdown
import Testing

@testable import ChatExportCore

@Test func versionIsSet() {
    #expect(!ChatExportCore.version.isEmpty)
}

/// Confirms swift-markdown links and parses GFM tables, which the renderer relies on.
@Test func swiftMarkdownParsesGFMTables() {
    let document = Document(parsing: """
        | a | b |
        |---|---|
        | 1 | 2 |
        """)
    #expect(document.children.contains { $0 is Markdown.Table })
}

/// Confirms raw HTML arrives as its own node types, so the renderer can escape it (DESIGN.md
/// "Escaping").
@Test func swiftMarkdownExposesRawHTMLNodes() {
    let document = Document(parsing: "<div>block</div>\n\nInline <b>html</b>.")
    #expect(document.children.contains { $0 is HTMLBlock })
    let paragraph = document.children.compactMap { $0 as? Paragraph }.first
    #expect(paragraph?.children.contains { $0 is InlineHTML } == true)
}
