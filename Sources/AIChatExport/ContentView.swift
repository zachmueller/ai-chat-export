import SwiftUI

/// Phase 0 shell: sidebar (projects) and content (sessions). Filled in during Phase 4.
struct ContentView: View {
    var body: some View {
        NavigationSplitView {
            ContentUnavailableView(
                "No Projects",
                systemImage: "folder",
                description: Text("Claude Code projects will appear here.")
            )
            .navigationSplitViewColumnWidth(min: 220, ideal: 260)
        } detail: {
            ContentUnavailableView(
                "No Project Selected",
                systemImage: "bubble.left.and.text.bubble.right",
                description: Text("Select a project to see its sessions.")
            )
        }
    }
}
