import Foundation

/// Recognizes content that Claude Code injects into `user` messages. This is the one place that
/// lists those tags (DESIGN.md "Harness-injected user messages"), so extend it here.
enum HarnessMarkup {
    /// Spans removed from user text wherever they appear.
    static let strippedTags = ["system-reminder", "local-command-caveat"]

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
        let text = stripInjectedSpans(text).trimmingCharacters(in: .whitespacesAndNewlines)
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
    static func stripInjectedSpans(_ text: String) -> String {
        var result = text
        for tag in strippedTags {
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

    /// Trimmed contents of the first `<tag>…</tag>` in `text`.
    static func innerText(of tag: String, in text: String) -> String? {
        guard let open = text.range(of: "<\(tag)>"),
              let close = text.range(of: "</\(tag)>", range: open.upperBound..<text.endIndex)
        else { return nil }
        return text[open.upperBound..<close.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
