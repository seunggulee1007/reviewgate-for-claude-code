import Foundation
import Testing
@testable import ReviewGateCore

/// MARK: guide — docs/PROTOCOL.md §81.3 "Links keep your place": where a link lands in a review diff, and the Back history
/// it records.
@Suite @MainActor struct ReviewLinksTests {
    private func items(_ diff: FileDiff, generated: GeneratedKind? = nil, fold: DiffFoldState = DiffFoldState()) -> [DiffDisplayItem] {
        DiffDisplayPlan.make(diff: diff, generated: generated, fold: fold, fullFile: nil, truncated: false, contextEnabled: false).items
    }

    // L0 @@, L1 l8 (8), L2 l9, L3 l10, L4 -old11, L5 +l11 (11), L6 l12, L7 l13, L8 l14 (14),
    // L9 @@, L10 l22 (22), L11 l23, L12 l24, L13 -l25, L14 l26 (25), L15 l27, L16 l28 (27)
    @Test func aLinkLandsOnItsLineOrTheFirstShownRowAfterIt() {
        let diff = DiffDisplayTests.twoHunks
        let rows = items(diff)
        #expect(DiffLinkTarget.row(line: 11, items: rows, diff: diff) == "L5")   // shown: its row
        #expect(DiffLinkTarget.row(line: 3, items: rows, diff: diff) == "L1")   // above the first hunk: its first line
        #expect(DiffLinkTarget.row(line: 16, items: rows, diff: diff) == "L10")   // between the hunks: the next one's first
        #expect(DiffLinkTarget.row(line: 99, items: rows, diff: diff) == "L16")   // past the end: the last line
        #expect(DiffLinkTarget.row(line: nil, items: rows, diff: diff) == "L4")   // no line: the first change
        #expect(DiffLinkTarget.row(line: 5, items: [], diff: diff) == nil)
    }

    @Test func aFoldStandsForItsLinesAndAFoldedMechanicalHunkIsNoFirstChange() {
        let diff = DiffDisplayTests.marked(DiffDisplayTests.twoHunks, [0: .import])
        let rows = items(diff)
        #expect(DiffLinkTarget.row(line: 11, items: rows, diff: diff) == "M0")   // inside the folded imports: the fold row
        #expect(DiffLinkTarget.row(line: 23, items: rows, diff: diff) == "L11")
        #expect(DiffLinkTarget.row(line: nil, items: rows, diff: diff) == "L13")   // the first change past the imports
        var open = DiffFoldState()
        open.toggleMechanical(0)
        #expect(DiffLinkTarget.row(line: 11, items: items(diff, fold: open), diff: diff) == "L5")
        // A generated file folds whole: every line lands on its fold.
        #expect(DiffLinkTarget.row(line: 23, items: items(DiffDisplayTests.twoHunks, generated: .lockfile), diff: DiffDisplayTests.twoHunks) == "G")
    }

    @Test func aUseNamesTheLinesOfEachName() {
        let use = FileUse(path: "OrderService.java", names: ["findPending", "cancel"], lines: [40, 88], usedAt: [12, 30])
        #expect(use.declarationLine() == 40 && use.declarationLine(1) == 88 && use.declarationLine(2) == nil)
        #expect(use.usedAtLine() == 12 && use.usedAtLine(1) == 30)
        // An older engine: no lines — the link opens the file as the review shows it.
        #expect(FileUse(path: "a.ts", names: ["f"]).declarationLine() == nil)
        #expect(FileUse(path: "a.ts", names: ["f"]).usedAtLine() == nil)
    }

