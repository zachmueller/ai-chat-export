import Foundation
import Testing

@testable import ChatExportCore

@Suite struct HarnessMarkupTests {
    @Test func stripsEveryInjectedSpan() {
        let text = "<system-reminder>a</system-reminder>Keep<system-reminder>\nb\n</system-reminder> this<local-command-caveat>c</local-command-caveat>"
        #expect(HarnessMarkup.classify(text) == .prompt("Keep this"))
    }

    @Test func leavesUnterminatedSpanAlone() {
        #expect(HarnessMarkup.classify("<system-reminder>no end") == .prompt("<system-reminder>no end"))
    }

    @Test func onlyInjectedContentIsEmpty() {
        #expect(HarnessMarkup.classify("  <system-reminder>x</system-reminder>\n") == .empty)
    }

    @Test func slashCommandInEitherTagOrder() {
        #expect(HarnessMarkup.classify("<command-name>/model</command-name>")
            == .slashCommand(name: "/model", args: ""))
        #expect(HarnessMarkup.classify("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>123</command-args>")
            == .slashCommand(name: "/review", args: "123"))
    }

    @Test func commandOutputAndTaskNotification() {
        #expect(HarnessMarkup.classify("<local-command-stdout>Set model</local-command-stdout>") == .commandOutput("Set model"))
        let note = "<task-notification><task-id>t</task-id></task-notification>"
        #expect(HarnessMarkup.classify(note) == .taskNotification(note))
    }
}

@Suite struct SessionSummaryTests {
    func summary(title: String? = nil, prompt: String? = nil) -> SessionSummary {
        SessionSummary(
            id: "s", projectID: "p", fileURL: URL(fileURLWithPath: "/tmp/s.jsonl"), title: title,
            firstPrompt: prompt, cwd: nil, startedAt: .distantPast, updatedAt: .distantPast,
            fileSize: 0, hasSubagents: false)
    }

    @Test func searchIsCaseAndDiacriticInsensitive() {
        let s = summary(title: "Recipe parser", prompt: "Café crème recipe parser")
        #expect(s.matches("CAFE CREME"))
        #expect(s.matches("recipe"))
        #expect(s.matches("  "))
        #expect(!s.matches("pizza"))
        #expect(!summary().matches("x"))
    }

    @Test func displayTitleTruncatesLongPrompts() {
        let long = String(repeating: "word ", count: 50)
        let title = summary(prompt: long).displayTitle
        #expect(title.count == SessionSummary.displayTitleLimit)
        #expect(title.hasSuffix("…"))
        #expect(summary().displayTitle == "Untitled session")
        #expect(summary(title: "Set", prompt: "Ignored").displayTitle == "Set")
    }
}

@Suite struct JSONLinesTests {
    func lines(_ text: String, reversed: Bool = false) -> [String] {
        let data = Data(text.utf8)
        return data.withUnsafeBytes { bytes in
            var result: [String] = []
            let collect: (Range<Int>) -> Bool = {
                result.append(String(decoding: data[$0], as: UTF8.self))
                return true
            }
            if reversed {
                JSONLines.forEachLineReversed(in: bytes, collect)
            } else {
                JSONLines.forEachLine(in: bytes, collect)
            }
            return result
        }
    }

    @Test func iteratesBothDirectionsSkippingBlankLines() {
        let text = "a\n\nbb\nccc\n"
        #expect(lines(text) == ["a", "bb", "ccc"])
        #expect(lines(text, reversed: true) == ["ccc", "bb", "a"])
        #expect(lines("only") == ["only"])
        #expect(lines("only", reversed: true) == ["only"])
        #expect(lines("").isEmpty)
    }

    @Test func findsLinesContainingToken() {
        let data = Data("x \"t\" 1\nnone\n\"t\" twice \"t\"\nlast \"t\"".utf8)
        let found = data.withUnsafeBytes { bytes in
            var result: [String] = []
            JSONLines.forEachLine(containing: "\"t\"", in: bytes) {
                result.append(String(decoding: data[$0], as: UTF8.self))
                return true
            }
            return result
        }
        #expect(found == ["x \"t\" 1", "\"t\" twice \"t\"", "last \"t\""])
    }
}

@Test func parsesTimestampsWithAndWithoutFractionalSeconds() {
    #expect(Timestamp.parse("2026-11-01T10:00:00.250Z") == date("2026-11-01T10:00:00Z").addingTimeInterval(0.25))
    #expect(Timestamp.parse("2026-11-01T10:00:00Z") == date("2026-11-01T10:00:00Z"))
    #expect(Timestamp.parse("yesterday") == nil)
    #expect(Timestamp.parse(42) == nil)
}
