import Foundation

/// Builds a `SessionSummary` from a Claude Code session file without a full parse
/// (DESIGN.md "Cheap session indexing").
enum SessionIndexer {
    /// Longest first prompt kept in a summary. Enough for search and display.
    static let firstPromptLimit = 1000

    struct FileInfo: Sendable {
        let url: URL
        let modified: Date
        let size: Int64
    }

    struct Scan: Equatable {
        var title: String?
        var firstPrompt: String?
        var cwd: String?
        var startedAt: Date?
        var updatedAt: Date?
    }

    static func summarize(_ file: FileInfo, projectID: String) throws -> SessionSummary {
        let data = try Data(contentsOf: file.url, options: .alwaysMapped)
        let scan = data.withUnsafeBytes { scan($0) }
        let id = file.url.deletingPathExtension().lastPathComponent
        let subagents = file.url.deletingLastPathComponent()
            .appendingPathComponent(id, isDirectory: true)
            .appendingPathComponent("subagents", isDirectory: true)
        return SessionSummary(
            id: id,
            projectID: projectID,
            fileURL: file.url,
            title: scan.title,
            firstPrompt: scan.firstPrompt,
            cwd: scan.cwd,
            startedAt: scan.startedAt ?? file.modified,
            updatedAt: scan.updatedAt ?? file.modified,
            fileSize: file.size,
            hasSubagents: FileManager.default.fileExists(atPath: subagents.path))
    }

    /// The first `cwd` in a session file, reading only as far as needed.
    static func readCWD(_ url: URL) -> String? {
        guard let data = try? Data(contentsOf: url, options: .alwaysMapped) else { return nil }
        return data.withUnsafeBytes { bytes in
            var cwd: String?
            JSONLines.forEachLine(in: bytes) { range in
                cwd = nonEmptyString(JSONLines.object(at: range, in: bytes)?["cwd"])
                return cwd == nil
            }
            return cwd
        }
    }

    static func scan(_ bytes: UnsafeRawBufferPointer) -> Scan {
        var scan = Scan()
        scanHead(bytes, into: &scan)
        scanTitles(bytes, into: &scan)
        scanTail(bytes, into: &scan)
        return scan
    }

    /// Reads lines from the start until it has the first prompt, `cwd`, and start time. Lines are
    /// decoded only while they might still contribute.
    private static func scanHead(_ bytes: UnsafeRawBufferPointer, into scan: inout Scan) {
        var slashCommandFallback: String?
        JSONLines.forEachLine(in: bytes) { range in
            let needMetadata = scan.cwd == nil || scan.startedAt == nil
            guard needMetadata || JSONLines.line(range, in: bytes, contains: "\"user\"") else {
                return true
            }
            guard let record = JSONLines.object(at: range, in: bytes) else { return true }
            if scan.cwd == nil { scan.cwd = nonEmptyString(record["cwd"]) }
            if scan.startedAt == nil { scan.startedAt = Timestamp.parse(record["timestamp"]) }
            if scan.firstPrompt == nil {
                switch promptCandidate(record) {
                case .prompt(let text): scan.firstPrompt = text.truncated(to: firstPromptLimit)
                case .slashCommand(let text): slashCommandFallback = slashCommandFallback ?? text
                case nil: break
                }
            }
            return scan.firstPrompt == nil || scan.cwd == nil || scan.startedAt == nil
        }
        // A session that only ran slash commands is still worth identifying by them.
        if scan.firstPrompt == nil { scan.firstPrompt = slashCommandFallback }
    }

    /// Finds the last `custom-title`, else the last `ai-title`, anywhere in the file. The tokens
    /// include their quotes, and inside JSON string content quotes are escaped as `\"`, so
    /// transcript text that mentions these record types can't match. Matches are still decoded
    /// and checked.
    private static func scanTitles(_ bytes: UnsafeRawBufferPointer, into scan: inout Scan) {
        scan.title = lastTitle(type: "custom-title", field: "customTitle", in: bytes)
            ?? lastTitle(type: "ai-title", field: "aiTitle", in: bytes)
    }

    private static func lastTitle(type: String, field: String, in bytes: UnsafeRawBufferPointer) -> String? {
        var title: String?
        JSONLines.forEachLine(containing: "\"\(type)\"", in: bytes) { range in
            if let record = JSONLines.object(at: range, in: bytes),
               record["type"] as? String == type,
               let value = nonEmptyString(record[field]) {
                title = value
            }
            return true
        }
        return title
    }

    /// The last record with a timestamp gives `updatedAt`.
    private static func scanTail(_ bytes: UnsafeRawBufferPointer, into scan: inout Scan) {
        JSONLines.forEachLineReversed(in: bytes) { range in
            guard JSONLines.line(range, in: bytes, contains: "\"timestamp\"") else { return true }
            scan.updatedAt = Timestamp.parse(JSONLines.object(at: range, in: bytes)?["timestamp"])
            return scan.updatedAt == nil
        }
    }

    private enum PromptCandidate {
        case prompt(String)
        case slashCommand(String)
    }

    /// A user record's typed prompt, if it has one. Meta, sidechain, tool-result, and
    /// harness-injected records don't count.
    private static func promptCandidate(_ record: [String: Any]) -> PromptCandidate? {
        guard record["type"] as? String == "user",
              record["isMeta"] as? Bool != true,
              record["isSidechain"] as? Bool != true,
              record["toolUseResult"] == nil,
              let message = record["message"] as? [String: Any]
        else { return nil }

        var texts: [String] = []
        var imageCount = 0
        if let content = message["content"] as? String {
            texts = [content]
        } else if let blocks = message["content"] as? [[String: Any]] {
            for block in blocks {
                switch block["type"] as? String {
                case "text": if let text = block["text"] as? String { texts.append(text) }
                case "image": imageCount += 1
                case "tool_result": return nil
                default: break
                }
            }
        }

        switch HarnessMarkup.classify(texts.joined(separator: "\n\n")) {
        case .prompt(let text): return .prompt(text)
        case .slashCommand(let name, let args): return .slashCommand(args.isEmpty ? name : "\(name) \(args)")
        case .empty: return imageCount > 0 ? .prompt("[Image]") : nil
        case .commandOutput, .taskNotification: return nil
        }
    }

    private static func nonEmptyString(_ value: Any?) -> String? {
        guard let string = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !string.isEmpty
        else { return nil }
        return string
    }
}
