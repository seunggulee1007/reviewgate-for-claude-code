import Foundation
import Observation

// MARK: file-edit — docs/PROTOCOL.md §83: small edits of a project file in the review pane. Everything the editor decides is
// here, testable without a window: what it opened and at which version, whether something is unsaved, what a save's answer
// means, that the file changed on disk meanwhile, and the question every way out of it asks first.

/// The file being edited.
public struct EditedFile: Sendable, Equatable, Identifiable {
    /// One per opening: an answer to an earlier one is dropped.
    public var id: Int
    /// Repo-relative.
    public var path: String
    /// The project it belongs to: a save never goes to another one that was opened meanwhile.
    public var root: String
    /// Opened over the review's diff ("완료" shows this file's diff again); false: over the code browser's file.
    public var fromReview: Bool

    public var name: String { (path as NSString).lastPathComponent }
}

/// What stands between the user's text and the disk; the text itself is always kept.
public enum FileEditTrouble: Sendable, Equatable {
    /// The file on disk is `version` now, not the one the text came from. `refused`: a save was turned down for it (else seen
    /// before one).
    case changedOnDisk(version: String, refused: Bool)
    /// Deleted: a save does not bring it back.
    case gone
    /// It can no longer be changed here.
    case blocked(FileEditBlock)
    /// Anything else, in words: the save can be tried again.
    case failed(String)
}

/// Whether "Edit" can be offered for a file.
public enum FileEditability: Sendable, Equatable {
    /// Not answered yet.
    case asking
    case editable
    /// The reason, in words.
    case blocked(String)

    public var reason: String? { if case let .blocked(why) = self { why } else { nil } }
}

/// What the user answered to "저장하지 않은 내용이 있어요".
public enum UnsavedEditAnswer: Sendable, Equatable { case save, discard, cancel }

public struct UnsavedEditQuestion: Sendable, Equatable {
    public var title: String
    public var message: String

    public init(_ file: EditedFile, changedOnDisk: Bool) {
        title = String(localized: "Save what you changed in \(file.name)?", bundle: .module)
        message = changedOnDisk
            ? String(localized: "The file also changed on disk. Save first asks which version to keep.", bundle: .module)
            : String(localized: "If you don't save, your changes are lost.", bundle: .module)
    }

    public static var saveButton: String { String(localized: "Save", bundle: .module) }
    public static var discardButton: String { String(localized: "Don't Save", bundle: .module) }
    public static var cancelButton: String { CloseGuardText.cancelButton }
}

public enum FileEditorText {
    /// Why a file cannot be changed here.
    public static func blocked(_ block: FileEditBlock) -> String {
        switch block {
        case .binary: String(localized: "A binary file can't be edited here", bundle: .module)
        case .tooLarge: String(localized: "The file is too large to edit here", bundle: .module)
        case .notUTF8: String(localized: "The file isn't UTF-8 text — saving it here could damage it", bundle: .module)
        case .symlink: String(localized: "This is a symbolic link — edit the file it points to", bundle: .module)
        case .readOnly: String(localized: "You have no permission to write this file", bundle: .module)
        case .nestedRepository: String(localized: "The file belongs to another repository inside this project", bundle: .module)
        case .other: String(localized: "This file can't be edited here", bundle: .module)
        }
    }

    public static var deleted: String { String(localized: "The file was deleted — there is nothing to edit", bundle: .module) }
    public static var otherProject: String { String(localized: "This file's project is not open any more, so it can't be saved", bundle: .module) }

    /// The banner over the text.
    public static func line(_ trouble: FileEditTrouble) -> String {
        switch trouble {
        case .changedOnDisk(_, refused: true):
            String(localized: "Not saved: the file changed on disk meanwhile. Your text is still here.", bundle: .module)
        case .changedOnDisk: String(localized: "The file changed on disk while you were editing.", bundle: .module)
        case .gone: String(localized: "The file was deleted. Your text is still here to copy.", bundle: .module)
        case let .blocked(block): String(localized: "Not saved: \(blocked(block)). Your text is still here.", bundle: .module)
        case let .failed(why): String(localized: "Not saved: \(why)", bundle: .module)
        }
    }

