import ChatExportCore
import Foundation
import Observation

/// App state. Lives on the main actor, and runs all indexing and exporting in background tasks.
@MainActor
@Observable
final class AppModel {
    enum LoadState: Equatable {
        case idle, loading, loaded
        case failed(Problem)
    }

    /// An error as a headline and what to do about it.
    struct Problem: Equatable {
        var title: String
        var detail: String

        init(_ error: Error) {
            if let error = error as? LocalizedError, let title = error.errorDescription {
                self.title = title
                detail = error.recoverySuggestion ?? ""
            } else {
                title = "Something went wrong."
                detail = error.localizedDescription
            }
        }
    }

    enum ActiveSheet: String, Identifiable {
        case exportOptions, exportProgress, exportReport
        var id: String { rawValue }
    }

    struct ExportProgress: Equatable {
        var completed: Int
        var total: Int
    }

    struct ExportReport {
        var exported: [URL]
        var failures: [(title: String, message: String)]
        var cancelled: Bool
    }

    // MARK: State

    private(set) var root: URL = ClaudeCodeSource.defaultRoot
    private(set) var projects: [ProjectRef] = []
    private(set) var projectsState: LoadState = .idle
    var selectedProjectID: ProjectRef.ID?
    private(set) var sessions: [SessionSummary] = []
    private(set) var sessionsState: LoadState = .idle
    var selectedSessionIDs: Set<SessionSummary.ID> = []
    var searchText = ""
    /// Bumped by the Find command; the window focuses the search field when it changes.
    private(set) var searchFocusRequest = 0

    var activeSheet: ActiveSheet?
    private(set) var exportProgress = ExportProgress(completed: 0, total: 0)
    private(set) var exportReport: ExportReport?

    private var source: ClaudeCodeSource
    private let cache = SessionIndexCache(fileURL: SessionIndexCache.defaultURL)
    private var projectsTask: Task<Void, Never>?
    private var sessionsTask: Task<Void, Never>?
    private var exportTask: Task<[ConversationExporter.BatchItem], Never>?

    init() {
        source = ClaudeCodeSource(root: ClaudeCodeSource.defaultRoot, cache: cache)
    }

    var selectedProject: ProjectRef? { projects.first { $0.id == selectedProjectID } }

    var filteredSessions: [SessionSummary] { sessions.filter { $0.matches(searchText) } }

    /// Selected sessions that the search currently shows, in list order.
    var selectedSessions: [SessionSummary] { filteredSessions.filter { selectedSessionIDs.contains($0.id) } }

    // MARK: Loading

    /// Uses `path` as the transcript root, or the default when it's empty, and reloads.
    func setRoot(path: String) {
        let url = path.isEmpty ? ClaudeCodeSource.defaultRoot : URL(fileURLWithPath: path, isDirectory: true)
        guard url != root || projectsState == .idle else { return }
        root = url
        source = ClaudeCodeSource(root: url, cache: cache)
        projects = []
        selectedProjectID = nil
        refresh()
    }

    func refresh() {
        projectsTask?.cancel()
        projectsState = .loading
        let source = source
        projectsTask = Task {
            let result = await Task.detached(priority: .userInitiated) { Result { try source.listProjects() } }.value
            guard !Task.isCancelled else { return }
            switch result {
            case .success(let projects):
                self.projects = projects
                projectsState = .loaded
                if selectedProject == nil { selectedProjectID = projects.first?.id }
                loadSessions()
                prewarm(projects, source: source)
            case .failure(let error):
                projects = []
                selectedProjectID = nil
                sessions = []
                projectsState = .failed(Problem(error))
            }
        }
    }

    func loadSessions() {
        sessionsTask?.cancel()
        guard let project = selectedProject else {
            sessions = []
            sessionsState = .idle
            return
        }
        if sessions.first?.projectID != project.id {
            sessions = []
            selectedSessionIDs = []
        }
        sessionsState = .loading
        let source = source
        sessionsTask = Task {
            let result = await Task.detached(priority: .userInitiated) {
                Result { try source.listSessions(in: project) }
            }.value
            guard !Task.isCancelled, selectedProjectID == project.id else { return }
            switch result {
            case .success(let sessions):
                self.sessions = sessions
                selectedSessionIDs.formIntersection(sessions.map(\.id))
                sessionsState = .loaded
            case .failure(let error):
                sessionsState = .failed(Problem(error))
            }
        }
    }

    /// Indexes every project in the background, so switching projects is instant.
    private func prewarm(_ projects: [ProjectRef], source: ClaudeCodeSource) {
        Task.detached(priority: .utility) {
            for project in projects { _ = try? source.listSessions(in: project) }
        }
    }

    func requestSearchFocus() { searchFocusRequest += 1 }

    // MARK: Export

    func beginExport() {
        guard !selectedSessions.isEmpty, exportTask == nil else { return }
        activeSheet = .exportOptions
    }

    /// Runs after the options sheet: asks where to save, then exports in the background.
    func confirmExport(options: ExportOptions) async {
        let sessions = selectedSessions
        activeSheet = nil
        guard !sessions.isEmpty else { return }
        let exporter = ConversationExporter(source: source, renderer: HTMLRenderer(options: options))

        let destination: URL
        let batch: Bool
        if sessions.count == 1, let session = sessions.first {
            guard let url = await ExportPanels.saveLocation(
                suggestedName: ConversationExporter.suggestedFilename(for: session))
            else { return }
            destination = url
            batch = false
        } else {
            guard let url = await ExportPanels.folder(sessionCount: sessions.count) else { return }
            destination = url
            batch = true
        }

        exportProgress = ExportProgress(completed: 0, total: sessions.count)
        activeSheet = .exportProgress
        let task = Task.detached(priority: .userInitiated) { [weak self] () -> [ConversationExporter.BatchItem] in
            guard batch else { return [exporter.exportItem(sessions[0], to: destination)] }
            return exporter.exportBatch(sessions, to: destination) { completed, total in
                Task { @MainActor in self?.exportProgress = ExportProgress(completed: completed, total: total) }
            }
        }
        exportTask = task
        let items = await task.value
        exportTask = nil

        var report = ExportReport(exported: [], failures: [], cancelled: items.count < sessions.count)
        for item in items {
            switch item.outcome {
            case .success(let url): report.exported.append(url)
            case .failure(let failure): report.failures.append((item.session.displayTitle, failure.message))
            }
        }
        exportReport = report
        activeSheet = .exportReport
    }

    func cancelExport() { exportTask?.cancel() }

    var isExporting: Bool { exportTask != nil }
}
