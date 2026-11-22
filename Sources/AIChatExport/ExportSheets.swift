import AppKit
import ChatExportCore
import SwiftUI

/// Export options (DESIGN.md "Export options"). Choices persist through `@AppStorage`.
struct ExportOptionsSheet: View {
    let count: Int
    let onExport: (ExportOptions) -> Void
    let onCancel: () -> Void

    @AppStorage(PreferenceKey.includeThinking) private var includeThinking = ExportOptions().includeThinking
    @AppStorage(PreferenceKey.includeSubagents) private var includeSubagents = ExportOptions().includeSubagents
    @AppStorage(PreferenceKey.imageMode) private var imageMode = ExportOptions().imageMode
    @AppStorage(PreferenceKey.truncateToolOutput) private var truncateToolOutput = ExportOptions().truncateToolOutput
    @AppStorage(PreferenceKey.includeSystemNotices) private var includeSystemNotices = ExportOptions().includeSystemNotices

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(count == 1 ? "Export Conversation" : "Export \(count) Conversations")
                .font(.headline)
                .padding([.horizontal, .top], 20)
            Form {
                Section("Content") {
                    Toggle("Thinking", isOn: $includeThinking)
                    Toggle("Subagent transcripts", isOn: $includeSubagents)
                    Toggle("API errors and retries", isOn: $includeSystemNotices)
                }
                Section("Size") {
                    Picker("Images", selection: $imageMode) {
                        Text("Scaled to \(ImageProcessor.maxLongEdge) px").tag(ExportOptions.ImageMode.scaled)
                        Text("Full size").tag(ExportOptions.ImageMode.fullSize)
                        Text("Omit").tag(ExportOptions.ImageMode.omit)
                    }
                    Toggle("Truncate tool output after \(ExportOptions().toolOutputLineLimit) lines", isOn: $truncateToolOutput)
                }
            }
            .formStyle(.grouped)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: onCancel)
                    .keyboardShortcut(.cancelAction)
                Button(count == 1 ? "Export…" : "Choose Folder…") { onExport(options) }
                    .keyboardShortcut(.defaultAction)
            }
            .padding([.horizontal, .bottom], 20)
        }
        .frame(width: 440)
    }

    private var options: ExportOptions {
        ExportOptions(
            includeThinking: includeThinking, includeSubagents: includeSubagents, imageMode: imageMode,
            truncateToolOutput: truncateToolOutput, includeSystemNotices: includeSystemNotices)
    }
}

struct ExportProgressSheet: View {
    let progress: AppModel.ExportProgress
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(progress.total == 1 ? "Exporting…" : "Exporting \(min(progress.completed + 1, progress.total)) of \(progress.total)…")
                .font(.headline)
            ProgressView(value: Double(progress.completed), total: Double(max(progress.total, 1)))
            HStack {
                Spacer()
                Button("Cancel", role: .cancel, action: onCancel)
                    .keyboardShortcut(.cancelAction)
                    .disabled(progress.total == 1)
            }
        }
        .padding(20)
        .frame(width: 380)
        .interactiveDismissDisabled()
    }
}

struct ExportReportSheet: View {
    let report: AppModel.ExportReport?
    let onDone: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let report {
                Label(headline(report), systemImage: report.failures.isEmpty ? "checkmark.circle" : "exclamationmark.triangle")
                    .font(.headline)
                    .foregroundStyle(report.failures.isEmpty ? Color.primary : Color.orange)
                if !report.failures.isEmpty {
                    Text("These conversations couldn’t be exported:")
                    List(report.failures.indices, id: \.self) { index in
                        VStack(alignment: .leading) {
                            Text(report.failures[index].title).fontWeight(.medium)
                            Text(report.failures[index].message).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .frame(minHeight: 80, maxHeight: 220)
                }
            }
            HStack {
                if let report, !report.exported.isEmpty {
                    Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting(report.exported) }
                }
                Spacer()
                Button("Done", action: onDone)
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    private func headline(_ report: AppModel.ExportReport) -> String {
        let count = report.exported.count
        var text = "Exported \(count) conversation\(count == 1 ? "" : "s")"
        if report.cancelled { text += " before cancelling" }
        if !report.failures.isEmpty { text += ", \(report.failures.count) failed" }
        return text + "."
    }
}
