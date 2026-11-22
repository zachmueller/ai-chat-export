import Markdown

/// Markdown → HTML with escaping enforced (DESIGN.md "Markdown" and "Escaping"). Raw HTML in the
/// source is shown as escaped text, links are allow-listed, and images never load.
enum MarkdownHTML {
    static func render(_ markdown: String) -> String {
        var visitor = HTMLVisitor()
        return visitor.visit(Document(parsing: markdown))
    }
}

private struct HTMLVisitor: MarkupVisitor {
    typealias Result = String

    private var columnAlignments: [Table.ColumnAlignment?] = []

    mutating func defaultVisit(_ markup: Markup) -> String { children(of: markup) }

    private mutating func children(of markup: Markup) -> String {
        var result = ""
        for child in markup.children { result += visit(child) }
        return result
    }

    // MARK: Blocks

    mutating func visitDocument(_ document: Document) -> String { children(of: document) }

    mutating func visitParagraph(_ paragraph: Paragraph) -> String {
        "<p>\(children(of: paragraph))</p>\n"
    }

    mutating func visitHeading(_ heading: Heading) -> String {
        let level = min(max(heading.level, 1), 6)
        return "<h\(level)>\(children(of: heading))</h\(level)>\n"
    }

    mutating func visitBlockQuote(_ blockQuote: BlockQuote) -> String {
        "<blockquote>\n\(children(of: blockQuote))</blockquote>\n"
    }

    mutating func visitCodeBlock(_ codeBlock: CodeBlock) -> String {
        let language = (codeBlock.language ?? "").filter { $0.isLetter || $0.isNumber || "+-_#.".contains($0) }
        let classAttribute = language.isEmpty ? "" : " class=\"language-\(HTML.escape(language))\""
        return "<pre><code\(classAttribute)>\(HTML.escape(codeBlock.code))</code></pre>\n"
    }

    mutating func visitThematicBreak(_ thematicBreak: ThematicBreak) -> String { "<hr>\n" }

    mutating func visitHTMLBlock(_ html: HTMLBlock) -> String {
        "<pre class=\"raw-html\">\(HTML.escape(html.rawHTML))</pre>\n"
    }

    mutating func visitOrderedList(_ orderedList: OrderedList) -> String {
        let start = orderedList.startIndex == 1 ? "" : " start=\"\(orderedList.startIndex)\""
        return "<ol\(start)>\n\(children(of: orderedList))</ol>\n"
    }

    mutating func visitUnorderedList(_ unorderedList: UnorderedList) -> String {
        "<ul>\n\(children(of: unorderedList))</ul>\n"
    }

    mutating func visitListItem(_ listItem: ListItem) -> String {
        let checkbox = switch listItem.checkbox {
        case .checked: "<input type=\"checkbox\" disabled checked> "
        case .unchecked: "<input type=\"checkbox\" disabled> "
        case nil: ""
        }
        // A single paragraph renders without <p>, like a tight list.
        let items = Array(listItem.children)
        let body = if items.count == 1, let paragraph = items[0] as? Paragraph {
            children(of: paragraph)
        } else {
            children(of: listItem)
        }
        return "<li>\(checkbox)\(body)</li>\n"
    }

    mutating func visitTable(_ table: Table) -> String {
        columnAlignments = table.columnAlignments
        return "<table>\n\(children(of: table))</table>\n"
    }

    mutating func visitTableHead(_ tableHead: Table.Head) -> String {
        "<thead>\n<tr>\(children(of: tableHead))</tr>\n</thead>\n"
    }

    mutating func visitTableBody(_ tableBody: Table.Body) -> String {
        tableBody.childCount == 0 ? "" : "<tbody>\n\(children(of: tableBody))</tbody>\n"
    }

    mutating func visitTableRow(_ tableRow: Table.Row) -> String {
        "<tr>\(children(of: tableRow))</tr>\n"
    }

    mutating func visitTableCell(_ tableCell: Table.Cell) -> String {
        guard tableCell.colspan > 0, tableCell.rowspan > 0 else { return "" }  // covered by a span
        let tag = tableCell.parent is Table.Head ? "th" : "td"
        var attributes = ""
        if tableCell.colspan > 1 { attributes += " colspan=\"\(tableCell.colspan)\"" }
        if tableCell.rowspan > 1 { attributes += " rowspan=\"\(tableCell.rowspan)\"" }
        let column = tableCell.indexInParent
        if column < columnAlignments.count, let alignment = columnAlignments[column] {
            let value = switch alignment {
            case .left: "left"
            case .center: "center"
            case .right: "right"
            }
            attributes += " style=\"text-align: \(value)\""
        }
        return "<\(tag)\(attributes)>\(children(of: tableCell))</\(tag)>"
    }

    // MARK: Inlines

    mutating func visitText(_ text: Text) -> String { HTML.escape(text.string) }

    mutating func visitEmphasis(_ emphasis: Emphasis) -> String { "<em>\(children(of: emphasis))</em>" }

    mutating func visitStrong(_ strong: Strong) -> String { "<strong>\(children(of: strong))</strong>" }

    mutating func visitStrikethrough(_ strikethrough: Strikethrough) -> String {
        "<del>\(children(of: strikethrough))</del>"
    }

    mutating func visitInlineCode(_ inlineCode: InlineCode) -> String {
        "<code>\(HTML.escape(inlineCode.code))</code>"
    }

    mutating func visitInlineHTML(_ inlineHTML: InlineHTML) -> String { HTML.escape(inlineHTML.rawHTML) }

    mutating func visitSoftBreak(_ softBreak: SoftBreak) -> String { "\n" }

    mutating func visitLineBreak(_ lineBreak: LineBreak) -> String { "<br>\n" }

    mutating func visitLink(_ link: Link) -> String {
        let body = children(of: link)
        guard let destination = link.destination, HTML.isSafeLink(destination) else { return body }
        return "<a href=\"\(HTML.escape(destination))\" rel=\"noopener noreferrer\">\(body)</a>"
    }

    /// Images never load, so the export makes no requests. A safe URL becomes a link.
    mutating func visitImage(_ image: Image) -> String {
        let alt = image.plainText.isEmpty ? "image" : image.plainText
        let label = "[image: \(HTML.escape(alt))]"
        guard let source = image.source, HTML.isSafeLink(source) else { return label }
        return "<a href=\"\(HTML.escape(source))\" rel=\"noopener noreferrer\">\(label)</a>"
    }

    mutating func visitSymbolLink(_ symbolLink: SymbolLink) -> String {
        "<code>\(HTML.escape(symbolLink.destination ?? ""))</code>"
    }
}
