import Foundation
import Testing
@testable import ReviewGateCore

/// file-tree: the folder tree column's model, keys, marks, fit and its requests (docs/PROTOCOL.md §84.4).
@Suite @MainActor struct FileTreeModelTests {
    private func dir(_ path: String, _ entries: [DirEntry], version: Int = 1, truncated: Bool = false, total: Int? = nil) -> DirReply {
        DirReply(path: path, entries: entries, truncated: truncated, total: total, treeVersion: version)
    }

    private func d(_ name: String) -> DirEntry { DirEntry(name: name, kind: .dir) }
    private func f(_ name: String) -> DirEntry { DirEntry(name: name, kind: .file) }

    private func changed(_ path: String, _ status: ChangeStatus, _ state: FileReviewState = .pending, saved: Bool = false) -> ChangedFile {
        var file = ChangedFile(path: path, oldPath: nil, status: status, added: 1, deleted: 0, isBinary: false, state: state)
        file.savedInApp = saved
        return file
    }

    // MARK: Paths

    @Test func pathsSplitAsTheEngineNamesThem() {
        #expect(FileTreePaths.ancestors(of: "a/b/c.txt") == ["a", "a/b"])
        #expect(FileTreePaths.ancestors(of: "top.txt").isEmpty)
        #expect(FileTreePaths.parent(of: "a/b/c.txt") == "a/b" && FileTreePaths.parent(of: "x") == "")
        #expect(FileTreePaths.name(of: "a/b/c.txt") == "c.txt")
        #expect(FileTreePaths.child("c", of: "") == "c" && FileTreePaths.child("c", of: "a/b") == "a/b/c")
        #expect(FileTreePaths.isWithin("src/main/A.java", "src") && !FileTreePaths.isWithin("srcx/A.java", "src"))
        #expect(FileTreePaths.isWithin("anything", ""))
    }

    // MARK: Rows

    @Test func rowsFollowTheListingsAndTheOpenFolders() {
        var model = FileTreeModel()
        #expect(model.rows().isEmpty)
        model.apply(dir("", [d("src"), d("docs"), f("README.md")]))
        #expect(model.rows().map(\.id) == ["src", "docs", "README.md"])
        #expect(model.rows().first?.kind == .folder(expanded: false))

        // Opening a folder never listed asks for it and shows "loading" under it meanwhile.
        let asks = model.expand("src", version: 1)
        #expect(asks)
        model.beginLoading("src")
        #expect(model.rows().map(\.kind) == [.folder(expanded: true), .loading, .folder(expanded: false), .file])
        model.apply(dir("src", [d("main"), f("App.swift")]))
        let rows = model.rows()
        #expect(rows.map(\.id) == ["src", "src/main", "src/App.swift", "docs", "README.md"])
        #expect(rows.map(\.depth) == [0, 1, 1, 0, 0])

        // Collapsed it keeps its listing: opened again with the same version nothing is asked.
        model.collapse("src")
        #expect(model.rows().count == 3)
        let again = model.expand("src", version: 1)
        #expect(!again)
        // A listing read at another version is asked for again (its children stay meanwhile).
        model.collapse("src")
        let newer = model.expand("src", version: 2)
        #expect(newer)
        model.beginLoading("src")
        #expect(model.rows().count == 5 && model.folderStates["src"] == nil)
    }

    @Test func aCutListingEndsWithItsMoreRow() {
        var model = FileTreeModel()
        model.apply(dir("", [d("big")]))
        _ = model.expand("big", version: 1)
        model.apply(dir("big", (0..<3).map { f("f\($0)") }, truncated: true, total: 5_003))
        let last = model.rows().last
        #expect(last?.kind == .more(5_000) && last?.path == "big" && last?.depth == 1)
        #expect(FileTreeText.more(5_000).contains("5000") || FileTreeText.more(5_000).contains("5,000"))
    }

    @Test func refreshAsksForTheRootAndTheOpenFoldersOnScreen() {
        var model = FileTreeModel(expanded: ["a/b", "a", "c", "z/y"])
        // `z` is closed: `z/y` waits until it shows again.
        #expect(model.refreshPaths == ["", "a", "c", "a/b"])
        model.collapse("a")
        #expect(model.refreshPaths == ["", "c"])
        #expect(model.expandedPaths == ["a/b", "c", "z/y"])
    }

