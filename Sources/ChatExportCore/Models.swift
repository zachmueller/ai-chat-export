import Foundation

/// A project (one working directory) in a transcript source.
public struct ProjectRef: Identifiable, Hashable, Sendable, Codable {
    /// Folder name under the source root. Stable, but lossy, so never decode it (DESIGN.md).
    public let id: String
    /// The project's real working directory, or the folder name if no record had a `cwd`.
    public let displayName: String
    public let url: URL
    public let sessionCount: Int
    public let lastActivity: Date

    public init(id: String, displayName: String, url: URL, sessionCount: Int, lastActivity: Date) {
        self.id = id
        self.displayName = displayName
        self.url = url
        self.sessionCount = sessionCount
        self.lastActivity = lastActivity
    }
}

/// Cheap per-session metadata for the session list and search. Built without a full parse.
public struct SessionSummary: Identifiable, Hashable, Sendable, Codable {
    public let id: String
    public let projectID: String
    public let fileURL: URL
    /// The user's custom title if they renamed the session, else the last AI-generated title.
    public let title: String?
    /// First real user prompt, after harness-injected content is removed. Capped in length.
    public let firstPrompt: String?
    public let cwd: String?
    public let startedAt: Date
    public let updatedAt: Date
    public let fileSize: Int64
    public let hasSubagents: Bool

    public init(
        id: String, projectID: String, fileURL: URL, title: String?, firstPrompt: String?,
        cwd: String?, startedAt: Date, updatedAt: Date, fileSize: Int64, hasSubagents: Bool
    ) {
        self.id = id
        self.projectID = projectID
        self.fileURL = fileURL
        self.title = title
        self.firstPrompt = firstPrompt
        self.cwd = cwd
        self.startedAt = startedAt
        self.updatedAt = updatedAt
        self.fileSize = fileSize
        self.hasSubagents = hasSubagents
    }

    public static let displayTitleLimit = 100

    /// Title for display: the title, else the first prompt on one line and truncated.
    public var displayTitle: String {
        if let title { return title }
        if let firstPrompt {
            return firstPrompt.collapsingWhitespace.truncated(to: Self.displayTitleLimit)
        }
        return "Untitled session"
    }

    public static let snippetLimit = 240

    /// The first prompt on one line, for the session list. Nil when the title already is the
    /// first prompt.
    public var promptSnippet: String? {
        guard title != nil, let firstPrompt else { return nil }
        return firstPrompt.collapsingWhitespace.truncated(to: Self.snippetLimit)
    }

    /// Case- and diacritic-insensitive substring match on title and first prompt. An empty query
    /// matches everything.
    public func matches(_ query: String) -> Bool {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return true }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        return [title, firstPrompt].contains { $0?.range(of: query, options: options) != nil }
    }
}

extension String {
    /// Runs of whitespace and newlines collapsed to single spaces, trimmed.
    var collapsingWhitespace: String {
        split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
    }

    /// The string cut to at most `limit` characters, ending in "…" when cut.
    func truncated(to limit: Int) -> String {
        guard count > limit else { return self }
        let head = prefix(limit - 1).trimmingCharacters(in: .whitespaces)
        return head + "…"
    }
}
