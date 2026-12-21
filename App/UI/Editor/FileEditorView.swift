import SwiftUI
import AppKit
import ReviewGateCore

// MARK: file-edit — docs/PROTOCOL.md §83: a project file opened for a small edit, in the review pane over the diff or the file
// it was opened from (which keeps its place under it). Core's `FileEditorStore` decides; this shows it: the file and whether
// it is saved, Save and Done, what stands between the text and the disk, and the version on disk beside the user's.

struct FileEditorView: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(DiffCodeMetrics.wrapLinesKey) private var wrapLines = true
    let file: EditedFile
    @State private var width: CGFloat = 0
    @State private var showsSaved = false
    /// Under this the header keeps its dots and icons without their words.
    private static let wordsFrom: CGFloat = 430
    private var narrow: Bool { width > 0 && width < Self.wordsFrom }

    var body: some View {
        let editor = store.fileEditor
        let marks = store.diagnostics.marks(for: file.path)   // MARK: diagnostics (§85.2)
        VStack(spacing: 0) {
            header(editor)
            Divider()
            if DiagnosticsFiles.isBuilt(file.path) { BuildCheckBar(narrow: narrow) }   // §85.5
            if let trouble = editor.trouble {
                FileEditTroubleBanner(trouble: trouble)
                Divider()
            } else if store.isRunning {
                // §83.7: editing goes on while Claude works; a save that crossed its change is refused, never lost.
                Text("Claude may change this file too — you are told before a save writes over it")
                    .font(.caption).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .accessibilityIdentifier("File editor Claude working")
                Divider()
            }
            ZStack {
                FileEditorTextPane(file: file, wrap: wrapLines, dark: colorScheme == .dark, textTick: editor.textTick, caretTick: editor.caret.tick,
                                   marks: marks)
                    .opacity(editor.showsDisk ? 0 : 1)
                    .allowsHitTesting(!editor.showsDisk)
                    .accessibilityHidden(editor.showsDisk)
                if editor.showsDisk, let disk = editor.disk {
                    DiskVersionText(path: file.path, disk: disk, wrap: wrapLines, dark: colorScheme == .dark)
                        .id(disk.version)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color(nsColor: .textBackgroundColor))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("File editor")
        .task(id: editor.savedTick) {
            guard editor.savedTick > 0 else { return }
            showsSaved = true
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { showsSaved = false }
        }
        .onChange(of: file.id) { _, _ in showsSaved = false }
        .sheet(item: Binding(get: { store.diagnostics.consent.map(BuildConsentAsk.init) },
                             set: { if $0 == nil { store.diagnostics.consent = nil } })) { ask in
            BuildCheckConsentSheet(command: ask.command)
        }
    }

    private func header(_ editor: FileEditorStore) -> some View {
        let folder = (file.path as NSString).deletingLastPathComponent
        return HStack(spacing: 8) {
            Image(systemName: "square.and.pencil").foregroundStyle(.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: file.name).font(.callout.weight(.medium)).lineLimit(1).truncationMode(.middle)
                if !folder.isEmpty {
                    Text(verbatim: folder).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                }
            }
            .help(file.path)
            .frame(maxWidth: .infinity, alignment: .leading)
            DiagnosticsSummary(path: file.path, narrow: narrow)   // MARK: diagnostics (§85.2)
            status(editor)
            Button("Save") { Task { await store.saveEditedFile() } }
                .fixedSize()
                .disabled(!editor.isUnsaved || editor.isSaving)
                .help(editor.isUnsaved ? "Save (⌘S)" : "Nothing to save")
                .accessibilityIdentifier("Save file")
            moreMenu
            Button("Done") { Task { await store.finishEditing() } }
                .buttonStyle(.borderedProminent)
                .environment(\.controlActiveState, .key)   // as the diff's Accept
                .fixedSize()
                .help(file.fromReview ? "Back to the diff (⌘E)" : "Back to the file (⌘E)")
                .accessibilityIdentifier("Done editing")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    @ViewBuilder
    private func status(_ editor: FileEditorStore) -> some View {
        if editor.isSaving {
            ProgressView().controlSize(.small)
                .help("Saving…")
                .accessibilityLabel("Saving…")
        } else if editor.isUnsaved {
            HStack(spacing: 4) {
                Circle().fill(.orange).frame(width: 7, height: 7)
                if !narrow { Text("Not saved").font(.caption).foregroundStyle(.secondary) }
            }
            .fixedSize()
            .help("The file you are editing is not saved yet")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Not saved")
            .accessibilityIdentifier("Not saved mark")
        } else if showsSaved {
            Label("Saved", systemImage: "checkmark")
                .font(.caption).foregroundStyle(.green)
                .labelStyle(IconOnlyIf(on: narrow))
                .fixedSize()
                .accessibilityIdentifier("Saved mark")
        }
    }

    private var moreMenu: some View {
        Menu {
            Button("Find in file", systemImage: "magnifyingglass") { FileEditing.find(.showFindInterface, store: store) }
            Toggle("Wrap lines", systemImage: "arrow.turn.down.left", isOn: $wrapLines)
            Button("Copy path", systemImage: "doc.on.doc") { Clipboard.copy(file.path, toast: String(localized: "Path copied")) }
            Divider()
            FileEditorMenu(path: file.path, line: { FileEditing.controller(for: store)?.caretLine ?? 1 })
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("More: Find in file (⌘F), Wrap lines, Copy path, Open in Editor")
        .accessibilityLabel("More editor options")
        .accessibilityIdentifier("File editor more")
    }
}

/// "Open in Editor" for a path: the remembered editor first, then the other installed ones.
private struct FileEditorMenu: View {
    @Environment(AppState.self) private var store
    let path: String
    let line: () -> Int

    var body: some View {
        let preferred = ExternalEditor.preferred(for: store)
        Menu("Open in Editor", systemImage: "arrow.up.forward.app") {
            ForEach([preferred] + ExternalEditor.installed.filter { $0 != preferred }) { editor in
                Button(editor.title, systemImage: editor.systemImage) {
                    guard let root = store.projectInfo?.root else { return }
                    editor.open((root as NSString).appendingPathComponent(path), line: line())
                }
            }
        }
    }
}

/// What stands between the text and the disk, in words, with the ways on: never one of them by itself.
private struct FileEditTroubleBanner: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let trouble: FileEditTrouble

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                Text(verbatim: FileEditorText.line(trouble))
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("File editor trouble")
            }
            FlowLayout(spacing: 6) { actions }
                .controlSize(.small)
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.wash(colorScheme, light: 0.12, dark: 0.20))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("File editor banner")
    }

    @ViewBuilder
    private var actions: some View {
        switch trouble {
        case .changedOnDisk:
            if store.fileEditor.showsDisk {
                Button("Back to editing", systemImage: "arrow.uturn.left") { store.fileEditor.showsDisk = false }
                    .accessibilityIdentifier("Show my text")
            } else {
                Button("See the version on disk", systemImage: "eye") { Task { await store.showDiskVersion() } }
                    .help("The file as it is on disk now — lines that differ from yours are marked")
                    .accessibilityIdentifier("Show disk version")
            }
            Button(store.fileEditor.isUnsaved ? "Drop mine and reload" : "Reload", systemImage: "arrow.clockwise") { Task { await store.reloadEditedFile() } }
                .help("⌘Z brings your text back")
                .accessibilityIdentifier("Reload from disk")
            if store.fileEditor.isUnsaved {
                Button("Overwrite", systemImage: "square.and.arrow.down") { Task { await store.overwriteEditedFile() } }
                    .help("Your text replaces what is on disk now")
                    .accessibilityIdentifier("Overwrite disk version")
            }
        case .failed:
            Button("Try again", systemImage: "arrow.clockwise") { Task { await store.saveEditedFile() } }
                .accessibilityIdentifier("Save again")
            CopyEditorTextButton()
        case .gone, .blocked, .unanswered:
            CopyEditorTextButton()
        }
    }

}

