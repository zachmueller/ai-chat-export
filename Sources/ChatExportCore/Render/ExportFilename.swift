import Foundation

/// File names for exports: `<sanitized title>_<yyyyMMdd_HHmmss>.html` (DESIGN.md "Filename").
public enum ExportFilename {
    static let titleLimit = 80

    /// The file name for a conversation. The timestamp is the session start in `timeZone`.
    public static func make(title: String, startedAt: Date?, timeZone: TimeZone = .current) -> String {
        var name = sanitize(title)
        if let startedAt {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: startedAt)
            func pad(_ value: Int?, _ width: Int) -> String {
                let digits = String(value ?? 0)
                return String(repeating: "0", count: max(0, width - digits.count)) + digits
            }
            name += "_" + pad(c.year, 4) + pad(c.month, 2) + pad(c.day, 2)
                + "_" + pad(c.hour, 2) + pad(c.minute, 2) + pad(c.second, 2)
        }
        return name + ".html"
    }

    /// `name`, or `name (2)`, `name (3)`, … so it's neither in `directory` nor in `reserved`
    /// (names already chosen earlier in the same batch). Comparison ignores case, like APFS.
    public static func unique(_ name: String, in directory: URL, reserved: Set<String> = []) -> String {
        let taken = Set(reserved.map { $0.lowercased() })
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        var candidate = name
        var counter = 2
        while taken.contains(candidate.lowercased())
            || FileManager.default.fileExists(atPath: directory.appendingPathComponent(candidate).path) {
            candidate = "\(base) (\(counter))" + (ext.isEmpty ? "" : ".\(ext)")
            counter += 1
        }
        return candidate
    }

    /// A title made safe as a file name: no path separators, colons, or control characters, no
    /// leading dot, single spaces, and at most `titleLimit` characters.
    static func sanitize(_ title: String) -> String {
        let replaced = String(title.unicodeScalars.map { scalar -> Character in
            if CharacterSet.controlCharacters.contains(scalar) { return " " }
            if "/\\:*?\"<>|".unicodeScalars.contains(scalar) { return "-" }
            return Character(scalar)
        })
        var name = replaced.collapsingWhitespace
        while name.hasPrefix(".") { name.removeFirst() }
        if name.count > titleLimit { name = String(name.prefix(titleLimit)) }
        name = name.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".-")))
        return name.isEmpty ? "Untitled session" : name
    }
}
