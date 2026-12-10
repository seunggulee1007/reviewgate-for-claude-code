import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7: which block rows are open.
@Suite struct GuideRowOpennessTests {
    private let risk = GuideRisk(line: 12, text: "기본값 cart=[] 는 호출끼리 공유돼요")

    @Test func aRowIsOpenUnlessItIsRoutineWithoutRisks() {
        #expect(GuideBlock(start: 1, end: 2, level: .risk, does: "a", risks: [risk]).opensByDefault)
        #expect(GuideBlock(start: 1, end: 2, level: .risk, does: "a").opensByDefault)
        #expect(GuideBlock(start: 1, end: 2, level: .check, does: "a").opensByDefault)
        #expect(GuideBlock(start: 1, end: 2, level: .routine, does: "a", risks: [risk]).opensByDefault)
        #expect(!GuideBlock(start: 1, end: 2, level: .routine, does: "a").opensByDefault)
        // Syntax notes alone do not open a routine row.
        #expect(!GuideBlock(start: 1, end: 2, level: .routine, does: "a",
                            syntax: [GuideSyntax(term: "next(gen, None)", text: "첫 값, 없으면 None")]).opensByDefault)
    }

    @Test func aClickFlipsWhatTheRowShowsAndIsRemembered() {
        let open = GuideBlock(start: 10, end: 22, level: .risk, does: "a", risks: [risk])
        let closed = GuideBlock(start: 30, end: 31, level: .routine, does: "b")
        var rows = GuideRowOpenness()
        #expect(rows.isOpen("shop/cart.py", open))
        #expect(!rows.isOpen("shop/cart.py", closed))

        rows.toggle("shop/cart.py", open)     // a default-open row closed stays closed
        rows.toggle("shop/cart.py", closed)   // a default-closed row opened stays open
        #expect(!rows.isOpen("shop/cart.py", open))
        #expect(rows.isOpen("shop/cart.py", closed))

        rows.toggle("shop/cart.py", open)
        #expect(rows.isOpen("shop/cart.py", open))
    }

    @Test func thePickIsPerFileAndRangeAndOutlivesARewrite() {
        let block = GuideBlock(start: 10, end: 22, level: .risk, does: "a", risks: [risk])
        var rows = GuideRowOpenness()
        rows.toggle("shop/cart.py", block)
        #expect(!rows.isOpen("shop/cart.py", block))
        #expect(rows.isOpen("shop/order.py", block))   // another file: its own default
        #expect(rows.isOpen("shop/cart.py", GuideBlock(start: 10, end: 23, level: .risk, risks: [risk])))   // another range
        // The same range written again (another level, other text): the user's pick still holds.
        #expect(!rows.isOpen("shop/cart.py", GuideBlock(start: 10, end: 22, level: .check, does: "c")))
    }
}
