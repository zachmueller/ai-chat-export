import Foundation
import os

/// Turns a Claude Code session file into a `Conversation` (DESIGN.md "Parsing rules").
struct TranscriptParser {
    /// Subagents can launch subagents. This bounds the nesting.
    static let maxSubagentDepth = 3

    /// The `<sessionId>/` folder beside the session file, holding `subagents/` and
    /// `tool-results/`. Nil when the session has none.
    let sessionDirectory: URL?
    var depth = 0
    /// Agents being parsed above this one. A forked agent's transcript can contain the call that
    /// launched it, and attaching it again would nest it inside itself.
    var ancestorAgentIDs: Set<String> = []

    /// Parses a session file. Main transcripts use `thread: .main`. Subagent files use `.any`,
    /// because every record in them belongs to the agent.
    func parse(fileURL: URL, id: String, thread: RecordFile.Thread = .main) throws -> Conversation {
        let data = try Data(contentsOf: fileURL, options: .alwaysMapped)
        return data.withUnsafeBytes { parse($0, id: id, thread: thread) }
    }

    func parse(_ bytes: UnsafeRawBufferPointer, id: String, thread: RecordFile.Thread = .main) -> Conversation {
        var builder = TurnBuilder(file: RecordFile(bytes, thread: thread), parser: self)
        builder.build()
        return builder.conversation(id: id)
    }

    var subagentDirectory: URL? { sessionDirectory?.appendingPathComponent("subagents", isDirectory: true) }

    /// A file the harness saved in `tool-results/`. Only the last path component of `path` is
    /// used, so a path in the transcript can't point anywhere else.
    func toolResultsFile(named path: String) -> URL? {
        let name = (path as NSString).lastPathComponent
        guard let sessionDirectory, !name.isEmpty, name != ".", name != ".." else { return nil }
        let url = sessionDirectory.appendingPathComponent("tool-results", isDirectory: true)
            .appendingPathComponent(name, isDirectory: false)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }
}

/// The decoded records of one file plus the lookups the parsing rules need.
struct RecordFile {
    enum Thread {
        /// Records with `isSidechain` false or missing.
        case main
        /// Every record.
        case any
    }

    let thread: Thread
    private(set) var records: [[String: Any]] = []
    /// First occurrence wins: a resumed session can repeat earlier records with the same uuid.
    private(set) var indexByUUID: [String: Int] = [:]
    private var assistantRecordsByMessageID: [String: [Int]] = [:]
    private var toolResultsByID: [String: (record: Int, block: [String: Any])] = [:]
    private(set) var customTitle: String?
    private(set) var aiTitle: String?
    private(set) var totalCostUSD: Double?

