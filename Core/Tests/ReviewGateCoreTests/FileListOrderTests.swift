import Foundation
import Testing
@testable import ReviewGateCore

/// MARK: guide — docs/PROTOCOL.md §79.7 "추천 순서" and §81.2 "mechanical-only files last": the Changes list's orders, the
/// same vectors as Electron's order tests.
@Suite @MainActor struct FileListOrderTests {
    private func file(_ path: String, score: Int = 0, mechanical: FileMechanical? = nil, state: FileReviewState = .pending) -> ChangedFile {
        var f = ChangedFile(path: path, oldPath: nil, status: .modified, added: 1, deleted: 1, isBinary: false, tools: ["Edit"],
                            toolUseIds: ["t1"], state: state)
        f.origin = .tool
        f.engineRisks = []
        f.riskScore = score
        f.mechanical = mechanical
        return f
    }

    // git order: a README, the mapper (sql 25), the controller, an import-only handler, the service, the yml (settings 20).
    private var files: [ChangedFile] {
        [file("README.md"), file("OrderMapper.xml", score: 25), file("OrderController.java"),
         file("OrderExceptionHandler.java", mechanical: .import), file("OrderService.java"), file("application.yml", score: 20)]
    }

    @Test func suggestedOrderIsTheGuidesThenRiskyFirstWithMechanicalFilesLast() {
        // The guide names the controller, the service and the mapper (an unknown path and a repeat are ignored).
        let order = ["OrderController.java", "gone.java", "OrderService.java", "OrderController.java", "OrderMapper.xml",
                     "OrderExceptionHandler.java"]
        #expect(FileListOrdering.ordered(files, order: .suggested, suggested: order).map(\.path) == [
            "OrderController.java", "OrderService.java", "OrderMapper.xml",   // the guide's order
            "application.yml", "README.md",   // the others riskiest first, git's order among equals
            "OrderExceptionHandler.java",   // mechanical-only: last, even though the guide named it
        ])
        // No guide order: riskiest first.
        #expect(FileListOrdering.suggested(files, order: []).map(\.path) == FileRisk.ordered(files).map(\.path))
    }

    @Test func mechanicalFilesGoLastInEveryOrderKeepingTheirOrder() {
        let list = [file("gen/api.ts", mechanical: .generated), file("a.ts"), file("b.ts", mechanical: .whitespace),
                    file("c.ts", score: 25), file("d.ts", mechanical: .import, state: .accepted)]
        #expect(FileListOrdering.ordered(list, order: .git).map(\.path) == ["a.ts", "c.ts", "gen/api.ts", "b.ts", "d.ts"])
        #expect(FileListOrdering.ordered(list, order: .risk).map(\.path) == ["c.ts", "a.ts", "gen/api.ts", "b.ts", "d.ts"])
        var user = file("user.ts")
        user.uses = [FileUse(path: "b.ts", names: ["format"])]
        // Used code first puts b.ts before its user; mechanical-only it still goes to the back.
        #expect(FileListOrdering.ordered([user, file("b.ts", mechanical: .whitespace)], order: .uses).map(\.path) == ["user.ts", "b.ts"])
        // Inside each group: the mods file's group stays first, its mechanical file last in it.
        var mods = file(".claude/settings.json")
        mods.group = .mods
        var modsImport = file(".claude/hooks/check.ts", mechanical: .import)
        modsImport.group = .mods
        let sections = ChangedFileSection.build([modsImport, file("x.ts", mechanical: .whitespace), mods, file("y.ts")], order: .git)
        #expect(sections.map(\.kind) == [.mods, .claude])
        #expect(sections.map { $0.files.map(\.path) } == [[".claude/settings.json", ".claude/hooks/check.ts"], ["y.ts", "x.ts"]])
        // The old entry point applies the same rule.
        #expect(ChangedFileSection.build(list, riskOrder: false).flatMap(\.files).map(\.path) == ["a.ts", "c.ts", "gen/api.ts", "b.ts", "d.ts"])
    }

    private func makeState(riskOrder: Bool = true) -> AppState {
        let defaults = UserDefaults(suiteName: "FileListOrderTests.\(UUID().uuidString)")!
        defaults.set(riskOrder, forKey: AppSettings.Key.changedFilesRiskOrder)
        return AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: defaults)
    }

    private func snapshot(seq: Int, files: [ChangedFile], start: String = "A1", order: [String]? = nil) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: "/work/acme", root: "/work/acme", name: "acme", branch: "main", remoteURL: nil)
        s.session = SessionInfo(open: true, starting: false, sessionId: "s", model: nil, capabilities: nil, pendingPermission: nil, canRestart: true)
        s.gate = GateInfo(phase: .reviewing, canSend: true, canRequestChanges: true, blockedReason: nil, collectError: nil,
                          pendingCount: files.count, changesRequestedCount: 0, isRequestingChanges: false,
                          turnStartTree: start, turnEndTree: nil, lastReviewSummary: nil)
        s.gate.guide = order.map { GuideState(order: $0) }
        s.changedFiles = files
        return s
    }

    @Test func theSuggestedOrderIsTheDefaultWhileTheGuideHasOneUntilTheUserPicksAnother() {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1, files: files)))
        // No guide yet (or an engine before §79): the saved order, risk first.
        #expect(!app.offersSuggestedOrder && app.fileListOrder == .risk)
        #expect(app.displayOrderedFiles.first?.path == "OrderMapper.xml")
        #expect(app.displayOrderedFiles.last?.path == "OrderExceptionHandler.java")   // mechanical-only, last

        // The guide's order arrives: it is the list's order now — the drawer and ⌘] follow it.
        let order = ["OrderController.java", "OrderService.java"]
        app.handle(.state(snapshot(seq: 2, files: files, order: order)))
        #expect(app.offersSuggestedOrder && app.fileListOrder == .suggested)
        #expect(app.displayOrderedFiles.map(\.path).prefix(2) == ["OrderController.java", "OrderService.java"])
        #expect(app.pendingAfter("OrderService.java")?.path == "OrderMapper.xml")

        // The user picks git order: kept for this round (and saved), whatever the guide says.
        app.setFileListOrder(.git)
        #expect(app.fileListOrder == .git && app.savedFileListOrder == .git)
        app.handle(.state(snapshot(seq: 3, files: files, order: order.reversed())))
        #expect(app.fileListOrder == .git)
        #expect(app.displayOrderedFiles.first?.path == "README.md")

        // A new round: the guide's order is the default again; without one, the saved order (now git).
        app.handle(.state(snapshot(seq: 4, files: files, start: "A2", order: order)))
        #expect(app.fileListOrder == .suggested)
        app.handle(.state(snapshot(seq: 5, files: files, start: "A3")))
        #expect(app.fileListOrder == .git)
        // 추천 순서 picked while there is no guide order: the saved order applies.
        app.setFileListOrder(.suggested)
        #expect(app.fileListOrder == .git)
        // Used code first is saved too; risk first turns it off again.
        app.setFileListOrder(.uses)
        #expect(app.savedFileListOrder == .uses)
        app.setFileListOrder(.risk)
        #expect(app.savedFileListOrder == .risk && app.fileListOrder == .risk)
    }
}
