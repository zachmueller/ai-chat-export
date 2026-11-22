import Foundation
import os

/// Claude Code transcripts under `~/.claude/projects` (DESIGN.md "Claude Code transcript format").
public final class ClaudeCodeSource: TranscriptSource {
    public static var defaultRoot: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".claude/projects", isDirectory: true)
    }

    public let root: URL
    public let cache: SessionIndexCache
    public var id: String { "claude-code" }
    public var displayName: String { "Claude Code" }

    private static let log = Logger(subsystem: "local.ai-chat-export", category: "claude-code")

    public init(root: URL = ClaudeCodeSource.defaultRoot, cache: SessionIndexCache? = nil) {
        self.root = root
        self.cache = cache ?? SessionIndexCache(fileURL: SessionIndexCache.defaultURL)
    }

    public func listProjects() throws -> [ProjectRef] {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: root.path, isDirectory: &isDirectory) else {
            throw TranscriptSourceError.rootNotFound(root)
        }
        guard isDirectory.boolValue else { throw TranscriptSourceError.rootNotFolder(root) }

        let folders: [URL]
        do {
            folders = try FileManager.default.contentsOfDirectory(
                at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles])
        } catch {
            throw TranscriptSourceError.rootNotReadable(root)
        }

        let projects = folders.compactMap { folder -> ProjectRef? in
            guard (try? folder.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true,
                  let files = try? sessionFiles(in: folder),
                  let newest = files.max(by: { $0.modified < $1.modified })
            else { return nil }
            let cwd = cache.summary(for: newest.url, modified: newest.modified, size: newest.size)?.cwd
                ?? SessionIndexer.readCWD(newest.url)
            return ProjectRef(
                id: folder.lastPathComponent,
                displayName: cwd ?? folder.lastPathComponent,
                url: folder,
                sessionCount: files.count,
                lastActivity: newest.modified)
        }
        return projects.sorted { $0.lastActivity > $1.lastActivity }
    }

    public func listSessions(in project: ProjectRef) throws -> [SessionSummary] {
        let files: [SessionIndexer.FileInfo]
        do {
            files = try sessionFiles(in: project.url)
        } catch {
            throw TranscriptSourceError.projectNotReadable(project.url)
        }
        let results = IndexedResults<SessionSummary>(count: files.count)
        DispatchQueue.concurrentPerform(iterations: files.count) { index in
            let file = files[index]
            if let cached = cache.summary(for: file.url, modified: file.modified, size: file.size) {
                results[index] = cached
                return
            }
            do {
                let summary = try SessionIndexer.summarize(file, projectID: project.id)
                cache.store(summary, for: file.url, modified: file.modified, size: file.size)
                results[index] = summary
            } catch {
                Self.log.error("Skipping unreadable session: \(error.localizedDescription, privacy: .public)")
            }
        }
        cache.prune(directory: project.url, keeping: Set(files.map(\.url.path)))
        do {
            try cache.save()
        } catch {
            Self.log.error("Couldn't save index cache: \(error.localizedDescription, privacy: .public)")
        }
        return results.values.sorted { $0.updatedAt > $1.updatedAt }
    }

    public func loadConversation(_ session: SessionSummary) throws -> Conversation {
        let folder = session.fileURL.deletingLastPathComponent()
            .appendingPathComponent(session.id, isDirectory: true)
        let parser = TranscriptParser(
            sessionDirectory: FileManager.default.fileExists(atPath: folder.path) ? folder : nil)
        return try parser.parse(fileURL: session.fileURL, id: session.id)
    }

    /// Top-level `*.jsonl` files in a project folder. Subagent transcripts live deeper and are
    /// excluded.
    private func sessionFiles(in folder: URL) throws -> [SessionIndexer.FileInfo] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey, .fileSizeKey]
        return try FileManager.default
            .contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles])
            .compactMap { url in
                guard url.pathExtension == "jsonl",
                      let values = try? url.resourceValues(forKeys: keys),
                      values.isRegularFile == true,
                      let modified = values.contentModificationDate
                else { return nil }
                return SessionIndexer.FileInfo(url: url, modified: modified, size: Int64(values.fileSize ?? 0))
            }
    }
}

/// Fixed-size results filled concurrently by index.
private final class IndexedResults<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [Value?]

    init(count: Int) { storage = Array(repeating: nil, count: count) }

    subscript(index: Int) -> Value? {
        get { lock.withLock { storage[index] } }
        set { lock.withLock { storage[index] = newValue } }
    }

    var values: [Value] { lock.withLock { storage.compactMap { $0 } } }
}
