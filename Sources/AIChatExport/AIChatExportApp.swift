import AppKit
import SwiftUI

@main
struct AIChatExportApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup("AI Chat Export") {
            ContentView()
                .frame(minWidth: 700, minHeight: 400)
        }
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
