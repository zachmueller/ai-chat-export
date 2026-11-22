import Foundation

/// Renders a `Conversation` as one self-contained HTML document (DESIGN.md "HTML output"): inline
/// CSS, images as `data:` URIs, native `<details>` for collapsing, and no JavaScript. A
/// Content-Security-Policy blocks every network request and script, as a second guard behind the
/// escaping.
public struct HTMLRenderer: Sendable {
    public var options: ExportOptions
    public var timeZone: TimeZone
    public var locale: Locale

    public init(options: ExportOptions = ExportOptions(), timeZone: TimeZone = .current, locale: Locale = .current) {
        self.options = options
        self.timeZone = timeZone
        self.locale = locale
    }

    public func render(_ conversation: Conversation) -> String {
        Builder(renderer: self, reference: conversation.startedAt).document(conversation)
    }
}

private struct Builder {
    let options: ExportOptions
    let calendar: Calendar
    let reference: Date?
    let dateTimeStyle: Date.FormatStyle
    let timeStyle: Date.FormatStyle

    init(renderer: HTMLRenderer, reference: Date?) {
        options = renderer.options
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = renderer.timeZone
        self.calendar = calendar
        self.reference = reference
        dateTimeStyle = Date.FormatStyle(
            date: .abbreviated, time: .shortened, locale: renderer.locale, calendar: calendar,
            timeZone: renderer.timeZone)
        timeStyle = Date.FormatStyle(
            date: .omitted, time: .shortened, locale: renderer.locale, calendar: calendar,
            timeZone: renderer.timeZone)
    }

    // MARK: - Document

    func document(_ conversation: Conversation) -> String {
        let title = HTML.escape(conversation.title)
        return """
            <!DOCTYPE html>
            <html lang="en">
            <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
            <meta name="generator" content="AI Chat Export \(ChatExportCore.version)">
            <title>\(title)</title>
            <style>
            \(HTMLStyles.css)</style>
            </head>
            <body>
            <div class="container">
            \(header(conversation))<main class="messages">
            \(turns(conversation.turns, nested: false))</main>
            <footer class="conversation-footer">Exported with AI Chat Export \(ChatExportCore.version) · session <code>\(HTML.escape(conversation.id))</code></footer>
            </div>
            </body>
            </html>

            """
    }

    private func header(_ conversation: Conversation) -> String {
        var rows: [(String, String)] = []
        if let cwd = conversation.cwd { rows.append(("Project", "<code>\(HTML.escape(cwd))</code>")) }
        if let branch = conversation.gitBranch { rows.append(("Branch", "<code>\(HTML.escape(branch))</code>")) }
        if let range = dateRange(conversation.startedAt, conversation.updatedAt) { rows.append(("Date", range)) }
        if !conversation.models.isEmpty {
            rows.append((conversation.models.count == 1 ? "Model" : "Models",
                         conversation.models.map(HTML.escape).joined(separator: ", ")))
        }
        if let cost = conversation.totalCostUSD { rows.append(("Cost", String(format: "$%.2f", cost))) }
        let meta = rows.map { "<dt>\($0.0)</dt><dd>\($0.1)</dd>" }.joined(separator: "\n")
        return """
            <header class="conversation-header">
            <h1>\(HTML.escape(conversation.title))</h1>
            <dl class="meta">
            \(meta)
            </dl>
            </header>

            """
    }

    // MARK: - Turns

    private func turns(_ turns: [Turn], nested: Bool) -> String {
        var html = ""
        var lastModel: String?
        var index = turns.startIndex
        while index < turns.endIndex {
            let turn = turns[index]
            switch turn.role {
            case .user:
                html += userTurn(turn, nested: nested)
                index += 1
            case .system:
                html += turn.blocks.map(systemBlock).joined()
                index += 1
            case .assistant:
                // Consecutive assistant turns (one agentic loop) share a message box.
                var end = index + 1
                while end < turns.endIndex, turns[end].role == .assistant { end += 1 }
                let group = turns[index..<end]
                let model = group.first?.model
                html += assistantGroup(group, showModel: model != nil && model != lastModel)
                lastModel = model ?? lastModel
                index = end
            }
        }
        return html
    }

