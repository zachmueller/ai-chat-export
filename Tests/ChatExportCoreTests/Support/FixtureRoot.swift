import Foundation

@testable import ChatExportCore

/// A private copy of the `claude-code/index` fixtures in a temp directory, so tests can change
/// files and modification dates freely. Removed when released.
final class FixtureRoot {
    let url: URL

    init() throws {
        let fixtures = try require(Bundle.module.url(forResource: "Fixtures", withExtension: nil))
        url = FileManager.default.temporaryDirectory
            .appendingPathComponent("ai-chat-export-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.copyItem(
            at: fixtures.appendingPathComponent("claude-code/index", isDirectory: true), to: url)
    }

    deinit { try? FileManager.default.removeItem(at: url) }

    func project(_ id: String) -> URL { url.appendingPathComponent(id, isDirectory: true) }

    func file(_ project: String, _ name: String) -> URL {
        self.project(project).appendingPathComponent(name)
    }

    func source(cache: SessionIndexCache = .inMemory()) -> ClaudeCodeSource {
        ClaudeCodeSource(root: url, cache: cache)
    }

    /// Sets the modification date of every session file in a project.
    func setModified(_ date: Date, project: String) throws {
        for name in try FileManager.default.contentsOfDirectory(atPath: self.project(project).path)
        where name.hasSuffix(".jsonl") {
            try setModified(date, file(project, name))
        }
    }

    func setModified(_ date: Date, _ file: URL) throws {
        try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: file.path)
    }

    func append(_ line: String, to file: URL) throws {
        let handle = try FileHandle(forWritingTo: file)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data((line + "\n").utf8))
    }
}

func date(_ iso: String) -> Date {
    try! Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: false))
}

/// Unwraps a fixture lookup, throwing if it's missing.
private func require<T>(_ value: T?, _ message: String = "missing fixture") throws -> T {
    guard let value else { throw FixtureError(message: message) }
    return value
}

struct FixtureError: Error { let message: String }
