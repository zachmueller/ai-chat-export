import Foundation
import Testing

@testable import ChatExportCore

/// Indexes the real `~/.claude/projects` and prints counts and timings only, never content.
/// Opt in with `CHAT_EXPORT_REAL_DATA=1 swift test --filter RealData`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["CHAT_EXPORT_REAL_DATA"] == "1"))
struct RealDataTests {
    @Test func indexesAllProjects() throws {
        let cacheURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("ai-chat-export-real-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: cacheURL) }

        let clock = ContinuousClock()
        let coldStart = clock.now
        let cold = try Self.indexAll(cacheURL: cacheURL)
        let coldTime = clock.now - coldStart
        let warmStart = clock.now
        let warm = try Self.indexAll(cacheURL: cacheURL)
        let warmTime = clock.now - warmStart

        for line in Self.report(cold) { print(line) }
        print("  cold: \(coldTime), warm (disk cache): \(warmTime)")
        #expect(warm.sessions.count == cold.sessions.count)
    }

    struct Indexed {
        var projects: Int
        var sessions: [SessionSummary]
    }

    static func indexAll(cacheURL: URL) throws -> Indexed {
        let source = ClaudeCodeSource(cache: SessionIndexCache(fileURL: cacheURL))
        let projects = try source.listProjects()
        var sessions: [SessionSummary] = []
        for project in projects {
            sessions += try source.listSessions(in: project)
        }
        return Indexed(projects: projects.count, sessions: sessions)
    }

    static func report(_ indexed: Indexed) -> [String] {
        let s = indexed.sessions
        let megabytes = s.map(\.fileSize).reduce(0, +) / 1_000_000
        let noTitle = s.filter { $0.title == nil }.count
        let noPrompt = s.filter { $0.firstPrompt == nil }.count
        let neither = s.filter { $0.title == nil && $0.firstPrompt == nil }.count
        let slash = s.filter { $0.firstPrompt?.hasPrefix("/") == true }.count
        let noCWD = s.filter { $0.cwd == nil }.count
        let subagents = s.filter(\.hasSubagents).count
        return [
            "real data: \(indexed.projects) projects, \(s.count) sessions, \(megabytes) MB",
            "  no title: \(noTitle), no first prompt: \(noPrompt), neither: \(neither)",
            "  slash-command prompt: \(slash), no cwd: \(noCWD), with subagents: \(subagents)",
        ]
    }
}
