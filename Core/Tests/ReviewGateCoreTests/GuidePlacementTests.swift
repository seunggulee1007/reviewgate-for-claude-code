import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7: where the guide's block rows and risk marks go in a review diff.
@Suite struct GuidePlacementTests {
    private func line(_ id: Int, _ kind: DiffLineKind, old: Int? = nil, new: Int? = nil) -> DiffDisplayItem {
        let diffLine = DiffLine(id: id, kind: kind, oldNo: old, newNo: new, text: "")
        return DiffDisplayItem(id: DiffDisplayItem.key(diffLine), kind: .line(diffLine))
    }

    /// The block rows only (no note moves to a line in these vectors).
    private func placed(items: [DiffDisplayItem], blocks: [GuideBlock]) -> [String: [GuideBlock]] {
        GuidePlacement.rows(items: items, blocks: blocks).mapValues { $0.map(\.block) }
    }

    private func revealed(_ number: Int) -> DiffDisplayItem {
        let diffLine = DiffLine(id: -number, kind: .context, oldNo: number, newNo: number, text: "")
        return DiffDisplayItem(id: DiffDisplayItem.key(diffLine), kind: .context(diffLine))
    }

    /// @@ -10,2 +10,3 @@ · −10 −11 · +10 +11 · 12 · (gap) · @@ -40,2 +41,3 @@ · 41 · +42 · −42 · 43
    private var items: [DiffDisplayItem] {
        [line(0, .hunkHeader), line(1, .del, old: 10), line(2, .del, old: 11), line(3, .add, new: 10), line(4, .add, new: 11),
         line(5, .context, old: 12, new: 12),
         DiffDisplayItem(id: "X0", kind: .expander(gap: 0, hidden: 26, up: true, down: true, revealed: 0)),
         line(6, .hunkHeader), line(7, .context, old: 40, new: 41), line(8, .add, new: 42), line(9, .del, old: 41),
         line(10, .context, old: 42, new: 43)]
    }

    @Test func aRowGoesAboveTheFirstShownLineOfItsRangeAndTheRemovedLinesJustBeforeIt() {
        let replaced = GuideBlock(start: 10, end: 12, level: .risk, does: "바꿨어요")
        let rows = placed(items: items, blocks: [replaced])
        #expect(rows == ["L1": [replaced]])   // above −10 −11, not +10
    }

    @Test func aRangeStartingOutsideTheDiffTakesItsFirstShownLine() {
        let wide = GuideBlock(start: 5, end: 11)   // 5–9 not in the diff: +10 is the first shown, the removed lines lead it
        let tail = GuideBlock(start: 12, end: 12)   // after an added line: no removed line to move above
        let rows = placed(items: items, blocks: [tail, wide])
        #expect(rows["L1"] == [wide])
        #expect(rows["L5"] == [tail])
    }

    @Test func theMoveStopsAtTheHunkAndAtAnAddedLine() {
        let second = GuideBlock(start: 41, end: 43)
        let afterRemoval = GuideBlock(start: 43, end: 43)   // −42 directly before 43: the row goes above it
        let rows = placed(items: items, blocks: [second, afterRemoval])
        #expect(rows["L7"] == [second])   // never above the hunk header
        #expect(rows["L9"] == [afterRemoval])
    }

    @Test func nothingShownMeansNoRowAndRevealedLinesCount() {
        let hidden = GuideBlock(start: 20, end: 30)   // inside the gap
        #expect(placed(items: items, blocks: [hidden]).isEmpty)
        var opened = items
        opened.insert(revealed(25), at: 6)
        #expect(placed(items: opened, blocks: [hidden]) == ["C25": [hidden]])
        #expect(placed(items: [], blocks: [hidden]).isEmpty)
        #expect(placed(items: items, blocks: []).isEmpty)
    }

    @Test func blocksAtOneLineKeepTheirOrder() {
        let first = GuideBlock(start: 10, end: 10)
        let second = GuideBlock(start: 11, end: 12)
        let rows = placed(items: [line(3, .add, new: 10), line(5, .context, old: 12, new: 12)], blocks: [second, first])
        #expect(rows["L3"] == [first])
        #expect(rows["L5"] == [second])   // 11 is not shown: its first shown line is 12
    }

    /// A block that only removes lines has no new-side line of its own. Anchored at the new line just below the removal, its
    /// row sits right above the removed lines; anchored at the line above (the engine's prompt so far), one line too high,
    /// above unchanged code — the engine is to anchor below (the line above only at the file's end, where none follows).
    @Test func aRemovalOnlyBlockAnchoredJustBelowItHasItsRowAboveTheRemovedLines() {
        // 36 · 37 · −38 checkPermission(user); · 38 (was 39)
        let middle = [line(0, .hunkHeader), line(1, .context, old: 36, new: 36), line(2, .context, old: 37, new: 37),
                      line(3, .del, old: 38), line(4, .context, old: 39, new: 38)]
        let below = GuideBlock(start: 38, end: 38, level: .risk, risks: [GuideRisk(line: 38, text: "권한 검사를 지웠어요")])
        #expect(placed(items: middle, blocks: [below]) == ["L3": [below]])   // above −38
        #expect(GuidePlacement.riskLines([below]) == [38: ["권한 검사를 지웠어요"]])   // ▲ on the line the removal now runs into
        let above = GuideBlock(start: 37, end: 37, level: .risk)
        #expect(placed(items: middle, blocks: [above]) == ["L2": [above]])   // above the unchanged 37
        // The file's end: nothing follows the removal, the line above takes it.
        let atEnd = [line(0, .hunkHeader), line(1, .context, old: 36, new: 36), line(2, .context, old: 37, new: 37), line(3, .del, old: 38)]
        #expect(placed(items: atEnd, blocks: [above]) == ["L2": [above]])
    }