    private func userTurn(_ turn: Turn, nested: Bool) -> String {
        let body = turn.blocks.map(messageBlock).joined()
        guard !body.isEmpty else { return "" }
        return message(class: "message-user", role: nested ? "Prompt" : "User", detail: nil, at: turn.timestamp, body: body)
    }

    private func assistantGroup(_ group: ArraySlice<Turn>, showModel: Bool) -> String {
        let body = group.flatMap(\.blocks).map(messageBlock).joined()
        guard !body.isEmpty else { return "" }
        return message(
            class: "message-assistant", role: "Assistant", detail: showModel ? group.first?.model : nil,
            at: group.first?.timestamp, body: body)
    }

    private func message(class cssClass: String, role: String, detail: String?, at date: Date?, body: String) -> String {
        let detailHTML = detail.map { "<span class=\"message-model\">\(HTML.escape($0))</span>" } ?? ""
        return """
            <section class="message \(cssClass)">
            <div class="message-role">\(role)\(detailHTML)\(timestamp(date))</div>
            \(body)</section>

            """
    }

    // MARK: - Blocks

    private func messageBlock(_ block: Block) -> String {
        switch block {
        case .text(let text):
            return "<div class=\"message-content\">\n\(MarkdownHTML.render(text))</div>\n"
        case .thinking(let text, let duration):
            guard options.includeThinking else { return "" }
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return "<div class=\"thinking-empty\">\(duration.map { "Thought for \(seconds($0))" } ?? "Thought")</div>\n"
            }
            let label = duration.map { "Thinking (\(seconds($0)))" } ?? "Thinking"
            return details(label, body: "<pre class=\"thinking-content\">\(HTML.escape(text))</pre>\n", class: "thinking")
        case .image(let image):
            return "<div class=\"message-content\">\(imageHTML(image))</div>\n"
        case .toolUse(let use):
            return toolUse(use)
        case .toolResult(let result):
            return orphanResult(result)
        case .slashCommand(let name, let args, let output):
            let command = args.isEmpty ? name : "\(name) \(args)"
            var html = "<div class=\"slash-command\"><code>\(HTML.escape(command))</code></div>\n"
            if let output { html += details("Output", body: preformatted(output, class: "tool-output"), class: "command-output") }
            return html
        case .context(let title, let detail):
            guard let detail, !detail.isEmpty else {
                return "<div class=\"context-note\">\(HTML.escape(title))</div>\n"
            }
            return details(HTML.escape(title), body: preformatted(detail, class: "tool-output"), class: "context-note")
        case .compaction, .notice:
            return systemBlock(block)
        }
    }

    private func systemBlock(_ block: Block) -> String {
        switch block {
        case .compaction(let summary, let trigger):
            let how = switch trigger {
            case "auto": " automatically"
            case "manual": " manually"
            default: ""
            }
            var html = "<div class=\"compaction\">\n<div class=\"compaction-divider\"><span>Context compacted\(how)</span></div>\n"
            if let summary, !summary.isEmpty {
                html += details("Summary given to the model", body: "<div class=\"message-content\">\n\(MarkdownHTML.render(summary))</div>\n", class: "compaction-summary")
            }
            return html + "</div>\n"
        case .notice(let kind, let text):
            switch kind {
            case .apiError, .apiRetry:
                guard options.includeSystemNotices else { return "" }
                return "<div class=\"notice notice-error\">\(HTML.escape(text))</div>\n"
            case .interrupted:
                return "<div class=\"notice notice-interrupted\">\(HTML.escape(text.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))))</div>\n"
            case .taskEvent:
                return "<div class=\"notice notice-task\"><span class=\"notice-label\">Task</span> \(HTML.escape(text))</div>\n"
            case .commandOutput:
                return details("Command output", body: preformatted(text, class: "tool-output"), class: "notice command-output")
            }
        default:
            return messageBlock(block)
        }
    }

    // MARK: - Tools

    private func toolUse(_ use: ToolUse) -> String {
        var body = ""
        if use.input != .null, use.input != .object([:]) {
            body += label("Input") + preformatted(use.input.prettyPrinted, class: "tool-input")
        }
        if let result = use.result {
            body += resultBody(result)
        } else {
            body += "<div class=\"tool-note\">No result was recorded.</div>\n"
        }
        let summary = ToolSummary.oneLine(use).map { "<span class=\"tool-summary\">\(HTML.escape($0))</span>" } ?? ""
        let errorClass = use.result?.isError == true ? " tool-error" : ""
        return details(
            "<span class=\"tool-name\">\(HTML.escape(use.name))</span>\(summary)\(statusBadge(use))",
            body: body, class: "tool-call\(errorClass)")
    }

    private func orphanResult(_ result: ToolResult) -> String {
        details(
            "<span class=\"tool-name\">Tool result</span><span class=\"tool-summary\">for a call not in this conversation</span>",
            body: resultBody(result), class: "tool-call tool-orphan\(result.isError ? " tool-error" : "")")
    }

    private func resultBody(_ result: ToolResult) -> String {
        var html = ""
        if let saved = result.savedOutput { html += "<div class=\"tool-note\">\(savedOutputNote(saved))</div>\n" }
        if !result.content.isEmpty {
            html += label(result.isError ? "Error" : "Result")
            for block in result.content {
                switch block {
                case .text(let text): html += preformatted(text, class: "tool-output")
                case .image(let image): html += "<div>\(imageHTML(image))</div>\n"
                default: html += messageBlock(block)
                }
            }
        }
        for completion in result.completions { html += completionHTML(completion) }
        if options.includeSubagents, let subagent = result.subagent { html += subagentHTML(subagent) }
        return html
    }

    private func savedOutputNote(_ saved: SavedOutput) -> String {
        let size = saved.size.map { " (\(HTML.escape($0)))" } ?? ""
        return saved.isComplete
            ? "The output\(size) was too large for the transcript, so the model saw only a preview. It’s shown in full from the saved copy."
            : "The output\(size) was too large for the transcript, and the saved copy is gone. This is the preview the model saw."
    }

    private func completionHTML(_ completion: TaskCompletion) -> String {
        var heading = "Finished"
        if let status = completion.status { heading += " · \(HTML.escape(status))" }
        if let date = completion.timestamp { heading += " · \(HTML.escape(formatMessageDate(date)))" }
        var html = "<div class=\"completion\">\n" + label(heading)
        if let summary = completion.summary { html += "<div class=\"completion-summary\">\(HTML.escape(summary))</div>\n" }
        if let result = completion.result {
            html += "<div class=\"message-content\">\n\(MarkdownHTML.render(result))</div>\n"
        }
        return html + "</div>\n"
    }

    private func subagentHTML(_ subagent: Subagent) -> String {
        var summary = "Subagent"
        if let type = subagent.agentType { summary += ": \(HTML.escape(type))" }
        if let description = subagent.description { summary += " — \(HTML.escape(description))" }
        let count = subagent.conversation.turns.count
        summary += " · \(count) turn\(count == 1 ? "" : "s")"
        let body = "<div class=\"subagent-conversation\">\n\(turns(subagent.conversation.turns, nested: true))</div>\n"
        return details(summary, body: body, class: "subagent")
    }

    private func statusBadge(_ use: ToolUse) -> String {
        func badge(_ text: String, _ kind: String) -> String {
            "<span class=\"status-badge status-\(kind)\">\(HTML.escape(text))</span>"
        }
        if use.result?.isError == true { return badge("error", "error") }
        if let status = use.result?.completions.last?.status {
            switch status.lowercased() {
            case "completed", "success": return badge(status, "success")
            case "failed", "error", "killed", "cancelled": return badge(status, "error")
            default: return badge(status, "pending")
            }
        }
        if use.result == nil { return badge("no result", "pending") }
        return ""
    }

    // MARK: - Pieces

    private func imageHTML(_ image: ImageData) -> String {
        switch ImageProcessor.render(image, mode: options.imageMode) {
        case .embed(let mediaType, let data, let width, let height):
            var size = ""
            if let width, let height, width > 0, height > 0 { size = " width=\"\(width)\" height=\"\(height)\"" }
            return "<img class=\"inline-image\" src=\"data:\(mediaType);base64,\(data.base64EncodedString())\"\(size) alt=\"Image\">"
        case .placeholder(let text):
            return "<span class=\"image-placeholder\">\(HTML.escape(text))</span>"
        }
    }

    /// Escaped text in a `<pre>`, cut to the line limit when truncation is on.
    private func preformatted(_ text: String, class cssClass: String) -> String {
        let (shown, hiddenLines) = truncate(text)
        var html = "<pre class=\"\(cssClass)\">\(HTML.escape(shown))</pre>\n"
        if hiddenLines > 0 {
            html += "<div class=\"truncated-note\">\(hiddenLines) more line\(hiddenLines == 1 ? "" : "s") not shown</div>\n"
        }
        return html
    }

    /// Characters shown when truncating, so a single huge line can't swamp the page.
    static let truncatedCharacterLimit = 100_000

    private func truncate(_ text: String) -> (shown: String, hiddenLines: Int) {
        guard options.truncateToolOutput else { return (text, 0) }
        let limit = max(options.toolOutputLineLimit, 1)
        let utf8 = text.utf8
        var newlines = 0
        var cut: String.Index?
        var index = utf8.startIndex
        while index < utf8.endIndex {
            if utf8[index] == UInt8(ascii: "\n") {
                newlines += 1
                if newlines == limit { cut = index; break }
            }
            index = utf8.index(after: index)
        }
        var shown = cut.map { String(text[..<$0]) } ?? text
        var hidden = 0
        if let cut {
            let rest = text[text.index(after: cut)...]
            if !rest.isEmpty { hidden = rest.utf8.reduce(0) { $1 == UInt8(ascii: "\n") ? $0 + 1 : $0 } + (rest.hasSuffix("\n") ? 0 : 1) }
            if hidden == 0 { shown = text }
        }
        if shown.count > Self.truncatedCharacterLimit {
            shown = String(shown.prefix(Self.truncatedCharacterLimit)) + "…"
            hidden = max(hidden, 1)
        }
        return (shown, hidden)
    }

    private func details(_ summary: String, body: String, class cssClass: String) -> String {
        """
        <details class="\(cssClass)">
        <summary>\(summary)</summary>
        <div class="details-body">
        \(body)</div>
        </details>

        """
    }

    private func label(_ text: String) -> String { "<div class=\"tool-label\">\(text)</div>\n" }

    private func seconds(_ milliseconds: Int) -> String {
        milliseconds < 1000 ? "under 1s" : "\(Int((Double(milliseconds) / 1000).rounded()))s"
    }

    // MARK: - Dates

    private func timestamp(_ date: Date?) -> String {
        guard let date else { return "" }
        let iso = date.formatted(Date.ISO8601FormatStyle())
        return "<time class=\"message-timestamp\" datetime=\"\(iso)\">\(HTML.escape(formatMessageDate(date)))</time>"
    }

    /// Time only on the conversation's first day, date and time after that.
    private func formatMessageDate(_ date: Date) -> String {
        if let reference, calendar.isDate(date, inSameDayAs: reference) { return date.formatted(timeStyle) }
        return date.formatted(dateTimeStyle)
    }

    private func dateRange(_ start: Date?, _ end: Date?) -> String? {
        switch (start, end) {
        case (nil, nil): return nil
        case (let date?, nil), (nil, let date?): return HTML.escape(date.formatted(dateTimeStyle))
        case (let start?, let end?):
            let first = start.formatted(dateTimeStyle)
            let last = calendar.isDate(start, inSameDayAs: end) ? end.formatted(timeStyle) : end.formatted(dateTimeStyle)
            if end <= start || first == end.formatted(dateTimeStyle) { return HTML.escape(first) }
            return HTML.escape("\(first) – \(last)")
        }
    }
}
