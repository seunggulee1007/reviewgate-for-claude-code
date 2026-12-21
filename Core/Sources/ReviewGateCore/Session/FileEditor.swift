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
    /// The folder the user opened it with (`ProjectInfo.path`): one inside `root`, or a link to it.
    public var projectPath: String
    /// Opened over the review's diff ("완료" shows this file's diff again); false: over the code browser's file.
    public var fromReview: Bool

    public var name: String { (path as NSString).lastPathComponent }
}

/// What stands between the user's text and the disk; the text itself is always kept.
public enum FileEditTrouble: Sendable, Equatable {
    /// The file on disk is `version` now, not the one the text came from. `refused`: a save was turned down for it (else seen
    /// before one). `again`: it changed once more since the user was told: "Overwrite" never takes a version not said.
    case changedOnDisk(version: String, refused: Bool, again: Bool = false)
    /// Deleted: a save does not bring it back.
    case gone
    /// It can no longer be changed here.
    case blocked(FileEditBlock)
    /// A save the engine never answered: the text may be on disk or not. Looked up once an engine is back (§83.7).
    case unanswered
    /// Anything else, in words: the save can be tried again.
    case failed(String)
}

/// Whether "Edit" can be offered for a file.
public enum FileEditability: Sendable, Equatable {
    /// As far as is known: opening it may still say why not.
    case editable
    /// The reason, in words.
    case blocked(String)

    public var reason: String? { if case let .blocked(why) = self { why } else { nil } }

    /// What the file's entry on disk says by itself, nothing of it read: a link, too large, no right to write.
    static func block(at url: URL) -> FileEditBlock? {
        guard let values = try? url.resourceValues(forKeys: [.isSymbolicLinkKey, .fileSizeKey]) else { return nil }
        if values.isSymbolicLink == true { return .symlink }
        if let size = values.fileSize, size > maxBytes { return .tooLarge }
        // A save replaces the file in its folder.
        return access(url.path, W_OK) == 0 && access(url.deletingLastPathComponent().path, W_OK) == 0 ? nil : .readOnly
    }

    /// The engine opens no larger file for editing (§83.1).
    private static let maxBytes = 2 * 1024 * 1024
}

/// How a window's project closed before its workbench is removed (`AppState.closeProjectBeforeRemoval`).
public enum RemovalClose: Sendable, Equatable {
    case closed
    /// Unsaved text, and the user stayed.
    case stayed
    /// The user's text was saved there, or a save they did not wait for may still be written: the project stays open, nothing may be
    /// removed without asking again.
    case saved
}

/// What the user answered to "…에 수정한 내용을 저장할까요?".
public enum UnsavedEditAnswer: Sendable, Equatable { case save, discard, cancel }

public struct UnsavedEditQuestion: Sendable, Equatable {
    public var title: String
    public var message: String

    init(title: String, message: String) {
        self.title = title
        self.message = message
    }

    public init(_ file: EditedFile) {
        title = String(localized: "Save your changes to \(file.name)?", bundle: .module)
        message = String(localized: "What you changed is lost if you don't save it.", bundle: .module)
    }

    /// A save that has to wait (a commit or a push is running), shown while something waits for it.
    public static func waiting(_ file: EditedFile) -> UnsavedEditQuestion {
        UnsavedEditQuestion(title: String(localized: "Saving \(file.name)…", bundle: .module),
                            message: String(localized: "It waits for what runs now, such as a commit or a push. If you don't wait, your changes may not be saved.", bundle: .module))
    }

    public static var dontWaitButton: String { String(localized: "Don't Wait", bundle: .module) }
    public static var saveButton: String { String(localized: "Save", bundle: .module) }
    public static var discardButton: String { String(localized: "Discard", bundle: .module) }
    public static var cancelButton: String { CloseGuardText.cancelButton }
}

public enum FileEditorText {
    /// Why a file cannot be changed here.
    public static func blocked(_ block: FileEditBlock) -> String {
        switch block {
        case .binary: String(localized: "A binary file can't be edited here", bundle: .module)
        case .tooLarge: String(localized: "The file is too large to edit here", bundle: .module)
        case .notUTF8: String(localized: "The file isn't UTF-8 text — saving it here would damage it", bundle: .module)
        case .symlink: String(localized: "This is a link to another file — open that file to edit it", bundle: .module)
        case .readOnly: String(localized: "The file is read-only on disk", bundle: .module)
        case .nestedRepository: String(localized: "The file belongs to another git repository inside this project", bundle: .module)
        case .other: String(localized: "This file can't be edited here", bundle: .module)
        }
    }

