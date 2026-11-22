import Foundation

enum Timestamp {
    /// Parses ISO 8601 timestamps as written in transcripts, with or without fractional seconds.
    static func parse(_ value: Any?) -> Date? {
        guard let string = value as? String else { return nil }
        if let date = try? Date(string, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            return date
        }
        return try? Date(string, strategy: Date.ISO8601FormatStyle())
    }
}
