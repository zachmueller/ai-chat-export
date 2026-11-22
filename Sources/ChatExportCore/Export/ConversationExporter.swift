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
    public struct Failure: Error, Sendable, Equatable {
        public let message: String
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
    public func export(_ session: SessionSummary, to url: URL) throws {
        let html = renderer.render(try source.loadConversation(session))
        try Data(html.utf8).write(to: url, options: .atomic)
    }

    /// Like `export(_:to:)`, but records the outcome instead of throwing.
    public func exportItem(_ session: SessionSummary, to url: URL) -> BatchItem {
        do {
            try export(session, to: url)
            return BatchItem(session: session, outcome: .success(url))
        } catch {
            return BatchItem(session: session, outcome: .failure(Failure(message: error.localizedDescription)))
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