    init(_ bytes: UnsafeRawBufferPointer, thread: Thread) {
        self.thread = thread
        JSONLines.forEachLine(in: bytes) { range in
            // `api-request*` records are a third of the bytes and never part of the conversation.
            let head = range.lowerBound..<min(range.upperBound, range.lowerBound + 200)
            if JSONLines.line(head, in: bytes, contains: #""type":"api-request"#) { return true }
            if let record = JSONLines.object(at: range, in: bytes) { add(record) }
            return true  // Malformed lines are skipped.
        }
    }

    private mutating func add(_ record: [String: Any]) {
        let index = records.count
        records.append(record)
        if let uuid = record["uuid"] as? String, indexByUUID[uuid] == nil { indexByUUID[uuid] = index }

        switch record["type"] as? String {
        case "custom-title": customTitle = nonEmptyString(record["customTitle"]) ?? customTitle
        case "ai-title": aiTitle = nonEmptyString(record["aiTitle"]) ?? aiTitle
        case "cost-state": totalCostUSD = (record["totalCostUSD"] as? NSNumber)?.doubleValue ?? totalCostUSD
        case "assistant" where belongsToThread(record):
            if let id = (record["message"] as? [String: Any])?["id"] as? String {
                assistantRecordsByMessageID[id, default: []].append(index)
            }
        case "user" where belongsToThread(record):
            for block in contentBlocks(of: record) where block["type"] as? String == "tool_result" {
                if let id = block["tool_use_id"] as? String, toolResultsByID[id] == nil {
                    toolResultsByID[id] = (index, block)
                }
            }
        default: break
        }
    }

    func belongsToThread(_ record: [String: Any]) -> Bool {
        thread == .any || record["isSidechain"] as? Bool != true
    }

    /// Rule 2: the conversation as it ended. Starts at the last user or assistant record and
    /// follows `parentUuid` (through attachments and system records) to the root, crossing
    /// compactions through `logicalParentUuid`. Stops at a missing parent or a cycle.
    func pathToLeaf() -> [Int] {
        guard let leaf = records.indices.last(where: {
            let type = records[$0]["type"] as? String
            return (type == "user" || type == "assistant") && records[$0]["uuid"] is String
                && belongsToThread(records[$0])
        }) else { return [] }

        var path: [Int] = []
        var visited = Set<String>()
        var current: Int? = leaf
        while let index = current {
            let record = records[index]
            if let uuid = record["uuid"] as? String, !visited.insert(uuid).inserted { break }
            path.append(index)
            var parent = record["parentUuid"] as? String
            if parent == nil, record["subtype"] as? String == "compact_boundary" {
                parent = record["logicalParentUuid"] as? String
            }
            current = parent.flatMap { indexByUUID[$0] }
        }
        return path.reversed()
    }

    /// Rule 4: every record of one API message, wherever it sits in the file. Records repeated
    /// with the same `apiBlockIndex` are dropped, and the rest are put in block order.
    func messageRecords(_ messageID: String) -> [[String: Any]] {
        var seen = Set<Int>()
        var parts: [(blockIndex: Int?, record: [String: Any])] = []
        for index in assistantRecordsByMessageID[messageID] ?? [] {
            let record = records[index]
            let blockIndex = (record["apiBlockIndex"] as? NSNumber)?.intValue
            if let blockIndex, !seen.insert(blockIndex).inserted { continue }
            parts.append((blockIndex, record))
        }
        guard parts.allSatisfy({ $0.blockIndex != nil }) else { return parts.map(\.record) }
        return parts.sorted { $0.blockIndex! < $1.blockIndex! }.map(\.record)
    }

    /// Rule 5: the result for a tool call, found anywhere in the file by id.
    func toolResult(for toolUseID: String) -> (record: [String: Any], block: [String: Any])? {
        toolResultsByID[toolUseID].map { (records[$0.record], $0.block) }
    }
}

/// Builds turns along the path, applying the parsing rules.
private struct TurnBuilder {
    let file: RecordFile
    let parser: TranscriptParser
    private var turns: [Turn] = []
    private var emittedMessageIDs = Set<String>()
    private var pairedToolUseIDs = Set<String>()
    private var toolUseLocations: [String: (turn: Int, block: Int)] = [:]
    private var openCompactionTurn: Int?
    private var models: [String] = []
    private var firstPrompt: String?
    private var cwd: String?
    private var gitBranch: String?
    private var startedAt: Date?
    private var updatedAt: Date?
    /// Subagent ids by the tool call that launched them, from `meta.json` (`toolUseId`).
    private let agentIDsByToolUseID: [String: String]

    private static let log = Logger(subsystem: "local.ai-chat-export", category: "parser")

    init(file: RecordFile, parser: TranscriptParser) {
        self.file = file
        self.parser = parser
        agentIDsByToolUseID = Self.agentIDsByToolUseID(in: parser.subagentDirectory)
    }

    mutating func build() {
        for index in file.pathToLeaf() {
            let record = file.records[index]
            noteMetadata(record)
            switch record["type"] as? String {
            case "assistant": addAssistant(record)
            case "user": addUser(record)
            case "system": addSystem(record)
            case "attachment": addAttachment(record)
            default: break  // unknown types
            }
        }
    }

    func conversation(id: String) -> Conversation {
        let title = file.customTitle ?? file.aiTitle
            ?? firstPrompt.map { $0.collapsingWhitespace.truncated(to: SessionSummary.displayTitleLimit) }
            ?? "Untitled session"
        return Conversation(
            id: id, title: title, cwd: cwd, startedAt: startedAt, updatedAt: updatedAt, models: models,
            gitBranch: gitBranch, totalCostUSD: file.totalCostUSD, turns: turns)
    }

    // MARK: - Records

