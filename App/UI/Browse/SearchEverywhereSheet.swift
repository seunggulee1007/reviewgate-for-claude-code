import AppKit
@preconcurrency import SwiftTerm
import SwiftUI
import ReviewGateCore

// MARK: search-everywhere — docs/PROTOCOL.md §65.9: IntelliJ's Search Everywhere (⇧⇧). One palette, the tabs 전체 / 클래스 /
// 파일 / 심볼 (Tab / ⇧Tab switch them; ⌘P opens 파일, ⌥⌘⇧C 클래스, ⌥⌘⇧N 심볼): 파일 is §47 / §65.4's Go to File (`list_files
// {filesOnly}`, `Name.java:120` opens at a line, "Include non-project files" adds git-ignored files), 클래스 `workspace_symbols
// {kinds}`, 심볼 `workspace_symbols`, 전체 the three groups (at most 8 each). An empty field lists the files opened lately in
// this project (Core `RecentFiles`). ↩ opens (a changed file in its diff, any other read-only; Back returns), ⌘↩ opens it
// for editing (§83), Esc closes. The matching and the groups are Core's (`NavFuzzy`, `SearchEverywhere`).

struct SearchEverywhereSheet: View {
    @Environment(AppState.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var rows: [Row] = []
    @State private var selected = 0
    @State private var loading = false
    @State private var error: String?
    /// The last symbols reply (the footer's notes: indexing, the first 100).
    @State private var symbolsReply: WorkspaceSymbolsReply?
    /// Bumped to ask again (the index became ready).
    @State private var requery = 0
    @FocusState private var focused: Bool

    struct Row: Identifiable {
        enum Item { case file(FileItem), symbol(WorkspaceSymbol) }
        let id: Int
        let item: Item
        /// The group title above this row (전체's groups, Recent Files).
        var section: String?
    }

    private struct Key: Equatable {
        let query: String
        let tab: SearchEverywhereTab
        let includeIgnored: Bool
        let requery: Int
    }

    var body: some View {
        @Bindable var browser = store.codeBrowser
        let tab = browser.quickOpenTab
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("Search Everywhere").font(.headline)
                Picker("Tab", selection: $browser.quickOpenTab) {
                    ForEach(SearchEverywhereTab.allCases) { Text(Self.title(of: $0)).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .help("Tab / ⇧Tab switch the tabs — ⌘P opens Files, ⌥⌘⇧C Classes, ⌥⌘⇧N Symbols")
                .accessibilityIdentifier("Search everywhere tabs")
                Spacer(minLength: 4)
                if tab == .all || tab == .files {
                    Toggle("Include non-project files", isOn: $browser.includeIgnored)
                        .toggleStyle(.checkbox)
                        .controlSize(.small)
                        .help("Also search the files git ignores (build output, .env, …) — they open read-only like the others")
                        .accessibilityIdentifier("Search everywhere include ignored")
                }
            }
            .padding(.horizontal, 12).padding(.top, 10)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField(Self.prompt(of: tab), text: $query)
                    .textFieldStyle(.plain)
                    .font(.title3)
                    .focused($focused)
                    .onSubmit { openSelected(edit: false) }
                    .onKeyPress(.downArrow) { move(1); return .handled }
                    .onKeyPress(.upArrow) { move(-1); return .handled }
                    .onKeyPress(keys: [.tab], phases: .down) { press in
                        guard !Self.composing else { return .ignored }   // the IME's Tab while it composes
                        browser.quickOpenTab = tab.step(press.modifiers.contains(.shift) ? -1 : 1)
                        return .handled
                    }
                    .onKeyPress(characters: CharacterSet(charactersIn: "\u{19}"), phases: .down) { _ in   // ⇧Tab arrives as a back-tab
                        guard !Self.composing else { return .ignored }
                        browser.quickOpenTab = tab.step(-1)
                        return .handled
                    }
                    .onExitCommand { dismiss() }
                    .accessibilityIdentifier("Go to file field")
                if loading { ProgressView().controlSize(.small) }
                // ⌘↩: the pick for editing (§83) — a key of the sheet, before the menu's ⌘↩ (Send).
                Button("Open for Editing") { openSelected(edit: true) }
                    .keyboardShortcut(.return, modifiers: .command)
                    .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
            }
            .padding(12)
            Divider()
            results
            Divider()
            footer(tab)
        }
        .frame(width: 680, height: 460)
        .onAppear { focused = true }
        .task(id: Key(query: query, tab: tab, includeIgnored: browser.includeIgnored, requery: requery)) { await search(tab) }
        .onChange(of: store.navIndex?.status) { _, status in
            // §65.3: the list was answered from a partial index — ask again once it is ready.
            if status == .ready, symbolsReply?.index.status == .building { requery += 1 }
        }
        .accessibilityIdentifier("Search everywhere")
    }

    static func title(of tab: SearchEverywhereTab) -> LocalizedStringKey {
        switch tab {
        case .all: "Everything"
        case .classes: "Classes"
        case .files: "Files"
        case .symbols: "Symbols"
        }
    }