    public static var deleted: String { String(localized: "The file was deleted — there is nothing to edit", bundle: .module) }
    public static var oldEngine: String { String(localized: "This version of the engine can't save files yet", bundle: .module) }

    /// A save without an answer, of a file now too long to be read for editing.
    static var notComparable: String { String(localized: "the engine stopped during the save, and the file is too large to check — save again", bundle: .module) }

    /// A save the user did not wait for was refused.
    static func notSaved(_ name: String) -> String { String(localized: "Your changes to \(name) were not saved", bundle: .module) }

    static func otherProject(_ root: String) -> String {
        String(localized: "Another project is open in this window now — open \((root as NSString).lastPathComponent) again to save here", bundle: .module)
    }

    static func noEngine(_ root: String) -> String {
        String(localized: "The engine isn't running — open \((root as NSString).lastPathComponent) again to save here", bundle: .module)
    }

    /// What a save without an answer turned out to be, when the file is as it was before it.
    static var notWritten: String { String(localized: "the engine stopped before it wrote the file", bundle: .module) }

    /// The banner over the text.
    public static func line(_ trouble: FileEditTrouble) -> String {
        switch trouble {
        case .changedOnDisk(_, _, again: true):
            String(localized: "The file changed on disk again. Your text here is as you left it.", bundle: .module)
        case .changedOnDisk(_, refused: true, _):
            String(localized: "Not saved — the file changed on disk while you were editing.", bundle: .module)
        case .changedOnDisk: String(localized: "The file changed on disk. Your text here is as you left it.", bundle: .module)
        case .gone: String(localized: "The file is no longer on disk, so it can't be saved. Your text is still here.", bundle: .module)
        case .unanswered: String(localized: "The engine stopped during the save. Whether your text was saved is checked once it runs again.", bundle: .module)
        case let .blocked(block): String(localized: "\(blocked(block)). Your text is still here.", bundle: .module)
        case let .failed(why): String(localized: "Could not save: \(why)", bundle: .module)
        }
    }

    /// A refused save that says nothing more than its code.
    static func failure(_ error: Error) -> String {
        let client = error as? EngineClientError
        switch client?.refusalCode {
        case "invalid_text": return String(localized: "The text holds a character a file can't store (a NUL or half an emoji) — remove it and save again", bundle: .module)
        case "write_failed":
            let code = EngineMessages.detail(of: client?.errorDescription ?? "", code: "write_failed")
            return code == "ENOSPC" ? String(localized: "The disk is full", bundle: .module)
                : String(localized: "The file could not be written (\(code))", bundle: .module)
        default: return CodeBrowserText.message(error)
        }
    }
}

/// When ⌘E edits: never from under something else that takes the keys.
public enum FileEditKeys {
    public enum Focus: Sendable, Equatable { case editor, typing, other }

    /// `focus`: `typing` is a message box, a search field or a terminal. `sheet`: one is up. `composing`: a syllable is not done.
    public static func acts(focus: Focus, sheet: Bool, composing: Bool) -> Bool { !sheet && !composing && focus != .typing }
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
    /// The line to put the caret on (at `column`, 1-based UTF-16, when given: a problem's place), bumped even for the same one.
    public private(set) var caret: (line: Int, column: Int?, tick: Int) = (1, nil, 0)
    /// A file is being read for editing: a second "Edit" waits.
    public private(set) var isOpening = false
    /// What "Edit" can do, by path and content (`AppState.checkEditability`, and the engine's answer when one was opened).
    private var editabilities: [String: (key: String, value: FileEditability)] = [:]

