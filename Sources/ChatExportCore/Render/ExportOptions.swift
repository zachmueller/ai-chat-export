import Foundation

/// What to include in an export (DESIGN.md "Export options").
public struct ExportOptions: Sendable, Equatable, Codable {
    public enum ImageMode: String, Sendable, Codable, CaseIterable {
        /// Downscaled to `ImageProcessor.maxLongEdge` and re-encoded when that's smaller.
        case scaled
        /// The original bytes.
        case fullSize
        /// A text placeholder with the size and type.
        case omit
    }

    public var includeThinking: Bool
    public var includeSubagents: Bool
    public var imageMode: ImageMode
    public var truncateToolOutput: Bool
    /// Lines of tool input or output shown before the rest is cut, when truncating.
    public var toolOutputLineLimit: Int
    /// API errors and retries. Interruptions, task events, and command output always show.
    public var includeSystemNotices: Bool

    public init(
        includeThinking: Bool = true, includeSubagents: Bool = true, imageMode: ImageMode = .scaled,
        truncateToolOutput: Bool = true, toolOutputLineLimit: Int = 200, includeSystemNotices: Bool = false
    ) {
        self.includeThinking = includeThinking
        self.includeSubagents = includeSubagents
        self.imageMode = imageMode
        self.truncateToolOutput = truncateToolOutput
        self.toolOutputLineLimit = toolOutputLineLimit
        self.includeSystemNotices = includeSystemNotices
    }
}
