import Foundation
import Testing

@testable import ChatExportCore

/// Fixtures in `Fixtures/claude-code/parse/`, one per parsing rule (DESIGN.md "Parsing rules").
@Suite struct TranscriptParserTests {
    static let directory = Bundle.module.url(forResource: "Fixtures", withExtension: nil)!
        .appendingPathComponent("claude-code/parse", isDirectory: true)

    /// Parses `<name>.jsonl`. With `sessionFolder`, `<name>/` is its session folder (subagents and
    /// saved tool results).
    func parse(_ name: String, sessionFolder: Bool = false) throws -> Conversation {
        try TranscriptParserTests.parser(name, sessionFolder: sessionFolder)
            .parse(fileURL: Self.directory.appendingPathComponent("\(name).jsonl"), id: name)
    }

    static func parser(_ name: String, sessionFolder: Bool) -> TranscriptParser {
        TranscriptParser(sessionDirectory: sessionFolder ? directory.appendingPathComponent(name, isDirectory: true) : nil)
    }

    @Test func basicTurnsAndMetadata() throws {
        let c = try parse("basic")
        #expect(c.turns.map(describe) == [
            "user: text(Hello there)",
            "assistant: text(Hi! How can I help?)",
            "user: text(Show me a picture) | image(image/png, 8 bytes)",
            "assistant: text(Here it is.)",
        ])
        #expect(c.title == "Greeting and picture")
        #expect(c.cwd == "/tmp/demo")
        #expect(c.models == ["claude-opus-5-5", "claude-fable-5-2"])
        #expect(c.turns[1].model == "claude-opus-5-5")
        #expect(c.gitBranch == "feature/x")
        #expect(c.totalCostUSD == 0.42)
        #expect(c.startedAt == date("2026-11-15T10:00:01Z"))
        #expect(c.updatedAt == date("2026-11-15T10:01:05Z"))
    }

    @Test func regroupsMessageBlocksDroppingRepeatsAndKeepingOffPathBlocks() throws {
        let c = try parse("regroup")
        #expect(c.turns.map(describe) == [
            "user: text(Read two files)",
            "assistant: thinking(Plan, 1500ms) | text(Reading both.) | tool(Read t1 → text(alpha)) | tool(Read t2 → text(beta)) | text(Extra block off path)",
            "assistant: text(Both read.)",
        ])
    }

    @Test func pairsToolResultsById() throws {
        let c = try parse("tools")
        #expect(c.turns.map(describe) == [
            "user: text(Run things)",
            "assistant: tool(Bash b1 → error text(exit 1))",
            "assistant: tool(Read s1 → text(Image read), image(image/jpeg, 8 bytes), text(Loaded tool: WebFetch))",
            "assistant: tool(Bash p1 → no result)",
            "system: notice(interrupted: [Request interrupted by user for tool use])",
            "user: result(text(orphan output))",
            "assistant: text(Done)",
        ])
        guard case .toolUse(let use) = c.turns[1].blocks[0] else {
            Issue.record("expected a tool use")
            return
        }
        #expect(use.input["command"]?.stringValue == "false")
        #expect(use.input.prettyPrinted == "{\n  \"command\" : \"false\",\n  \"description\" : \"Fail\"\n}")
    }

    @Test func followsTheFinalBranch() throws {
        #expect(try parse("branch").turns.map(describe) == [
            "user: text(First question)",
            "assistant: text(Answer one)",
            "user: text(Edited follow-up)",
            "assistant: text(Final answer)",
        ])
    }

    @Test func keepsHistoryAcrossCompaction() throws {
        let c = try parse("compaction")
        #expect(c.turns.map(describe) == [
            "user: text(Start the work)",
            "assistant: text(Working)",
            "system: compaction(auto: This session is being continued from a previous conversation. Summary: did work.)",
            "user: text(Continue please)",
            "assistant: text(Continuing)",
        ])
        #expect(c.title == "Start the work")
    }

    @Test func compactionWithMissingLogicalParentEndsTheWalk() throws {
        #expect(try parse("compaction-missing-parent").turns.map(describe) == [
            "system: compaction(auto: Summary of lost history.)",
            "user: text(Next step)",
            "assistant: text(Doing it)",
        ])
    }

    @Test func attachesSubagentsAndFoldsTaskNotifications() throws {
        let c = try parse("subagent", sessionFolder: true)
        #expect(c.turns.map(describe) == [
            "user: text(Research this)",
            "assistant: tool(Agent T1 → text(Async agent launched successfully.) [subagent ag1 Explore: 3 turns] [completed: Found 3 files.])",
            "assistant: text(Waiting.)",
            "assistant: tool(Agent T2 → text(Done synchronously) [subagent ag2 general-purpose: 2 turns])",
            "system: notice(taskEvent: Monitor event fired)",
            "assistant: text(All done.)",
        ])

        guard case .toolUse(let use) = c.turns[1].blocks[0], let result = use.result,
              let subagent = result.subagent
        else {
            Issue.record("expected a tool use with a subagent")
            return
        }
        #expect(subagent.description == "Find files")
        #expect(subagent.conversation.title == "Find files")
        #expect(subagent.conversation.models == ["claude-haiku-5-5"])
        #expect(subagent.conversation.turns.map(describe) == [
            "user: text(Look)",
            "assistant: tool(Grep G1 → text(3 matches))",
            "assistant: text(Found 3 files.)",
        ])
        #expect(result.completions == [TaskCompletion(
            taskID: "ag1", status: "completed", summary: "Agent \"Find files\" completed",
            result: "Found 3 files.", timestamp: date("2026-11-15T10:02:00Z"))])
    }

    @Test func forkedAgentIsNotNestedInsideItself() throws {
        let c = try parse("fork", sessionFolder: true)
        #expect(c.turns.map(describe) == [
            "user: text(Fork it)",
            "assistant: tool(Agent T3 → text(Forked agent started) [subagent ag3 fork: 4 turns])",
            "assistant: text(Started.)",
        ])
        guard case .toolUse(let use) = c.turns[1].blocks[0], let fork = use.result?.subagent else {
            Issue.record("expected the forked agent")
            return
        }
        // The fork's copy of its own launching call has no subagent attached.
        #expect(fork.conversation.turns.map(describe) == [
            "user: text(Fork it)",
            "assistant: tool(Agent T3 → text(Forked agent started))",
            "user: text(Continue as the fork)",
            "assistant: text(Fork done)",
        ])
    }

    @Test func subagentsAreOptional() throws {
        let c = try parse("subagent")
        guard case .toolUse(let use) = c.turns[1].blocks[0] else {
            Issue.record("expected a tool use")
            return
        }
        #expect(use.result?.subagent == nil)
        #expect(use.result?.completions.count == 1)
    }

    @Test func slashCommandsCarryTheirOutput() throws {
        let c = try parse("slash")
        #expect(c.turns.map(describe) == [
            "user: slash(/model opus → Set model to opus)",
            "system: notice(commandOutput: Orphan output)",
            "user: text(Now a real prompt)",
            "assistant: text(OK)",
        ])
        #expect(c.title == "Now a real prompt")
    }

    @Test func dropsNoiseAndSurvivesBadInput() throws {
        let c = try parse("noise")
        #expect(c.turns.map(describe) == [
            "user: text(Real question)",
            "assistant: text(Answer)",
            "system: notice(apiRetry: API error, retry 1 of 10: Overloaded)",
            "system: notice(apiError: API Error: 529 Overloaded)",
            "user: text(Try again)",
            "assistant: text(Second answer)",
        ])
        #expect(c.models == ["claude-opus-5-5"])
        #expect(c.cwd == "/tmp/demo")
    }

    @Test func emptyFileGivesEmptyConversation() {
        let c = Data().withUnsafeBytes { TranscriptParser(sessionDirectory: nil).parse($0, id: "empty") }
        #expect(c.turns.isEmpty)
        #expect(c.title == "Untitled session")
    }

    @Test func sourceLoadsConversationWithSubagentDirectory() throws {
        let root = try FixtureRoot()
        let source = root.source()
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-demo-app" })
        let session = try #require(try source.listSessions(in: project).first { $0.id == "a1-multiple-titles" })
        let c = try source.loadConversation(session)
        #expect(c.title == "Refactor transcript parser")
        #expect(c.turns.map(describe) == ["user: text(Refactor the parser)", "assistant: text(Sure.)"])
    }

    // MARK: Found in real data (Phase 5)

    @Test func queuedMessagesBecomeUserTurnsAndQueuedNotificationsFold() throws {
        let c = try parse("queued")
        #expect(c.turns.map(describe) == [
            "user: text(Refactor the parser)",
            "assistant: tool(Agent Q1 → text(Async agent launched successfully.) [completed: Found 2 parsers.])",
            "assistant: tool(Bash Q2 → text(Build complete))",
            "user: text(Also update the README)",
            "system: notice(taskEvent: Background command \"Watch\" completed)",
            "assistant: text(Done, and the README is updated.)",
        ])
        // The queued message keeps the time it was typed, from the attachment.
        #expect(c.turns[3].timestamp == date("2026-11-15T10:00:06Z").addingTimeInterval(0.5))
    }

    @Test func persistedOutputIsRestoredFromTheSessionFolder() throws {
        let c = try parse("persisted", sessionFolder: true)
        #expect(c.turns.map(describe) == [
            "user: text(Dump the logs)",
            "assistant: tool(Bash P1 → text(line 1\nline 2\nline 3\nfull log end\n) [saved 31.4KB complete])",
            "assistant: tool(mcp__srv__get P2 → text({\"uid\":\"A\",\"kind\":\"tool\"}), text(second item) [saved 57.2KB complete])",
            "assistant: tool(Bash P3 → text(partial\nout) [saved 12KB preview])",
            // Only the file name counts, so a path in the transcript can't leave tool-results/.
            "assistant: tool(Bash P4 → text(escape preview) [saved 9KB preview])",
            // The harness's "[Image: source: <path>]" label is dropped.
            "assistant: tool(mcp__viewer__render P5 → image(image/png, 8 bytes), text(Rendered the front view))",
            "assistant: text(Logs dumped.)",
        ])
    }

    @Test func persistedOutputFallsBackToThePreview() throws {
        let c = try parse("persisted")
        #expect(describe(c.turns[1]) == "assistant: tool(Bash P1 → text(line 1\nline 2) [saved 31.4KB preview])")
    }

    @Test func ideContextAndForkBoilerplate() throws {
        let c = try parse("ide")
        #expect(c.turns.map(describe) == [
            "user: context(Opened in the IDE: /tmp/demo/Sources/App.swift) | context(Selected in the IDE: lines 3–4 of /tmp/demo/Sources/App.swift: let a = 1\nlet b = \"<b>2</b>\") | text(What does this do?)",
            "assistant: text(It declares two constants.)",
            "user: context(IDE selection: Unrecognized wording) | text(Explain)",
            "assistant: text(Explained.)",
            "user: text(Directive: summarize the module)",
            "assistant: text(Summary.)",
        ])
        #expect(c.title == "What does this do?")
    }
}

