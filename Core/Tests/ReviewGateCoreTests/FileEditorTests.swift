import Foundation
import Testing
@testable import ReviewGateCore

/// file-edit: small edits of a project file in the review pane (docs/PROTOCOL.md §83).
@Suite @MainActor struct FileEditorTests {
    /// A file on disk as the engine sees it: the version is the content's own name.
    @MainActor final class Disk {
        var text: String?
        var blocked: FileEditBlock?
        var old = false
        var sent: [EngineCommand] = []
        /// Holds a save until it is let go.
        var gate: CheckedContinuation<Void, Never>?
        var holds = false
        var failure: EngineClientError?

        init(_ text: String?) { self.text = text }

        func version(_ text: String) -> String { "v:\(text)" }
        var saves: [EngineCommand] { sent.filter { if case .saveFile = $0 { true } else { false } } }

        func reply(_ command: EngineCommand) async throws -> EngineEvent {
            sent.append(command)
            switch command {
            case let .projectFile(path, wantsText):
                guard let text else { throw EngineClientError.refused("file_not_found:\(path)", code: "file_not_found") }
                let edit = old ? nil : blocked.map { FileEditInfo(blocked: $0) } ?? FileEditInfo(version: version(text), text: wantsText ? text : nil)
                return .projectFile(ProjectFileReply(path: path, lines: text.components(separatedBy: "\n"), size: text.utf8.count, edit: edit))
            case let .saveFile(path, new, asked, overwrite):
                if holds { await withCheckedContinuation { gate = $0 } }
                if let failure { throw failure }
                guard let text else { throw EngineClientError.refused("file_not_found:\(path)", code: "file_not_found") }
                if let blocked { throw EngineClientError.saveRefused(FileSaveRefusal(code: "file_not_editable", reason: blocked)) }
                guard asked == version(text) || overwrite == version(text) else {
                    throw EngineClientError.saveRefused(FileSaveRefusal(code: "file_changed_on_disk", version: version(text)))
                }
                self.text = new
                return .fileSaved(FileSavedReply(path: path, version: version(new), size: new.utf8.count))
            case .liveChanges: return .result(id: "r", ok: true, error: nil)
            default: throw EngineClientError.refused("unknown command", code: "unknown_command")
            }
        }
    }

