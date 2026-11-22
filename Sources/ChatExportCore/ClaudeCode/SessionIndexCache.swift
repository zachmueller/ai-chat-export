import Foundation
import os

/// Session summaries keyed by `(path, mtime, size)`, so later launches only re-scan changed
/// files. Thread-safe. Persisted as JSON when given a file URL.
public final class SessionIndexCache: @unchecked Sendable {
    /// Bump when indexing logic changes, so stale summaries are discarded.
    static let formatVersion = 1

    public static var defaultURL: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ai-chat-export", isDirectory: true)
            .appendingPathComponent("session-index.json")
    }

    private struct Entry: Codable {
        var modified: Date
        var size: Int64
        var summary: SessionSummary
    }

    private struct Stored: Codable {
        var version: Int
        var entries: [String: Entry]
    }

    public let fileURL: URL?
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]
    private var dirty = false
    private static let log = Logger(subsystem: "local.ai-chat-export", category: "index-cache")

    /// A cache backed by `fileURL`, or in memory only when it's nil. A missing, unreadable, or
    /// outdated cache file starts empty.
    public init(fileURL: URL?) {
        self.fileURL = fileURL
        guard let fileURL, let data = try? Data(contentsOf: fileURL) else { return }
        do {
            let stored = try JSONDecoder().decode(Stored.self, from: data)
            if stored.version == Self.formatVersion { entries = stored.entries }
        } catch {
            Self.log.info("Ignoring unreadable cache: \(error.localizedDescription, privacy: .public)")
        }
    }

    public static func inMemory() -> SessionIndexCache { SessionIndexCache(fileURL: nil) }

    func summary(for url: URL, modified: Date, size: Int64) -> SessionSummary? {
        lock.withLock {
            guard let entry = entries[url.path], entry.modified == modified, entry.size == size
            else { return nil }
            return entry.summary
        }
    }

    func store(_ summary: SessionSummary, for url: URL, modified: Date, size: Int64) {
        lock.withLock {
            entries[url.path] = Entry(modified: modified, size: size, summary: summary)
            dirty = true
        }
    }

    /// Drops entries for files directly in `directory` that aren't in `paths`.
    func prune(directory: URL, keeping paths: Set<String>) {
        lock.withLock {
            let stale = entries.keys.filter {
                ($0 as NSString).deletingLastPathComponent == directory.path && !paths.contains($0)
            }
            for key in stale { entries.removeValue(forKey: key) }
            if !stale.isEmpty { dirty = true }
        }
    }

    /// Writes the cache if anything changed. A no-op for in-memory caches.
    public func save() throws {
        guard let fileURL else { return }
        let data: Data? = try lock.withLock {
            guard dirty else { return nil }
            dirty = false
            return try JSONEncoder().encode(Stored(version: Self.formatVersion, entries: entries))
        }
        guard let data else { return }
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: fileURL, options: .atomic)
    }
}