    private mutating func noteMetadata(_ record: [String: Any]) {
        if cwd == nil { cwd = nonEmptyString(record["cwd"]) }
        if let branch = nonEmptyString(record["gitBranch"]) { gitBranch = branch }
        if let timestamp = Timestamp.parse(record["timestamp"]) {
            if startedAt == nil { startedAt = timestamp }
            updatedAt = timestamp
        }
    }

    private mutating func addAssistant(_ record: [String: Any]) {
        let message = record["message"] as? [String: Any] ?? [:]
        var parts = [record]
        if let messageID = message["id"] as? String {
            guard emittedMessageIDs.insert(messageID).inserted else { return }
            let all = file.messageRecords(messageID)
            if !all.isEmpty { parts = all }
        }
        let id = record["uuid"] as? String ?? UUID().uuidString
        let timestamp = Timestamp.parse(record["timestamp"])

        if record["isApiErrorMessage"] as? Bool == true {
            let text = parts.flatMap(contentBlocks(of:)).compactMap { $0["text"] as? String }
                .joined(separator: "\n")
            turns.append(Turn(id: id, role: .system, timestamp: timestamp, blocks: [.notice(.apiError, text)]))
            return
        }

        var blocks: [Block] = []
        var toolUseIDs: [(id: String, block: Int)] = []
        for part in parts {
            for block in contentBlocks(of: part) {
                switch block["type"] as? String {
                case "text":
                    if let text = nonEmptyString(block["text"]) { blocks.append(.text(text)) }
                case "thinking":
                    let duration = (part["thinkingDurationMs"] as? NSNumber)?.intValue
                    blocks.append(.thinking(block["thinking"] as? String ?? "", durationMs: duration))
                case "tool_use":
                    guard let toolID = block["id"] as? String else { continue }
                    var use = ToolUse(
                        id: toolID, name: block["name"] as? String ?? "tool", input: JSONValue(block["input"]))
                    if let (resultRecord, resultBlock) = file.toolResult(for: toolID) {
                        use.result = makeToolResult(resultBlock, record: resultRecord)
                    }
                    pairedToolUseIDs.insert(toolID)
                    toolUseIDs.append((toolID, blocks.count))
                    blocks.append(.toolUse(use))
                default: break  // Unknown block types are ignored.
                }
            }
        }
        guard !blocks.isEmpty else { return }

        let model = (message["model"] as? String).flatMap { $0 == "<synthetic>" ? nil : $0 }
        if let model, !models.contains(model) { models.append(model) }
        turns.append(Turn(id: id, role: .assistant, timestamp: timestamp, model: model, blocks: blocks))
        for (toolID, block) in toolUseIDs { toolUseLocations[toolID] = (turns.count - 1, block) }
    }