/// Unsaved text in a window without a project (its engine stopped, or an open failed): the editor has no pane there, the text is kept.
struct UnsavedTextBanner: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let file: EditedFile

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "square.and.pencil").foregroundStyle(.orange)
            Text("\(file.name) is not saved. Open \((file.projectPath as NSString).lastPathComponent) again to go on editing, or copy the text.")
                .font(.callout)
                .lineLimit(3)   // without it the window's least height is this text's, one letter per line
                .fixedSize(horizontal: false, vertical: true)
                .help(file.path)
                .accessibilityIdentifier("Unsaved text without project")
            Spacer(minLength: 4)
            CopyEditorTextButton()
                .controlSize(.small)
                .fixedSize()
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color.orange.wash(colorScheme, light: 0.12, dark: 0.20))
    }
}

private struct CopyEditorTextButton: View {
    @Environment(AppState.self) private var store

    var body: some View {
        Button("Copy text", systemImage: "doc.on.doc") {
            store.fileEditor.commitComposition?()
            Clipboard.copy(store.fileEditor.text, toast: String(localized: "Copied"))
        }
        .help("Copy the whole text as it is here")
        .accessibilityIdentifier("Copy editor text")
    }
}

// MARK: - The text views

/// The window's editor for `file` (`WindowModel.codeEditor`), in whatever pane shows it now.
private struct FileEditorTextPane: NSViewRepresentable {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    let file: EditedFile
    let wrap: Bool
    let dark: Bool
    let textTick: Int
    let caretTick: Int
    /// §85.2: the file's problems.
    let marks: DiagnosticMarks

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ host: NSView, context: Context) {
        let editor = store.fileEditor
        guard editor.file?.id == file.id else { return }
        let controller: CodeEditorController
        if let kept = model.codeEditor, kept.fileId == file.id {
            controller = kept.controller
        } else {
            controller = CodeEditorController(path: file.path, editable: true)
            model.codeEditor = (file.id, controller)
            controller.onChange = { [weak editor] text in
                guard let editor, editor.file?.id == file.id else { return }
                editor.textChanged(text)
            }
        }
        editor.commitComposition = { [weak controller] in controller?.endComposition() }
        if controller.scroll.superview !== host {
            controller.scroll.frame = host.bounds
            controller.scroll.autoresizingMask = [.width, .height]
            host.addSubview(controller.scroll)
        }
        controller.wrap(wrap)
        controller.colours(dark: dark)
        if controller.textTick != textTick {
            if controller.textTick == nil { controller.load(editor.text) } else { controller.replace(with: editor.text) }
            controller.textTick = textTick
        }
        controller.setMarks(marks.diagnostics, dimmed: marks.dimmed)
        if controller.caretTick != caretTick {
            controller.caretTick = caretTick
            controller.reveal(editor.caret.line, column: editor.caret.column, focus: true)
        }
    }
}

