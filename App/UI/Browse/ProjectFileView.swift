import SwiftUI
import AppKit
import ReviewGateCore

// MARK: code-browser — docs/PROTOCOL.md §47: any file of the project, read-only in the diff pane (Go to File ⌘P, a Find in
// Project result, a link to a file). The full file's rows (`FullFilePane`) without the review's marks: line numbers, syntax
// colours as one document, wrap or one shared sideways scroll (`DiffLinesList`), find (⌘F / ⌥⌘F, `DiffFindBar`), a row's
// copy items, "Open in Editor" at the clicked line and "Find in Project" for the line's identifiers.

/// The project file `store.codeBrowser` holds, scrolled to the line it was opened at.
struct ProjectFileView: View, Equatable {
    /// It takes nothing from outside: the window drawing itself again (opening the editor does, several times) must not draw the
    /// file's rows again, a second each time for 20 000 lines.
    nonisolated static func == (a: Self, b: Self) -> Bool { true }

    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(DiffCodeMetrics.wrapLinesKey) private var wrapLines = true

    @State private var find = DiffFindModel()
    @State private var highlighted: [AttributedString]?
    @State private var maxColumns = 0
    /// The row last clicked (Open in Editor goes there); nil = the line the file was opened at.
    @State private var clickedLine: Int?
    /// What the list scrolls to on `scrollTick`: the opened line, or find's current match.
    @State private var scrollKey: String?
    @State private var scrollColumn: Int?
    @State private var scrollTick = 0
    @State private var keysCache = ProjectFileKeysCache()
    /// MARK: code-nav (§62): what "Open in" opens, looked up when another file shows. Looked up while drawing it would read the review's
    /// files, and every change of those (a save) would draw all the rows again.
    @State private var preferredEditor = ExternalEditor.systemDefault