    private func makeApp(_ disk: Disk, files: [ChangedFile] = []) -> AppState {
        let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "FileEditorTests.\(UUID().uuidString)")!)
        app.replySink = { try await disk.reply($0) }
        app.handle(.state(snapshot(1, files: files)))
        return app
    }

    private func snapshot(_ seq: Int, root: String? = "/work/acme", files: [ChangedFile] = [], phase: GatePhase = .reviewing, turns: Int = 0) -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = root.map { ProjectInfo(path: $0, root: $0, name: "acme", branch: "main", remoteURL: nil) }
        s.changedFiles = files
        s.gate.phase = phase
        s.hud.turnCount = turns
        return s
    }

    private func changed(_ path: String, status: ChangeStatus = .modified, binary: Bool = false) -> ChangedFile {
        ChangedFile(path: path, oldPath: nil, status: status, added: 1, deleted: 0, isBinary: binary)
    }

    private func edit(_ app: AppState, _ path: String = "src/a.ts", line: Int = 1) async {
        #expect(await app.startEditing(path: path, line: line, fromReview: true) == nil)
        #expect(app.fileEditor.file?.path == path)
    }

    // MARK: Can it be edited

    @Test func whyAFileCannotBeEditedIsSaidBesideTheButton() async {
        let disk = Disk("x")
        let app = makeApp(disk, files: [changed("a"), changed("gone", status: .deleted), changed("logo", binary: true)])
        #expect(app.editability(of: changed("a")) == .asking)
        await app.askEditability(of: changed("a"))
        await app.askEditability(of: changed("a"))
        #expect(app.editability(of: changed("a")) == .editable && disk.sent.count == 1)   // asked once per content
        #expect(app.editability(of: changed("gone", status: .deleted)).reason == FileEditorText.deleted)
        #expect(app.editability(of: changed("logo", binary: true)).reason == FileEditorText.blocked(.binary))
        for block in [FileEditBlock.tooLarge, .notUTF8, .symlink, .readOnly, .nestedRepository, .other("x")] {
            #expect(AppState.editability(of: ProjectFileReply(path: "a", lines: [], edit: FileEditInfo(blocked: block))).reason == FileEditorText.blocked(block))
        }
        // An engine before §83 says nothing about it: the update reason, and nothing opens.
        disk.old = true
        #expect(AppState.editability(of: ProjectFileReply(path: "a", lines: [])).reason == SessionToolsSupport.updateReason)
        #expect(await app.startEditing(path: "a", line: 1, fromReview: true) == SessionToolsSupport.updateReason)
        #expect(!app.fileEditor.isOpen)
    }

    // MARK: Editing and saving

    @Test func itOpensAtTheLineAndSavesAgainstTheVersionItWasReadAt() async {
        let disk = Disk("one\r\ntwo\r\n")
        let app = makeApp(disk)
        await edit(app, line: 2)
        #expect(app.fileEditor.text == "one\ntwo\n" && app.fileEditor.caret.line == 2 && !app.fileEditor.isUnsaved)
        #expect(await app.saveEditedFile())   // nothing to save
        #expect(disk.saves.isEmpty)
        app.fileEditor.textChanged("one\n2\n")
        #expect(app.fileEditor.isUnsaved)
        app.fileEditor.textChanged("one\ntwo\n")
        #expect(!app.fileEditor.isUnsaved)   // undone
        app.fileEditor.textChanged("one\n2\n")
        #expect(await app.saveEditedFile())
        #expect(disk.saves == [.saveFile(path: "src/a.ts", text: "one\n2\n", version: "v:one\r\ntwo\r\n")])
        #expect(!app.fileEditor.isUnsaved && app.fileEditor.savedTick == 1 && app.fileEditor.trouble == nil)
        app.fileEditor.textChanged("3")
        #expect(await app.saveEditedFile())   // against the new version
        #expect(disk.text == "3")
        // The same file again: no second read, the caret moves.
        let reads = disk.sent.count
        await edit(app, line: 9)
        #expect(disk.sent.count == reads && app.fileEditor.caret.line == 9 && app.fileEditor.text == "3")
    }

    /// Korean written in another Unicode form looks the same and is another text.
    @Test func textThatOnlyLooksTheSameIsAChange() async {
        let app = makeApp(Disk("가"))
        await edit(app)
        app.fileEditor.textChanged("\u{1100}\u{1161}")
        #expect(app.fileEditor.isUnsaved)
    }

    @Test func aSyllableStillBeingComposedIsSavedToo() async {
        let disk = Disk("")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("하")
        app.fileEditor.commitComposition = { app.fileEditor.textChanged("한") }
        #expect(await app.saveEditedFile())
        #expect(disk.text == "한")
    }

    @Test func oneSaveAtATimeAndWhatWasTypedMeanwhileFollows() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.holds = true
        let first = Task { await app.saveEditedFile() }
        await eventually { disk.gate != nil }
        #expect(app.fileEditor.isSaving)
        app.fileEditor.textChanged("12")
        let second = Task { await app.saveEditedFile() }
        await eventually { app.fileEditor.savesAgain }
        #expect(disk.saves.count == 1)
        disk.holds = false
        disk.gate?.resume()
        #expect(await first.value)
        #expect(await second.value)
        #expect(disk.saves.count == 2 && disk.text == "12" && !app.fileEditor.isUnsaved && !app.fileEditor.isSaving)
        // Typed during a save and not asked for again: unsaved against the new version.
        app.fileEditor.textChanged("123")
        disk.holds = true
        disk.gate = nil
        let third = Task { await app.saveEditedFile() }
        await eventually { disk.gate != nil }
        app.fileEditor.textChanged("1234")
        disk.holds = false
        disk.gate?.resume()
        #expect(await !third.value)
        #expect(app.fileEditor.isUnsaved && app.fileEditor.trouble == nil && disk.text == "123")
        #expect(await app.saveEditedFile())
        #expect(disk.text == "1234")
    }

    @Test func aSaveDuringATurnAsksForTheLiveChangesAgain() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        app.handle(.state(snapshot(2, phase: .running)))
        await edit(app)
        app.fileEditor.textChanged("1")
        let before = disk.sent.filter { $0 == .liveChanges }.count
        #expect(await app.saveEditedFile())
        await eventually { disk.sent.filter { $0 == .liveChanges }.count > before }
    }

    @Test func aSaveThatFailsKeepsTheTextAndSaysWhy() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.failure = .refused("write_failed:ENOSPC", code: "write_failed")
        #expect(await !app.saveEditedFile())
        guard case let .failed(why)? = app.fileEditor.trouble else { Issue.record("no reason"); return }
        #expect(why.contains("ENOSPC") && app.fileEditor.isUnsaved && app.fileEditor.text == "1")
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == .failed(why))   // a look at an unchanged file does not hide it
        disk.failure = nil
        disk.blocked = .readOnly
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .blocked(.readOnly))
        disk.blocked = nil
        disk.text = nil
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .gone && app.fileEditor.text == "1")
        disk.text = "0"
        #expect(await app.saveEditedFile())
        #expect(app.fileEditor.trouble == nil)
    }

    // MARK: Changed on disk

    @Test func aFileChangedOnDiskIsNeverWrittenOverUnasked() async {
        let disk = Disk("a\nb\nc")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("mine")
        disk.text = "a\nB\nc"
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:a\nB\nc", refused: true))
        #expect(disk.text == "a\nB\nc" && app.fileEditor.text == "mine" && app.fileEditor.isUnsaved)

        // Compare: the version on disk beside the text, which stays.
        app.fileEditor.textChanged("a\nb\nc\nd")
        await app.showDiskVersion()
        #expect(app.fileEditor.showsDisk && app.fileEditor.disk?.text == "a\nB\nc" && app.fileEditor.disk?.changedLines == IndexSet(integer: 1))

        // It changed once more: refused again for the new version, then written.
        disk.text = "z"
        await app.overwriteEditedFile()
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:z", refused: true) && disk.text == "z" && !app.fileEditor.showsDisk)
        await app.overwriteEditedFile()
        #expect(disk.text == "a\nb\nc\nd" && app.fileEditor.trouble == nil && !app.fileEditor.isUnsaved)

        // Reload: the user's own text goes.
        app.fileEditor.textChanged("mine")
        disk.text = "theirs"
        #expect(await !app.saveEditedFile())
        let tick = app.fileEditor.textTick
        await app.reloadEditedFile()
        #expect(app.fileEditor.text == "theirs" && !app.fileEditor.isUnsaved && app.fileEditor.trouble == nil && app.fileEditor.textTick == tick + 1)
    }

    @Test func aTurnsEndShowsAChangeOnDiskBeforeTheSaveAndNeverReplacesUnsavedText() async {
        let disk = Disk("old")
        let app = makeApp(disk)
        await edit(app)
        // Nothing unsaved: the new text comes in.
        disk.text = "by Claude"
        app.handle(.state(snapshot(2, turns: 1)))
        await eventually { app.fileEditor.text == "by Claude" }
        // Unsaved: said, the text stays.
        app.fileEditor.textChanged("mine")
        disk.text = "by Claude again"
        app.handle(.state(snapshot(3, turns: 2)))
        await eventually { app.fileEditor.trouble != nil }
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:by Claude again", refused: false) && app.fileEditor.text == "mine")
        // Back as it was: nothing to say.
        disk.text = "by Claude"
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == nil && app.fileEditor.isUnsaved)
        disk.text = nil
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == .gone && app.fileEditor.text == "mine")
    }

    /// The look's answer predates a save: it says nothing about the file now.
    @Test func aLookThatCrossedASaveIsDropped() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("1")
        var saved = false
        app.replySink = { command in
            let answer = try await disk.reply(command)
            if case .projectFile = command, !saved {
                saved = true
                #expect(await app.saveEditedFile())
            }
            return answer
        }
        disk.text = "0"
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == nil && app.fileEditor.text == "1" && !app.fileEditor.isUnsaved)
    }

    // MARK: Leaving

    @Test func everyWayOutAsksWhileSomethingIsUnsaved() async {
        let disk = Disk("0")
        let files = [changed("src/a.ts"), changed("src/b.ts"), changed("src/c.ts")]
        let app = makeApp(disk, files: files)
        app.selectedPath = "src/a.ts"
        var asked: [UnsavedEditQuestion] = []
        var answer = UnsavedEditAnswer.cancel
        app.confirmUnsavedEdit = { question in asked.append(question); return answer }
        let ways: [(String, @MainActor () async -> Void)] = [
            ("another file of the list", { app.selectedPath = "src/b.ts" }),
            ("a link", { app.selectFile(path: "src/b.ts") }),
            ("the next pending file", { app.selectNextPending() }),
            ("the one before", { app.selectPreviousPending() }),
            ("a project file", { app.openProjectFile(path: "README.md") }),
            ("back to the review", { app.closeProjectFile() }),
            ("a past round", { await app.openHistoryDiff(entryId: "e", path: "src/a.ts") }),
            ("the running turn's diff", { await app.openLiveDiff("src/a.ts") }),
            ("another chat", { _ = await app.switchSession(.sessionNew) }),
            ("another project", { await app.openProject(URL(fileURLWithPath: "/work/other")) }),
            ("no project", { await app.closeProject() }),
            ("done", { await app.finishEditing() }),
            ("another edit", { await app.startEditing(path: "src/b.ts", line: 1, fromReview: true) }),
        ]
        for (index, way) in ways.enumerated() {
            if !app.fileEditor.isOpen { await edit(app) }
            app.fileEditor.textChanged("unsaved")
            await way.1()
            await eventually { asked.count == index + 1 && !app.fileEditor.isAsking }
            #expect(app.fileEditor.file?.path == "src/a.ts" && app.fileEditor.text == "unsaved", "\(way.0)")
            #expect(app.selectedPath == "src/a.ts" && app.historySelection == nil && app.liveSelection == nil && !app.codeBrowser.isOpen, "\(way.0)")
        }
        #expect(asked[0].title.contains("a.ts") && disk.saves.isEmpty)

        // The app without a question to show never drops the text either.
        app.confirmUnsavedEdit = nil
        #expect(await !app.mayLeaveEditor())
        #expect(app.fileEditor.isUnsaved)
        app.confirmUnsavedEdit = { question in asked.append(question); return answer }

        answer = .save
        app.selectedPath = "src/b.ts"
        await eventually { app.selectedPath == "src/b.ts" }
        #expect(disk.text == "unsaved" && !app.fileEditor.isOpen)

        answer = .discard
        await edit(app)
        app.fileEditor.textChanged("dropped")
        await app.finishEditing()
        #expect(!app.fileEditor.isOpen && disk.text == "unsaved" && app.selectedPath == "src/a.ts")

        // Nothing unsaved: no question, at once.
        let before = asked.count
        await edit(app)
        app.selectedPath = "src/c.ts"
        #expect(app.selectedPath == "src/c.ts" && !app.fileEditor.isOpen && asked.count == before)
    }

    /// "Save" for a file that changed on disk: the user stays and picks a version.
    @Test func aSaveThatIsRefusedKeepsTheUserInTheEditor() async {
        let disk = Disk("0")
        let app = makeApp(disk, files: [changed("src/a.ts"), changed("src/b.ts")])
        app.selectedPath = "src/a.ts"
        await edit(app)
        app.fileEditor.textChanged("mine")
        disk.text = "theirs"
        await app.lookAtEditedFile()
        var question: UnsavedEditQuestion?
        app.confirmUnsavedEdit = { question = $0; return .save }
        #expect(await !app.mayLeaveEditor())
        #expect(question?.message.contains("changed on disk") == true)
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:theirs", refused: true) && app.fileEditor.text == "mine" && disk.text == "theirs")
    }

    @Test func aStoppedEngineOrAnotherProjectNeverCostsTheText() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("mine")
        app.handle(.state(snapshot(2, root: nil)))   // the engine is gone
        #expect(app.fileEditor.text == "mine" && app.fileEditor.isUnsaved)
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .failed(FileEditorText.otherProject))
        app.handle(.state(snapshot(3, root: "/work/other")))
        #expect(await !app.saveEditedFile())   // never into another project
        #expect(disk.saves.isEmpty)
        app.handle(.state(snapshot(4)))
        #expect(await app.saveEditedFile())
        #expect(disk.text == "mine")
        app.handle(.state(snapshot(5, root: "/work/other")))
        #expect(!app.fileEditor.isOpen)   // nothing unsaved: it goes with its project
    }

    // MARK: Text

    @Test func lineStartsFollowEveryEdit() {
        let text = NSMutableString(string: "one\n두 줄\n\nfour")
        var index = TextLineIndex(text)
        #expect(index.count == 4 && index.line(at: 0) == 1 && index.line(at: 4) == 2 && index.line(at: text.length) == 4)
        #expect(index.start(ofLine: 3) == 8 && index.start(ofLine: 99) == index.start(ofLine: 4))
        var random = SystemRandomNumberGenerator()
        for _ in 0..<300 {
            let at = Int.random(in: 0...text.length, using: &random)
            let range = NSRange(location: at, length: Int.random(in: 0...min(6, text.length - at), using: &random))
            let new = ["", "x", "\n", "a\nb\n", "\n\n\n", "가\n"].randomElement(using: &random)!
            text.replaceCharacters(in: range, with: new)
            let length = (new as NSString).length
            index.edit(text, edited: NSRange(location: at, length: length), delta: length - range.length)
            #expect(index == TextLineIndex(text))
        }
    }

    @Test func tabAndReturnFollowTheFilesOwnIndentation() {
        #expect(FileEditText.indent(of: "class A {\n  int a;\n  void b() {\n    c();\n  }\n}", path: "A.java") == .spaces(2))
        #expect(FileEditText.indent(of: "/**\n * doc\n */\nclass A {\n    int a;\n}", path: "A.java") == .spaces(4))
        #expect(FileEditText.indent(of: "a:\n\tb\n\tc", path: "x") == .tab)
        #expect(FileEditText.indent(of: "", path: "src/Makefile") == .tab && FileEditText.indent(of: "", path: "a.go") == .tab)
        #expect(FileEditText.indent(of: "a\nb", path: "a.ts") == .spaces(4))
        #expect(FileEditText.tab(.spaces(4), column: 1) == "   " && FileEditText.tab(.spaces(2), column: 4) == "  " && FileEditText.tab(.tab, column: 3) == "\t")
        let text = "  if (a) {\n\tb" as NSString
        #expect(FileEditText.newline(in: text, at: 10) == "\n  " && FileEditText.newline(in: text, at: 1) == "\n " && FileEditText.newline(in: text, at: 13) == "\n\t")
    }

    @Test func tabOverSeveralLinesMovesThem() throws {
        let text = "a\n\n  b\nc\n" as NSString
        let deeper = try #require(FileEditText.shiftLines(text, selection: NSRange(location: 0, length: 7), indent: .spaces(2), out: false))
        #expect(deeper.range == NSRange(location: 0, length: 7) && deeper.text == "  a\n\n    b\n" && deeper.selection == NSRange(location: 0, length: 10))
        let back = try #require(FileEditText.shiftLines(deeper.text as NSString, selection: deeper.selection, indent: .spaces(2), out: true))
        #expect(back.text == "a\n\n  b\n")
        let caret = try #require(FileEditText.shiftLines("    x" as NSString, selection: NSRange(location: 5, length: 0), indent: .spaces(4), out: true))
        #expect(caret.text == "x" && caret.selection == NSRange(location: 1, length: 0))
        #expect(FileEditText.shiftLines("x" as NSString, selection: NSRange(location: 0, length: 0), indent: .tab, out: true) == nil)
    }

    @Test func coloursMoveWithTheTextUntilItIsHighlightedAgain() async {
        func run(_ a: Int, _ b: Int) -> SyntaxRuns.Run { SyntaxRuns.Run(start: a, end: b, rgb: 1) }
        var runs = SyntaxRuns(runs: [run(0, 3), run(5, 8), run(10, 12)])
        #expect(Array(runs.runs(in: NSRange(location: 3, length: 4))) == [run(5, 8)])
        runs.edit(edited: NSRange(location: 6, length: 2), delta: 2)   // two characters typed inside the second
        #expect(runs.runs == [run(0, 3), run(5, 10), run(12, 14)])
        runs.edit(edited: NSRange(location: 2, length: 0), delta: -9)   // [2, 11) deleted
        #expect(runs.runs == [run(0, 2), run(3, 5)])
        let colored = await SyntaxHighlighter.shared.colorRuns("let a = \"가\" // x\n", language: "swift", dark: true)
        #expect(!colored.runs.isEmpty && colored.runs.last!.end <= 18)
        #expect(await SyntaxHighlighter.shared.colorRuns("a", language: nil, dark: true).runs.isEmpty)
    }

    /// Quitting with unsaved file text: its own question (whose Cancel keeps the app open) is the only one, unless something
    /// else would stop or be lost.
    @Test func quittingAsksOnceWhenOnlyFileTextIsUnsaved() {
        func prompt(_ reasons: [QuitReason], asks: Bool) -> QuitPrompt? {
            QuitPrompt.make([WindowQuitState(name: "acme", reasons: reasons)], kind: .quit, confirmQuit: true, confirmWhileWorking: true,
                            reopenCount: nil, asksUnsavedFile: asks)
        }
        #expect(prompt([], asks: false) != nil && prompt([], asks: true) == nil && prompt([.working], asks: true) != nil)
    }

    @Test func theLinesThatDifferOnDiskAreMarked() {
        #expect(FileEditText.changedLines(disk: "a\nb", mine: "a\nb").isEmpty)
        #expect(FileEditText.changedLines(disk: "a\nX\nb\nc", mine: "a\nb\nc") == IndexSet(integer: 1))
        #expect(FileEditText.changedLines(disk: "a\nc", mine: "a\nb\nc").isEmpty)   // a line only the user has
        #expect(FileEditText.changedLines(disk: "1\n2\n3\n4", mine: "1\nx\n3\ny") == IndexSet([1, 3]))
        #expect(FileEditText.changedLines(disk: "1\n2\n3\n4", mine: "a\n2\n3\nb", limit: 2) == IndexSet(integersIn: 0..<4))
    }
}
