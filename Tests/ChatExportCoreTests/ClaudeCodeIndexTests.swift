import Foundation
import Testing

@testable import ChatExportCore

@Suite struct ClaudeCodeProjectTests {
    @Test func listsProjectsByRealPathNewestFirst() throws {
        let root = try FixtureRoot()
        try root.setModified(date("2026-11-20T00:00:00Z"), project: "-tmp-demo-app")
        try root.setModified(date("2026-11-21T00:00:00Z"), project: "-tmp-my-project")

        let projects = try root.source().listProjects()

        // -tmp-empty has no sessions, so it's left out.
        #expect(projects.map(\.id) == ["-tmp-my-project", "-tmp-demo-app"])
        // Display names come from `cwd`, not from decoding the lossy folder name.
        #expect(projects.map(\.displayName) == ["/tmp/my-project", "/tmp/demo-app"])
        // Subagent transcripts in nested folders aren't sessions.
        #expect(projects.map(\.sessionCount) == [1, 7])
        #expect(projects.map(\.lastActivity) == [date("2026-11-21T00:00:00Z"), date("2026-11-20T00:00:00Z")])
    }

    @Test func missingRootThrows() {
        let missing = URL(fileURLWithPath: "/nonexistent/ai-chat-export-root")
        let source = ClaudeCodeSource(root: missing, cache: .inMemory())
        #expect(throws: TranscriptSourceError.rootNotFound(missing)) { try source.listProjects() }
    }

    @Test func rootThatIsAFileOrUnreadableThrows() throws {
        let root = try FixtureRoot()
        let file = root.file("-tmp-my-project", "b1.jsonl")
        #expect(throws: TranscriptSourceError.rootNotFolder(file)) {
            try ClaudeCodeSource(root: file, cache: .inMemory()).listProjects()
        }

        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: root.url.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.url.path) }
        #expect(throws: TranscriptSourceError.rootNotReadable(root.url)) { try root.source().listProjects() }
    }

    @Test func vanishedProjectThrows() throws {
        let root = try FixtureRoot()
        let source = root.source()
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-my-project" })
        try FileManager.default.removeItem(at: project.url)
        #expect(throws: TranscriptSourceError.projectNotReadable(project.url)) { try source.listSessions(in: project) }
    }

    @Test func errorsHaveAHeadlineAndAFix() {
        let home = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude/projects")
        let error = TranscriptSourceError.rootNotFound(home)
        #expect(error.errorDescription == "There’s no folder at ~/.claude/projects.")
        #expect(error.recoverySuggestion?.contains("Settings") == true)
    }
}

@Suite struct ClaudeCodeSessionTests {
    let root: FixtureRoot
    let sessions: [String: SessionSummary]
    let order: [String]

    init() throws {
        root = try FixtureRoot()
        let source = root.source()
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-demo-app" })
        let list = try source.listSessions(in: project)
        order = list.map(\.id)
        sessions = Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
    }

    @Test func sortedNewestFirst() {
        #expect(order == [
            "a7-image-only", "a6-malformed", "a5-slash-only", "a4-reminder-first",
            "a3-custom-title", "a2-no-title", "a1-multiple-titles",
        ])
    }

    @Test func lastAITitleWins() throws {
        let s = try #require(sessions["a1-multiple-titles"])
        #expect(s.title == "Refactor transcript parser")
        #expect(s.firstPrompt == "Refactor the parser")
        #expect(s.cwd == "/tmp/demo-app")
        #expect(s.projectID == "-tmp-demo-app")
        // startedAt is the first timestamp on any record, updatedAt the last.
        #expect(s.startedAt == date("2026-11-01T10:00:00Z"))
        #expect(s.updatedAt == date("2026-11-01T10:00:05Z"))
        #expect(s.hasSubagents)
        let size = try FileManager.default.attributesOfItem(atPath: s.fileURL.path)[.size] as? Int64
        #expect(s.fileSize == size)
    }

    @Test func noTitleFallsBackToFirstPrompt() throws {
        let s = try #require(sessions["a2-no-title"])
        // The assistant text mentions an ai-title record, which must not count as a title.
        #expect(s.title == nil)
        #expect(s.firstPrompt == "Fix the build\n\nIt fails on CI")
        #expect(s.displayTitle == "Fix the build It fails on CI")
        #expect(s.startedAt == date("2026-11-02T09:00:00Z"))
        #expect(!s.hasSubagents)
    }

    @Test func customTitleBeatsAITitle() throws {
        #expect(sessions["a3-custom-title"]?.title == "Release planning")
    }

    @Test func skipsMetaInjectedAndToolResultRecords() throws {
        #expect(sessions["a4-reminder-first"]?.firstPrompt == "What does this function do?")
    }

    @Test func slashCommandIsFallbackPrompt() throws {
        let s = try #require(sessions["a5-slash-only"])
        #expect(s.firstPrompt == "/release v2")
        #expect(s.displayTitle == "/release v2")
        #expect(s.updatedAt == date("2026-11-05T07:00:09Z"))
    }

    @Test func toleratesMalformedLinesAndUnknownTypes() throws {
        let s = try #require(sessions["a6-malformed"])
        #expect(s.firstPrompt == "Survives bad lines")
        #expect(s.startedAt == date("2026-11-06T06:00:00Z"))
    }

    @Test func imageOnlyPrompt() throws {
        #expect(sessions["a7-image-only"]?.firstPrompt == "[Image]")
    }
}

