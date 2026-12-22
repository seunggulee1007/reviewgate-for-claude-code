import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7: which block rows are open.
@Suite struct GuideRowOpennessTests {
    private let risk = GuideRisk(line: 12, text: "기본값 cart=[] 는 호출끼리 공유돼요")

    @Test func aRowIsOpenUnlessItIsRoutineWithNothingToRead() {
        #expect(GuideBlock(start: 1, end: 2, level: .risk, does: "a", risks: [risk]).opensByDefault(known: false))
        #expect(GuideBlock(start: 1, end: 2, level: .risk, does: "a").opensByDefault(known: false))
        #expect(GuideBlock(start: 1, end: 2, level: .check, does: "a").opensByDefault(known: false))
        #expect(GuideBlock(start: 1, end: 2, level: .routine, does: "a", risks: [risk]).opensByDefault(known: true))
        #expect(!GuideBlock(start: 1, end: 2, level: .routine, does: "a").opensByDefault(known: false))
        #expect(!GuideBlock(start: 1, end: 2, level: .routine, does: "a").opensByDefault(known: true))
    }

    /// 0.6.8: a Java reader of a Python change never saw its syntax notes — every routine row started closed.
    @Test func syntaxNotesOpenARoutineRowInALanguageTheUserDoesNotKnow() {
        let noted = GuideBlock(start: 1, end: 2, level: .routine, does: "a",
                               syntax: [GuideSyntax(term: "next(gen, None)", text: "첫 값, 없으면 None")])
        #expect(noted.opensByDefault(known: false))
        #expect(!noted.opensByDefault(known: true))
        var rows = GuideRowOpenness()
        #expect(rows.isOpen("tools/sync.py", noted, known: false))
        rows.toggle("tools/sync.py", noted, known: false)   // closed by the user, it stays closed
        #expect(!rows.isOpen("tools/sync.py", noted, known: false))
    }

    @Test func aClickFlipsWhatTheRowShowsAndIsRemembered() {
        let open = GuideBlock(start: 10, end: 22, level: .risk, does: "a", risks: [risk])
        let closed = GuideBlock(start: 30, end: 31, level: .routine, does: "b")
        var rows = GuideRowOpenness()
        #expect(rows.isOpen("shop/cart.py", open, known: false))
        #expect(!rows.isOpen("shop/cart.py", closed, known: false))

        rows.toggle("shop/cart.py", open, known: false)     // a default-open row closed stays closed
        rows.toggle("shop/cart.py", closed, known: false)   // a default-closed row opened stays open
        #expect(!rows.isOpen("shop/cart.py", open, known: false))
        #expect(rows.isOpen("shop/cart.py", closed, known: false))

        rows.toggle("shop/cart.py", open, known: false)
        #expect(rows.isOpen("shop/cart.py", open, known: false))
    }

    @Test func thePickIsPerFileAndRangeAndOutlivesARewrite() {
        let block = GuideBlock(start: 10, end: 22, level: .risk, does: "a", risks: [risk])
        var rows = GuideRowOpenness()
        rows.toggle("shop/cart.py", block, known: false)
        #expect(!rows.isOpen("shop/cart.py", block, known: false))
        #expect(rows.isOpen("shop/order.py", block, known: false))   // another file: its own default
        #expect(rows.isOpen("shop/cart.py", GuideBlock(start: 10, end: 23, level: .risk, risks: [risk]), known: false))   // another range
        // The same range written again (another level, other text): the user's pick still holds.
        #expect(!rows.isOpen("shop/cart.py", GuideBlock(start: 10, end: 22, level: .check, does: "c"), known: false))
    }
}