    private mutating func addUser(_ record: [String: Any]) {
        if record["isMeta"] as? Bool == true { return }
        let id = record["uuid"] as? String ?? UUID().uuidString
        let timestamp = Timestamp.parse(record["timestamp"])

        if record["isCompactSummary"] as? Bool == true {
            let summary = contentBlocks(of: record).compactMap { $0["text"] as? String }
                .map { HarnessMarkup.stripInjectedSpans($0) }.joined(separator: "\n\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            setCompactionSummary(summary, id: id, timestamp: timestamp)
            return
        }

        addUserContent(contentBlocks(of: record), record: record, id: id, timestamp: timestamp)
    }

    /// A message the user sent while the assistant was working is queued and delivered inside the
    /// turn as a `queued_command` attachment, never as a `user` record. Task notifications that
    /// finish mid-turn arrive the same way.
    private mutating func addAttachment(_ record: [String: Any]) {
        guard let attachment = record["attachment"] as? [String: Any],
              attachment["type"] as? String == "queued_command"
        else { return }  // Other attachments are harness context for the model.
        let blocks: [[String: Any]] = if let text = attachment["prompt"] as? String {
            [["type": "text", "text": text]]
        } else {
            attachment["prompt"] as? [[String: Any]] ?? []
        }
        let id = record["uuid"] as? String ?? UUID().uuidString
        let timestamp = Timestamp.parse(attachment["timestamp"]) ?? Timestamp.parse(record["timestamp"])
        addUserContent(blocks, record: record, id: id, timestamp: timestamp)
    }

    private mutating func addUserContent(_ content: [[String: Any]], record: [String: Any], id: String, timestamp: Date?) {
        var userBlocks: [Block] = []
        var notices: [Block] = []
        for block in content {
            switch block["type"] as? String {
            case "text":
                let text = block["text"] as? String ?? ""
                userBlocks += HarnessMarkup.splitIDEContext(HarnessMarkup.stripInjectedSpans(text)).contexts
                addUserText(text, timestamp: timestamp, to: &userBlocks, notices: &notices)
            case "image":
                userBlocks.append(imageBlock(block))
            case "tool_result":
                // Results paired with a tool call are rendered there. Rule 5: the rest stand alone.
                guard let toolID = block["tool_use_id"] as? String, pairedToolUseIDs.insert(toolID).inserted
                else { continue }
                userBlocks.append(.toolResult(makeToolResult(block, record: record)))
            default: break
            }
        }
        if !userBlocks.isEmpty {
            turns.append(Turn(id: id, role: .user, timestamp: timestamp, blocks: userBlocks))
        }
        if !notices.isEmpty {
            turns.append(Turn(id: id + "-notices", role: .system, timestamp: timestamp, blocks: notices))
        }
    }

    private mutating func addUserText(
        _ text: String, timestamp: Date?, to userBlocks: inout [Block], notices: inout [Block]
    ) {
        switch HarnessMarkup.classify(text) {
        case .empty:
            break
        case .prompt(let prompt):
            if prompt.hasPrefix("[Request interrupted by user") {
                notices.append(.notice(.interrupted, prompt))
            } else {
                userBlocks.append(.text(prompt))
                if firstPrompt == nil { firstPrompt = prompt }
            }
        case .slashCommand(let name, let args):
            userBlocks.append(.slashCommand(name: name, args: args, output: nil))
        case .commandOutput(let output):
            if !attachCommandOutput(output, pending: &userBlocks) {
                notices.append(.notice(.commandOutput, output))
            }
        case .taskNotification(let raw):
            let notification = TaskNotification(parsing: raw)
            if !attach(notification, timestamp: timestamp) {
                notices.append(.notice(.taskEvent, notification.eventText))
            }
        }
    }

    private mutating func addSystem(_ record: [String: Any]) {
        let id = record["uuid"] as? String ?? UUID().uuidString
        let timestamp = Timestamp.parse(record["timestamp"])
        switch record["subtype"] as? String {
        case "compact_boundary":
            let trigger = (record["compactMetadata"] as? [String: Any])?["trigger"] as? String
            turns.append(Turn(id: id, role: .system, timestamp: timestamp, blocks: [.compaction(summary: nil, trigger: trigger)]))
            openCompactionTurn = turns.count - 1
        case "api_error":
            let error = record["error"] as? [String: Any]
            let message = nonEmptyString(error?["message"]) ?? "Request failed"
            let attempt = (record["retryAttempt"] as? NSNumber)?.intValue
            let maximum = (record["maxRetries"] as? NSNumber)?.intValue
            let text = if let attempt, let maximum {
                "API error, retry \(attempt) of \(maximum): \(message)"
            } else {
                "API error: \(message)"
            }
            turns.append(Turn(id: id, role: .system, timestamp: timestamp, blocks: [.notice(.apiRetry, text)]))
        default:
            break
        }
    }

    // MARK: - Folding

    /// Rule 3: the continuation summary belongs to the compaction marker before it.
    private mutating func setCompactionSummary(_ summary: String, id: String, timestamp: Date?) {
        if let index = openCompactionTurn, case .compaction(nil, let trigger) = turns[index].blocks.first {
            turns[index].blocks[0] = .compaction(summary: summary, trigger: trigger)
        } else {
            turns.append(Turn(id: id, role: .system, timestamp: timestamp, blocks: [.compaction(summary: summary, trigger: nil)]))
        }
        openCompactionTurn = nil
    }

    /// Rule 6c: local command output belongs to the slash command right before it.
    private mutating func attachCommandOutput(_ output: String, pending: inout [Block]) -> Bool {
        if case .slashCommand(let name, let args, nil) = pending.last {
            pending[pending.count - 1] = .slashCommand(name: name, args: args, output: output)
            return true
        }
        guard pending.isEmpty, let turn = turns.indices.last, turns[turn].role == .user,
              case .slashCommand(let name, let args, nil) = turns[turn].blocks.last
        else { return false }
        turns[turn].blocks[turns[turn].blocks.count - 1] = .slashCommand(name: name, args: args, output: output)
        return true
    }

    /// Rule 6b: a task notification folds into the tool call that launched the task.
    private mutating func attach(_ notification: TaskNotification, timestamp: Date?) -> Bool {
        guard let toolUseID = notification.toolUseID, let location = toolUseLocations[toolUseID],
              case .toolUse(var use) = turns[location.turn].blocks[location.block]
        else { return false }
        var result = use.result ?? ToolResult(toolUseID: toolUseID, content: [])
        result.completions.append(notification.completion(timestamp: timestamp))
        use.result = result
        turns[location.turn].blocks[location.block] = .toolUse(use)
        return true
    }

    // MARK: - Content

    private func makeToolResult(_ block: [String: Any], record: [String: Any]) -> ToolResult {
        let toolUseID = block["tool_use_id"] as? String ?? ""
        var savedOutput: SavedOutput?
        let content = toolResultContent(block["content"], savedOutput: &savedOutput)
        return ToolResult(
            toolUseID: toolUseID, content: content, isError: block["is_error"] as? Bool ?? false,
            subagent: subagent(toolUseResult: record["toolUseResult"], toolUseID: toolUseID),
            savedOutput: savedOutput)
    }

    /// `tool_result.content`: a string, or a list of `text`, `image`, and `tool_reference` items.
    private func toolResultContent(_ value: Any?, savedOutput: inout SavedOutput?) -> [Block] {
        if let text = value as? String { return toolResultText(text, savedOutput: &savedOutput) }
        var content: [Block] = []
        for item in value as? [[String: Any]] ?? [] {
            switch item["type"] as? String {
            case "text": content += toolResultText(item["text"] as? String ?? "", savedOutput: &savedOutput)
            case "image": content.append(imageBlock(item))
            case "tool_reference": content.append(.text("Loaded tool: \(item["tool_name"] as? String ?? "unknown")"))
            default: break
            }
        }
        return content
    }

    private func toolResultText(_ raw: String, savedOutput: inout SavedOutput?) -> [Block] {
        let text = HarnessMarkup.stripInjectedSpans(raw)
        if let persisted = PersistedOutput(parsing: text) { return restore(persisted, savedOutput: &savedOutput) }
        // The harness labels images it saved with their local path, which the export doesn't need.
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("[Image: source: "), trimmed.hasSuffix("]"), !trimmed.contains("\n") { return [] }
        return textBlock(text).map { [$0] } ?? []
    }

    /// Output too large for the transcript was saved to `tool-results/`, leaving a preview. The
    /// saved file is read back when it still exists: plain text, or a JSON list of content items.
    private func restore(_ persisted: PersistedOutput, savedOutput: inout SavedOutput?) -> [Block] {
        if let url = persisted.path.flatMap(parser.toolResultsFile(named:)),
           let data = try? Data(contentsOf: url, options: .alwaysMapped) {
            let content: [Block]
            if url.pathExtension == "json", let json = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) {
                var nested: SavedOutput?  // A saved file never points at another one.
                content = toolResultContent(json, savedOutput: &nested)
            } else {
                content = textBlock(String(decoding: data, as: UTF8.self)).map { [$0] } ?? []
            }
            savedOutput = SavedOutput(size: persisted.size, isComplete: true)
            return content
        }
        savedOutput = SavedOutput(size: persisted.size, isComplete: false)
        return textBlock(persisted.preview).map { [$0] } ?? []
    }