/// The version on disk, read-only, the lines that differ from the user's tinted; it opens at the first of them.
private struct DiskVersionText: NSViewRepresentable {
    let path: String
    let disk: FileEditorStore.DiskVersion
    let wrap: Bool
    let dark: Bool

    func makeCoordinator() -> CodeEditorController { CodeEditorController(path: path, editable: false) }

    func makeNSView(context: Context) -> NSView {
        let controller = context.coordinator
        controller.wrap(wrap)
        controller.load(disk.text)
        controller.view.markedLines = IndexSet(disk.changedLines.map { $0 + 1 })
        controller.reveal((disk.changedLines.first ?? 0) + 1, focus: false)
        return controller.scroll
    }

    func updateNSView(_ view: NSView, context: Context) {
        context.coordinator.wrap(wrap)
        context.coordinator.colours(dark: dark)
    }
}

// MARK: - Ways in

@MainActor
enum FileEditing {
    /// Opens the editor; what is in the way is said in a toast.
    static func start(_ path: String, line: Int, column: Int? = nil, fromReview: Bool, store: AppState) {
        Task {
            if let why = await store.startEditing(path: path, line: line, column: column, fromReview: fromReview) { Toast.show(why) }
        }
    }

    /// File › Edit File. Its key (⌘E) does nothing while the keys belong elsewhere (`FileEditKeys`); a click on the item always acts.
    static func menuItem(_ entry: WorkbenchWindowEntry?) {
        guard let entry else { return }
        if NSApp.currentEvent?.type == .keyDown, !keyActs(in: entry.window) { return }
        toggle(store: entry.store)
    }

    static func keyActs(in window: NSWindow?) -> Bool {
        let responder = window?.firstResponder
        let focus: FileEditKeys.Focus = responder is CodeTextView ? .editor : responder is any NSTextInputClient ? .typing : .other
        return FileEditKeys.acts(focus: focus, sheet: window?.attachedSheet != nil || NSApp.modalWindow != nil,
                                 composing: (responder as? any NSTextInputClient)?.hasMarkedText() == true)
    }

    /// The file on screen for editing, or done with it.
    static func toggle(store: AppState) {
        if store.fileEditor.isOpen {
            Task { await store.finishEditing() }
        } else if let target = store.editTarget {
            start(target.path, line: target.line, fromReview: target.fromReview, store: store)
        }
    }

    static func controller(for store: AppState) -> CodeEditorController? {
        WorkbenchRegistry.shared.entry(for: store)?.model.codeEditor?.controller
    }

    static func find(_ action: NSTextFinder.Action, store: AppState) { controller(for: store)?.find(action) }
}

/// "Edit": the whole file in this pane; off with the reason when it cannot be changed here.
struct EditFileButton: View {
    @Environment(AppState.self) private var store
    let editability: FileEditability
    var iconOnly = false

    var body: some View {
        Button("Edit", systemImage: "square.and.pencil") { FileEditing.toggle(store: store) }
            .labelStyle(IconOnlyIf(on: iconOnly))
            .fixedSize()
            .disabled(editability.reason != nil || store.fileEditor.isOpening)
            .help(editability.reason ?? String(localized: "Edit this file here (⌘E)"))
            .accessibilityLabel("Edit")
            .accessibilityIdentifier("Edit file")
            .onHover { if $0, editability.reason != nil { store.recheckEditability() } }
    }
}

/// A line's "Edit here": the caret on it. A view of its own: only it reads whether the file can be edited, not every row.
struct EditHereMenuItem: View {
    @Environment(AppState.self) private var store
    let path: String
    /// nil: a line that is not in the file now (a deleted one) — no item.
    let line: Int?
    /// The review's file; nil: the code browser's.
    var file: ChangedFile?

    var body: some View {
        if let line {
            let editability = file.map(store.editability) ?? store.codeBrowser.file.map(AppState.editability) ?? .editable
            Button("Edit here", systemImage: "square.and.pencil") { FileEditing.start(path, line: line, fromReview: file != nil, store: store) }
                .disabled(editability.reason != nil)
                .help(editability.reason ?? String(localized: "Edit the whole file, starting at this line"))
                .accessibilityIdentifier("Edit here")
            Divider()
        }
    }
}
