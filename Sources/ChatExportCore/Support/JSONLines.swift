import Foundation

/// Byte-level helpers for scanning JSONL files without decoding every line. All ranges are byte
/// offsets into the buffer and exclude the trailing newline.
enum JSONLines {
    private static let newline = UInt8(ascii: "\n")

    /// Calls `body` with each non-empty line in file order until it returns false.
    static func forEachLine(in bytes: UnsafeRawBufferPointer, _ body: (Range<Int>) -> Bool) {
        guard let base = bytes.baseAddress else { return }
        var start = 0
        while start < bytes.count {
            let end = memchr(base + start, Int32(newline), bytes.count - start)
                .map { base.distance(to: UnsafeRawPointer($0)) } ?? bytes.count
            if end > start, !body(start..<end) { return }
            start = end + 1
        }
    }

    /// Calls `body` with each non-empty line from the end backwards until it returns false.
    static func forEachLineReversed(in bytes: UnsafeRawBufferPointer, _ body: (Range<Int>) -> Bool) {
        var end = bytes.count
        while end > 0 {
            var start = end
            while start > 0, bytes[start - 1] != newline { start -= 1 }
            if start < end, !body(start..<end) { return }
            end = start - 1
        }
    }

    /// Calls `body` with each line containing `token`, in file order, until it returns false.
    /// Uses `memmem`, so lines without the token cost almost nothing.
    static func forEachLine(
        containing token: String, in bytes: UnsafeRawBufferPointer, _ body: (Range<Int>) -> Bool
    ) {
        guard let base = bytes.baseAddress else { return }
        let needle = Array(token.utf8)
        var searchFrom = 0
        while searchFrom < bytes.count {
            guard let hit = needle.withUnsafeBytes({
                memmem(base + searchFrom, bytes.count - searchFrom, $0.baseAddress, $0.count)
            }) else { return }
            let hitOffset = base.distance(to: UnsafeRawPointer(hit))
            var lineStart = hitOffset
            while lineStart > 0, bytes[lineStart - 1] != newline { lineStart -= 1 }
            let lineEnd = memchr(base + hitOffset, Int32(newline), bytes.count - hitOffset)
                .map { base.distance(to: UnsafeRawPointer($0)) } ?? bytes.count
            if !body(lineStart..<lineEnd) { return }
            searchFrom = lineEnd + 1
        }
    }

    /// Whether the line at `range` contains `token`.
    static func line(_ range: Range<Int>, in bytes: UnsafeRawBufferPointer, contains token: String) -> Bool {
        guard let base = bytes.baseAddress else { return false }
        let needle = Array(token.utf8)
        return needle.withUnsafeBytes {
            memmem(base + range.lowerBound, range.count, $0.baseAddress, $0.count) != nil
        }
    }

    /// The line decoded as a JSON object, or nil if it's malformed or not an object.
    static func object(at range: Range<Int>, in bytes: UnsafeRawBufferPointer) -> [String: Any]? {
        guard let base = bytes.baseAddress else { return nil }
        let data = Data(
            bytesNoCopy: UnsafeMutableRawPointer(mutating: base + range.lowerBound),
            count: range.count, deallocator: .none)
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}
