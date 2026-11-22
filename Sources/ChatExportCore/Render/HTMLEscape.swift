/// HTML escaping. Every piece of transcript text goes through `escape` before reaching output.
enum HTML {
    /// Escapes `& < > " '`, so the result is safe in text and in double- or single-quoted
    /// attribute values.
    static func escape(_ text: String) -> String {
        var result = ""
        result.unicodeScalars.reserveCapacity(text.unicodeScalars.count)
        for scalar in text.unicodeScalars {
            switch scalar {
            case "&": result += "&amp;"
            case "<": result += "&lt;"
            case ">": result += "&gt;"
            case "\"": result += "&quot;"
            case "'": result += "&#39;"
            default: result.unicodeScalars.append(scalar)
            }
        }
        return result
    }

    /// Whether a link destination may become an `href`. Anything else renders as text.
    static func isSafeLink(_ destination: String) -> Bool {
        let lowered = destination.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ["http://", "https://", "mailto:"].contains { lowered.hasPrefix($0) }
    }
}
