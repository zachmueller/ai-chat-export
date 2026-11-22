import ChatExportCore
import Foundation

/// `UserDefaults` keys, in one place so `@AppStorage` and `ExportPreferences.load` agree.
enum PreferenceKey {
    static let sourceRootPath = "sourceRootPath"
    static let includeThinking = "export.includeThinking"
    static let includeSubagents = "export.includeSubagents"
    static let imageMode = "export.imageMode"
    static let truncateToolOutput = "export.truncateToolOutput"
    static let includeSystemNotices = "export.includeSystemNotices"
}

/// The last-used export options (DESIGN.md "Export options"), with the defaults from
/// `ExportOptions` when nothing is stored yet.
enum ExportPreferences {
    static func load(from defaults: UserDefaults = .standard) -> ExportOptions {
        let fallback = ExportOptions()
        func bool(_ key: String, _ value: Bool) -> Bool { defaults.object(forKey: key) as? Bool ?? value }
        return ExportOptions(
            includeThinking: bool(PreferenceKey.includeThinking, fallback.includeThinking),
            includeSubagents: bool(PreferenceKey.includeSubagents, fallback.includeSubagents),
            imageMode: defaults.string(forKey: PreferenceKey.imageMode).flatMap(ExportOptions.ImageMode.init) ?? fallback.imageMode,
            truncateToolOutput: bool(PreferenceKey.truncateToolOutput, fallback.truncateToolOutput),
            includeSystemNotices: bool(PreferenceKey.includeSystemNotices, fallback.includeSystemNotices))
    }
}
