import ChatExportCore
import SwiftUI

struct SettingsView: View {
    @AppStorage(PreferenceKey.sourceRootPath) private var rootPath = ""

    private var effectiveRoot: URL {
        rootPath.isEmpty ? ClaudeCodeSource.defaultRoot : URL(fileURLWithPath: rootPath, isDirectory: true)
    }

    var body: some View {
        Form {
            LabeledContent("Transcript folder") {
                VStack(alignment: .leading, spacing: 8) {
                    Text(effectiveRoot.path)
                        .textSelection(.enabled)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    HStack {
                        Button("Choose…") {
                            if let url = ExportPanels.transcriptFolder(startingAt: effectiveRoot) { rootPath = url.path }
                        }
                        Button("Use Default") { rootPath = "" }
                            .disabled(rootPath.isEmpty)
                    }
                }
            }
            Text("Claude Code keeps transcripts in ~/.claude/projects. Point this at a backup or a copy to browse that instead.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(20)
        .frame(width: 520)
    }
}