    var body: some View {
        let browser = store.codeBrowser
        VStack(spacing: 0) {
            if let selection = browser.selection {
                header(selection.path, file: browser.file)
                Divider()
                if DiagnosticsFiles.isBuilt(selection.path) { BuildCheckBar(narrow: false) }   // MARK: diagnostics (§85.5)
                if let file = browser.file, file.truncated, !file.isBinary {
                    truncatedBanner(file)
                    Divider()
                }
                content(selection, file: browser.file, error: browser.loadError)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("Project file view")
        .onChange(of: browser.selection?.path, initial: true) { _, _ in
            preferredEditor = ExternalEditor.preferred(for: store)
            clickedLine = nil
            find.close()
        }
        // The opened line comes into view once its rows exist (the List needs a moment after the lines arrive).
        .task(id: RevealKey(tick: browser.selection?.tick ?? 0, loaded: browser.file?.path != nil && browser.file?.path == browser.selection?.path)) {
            guard let selection = browser.selection, let file = browser.file, file.path == selection.path,
                  let line = selection.line, !file.lines.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(80))
            guard !Task.isCancelled else { return }
            scrollKey = Self.lineKey(min(line, file.lines.count))
            scrollColumn = nil
            scrollTick += 1
        }
        .onChange(of: find.scrollTick) { _, _ in
            scrollKey = find.state.currentKey
            scrollColumn = find.currentColumn
            scrollTick += 1
        }
        .task(id: HighlightKey(path: browser.file?.path, lineCount: browser.file?.lines.count ?? -1, size: browser.file?.size ?? -1,
                               dark: colorScheme == .dark)) {
            highlighted = nil
            guard let file = browser.file, !file.isBinary, !file.lines.isEmpty else { return }
            let language = await SyntaxHighlighter.shared.language(forPath: file.path)
            let result = await SyntaxHighlighter.shared.highlightDocument(file.lines.joined(separator: "\n"), language: language,
                                                                          dark: colorScheme == .dark)
            guard !Task.isCancelled else { return }
            highlighted = result
        }
        .task(id: ColumnsKey(path: browser.file?.path, lines: browser.file?.lines.count ?? -1, wrap: wrapLines)) {
            guard !wrapLines, let lines = browser.file?.lines else { return }
            let widest = await Task.detached(priority: .utility) { DiffLineText.maxColumns(lines) }.value
            guard !Task.isCancelled else { return }
            maxColumns = widest
        }
        // MARK: diagnostics (§85.1): the file on disk is checked when it shows, is read again, or is no longer edited.
        .task(id: ViewedKey(path: browser.file?.path, size: browser.file?.size ?? -1, lines: browser.file?.lines.count ?? -1,
                            turns: store.hudTurnCount, edited: store.fileEditor.file?.path)) {
            guard let path = browser.file?.path, store.fileEditor.file?.path != path else { return }
            store.checkViewedFile(path)
        }
        // A turn's end may have changed the file on disk: read it again (the lines on screen stay until it answers).
        .onChange(of: store.hudTurnCount) { _, _ in Task { await store.reloadProjectFile() } }
    }

    private struct ViewedKey: Equatable {
        let path: String?
        let size: Int
        let lines: Int
        let turns: Int
        let edited: String?
    }

    private struct RevealKey: Equatable {
        let tick: Int
        let loaded: Bool
    }

    private struct HighlightKey: Equatable {
        let path: String?
        let lineCount: Int
        let size: Int
        let dark: Bool
    }

    private struct ColumnsKey: Equatable {
        let path: String?
        let lines: Int
        let wrap: Bool
    }

    // MARK: Header

    /// The name beside its buttons; in a narrow pane they go on a line of their own, so the name stays readable.
    private func header(_ path: String, file: ProjectFileReply?) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                title(path, file: file)
                actions(path, file: file, narrow: false)
                backButton
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    title(path, file: file)
                    backButton
                }
                HStack(spacing: 8) { actions(path, file: file, narrow: true) }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    @ViewBuilder
    private func title(_ path: String, file: ProjectFileReply?) -> some View {
        let folder = (path as NSString).deletingLastPathComponent
        CodeNavHistoryButtons()   // MARK: code-nav (§62): Back / Forward over the jumps
        Image(systemName: "doc.text").foregroundStyle(.secondary)
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: (path as NSString).lastPathComponent).font(.callout.weight(.medium)).lineLimit(1).truncationMode(.middle)
                .textSelection(.enabled)
            if !folder.isEmpty {
                Text(verbatim: folder).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
            }
        }
        .help(path)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let file, !file.isBinary {
            Text("\(file.lines.count) lines")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .fixedSize()
        }
    }

    private var backButton: some View {
        Button("Back to review", systemImage: "arrow.uturn.left") { store.closeProjectFile() }
            .fixedSize()
            .help("Close the file and show the review again")
            .accessibilityIdentifier("Back from project file")
    }

    @ViewBuilder
    private func actions(_ path: String, file: ProjectFileReply?, narrow: Bool) -> some View {
        GuideBrowserLink(path: path)   // MARK: guide (§79.7): a review file's guide is read in the review's diff
        // MARK: diagnostics (§85.2): the file's problems; a row of the list goes to its line.
        DiagnosticsSummary(path: path, narrow: narrow) { problem in go(to: problem, in: file) }
        // MARK: file-edit (§83): its reason when it cannot be edited; Open in Editor is in the same row.
        if let file { EditFileButton(editability: AppState.editability(of: file)) }
        Button("Copy path", systemImage: "doc.on.doc") { DiffLineCopyMenuItems.copy(path) }
            .labelStyle(.iconOnly)
            .fixedSize()
            .help("Copy path")
            .accessibilityIdentifier("Copy project file path")
        Button("Reload", systemImage: "arrow.clockwise") { Task { await store.reloadProjectFile() } }
            .labelStyle(.iconOnly)
            .fixedSize()
            .disabled(store.codeBrowser.isLoading)
            .help("Read the file again")
            .accessibilityIdentifier("Reload project file")
        Toggle("Wrap lines", systemImage: "arrow.turn.down.left", isOn: $wrapLines)
            .toggleStyle(.button)
            .labelStyle(.iconOnly)
            .fixedSize()
            .help("Wrap long lines — turn off to keep each on one line and scroll sideways")
            .accessibilityIdentifier("Wrap lines")
        Button("Find in file", systemImage: "magnifyingglass") { find.open() }
            .labelStyle(.iconOnly)
            .fixedSize()
            .disabled(file == nil || file?.isBinary == true)
            .help("Find in file (⌘F)")
            .accessibilityIdentifier("Find in project file")
        openInEditor(path).labelStyle(IconOnlyIf(on: narrow))
    }

    private func truncatedBanner(_ file: ProjectFileReply) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text("Only the first \(file.lines.count) lines are shown (\(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))) — open it in the editor for the rest")
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            openInEditor(file.path)
                .controlSize(.small)
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color.orange.wash(colorScheme, light: 0.12, dark: 0.20))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("Project file truncated banner")
    }

    // MARK: Open in Editor

    /// Split button: the remembered editor as the primary action, every installed editor in the menu (as the diff's).
    private func openInEditor(_ path: String) -> some View {
        let editors = ExternalEditor.installed
        let preferred = preferredEditor
        return Menu {
            ForEach(editors) { editor in
                Button(editor.title, systemImage: editor.systemImage) { open(path, line: editorLine, in: editor) }
            }
        } label: {
            Label(preferred == .finder || preferred == .systemDefault ? String(localized: "Open in Editor") : preferred.title, systemImage: "arrow.up.forward.app")
        } primaryAction: {
            open(path, line: editorLine, in: preferred)
        }
        .menuStyle(.button)
        .fixedSize()
        .help("Open in Editor")
        .accessibilityIdentifier("Open project file in editor")
    }

    private var editorLine: Int { clickedLine ?? store.codeBrowser.selection?.line ?? 1 }

    private func open(_ path: String, line: Int, in editor: ExternalEditor) {
        guard let root = store.projectInfo?.root else { return }
        editor.open((root as NSString).appendingPathComponent(path), line: line)
        preferredEditor = editor   // remembered as the one to use
    }

    // MARK: Body

    @ViewBuilder
    private func content(_ selection: CodeBrowserSelection, file: ProjectFileReply?, error: String?) -> some View {
        if let error {
            ContentUnavailableView("Could not load file", systemImage: "exclamationmark.triangle", description: Text(verbatim: error))
                .frame(maxHeight: .infinity)
        } else if let file, file.path == selection.path {
            if file.isBinary {
                ContentUnavailableView("Binary file", systemImage: "doc.zipper",
                                       description: Text("No textual view is available for this file."))
                    .frame(maxHeight: .infinity)
            } else if file.lines.isEmpty {
                ContentUnavailableView("Empty file", systemImage: "doc")
                    .frame(maxHeight: .infinity)
            } else {
                lines(file, target: clickedLine ?? selection.line)
                    .diffFind(find, rows: { Self.findRows(file) }, rowsKey: AnyHashable(FindRowsKey(path: file.path, count: file.lines.count, size: file.size)),
                              tick: model.diffFindTick)
                    .codeNavigation(path: file.path, view: .projectFile)   // MARK: code-nav (§62)
            }
        } else {
            VStack(spacing: 8) {
                ProgressView()
                Text("Loading file…").font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private struct FindRowsKey: Hashable {
        let path: String
        let count: Int
        let size: Int
    }

    private func lines(_ file: ProjectFileReply, target: Int?) -> some View {
        let editor = preferredEditor
        let shown = store.diagnostics.marks(for: file.path)   // MARK: diagnostics (§85.2)
        let marks = Dictionary(grouping: shown.diagnostics, by: \.line), dimmed = shown.dimmedSources
        return DiffLinesList(wrap: wrapLines, maxColumns: maxColumns, gutter: DiffCodeMetrics.fileGutter, resetKey: AnyHashable(file.path),
                             scrollTarget: scrollKey, scrollTick: scrollTick, scrollColumn: scrollColumn) {
            // The rows' ids are the ForEach's own (the line keys find and the scroll go to): a `.id()` on each row would make
            // the List build all 20 000 rows to learn their ids — only the rows on screen are built this way.
            ForEach(keysCache.keys(count: file.lines.count), id: \.self) { key in
                let number = Self.number(key)
                row(number, text: file.lines[number - 1], path: file.path, target: number == target, editor: editor,
                    marks: marks[number] ?? [], dimmed: dimmed)
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
            }
        }
    }

    private func row(_ number: Int, text: String, path: String, target: Bool, editor: ExternalEditor,
                     marks: [Diagnostic], dimmed: Set<String>) -> some View {
        let key = Self.lineKey(number)
        let line = DiffLine(id: number, kind: .context, oldNo: nil, newNo: number, text: text)
        let worst = marks.map(\.severity).min()
        let faint = !marks.isEmpty && marks.allSatisfy { dimmed.contains($0.source) }   // §85.10: each source dims apart
        return HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(verbatim: String(number))
                .font(DiffRow.font)
                .foregroundStyle(target ? Color.primary : Color.secondary)
                .frame(width: DiffRow.gutterWidth, alignment: .trailing)
                // MARK: diagnostics (§85.2): the line's worst problem, its messages on hover.
                .overlay(alignment: .leading) {
                    if let worst {
                        Circle().fill(Self.color(worst)).frame(width: 6, height: 6).opacity(faint ? 0.4 : 1).padding(.leading, 2)
                    }
                }
                .helpIfPresent(marks.isEmpty ? nil : DiagnosticsText.hover(marks))
                .padding(.trailing, 6)
            Text(verbatim: target ? "›" : " ")
                .font(DiffRow.font)
                .foregroundStyle(Color.accentColor)
                .frame(width: 16)
            DiffCodeText(text: text, styled: Self.underlined(styled(line, base: highlight(number - 1), key: key), text: text, number: number,
                                                             marks: marks, dimmed: dimmed), navLine: number)
                .helpIfPresent(marks.isEmpty ? nil : DiagnosticsText.hover(marks))
                .font(DiffRow.font)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(target ? Color.accentColor.wash(colorScheme, light: 0.10, dark: 0.18) : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture {
            clickedLine = number
            store.codeNav.caret = CodeNavLocation(view: .projectFile, path: path, line: number)   // MARK: code-nav (§62)
        }
        .contextMenu { rowMenu(line, path: path, editor: editor) }
    }

    @ViewBuilder
    private func rowMenu(_ line: DiffLine, path: String, editor: ExternalEditor) -> some View {
        EditHereMenuItem(path: path, line: line.newNo)   // MARK: file-edit (§83)
        CodeNavMenuItems(line: line.newNo, text: line.text)   // MARK: code-nav (§62)
        DiffLineCopyMenuItems(line: line, path: path)
        Divider()
        Button(editor == .finder ? String(localized: "Reveal in Finder") : String(localized: "Open in \(editor.title) at This Line"),
               systemImage: editor.systemImage) {
            clickedLine = line.newNo
            open(path, line: line.newNo ?? 1, in: editor)
        }
        let words = CodeBrowserText.identifiers(in: line.text)
        if !words.isEmpty {
            Menu("Find in Project") {
                ForEach(words, id: \.self) { word in
                    Button(word) { Task { await store.searchProject(word: word) } }
                }
            }
        }
    }

    private func highlight(_ index: Int) -> AttributedString? {
        guard let highlighted, highlighted.indices.contains(index) else { return nil }
        return highlighted[index]
    }

    /// The row's text with find matches marked (as the full file's rows).
    private func styled(_ line: DiffLine, base: AttributedString?, key: String) -> AttributedString {
        let query = find.activeQuery
        let ranges = query.isEmpty ? [] : DiffFind.ranges(of: query, in: DiffLineText.shown(line.text).text)
        return DiffLineText.styled(line, base: base, emphasis: nil, find: ranges,
                                   findColor: Color.yellow.opacity(find.isCurrent(key) ? 0.85 : 0.45))
    }

    // MARK: diagnostics (§85.2)

    private static func color(_ severity: DiagnosticSeverity) -> Color {
        switch severity {
        case .error: .red
        case .warning: .yellow
        case .info: .secondary
        }
    }

    /// The line's problems underlined in their colour (their place as the editor finds it, `DiagnosticPlace`).
    private static func underlined(_ styled: AttributedString, text: String, number: Int, marks: [Diagnostic], dimmed: Set<String>) -> AttributedString {
        guard !marks.isEmpty else { return styled }
        var out = styled
        let line = text as NSString, index = TextLineIndex(line)
        let chars = String(out.characters), units = chars.utf16
        for mark in marks where mark.severity != .info {
            var one = mark
            one.line = 1
            (one.endLine, one.endColumn) = mark.endLine == number ? (1, mark.endColumn) : (1, line.length + 1)
            guard let range = DiagnosticPlace.range(of: one, in: line, lines: index), NSMaxRange(range) <= units.count,
                  let lo = units.index(units.startIndex, offsetBy: range.location).samePosition(in: chars),
                  let hi = units.index(units.startIndex, offsetBy: NSMaxRange(range)).samePosition(in: chars),
                  let at = Range<AttributedString.Index>(lo..<hi, in: out) else { continue }
            out[at].swiftUI.underlineStyle = Text.LineStyle(pattern: .solid, color: color(mark.severity).opacity(dimmed.contains(mark.source) ? 0.4 : 1))
        }
        return out
    }

    /// A problem of the list: its line in view, at its column when lines are not wrapped.
    private func go(to problem: Diagnostic, in file: ProjectFileReply?) {
        guard let file, problem.line >= 1, problem.line <= file.lines.count else { return }
        let text = file.lines[problem.line - 1]
        clickedLine = problem.line
        scrollKey = Self.lineKey(problem.line)
        scrollColumn = DiffLineText.columns(String(text.utf16.prefix(max(0, problem.column - 1))) ?? "")
        scrollTick += 1
    }

    // MARK: Keys

    static func lineKey(_ number: Int) -> String { "P\(number)" }

    /// The line number of a `lineKey`.
    static func number(_ key: String) -> Int { Int(key.dropFirst()) ?? 1 }

    static func findRows(_ file: ProjectFileReply) -> [DiffFind.Row] {
        file.lines.enumerated().map { DiffFind.Row(key: lineKey($0.offset + 1), text: $0.element) }
    }
}

/// The line keys of a file of `count` lines, built once per line count instead of per body.
@MainActor
final class ProjectFileKeysCache {
    private var cached: [String] = []

    func keys(count: Int) -> [String] {
        if cached.count != count { cached = count > 0 ? (1...count).map(ProjectFileView.lineKey) : [] }
        return cached
    }
}