    /// A refused save that says nothing more than its code.
    static func failure(_ error: Error) -> String {
        let client = error as? EngineClientError
        switch client?.refusalCode {
        case "invalid_text": return String(localized: "the text has a character a file can't hold", bundle: .module)
        case "write_failed": return String(localized: "the file could not be written (\(EngineMessages.detail(of: client?.errorDescription ?? "", code: "write_failed")))", bundle: .module)
        default: return CodeBrowserText.message(error)
        }
    }
}

/// The window's file editor. The text lives in the view; the store hears of every change (`textChanged`) and bumps `textTick`
/// when the view has to take `text` from here.
@MainActor
@Observable
public final class FileEditorStore {
    /// nil: nothing is being edited.
    public private(set) var file: EditedFile?
    /// The text differs from what was read or saved last.
    public private(set) var isUnsaved = false
    public private(set) var isSaving = false
    /// Bumped by every save that went through: the header's short "저장했어요".
    public private(set) var savedTick = 0
    public private(set) var trouble: FileEditTrouble?
    /// The version on disk beside the user's, once asked for (`AppState.showDiskVersion`): its text, and the lines that differ.
    public private(set) var disk: DiskVersion?
    /// `disk` is what the pane shows, read-only, in place of the text.
    public var showsDisk = false
    /// The view takes `text` (opened, or read again from disk).
    public private(set) var textTick = 0
    /// The line to put the caret on, bumped even for the same one.
    public private(set) var caret: (line: Int, tick: Int) = (1, 0)
    /// A file is being read for editing: a second "Edit" waits.
    public private(set) var isOpening = false
    /// What "Edit" can do, by path (`AppState.askEditability`).
    private var editabilities: [String: (key: String, value: FileEditability)] = [:]

    /// The editor's text as of its last change.
    @ObservationIgnored public private(set) var text = ""
    @ObservationIgnored private var savedText: NSString = ""
    @ObservationIgnored var version = ""
    /// The view ends a composition (Korean input) so `text` has the last syllable too; called before the text is used.
    @ObservationIgnored public var commitComposition: (() -> Void)?
    @ObservationIgnored var saveTask: Task<Bool, Never>?
    @ObservationIgnored var savesAgain = false
    @ObservationIgnored var isAsking = false
    @ObservationIgnored var lookTask: Task<Void, Never>?
    @ObservationIgnored private var opened = 0

    public struct DiskVersion: Sendable, Equatable {
        public var version: String
        public var text: String
        /// 0-based.
        public var changedLines: IndexSet
    }

    public init() {}

    public var isOpen: Bool { file != nil }

    /// The view's text after a change. Literal comparison: text that only looks the same (another Unicode form) is a change.
    public func textChanged(_ new: String) {
        text = new
        let unsaved = !savedText.isEqual(to: new)
        if unsaved != isUnsaved { isUnsaved = unsaved }
    }

    func openingChanged(_ opening: Bool) { isOpening = opening }

    func open(path: String, root: String, text: String, version: String, line: Int, fromReview: Bool) {
        close()
        opened += 1
        file = EditedFile(id: opened, path: path, root: root, fromReview: fromReview)
        take(text: text, version: version)
        reveal(line)
    }

    /// The text and version read from disk replace what the editor holds.
    func take(text new: String, version newVersion: String) {
        let shown = FileEditText.editorText(new)
        savedText = NSMutableString(string: shown)
        text = shown
        version = newVersion
        isUnsaved = false
        trouble = nil
        dropDisk()
        textTick += 1
    }

    func reveal(_ line: Int) {
        showsDisk = false
        caret = (max(1, line), caret.tick + 1)
    }

    /// `sent` is on disk as `version`; what was typed since is unsaved against it.
    func saved(_ sent: String, version newVersion: String) {
        savedText = NSMutableString(string: sent)
        version = newVersion
        trouble = nil
        dropDisk()
        savedTick += 1
        textChanged(text)
    }

    func savingChanged(_ saving: Bool) { isSaving = saving }

    func setTrouble(_ new: FileEditTrouble?) {
        if trouble != new { trouble = new }
        if case let .changedOnDisk(version, _)? = new, disk?.version == version { return }
        dropDisk()
    }

    func show(disk new: DiskVersion) {
        disk = new
        showsDisk = true
    }

    private func dropDisk() {
        disk = nil
        showsDisk = false
    }