    /// Rule 6: the subagent transcript a tool call launched, parsed with the same pipeline.
    private func subagent(toolUseResult: Any?, toolUseID: String) -> Subagent? {
        guard let directory = parser.subagentDirectory, parser.depth < TranscriptParser.maxSubagentDepth,
              let agentID = ((toolUseResult as? [String: Any])?["agentId"] as? String) ?? agentIDsByToolUseID[toolUseID],
              !parser.ancestorAgentIDs.contains(agentID)
        else { return nil }
        let fileURL = directory.appendingPathComponent("agent-\(agentID).jsonl")
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return nil }

        let meta = (try? Data(contentsOf: directory.appendingPathComponent("agent-\(agentID).meta.json")))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let child = TranscriptParser(
            sessionDirectory: parser.sessionDirectory, depth: parser.depth + 1,
            ancestorAgentIDs: parser.ancestorAgentIDs.union([agentID]))
        do {
            var conversation = try child.parse(fileURL: fileURL, id: agentID, thread: .any)
            let description = nonEmptyString(meta?["description"])
            if let description { conversation.title = description }
            return Subagent(
                agentID: agentID, agentType: nonEmptyString(meta?["agentType"]), description: description,
                conversation: conversation)
        } catch {
            Self.log.error("Skipping unreadable subagent: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    private static func agentIDsByToolUseID(in directory: URL?) -> [String: String] {
        guard let directory,
              let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path)
        else { return [:] }
        var result: [String: String] = [:]
        for name in names where name.hasPrefix("agent-") && name.hasSuffix(".meta.json") {
            let agentID = String(name.dropFirst("agent-".count).dropLast(".meta.json".count))
            guard let data = try? Data(contentsOf: directory.appendingPathComponent(name)),
                  let meta = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let toolUseID = meta["toolUseId"] as? String
            else { continue }
            result[toolUseID] = agentID
        }
        return result
    }