    @Test func aFolderThatIsGoneIsDroppedWithEverythingBelow() {
        var model = FileTreeModel(expanded: ["a", "a/b", "c"])
        model.apply(dir("", [d("a"), d("c")]))
        model.apply(dir("a", [d("b")]))
        model.apply(dir("a/b", [f("x")]))
        model.fail("a", code: "not_a_folder", message: "gone")
        #expect(model.expanded == ["c"])
        #expect(model.listings["a"] == nil && model.listings["a/b"] == nil)
        #expect(model.rows().map(\.id) == ["a", "c"])   // the root's old listing still names it until it is read again

        // A parent's new listing without an open folder forgets that folder too.
        var other = FileTreeModel(expanded: ["old", "old/deep", "keep"])
        other.apply(dir("", [d("keep")]))
        #expect(other.expanded == ["keep"])

        // A cut listing names only its first entries: an open folder past the cut is still there.
        var cut = FileTreeModel(expanded: ["zz", "zz/deep"])
        cut.apply(dir("", [d("aa")], truncated: true, total: 6_000))
        #expect(cut.expanded == ["zz", "zz/deep"])
    }

    @Test func aFailedFolderShowsItsRetryAndKeepsWhatItListedBefore() {
        var model = FileTreeModel(expanded: ["src"])
        model.apply(dir("", [d("src")]))
        model.apply(dir("src", [f("A.java")]))
        model.fail("src", code: "list_dir_failed", message: "Could not list this folder: timed out")
        let rows = model.rows()
        #expect(rows.map(\.kind) == [.folder(expanded: true), .failed("Could not list this folder: timed out"), .file])
        #expect(model.needsListing("src", version: 1))
        // The retry's answer clears it.
        model.apply(dir("src", [f("A.java"), f("B.java")]))
        #expect(model.rows().count == 3 && model.folderStates["src"] == nil)
        // The root's failure is the column's, not a row.
        var root = FileTreeModel()
        root.fail("", code: "not_a_folder", message: "x")
        #expect(root.rootState == .failed("x") && root.rows().isEmpty)
    }

    @Test func revealOpensTheFoldersAFileIsIn() {
        var model = FileTreeModel()
        model.apply(dir("", [d("a")]))
        model.apply(dir("a", [d("b")]))
        let toLoad = model.reveal("a/b/c.txt", version: 1)
        #expect(toLoad == ["a/b"])   // `a` is listed already
        #expect(model.expanded == ["a", "a/b"])
        model.collapseAll(in: "a")
        #expect(model.expanded.isEmpty)
        model = FileTreeModel(expanded: ["a", "a/b", "c"])
        model.collapseAll(in: "")
        #expect(model.expanded.isEmpty)
    }

    // MARK: Marks

    @Test func changedFilesMarkTheirFilesAndRollUpOntoTheirFolders() {
        let marks = FileTreeMarks(changedFiles: [
            changed("src/main/A.java", .modified),
            changed("src/main/B.java", .added, .accepted),
            changed("src/Old.java", .deleted),
            changed("README.md", .modified, saved: true),
            changed("lib/Gone.java", .modified, .rejected),   // taken back: no mark
        ])
        #expect(marks.file("src/main/A.java") == FileTreeMark(status: .modified))
        #expect(marks.file("src/main/B.java")?.state == .accepted)
        #expect(marks.file("README.md")?.savedInApp == true)
        #expect(marks.file("lib/Gone.java") == nil)
        #expect(marks.changedBelow("src") == 3 && marks.changedBelow("src/main") == 2 && marks.changedBelow("lib") == 0)
        #expect(marks.changedBelow("sr") == 0)
        #expect(marks.deleted["src"] == ["Old.java"])

        // A deleted file shows under its folder after the listed ones.
        var model = FileTreeModel(expanded: ["src"])
        model.apply(dir("", [d("src"), f("README.md")]))
        model.apply(dir("src", [d("main"), f("Keep.java")]))
        let rows = model.rows(marks: marks)
        #expect(rows.map(\.id) == ["src", "src/main", "src/Keep.java", "src/Old.java", "README.md"])
        #expect(rows[3].kind == .deletedFile && rows[3].isFile)
    }

