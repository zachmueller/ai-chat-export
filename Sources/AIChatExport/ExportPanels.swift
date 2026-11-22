import AppKit
import UniformTypeIdentifiers

/// Save and folder panels for exporting.
@MainActor
enum ExportPanels {
    static func saveLocation(suggestedName: String) async -> URL? {
        let panel = NSSavePanel()
        panel.title = "Export Conversation"
        panel.nameFieldStringValue = suggestedName
        panel.allowedContentTypes = [.html]
        panel.canCreateDirectories = true
        return await run(panel)
    }

    static func folder(sessionCount: Int) async -> URL? {
        let panel = NSOpenPanel()
        panel.title = "Export \(sessionCount) Conversations"
        panel.message = "Choose a folder. Each conversation becomes its own HTML file."
        panel.prompt = "Export"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        return await run(panel)
    }

    static func transcriptFolder(startingAt url: URL) -> URL? {
        let panel = NSOpenPanel()
        panel.title = "Choose Transcript Folder"
        panel.message = "Choose a folder laid out like ~/.claude/projects."
        panel.prompt = "Choose"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.showsHiddenFiles = true
        panel.directoryURL = url
        return panel.runModal() == .OK ? panel.url : nil
    }

    /// Shows the panel as a sheet on the main window, or free-standing if there's none.
    private static func run(_ panel: NSSavePanel) async -> URL? {
        let window = NSApp.mainWindow ?? NSApp.windows.first { $0.isVisible && $0.canBecomeMain }
        // The options sheet may still be closing. A sheet begun on a window that already has one
        // is queued, and the queued panel never appeared, so wait for the window to be free.
        if let window {
            for _ in 0..<40 where window.attachedSheet != nil {
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        return await withCheckedContinuation { continuation in
            let finish: (NSApplication.ModalResponse) -> Void = { response in
                continuation.resume(returning: response == .OK ? panel.url : nil)
            }
            if let window, window.attachedSheet == nil {
                panel.beginSheetModal(for: window, completionHandler: finish)
            } else {
                panel.begin(completionHandler: finish)
            }
        }
    }
}