@Suite struct SessionIndexCacheTests {
    @Test func reusesSummaryUntilFileChanges() throws {
        let root = try FixtureRoot()
        let cache = SessionIndexCache.inMemory()
        let source = root.source(cache: cache)
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-demo-app" })
        let original = try #require(try source.listSessions(in: project).first { $0.id == "a1-multiple-titles" })

        // Plant a different summary under the same (path, mtime, size) key. It must be served
        // as is, proving the file isn't re-scanned.
        let file = original.fileURL
        let modified = try #require(try file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
        cache.store(original.with(title: "From cache"), for: file, modified: modified, size: original.fileSize)
        #expect(try source.listSessions(in: project).first { $0.id == original.id }?.title == "From cache")

        // Changing the file invalidates the entry.
        try root.append(#"{"type":"ai-title","aiTitle":"Updated title"}"#, to: file)
        #expect(try source.listSessions(in: project).first { $0.id == original.id }?.title == "Updated title")
    }

    @Test func persistsAcrossInstances() throws {
        let root = try FixtureRoot()
        let cacheURL = root.url.appendingPathComponent("cache/session-index.json")
        let source = root.source(cache: SessionIndexCache(fileURL: cacheURL))
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-my-project" })
        let summary = try #require(try source.listSessions(in: project).first)

        let reloaded = SessionIndexCache(fileURL: cacheURL)
        let modified = try #require(try summary.fileURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
        #expect(reloaded.summary(for: summary.fileURL, modified: modified, size: summary.fileSize) == summary)
    }

    @Test func discardsOtherFormatVersionsAndCorruptFiles() throws {
        let root = try FixtureRoot()
        let cacheURL = root.url.appendingPathComponent("cache/session-index.json")
        let source = root.source(cache: SessionIndexCache(fileURL: cacheURL))
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-my-project" })
        let summary = try #require(try source.listSessions(in: project).first)
        let modified = try #require(try summary.fileURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)

        var stored = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: cacheURL)) as? [String: Any])
        stored["version"] = SessionIndexCache.formatVersion + 1
        try JSONSerialization.data(withJSONObject: stored).write(to: cacheURL)
        #expect(SessionIndexCache(fileURL: cacheURL).summary(for: summary.fileURL, modified: modified, size: summary.fileSize) == nil)

        try Data("{ not json".utf8).write(to: cacheURL)
        #expect(SessionIndexCache(fileURL: cacheURL).summary(for: summary.fileURL, modified: modified, size: summary.fileSize) == nil)
    }

    @Test func prunesDeletedSessions() throws {
        let root = try FixtureRoot()
        let cache = SessionIndexCache.inMemory()
        let source = root.source(cache: cache)
        let project = try #require(try source.listProjects().first { $0.id == "-tmp-demo-app" })
        let doomed = try #require(try source.listSessions(in: project).first { $0.id == "a2-no-title" })
        let modified = try #require(try doomed.fileURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)

        try FileManager.default.removeItem(at: doomed.fileURL)
        #expect(try source.listSessions(in: project).count == 6)
        #expect(cache.summary(for: doomed.fileURL, modified: modified, size: doomed.fileSize) == nil)
    }
}

extension SessionSummary {
    func with(title: String?) -> SessionSummary {
        SessionSummary(
            id: id, projectID: projectID, fileURL: fileURL, title: title, firstPrompt: firstPrompt,
            cwd: cwd, startedAt: startedAt, updatedAt: updatedAt, fileSize: fileSize,
            hasSubagents: hasSubagents)
    }
}
