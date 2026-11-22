/// The one-line summary shown next to a tool name, e.g. the Bash command or the file path.
enum ToolSummary {
    static let limit = 120

    static func oneLine(_ use: ToolUse) -> String? {
        func field(_ key: String) -> String? {
            guard let value = use.input[key]?.stringValue, !value.isEmpty else { return nil }
            return value
        }
        let text: String? = switch use.name {
        case "Bash": field("command")
        case "Read", "Write", "Edit", "MultiEdit": field("file_path")
        case "NotebookEdit", "NotebookRead": field("notebook_path")
        case "Grep": [field("pattern"), field("path")].compactMap { $0 }.joined(separator: " in ")
        case "Glob": field("pattern")
        case "WebFetch": field("url")
        case "WebSearch": field("query")
        case "Agent", "Task": [field("subagent_type"), field("description")].compactMap { $0 }.joined(separator: ": ")
        case "TodoWrite": if case .array(let items)? = use.input["todos"] { "\(items.count) items" } else { nil }
        case "Skill": field("skill") ?? field("command")
        default:
            ["description", "command", "file_path", "path", "pattern", "query", "url", "prompt", "name"]
                .lazy.compactMap(field).first
        }
        guard let text, !text.isEmpty else { return nil }
        return text.collapsingWhitespace.truncated(to: limit)
    }
}
