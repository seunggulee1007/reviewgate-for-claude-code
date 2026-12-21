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
        /// The connection ends during a save: before the write, or after it.
        var loses: (written: Bool, error: EngineClientError)?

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
                if loses?.written != false { self.text = new }
                if let loses { throw loses.error }
                return .fileSaved(FileSavedReply(path: path, version: version(new), size: new.utf8.count))
            case .liveChanges: return .result(id: "r", ok: true, error: nil)
            default: throw EngineClientError.refused("unknown command", code: "unknown_command")
            }
        }
    }

    /// The "Saving…" notice: up until it is answered or the save is done.
    @MainActor final class Notice {
        var titles: [String] = []
        private var waiting: CheckedContinuation<UnsavedEditAnswer?, Never>?
        var isUp: Bool { waiting != nil }

        func show(_ question: UnsavedEditQuestion) async -> UnsavedEditAnswer? {
            titles.append(question.title)
            return await withTaskCancellationHandler { await withCheckedContinuation { waiting = $0 } } onCancel: {
                Task { @MainActor in answer(nil) }
            }
        }

        func answer(_ a: UnsavedEditAnswer?) {
            waiting?.resume(returning: a)
            waiting = nil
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
        #expect(app.editability(of: changed("a")) == .editable)
        #expect(app.editability(of: changed("gone", status: .deleted)).reason == FileEditorText.deleted)
        #expect(app.editability(of: changed("logo", binary: true)).reason == FileEditorText.blocked(.binary))
        for block in [FileEditBlock.tooLarge, .notUTF8, .symlink, .readOnly, .nestedRepository, .other("x")] {
            #expect(AppState.editability(of: ProjectFileReply(path: "a", lines: [], edit: FileEditInfo(blocked: block))).reason == FileEditorText.blocked(block))
        }
        // An engine before §83 says nothing about it: the update reason, and nothing opens.
        disk.old = true
        #expect(AppState.editability(of: ProjectFileReply(path: "a", lines: [])).reason == FileEditorText.oldEngine)
        #expect(await app.startEditing(path: "a", line: 1, fromReview: true) == FileEditorText.oldEngine)
        #expect(!app.fileEditor.isOpen)
    }

    /// Showing a file's diff reads nothing for the button: the entry on disk says the common reasons, "Edit" finds out the rest.
    @Test func selectingAFileReadsNothingToEnableEdit() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("FileEditorTests.\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        func put(_ name: String, _ bytes: Int) throws { try Data(count: bytes).write(to: root.appendingPathComponent(name)) }
        try put("plain", 3)
        try put("large", 2 * 1024 * 1024 + 1)
        try put("locked", 3)
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: root.appendingPathComponent("locked").path)
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("link"), withDestinationURL: root.appendingPathComponent("plain"))
        let disk = Disk("x")
        let app = makeApp(disk)
        app.handle(.state(snapshot(2, root: root.path, files: ["plain", "large", "locked", "link", "gone", "latin"].map { changed($0) })))
        let why: [(String, FileEditBlock?)] = [("plain", nil), ("large", .tooLarge), ("locked", .readOnly), ("link", .symlink), ("gone", nil)]
        for (name, block) in why {
            app.checkEditability(of: changed(name))
            #expect(app.editability(of: changed(name)).reason == block.map(FileEditorText.blocked), "\(name)")
        }
        #expect(disk.sent.filter { if case .projectFile = $0 { true } else { false } }.isEmpty)
        // The same content made writable: asked again — when the button is pointed at, and when the app comes to the front.
        let locked = root.appendingPathComponent("locked").path
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: locked)
        app.checkEditability(of: changed("locked"))
        #expect(app.editability(of: changed("locked")).reason == nil)
        // A save replaces the file in its folder: that has to be writable too.
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: root.path)
        app.checkEditability(of: changed("plain"))
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path)
        #expect(app.editability(of: changed("plain")).reason == FileEditorText.blocked(.readOnly))
        app.checkEditability(of: changed("plain"))
        #expect(app.editability(of: changed("plain")).reason == nil)
        // What only the content tells is said when it is opened, and beside the button from then on.
        disk.blocked = .notUTF8
        #expect(await app.startEditing(path: "latin", line: 1, fromReview: true) == FileEditorText.blocked(.notUTF8))
        #expect(app.editability(of: changed("latin")).reason == FileEditorText.blocked(.notUTF8))
        app.checkEditability(of: changed("latin"))   // the entry says nothing of that: it stays said
        #expect(app.editability(of: changed("latin")).reason == FileEditorText.blocked(.notUTF8))
    }

    /// The file view's "Edit" is the engine's answer: read again once the file was made writable.
    @Test func aProjectFileMadeWritableCanBeEdited() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("FileEditorTests.\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("a.ts")
        try Data("x".utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o444], ofItemAtPath: file.path)
        let disk = Disk("x")
        disk.blocked = .readOnly
        let app = makeApp(disk)
        app.handle(.state(snapshot(2, root: root.path)))
        #expect(app.openProjectFile(path: "a.ts"))
        await eventually { app.codeBrowser.file != nil }
        app.recheckEditability()
        try? await Task.sleep(for: .milliseconds(50))
        #expect(disk.sent.count == 1)   // still so: nothing is read
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
        disk.blocked = nil
        app.recheckEditability()
        await eventually { app.codeBrowser.file.map(AppState.editability) == .editable }
        #expect(app.codeBrowser.file.map(AppState.editability) == .editable)
    }

    /// Another file, chat or project while the file is still being read: it does not open over it.
    @Test func anEditStillLoadingIsDroppedWhenTheUserGoesElsewhere() async {
        let files = [changed("src/a.ts"), changed("src/b.ts")]
        let ways: [(String, @MainActor (AppState) async -> Void)] = [
            ("another file", { $0.selectedPath = "src/b.ts" }),
            ("another chat", { _ = await $0.switchSession(.sessionNew) }),
            ("another project", { $0.handle(.state(self.snapshot(2, root: "/work/other", files: files))) }),
            ("the PRs tab", { $0.fileEditor.dropOpening() }),
        ]
        for (name, go) in ways {
            let disk = Disk("0")
            let app = makeApp(disk, files: files)
            app.selectedPath = "src/a.ts"
            var gate: CheckedContinuation<Void, Never>?
            app.replySink = { command in
                if case .projectFile = command { await withCheckedContinuation { gate = $0 } }
                return try await disk.reply(command)
            }
            let opening = Task { await app.startEditing(path: "src/a.ts", line: 1, fromReview: true) }
            await eventually { gate != nil }
            #expect(app.fileEditor.isOpening)
            await go(app)
            gate?.resume()
            #expect(await opening.value == nil)
            #expect(!app.fileEditor.isOpen && disk.saves.isEmpty, "\(name)")
        }
    }

    @Test func theEditKeyActsOnlyWhereNothingElseTakesKeys() {
        #expect(FileEditKeys.acts(focus: .other, sheet: false, composing: false) && FileEditKeys.acts(focus: .editor, sheet: false, composing: false))
        #expect(!FileEditKeys.acts(focus: .typing, sheet: false, composing: false))
        #expect(!FileEditKeys.acts(focus: .other, sheet: true, composing: false))
        #expect(!FileEditKeys.acts(focus: .editor, sheet: false, composing: true))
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

    /// macOS may spell a Korean name decomposed where git has it composed (§83.2): one file under both names, found in the review
    /// by git's.
    @Test func aKoreanFileNameInBothSpellingsIsOneFile() async {
        let git = "src/\u{ac00}.ts", onDisk = "src/\u{1100}\u{1161}.ts"
        #expect(Array(git.utf8) != Array(onDisk.utf8))
        let disk = Disk("0")
        let app = makeApp(disk, files: [changed(git), changed("src/b.ts")])
        app.replySink = { command in
            let answer = try await disk.reply(command)
            guard case var .fileSaved(saved) = answer else { return answer }
            saved.path = git
            return .fileSaved(saved)
        }
        await edit(app, onDisk)
        app.fileEditor.textChanged("1")
        #expect(await app.saveEditedFile())
        #expect(!app.fileEditor.isUnsaved && Array((app.fileEditor.file?.path ?? "").utf8) == Array(git.utf8))
        // The other spelling is the file that is open: the caret moves, nothing is read or asked.
        app.fileEditor.textChanged("12")
        let reads = disk.sent.count
        await edit(app, onDisk, line: 3)
        #expect(app.openProjectFile(path: onDisk, line: 4))
        #expect(disk.sent.count == reads && app.fileEditor.caret.line == 4 && app.fileEditor.text == "12")
        #expect(await app.saveEditedFile())
        guard case let .saveFile(path, _, version, _)? = disk.saves.last else { Issue.record("no save"); return }
        #expect(Array(path.utf8) == Array(git.utf8) && version == "v:1")
        await app.finishEditing()
        #expect(app.selectedPath == git && app.changedFile(path: onDisk) != nil)
    }

    /// An engine that stops refuses a save it has not written: as lost, the text stays.
    @Test func anEngineThatStopsKeepsTheText() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.failure = .refused("engine_disposed", code: "engine_disposed")
        #expect(await !app.saveEditedFile())
        guard case .failed? = app.fileEditor.trouble else { Issue.record("nothing said"); return }
        #expect(app.fileEditor.isUnsaved && app.fileEditor.text == "1")
        disk.failure = nil
        #expect(await app.saveEditedFile())
        #expect(disk.text == "1")
    }

    /// §83.2: no answer is "unknown". Nothing is sent again before the disk was looked at; what it holds settles it.
    @Test(arguments: [EngineClientError.exited, .refused("engine disposed (42)")])
    func aSaveWithoutAnAnswerIsLookedUpNotSentAgain(_ lost: EngineClientError) async {
        for (name, written, theirs) in [("written", true, nil), ("not written", false, nil), ("something else", false, "theirs")] as [(String, Bool, String?)] {
            let disk = Disk("0")
            let app = makeApp(disk)
            await edit(app)
            app.fileEditor.textChanged("1\n2")
            disk.loses = (written, lost)
            #expect(await !app.saveEditedFile())
            #expect(app.fileEditor.trouble == .unanswered && app.fileEditor.isUnsaved && app.fileEditor.text == "1\n2", "\(name)")
            app.fileEditor.textChanged("0")   // back to what was read: still not known to be on disk
            #expect(app.fileEditor.isUnsaved && app.unsavedEditQuestion != nil)
            app.fileEditor.textChanged("1\n2")
            // No engine: ⌘S sends nothing.
            app.handle(.state(.empty))
            #expect(await !app.saveEditedFile())
            #expect(app.fileEditor.trouble == .unanswered && disk.saves.count == 1)
            // It is back: looked at by itself, with the text.
            disk.loses = nil
            if written { disk.text = "1\r\n2" }   // the file's own line endings
            if let theirs { disk.text = theirs }
            app.handle(.state(snapshot(1)))
            await eventually { app.fileEditor.trouble != .unanswered }
            #expect(disk.sent.last == .projectFile(path: "src/a.ts", text: true) && disk.saves.count == 1, "\(name)")
            #expect(app.fileEditor.text == "1\n2" && app.fileEditor.isUnsaved == !written, "\(name)")
            if written {
                #expect(app.fileEditor.trouble == nil)
                app.fileEditor.textChanged("3")
                #expect(await app.saveEditedFile())   // against the new version
                #expect(disk.text == "3")
            } else if theirs != nil {
                #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:theirs", refused: false))
            } else {
                #expect(app.fileEditor.trouble == .failed(FileEditorText.notWritten))
                #expect(await app.saveEditedFile())
                #expect(disk.text == "1\n2")
            }
        }
    }

    /// ⌘S before anything else looked: it looks first, and does not write over what it finds.
    @Test func savingAfterALostAnswerLooksFirst() async {
        for (written, theirs, saved, saves) in [(true, nil, true, 1), (false, nil, true, 2), (false, "theirs", false, 1)] as [(Bool, String?, Bool, Int)] {
            let disk = Disk("0")
            let app = makeApp(disk)
            await edit(app)
            app.fileEditor.textChanged("1")
            disk.loses = (written, .exited)
            await app.saveEditedFile()
            disk.loses = nil
            if let theirs { disk.text = theirs }
            #expect(await app.saveEditedFile() == saved)
            #expect(disk.saves.count == saves && disk.text == theirs ?? "1" && app.fileEditor.text == "1")
        }
    }

    /// The file view under the editor reads its file again when the editor closes, not at every save.
    @Test func theFileViewReadsASavedFileOnceTheEditorCloses() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        #expect(app.openProjectFile(path: "src/a.ts"))
        await eventually { app.codeBrowser.file != nil }
        await app.startEditing(path: "src/a.ts", line: 1, fromReview: false)
        // The editor's own problems request (§85.1) goes on while it is open — at once here, as after a slow save on CI.
        app.diagnostics.editDelay = .zero
        app.fileEditor.textChanged("1")
        #expect(await app.saveEditedFile())
        try? await Task.sleep(for: .milliseconds(50))
        // Nothing read the file again while it is edited.
        let reads = disk.sent.drop { $0 != disk.saves.last }.filter { if case .projectFile = $0 { true } else { false } }
        #expect(app.codeBrowser.file?.lines == ["0"] && !disk.saves.isEmpty && reads.isEmpty)
        await app.finishEditing()
        await eventually { app.codeBrowser.file?.lines == ["1"] }
        #expect(app.codeBrowser.file?.lines == ["1"])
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
        disk.failure = .refused("write_failed:EIO", code: "write_failed")
        #expect(await !app.saveEditedFile())
        guard case let .failed(why)? = app.fileEditor.trouble else { Issue.record("no reason"); return }
        #expect(why.contains("EIO") && app.fileEditor.isUnsaved && app.fileEditor.text == "1")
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
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:z", refused: true, again: true) && disk.text == "z" && !app.fileEditor.showsDisk)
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
        // Nothing unsaved: said too, and nothing replaces the text until "Reload".
        disk.text = "by Claude"
        app.handle(.state(snapshot(2, turns: 1)))
        await eventually { app.fileEditor.trouble != nil }
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:by Claude", refused: false) && app.fileEditor.text == "old" && !app.fileEditor.isUnsaved)
        await app.reloadEditedFile()
        #expect(app.fileEditor.text == "by Claude" && app.fileEditor.trouble == nil)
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

    /// "Overwrite" takes only the version the user was told of: one more change closes the comparison and is said as one.
    @Test func aSecondChangeIsSaidAndClosesTheComparison() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("mine")
        disk.text = "1"
        await app.lookAtEditedFile()
        await app.showDiskVersion()
        #expect(app.fileEditor.showsDisk)
        await app.lookAtEditedFile()   // nothing new: it stays open
        #expect(app.fileEditor.showsDisk && app.fileEditor.trouble == .changedOnDisk(version: "v:1", refused: false))
        disk.text = "2"
        await app.lookAtEditedFile()
        let again = FileEditTrouble.changedOnDisk(version: "v:2", refused: false, again: true)
        #expect(!app.fileEditor.showsDisk && app.fileEditor.disk == nil && app.fileEditor.trouble == again)
        #expect(FileEditorText.line(again) != FileEditorText.line(.changedOnDisk(version: "v:2", refused: false)))
        await app.showDiskVersion()   // seen now
        #expect(app.fileEditor.disk?.text == "2" && app.fileEditor.trouble == .changedOnDisk(version: "v:2", refused: false))
        disk.text = "3"
        await app.overwriteEditedFile()
        #expect(disk.text == "3" && app.fileEditor.trouble == .changedOnDisk(version: "v:3", refused: true, again: true))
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

    /// A save behind a commit or a push: leaving shows it waiting, and the user can stay or go on without it.
    @Test func leavingDuringALongSaveCanAlwaysBeStoppedOrGoOn() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        app.confirmUnsavedEdit = { _ in .save }
        let notice = Notice()
        app.confirmSaveWait = { await notice.show($0) }
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.holds = true
        let stays = Task { await app.mayLeaveEditor() }
        await eventually { notice.isUp }
        #expect(notice.titles.first?.contains("a.ts") == true)
        notice.answer(.cancel)
        #expect(await !stays.value)
        #expect(app.fileEditor.isOpen && app.fileEditor.isSaving && app.fileEditor.text == "1")
        // Asked again while that save still runs: the same notice, no second save.
        let goes = Task { await app.mayLeaveEditor() }
        await eventually { notice.isUp }
        notice.answer(.discard)
        #expect(await goes.value)
        #expect(!app.fileEditor.isOpen && !app.fileEditor.isSaving && disk.saves.count == 1)
        // The next file's save does not queue behind the one left; that one's answer says nothing about it.
        let left = disk.gate
        disk.gate = nil
        disk.holds = false
        await edit(app, "src/b.ts")
        app.fileEditor.textChanged("b")
        #expect(await app.saveEditedFile())
        left?.resume()
        app.fileEditor.textChanged("b2")
        try? await Task.sleep(for: .milliseconds(50))
        #expect(app.fileEditor.isUnsaved && app.fileEditor.trouble == nil && app.fileEditor.file?.path == "src/b.ts")
        // Done while the notice shows: it goes away by itself.
        disk.text = "b"
        disk.holds = true
        let done = Task { await app.mayLeaveEditor() }
        await eventually { notice.isUp }
        disk.gate?.resume()
        #expect(await done.value)
        #expect(!app.fileEditor.isOpen && disk.text == "b2")
        await eventually { !notice.isUp }
        #expect(notice.titles.count == 3)
    }

    /// A workbench about to be removed, open here with unsaved text: what the user saves now must not be deleted right after.
    @Test func textSavedWhileAWorkbenchIsRemovedKeepsItsProject() async {
        let ways: [(UnsavedEditAnswer, Bool, RemovalClose)] = [(.save, true, .saved), (.discard, true, .closed), (.cancel, true, .stayed), (.save, false, .closed)]
        for (answer, unsaved, expected) in ways {
            let disk = Disk("0")
            let app = makeApp(disk)
            app.commandSink = { _ in }
            app.confirmUnsavedEdit = { _ in answer }
            await edit(app)
            if unsaved { app.fileEditor.textChanged("1") }
            #expect(await app.closeProjectBeforeRemoval() == expected)
            #expect(disk.text == (expected == .saved ? "1" : "0") && app.fileEditor.isOpen == (expected == .stayed))
        }
        // A save already on its way counts too.
        let disk = Disk("0")
        let app = makeApp(disk)
        app.commandSink = { _ in }
        app.confirmUnsavedEdit = { _ in .discard }
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.holds = true
        let save = Task { await app.saveEditedFile() }
        await eventually { disk.gate != nil }
        let closing = Task { await app.closeProjectBeforeRemoval() }
        try? await Task.sleep(for: .milliseconds(30))
        disk.gate?.resume()
        #expect(await save.value)
        #expect(await closing.value == .saved)
    }

    /// "Don't Wait": that save may still be written there — the folder stays this once, and asking again removes it.
    @Test func aSaveNotWaitedForKeepsTheWorkbenchOnce() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        app.commandSink = { _ in }
        app.confirmSaveWait = { _ in .discard }
        await edit(app)
        app.fileEditor.textChanged("1")
        disk.holds = true
        let save = Task { await app.saveEditedFile() }
        await eventually { disk.gate != nil }
        #expect(await app.closeProjectBeforeRemoval() == .saved)
        #expect(!app.fileEditor.isOpen)
        disk.gate?.resume()
        _ = await save.value
        #expect(disk.text == "1")
        #expect(await app.closeProjectBeforeRemoval() == .closed)
    }

    /// ⌘S waits behind a commit and the user undoes back to the saved text: nothing differs, but the undone text may still be written.
    @Test func leavingWhileASaveOfUndoneTextIsOnItsWayAsks() async {
        for answer in [UnsavedEditAnswer.save, .cancel] {
            let disk = Disk("0")
            let app = makeApp(disk)
            await edit(app)
            app.fileEditor.textChanged("1")
            disk.holds = true
            let save = Task { await app.saveEditedFile() }
            await eventually { disk.gate != nil }
            app.fileEditor.textChanged("0")
            #expect(app.unsavedEditQuestion != nil && !app.fileEditor.isUnsaved)
            disk.holds = false
            let quit = Task { await AppState.settleUnsavedEdits([app]) { _, _ in answer } }
            try? await Task.sleep(for: .milliseconds(30))
            disk.gate?.resume()
            #expect(await quit.value == (answer == .save))
            _ = await save.value
            // Saved: the text as the user left it. Stayed: "1" is on disk, and the editor says that its text is not.
            #expect(disk.text == (answer == .save ? "0" : "1"))
            #expect(app.fileEditor.isOpen == (answer == .cancel) && app.fileEditor.isUnsaved == (answer == .cancel))
        }
    }

    /// A file grown past what is opened for editing (20 000 lines), by the user's own save most of all, can still be saved: no banner.
    @Test func aFileThatGrewTooLongToOpenGoesOnBeingEdited() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("a very long text")
        #expect(await app.saveEditedFile())
        disk.blocked = .tooLarge
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == nil)
        // What was said before stays said.
        app.fileEditor.textChanged("longer")
        disk.blocked = nil
        disk.text = "theirs"
        await app.lookAtEditedFile()
        let told = app.fileEditor.trouble
        disk.blocked = .tooLarge
        await app.lookAtEditedFile()
        #expect(told != nil && app.fileEditor.trouble == told)
        // Any other reason is said.
        disk.blocked = .readOnly
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == .blocked(.readOnly))
    }

    /// …and after a save without an answer, what is on disk cannot be compared: said, and the next ⌘S is safe, as it goes with the
    /// version the text came from.
    @Test func aLostAnswerOfAFileTooLongToReadLetsTheUserSaveAgain() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("long")
        disk.loses = (true, .exited)
        await app.saveEditedFile()
        disk.loses = nil
        disk.blocked = .tooLarge
        await app.lookAtEditedFile()
        #expect(app.fileEditor.trouble == .failed(FileEditorText.notComparable) && app.fileEditor.isUnsaved)
        disk.blocked = nil
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:long", refused: true) && app.fileEditor.text == "long")
    }

    /// The version on disk is too large to open: that is only said, the banner stays with its Overwrite.
    @Test func aVersionOnDiskTooLargeToShowKeepsTheBanner() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        var notices: [String] = []
        app.fileEditNotice = { notices.append($0) }
        await edit(app)
        app.fileEditor.textChanged("mine")
        disk.text = "theirs"
        #expect(await !app.saveEditedFile())
        let told = app.fileEditor.trouble
        disk.blocked = .tooLarge
        await app.showDiskVersion()
        await app.reloadEditedFile()
        #expect(told == .changedOnDisk(version: "v:theirs", refused: true) && app.fileEditor.trouble == told)
        #expect(app.fileEditor.text == "mine" && app.fileEditor.disk == nil)
        #expect(notices == Array(repeating: FileEditorText.blocked(.tooLarge), count: 2))
    }

    /// "Don't Wait", then the engine refuses the save: no editor is left to say it, so a notice does. Not for a save that went through,
    /// nor for one without an answer, which may be on disk.
    @Test func aSaveRefusedAfterTheEditorWasLeftIsSaid() async {
        for (failure, said) in [(EngineClientError.saveRefused(FileSaveRefusal(code: "file_changed_on_disk", version: "v:x")), true), (.exited, false), (nil, false)]
            as [(EngineClientError?, Bool)] {
            let disk = Disk("0")
            let app = makeApp(disk)
            var notices: [String] = []
            app.fileEditNotice = { notices.append($0) }
            app.confirmSaveWait = { _ in .discard }
            await edit(app)
            app.fileEditor.textChanged("1")
            disk.holds = true
            let save = Task { await app.saveEditedFile() }
            await eventually { disk.gate != nil }
            #expect(await app.mayLeaveEditor())
            #expect(notices.isEmpty && !app.fileEditor.isOpen)
            disk.failure = failure
            disk.gate?.resume()
            _ = await save.value
            #expect(notices == (said ? [FileEditorText.notSaved("a.ts")] : []))
        }
    }

    /// Two windows at quit: every answer before the first save, and what is typed after an answer is asked about again.
    @Test func quittingNeverLosesTextTypedAfterItsWindowAnswered() async {
        let one = Disk("0"), two = Disk("0")
        let a = makeApp(one), b = makeApp(two)
        await edit(a)
        await edit(b)
        a.fileEditor.textChanged("a")
        b.fileEditor.textChanged("b")
        var asked: [String] = []
        let settled = await AppState.settleUnsavedEdits([a, b]) { store, _ in
            #expect(one.saves.isEmpty && two.saves.isEmpty)
            asked.append(store.fileEditor.text)
            if store === b { a.fileEditor.textChanged("a, and more") }
            return store === a ? .discard : .save
        }
        #expect(settled && asked == ["a", "b", "a, and more"] && two.text == "b" && one.text == "0")
        #expect(!a.fileEditor.isOpen && !b.fileEditor.isOpen)
        // A Cancel on the second: the first keeps its text, nothing is saved.
        await edit(a)
        await edit(b)
        a.fileEditor.textChanged("a2")
        b.fileEditor.textChanged("b2")
        #expect(await !AppState.settleUnsavedEdits([a, b]) { store, _ in store === a ? .discard : .cancel })
        #expect(a.fileEditor.text == "a2" && b.fileEditor.text == "b2" && two.text == "b")
        // A refused save keeps the app open too, the text with it.
        two.text = "theirs"
        #expect(await !AppState.settleUnsavedEdits([a, b]) { store, _ in store === a ? .discard : .save })
        #expect(a.fileEditor.text == "a2" && b.fileEditor.text == "b2" && two.text == "theirs")
    }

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
        #expect(question?.title.contains("a.ts") == true)
        #expect(app.fileEditor.trouble == .changedOnDisk(version: "v:theirs", refused: true) && app.fileEditor.text == "mine" && disk.text == "theirs")
    }

    /// "Reopen" after the engine stopped opens the folder the user had opened: a folder inside the repository, or a link to it. It is
    /// the edited file's project — no question, and the text is there when it is back.
    @Test func reopeningTheProjectsOwnFolderAsksNothing() async {
        for opened in ["/work/acme", "/work/acme/services/cart", "/links/acme"] {
            let disk = Disk("0")
            let app = makeApp(disk)
            var project = snapshot(2)
            project.project?.path = opened
            app.handle(.state(project))
            var asked = 0
            app.confirmUnsavedEdit = { _ in asked += 1; return .cancel }
            await edit(app)
            app.fileEditor.textChanged("mine")
            app.handle(.state(.empty))
            #expect(app.unsavedTextWithoutProject?.path == "src/a.ts", "\(opened)")   // the empty window offers to copy it
            #expect(await app.mayLeaveEditor(opening: URL(fileURLWithPath: opened)), "\(opened)")
            #expect(asked == 0 && app.fileEditor.text == "mine" && app.fileEditor.isUnsaved)
            app.handle(.state(project))
            #expect(app.unsavedTextWithoutProject == nil && app.fileEditor.text == "mine")
            #expect(await app.saveEditedFile())
            #expect(disk.text == "mine")
            app.fileEditor.textChanged("more")
            #expect(await !app.mayLeaveEditor(opening: URL(fileURLWithPath: "/work/other")))
            #expect(asked == 1)
        }
    }

    @Test func aStoppedEngineOrAnotherProjectNeverCostsTheText() async {
        let disk = Disk("0")
        let app = makeApp(disk)
        await edit(app)
        app.fileEditor.textChanged("mine")
        app.handle(.state(snapshot(2, root: nil)))   // the engine is gone
        #expect(app.fileEditor.text == "mine" && app.fileEditor.isUnsaved)
        #expect(await !app.saveEditedFile())
        #expect(app.fileEditor.trouble == .failed(FileEditorText.noEngine("/work/acme")))
        app.handle(.state(snapshot(3, root: "/work/other")))
        #expect(await !app.saveEditedFile())   // never into another project
        #expect(app.fileEditor.trouble == .failed(FileEditorText.otherProject("/work/acme")))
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

    @Test func aReloadReplacesOnlyWhatDiffersAndNeverHalfACharacter() {
        func change(_ old: String, _ new: String) -> String? {
            guard let d = FileEditText.difference(old as NSString, new as NSString) else { return nil }
            #expect((old as NSString).replacingCharacters(in: d.range, with: d.text) == new)
            return "\((old as NSString).substring(with: d.range))>\(d.text)"
        }
        #expect(change("same", "same") == nil)
        #expect(change("one two three", "one 2 three") == "two>2")
        #expect(change("aaa", "aaaa") == ">a")
        #expect(change("x\u{1F600}y", "x\u{1F601}y") == "\u{1F600}>\u{1F601}")   // the same first half
        #expect(change("x\u{1F600}y", "x\u{1FA00}y") == "\u{1F600}>\u{1FA00}")   // the same second half
        #expect(change("a\r\nb", "a\rb") == "\r\n>\r")
        #expect(change("a\nb", "a\r\nb") == "\n>\r\n")
    }

    /// §83.2: the engine writes the file's own endings back. Run through its own `keepLineEndings`: a text opened and saved as it was,
    /// or with one line changed, keeps every other byte, whatever endings the file has.
    @Test(.enabled(if: EngineLineEndings.isAvailable)) func noLineEndingChangesInTheEnginesHands() throws {
        struct Case { var old: String; var text: String; var expected: String }
        var cases: [Case] = []
        /// `old` as it is, and with `typed` put in at `offset` (UTF-16, never inside an ending or an emoji) of it.
        func add(_ old: String, typing offset: Int?) {
            cases.append(Case(old: old, text: FileEditText.editorText(old), expected: old))
            guard let offset else { return }
            let expected = NSMutableString(string: old)
            expected.insert("Z", at: offset)
            let text = NSMutableString(string: FileEditText.editorText(old))
            text.insert("Z", at: (FileEditText.editorText((old as NSString).substring(to: offset)) as NSString).length)
            cases.append(Case(old: old, text: text as String, expected: expected as String))
        }
        add("x\r\r\ny\r\r\nz\n", typing: 9)
        add("a\r\nb\nc\rd\r\n", typing: 3)
        add("a\rb\rc", typing: 4)
        add("a\r\r\n\r\r\nb\r", typing: 0)
        add("one\u{2028}two\r\nthree\u{2029}four\u{85}five\n", typing: 4)
        add("\r", typing: nil)
        add("", typing: nil)
        var random = SystemRandomNumberGenerator()
        for _ in 0..<1_500 {
            let pieces = ["a", "b", "가", "\u{1F600}", "\u{2028}", "\n", "\r", "\r\n", "\r\r\n"]
            let old = (0..<Int.random(in: 0...14, using: &random)).map { _ in pieces.randomElement(using: &random)! }.joined()
            // Beside a letter: at the start or after one, so never inside an ending.
            let units = Array(old.utf16)
            let places = (0...units.count).filter { $0 == 0 || units[$0 - 1] == 0x61 || units[$0 - 1] == 0x62 }
            add(old, typing: places.randomElement(using: &random))
        }
        #expect(cases.allSatisfy { !$0.text.utf16.contains(0x0D) })
        let written = try EngineLineEndings.keep(cases.map { [$0.old, $0.text] })
        #expect(written.count == cases.count)
        for (c, got) in zip(cases, written) where !(got as NSString).isEqual(to: c.expected) {
            Issue.record("\(c.old.debugDescription) with \(c.text.debugDescription) was written as \(got.debugDescription)")
            break
        }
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

/// The engine's `keepLineEndings` (engine/src/files/edit.ts), as it is in this repository: bundled with its own esbuild and run by node.
private enum EngineLineEndings {
    private static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()
    private static let esbuild = root.appendingPathComponent("node_modules/.bin/esbuild")
    /// `npm ci` ran (CI's Mac job does before `swift test`).
    static let isAvailable = FileManager.default.isExecutableFile(atPath: esbuild.path)

    static func keep(_ pairs: [[String]]) throws -> [String] {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("FileEditorTests.\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let input = dir.appendingPathComponent("in.json"), output = dir.appendingPathComponent("out.json")
        try JSONEncoder().encode(pairs).write(to: input)
        try run([esbuild.path, root.appendingPathComponent("engine/src/files/edit.ts").path, "--bundle", "--platform=node", "--format=esm",
                 "--log-level=error", "--outfile=\(dir.path)/edit.mjs"])
        try run(["node", "--input-type=module", "-e", """
            import { readFileSync, writeFileSync } from "node:fs";
            const { keepLineEndings } = await import(process.argv[1]);
            writeFileSync(process.argv[3], JSON.stringify(JSON.parse(readFileSync(process.argv[2], "utf8")).map(([old, text]) => keepLineEndings(old, text))));
            """, "\(dir.path)/edit.mjs", input.path, output.path])
        return try JSONDecoder().decode([String].self, from: Data(contentsOf: output))
    }

    private static func run(_ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = arguments
        try process.run()
        process.waitUntilExit()
        try #require(process.terminationStatus == 0, "\(arguments[0]) failed")
    }
}
