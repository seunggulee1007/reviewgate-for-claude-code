import SwiftUI
import AppKit
import ReviewGateCore

// MARK: file-tree — docs/PROTOCOL.md §84.5: the project's folders at the window's far left, as VS Code's Explorer shows them.
// Core `FileTreeStore` keeps the listings and the open folders; this draws them, takes the keys and the clicks, and marks the
// review's changed files. A file opens in the pane as Go to File opens it (a changed one in its diff).

/// The column: a header (파일 · refresh · 모두 접기), then the tree or what stands in for it.
struct FileTreeColumn: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var focused: Bool

    var body: some View {
        let tree = store.fileTree
        VStack(spacing: 0) {
            header(tree)
            Divider()
            content(tree)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        // Below the toolbar only: under the title bar the window's own toolbar background stays, the same shade as above the
        // sidebar and the detail (a colour's background otherwise reaches into the title bar).
        .background(Color.cardFill(colorScheme).opacity(0.5), ignoresSafeAreaEdges: [])
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: FileTreeText.title))
        .accessibilityIdentifier("File tree")
    }

    // MARK: Header

    private func header(_ tree: FileTreeStore) -> some View {
        let hasProject = store.projectInfo != nil
        let anyOpen = !tree.model.expanded.isEmpty
        return HStack(spacing: 2) {
            Text(verbatim: FileTreeText.title.uppercased(with: Locale.current))
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .help(store.projectInfo.map { String(localized: "The files of \($0.name), as git sees them — ignored ones are left out") } ?? "")
            Spacer(minLength: 4)
            Button { tree.refresh() } label: { Image(systemName: "arrow.clockwise").font(.caption) }
                .buttonStyle(.icon)
                .disabled(!hasProject)
                .help(hasProject ? String(localized: "Read the folders again — the tree also does when files change and when the window comes to the front")
                      : String(localized: "Open a project first"))
                .accessibilityLabel(Text("Refresh the folder tree"))
                .accessibilityIdentifier("File tree refresh")
            Button { tree.collapseAll(in: "") } label: { Image(systemName: "rectangle.compress.vertical").font(.caption) }
                .buttonStyle(.icon)
                .disabled(!anyOpen)
                .help(anyOpen ? String(localized: "Collapse All") : String(localized: "No folder is open"))
                .accessibilityLabel(Text("Collapse All"))
                .accessibilityIdentifier("File tree collapse all")
        }
        .padding(.leading, 12).padding(.trailing, 6)
        // The sidebar's tab picker row beside it (a segmented control and 8 pt above and below): the two dividers line up.
        .frame(height: 38)
    }

    // MARK: Body

    @ViewBuilder
    private func content(_ tree: FileTreeStore) -> some View {
        if store.projectInfo == nil {
            placeholder(systemImage: "folder", text: FileTreeText.noProject)
        } else if let listing = tree.model.rootListing {
            if listing.entries.isEmpty && store.changedFiles.allSatisfy({ $0.status != .deleted }) {
                placeholder(systemImage: "tray", text: FileTreeText.empty)
            } else {
                FileTreeList(focused: $focused)
            }
        } else if case let .failed(message)? = tree.model.rootState {
            VStack(spacing: 8) {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                Text(verbatim: message)
                    .font(.callout).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                Button("Retry") { tree.retry("") }
                    .controlSize(.small)
                    .help(String(localized: "Ask for the project's folders again"))
                    .accessibilityIdentifier("File tree retry")
            }
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(verbatim: FileTreeText.loading).font(.callout).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .combine)
        }
    }

    private func placeholder(systemImage: String, text: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: systemImage).font(.title2).foregroundStyle(.tertiary)
            Text(verbatim: text)
                .font(.callout).foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// The rows, the keys and the reveal of the file the pane shows.