    @Test func aRiskMarksItsLineInsideItsBlock() {
        let blocks = [
            GuideBlock(start: 38, end: 46, level: .risk, risks: [GuideRisk(line: 44, text: "트랜잭션 밖이에요"), GuideRisk(text: "줄 없음"),
                                                               GuideRisk(line: 80, text: "블록 밖")]),
            GuideBlock(start: 44, end: 50, level: .check, risks: [GuideRisk(line: 44, text: "두 번째")]),
        ]
        #expect(GuidePlacement.riskLines(blocks) == [44: ["트랜잭션 밖이에요", "두 번째"]])
        #expect(GuidePlacement.riskLines([]).isEmpty)
    }

    /// The same vectors as Electron's guide.test.ts ("a note naming a line …").
    /// @@ · 10 · −11 · +11 · +12 · −12 · 13 · (gap) · @@ · 20
    private var noted: [DiffDisplayItem] {
        [line(0, .hunkHeader), line(1, .context, old: 10, new: 10), line(2, .del, old: 11), line(3, .add, new: 11), line(4, .add, new: 12),
         line(5, .del, old: 12), line(6, .context, old: 13, new: 13),
         DiffDisplayItem(id: "X0", kind: .expander(gap: 0, hidden: 5, up: true, down: true, revealed: 0)),
         line(7, .hunkHeader), line(8, .context, old: 19, new: 20)]
    }

    @Test func aNoteNamingAnotherShownLineOfItsBlockGoesRightAboveThatLine() {
        let block = GuideBlock(start: 10, end: 20, level: .risk, does: "장바구니 합계를 셈해요",
                               risks: [GuideRisk(line: 10, text: "r10"), GuideRisk(text: "whole"), GuideRisk(line: 12, text: "r12")],
                               syntax: [GuideSyntax(line: 11, term: "with", text: "s11"), GuideSyntax(line: 12, term: "yield", text: "s12"),
                                        GuideSyntax(line: 13, term: "lambda", text: "s13"), GuideSyntax(line: 16, term: "*args", text: "s16"),
                                        GuideSyntax(line: 20, term: "@property", text: "s20")])
        let rows = GuidePlacement.rows(items: noted, blocks: [block])
        #expect(rows == [
            // The block's row: its own line's note, the one about the block, the one on a folded line.
            "L1": [GuideRow(block: block, risks: [GuideRisk(line: 10, text: "r10"), GuideRisk(text: "whole")],
                            syntax: [GuideSyntax(line: 16, term: "*args", text: "s16")])],
            "L2": [GuideRow(block: block, line: 11, syntax: [GuideSyntax(line: 11, term: "with", text: "s11")])],   // above −11
            "L4": [GuideRow(block: block, line: 12, risks: [GuideRisk(line: 12, text: "r12")],
                            syntax: [GuideSyntax(line: 12, term: "yield", text: "s12")])],   // after an added line: no move
            "L5": [GuideRow(block: block, line: 13, syntax: [GuideSyntax(line: 13, term: "lambda", text: "s13")])],   // above −12
            "L8": [GuideRow(block: block, line: 20, syntax: [GuideSyntax(line: 20, term: "@property", text: "s20")])],   // never above the header
        ])
    }

    @Test func aNoteOnTheBlockRowsLineOrAFoldedLineStaysAndARevealedLineTakesIt() {
        // 5–9 not in the diff: the block's row is at 10, so 10's note stays; 7 is not shown; 16 shows once its gap opens.
        let block = GuideBlock(start: 5, end: 16, level: .check,
                               syntax: [GuideSyntax(line: 7, term: "a", text: "7"), GuideSyntax(line: 10, term: "b", text: "10"),
                                        GuideSyntax(line: 16, term: "c", text: "16")])
        #expect(GuidePlacement.rows(items: noted, blocks: [block]) == ["L1": [GuideRow(block: block, syntax: block.syntax)]])
        var opened = noted
        opened.insert(revealed(16), at: 8)
        #expect(GuidePlacement.rows(items: opened, blocks: [block]) == [
            "L1": [GuideRow(block: block, syntax: [GuideSyntax(line: 7, term: "a", text: "7"), GuideSyntax(line: 10, term: "b", text: "10")])],
            "C16": [GuideRow(block: block, line: 16, syntax: [GuideSyntax(line: 16, term: "c", text: "16")])],
        ])
        // A block without lines on its notes keeps them all in its row.
        let plain = GuideBlock(start: 10, end: 13, risks: [GuideRisk(text: "r")], syntax: [GuideSyntax(term: "t", text: "x")])
        #expect(GuidePlacement.rows(items: noted, blocks: [plain]) == ["L1": [GuideRow(block: plain, risks: plain.risks, syntax: plain.syntax)]])
    }
}
