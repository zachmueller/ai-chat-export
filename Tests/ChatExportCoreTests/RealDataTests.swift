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

    @Test func parsesAllSessions() throws {
        let source = ClaudeCodeSource(cache: .inMemory())
        var stats = ParseStats()
        let clock = ContinuousClock()
        for project in try source.listProjects() {
            for session in try source.listSessions(in: project) {
                let start = clock.now
                let conversation = try source.loadConversation(session)
                let elapsed = clock.now - start
                stats.add(conversation, elapsed: elapsed, bytes: session.fileSize)
            }
        }
        for line in stats.report() { print(line) }
    }

    /// Renders every session and checks each output is self-contained and well nested.
    @Test func rendersAllSessions() throws {
        let source = ClaudeCodeSource(cache: .inMemory())
        let renderer = HTMLRenderer()
        let clock = ContinuousClock()
        var count = 0, outputBytes = 0, largestOutput = 0, inputBytes: Int64 = 0
        var slowest: Duration = .zero, slowestInput: Int64 = 0, total: Duration = .zero
        var images = 0, placeholders = 0
        for project in try source.listProjects() {
            for session in try source.listSessions(in: project) {
                let start = clock.now
                let html = renderer.render(try source.loadConversation(session))
                let elapsed = clock.now - start
                try assertSelfContained(html)
                count += 1
                total += elapsed
                outputBytes += html.utf8.count
                inputBytes += session.fileSize
                largestOutput = max(largestOutput, html.utf8.count)
                images += html.components(separatedBy: "src=\"data:image/").count - 1
                placeholders += html.components(separatedBy: "class=\"image-placeholder\"").count - 1
                if elapsed > slowest { slowest = elapsed; slowestInput = session.fileSize }
            }
        }
        print("rendered \(count) sessions: \(inputBytes / 1_000_000) MB in → \(outputBytes / 1_000_000) MB out, largest \(largestOutput / 1_000_000) MB")
        print("  images embedded \(images), placeholders \(placeholders)")
        print("  parse + render total \(total), slowest \(slowest) for \(slowestInput / 1_000_000) MB")
    }

    struct ParseStats {
        var sessions = 0, emptySessions = 0, turns = 0
        var toolUses = 0, toolUsesWithoutResult = 0, orphanResults = 0
        var subagents = 0, completions = 0, taskEvents = 0
        var compactions = 0, compactionsWithoutSummary = 0
        var slashCommands = 0, slashWithOutput = 0, commandOutputNotices = 0
        var interrupted = 0, apiErrors = 0, apiRetries = 0, thinking = 0, emptyThinking = 0, images = 0
        var total: Duration = .zero
        var slowest: Duration = .zero
        var slowestBytes: Int64 = 0

        mutating func add(_ conversation: Conversation, elapsed: Duration, bytes: Int64) {
            sessions += 1
            if conversation.turns.isEmpty { emptySessions += 1 }
            total += elapsed
            if elapsed > slowest { slowest = elapsed; slowestBytes = bytes }
            count(conversation)
        }

        private mutating func count(_ conversation: Conversation) {
            turns += conversation.turns.count
            for block in conversation.turns.flatMap(\.blocks) { count(block) }
        }

        private mutating func count(_ block: Block) {
            switch block {
            case .toolUse(let use):
                toolUses += 1
                if let result = use.result { count(result) } else { toolUsesWithoutResult += 1 }
            case .toolResult(let result):
                orphanResults += 1
                count(result)
            case .thinking(let text, _):
                thinking += 1
                if text.isEmpty { emptyThinking += 1 }
            case .image: images += 1
            case .slashCommand(_, _, let output):
                slashCommands += 1
                if output != nil { slashWithOutput += 1 }
            case .compaction(let summary, _):
                compactions += 1
                if summary == nil { compactionsWithoutSummary += 1 }
            case .notice(let kind, _):
                switch kind {
                case .interrupted: interrupted += 1
                case .apiError: apiErrors += 1
                case .apiRetry: apiRetries += 1
                case .taskEvent: taskEvents += 1
                case .commandOutput: commandOutputNotices += 1
                }
            case .text: break
            }
        }

        private mutating func count(_ result: ToolResult) {
            completions += result.completions.count
            for block in result.content { count(block) }
            if let subagent = result.subagent {
                subagents += 1
                count(subagent.conversation)
            }
        }

        func report() -> [String] {
            [
                "parsed \(sessions) sessions (\(emptySessions) empty), \(turns) turns incl. subagents",
                "  tool uses \(toolUses), without result \(toolUsesWithoutResult), orphan results \(orphanResults)",
                "  subagents \(subagents), completions folded \(completions), unmatched task events \(taskEvents)",
                "  compactions \(compactions) (no summary \(compactionsWithoutSummary)), slash \(slashCommands) (with output \(slashWithOutput)), stray command output \(commandOutputNotices)",
                "  thinking \(thinking) (empty \(emptyThinking)), images \(images), interrupted \(interrupted), api errors \(apiErrors), retries \(apiRetries)",
                "  total \(total), slowest \(slowest) for \(slowestBytes / 1_000_000) MB",
            ]
        }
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
