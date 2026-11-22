import Foundation
import Testing

@testable import ChatExportCore

@Suite struct ConversationExporterTests {
    let root: FixtureRoot
    let source: ClaudeCodeSource
    let sessions: [SessionSummary]
    let output: URL

    init() throws {
        root = try FixtureRoot()
        source = root.source()
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-demo-app" })
        sessions = try source.listSessions(in: project)
        output = root.url.appendingPathComponent("out", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
    }

    var exporter: ConversationExporter {
        ConversationExporter(source: source, renderer: HTMLRenderer(timeZone: TimeZone(identifier: "UTC")!))
    }

    @Test func exportsOneSession() throws {
        let session = try #require(sessions.first { $0.id == "a1-multiple-titles" })
        #expect(ConversationExporter.suggestedFilename(for: session, timeZone: TimeZone(identifier: "UTC")!)
            == "Refactor transcript parser_20261101_100000.html")
        let url = output.appendingPathComponent("one.html")
        try exporter.export(session, to: url)
        let html = try String(contentsOf: url, encoding: .utf8)
        #expect(html.hasPrefix("<!DOCTYPE html>"))
        #expect(html.contains("<title>Refactor transcript parser</title>"))
    }

    @Test func batchUsesUniqueNamesAndKeepsGoingAfterFailures() throws {
        let first = try #require(sessions.first { $0.id == "a1-multiple-titles" })
        let doomed = try #require(sessions.first { $0.id == "a2-no-title" })
        try FileManager.default.removeItem(at: doomed.fileURL)
        try Data().write(to: output.appendingPathComponent(ConversationExporter.suggestedFilename(
            for: first, timeZone: TimeZone(identifier: "UTC")!)))

        let progress = ProgressLog()
        let items = exporter.exportBatch([first, doomed, first], to: output) { progress.record($0, $1) }

        #expect(items.count == 3)
        let names = items.compactMap { try? $0.outcome.get().lastPathComponent }
        #expect(names == [
            "Refactor transcript parser_20261101_100000 (2).html",
            "Refactor transcript parser_20261101_100000 (3).html",
        ])
        guard case .failure(let failure) = items[1].outcome else {
            Issue.record("expected the deleted session to fail")
            return
        }
        #expect(failure.message.hasPrefix("The session file is gone."))
        #expect(progress.values == [(1, 3), (2, 3), (3, 3)].map { "\($0)/\($1)" })
    }

    @Test func writeFailuresNameTheProblem() throws {
        let session = try #require(sessions.first { $0.id == "a1-multiple-titles" })
        let missingFolder = output.appendingPathComponent("gone/x.html")
        #expect(throws: ConversationExporter.Failure(
            message: "The folder \(output.appendingPathComponent("gone").displayPath) is no longer available.")
        ) { try exporter.export(session, to: missingFolder) }

        let locked = output.appendingPathComponent("locked", isDirectory: true)
        try FileManager.default.createDirectory(at: locked, withIntermediateDirectories: true)
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: locked.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: locked.path) }
        #expect(throws: ConversationExporter.Failure(
            message: "You don’t have permission to save files in \(locked.displayPath).")
        ) { try exporter.export(session, to: locked.appendingPathComponent("x.html")) }
    }
}

final class ProgressLog: @unchecked Sendable {
    private let lock = NSLock()
    private var log: [String] = []
    func record(_ completed: Int, _ total: Int) { lock.withLock { log.append("\(completed)/\(total)") } }
    var values: [String] { lock.withLock { log } }
}
