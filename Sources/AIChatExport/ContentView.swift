import ChatExportCore
import SwiftUI

struct ContentView: View {
    @Bindable var model: AppModel
    @AppStorage(PreferenceKey.sourceRootPath) private var rootPath = ""
    @FocusState private var searchFocused: Bool

    var body: some View {
        NavigationSplitView {
            ProjectSidebar(model: model)
                .navigationSplitViewColumnWidth(min: 220, ideal: 280, max: 420)
        } detail: {
            SessionList(model: model)
        }
        .searchable(text: $model.searchText, placement: .toolbar, prompt: "Titles and first prompts")
        .modifier(SearchFocus(focused: $searchFocused))
        .toolbar {
            ToolbarItem {
                Button { model.refresh() } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                    .help("Reload projects and sessions (⌘R)")
            }
            ToolbarItem(placement: .primaryAction) {
                Button { model.beginExport() } label: { Label("Export…", systemImage: "square.and.arrow.up") }
                    .help("Export the selected sessions as HTML (⌘E)")
                    .disabled(model.selectedSessions.isEmpty || model.isExporting)
            }
        }
        .sheet(item: $model.activeSheet) { sheet in
            switch sheet {
            case .exportOptions:
                ExportOptionsSheet(count: model.selectedSessions.count) { options in
                    Task { await model.confirmExport(options: options) }
                } onCancel: {
                    model.activeSheet = nil
                }
            case .exportProgress:
                ExportProgressSheet(progress: model.exportProgress) { model.cancelExport() }
            case .exportReport:
                ExportReportSheet(report: model.exportReport) { model.activeSheet = nil }
            }
        }
        .task(id: rootPath) { model.setRoot(path: rootPath) }
        .onChange(of: model.selectedProjectID) { model.loadSessions() }
        .onChange(of: model.searchFocusRequest) { searchFocused = true }
    }
}

/// Focuses the toolbar search field from the Find command. `searchFocused` needs macOS 15; on
/// macOS 14 the field is still reachable by clicking or tabbing.
private struct SearchFocus: ViewModifier {
    var focused: FocusState<Bool>.Binding

    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.searchFocused(focused)
        } else {
            content
        }
    }
}

// MARK: - Sidebar

struct ProjectSidebar: View {
    @Bindable var model: AppModel

    var body: some View {
        Group {
            // Root-level problems are explained in the wider detail column (`RootStatus`).
            switch model.projectsState {
            case .failed:
                SidebarNote(text: "No projects", systemImage: "exclamationmark.triangle")
            case .loading where model.projects.isEmpty, .idle:
                ProgressView("Loading projects…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            default:
                if model.projects.isEmpty {
                    SidebarNote(text: "No projects", systemImage: "folder")
                } else {
                    List(model.projects, selection: $model.selectedProjectID) { project in
                        ProjectRow(project: project)
                    }
                }
            }
        }
        .navigationTitle("Projects")
    }
}

private struct SidebarNote: View {
    let text: String
    let systemImage: String

    var body: some View {
        Label(text, systemImage: systemImage)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Why there's nothing to show for the transcript folder as a whole, or nil when it loaded fine
/// and has projects.
private struct RootStatus: View {
    @Bindable var model: AppModel

    static func applies(to model: AppModel) -> Bool {
        switch model.projectsState {
        case .failed: true
        case .loaded: model.projects.isEmpty
        default: false
        }
    }

    var body: some View {
        if case .failed(let problem) = model.projectsState {
            ContentUnavailableView {
                Label(problem.title, systemImage: "exclamationmark.triangle")
            } description: {
                Text(problem.detail)
            } actions: {
                HStack {
                    Button("Try Again") { model.refresh() }
                    SettingsLink { Text("Choose Another Folder…") }
                }
                .fixedSize()
            }
        } else {
            ContentUnavailableView {
                Label("No Sessions Yet", systemImage: "folder")
            } description: {
                Text("\(model.root.displayPath) has no Claude Code sessions. They appear here after you use Claude Code. To browse transcripts kept somewhere else, choose their folder in Settings.")
            } actions: {
                HStack {
                    Button("Refresh") { model.refresh() }
                    SettingsLink { Text("Choose Another Folder…") }
                }
                .fixedSize()
            }
        }
    }
}

struct ProjectRow: View {
    let project: ProjectRef

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(URL(fileURLWithPath: project.displayName).lastPathComponent)
                .fontWeight(.medium)
                .lineLimit(1)
            Text(project.displayName)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            HStack {
                Text("\(project.sessionCount) session\(project.sessionCount == 1 ? "" : "s")")
                Spacer()
                Text(project.lastActivity, format: .dateTime.month(.abbreviated).day().year())
            }
            .font(.caption2)
            .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
        .help(project.displayName)
    }
}

// MARK: - Session list

struct SessionList: View {
    @Bindable var model: AppModel

    var body: some View {
        Group {
            if RootStatus.applies(to: model) {
                RootStatus(model: model)
            } else if model.selectedProject == nil {
                ContentUnavailableView(
                    "No Project Selected", systemImage: "bubble.left.and.text.bubble.right",
                    description: Text("Select a project to see its sessions."))
            } else if case .failed(let problem) = model.sessionsState {
                ContentUnavailableView {
                    Label(problem.title, systemImage: "exclamationmark.triangle")
                } description: {
                    Text(problem.detail)
                } actions: {
                    Button("Refresh") { model.refresh() }
                }
            } else if model.sessions.isEmpty, model.sessionsState == .loading {
                ProgressView("Indexing sessions…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.filteredSessions.isEmpty {
                if model.searchText.trimmingCharacters(in: .whitespaces).isEmpty {
                    ContentUnavailableView("No Sessions", systemImage: "tray")
                } else {
                    ContentUnavailableView.search(text: model.searchText)
                }
            } else {
                List(model.filteredSessions, selection: $model.selectedSessionIDs) { session in
                    SessionRow(session: session)
                }
                .contextMenu(forSelectionType: SessionSummary.ID.self) { ids in
                    Button(ids.count > 1 ? "Export \(ids.count) Sessions…" : "Export…") {
                        model.selectedSessionIDs = ids
                        model.beginExport()
                    }
                    .disabled(ids.isEmpty)
                } primaryAction: { ids in
                    model.selectedSessionIDs = ids
                    model.beginExport()
                }
            }
        }
        .navigationTitle(model.selectedProject.map { URL(fileURLWithPath: $0.displayName).lastPathComponent } ?? "AI Chat Export")
        .navigationSubtitle(subtitle)
    }

    private var subtitle: String {
        guard model.selectedProject != nil else { return "" }
        let shown = model.filteredSessions.count
        let selected = model.selectedSessions.count
        let total = model.sessions.count
        var text = shown == total ? "\(total) session\(total == 1 ? "" : "s")" : "\(shown) of \(total) sessions"
        if selected > 0 { text += ", \(selected) selected" }
        return text
    }
}

struct SessionRow: View {
    let session: SessionSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(session.displayTitle)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 12)
                Text(session.updatedAt, format: .dateTime.month(.abbreviated).day().year().hour().minute())
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            if let snippet = session.promptSnippet {
                Text(snippet)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            HStack(spacing: 10) {
                Text(session.fileSize, format: .byteCount(style: .file))
                if session.hasSubagents {
                    Label("Subagents", systemImage: "person.2")
                }
            }
            .font(.caption)
            .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 3)
    }
}