@Suite struct ModelHelperTests {
    @Test func jsonValueKeepsBoolsDistinctFromNumbers() {
        let value = JSONValue(["flag": true, "count": 1, "ratio": 0.5, "none": NSNull(), "list": ["a"]] as [String: Any])
        #expect(value == .object([
            "flag": .bool(true), "count": .number(1), "ratio": .number(0.5), "none": .null,
            "list": .array([.string("a")]),
        ]))
        #expect(JSONValue(["count": 1, "flag": false] as [String: Any]).prettyPrinted
            == "{\n  \"count\" : 1,\n  \"flag\" : false\n}")
    }

    @Test func persistedOutputOnlyWhenItWrapsTheWholeResult() {
        let wrapped = "<persisted-output>\nOutput too large (3KB). Full output saved to: /x/tool-results/a.txt\n\nPreview (first 2KB):\nabc\n</persisted-output>"
        let parsed = PersistedOutput(parsing: wrapped)
        #expect(parsed?.size == "3KB")
        #expect(parsed?.path == "/x/tool-results/a.txt")
        #expect(parsed?.preview == "abc")
        // Output that merely mentions the tag, like a Read of this repo's fixtures, is untouched.
        #expect(PersistedOutput(parsing: "let s = \"\(wrapped)\"") == nil)
        #expect(PersistedOutput(parsing: "1\t" + wrapped) == nil)
    }

    @Test func ideContextOnlyAtTheStart() {
        let span = "<ide_opened_file>The user opened the file /a.swift in the IDE. This may or may not be related to the current task.</ide_opened_file>"
        let leading = HarnessMarkup.splitIDEContext("\n" + span + "\nFix it")
        #expect(leading.contexts == [.context(title: "Opened in the IDE: /a.swift", detail: nil)])
        #expect(leading.rest == "\nFix it")
        // A prompt that quotes the tag further in keeps it as text.
        let quoted = "Why does " + span + " show up?"
        #expect(HarnessMarkup.splitIDEContext(quoted).contexts.isEmpty)
        #expect(HarnessMarkup.classify(quoted) == .prompt(quoted))
    }

    @Test func parsesTaskNotificationTags() {
        let n = TaskNotification(parsing: "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_9</tool-use-id>\n<output-file>/tmp/x</output-file>\n<status>failed</status>\n<summary>Background command failed</summary>\n</task-notification>")
        #expect(n.taskID == "b1")
        #expect(n.toolUseID == "toolu_9")
        #expect(n.status == "failed")
        #expect(n.summary == "Background command failed")
        #expect(n.result == nil)
        #expect(n.eventText == "Background command failed")
    }
}

