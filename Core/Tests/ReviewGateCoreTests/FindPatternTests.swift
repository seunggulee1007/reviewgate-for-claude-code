import Foundation
import Testing
@testable import ReviewGateCore

struct FindPatternTests {
    private func found(_ query: String, _ text: String, _ options: FindOptions = FindOptions()) -> [String] {
        DiffFind.ranges(of: query, in: text, options: options).map { String(text[$0]) }
    }

    private let rows: [DiffFind.Row] = [.init(key: "a", text: "let userId = id"), .init(key: "b", text: "UserID(x)"),
                                        .init(key: "c", text: "// 주문 요약"), .init(key: "d", text: "주문서 a.b")]

    @Test func matchCase() {
        let aa = FindOptions(caseSensitive: true)
        #expect(found("user", "user User USER", aa) == ["user"])
        #expect(DiffFind.matches(query: "UserID", in: rows, options: aa) == ["b"])
        #expect(DiffFind.matches(query: "userid", in: rows) == ["a", "b"])
    }

    @Test func wholeWord() {
        let w = FindOptions(wholeWord: true)
        #expect(found("id", "userId id ids Id", w) == ["id", "Id"])
        #expect(DiffFind.matches(query: "주문", in: rows, options: w) == ["c"])
        #expect(DiffFind.matches(query: "a.b", in: rows, options: w) == ["d"])   // the dot is a dot
        #expect(found("a.b", "axb a.b", w) == ["a.b"])
        #expect(found("id", "userId id", FindOptions(caseSensitive: true, wholeWord: true)) == ["id"])
    }

    @Test func regularExpression() {
        let re = FindOptions(regex: true)
        #expect(found(#"user\w+"#, "userId = UserName", re) == ["userId", "UserName"])
        #expect(found(#"user\w+"#, "userId = UserName", FindOptions(caseSensitive: true, regex: true)) == ["userId"])
        #expect(found("a|ab", "ab cab", FindOptions(wholeWord: true, regex: true)) == ["ab"])
        #expect(found("x*", "abc", re).isEmpty)          // empty matches are no matches
        #expect(DiffFind.matches(query: "x*", in: rows, options: re) == ["b"])
        #expect(found("^let", "let a\nlet b", re).count == 2)
        #expect(found("= ", "a = b", re) == ["= "])      // a regex is not trimmed
        #expect(found("   ", "a   b", re).isEmpty)
        #expect(DiffFind.column(of: "i.", in: "\tlet id", options: re) == 4 + 4)
    }

    @Test func invalidExpressionFindsNothingAndSaysWhy() {
        for query in ["(", "a)(b", "[z"] {
            let pattern = FindPattern(query, options: FindOptions(wholeWord: true, regex: true))
            #expect(pattern.error?.isEmpty == false)
            #expect(pattern.ranges(in: "a)(b ([z").isEmpty)
            #expect(DiffFind.matches(pattern, in: rows).isEmpty)
        }
        #expect(FindPattern("(", options: FindOptions()).error == nil)
        #expect(found("(", "f(x)") == ["("])
    }

    @Test func chatSearchOptions() {
        let nodes = TranscriptNode.build([.user(id: UUID(), text: "Café token"),
                                            .assistant(id: UUID(), text: "tokens", streaming: false)])
        #expect(TranscriptSearch.matches("cafe", in: nodes).count == 1)
        #expect(TranscriptSearch.matches("cafe", in: nodes, options: FindOptions(caseSensitive: true)).isEmpty)
        #expect(TranscriptSearch.matches("token", in: nodes, options: FindOptions(wholeWord: true)).count == 1)
        #expect(TranscriptSearch.matches("tok.ns", in: nodes, options: FindOptions(regex: true)).count == 1)
        #expect(TranscriptSearch.matches("(", in: nodes, options: FindOptions(regex: true)).isEmpty)
    }
}
