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

/// Errors from listing transcripts. `errorDescription` is a short headline and
/// `recoverySuggestion` says what to do, so the app can show both.
public enum TranscriptSourceError: Error, Equatable, LocalizedError {
    /// The transcript root doesn't exist.
    case rootNotFound(URL)
    /// The transcript root is a file.
    case rootNotFolder(URL)
    /// The transcript root exists but can't be listed, usually for lack of permission.
    case rootNotReadable(URL)
    /// A project folder vanished or became unreadable after the project list was loaded.
    case projectNotReadable(URL)

    public var errorDescription: String? {
        switch self {
        case .rootNotFound(let url): "There’s no folder at \(url.displayPath)."
        case .rootNotFolder(let url): "\(url.displayPath) isn’t a folder."
        case .rootNotReadable(let url): "AI Chat Export can’t read \(url.displayPath)."
        case .projectNotReadable(let url): "Can’t read the project folder \(url.lastPathComponent)."
        }
    }

    public var recoverySuggestion: String? {
        switch self {
        case .rootNotFound:
            "Claude Code creates this folder after your first session. If the folder was moved, or is on a drive that isn’t connected, choose another folder in Settings."
        case .rootNotFolder:
            "Choose the folder that holds your Claude Code projects in Settings."
        case .rootNotReadable:
            "Check that you have permission to read it. If it’s on an external drive or in a protected location, allow access in System Settings › Privacy & Security › Files & Folders, then try again."
        case .projectNotReadable:
            "It may have been moved or deleted since the list was loaded. Refresh to update the list."
        }
    }
}

extension URL {
    /// The path with the home folder shown as `~`.
    public var displayPath: String { (path as NSString).abbreviatingWithTildeInPath }
}