// MARK: - Compact descriptions for readable assertions

func describe(_ turn: Turn) -> String {
    "\(turn.role.rawValue): " + turn.blocks.map(describe).joined(separator: " | ")
}

func describe(_ block: Block) -> String {
    switch block {
    case .text(let text): "text(\(text))"
    case .thinking(let text, let duration): "thinking(\(text), \(duration.map { "\($0)ms" } ?? "nil"))"
    case .image(let image): "image(\(image.mediaType), \(image.data.count) bytes)"
    case .toolUse(let use): "tool(\(use.name) \(use.id) → \(use.result.map(describe) ?? "no result"))"
    case .toolResult(let result): "result(\(describe(result)))"
    case .slashCommand(let name, let args, let output): "slash(\(name) \(args) → \(output ?? "nil"))"
    case .compaction(let summary, let trigger): "compaction(\(trigger ?? "nil"): \(summary ?? "nil"))"
    case .notice(let kind, let text): "notice(\(kind.rawValue): \(text))"
    case .context(let title, let detail): "context(\(title)\(detail.map { ": \($0)" } ?? ""))"
    }
}

func describe(_ result: ToolResult) -> String {
    var parts = [(result.isError ? "error " : "") + result.content.map(describe).joined(separator: ", ")]
    if let saved = result.savedOutput { parts.append("[saved \(saved.size ?? "?") \(saved.isComplete ? "complete" : "preview")]") }
    if let subagent = result.subagent {
        parts.append("[subagent \(subagent.agentID) \(subagent.agentType ?? "?"): \(subagent.conversation.turns.count) turns]")
    }
    for completion in result.completions {
        parts.append("[\(completion.status ?? "?"): \(completion.result ?? completion.summary ?? "")]")
    }
    return parts.joined(separator: " ")
}