    private static func prompt(of tab: SearchEverywhereTab) -> LocalizedStringKey {
        switch tab {
        case .all: "Classes, files and symbols — camel humps work: UsrSvc"
        case .classes: "Class name — camel humps work: UsrSvc, NPE"
        case .files: "Go to file"
        case .symbols: "Symbols in Project"
        }
    }

    // MARK: Rows

    @ViewBuilder
    private var results: some View {
        if let error {
            ContentUnavailableView {
                Label("Nothing found", systemImage: "exclamationmark.triangle")
            } description: {
                Text(verbatim: error)
            } actions: {
                if store.navIndex?.status == .failed {
                    Button("Try Again") { Task { await store.buildNavIndex(full: false); requery += 1 } }
                        .help("Read the project's files for the index again")
                }
            }
            .frame(maxHeight: .infinity)
        } else if rows.isEmpty {
            Text(CodeBrowserText.goToFileQuery(query).name.isEmpty ? "No recent files yet — type a name to search" : "Nothing found")
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollViewReader { proxy in
                List {
                    ForEach(rows) { row in
                        if let section = row.section {
                            Text(verbatim: section).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.top, row.id == 0 ? 0 : 4)
                        }
                        Button { open(row, edit: NSEvent.modifierFlags.contains(.command)) } label: {
                            line(row).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .id(row.id)
                        .listRowBackground(row.id == selected ? Color.accentColor.opacity(0.22) : Color.clear)
                    }
                }
                .listStyle(.plain)
                .onChange(of: selected) { _, index in proxy.scrollTo(index) }
            }
        }
    }