    private func imageBlock(_ block: [String: Any]) -> Block {
        let source = block["source"] as? [String: Any]
        guard source?["type"] as? String == "base64",
              let base64 = source?["data"] as? String,
              let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
        else { return .text("[Image not available]") }
        return .image(ImageData(mediaType: source?["media_type"] as? String ?? "image/png", data: data))
    }

    private func textBlock(_ text: String) -> Block? {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : .text(text)
    }
}

/// A `<persisted-output>` tool result: "Output too large (57.2KB). Full output saved to: <path>",
/// a blank line, "Preview (first 2KB):", and the preview.
struct PersistedOutput: Equatable {
    var size: String?
    var path: String?
    var preview: String

    init?(parsing text: String) {
        // The harness wraps the whole result. A result that only mentions the tag (say, a Read of a
        // file containing it) is left alone.
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("<persisted-output>"), trimmed.hasSuffix("</persisted-output>"),
              let inner = HarnessMarkup.innerText(of: "persisted-output", in: trimmed)
        else { return nil }
        if let match = inner.firstMatch(of: /^Output too large \(([^)\n]+)\)\. Full output saved to: (.+)$/.anchorsMatchLineEndings()) {
            size = String(match.1)
            path = String(match.2).trimmingCharacters(in: .whitespaces)
        }
        if let header = inner.firstMatch(of: /^Preview \([^)\n]*\):\n/.anchorsMatchLineEndings()) {
            preview = String(inner[header.range.upperBound...])
        } else {
            preview = inner
        }
    }
}

/// A parsed `<task-notification>` (DESIGN.md "Harness-injected user messages").
struct TaskNotification: Equatable {
    var taskID: String?
    var toolUseID: String?
    var status: String?
    var summary: String?
    var result: String?
    var event: String?

    init(parsing text: String) {
        func tag(_ name: String) -> String? {
            HarnessMarkup.innerText(of: name, in: text).flatMap { $0.isEmpty ? nil : $0 }
        }
        taskID = tag("task-id")
        toolUseID = tag("tool-use-id")
        status = tag("status")
        summary = tag("summary")
        result = tag("result")
        event = tag("event")
    }

    var eventText: String { summary ?? event ?? result ?? "Task notification" }

    func completion(timestamp: Date?) -> TaskCompletion {
        TaskCompletion(taskID: taskID, status: status, summary: summary, result: result, timestamp: timestamp)
    }
}

/// The content blocks of a user or assistant record. String content becomes one text block.
func contentBlocks(of record: [String: Any]) -> [[String: Any]] {
    let content = (record["message"] as? [String: Any])?["content"]
    if let text = content as? String { return [["type": "text", "text": text]] }
    return content as? [[String: Any]] ?? []
}

func nonEmptyString(_ value: Any?) -> String? {
    guard let string = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !string.isEmpty
    else { return nil }
    return string
}