    // MARK: Keys

    @Test func arrowsMoveOpenAndClose() {
        var model = FileTreeModel(expanded: ["src"])
        model.apply(dir("", [d("src"), f("README.md")]))
        model.apply(dir("src", [d("main"), f("A.java")]))
        let rows = model.rows()
        #expect(FileTreeKeys.action(.down, selected: nil, rows: rows) == .select("src"))
        #expect(FileTreeKeys.action(.down, selected: "src", rows: rows) == .select("src/main"))
        #expect(FileTreeKeys.action(.up, selected: "src", rows: rows) == .none)
        #expect(FileTreeKeys.action(.down, selected: "README.md", rows: rows) == .none)
        // → on an open folder steps into it, on a closed one opens it; ← closes, then steps out.
        #expect(FileTreeKeys.action(.right, selected: "src", rows: rows) == .select("src/main"))
        #expect(FileTreeKeys.action(.right, selected: "src/main", rows: rows) == .expand("src/main"))
        #expect(FileTreeKeys.action(.left, selected: "src", rows: rows) == .collapse("src"))
        #expect(FileTreeKeys.action(.left, selected: "src/A.java", rows: rows) == .select("src"))
        #expect(FileTreeKeys.action(.left, selected: "README.md", rows: rows) == .none)
        #expect(FileTreeKeys.action(.right, selected: "README.md", rows: rows) == .none)
        // ↩ opens a file, toggles a folder.
        #expect(FileTreeKeys.action(.open, selected: "src/A.java", rows: rows) == .open("src/A.java"))
        #expect(FileTreeKeys.action(.open, selected: "src", rows: rows) == .collapse("src"))
        #expect(FileTreeKeys.action(.open, selected: "src/main", rows: rows) == .expand("src/main"))

        // A loading row is passed over; a "more" row goes to Go to File; a failed one retries.
        var other = FileTreeModel(expanded: ["a", "b", "c"])
        other.apply(dir("", [d("a"), d("b"), d("c")]))
        other.beginLoading("a")
        other.apply(dir("b", [f("x")], truncated: true, total: 9))
        other.fail("c", code: "list_dir_failed", message: "boom")
        let more = other.rows()
        #expect(FileTreeKeys.action(.down, selected: "a", rows: more) == .select("b"))
        #expect(FileTreeKeys.action(.open, selected: "b\u{0}more", rows: more) == .goToFile)
        #expect(FileTreeKeys.action(.open, selected: "c\u{0}failed", rows: more) == .retry("c"))
        #expect(FileTreeKeys.action(.left, selected: "c\u{0}failed", rows: more) == .select("c"))
    }

    // MARK: Fit