    func close() {
        guard file != nil else { return }
        file = nil
        text = ""
        savedText = ""
        version = ""
        isUnsaved = false
        trouble = nil
        dropDisk()
        commitComposition = nil
        lookTask?.cancel()
        lookTask = nil
    }

    func editability(_ path: String, key: String) -> FileEditability? {
        guard let known = editabilities[path], known.key == key else { return nil }
        return known.value
    }

    func setEditability(_ value: FileEditability, _ path: String, key: String) { editabilities[path] = (key, value) }

    func forgetEditabilities() { editabilities = [:] }
}

// MARK: - What the app does with it

extension AppState {
    // MARK: Can it be edited

    /// Whether the review's `file` can be edited, as known now; `askEditability` finds out.
    public func editability(of file: ChangedFile) -> FileEditability {
        if file.status == .deleted { return .blocked(FileEditorText.deleted) }
        if file.isBinary { return .blocked(FileEditorText.blocked(.binary)) }
        return fileEditor.editability(file.path, key: Self.editabilityKey(file)) ?? .asking
    }

    /// Whether the code browser's file can be edited: its own reply says so.
    public static func editability(of file: ProjectFileReply) -> FileEditability {
        guard let edit = file.edit else { return .blocked(SessionToolsSupport.updateReason) }
        return edit.blocked.map { .blocked(FileEditorText.blocked($0)) } ?? .editable
    }