private struct FileTreeList: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    var focused: FocusState<Bool>.Binding

    var body: some View {
        let tree = store.fileTree
        let marks = store.fileTreeMarks
        let rows = tree.model.rows(marks: marks)
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        FileTreeRowView(row: row, marks: marks, selected: tree.selection == row.id, focused: focused.wrappedValue) {
                            focused.wrappedValue = true
                            act(on: row)
                        }
                        .id(row.id)
                    }
                }
                .padding(.vertical, 4)
            }
            .focusable()
            .focusEffectDisabled()
            .focused(focused)
            .onKeyPress(.downArrow) { key(.down, rows: rows) }
            .onKeyPress(.upArrow) { key(.up, rows: rows) }
            .onKeyPress(.leftArrow) { key(.left, rows: rows) }
            .onKeyPress(.rightArrow) { key(.right, rows: rows) }
            .onKeyPress(.return) { key(.open, rows: rows) }
            .onChange(of: tree.selection) { _, id in
                if let id { proxy.scrollTo(id) }
            }
            .onChange(of: tree.revealTick) { _, _ in
                if let id = tree.selection { withAnimation(.easeInOut(duration: 0.15)) { proxy.scrollTo(id, anchor: .center) } }
            }
            // The file the pane shows is selected, its folders opened (a project file, the one being edited); the review's
            // selected file is selected where it is on screen already.
            .onChange(of: shownPath, initial: true) { _, path in
                if let path { tree.reveal(path) }
            }
            .onChange(of: store.selectedPath) { _, path in
                guard shownPath == nil, let path, rows.contains(where: { $0.id == path }) else { return }
                tree.selection = path
            }
        }
        .accessibilityLabel(Text("Folder tree"))
        .accessibilityHint(Text("↑ ↓ move, → opens a folder, ← closes it, Return opens the file"))
    }

    /// The project file on screen in the pane: the code browser's, else the one being edited.
    private var shownPath: String? {
        store.codeBrowser.selection?.path ?? store.fileEditor.file?.path
    }

    private func key(_ key: FileTreeKey, rows: [FileTreeRow]) -> KeyPress.Result {
        let tree = store.fileTree
        switch FileTreeKeys.action(key, selected: tree.selection, rows: rows) {
        case let .select(id): tree.selection = id
        case let .expand(path): tree.expand(path)
        case let .collapse(path): tree.collapse(path)
        case let .open(path): open(path)
        case .goToFile: store.codeBrowser.quickOpenShown = true
        case let .retry(path): tree.retry(path)
        case .none: return key == .open ? .ignored : .handled
        }
        return .handled
    }

    /// A click: a folder opens or closes, a file opens in the pane.
    private func act(on row: FileTreeRow) {
        let tree = store.fileTree
        if row.isSelectable, row.isFolder || row.isFile { tree.selection = row.id }
        switch row.kind {
        case .folder: tree.toggle(row.path)
        case .file, .deletedFile: open(row.path)
        case .more: store.codeBrowser.quickOpenShown = true
        case .failed: tree.retry(row.path)
        case .loading: break
        }
    }

    /// As Go to File opens it: a changed file in its diff, any other read-only in the pane.
    private func open(_ path: String) {
        store.goToFile(path: path)
    }
}

/// One row: indentation, chevron, icon, name, the review's mark; its menu.
private struct FileTreeRowView: View {
    @Environment(AppState.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let row: FileTreeRow
    let marks: FileTreeMarks
    let selected: Bool
    let focused: Bool
    let action: () -> Void
    @State private var hovered = false

    private static let indent: CGFloat = 12

    var body: some View {
        Button(action: action) { label }
            .buttonStyle(.plain)
            .background(background)
            .onHover { inside in if hovered != inside { hovered = inside } }
            .help(help)
            .contextMenu { menu }
            .onDrag {
                // As a changed file's row: dropped on the message box it becomes a mention.
                guard row.kind == .file || row.isFolder, let root = store.projectURL else { return NSItemProvider() }
                return NSItemProvider(object: root.appendingPathComponent(row.path) as NSURL)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: accessibilityText))
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("File tree row \(row.id)")
    }

    // MARK: Label