    private func state(_ paths: [String]) -> AppState {
        let defaults = UserDefaults(suiteName: "ReviewLinksTests.\(UUID().uuidString)")!
        let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults)
        var s = ReviewState.empty
        s.seq = 1
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: false, sessionId: "s", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.gate = GateInfo(phase: .reviewing, canSend: true, canRequestChanges: true, blockedReason: nil, collectError: nil,
                          pendingCount: paths.count, changesRequestedCount: 0, isRequestingChanges: false,
                          turnStartTree: "A1", turnEndTree: nil, lastReviewSummary: nil)
        s.changedFiles = paths.map {
            ChangedFile(path: $0, oldPath: nil, status: .modified, added: 1, deleted: 0, isBinary: false, tools: ["Edit"], state: .pending)
        }
        app.handle(.state(s))
        return app
    }

    @Test func aLinkOpensTheReviewFileAtItsLineAndBackReturnsToWhereTheUserRead() {
        let app = state(["OrderController.java", "OrderService.java"])
        app.selectedPath = "OrderController.java"
        app.codeNav.caret = CodeNavLocation(view: .review, path: "OrderController.java", line: 12)
        let reading = CodeNavLocation(view: .review, path: "OrderController.java", line: 12)
        #expect(app.readingPlace == reading)

        app.openReviewLink(path: "OrderService.java", line: 40)
        #expect(app.codeNav.openRequest?.location == CodeNavLocation(view: .review, path: "OrderService.java", line: 40))
        #expect(app.codeNav.openRequest?.link == true)
        #expect(app.codeNav.history.back.last == reading)
        // Back (⌃-) returns there — a plain open, not a link.
        #expect(app.codeNav.goBack() == reading)
        #expect(app.codeNav.openRequest?.link == false)

        // A caret left in another file: the file on screen, at no line.
        app.codeNav.caret = CodeNavLocation(view: .projectFile, path: "README.md", line: 3)
        #expect(app.readingPlace == CodeNavLocation(view: .review, path: "OrderController.java"))
        // No line: the file's first change (the diff finds it).
        app.openReviewLink(path: "OrderService.java", line: nil)
        #expect(app.codeNav.openRequest?.location == CodeNavLocation(view: .review, path: "OrderService.java"))
        #expect(app.codeNav.openRequest?.link == true)
    }

    /// Scrolled to about line 400 without a click (the caret where a jump left it, or nowhere): a link's Back returns to the
    /// middle of the rows that were on screen; a clicked line still on screen stays the place.
    @Test func backReturnsToTheRowsOnScreenWhenTheUserScrolledThereWithoutAClick() {
        let app = state(["OrderController.java", "OrderService.java"])
        app.selectedPath = "OrderController.java"
        let rows = app.reviewRowsOnScreen
        for line in 392...410 { rows.appeared("n\(line)", line: line, path: "OrderController.java") }
        rows.appeared("o77", line: nil, path: "OrderController.java")   // a removed line: no new-side line
        #expect(rows.range == 392...410)
        #expect(app.readingPlace == CodeNavLocation(view: .review, path: "OrderController.java", line: 401))
        app.openReviewLink(path: "OrderService.java", line: 40)
        #expect(app.codeNav.goBack() == CodeNavLocation(view: .review, path: "OrderController.java", line: 401))

        // A line clicked on screen: that line. Clicked earlier, then scrolled away: the rows on screen again.
        app.codeNav.caret = CodeNavLocation(view: .review, path: "OrderController.java", line: 395)
        #expect(app.readingPlace?.line == 395)
        app.codeNav.caret = CodeNavLocation(view: .review, path: "OrderController.java", line: 12)
        #expect(app.readingPlace?.line == 401)

        // Rows leave as the list scrolls; another file's rows start over, a hidden file's leaving changes nothing.
        for line in 392...400 { rows.disappeared("n\(line)", path: "OrderController.java") }
        #expect(rows.range == 401...410)
        rows.appeared("n7", line: 7, path: "OrderService.java")
        rows.disappeared("n405", path: "OrderController.java")
        #expect(rows.path == "OrderService.java")
        #expect(rows.range == 7...7)
        // The rows on screen are another file's (the selection moved before they came): the caret's rule as before.
        #expect(app.readingPlace == CodeNavLocation(view: .review, path: "OrderController.java", line: 12))
        rows.disappeared("n7", path: "OrderService.java")
        app.selectedPath = "OrderService.java"
        app.codeNav.caret = nil
        #expect(app.readingPlace == CodeNavLocation(view: .review, path: "OrderService.java"))   // nothing on screen: its first change
    }

    // MARK: The overview's file names

    /// The vectors Electron's renderer/guide.test.ts reads too (`engine/test/fixtures/overviewLinks.json`): one rule.
    private static var overviewFixture: [String: Any] {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        let data = (try? Data(contentsOf: url.appendingPathComponent("engine/test/fixtures/overviewLinks.json"))) ?? Data()
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    @Test func anOverviewLineIsCutAsTheSharedVectorsSay() {
        typealias Piece = GuideOverviewLinks.Piece
        let fixture = Self.overviewFixture
        let paths = fixture["paths"] as? [String] ?? []
        let cases = fixture["cases"] as? [[String: Any]] ?? []
        #expect(cases.count > 10)
        for c in cases {
            let line = c["line"] as? String ?? ""
            let parts = (c["parts"] as? [[String: String]] ?? []).map { Piece($0["text"] ?? "", path: $0["path"]) }
            #expect(GuideOverviewLinks.pieces(line, paths: paths) == parts, "\(line)")
        }
        // The files the overview names: each once, in the order it names them.
        let lines = ["OrderService.java와 order/OrderController.java", "OrderService.java만 남았어요"].map { GuideOverviewLinks.pieces($0, paths: paths) }
        #expect(GuideOverviewLinks.files(lines) == ["src/order/OrderService.java", "src/order/OrderController.java"])
    }

    @Test func aFileOutsideTheReviewOpensReadOnly() {
        let app = state(["OrderController.java"])
        app.selectedPath = "OrderController.java"
        app.openReviewLink(path: "docs/orders.md", line: 7)
        #expect(app.codeNav.openRequest?.location == CodeNavLocation(view: .projectFile, path: "docs/orders.md", line: 7))
        #expect(app.codeNav.openRequest?.link == false)
    }
}
