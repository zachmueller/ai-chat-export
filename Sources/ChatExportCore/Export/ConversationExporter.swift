import Foundation

/// Loads, renders, and writes sessions as HTML files. The app calls this off the main actor.
public struct ConversationExporter: Sendable {
    public let source: any TranscriptSource
    public let renderer: HTMLRenderer

    public init(source: any TranscriptSource, renderer: HTMLRenderer) {
        self.source = source
        self.renderer = renderer
    }

    /// A failure to export one session, with a message for the user.
    public struct Failure: Error, Sendable, Equatable, LocalizedError {
        public let message: String

        public init(message: String) { self.message = message }

        public var errorDescription: String? { message }

        /// Reading the session failed.
        static func reading(_ error: Error) -> Failure {
            switch (error as? CocoaError)?.code {
            case .fileReadNoSuchFile?, .fileNoSuchFile?:
                Failure(message: "The session file is gone. It may have been deleted since the list was loaded. Refresh and try again.")
            case .fileReadNoPermission?:
                Failure(message: "You don’t have permission to read the session file.")
            default:
                Failure(message: "The session file couldn’t be read. \(error.localizedDescription)")
            }
        }

        /// Writing the HTML file failed.
        static func writing(_ error: Error, to url: URL) -> Failure {
            let name = url.lastPathComponent
            let folder = url.deletingLastPathComponent().displayPath
            return switch (error as? CocoaError)?.code {
            case .fileWriteOutOfSpace?:
                Failure(message: "There isn’t enough disk space to save “\(name)”.")
            case .fileWriteNoPermission?, .fileWriteVolumeReadOnly?:
                Failure(message: "You don’t have permission to save files in \(folder).")
            case .fileNoSuchFile?, .fileWriteInvalidFileName?:
                Failure(message: "The folder \(folder) is no longer available.")
            default:
                Failure(message: "“\(name)” couldn’t be saved. \(error.localizedDescription)")
            }
        }
    }

    public struct BatchItem: Sendable {
        public let session: SessionSummary
        public let outcome: Result<URL, Failure>
    }

    /// `<title>_<start time>.html` for a session (DESIGN.md "Filename").
    public static func suggestedFilename(for session: SessionSummary, timeZone: TimeZone = .current) -> String {
        ExportFilename.make(title: session.displayTitle, startedAt: session.startedAt, timeZone: timeZone)
    }

    /// Exports one session to `url`, replacing any file there (the save panel already asked).
    /// Throws a `Failure` with a message for the user.
    public func export(_ session: SessionSummary, to url: URL) throws(Failure) {
        let conversation: Conversation
        do {
            conversation = try source.loadConversation(session)
        } catch {
            throw .reading(error)
        }
        do {
            try Data(renderer.render(conversation).utf8).write(to: url, options: .atomic)
        } catch {
            throw .writing(error, to: url)
        }
    }

    /// Like `export(_:to:)`, but records the outcome instead of throwing.
    public func exportItem(_ session: SessionSummary, to url: URL) -> BatchItem {
        do {
            try export(session, to: url)
            return BatchItem(session: session, outcome: .success(url))
        } catch {
            return BatchItem(session: session, outcome: .failure(error))
        }
    }

    /// Exports sessions into `directory` with unique names, in order. A failure is recorded and the
    /// batch goes on. Stops early if the current task is cancelled. `progress` gets the number
    /// finished and the total after each session.
    public func exportBatch(
        _ sessions: [SessionSummary], to directory: URL,
        progress: @Sendable (_ completed: Int, _ total: Int) -> Void = { _, _ in }
    ) -> [BatchItem] {
        var reserved = Set<String>()
        var items: [BatchItem] = []
        for (index, session) in sessions.enumerated() {
            if Task.isCancelled { break }
            let name = ExportFilename.unique(
                Self.suggestedFilename(for: session, timeZone: renderer.timeZone), in: directory, reserved: reserved)
            reserved.insert(name)
            items.append(exportItem(session, to: directory.appendingPathComponent(name)))
            progress(index + 1, sessions.count)
        }
        return items
    }
}