    private var label: some View {
        HStack(spacing: 4) {
            switch row.kind {
            case let .folder(open):
                Image(systemName: "chevron.right")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .frame(width: 10)
                Image(systemName: open ? "folder.fill" : "folder")
                    .font(.system(size: 12))
                    .foregroundStyle(FileTreeIcon.folderTint)
                    .frame(width: 16)
                name(row.name, color: .primary)
                Spacer(minLength: 4)
                if folderChanged > 0 {
                    Circle().fill(Color.orange.opacity(0.85)).frame(width: 6, height: 6)
                        .padding(.trailing, 4)
                }
            case .file, .deletedFile:
                Color.clear.frame(width: 10)
                let icon = FileTreeIcon.for(name: row.name)
                Image(systemName: icon.symbol)
                    .font(.system(size: 11))
                    .foregroundStyle(row.kind == .deletedFile ? Color.secondary : icon.tint)
                    .frame(width: 16)
                name(row.name, color: nameColor)
                    .strikethrough(row.kind == .deletedFile, color: .red.opacity(0.7))
                Spacer(minLength: 4)
                if let mark {
                    if mark.savedInApp {
                        Image(systemName: "square.and.pencil").font(.system(size: 10)).foregroundStyle(.secondary)
                    }
                    Text(verbatim: mark.status.rawValue)
                        .font(.caption2.weight(.bold).monospaced())
                        .foregroundStyle(Self.statusColor(mark.status))
                        .opacity(mark.state == .accepted ? 0.6 : 1)
                        .frame(width: 12)
                        .padding(.trailing, 4)
                }
            case let .more(count):
                Color.clear.frame(width: 10)
                Image(systemName: "ellipsis.circle").font(.system(size: 11)).foregroundStyle(.secondary).frame(width: 16)
                Text(verbatim: FileTreeText.more(count))
                    .font(.callout).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            case .loading:
                Color.clear.frame(width: 10)
                ProgressView().controlSize(.mini).frame(width: 16)
                Text(verbatim: FileTreeText.loading).font(.callout).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            case let .failed(message):
                Color.clear.frame(width: 10)
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10)).foregroundStyle(.orange).frame(width: 16)
                Text(verbatim: message)
                    .font(.callout).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 4)
                Text("Retry").font(.caption.weight(.semibold)).foregroundStyle(Color.accentColor).padding(.trailing, 4)
            }
        }
        .padding(.leading, 6 + CGFloat(row.depth) * Self.indent)
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func name(_ text: String, color: Color) -> some View {
        Text(verbatim: text)
            .font(.callout)
            .foregroundStyle(color)
            .lineLimit(1)
            .truncationMode(.middle)
    }

    private var background: some View {
        RoundedRectangle(cornerRadius: 4)
            .fill(selected ? (focused ? Color.accentColor.opacity(colorScheme == .dark ? 0.45 : 0.25) : Color.primary.opacity(0.10))
                  : Color.primary.opacity(hovered ? (colorScheme == .dark ? 0.07 : 0.05) : 0))
            .padding(.horizontal, 4)
    }

    // MARK: Marks

    private var mark: FileTreeMark? { row.isFile ? marks.file(row.path) : nil }
    private var folderChanged: Int { row.isFolder ? marks.changedBelow(row.path) : 0 }

    private var nameColor: Color {
        guard let mark else { return .primary }
        if row.kind == .deletedFile { return .secondary }
        return Self.statusColor(mark.status)
    }

    /// As the review's list colours its letters.
    static func statusColor(_ status: ChangeStatus) -> Color {
        switch status {
        case .added: .green
        case .modified: .orange
        case .deleted: .red
        case .renamed: .blue
        case .other: .secondary
        }
    }

    private var help: String {
        switch row.kind {
        case .folder:
            let changed = folderChanged
            return changed > 0 ? String(localized: "\(row.path) — \(changed) changed files inside") : row.path
        case .file, .deletedFile:
            guard let mark else { return row.path }
            var parts = [row.path, ReviewSpeech.status(mark.status), ReviewSpeech.state(mark.state)]
            if mark.savedInApp { parts.append(ReviewProvenanceText.editedBadge) }
            return parts.joined(separator: " · ")
        case .more: return String(localized: "This folder has more files than the tree shows — find them with Go to File (⌘P)")
        case .loading: return FileTreeText.loading
        case let .failed(message): return message + " — " + String(localized: "Click to try again")
        }
    }

    private var accessibilityText: String {
        switch row.kind {
        case let .folder(open):
            let state = open ? String(localized: "Expanded") : String(localized: "Collapsed")
            return [String(localized: "Folder \(row.name)"), state, folderChanged > 0 ? String(localized: "\(folderChanged) changed files inside") : nil]
                .compactMap { $0 }.joined(separator: ", ")
        case .file, .deletedFile:
            return [row.name, mark.map { ReviewSpeech.status($0.status) }, mark.map { ReviewSpeech.state($0.state) }].compactMap { $0 }.joined(separator: ", ")
        case let .more(count): return FileTreeText.more(count)
        case .loading: return FileTreeText.loading
        case let .failed(message): return message
        }
    }

    // MARK: Menu

    private var absolutePath: String? {
        guard let root = store.projectInfo?.root ?? store.projectURL?.path else { return nil }
        return (root as NSString).appendingPathComponent(row.path)
    }

    @ViewBuilder
    private var menu: some View {
        if row.isFolder || row.isFile {
            let absolute = absolutePath
            let onDisk = absolute.map { FileManager.default.fileExists(atPath: $0) } ?? false
            if row.isFile {
                let deleted = row.kind == .deletedFile
                Button("Edit", systemImage: "square.and.pencil") {
                    FileEditing.start(row.path, line: 1, fromReview: store.changedFile(path: row.path) != nil, store: store)
                }
                .keyboardShortcut("e", modifiers: .command)
                .disabled(deleted)
                .help(deleted ? FileEditorText.deleted : String(localized: "Edit this file here in the app (⌘E)"))
                Divider()
            }
            Button("Reveal in Finder", systemImage: "folder") {
                if let absolute { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: absolute)]) }
            }
            .disabled(!onDisk)
            .help(onDisk ? String(localized: "Show it in a Finder window") : String(localized: "It is not on disk any more"))
            Button("Copy Path", systemImage: "doc.on.doc") { if let absolute { Clipboard.copy(absolute) } }
                .help(String(localized: "Copy the full path"))
            Button("Copy Relative Path") { Clipboard.copy(row.path) }
                .help(String(localized: "Copy the path from the project's folder"))
            if row.isFolder {
                Divider()
                let anyOpen = store.fileTree.model.expanded.contains { FileTreePaths.isWithin($0, row.path) }
                Button("Collapse All", systemImage: "rectangle.compress.vertical") { store.fileTree.collapseAll(in: row.path) }
                    .disabled(!anyOpen)
                    .help(anyOpen ? String(localized: "Close this folder and every folder open inside it") : String(localized: "No folder is open here"))
            }
        } else if case .failed = row.kind {
            Button("Retry") { store.fileTree.retry(row.path) }
                .help(String(localized: "Ask for this folder again"))
        } else if case .more = row.kind {
            Button("Go to File") { store.codeBrowser.quickOpenShown = true }
                .help(String(localized: "Find any file of the project by name (⌘P)"))
        }
    }
}