    /// The editor's text as of its last change.
    @ObservationIgnored public private(set) var text = ""
    @ObservationIgnored private var savedText: NSString = ""
    @ObservationIgnored var version = ""
    /// What a save without an answer sent; it counts as unsaved until the disk was looked at, and nothing is sent before that.
    @ObservationIgnored private(set) var unanswered: (save: Int, sent: String)?
    @ObservationIgnored private var unansweredSaves = 0
    /// The view ends a composition (Korean input) so `text` has the last syllable too; called before the text is used.
    @ObservationIgnored public var commitComposition: (() -> Void)?
    @ObservationIgnored var saveTask: Task<Bool, Never>?
    @ObservationIgnored var savesAgain = false
    /// How many saves nobody waited for.
    @ObservationIgnored private(set) var leftSaves = 0
    @ObservationIgnored var isAsking = false
    @ObservationIgnored var lookTask: Task<Void, Never>?
    /// Runs once when the editor closes: the file view under it reads its file again.
    @ObservationIgnored var whenClosed: (() -> Void)?
    @ObservationIgnored private var opened = 0
    /// §85: the text was typed, read from disk, or the editor closed — the diagnostics follow (`AppState.editorTextChanged`).
    @ObservationIgnored var onText: ((EditedFile, EditorTextChange) -> Void)?
    /// Bumped by every way out: a file still being read for editing then no longer opens.
    @ObservationIgnored private(set) var openingSeq = 0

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
        let typed = text != new
        text = new
        if typed, let file { onText?(file, .edited) }
        let unsaved = unanswered != nil || !savedText.isEqual(to: new)
        if unsaved != isUnsaved { isUnsaved = unsaved }
    }

    func beginOpening() -> Int {
        openingSeq += 1
        isOpening = true
        return openingSeq
    }

    /// Whether `seq` is still the file to open.
    func endOpening(_ seq: Int) -> Bool {
        guard seq == openingSeq else { return false }
        isOpening = false
        return true
    }

    /// The user went somewhere else: a file still being read does not open over it.
    public func dropOpening() {
        openingSeq += 1
        if isOpening { isOpening = false }
    }

    func open(path: String, root: String, projectPath: String, text: String, version: String, line: Int, column: Int? = nil, fromReview: Bool) {
        close()
        opened += 1
        file = EditedFile(id: opened, path: path, root: root, projectPath: projectPath, fromReview: fromReview)
        take(text: text, version: version)
        reveal(line, column: column)
    }

    /// The text and version read from disk replace what the editor holds.
    func take(text new: String, version newVersion: String) {
        let shown = FileEditText.editorText(new)
        savedText = NSMutableString(string: shown)
        unanswered = nil
        text = shown
        version = newVersion
        isUnsaved = false
        trouble = nil
        dropDisk()
        textTick += 1
        if let file { onText?(file, .loaded) }
    }

    func reveal(_ line: Int, column: Int? = nil) {
        showsDisk = false
        caret = (max(1, line), column, caret.tick + 1)
    }

    /// `sent` is on disk as `version`; what was typed since is unsaved against it. `path`: git's spelling of the file, which the
    /// editor goes on with (§83.2).
    func saved(_ sent: String, path: String, version newVersion: String) {
        file?.path = path
        unanswered = nil
        savedText = NSMutableString(string: sent)
        version = newVersion
        trouble = nil
        dropDisk()
        savedTick += 1
        textChanged(text)
    }

    func savingChanged(_ saving: Bool) { isSaving = saving }

    func saveUnanswered(_ sent: String) {
        unansweredSaves += 1
        unanswered = (unansweredSaves, sent)
        setTrouble(.unanswered)
        textChanged(text)
    }

    /// The disk was looked at and does not hold what was sent.
    func unansweredWasNotSaved() {
        unanswered = nil
        setTrouble(nil)
        textChanged(text)
    }

    func setTrouble(_ new: FileEditTrouble?) {
        if trouble != new { trouble = new }
        if case let .changedOnDisk(version, _, _)? = new, disk?.version == version { return }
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
        guard let closing = file else { return }
        file = nil
        text = ""
        savedText = ""
        unanswered = nil
        version = ""
        isUnsaved = false
        trouble = nil
        dropDisk()
        commitComposition = nil
        lookTask?.cancel()
        lookTask = nil
        // A save nobody waits for any more ends on its own; the next file's does not queue behind it.
        saveTask = nil
        savesAgain = false
        if isSaving {
            isSaving = false
            leftSaves += 1
        }
        whenClosed?()
        whenClosed = nil
        onText?(closing, .closed)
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

    /// Whether the review's `file` can be edited, as far as is known without reading it (`checkEditability`).
    public func editability(of file: ChangedFile) -> FileEditability {
        if file.status == .deleted { return .blocked(FileEditorText.deleted) }
        if file.isBinary { return .blocked(FileEditorText.blocked(.binary)) }
        return fileEditor.editability(file.path, key: Self.editabilityKey(file)) ?? .editable
    }

    /// Whether the code browser's file can be edited: its own reply says so.
    public static func editability(of file: ProjectFileReply) -> FileEditability {
        guard let edit = file.edit else { return .blocked(FileEditorText.oldEngine) }
        return edit.blocked.map { .blocked(FileEditorText.blocked($0)) } ?? .editable
    }

    /// Looks at the file's entry on disk when its diff shows: the file itself is read only once "Edit" is pressed — what only its
    /// content tells (not UTF-8, too many lines) is said then, and beside the button from then on.
    public func checkEditability(of file: ChangedFile) {
        guard let root = projectInfo?.root, file.status != .deleted, !file.isBinary else { return }
        let key = Self.editabilityKey(file), known = fileEditor.editability(file.path, key: key)
        if let block = FileEditability.block(at: URL(fileURLWithPath: root).appendingPathComponent(file.path)) {
            let now = FileEditability.blocked(FileEditorText.blocked(block))
            if known != now { fileEditor.setEditability(now, file.path, key: key) }
        } else if let why = known?.reason, [FileEditBlock.readOnly, .symlink].map(FileEditorText.blocked).contains(why) {
            fileEditor.setEditability(.editable, file.path, key: key)   // no longer so, the content the same
        }
    }

    /// Looks again at the file on screen: the pointer comes to "Edit", or the user to the app — they may have made it writable.
    public func recheckEditability() {
        guard let shown = codeBrowser.file else {
            if let file = selectedFile { checkEditability(of: file) }
            return
        }
        guard shown.edit?.blocked == .readOnly, let root = projectInfo?.root,
              FileEditability.block(at: URL(fileURLWithPath: root).appendingPathComponent(shown.path)) == nil else { return }
        Task { await reloadProjectFile() }
    }

    private static func editabilityKey(_ file: ChangedFile) -> String { file.blob ?? "" }

    /// What the menu's "Edit File" opens: the code browser's file at its line, else the review's file on screen at the clicked
    /// line or its first change.
    public var editTarget: (path: String, line: Int, fromReview: Bool)? {
        if let shown = codeBrowser.selection {
            let clicked = codeNav.caret.flatMap { $0.view == .projectFile && $0.path == shown.path ? $0.line : nil }
            return (shown.path, clicked ?? shown.line ?? 1, false)
        }
        guard historySelection == nil, liveSelection == nil, let file = selectedFile else { return nil }
        if let anchor = side.selectionAnchor, anchor.path == file.path, anchor.side != .old, let line = anchor.line { return (file.path, line, true) }
        let lines = selectedDiff?.hunks.flatMap(\.lines) ?? []
        // A change that only takes lines away is at the line that follows it.
        let first = lines.firstIndex { $0.kind == .add || $0.kind == .del } ?? 0
        return (file.path, lines.dropFirst(first).lazy.compactMap(\.newNo).first ?? 1, true)
    }

    // MARK: Opening

    /// Opens `path` (repo-relative) for editing with the caret on `line` (at `column` when given); the file already being edited
    /// only moves the caret. What went wrong, in words, else nil.
    @discardableResult
    public func startEditing(path: String, line: Int?, column: Int? = nil, fromReview: Bool) async -> String? {
        guard let root = projectInfo?.root, !fileEditor.isOpening else { return nil }
        if let open = fileEditor.file, open.path == path, open.root == root {
            fileEditor.reveal(line ?? 1, column: column)
            return nil
        }
        guard await mayLeaveEditor(), projectInfo?.root == root else { return nil }
        let seq = fileEditor.beginOpening()
        do {
            let answer = try await reply(.projectFile(path: path, text: true))
            // Another file, chat or project was opened meanwhile: the user is there now.
            guard fileEditor.endOpening(seq), projectInfo?.root == root, case let .projectFile(r) = answer else { return nil }
            guard let text = r.edit?.text, let version = r.edit?.version else {
                let why = Self.editability(of: r)
                if let changed = changedFile(path: path) { fileEditor.setEditability(why, path, key: Self.editabilityKey(changed)) }
                return why.reason ?? FileEditorText.blocked(.other(""))
            }
            fileEditor.open(path: path, root: root, projectPath: projectInfo?.path ?? root, text: text, version: version, line: line ?? 1, column: column, fromReview: fromReview)
            return nil
        } catch {
            return fileEditor.endOpening(seq) ? CodeBrowserText.message(error) : nil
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
        let id = fileEditor.file?.id
        let task = Task { [weak self] () -> Bool in
            guard let self, fileEditor.file?.id == id else { return false }
            fileEditor.savingChanged(true)
            defer {
                if fileEditor.file?.id == id {
                    fileEditor.savingChanged(false)
                    fileEditor.saveTask = nil
                }
            }
            var went = await sendSave(overwrite: overwrite)
            while went, fileEditor.savesAgain, fileEditor.isUnsaved {
                fileEditor.savesAgain = false
                went = await sendSave(overwrite: nil)
            }
            guard fileEditor.file?.id == id else { return false }
            fileEditor.savesAgain = false
            return went && !fileEditor.isUnsaved
        }
        fileEditor.saveTask = task
        return await task.value
    }

    private func sendSave(overwrite: String?) async -> Bool {
        guard let file = fileEditor.file else { return false }
        guard projectInfo?.root == file.root else {
            if fileEditor.unanswered == nil {
                fileEditor.setTrouble(.failed(projectInfo == nil ? FileEditorText.noEngine(file.root) : FileEditorText.otherProject(file.root)))
            }
            return false
        }
        if fileEditor.unanswered != nil {   // never sent again without looking
            await lookForUnansweredSave(file)
            guard fileEditor.file?.id == file.id, fileEditor.unanswered == nil else { return false }
            if !fileEditor.isUnsaved { return true }
            switch fileEditor.trouble {
            case nil, .failed: break   // saved and typed since, or never written
            default: return false
            }
        }
        let sent = fileEditor.text
        do {
            let reply = try await reply(.saveFile(path: file.path, text: sent, version: fileEditor.version, overwrite: overwrite))
            guard case let .fileSaved(saved) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            guard fileEditor.file?.id == file.id else { return false }
            fileEditor.saved(sent, path: saved.path, version: saved.version)
            buildCheckAfterSave(saved.path)   // MARK: diagnostics (§85.5)
            // §83.5: the list and the diff follow by themselves; the running turn's change and the open project file are asked.
            if isRunning || isSnapshotting { Task { await refreshLiveChanges() } }
            if codeBrowser.selection?.path == file.path { Task { await reloadProjectFile() } }
            return true
        } catch {
            guard fileEditor.file?.id == file.id else {
                // Left without waiting. Without an answer it stays what the notice said: it may be saved or not.
                if !Self.isUnanswered(error) { fileEditNotice?(FileEditorText.notSaved(file.name)) }
                return false
            }
            if Self.isUnanswered(error) {
                fileEditor.saveUnanswered(sent)
                return false
            }
            let trouble = Self.trouble(of: error)
            if case let .changedOnDisk(now, _, _) = trouble { diskChanged(to: now, refused: true) } else { fileEditor.setTrouble(trouble) }
            return false
        }
    }

    /// The file on disk is `version` now: said, and said again when it is not the one the user was told of.
    private func diskChanged(to version: String, refused: Bool) {
        guard case let .changedOnDisk(told, wasRefused, again)? = fileEditor.trouble else {
            return fileEditor.setTrouble(.changedOnDisk(version: version, refused: refused))
        }
        fileEditor.setTrouble(.changedOnDisk(version: version, refused: refused || wasRefused, again: again || told != version))
    }

    /// §83.2: the connection ended, or an "engine disposed" without its code. With the code nothing was written.
    private static func isUnanswered(_ error: Error) -> Bool {
        switch error as? EngineClientError {
        case .exited, .stopped: true
        case let .refused(message, code, _, _): code == nil && message.hasPrefix("engine disposed")
        default: false
        }
    }

    /// Finds out what became of a save without an answer (§83.7): the file holds what was sent, is as before it, or neither.
    private func lookForUnansweredSave(_ file: EditedFile) async {
        guard let save = fileEditor.unanswered else { return }
        func current() -> Bool { fileEditor.file?.id == file.id && fileEditor.unanswered?.save == save.save }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path, text: true)), current() else { return }
            if let text = r.edit?.text, let version = r.edit?.version {
                if (FileEditText.editorText(text) as NSString).isEqual(to: FileEditText.editorText(save.sent)) {
                    return fileEditor.saved(save.sent, path: file.path, version: version)
                }
                fileEditor.unansweredWasNotSaved()
                if version == fileEditor.version { fileEditor.setTrouble(.failed(FileEditorText.notWritten)) } else { diskChanged(to: version, refused: false) }
            } else if let block = r.edit?.blocked {
                fileEditor.unansweredWasNotSaved()
                // Not known then; the next save goes with the version the text came from, so it writes over nothing.
                fileEditor.setTrouble(block == .tooLarge ? .failed(FileEditorText.notComparable) : .blocked(block))
            }
        } catch let error as EngineClientError where error.refusalCode == "file_not_found" {
            guard current() else { return }
            fileEditor.unansweredWasNotSaved()
            fileEditor.setTrouble(.gone)
        } catch {}   // no engine yet: looked at again with the next occasion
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
    /// after a reject, a rewind or a branch switch. A change is said at once; the text stays, also when nothing is unsaved —
    /// "Reload" takes the new one.
    public func lookAtEditedFile() async {
        guard let file = fileEditor.file, projectInfo?.root == file.root, !fileEditor.isSaving else { return }
        if fileEditor.unanswered != nil { return await lookForUnansweredSave(file) }
        let asked = fileEditor.version
        func current() -> Bool { fileEditor.file?.id == file.id && !fileEditor.isSaving && fileEditor.version == asked }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path)), current() else { return }
            // Too long to be opened now, as the user's own save can make it: it can still be saved.
            if let block = r.edit?.blocked { return block == .tooLarge ? () : fileEditor.setTrouble(.blocked(block)) }
            guard let now = r.edit?.version else { return }
            if now == asked {
                if case .failed? = fileEditor.trouble { return }   // why the save failed stays said
                fileEditor.setTrouble(nil)   // it is back as it was
            } else {
                diskChanged(to: now, refused: false)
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
        if fileEditor.unanswered != nil || key(state) != key(previous) { lookAtEditedFileSoon() }
    }

    /// "Reload": the text on disk in place of the user's.
    public func reloadEditedFile() async {
        guard let file = fileEditor.file, let r = await readEditedFile(file) else { return }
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
        guard fileEditor.file?.id == file.id, case let .changedOnDisk(_, refused, _)? = fileEditor.trouble else { return }
        // What "Overwrite" replaces is the version the user is looking at now.
        fileEditor.setTrouble(.changedOnDisk(version: r.version, refused: refused))
        fileEditor.show(disk: FileEditorStore.DiskVersion(version: r.version, text: disk, changedLines: changed))
    }

    /// "Overwrite": the user's text over the version the banner is about. One that changed once more is refused again.
    public func overwriteEditedFile() async {
        guard case let .changedOnDisk(version, _, _)? = fileEditor.trouble else { return }
        fileEditor.showsDisk = false
        await saveEditedFile(overwrite: version)
    }

    private func readEditedFile(_ file: EditedFile) async -> (text: String, version: String)? {
        guard projectInfo?.root == file.root else { return nil }
        do {
            guard case let .projectFile(r) = try await reply(.projectFile(path: file.path, text: true)),
                  fileEditor.file?.id == file.id, !fileEditor.isSaving else { return nil }
            if let block = r.edit?.blocked {
                // It can still be overwritten: the banner stays.
                if block == .tooLarge { fileEditNotice?(FileEditorText.blocked(block)) } else { fileEditor.setTrouble(.blocked(block)) }
            }
            guard let text = r.edit?.text, let version = r.edit?.version else { return nil }
            return (text, version)
        } catch {
            if fileEditor.file?.id == file.id { fileEditor.setTrouble(Self.trouble(of: error)) }
            return nil
        }
    }

    // MARK: Leaving

    /// The question to ask before the editor goes away; nil: nothing is unsaved, and no save is on its way — one that waits may still
    /// write text the user undid since.
    public var unsavedEditQuestion: UnsavedEditQuestion? {
        guard let file = fileEditor.file else { return nil }
        fileEditor.commitComposition?()
        guard fileEditor.isUnsaved || fileEditor.isSaving else { return nil }
        return UnsavedEditQuestion(file)
    }

    /// The file whose unsaved text has no pane to show it: the window has no project, because its engine stopped or an open failed.
    public var unsavedTextWithoutProject: EditedFile? {
        projectURL == nil && fileEditor.isUnsaved ? fileEditor.file : nil
    }

    /// Opening `url` in this window: no question for the project the edited file is in (an engine that has to start again).
    func mayLeaveEditor(opening url: URL) async -> Bool {
        func key(_ url: URL) -> String { AppSettings.projectKey(url.resolvingSymlinksInPath()) }
        if let file = fileEditor.file, [file.root, file.projectPath].contains(where: { key(URL(fileURLWithPath: $0)) == key(url) }) { return true }
        return await mayLeaveEditor()
    }

    /// Every way out of the editor goes through here: nothing unsaved, it closes; else the user is asked. False: the user
    /// stays — Cancel, or a save that did not go through (the editor says why).
    public func mayLeaveEditor() async -> Bool {
        fileEditor.dropOpening()
        guard !fileEditor.isAsking else { return false }   // one question at a time
        fileEditor.isAsking = true
        defer { fileEditor.isAsking = false }
        if fileEditor.isSaving, let saving = fileEditor.saveTask {   // its answer may settle it
            switch await inSight(saving) {
            case .cancel where !fileEditor.isSaving: break   // refused, or typed since: asked below
            case .cancel: return false
            case .discard, .save: fileEditor.close()
            }
        }
        guard let question = unsavedEditQuestion else {
            fileEditor.close()
            return true
        }
        return await settleUnsavedEdit(await confirmUnsavedEdit?(question) ?? .cancel)
    }

    /// Closes the project so that its workbench can be removed — not when that saved the user's text into it, or still may.
    public func closeProjectBeforeRemoval() async -> RemovalClose {
        let saves = (fileEditor.savedTick, fileEditor.leftSaves)
        guard await mayLeaveEditor() else { return .stayed }
        guard (fileEditor.savedTick, fileEditor.leftSaves) == saves else { return .saved }
        await closeProject()
        return .closed
    }

    /// The answer carried out: the editor is closed when it returns true.
    public func settleUnsavedEdit(_ answer: UnsavedEditAnswer) async -> Bool {
        switch answer {
        case .cancel: return false
        case .save: if await inSight(Task { await saveEditedFile() }) == .cancel { return false }
        case .discard: break
        }
        fileEditor.close()
        return true
    }

    /// `save` while something waits for it. The engine's commit and push hold a save back, so after a moment the user sees it
    /// waiting and can stay or go on without it. `.save`: saved, nothing typed since; `.discard`: don't wait; `.cancel`: stay.
    private func inSight(_ save: Task<Bool, Never>) async -> UnsavedEditAnswer {
        guard let file = fileEditor.file else { return .save }
        return await withCheckedContinuation { continuation in
            var open = true
            func finish(_ answer: UnsavedEditAnswer) {
                guard open else { return }
                open = false
                continuation.resume(returning: answer)
            }
            let waiting = Task {
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled, let answer = await confirmSaveWait?(.waiting(file)) else { return }
                finish(answer)
            }
            Task {
                let saved = await save.value
                waiting.cancel()
                finish(saved ? .save : .cancel)
            }
        }
    }

    /// Quitting: every window with unsaved text is asked before the first save; text typed after its window's answer is asked about
    /// again. False: a Cancel, or a save that did not go through — the app stays and nothing unsaved is lost.
    public static func settleUnsavedEdits(_ stores: [AppState], ask: (AppState, UnsavedEditQuestion) async -> UnsavedEditAnswer) async -> Bool {
        var answers: [(store: AppState, answer: UnsavedEditAnswer, text: NSString)] = []
        func open(_ store: AppState) -> Bool {
            store.unsavedEditQuestion != nil && !answers.contains { $0.store === store && $0.text.isEqual(to: store.fileEditor.text) }
        }
        while true {
            if let store = stores.first(where: open), let question = store.unsavedEditQuestion {
                let text = store.fileEditor.text as NSString
                let answer = await ask(store, question)
                guard answer != .cancel else { return false }
                answers.removeAll { $0.store === store }
                answers.append((store, answer, text))
            } else if let next = answers.firstIndex(where: { $0.answer == .save }) {
                guard await answers.remove(at: next).store.settleUnsavedEdit(.save) else { return false }
            } else {
                for settled in answers { settled.store.fileEditor.close() }   // dropped last, all at once
                return true
            }
        }
    }

    /// `go` once the editor may go away: at once when nothing is unsaved.
    func leavingEditor(_ go: @escaping @MainActor () -> Void) {
        fileEditor.dropOpening()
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