    /// Asks the engine once per content of the file.
    public func askEditability(of file: ChangedFile) async {
        let key = Self.editabilityKey(file)
        guard projectInfo != nil, file.status != .deleted, !file.isBinary, fileEditor.editability(file.path, key: key) == nil else { return }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path)) else { return }
            fileEditor.setEditability(Self.editability(of: r), file.path, key: key)
        } catch let error as EngineClientError where error.refusalCode != nil {
            fileEditor.setEditability(.blocked(CodeBrowserText.message(error)), file.path, key: key)
        } catch {}   // the engine is gone: asked again when the file is shown next
    }

    private static func editabilityKey(_ file: ChangedFile) -> String { file.blob ?? "" }

    // MARK: Opening

    /// Opens `path` (repo-relative) for editing with the caret on `line`; the file already being edited only moves the caret.
    /// What went wrong, in words, else nil.
    @discardableResult
    public func startEditing(path: String, line: Int?, fromReview: Bool) async -> String? {
        guard let root = projectInfo?.root, !fileEditor.isOpening else { return nil }
        if let open = fileEditor.file, open.path == path, open.root == root {
            fileEditor.reveal(line ?? 1)
            return nil
        }
        guard await mayLeaveEditor() else { return nil }
        fileEditor.openingChanged(true)
        defer { fileEditor.openingChanged(false) }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: path, text: true)) else { return nil }
            guard projectInfo?.root == root else { return nil }
            guard let text = r.edit?.text, let version = r.edit?.version else {
                return Self.editability(of: r).reason ?? FileEditorText.blocked(.other(""))
            }
            fileEditor.open(path: path, root: root, text: text, version: version, line: line ?? 1, fromReview: fromReview)
            return nil
        } catch {
            return CodeBrowserText.message(error)
        }
    }

    // MARK: Saving

    /// ⌘S. One save at a time: asked again meanwhile, what was typed since goes right after. True once nothing is unsaved.
    /// `overwrite`: the version on disk the user chose to replace (`trouble`'s).
    @discardableResult
    public func saveEditedFile(overwrite: String? = nil) async -> Bool {
        guard fileEditor.isOpen else { return true }
        fileEditor.commitComposition?()
        if let running = fileEditor.saveTask {
            fileEditor.savesAgain = true
            return await running.value
        }
        guard fileEditor.isUnsaved || overwrite != nil else { return true }
        let task = Task { [weak self] () -> Bool in
            guard let self else { return false }
            fileEditor.savingChanged(true)
            defer {
                fileEditor.savingChanged(false)
                fileEditor.saveTask = nil
            }
            var went = await sendSave(overwrite: overwrite)
            while went, fileEditor.savesAgain, fileEditor.isUnsaved {
                fileEditor.savesAgain = false
                went = await sendSave(overwrite: nil)
            }
            fileEditor.savesAgain = false
            return went && !fileEditor.isUnsaved
        }
        fileEditor.saveTask = task
        return await task.value
    }

    private func sendSave(overwrite: String?) async -> Bool {
        guard let file = fileEditor.file else { return false }
        guard projectInfo?.root == file.root else {
            fileEditor.setTrouble(.failed(FileEditorText.otherProject))
            return false
        }
        let sent = fileEditor.text
        do {
            let reply = try await reply(.saveFile(path: file.path, text: sent, version: fileEditor.version, overwrite: overwrite))
            guard case let .fileSaved(saved) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            guard fileEditor.file?.id == file.id else { return false }
            fileEditor.saved(sent, version: saved.version)
            // §83.5: the list and the diff follow by themselves; the running turn's change and the open project file are asked.
            if isRunning || isSnapshotting { Task { await refreshLiveChanges() } }
            if codeBrowser.selection?.path == file.path { Task { await reloadProjectFile() } }
            return true
        } catch {
            guard fileEditor.file?.id == file.id else { return false }
            fileEditor.setTrouble(Self.trouble(of: error))
            return false
        }
    }

    private static func trouble(of error: Error) -> FileEditTrouble {
        if case let .saveRefused(refusal)? = error as? EngineClientError {
            if let version = refusal.version { return .changedOnDisk(version: version, refused: true) }
            if refusal.code == "file_not_editable" { return .blocked(refusal.reason ?? .other("")) }
        }
        if (error as? EngineClientError)?.refusalCode == "file_not_found" { return .gone }
        return .failed(FileEditorText.failure(error))
    }

    // MARK: The file on disk

    /// Looks whether the edited file is still the one that was read (§83.7): at a turn's end, when the window gets the focus,
    /// after a reject, a rewind or a branch switch. Changed and nothing unsaved: the new text. Changed under unsaved text:
    /// said at once, the text stays.
    public func lookAtEditedFile() async {
        guard let file = fileEditor.file, projectInfo?.root == file.root, !fileEditor.isSaving else { return }
        let asked = fileEditor.version
        func current() -> Bool { fileEditor.file?.id == file.id && !fileEditor.isSaving && fileEditor.version == asked }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path)), current() else { return }
            if let block = r.edit?.blocked { return fileEditor.setTrouble(.blocked(block)) }
            guard let now = r.edit?.version else { return }
            if now == asked {
                if case .failed? = fileEditor.trouble { return }   // why the save failed stays said
                fileEditor.setTrouble(nil)   // it is back as it was
            } else if fileEditor.isUnsaved {
                if case .changedOnDisk(now, _)? = fileEditor.trouble { return }
                fileEditor.setTrouble(.changedOnDisk(version: now, refused: false))
            } else {
                await reloadEditedFile(unlessTyped: true)
            }
        } catch let error as EngineClientError where error.refusalCode == "file_not_found" {
            if current() { fileEditor.setTrouble(.gone) }
        } catch {}   // looked at again with the next occasion; a save says what is wrong
    }

    /// `lookAtEditedFile` in a moment: several changes of a running turn are one look.
    func lookAtEditedFileSoon() {
        guard fileEditor.isOpen, fileEditor.lookTask == nil else { return }
        fileEditor.lookTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self else { return }
            fileEditor.lookTask = nil
            await lookAtEditedFile()
        }
    }

    /// A snapshot that may mean another content of the edited file: the turn, the review's tree, the branch.
    func fileEditorSnapshotApplied(previous: ReviewState) {
        guard let file = fileEditor.file else { return }
        if let root = projectInfo?.root, root != file.root, !fileEditor.isUnsaved { return fileEditor.close() }
        func key(_ s: ReviewState) -> [String?] {
            [String(s.hud.turnCount), String(s.hud.turnFiles), "\(s.gate.phase)", s.gate.reviewTree, s.project?.branch,
             s.changedFiles.first { $0.path == file.path }?.blob]
        }
        if key(state) != key(previous) { lookAtEditedFileSoon() }
    }

    /// "Reload": the text on disk in place of the user's. `unlessTyped`: not over something typed while it was read.
    public func reloadEditedFile(unlessTyped: Bool = false) async {
        guard let file = fileEditor.file, let r = await readEditedFile(file), !(unlessTyped && fileEditor.isUnsaved) else { return }
        fileEditor.take(text: r.text, version: r.version)
    }

    /// "Compare": the version on disk, read-only, with the lines that differ from the user's marked.
    public func showDiskVersion() async {
        guard let file = fileEditor.file else { return }
        if fileEditor.disk != nil { return fileEditor.showsDisk = true }
        guard let r = await readEditedFile(file) else { return }
        let disk = FileEditText.editorText(r.text), mine = fileEditor.text
        if (mine as NSString).isEqual(to: disk) { return fileEditor.take(text: disk, version: r.version) }   // the same after all
        let changed = await Task.detached(priority: .userInitiated) { FileEditText.changedLines(disk: disk, mine: mine) }.value
        guard fileEditor.file?.id == file.id, case let .changedOnDisk(_, refused)? = fileEditor.trouble else { return }
        // What "Overwrite" replaces is the version the user is looking at now.
        fileEditor.setTrouble(.changedOnDisk(version: r.version, refused: refused))
        fileEditor.show(disk: FileEditorStore.DiskVersion(version: r.version, text: disk, changedLines: changed))
    }

    /// "Overwrite": the user's text over the version the banner is about. One that changed once more is refused again.
    public func overwriteEditedFile() async {
        guard case let .changedOnDisk(version, _)? = fileEditor.trouble else { return }
        fileEditor.showsDisk = false
        await saveEditedFile(overwrite: version)
    }

    private func readEditedFile(_ file: EditedFile) async -> (text: String, version: String)? {
        guard projectInfo?.root == file.root else { return nil }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path, text: true)),
                  fileEditor.file?.id == file.id, !fileEditor.isSaving else { return nil }
            if let block = r.edit?.blocked { fileEditor.setTrouble(.blocked(block)) }
            guard let text = r.edit?.text, let version = r.edit?.version else { return nil }
            return (text, version)
        } catch {
            if fileEditor.file?.id == file.id { fileEditor.setTrouble(Self.trouble(of: error)) }
            return nil
        }
    }

    // MARK: Leaving

    /// The question to ask before the editor goes away; nil: nothing is unsaved.
    public var unsavedEditQuestion: UnsavedEditQuestion? {
        guard let file = fileEditor.file else { return nil }
        fileEditor.commitComposition?()
        guard fileEditor.isUnsaved else { return nil }
        if case .changedOnDisk? = fileEditor.trouble { return UnsavedEditQuestion(file, changedOnDisk: true) }
        return UnsavedEditQuestion(file, changedOnDisk: false)
    }

    /// Opening `url` in this window: no question for the project the edited file is in (an engine that has to start again).
    func mayLeaveEditor(opening url: URL) async -> Bool {
        if let file = fileEditor.file, AppSettings.projectKey(URL(fileURLWithPath: file.root)) == AppSettings.projectKey(url) { return true }
        return await mayLeaveEditor()
    }

    /// Every way out of the editor goes through here: nothing unsaved, it closes; else the user is asked. False: the user
    /// stays — Cancel, or a save that did not go through (the editor says why).
    public func mayLeaveEditor() async -> Bool {
        guard !fileEditor.isAsking else { return false }   // one question at a time
        if fileEditor.isSaving { _ = await fileEditor.saveTask?.value }   // its answer may settle it
        guard let question = unsavedEditQuestion else {
            fileEditor.close()
            return true
        }
        fileEditor.isAsking = true
        defer { fileEditor.isAsking = false }
        return await settleUnsavedEdit(await confirmUnsavedEdit?(question) ?? .cancel)
    }

    /// The answer carried out: the editor is closed when it returns true.
    public func settleUnsavedEdit(_ answer: UnsavedEditAnswer) async -> Bool {
        switch answer {
        case .cancel: return false
        case .save: guard await saveEditedFile() else { return false }
        case .discard: break
        }
        fileEditor.close()
        return true
    }

    /// `go` once the editor may go away: at once when nothing is unsaved.
    func leavingEditor(_ go: @escaping @MainActor () -> Void) {
        if !fileEditor.isSaving, !fileEditor.isAsking, unsavedEditQuestion == nil {
            fileEditor.close()
            return go()
        }
        Task { if await mayLeaveEditor() { go() } }
    }

    /// "완료": back to the diff or the file it was opened from.
    public func finishEditing() async {
        guard let file = fileEditor.file, await mayLeaveEditor() else { return }
        if file.fromReview, selectedPath != file.path, let changed = changedFile(path: file.path) { selectFile(changed) }
    }
}