/// SF Symbols for the tree's files, with a few tints by kind (the colours hold in both themes).
enum FileTreeIcon {
    struct Icon { let symbol: String; let tint: Color }

    static let folderTint = Color(red: 0.42, green: 0.62, blue: 0.95)

    static func `for`(name: String) -> Icon {
        let lower = name.lowercased()
        let ext = (lower as NSString).pathExtension
        switch lower {
        case "dockerfile", "makefile", ".gitignore", ".gitattributes", ".editorconfig", ".env", ".npmrc", ".nvmrc":
            return Icon(symbol: "gearshape", tint: .gray)
        case "license", "licence", "license.md", "license.txt":
            return Icon(symbol: "checkmark.seal", tint: .gray)
        default: break
        }
        switch ext {
        case "swift": return Icon(symbol: "swift", tint: .orange)
        case "js", "mjs", "cjs", "jsx": return Icon(symbol: "curlybraces", tint: .yellow)
        case "ts", "mts", "cts", "tsx": return Icon(symbol: "curlybraces", tint: Color(red: 0.25, green: 0.55, blue: 0.95))
        case "json", "jsonc", "json5": return Icon(symbol: "curlybraces.square", tint: .yellow)
        case "java", "kt", "kts", "scala", "groovy": return Icon(symbol: "cup.and.saucer", tint: Color(red: 0.93, green: 0.45, blue: 0.25))
        case "py", "pyi": return Icon(symbol: "chevron.left.forwardslash.chevron.right", tint: Color(red: 0.30, green: 0.55, blue: 0.85))
        case "go": return Icon(symbol: "chevron.left.forwardslash.chevron.right", tint: .cyan)
        case "rs": return Icon(symbol: "gearshape.2", tint: .orange)
        case "rb", "php", "c", "h", "cc", "cpp", "hpp", "m", "mm", "cs", "lua", "dart", "ex", "exs", "clj":
            return Icon(symbol: "chevron.left.forwardslash.chevron.right", tint: .purple)
        case "html", "htm", "xml", "vue", "svelte", "jsp", "erb", "hbs": return Icon(symbol: "chevron.left.slash.chevron.right", tint: .orange)
        case "css", "scss", "sass", "less": return Icon(symbol: "paintbrush", tint: .pink)
        case "md", "markdown", "mdx", "rst", "adoc": return Icon(symbol: "doc.richtext", tint: Color(red: 0.40, green: 0.65, blue: 0.95))
        case "txt", "log", "csv", "tsv": return Icon(symbol: "doc.text", tint: .secondary)
        case "yml", "yaml", "toml", "ini", "conf", "cfg", "properties", "plist", "gradle", "env", "xcconfig", "editorconfig":
            return Icon(symbol: "gearshape", tint: .gray)
        case "sh", "zsh", "bash", "fish", "ps1", "bat", "cmd": return Icon(symbol: "terminal", tint: .green)
        case "sql", "db", "sqlite": return Icon(symbol: "cylinder", tint: .teal)
        case "png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "icns", "heic", "bmp", "tiff": return Icon(symbol: "photo", tint: .purple)
        case "pdf": return Icon(symbol: "doc.richtext", tint: .red)
        case "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "jar", "war": return Icon(symbol: "doc.zipper", tint: .brown)
        case "lock", "lockb": return Icon(symbol: "lock", tint: .gray)
        case "xcstrings", "strings", "po": return Icon(symbol: "character.bubble", tint: .teal)
        default: return Icon(symbol: "doc", tint: .secondary)
        }
    }
}
