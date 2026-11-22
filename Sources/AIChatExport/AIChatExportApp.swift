import AppKit
import ChatExportCore
import SwiftUI

@main
struct AIChatExportApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    // Not `@State`: in this SDK `@State` is a macro whose plugin ships only with Xcode, so it
    // doesn't build with Command Line Tools. The App value is created once, so `let` owns the
    // model just as well, and `@Observable` tracking still drives the views.
    private let model = AppModel()

    var body: some Scene {
        Window("AI Chat Export", id: "main") {
            ContentView(model: model)
                .frame(minWidth: 760, minHeight: 440)
        }
        .commands { AppCommands(model: model) }

        Settings {
            SettingsView()
        }
    }
}

struct AppCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .appInfo) {
            Button("About AI Chat Export") { AboutPanel.show() }
        }
        CommandGroup(replacing: .importExport) {
            Button("Export…") { model.beginExport() }
                .keyboardShortcut("e")
                .disabled(model.selectedSessions.isEmpty || model.isExporting)
        }
        CommandGroup(after: .textEditing) {
            Button("Find Sessions") { model.requestSearchFocus() }
                .keyboardShortcut("f")
        }
        CommandGroup(before: .toolbar) {
            Button("Refresh") { model.refresh() }
                .keyboardShortcut("r")
            Divider()
        }
    }
}

/// The standard About panel, with the version from the core so it's right under `swift run` too,
/// where there's no Info.plist.
@MainActor
enum AboutPanel {
    static func show() {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        let credits = NSAttributedString(
            string: "Exports Claude Code transcripts as self-contained HTML files.\nIt makes no network requests, so your transcripts stay on this Mac.",
            attributes: [
                .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize),
                .foregroundColor: NSColor.secondaryLabelColor,
                .paragraphStyle: paragraph,
            ])
        // The build number is only known in the bundled app. An empty string hides the "(build)".
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "AI Chat Export",
            .applicationVersion: ChatExportCore.version,
            .version: build,
            .credits: credits,
        ])
        NSApp.activate()
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        // Under `swift run` there's no Info.plist, so the process would start as a background
        // app with no Dock icon, menu bar, or keyboard focus. The bundled .app doesn't need this,
        // but it's harmless there.
        NSApp.setActivationPolicy(.regular)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.activate()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}