    private func line(_ row: Row) -> some View {
        HStack(spacing: 8) {
            switch row.item {
            case let .file(item):
                let name = (item.path as NSString).lastPathComponent
                let folder = (item.path as NSString).deletingLastPathComponent
                let marks = NavFuzzy.fileMarks(CodeBrowserText.goToFileQuery(query).name, path: item.path)
                Image(systemName: "doc.text").foregroundStyle(.secondary).frame(width: 16)
                Text(NavFuzzy.emphasized(name, offsets: marks.name)).lineLimit(1)
                Text(NavFuzzy.emphasized(folder, offsets: marks.folder)).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                Spacer(minLength: 4)
                if item.changed {
                    Text("In review").font(.caption2.weight(.semibold)).foregroundStyle(.orange).fixedSize()
                        .help("A changed file of the review — it opens in its diff")
                }
                if item.ignored {
                    Text("ignored").font(.caption2.weight(.semibold)).foregroundStyle(.secondary).fixedSize()
                        .help("Git ignores this file — found with Include non-project files")
                }
            case let .symbol(w):
                let s = w.symbol
                Image(systemName: KindIcon.name(s.kind)).foregroundStyle(KindIcon.color(s.kind)).frame(width: 16)
                Text(NavFuzzy.emphasized(s.name, offsets: w.matches)).lineLimit(1)
                if let container = s.container {
                    Text(verbatim: container).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 4)
                Text(verbatim: "\((s.path as NSString).lastPathComponent):\(s.line)")
                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(row.id == selected ? .isSelected : [])
    }

    @ViewBuilder
    private func footer(_ tab: SearchEverywhereTab) -> some View {
        let notes = tab == .files ? [] : NavFuzzy.projectNotes(symbolsReply, index: store.navIndex)
        HStack(spacing: 10) {
            Text("Tab to switch · ↑ ↓ to move · ↩ to open · ⌘↩ to edit · Esc to close").font(.caption).foregroundStyle(.secondary)
            Spacer()
            ForEach(notes, id: \.self) { Text(verbatim: $0).font(.caption).foregroundStyle(.secondary) }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
    }

    // MARK: Requests

    private func search(_ tab: SearchEverywhereTab) async {
        let parsed = CodeBrowserText.goToFileQuery(query)
        let symbolQuery = parsed.line != nil ? parsed.name : query.trimmingCharacters(in: .whitespaces)
        error = nil
        guard !parsed.name.isEmpty else {
            // §65.9: Recent Files (파일: then the engine's empty list — the review's files first).
            let recent = store.codeBrowser.recentPaths.map { FileItem(path: $0, changed: store.changedFile(path: $0) != nil) }
            symbolsReply = nil
            setRows(titled(recent.map(Row.Item.file), String(localized: "Recent Files")))
            guard tab == .files else { return }
            let found = await store.quickOpenFiles(query: "")
            guard !Task.isCancelled else { return }
            let seen = Set(recent.map(\.path))
            setRows(titled(recent.map(Row.Item.file), String(localized: "Recent Files")) + found.filter { !seen.contains($0.path) }.map(Row.Item.file).map { ($0, nil) })
            return
        }
        try? await Task.sleep(for: .milliseconds(tab == .files ? 60 : 80))   // a moment after the typing stops
        guard !Task.isCancelled else { return }
        loading = true
        defer { loading = false }
        let ignored = store.codeBrowser.includeIgnored
        switch tab {
        case .files:
            let found = await store.quickOpenFiles(query: parsed.name, includeIgnored: ignored)
            guard !Task.isCancelled else { return }
            setRows(found.map { (.file($0), nil) })
        case .classes, .symbols:
            let (r, e) = await store.workspaceSymbols(query: symbolQuery, kinds: tab == .classes ? SearchEverywhere.classKinds : nil)
            guard !Task.isCancelled else { return }
            symbolsReply = r
            error = e
            let symbols = (r?.symbols ?? []).filter { tab != .classes || SearchEverywhere.isClass($0.symbol.kind) }
            setRows(symbols.map { (.symbol($0), nil) })
        case .all:
            async let files = store.quickOpenFiles(query: parsed.name, includeIgnored: ignored)
            async let symbols = store.workspaceSymbols(query: symbolQuery)
            let (f, (r, e)) = await (files, symbols)
            guard !Task.isCancelled else { return }
            symbolsReply = r
            error = r == nil ? e : nil
            let groups = SearchEverywhere.allGroups(symbols: r?.symbols ?? [], files: f)
            setRows(titled(groups.classes.map(Row.Item.symbol), String(localized: "Classes"))
                + titled(groups.files.map(Row.Item.file), String(localized: "Files"))
                + titled(groups.symbols.map(Row.Item.symbol), String(localized: "Symbols")))
        }
    }

    private func titled(_ items: [Row.Item], _ title: String) -> [(Row.Item, String?)] {
        items.enumerated().map { ($0.element, $0.offset == 0 ? title : nil) }
    }

    private func setRows(_ items: [(Row.Item, String?)]) {
        rows = items.enumerated().map { Row(id: $0.offset, item: $0.element.0, section: $0.element.1) }
        selected = 0
    }

    /// An IME is composing in the field (its marked text): Tab is the IME's.
    private static var composing: Bool {
        (NSApp.keyWindow?.firstResponder as? NSTextInputClient)?.hasMarkedText() == true
    }

    private func move(_ delta: Int) {
        guard !rows.isEmpty else { return }
        selected = min(max(0, selected + delta), rows.count - 1)
    }

    private func openSelected(edit: Bool) {
        guard rows.indices.contains(selected) else { return }
        open(rows[selected], edit: edit)
    }

    private func open(_ row: Row, edit: Bool) {
        let path: String, line: Int?, column: Int?
        switch row.item {
        case let .file(item): (path, line, column) = (item.path, CodeBrowserText.goToFileQuery(query).line, nil)
        case let .symbol(w): (path, line, column) = (w.symbol.path, w.symbol.line, w.symbol.column)
        }
        dismiss()
        if case let .file(item) = row.item, item.ignored { store.codeBrowser.keepOutOfRecent(path) }   // a .env: opened, not kept
        if edit {
            store.codeBrowser.noteRecent(path)
            FileEditing.start(path, line: line ?? 1, column: column, fromReview: store.changedFile(path: path) != nil, store: store)
        } else {
            // §65.8: a changed file in its diff, any other read-only; Back returns to where you were.
            store.goToFile(path: path, line: line, column: column)
        }
    }
}

/// §65.9: Shift pressed twice in a project window opens Search Everywhere — counted by Core `DoubleShiftDetector` from this
/// window's own key events (a sheet's are another window's: never under a sheet). Another key or modifier, a click, a marked
/// text (an IME composing) or a terminal (its keys are Claude Code's) start over.
@MainActor
final class DoubleShiftMonitor {
    /// Read by `deinit` too (nonisolated): the window's model going away takes its monitor with it.
    nonisolated(unsafe) private var monitor: Any?
    private var detector = DoubleShiftDetector()

    deinit {
        if let monitor { NSEvent.removeMonitor(monitor) }
    }

    func install(window: @escaping @MainActor () -> NSWindow?, open: @escaping @MainActor () -> Void) {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] event in
            MainActor.assumeIsolated {
                guard let self, let mine = window(), event.window === mine else { return }
                if self.counts(event, in: mine) { open() }
            }
            return event
        }
    }

    func remove() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    private func counts(_ event: NSEvent, in window: NSWindow) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting([.capsLock, .function, .numericPad])
        // The type first: `keyCode` raises on a mouse event, and a raise inside the monitor drops the click.
        guard event.type == .flagsChanged, event.keyCode == 56 || event.keyCode == 60,   // kVK_Shift, kVK_RightShift
              flags.isSubset(of: .shift), !Self.keysAreElsewhere(window) else {
            detector.reset()
            return false
        }
        return detector.shift(down: flags.contains(.shift), at: event.timestamp)
    }

    /// A terminal has the keyboard, or an IME is composing in the field that has it.
    private static func keysAreElsewhere(_ window: NSWindow) -> Bool {
        let responder = window.firstResponder
        if responder is TerminalView { return true }
        if let client = responder as? NSTextInputClient, client.hasMarkedText() { return true }
        return false
    }
}
