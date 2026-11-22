import Foundation

/// A fully parsed session in the harness-agnostic normalized model (DESIGN.md "Normalized model").
public struct Conversation: Sendable, Equatable {
    public var id: String
    /// Custom title, else AI title, else the first prompt shortened, else "Untitled session".
    public var title: String
    public var cwd: String?
    public var startedAt: Date?
    public var updatedAt: Date?
    /// Models used by assistant turns, in order of first use. Synthetic error messages are excluded.
    public var models: [String]
    /// The most recent git branch recorded in the conversation.
    public var gitBranch: String?
    public var totalCostUSD: Double?
    public var turns: [Turn]

    public init(
        id: String, title: String, cwd: String? = nil, startedAt: Date? = nil, updatedAt: Date? = nil,
        models: [String] = [], gitBranch: String? = nil, totalCostUSD: Double? = nil, turns: [Turn] = []
    ) {
        self.id = id
        self.title = title
        self.cwd = cwd
        self.startedAt = startedAt
        self.updatedAt = updatedAt
        self.models = models
        self.gitBranch = gitBranch
        self.totalCostUSD = totalCostUSD
        self.turns = turns
    }
}

public struct Turn: Sendable, Equatable, Identifiable {
    public enum Role: String, Sendable {
        case user, assistant, system
    }

    /// The `uuid` of the turn's first record.
    public var id: String
    public var role: Role
    public var timestamp: Date?
    public var model: String?
    public var blocks: [Block]

    public init(id: String, role: Role, timestamp: Date? = nil, model: String? = nil, blocks: [Block]) {
        self.id = id
        self.role = role
        self.timestamp = timestamp
        self.model = model
        self.blocks = blocks
    }
}

public enum Block: Sendable, Equatable {
    /// Markdown in user and assistant turns. Plain text inside tool results.
    case text(String)
    /// Thinking text, often empty when the harness didn't record it, plus how long it took.
    case thinking(String, durationMs: Int?)
    case image(ImageData)
    /// A tool call with its paired result, if one was found.
    case toolUse(ToolUse)
    /// A result whose tool call isn't in the conversation. Rendered on its own.
    case toolResult(ToolResult)
    case slashCommand(name: String, args: String, output: String?)
    /// The context was compacted here. `summary` is the continuation summary the model received.
    case compaction(summary: String?, trigger: String?)
    case notice(NoticeKind, String)
    /// Context the harness attached to a prompt for the user, such as the file open in their IDE
    /// or the lines they selected. `detail` is the attached text, if there is any.
    case context(title: String, detail: String?)
}

public enum NoticeKind: String, Sendable {
    /// A request failed and the harness gave up (shown to the user as an assistant message).
    case apiError
    /// A request failed and was retried.
    case apiRetry
    /// The user interrupted the assistant.
    case interrupted
    /// A task notification that doesn't belong to any tool call in the conversation.
    case taskEvent
    /// Local slash command output with no command before it.
    case commandOutput
}

public struct ImageData: Sendable, Equatable {
    public var mediaType: String
    public var data: Data

    public init(mediaType: String, data: Data) {
        self.mediaType = mediaType
        self.data = data
    }
}

public struct ToolUse: Sendable, Equatable {
    public var id: String
    public var name: String
    public var input: JSONValue
    public var result: ToolResult?

    public init(id: String, name: String, input: JSONValue, result: ToolResult? = nil) {
        self.id = id
        self.name = name
        self.input = input
        self.result = result
    }
}

public struct ToolResult: Sendable, Equatable {
    public var toolUseID: String
    /// Text and image blocks.
    public var content: [Block]
    public var isError: Bool
    /// The transcript of the subagent this tool call launched, if any.
    public var subagent: Subagent?
    /// Results of async or background work, folded in from task notifications (rule 6b).
    public var completions: [TaskCompletion]
    /// Set when the output was too large for the transcript and was saved to a separate file.
    public var savedOutput: SavedOutput?

    public init(
        toolUseID: String, content: [Block], isError: Bool = false, subagent: Subagent? = nil,
        completions: [TaskCompletion] = [], savedOutput: SavedOutput? = nil
    ) {
        self.toolUseID = toolUseID
        self.content = content
        self.isError = isError
        self.subagent = subagent
        self.completions = completions
        self.savedOutput = savedOutput
    }
}

/// Tool output that the harness saved outside the transcript because it was too large. The model
/// saw only a preview.
public struct SavedOutput: Sendable, Equatable {
    /// The full size as the harness wrote it, e.g. "57.2KB".
    public var size: String?
    /// True when `content` is the full output, read back from the saved file. False when the file
    /// is gone and `content` is only the preview.
    public var isComplete: Bool

    public init(size: String?, isComplete: Bool) {
        self.size = size
        self.isComplete = isComplete
    }
}

public struct Subagent: Sendable, Equatable {
    public var agentID: String
    /// From `meta.json`, e.g. "general-purpose". Used as the label.
    public var agentType: String?
    public var description: String?
    public var conversation: Conversation

    public init(agentID: String, agentType: String?, description: String?, conversation: Conversation) {
        self.agentID = agentID
        self.agentType = agentType
        self.description = description
        self.conversation = conversation
    }
}

public struct TaskCompletion: Sendable, Equatable {
    public var taskID: String?
    public var status: String?
    public var summary: String?
    public var result: String?
    public var timestamp: Date?

    public init(taskID: String?, status: String?, summary: String?, result: String?, timestamp: Date?) {
        self.taskID = taskID
        self.status = status
        self.summary = summary
        self.result = result
        self.timestamp = timestamp
    }
}

/// A JSON value, used for tool inputs.
public enum JSONValue: Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    /// Converts a `JSONSerialization` value. Unknown types become `.null`.
    init(_ any: Any?) {
        switch any {
        case let number as NSNumber where CFGetTypeID(number) == CFBooleanGetTypeID():
            self = .bool(number.boolValue)
        case let number as NSNumber: self = .number(number.doubleValue)
        case let string as String: self = .string(string)
        case let array as [Any]: self = .array(array.map { JSONValue($0) })
        case let object as [String: Any]: self = .object(object.mapValues { JSONValue($0) })
        default: self = .null
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    public var stringValue: String? {
        if case .string(let string) = self { return string }
        return nil
    }

    /// Pretty-printed JSON with sorted keys.
    public var prettyPrinted: String {
        guard let data = try? JSONSerialization.data(
            withJSONObject: foundationValue,
            options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes, .fragmentsAllowed])
        else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    private var foundationValue: Any {
        switch self {
        case .null: NSNull()
        case .bool(let bool): bool
        case .number(let number):
            number.rounded() == number && abs(number) < 1e15 ? Int(number) as Any : number as Any
        case .string(let string): string
        case .array(let array): array.map(\.foundationValue)
        case .object(let object): object.mapValues(\.foundationValue)
        }
    }
}
