import Foundation

/// A harness whose local transcripts can be listed and exported. Each source produces the
/// normalized model, and the renderer only knows the normalized model.
public protocol TranscriptSource: Sendable {
    /// Stable identifier, e.g. "claude-code".
    var id: String { get }
    /// Name for display, e.g. "Claude Code".
    var displayName: String { get }
    /// Projects sorted by most recent activity first.
    func listProjects() throws -> [ProjectRef]
    /// Session summaries for one project, newest first. Cheap: no full parse.
    func listSessions(in project: ProjectRef) throws -> [SessionSummary]
    /// The full conversation, including subagent transcripts.
    func loadConversation(_ session: SessionSummary) throws -> Conversation
}

public enum TranscriptSourceError: Error, Equatable, LocalizedError {
    case rootNotFound(URL)
    case rootNotReadable(URL)

    public var errorDescription: String? {
        switch self {
        case .rootNotFound(let url): "No transcript folder at \(url.path)."
        case .rootNotReadable(let url): "Can't read the transcript folder at \(url.path)."
        }
    }
}
