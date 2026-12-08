import Foundation
import Testing
@testable import ReviewGateCore

/// MARK: guide — docs/PROTOCOL.md §81.1: a labelled hunk header's words (the same vectors as Electron's).
@Suite struct HunkHeaderTextTests {
    private let header = "@@ -18,7 +18,9 @@ public class OrderService {"

    @Test func theHeaderSplitsIntoItsRangeAndGitsContext() {
        #expect(HunkHeaderText.range(header) == "@@ -18,7 +18,9 @@")
        #expect(HunkHeaderText.context(header) == "public class OrderService {")
        #expect(HunkHeaderText.shortRange(header) == "+18")
        #expect(HunkHeaderText.shortRange("@@ -1 +1 @@") == "+1")
        #expect(HunkHeaderText.context("@@ -1 +1 @@") == "")
        // Not a hunk header: all of it is the range, no short form.
        #expect(HunkHeaderText.range("Binary files differ") == "Binary files differ")
        #expect(HunkHeaderText.shortRange("Binary files differ") == nil)
        #expect(HunkHeaderText.tooltip(header) == header)
    }

    @Test func theLabelNamesTheDeclarationTheHunkChanges() {
        // A change inside cancelOrder, where git said "public class OrderService {".
        let inside = HunkLabel(name: "cancelOrder", kind: .method, container: "OrderService", line: 18)
        #expect(HunkHeaderText.name(inside) == "OrderService › cancelOrder()")
        #expect(HunkHeaderText.name(inside, container: false) == "cancelOrder()")
        #expect(HunkHeaderText.label(inside) == "OrderService › cancelOrder()")
        // A field has no "()"; a constructor and a top-level function do.
        #expect(HunkHeaderText.name(HunkLabel(name: "repository", kind: DefinitionKind(rawValue: "field"), container: "OrderService", line: 9))
                == "OrderService › repository")
        #expect(HunkHeaderText.name(HunkLabel(name: "OrderService", kind: DefinitionKind(rawValue: "constructor"), container: "OrderService", line: 12))
                == "OrderService › OrderService()")
        #expect(HunkHeaderText.name(HunkLabel(name: "refund", kind: .function, line: 3)) == "refund()")
        #expect(HunkHeaderText.name(HunkLabel(name: "OrderService", kind: .class, line: 1)) == "OrderService")
    }

    /// The "공백 무시" (-w) view lists a diff's lines without a plan: its headers find their hunk's label by the line's id.
    @Test func aDiffsHeaderLinesFindTheirHunksLabel() {
        let cancel = HunkLabel(name: "cancelOrder", kind: .method, container: "OrderService", line: 18)
        let lines = { (id: Int, header: String) -> [DiffLine] in
            [DiffLine(id: id, kind: .hunkHeader, oldNo: nil, newNo: nil, text: header),
             DiffLine(id: id + 1, kind: .add, oldNo: nil, newNo: 18, text: "stock.restore(order);")]
        }
        let diff = FileDiff(oldPath: "OrderService.java", newPath: "OrderService.java", isBinary: false, hunks: [
            DiffHunk(id: 0, header: "@@ -18,7 +18,9 @@", lines: lines(0, "@@ -18,7 +18,9 @@"), label: cancel),
            DiffHunk(id: 1, header: "@@ -40 +42 @@", lines: lines(2, "@@ -40 +42 @@")),   // no label: git's context stays
        ])
        #expect(HunkHeaderText.labels(of: diff) == [0: cancel])
        #expect(HunkHeaderText.labels(of: FileDiff(oldPath: nil, newPath: "a.txt", isBinary: true, hunks: [])).isEmpty)
    }

    @Test func aNewOrRemovedDeclarationAndTheOthersTouchedAreSaid() {
        let added = HunkLabel(name: "cancelPending", kind: .method, container: "OrderService", line: 40, change: .added)
        #expect(HunkHeaderText.label(added) == "OrderService › cancelPending() · New")
        let removed = HunkLabel(name: "legacyCancel", kind: .method, line: 55, oldSide: true, change: .removed)
        #expect(HunkHeaderText.label(removed) == "legacyCancel() · Removed")
        #expect(HunkHeaderText.label(HunkLabel(name: "cancelOrder", kind: .method, line: 18, more: 1)) == "cancelOrder() +1 more")
        #expect(HunkHeaderText.label(HunkLabel(name: "cancelPending", kind: .method, line: 40, change: .added, more: 2))
                == "cancelPending() · New +2 more")
    }
}