    @Test func theColumnStepsAsideWhereTheChatWouldGetTooNarrow() {
        let terminal = 627.0, floor = 360.0
        let chat = FileTreeColumnFit.detailNeed(paneOpen: false, terminal: false, minTerminal: terminal, reviewFloor: floor)
        let diff = FileTreeColumnFit.detailNeed(paneOpen: true, terminal: false, minTerminal: terminal, reviewFloor: floor)
        let review = FileTreeColumnFit.detailNeed(paneOpen: true, terminal: true, minTerminal: terminal, reviewFloor: floor)
        #expect(chat == 423 && diff == 643 && review == 1010)
        // The laptop's 1000 pt window, a 301 pt sidebar, the 221 pt column: the chat alone keeps 455 pt beside both.
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 301, need: chat, prefersTree: false).yield == .none)
        // A review's diff opens: the column steps aside (the diff 296, the chat 380 — as without the column).
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 301, need: diff, prefersTree: false).yield == .tree)
        // A project file from the tree: the sidebar steps aside, the column stays (the diff 376 beside the chat's 380).
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 301, need: diff, prefersTree: true).yield == .sidebar)
        // The sidebar already hidden for something else: the column steps aside only when even then it does not fit.
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 0, need: diff, prefersTree: false).yield == .none)
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 0, need: review, prefersTree: true).yield == .tree)
        // Wide enough for all of it.
        #expect(FileTreeColumnFit.fit(window: 1440, width: 220, sidebar: 301, need: diff, prefersTree: false).yield == .none)
        #expect(FileTreeColumnFit.fit(window: 0, width: 220, sidebar: 301, need: diff, prefersTree: false).yield == .none)   // not measured yet
        // A terminal chat's pane while the user browses with the column: the drawer over a terminal still 360 pt wide is enough
        // (1000 pt: the sidebar steps aside, column 221, the drawer 360 over a terminal of 395).
        let browsing = FileTreeColumnFit.detailNeed(paneOpen: true, terminal: true, minTerminal: terminal, reviewFloor: floor, drawerOK: true)
        #expect(browsing == 743)
        #expect(FileTreeColumnFit.fit(window: 1000, width: 220, sidebar: 301, need: browsing, prefersTree: true).yield == .sidebar)
        // An open inspector counts.
        #expect(FileTreeColumnFit.detailNeed(paneOpen: false, terminal: false, inspector: 340, minTerminal: terminal, reviewFloor: floor) == 763)
        #expect(FileTreeColumnFit.clamped(90) == 160 && FileTreeColumnFit.clamped(999) == 420 && FileTreeColumnFit.clamped(233.4) == 233)
    }

    @Test func theColumnGetsNarrowerBeforeItStepsAsideAndNeverDragsTheChatUnderItsMinimum() {
        let chat = FileTreeColumnFit.detailNeed(paneOpen: false, terminal: false, minTerminal: 627, reviewFloor: 360)
        let diff = FileTreeColumnFit.detailNeed(paneOpen: true, terminal: false, minTerminal: 627, reviewFloor: 360)
        // 1000 pt, a 301 pt sidebar, the chat alone: room for 275 pt — a drag stops there, the chat keeps its 400 + edge tab.
        #expect(FileTreeColumnFit.room(window: 1000, sidebar: 301, need: chat) == 275)
        #expect(FileTreeColumnFit.dragged(400, window: 1000, sidebar: 301, need: chat) == 275)
        #expect(FileTreeColumnFit.dragged(240.6, window: 1000, sidebar: 301, need: chat) == 241)
        #expect(FileTreeColumnFit.dragged(90, window: 1000, sidebar: 301, need: chat) == 160)
        #expect(FileTreeColumnFit.dragged(400, window: 1440, sidebar: 301, need: chat) == 400)
        #expect(FileTreeColumnFit.dragged(500, window: 0, sidebar: 301, need: chat) == 420)   // not measured yet
        // Where even the narrowest column does not fit beside the sidebar, a drag keeps the narrowest.
        #expect(FileTreeColumnFit.dragged(300, window: 1000, sidebar: 301, need: diff) == 160)
        // A width the user dragged in a wider window shows narrower in a smaller one rather than hiding (and is kept for later).
        #expect(FileTreeColumnFit.fit(window: 1000, width: 400, sidebar: 301, need: chat, prefersTree: false) == .init(.none, width: 275))
        #expect(FileTreeColumnFit.fit(window: 1440, width: 400, sidebar: 301, need: chat, prefersTree: false) == .init(.none, width: 400))
        // Narrower than the column's minimum would be: who steps aside, as before — the column at the width that fits.
        #expect(FileTreeColumnFit.fit(window: 1000, width: 400, sidebar: 301, need: diff, prefersTree: true) == .init(.sidebar, width: 356))
        #expect(FileTreeColumnFit.fit(window: 1000, width: 400, sidebar: 301, need: diff, prefersTree: false) == .init(.tree, width: 400))
        #expect(FileTreeColumnFit.fit(window: 700, width: 220, sidebar: 0, need: diff, prefersTree: true) == .init(.tree, width: 220))
    }

    // MARK: Words

    @Test func listDirRefusalsHaveWords() {
        #expect(EngineMessages.refusal(code: "not_a_folder", error: "not_a_folder:src/gone") == FileTreeText.notAFolder)
        #expect(EngineMessages.refusal(code: "list_dir_failed", error: "list_dir_failed:fatal: bad index").hasSuffix("fatal: bad index"))
        #expect(!EngineMessages.refusal(code: "list_dir_failed", error: "list_dir_failed").hasPrefix("list_dir_failed"))
        #expect(!EngineMessages.refusal(code: "invalid_path", error: "invalid_path:../x").hasPrefix("invalid_path"))
        #expect(EngineMessages.refusal(error: "no_project") != "no_project")
    }

    // MARK: The store

    private func makeState() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "FileTreeModelTests.\(UUID().uuidString)")!)
    }

    private func snapshot(seq: Int, root: String? = "/work/acme", version: Int? = 1) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        if let root { s.project = ProjectInfo(path: root, root: root, name: "acme", branch: "main", remoteURL: nil) }
        s.files = version.map { FileTreeState(treeVersion: $0) }
        return s
    }

    /// A fake engine: what was asked, and a listing per folder (a missing one is `not_a_folder`).
    @MainActor private final class FakeEngine {
        var asked: [String] = []
        var listings: [String: [DirEntry]] = [:]
        var version = 1
        var refuse: [String: EngineClientError] = [:]

        func reply(_ command: EngineCommand) throws -> EngineEvent {
            guard case let .listDir(path) = command else { throw EngineClientError.refused("unknown command", code: "unknown_command") }
            asked.append(path)
            if let error = refuse[path] { throw error }
            guard let entries = listings[path] else { throw EngineClientError.refused("not_a_folder:\(path)", code: "not_a_folder") }
            return .dir(DirReply(path: path, entries: entries, treeVersion: version))
        }
    }

    @Test func theStoreListsTheProjectAndAsksAgainWhenTheVersionChanges() async {
        let app = makeState()
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "src", kind: .dir), DirEntry(name: "README.md")], "src": [DirEntry(name: "A.java")]]
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }

        app.handle(.state(snapshot(seq: 1)))
        await eventually { app.fileTree.model.rootListing != nil }
        #expect(engine.asked == [""])
        app.fileTree.expand("src")
        await eventually { app.fileTree.model.listings["src"] != nil }
        #expect(app.fileTree.model.rows().map(\.id) == ["src", "src/A.java", "README.md"])
        // The open folders are remembered for the project.
        #expect(AppSettings.projectUIState(root: "/work/acme", defaults: app.defaults).treeExpanded == ["src"])

        // The same version again asks nothing; a higher one asks for the root and the open folder at once.
        engine.asked = []
        app.handle(.state(snapshot(seq: 2)))
        try? await Task.sleep(for: .milliseconds(50))
        #expect(engine.asked.isEmpty)
        engine.version = 2
        app.handle(.state(snapshot(seq: 3, version: 2)))
        await eventually { engine.asked.count == 2 }
        // They go at once, each on its own (the engine answers them from one git call): in no particular order.
        #expect(engine.asked.sorted() == ["", "src"])

        // An engine that restarted counts anew: a lower version is a change too. `src` is gone now: it is dropped.
        engine.asked = []
        engine.version = 1
        engine.listings = ["": [DirEntry(name: "README.md")]]
        app.handle(.state(snapshot(seq: 4, version: 1)))
        await eventually { app.fileTree.model.expanded.isEmpty }
        #expect(app.fileTree.model.rows().map(\.id) == ["README.md"])
        #expect(AppSettings.projectUIState(root: "/work/acme", defaults: app.defaults).treeExpanded == [])
    }

    @MainActor private final class Fired { var value = false }

    /// §78: a refresh that finds the same listings writes nothing (no window redraws); a changed listing still shows.
    @Test func aRefreshWithNothingChangedDoesNotTouchTheModel() async {
        let app = makeState()
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "README.md")]]
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }
        app.handle(.state(snapshot(seq: 1)))
        await eventually { app.fileTree.model.rootListing != nil && !app.fileTree.isLoading("") }

        let same = Fired()
        withObservationTracking { _ = app.fileTree.model } onChange: { MainActor.assumeIsolated { same.value = true } }
        app.fileTree.refresh()
        await eventually { engine.asked.count == 2 && !app.fileTree.isLoading("") }
        try? await Task.sleep(for: .milliseconds(20))
        #expect(!same.value)

        let changed = Fired()
        withObservationTracking { _ = app.fileTree.model } onChange: { MainActor.assumeIsolated { changed.value = true } }
        engine.listings = ["": [DirEntry(name: "README.md"), DirEntry(name: "NEW.md")]]
        app.fileTree.refresh()
        await eventually { changed.value }
        #expect(app.fileTree.model.rows().map(\.id) == ["README.md", "NEW.md"])
    }

    /// §78: the same entries read at a new `treeVersion` are a change — the model takes the version.
    @Test func theSameEntriesAtANewTreeVersionAreWritten() async {
        let app = makeState()
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "README.md")]]
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }
        app.handle(.state(snapshot(seq: 1)))
        await eventually { app.fileTree.model.rootListing != nil && !app.fileTree.isLoading("") }

        let written = Fired()
        withObservationTracking { _ = app.fileTree.model } onChange: { MainActor.assumeIsolated { written.value = true } }
        engine.version = 2
        app.handle(.state(snapshot(seq: 2, version: 2)))
        await eventually { written.value }
        #expect(app.fileTree.model.rootListing?.treeVersion == 2)
        #expect(app.fileTree.model.rows().map(\.id) == ["README.md"])
    }

    /// §78: a folder whose refresh failed, then listed again with the same entries, is written — its failed row goes.
    @Test func aFolderThatFailedThenListsTheSameEntriesIsWritten() async {
        let app = makeState()
        var saved = AppSettings.ProjectUIState()
        saved.treeExpanded = ["src"]
        AppSettings.setProjectUIState(saved, root: "/work/acme", defaults: app.defaults)
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "src", kind: .dir)], "src": [DirEntry(name: "A.java")]]
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }
        app.handle(.state(snapshot(seq: 1)))
        await eventually { app.fileTree.model.listings["src"] != nil && !app.fileTree.isLoading("src") }

        engine.refuse["src"] = .refused("list_dir_failed:timed out", code: "list_dir_failed")
        app.fileTree.refresh()
        await eventually { if case .failed? = app.fileTree.model.folderStates["src"] { true } else { false } }
        #expect(app.fileTree.model.rows().map(\.id).contains("src\u{0}failed"))

        let written = Fired()
        withObservationTracking { _ = app.fileTree.model } onChange: { MainActor.assumeIsolated { written.value = true } }
        engine.refuse = [:]
        app.fileTree.refresh()
        await eventually { written.value }
        #expect(app.fileTree.model.folderStates["src"] == nil)
        #expect(app.fileTree.model.rows().map(\.id) == ["src", "src/A.java"])
    }

    @Test func theStoreRestoresTheOpenFoldersAndRetriesOneFolder() async {
        let app = makeState()
        var saved = AppSettings.ProjectUIState()
        saved.treeExpanded = ["src"]
        AppSettings.setProjectUIState(saved, root: "/work/acme", defaults: app.defaults)
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "src", kind: .dir)], "src": [DirEntry(name: "A.java")]]
        engine.refuse["src"] = .refused("list_dir_failed:timed out", code: "list_dir_failed")
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }

        app.handle(.state(snapshot(seq: 1)))
        await eventually { app.fileTree.model.folderStates["src"] != nil && app.fileTree.model.folderStates["src"] != .loading }
        guard case let .failed(message)? = app.fileTree.model.folderStates["src"] else { Issue.record("not failed"); return }
        #expect(message.hasSuffix("timed out"))
        #expect(app.fileTree.model.rootListing != nil)   // only that folder failed
        engine.refuse = [:]
        app.fileTree.retry("src")
        await eventually { app.fileTree.model.listings["src"] != nil }
        #expect(app.fileTree.model.folderStates["src"] == nil)

        // Reveal: the folders a file is in open and the file is selected.
        app.fileTree.collapse("src")
        app.fileTree.reveal("src/A.java")
        #expect(app.fileTree.selection == "src/A.java" && app.fileTree.model.expanded == ["src"])

        // Another project starts again with its own folders; none closes it.
        app.handle(.state(snapshot(seq: 2, root: "/work/other")))
        #expect(app.fileTree.root == "/work/other" && app.fileTree.model.expanded.isEmpty && app.fileTree.selection == nil)
        app.handle(.state(snapshot(seq: 3, root: nil, version: nil)))
        #expect(app.fileTree.root == nil && app.fileTree.model.rootListing == nil)
    }

    /// An engine whose replies wait until the test lets each one go (by the order they were asked in).
    @MainActor private final class HeldEngine {
        var asked: [String] = []
        var released: Set<Int> = []
        /// What each folder lists — read when it is asked, as the engine would.
        var listings: [String: [DirEntry]] = [:]
        var version = 1

        func ask(_ command: EngineCommand) -> (index: Int, reply: EngineEvent) {
            guard case let .listDir(path) = command else { return (-1, .dir(DirReply(path: "", entries: [], treeVersion: version))) }
            asked.append(path)
            return (asked.count - 1, .dir(DirReply(path: path, entries: listings[path] ?? [], treeVersion: version)))
        }
    }

    private func held(_ app: AppState, _ engine: HeldEngine) {
        app.replySink = { command in
            let (index, reply) = await MainActor.run { engine.ask(command) }
            while await MainActor.run(body: { !engine.released.contains(index) }) { try await Task.sleep(for: .milliseconds(2)) }
            return reply
        }
    }

    @Test func aFolderAskedForWhileItsRequestIsOutIsAskedOnce() async {
        let app = makeState()
        let engine = HeldEngine()
        engine.listings = ["": [DirEntry(name: "src", kind: .dir)], "src": [DirEntry(name: "A.java")]]
        held(app, engine)
        app.handle(.state(snapshot(seq: 1)))
        await eventually { engine.asked == [""] }
        // The window coming to the front and the header's refresh while the root is out: nothing more.
        app.fileTree.refresh()
        app.fileTree.refresh()
        app.fileTree.expand("src")
        app.fileTree.reveal("src/A.java")
        app.fileTree.collapse("src")
        app.fileTree.expand("src")
        await eventually { engine.asked.count == 2 }
        try? await Task.sleep(for: .milliseconds(30))
        #expect(engine.asked == ["", "src"])
        #expect(app.fileTree.isLoading("") && app.fileTree.isLoading("src"))
        engine.released = [0, 1]
        await eventually { app.fileTree.model.listings["src"] != nil && !app.fileTree.isLoading("") }
        #expect(app.fileTree.model.rows().map(\.id) == ["src", "src/A.java"])
        // Once answered, the next refresh asks again.
        app.fileTree.refresh()
        await eventually { engine.asked.count == 4 }
        #expect(engine.asked.prefix(2) == ["", "src"] && engine.asked.suffix(2).sorted() == ["", "src"])   // the refresh's at once
        engine.released = [0, 1, 2, 3]
    }

    @Test func aReplyForTheProjectBeforeIsDroppedAfterASwitch() async {
        let app = makeState()
        let engine = HeldEngine()
        engine.listings = ["": [DirEntry(name: "acme.txt")]]
        held(app, engine)
        app.handle(.state(snapshot(seq: 1, root: "/work/acme")))
        await eventually { engine.asked.count == 1 }
        engine.listings = ["": [DirEntry(name: "other.txt")]]
        app.handle(.state(snapshot(seq: 2, root: "/work/other")))
        await eventually { engine.asked.count == 2 }   // the new project asks at once, the old request still out
        engine.released = [1]
        await eventually { app.fileTree.model.rootListing != nil }
        engine.released = [0, 1]   // the old project's reply comes last
        try? await Task.sleep(for: .milliseconds(40))
        #expect(app.fileTree.root == "/work/other")
        #expect(app.fileTree.model.rows().map(\.id) == ["other.txt"])
    }

    @Test func aReplyReadAtAnotherVersionAsksAgainAFewTimesAtMost() async {
        let app = makeState()
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "README.md")]]
        engine.version = 7   // an engine that answers at another version than its state says, however often it is asked
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }
        app.handle(.state(snapshot(seq: 1, version: 3)))
        await settled(app, engine, asks: 1 + FileTreeStore.maxReasks)
        #expect(app.fileTree.model.rootListing != nil)
    }

    /// Waits until `asks` requests went out and none is in flight: a reask is sent in the step that clears the reply's
    /// request, so an idle root after the last reply means nothing more is coming.
    private func settled(_ app: AppState, _ engine: FakeEngine, asks: Int) async {
        await eventually { engine.asked.count >= asks && !app.fileTree.isLoading("") }
        #expect(engine.asked.count == asks)
    }

    private func exhausted() async -> (AppState, FakeEngine) {
        let app = makeState()
        let engine = FakeEngine()
        engine.listings = ["": [DirEntry(name: "README.md")]]
        engine.version = 7
        app.replySink = { command in try await MainActor.run { try engine.reply(command) } }
        app.handle(.state(snapshot(seq: 1, version: 3)))
        await settled(app, engine, asks: 1 + FileTreeStore.maxReasks)
        return (app, engine)
    }

    @Test func theReaskCountSurvivesARefreshAndStartsAnewWithTheRetry() async {
        let (app, engine) = await exhausted()
        let n = 1 + FileTreeStore.maxReasks
        app.fileTree.refresh()   // asks once, without another round of reasks
        await settled(app, engine, asks: n + 1)
        app.fileTree.retry("")
        await settled(app, engine, asks: 2 * n + 1)
    }

    @Test func theReaskCountStartsAnewWithAReplyAtTheStatesVersion() async {
        let (app, engine) = await exhausted()
        let n = 1 + FileTreeStore.maxReasks
        engine.version = 3
        app.fileTree.refresh()
        await settled(app, engine, asks: n + 1)   // matched: no reask
        engine.version = 7
        app.fileTree.refresh()
        await settled(app, engine, asks: n + 1 + n)   // the full count again
    }

    @Test func theReaskCountStartsAnewWithANewTreeVersionOrProject() async {
        let (app, engine) = await exhausted()
        let n = 1 + FileTreeStore.maxReasks
        app.handle(.state(snapshot(seq: 2, version: 4)))
        await settled(app, engine, asks: 2 * n)
        app.handle(.state(snapshot(seq: 3, root: "/work/other", version: 3)))
        await settled(app, engine, asks: 3 * n)
    }

    @Test func theMarksAreBuiltOnlyWhenTheChangedFilesChange() {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1)))
        #expect(app.fileTree.marks == FileTreeMarks())
        var s = snapshot(seq: 2)
        s.changedFiles = [changed("src/a.ts", .modified)]
        app.handle(.state(s))
        #expect(app.fileTree.marks.file("src/a.ts")?.status == .modified && app.fileTree.marks.changedBelow("src") == 1)
        // Another project: its own marks from nothing.
        var other = snapshot(seq: 3, root: "/work/other")
        other.changedFiles = []
        app.handle(.state(other))
        #expect(app.fileTree.marks == FileTreeMarks())
    }

    @Test func anOlderEngineHidesTheTreeQuietly() async {
        let app = makeState()
        var asked = 0
        app.replySink = { _ in
            asked += 1
            throw EngineClientError.refused("unknown command: list_dir", code: "unknown_command")
        }
        #expect(app.fileTree.isAvailable)   // no project: the column's empty state
        // An engine before §84 sends no `state.files`: nothing is asked, the column is left out.
        app.handle(.state(snapshot(seq: 1, version: nil)))
        app.fileTree.refresh()
        try? await Task.sleep(for: .milliseconds(30))
        #expect(asked == 0 && !app.fileTree.isAvailable)
        // One that has the field but not the command (`unknown_command`): left out too.
        app.handle(.state(snapshot(seq: 2, version: 3)))
        await eventually { app.fileTree.unsupported }
        #expect(!app.fileTree.isAvailable)
        let before = asked
        app.fileTree.refresh()
        #expect(asked == before)
    }
}
