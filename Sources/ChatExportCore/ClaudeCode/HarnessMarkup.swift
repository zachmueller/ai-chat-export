import Foundation

/// Recognizes content that Claude Code injects into `user` messages. This is the one place that
/// lists those tags (DESIGN.md "Harness-injected user messages"), so extend it here.
enum HarnessMarkup {
    /// Spans removed from user text wherever they appear.
    static let strippedTags = ["system-reminder", "local-command-caveat", "fork-boilerplate"]
    /// Editor context the IDE extensions attach to a prompt. Not part of the prompt, but kept as
    /// `.context` blocks (see `splitIDEContext`).
    static let ideTags = ["ide_opened_file", "ide_selection"]

    enum Kind: Equatable {
        /// Nothing left after stripping.
        case empty
        /// Text the human typed, with injected spans removed.
        case prompt(String)
        /// A slash command, e.g. name "/release", args "v2".
        case slashCommand(name: String, args: String)
        /// Output of a local slash command.
        case commandOutput(String)
        /// A background task finished or an event fired. Parsed in Phase 2.
        case taskNotification(String)
    }

    static func classify(_ text: String) -> Kind {
        let text = splitIDEContext(stripInjectedSpans(text)).rest.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return .empty }
        if text.hasPrefix("<task-notification>") { return .taskNotification(text) }
        if text.hasPrefix("<local-command-stdout>") {
            return .commandOutput(innerText(of: "local-command-stdout", in: text) ?? "")
        }
        if text.hasPrefix("<command-name>") || text.hasPrefix("<command-message>"),
           let name = innerText(of: "command-name", in: text) {
            return .slashCommand(name: name, args: innerText(of: "command-args", in: text) ?? "")
        }
        return .prompt(text)
    }

    /// The text with every `strippedTags` span removed. An unterminated span is left as is.
    static func stripInjectedSpans(_ text: String, tags: [String] = strippedTags) -> String {
        var result = text
        for tag in tags {
            let open = "<\(tag)>", close = "</\(tag)>"
            var searchStart = result.startIndex
            while let openRange = result.range(of: open, range: searchStart..<result.endIndex) {
                guard let closeRange = result.range(of: close, range: openRange.upperBound..<result.endIndex)
                else { break }
                result.removeSubrange(openRange.lowerBound..<closeRange.upperBound)
                searchStart = openRange.lowerBound
            }
        }
        return result
    }

    /// Splits the IDE context spans off the start of `text`, as `.context` blocks. The extensions
    /// put them first, so spans further in are left alone: they're more likely text that mentions
    /// the tags. The path is taken from the extension's wording when it matches, and the whole
    /// text is kept otherwise.
    static func splitIDEContext(_ text: String) -> (contexts: [Block], rest: Substring) {
        var contexts: [Block] = []
        var rest = text[...]
        while true {
            let trimmed = rest.drop { $0.isWhitespace }
            guard let tag = ideTags.first(where: { trimmed.hasPrefix("<\($0)>") }),
                  let close = trimmed.range(of: "</\(tag)>")
            else { break }
            let inner = trimmed[trimmed.index(trimmed.startIndex, offsetBy: tag.count + 2)..<close.lowerBound]
                .trimmingCharacters(in: .whitespacesAndNewlines)
            contexts.append(tag == "ide_selection" ? selectionContext(inner) : openedFileContext(inner))
            rest = trimmed[close.upperBound...]
        }
        return (contexts, rest)
    }

    private static let unrelatedNote = "This may or may not be related to the current task."

    /// "The user opened the file <path> in the IDE. This may or may not be related…"
    private static func openedFileContext(_ text: String) -> Block {
        if let match = text.firstMatch(of: /^The user opened the file (.+?) in the IDE\./) {
            return .context(title: "Opened in the IDE: \(match.1)", detail: nil)
        }
        return .context(title: "IDE context", detail: text)
    }

    /// "The user selected the lines 1 to 5 from <path>:\n<lines>\n\nThis may or may not be…"
    private static func selectionContext(_ text: String) -> Block {
        guard let match = text.firstMatch(of: /^The user selected the lines (\d+) to (\d+) from (.+?):\n/) else {
            return .context(title: "IDE selection", detail: text)
        }
        var lines = String(text[match.range.upperBound...])
        if lines.hasSuffix(unrelatedNote) { lines.removeLast(unrelatedNote.count) }
        let range = match.1 == match.2 ? "line \(match.1)" : "lines \(match.1)–\(match.2)"
        return .context(
            title: "Selected in the IDE: \(range) of \(match.3)",
            detail: lines.trimmingCharacters(in: .newlines))
    }

    /// Trimmed contents of the first `<tag>…</tag>` in `text`.
    static func innerText(of tag: String, in text: String) -> String? {
        guard let open = text.range(of: "<\(tag)>"),
              let close = text.range(of: "</\(tag)>", range: open.upperBound..<text.endIndex)
        else { return nil }
        return text[open.upperBound..<close.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
