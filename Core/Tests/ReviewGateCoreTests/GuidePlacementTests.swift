import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79.7: where the guide's block rows and risk marks go in a review diff.
@Suite struct GuidePlacementTests {
    private func line(_ id: Int, _ kind: DiffLineKind, old: Int? = nil, new: Int? = nil) -> DiffDisplayItem {
        let diffLine = DiffLine(id: id, kind: kind, oldNo: old, newNo: new, text: "")
        return DiffDisplayItem(id: DiffDisplayItem.key(diffLine), kind: .line(diffLine))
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
        let rows = GuidePlacement.rows(items: items, blocks: [replaced])
        #expect(rows == ["L1": [replaced]])   // above −10 −11, not +10
    }

    @Test func aRangeStartingOutsideTheDiffTakesItsFirstShownLine() {
        let wide = GuideBlock(start: 5, end: 11)   // 5–9 not in the diff: +10 is the first shown, the removed lines lead it
        let tail = GuideBlock(start: 12, end: 12)   // after an added line: no removed line to move above
        let rows = GuidePlacement.rows(items: items, blocks: [tail, wide])
        #expect(rows["L1"] == [wide])
        #expect(rows["L5"] == [tail])
    }

    @Test func theMoveStopsAtTheHunkAndAtAnAddedLine() {
        let second = GuideBlock(start: 41, end: 43)
        let afterRemoval = GuideBlock(start: 43, end: 43)   // −42 directly before 43: the row goes above it
        let rows = GuidePlacement.rows(items: items, blocks: [second, afterRemoval])
        #expect(rows["L7"] == [second])   // never above the hunk header
        #expect(rows["L9"] == [afterRemoval])
    }

    @Test func nothingShownMeansNoRowAndRevealedLinesCount() {
        let hidden = GuideBlock(start: 20, end: 30)   // inside the gap
        #expect(GuidePlacement.rows(items: items, blocks: [hidden]).isEmpty)
        var opened = items
        opened.insert(revealed(25), at: 6)
        #expect(GuidePlacement.rows(items: opened, blocks: [hidden]) == ["C25": [hidden]])
        #expect(GuidePlacement.rows(items: [], blocks: [hidden]).isEmpty)
        #expect(GuidePlacement.rows(items: items, blocks: []).isEmpty)
    }

    @Test func blocksAtOneLineKeepTheirOrder() {
        let first = GuideBlock(start: 10, end: 10)
        let second = GuideBlock(start: 11, end: 12)
        let rows = GuidePlacement.rows(items: [line(3, .add, new: 10), line(5, .context, old: 12, new: 12)], blocks: [second, first])
        #expect(rows["L3"] == [first])
        #expect(rows["L5"] == [second])   // 11 is not shown: its first shown line is 12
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
}
