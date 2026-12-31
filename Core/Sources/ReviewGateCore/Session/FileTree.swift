// MARK: file-tree — docs/PROTOCOL.md §84.4: the folder tree the window shows at its far left. The engine lists one folder at a
// time (`list_dir`); this keeps what it listed, which folders are open, what each is waiting for, and turns that into the
// rows the column draws — with the review's changed files marked on them and rolled up onto their folders.
import Foundation

/// One folder's children as the tree keeps them (a `dir` reply).
public struct FileTreeListing: Sendable, Equatable {
    public var entries: [DirEntry]
    /// Only the first 5 000 of `total` were sent.
    public var truncated: Bool
    public var total: Int
    /// The `state.files.treeVersion` the listing was read at.
    public var treeVersion: Int

    public init(entries: [DirEntry], truncated: Bool = false, total: Int? = nil, treeVersion: Int = 0) {
        self.entries = entries
        self.truncated = truncated
        self.total = total ?? entries.count
        self.treeVersion = treeVersion
    }

    public init(_ reply: DirReply) {
        self.init(entries: reply.entries, truncated: reply.truncated, total: reply.total, treeVersion: reply.treeVersion)
    }

    /// Children the listing left out.
    public var more: Int { truncated ? max(0, total - entries.count) : 0 }
}

/// What a folder waits for: its first listing, or a retry after `list_dir` failed (in words).
public enum FileTreeFolderState: Sendable, Equatable {
    case loading
    case failed(String)
}

/// One row of the column.
public struct FileTreeRow: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        case folder(expanded: Bool)
        case file
        /// A changed file the review has as deleted (`status: "D"`): no longer listed, shown under its folder from `changedFiles`.
        case deletedFile
        /// "N more — use Go to File (⌘P)" under a folder of more than 5 000 children.
        case more(Int)
        /// The folder's children are being read for the first time.
        case loading
        /// `list_dir` failed for this folder: the words and a retry.
        case failed(String)
    }

    /// The entry's path for a folder or a file; for the other kinds the folder's path with a suffix (unique among the rows).
    public var id: String
    /// Repo-relative: the entry's, or for `more` / `loading` / `failed` the folder's.
    public var path: String
    public var name: String
    /// 0 for the root's children.
    public var depth: Int
    public var kind: Kind

    public var isFolder: Bool { if case .folder = kind { true } else { false } }
    public var isExpanded: Bool { if case .folder(true) = kind { true } else { false } }
    /// A file the pane can show (a deleted one opens its diff).
    public var isFile: Bool { kind == .file || kind == .deletedFile }
    /// The arrows stop here (a loading placeholder they pass over).
    public var isSelectable: Bool { kind != .loading }
}

/// The review's mark on a file of the tree.
public struct FileTreeMark: Sendable, Equatable {
    public var status: ChangeStatus
    public var state: FileReviewState
    /// §83.5: the user saved it in the app ("직접 수정").
    public var savedInApp: Bool

    public init(status: ChangeStatus, state: FileReviewState = .pending, savedInApp: Bool = false) {
        self.status = status
        self.state = state
        self.savedInApp = savedInApp
    }
}

/// The review's changed files as the tree marks them (§84.2 "Marking changed files"): each file its status letter, each folder
/// that holds one a dot. A rejected file is left out — its change was taken back.
public struct FileTreeMarks: Sendable, Equatable {
    public private(set) var files: [String: FileTreeMark] = [:]
    /// Folder path → how many marked files are below it.
    public private(set) var folders: [String: Int] = [:]
    /// Folder path ("" = the root) → the names of deleted changed files directly in it.
    public private(set) var deleted: [String: [String]] = [:]

    public init() {}

    public init(changedFiles: [ChangedFile]) {
        for file in changedFiles where file.state != .rejected && !file.path.isEmpty {
            files[file.path] = FileTreeMark(status: file.badgeStatus, state: file.state, savedInApp: file.savedInApp)
            for folder in FileTreePaths.ancestors(of: file.path) { folders[folder, default: 0] += 1 }
            if file.status == .deleted { deleted[FileTreePaths.parent(of: file.path), default: []].append(FileTreePaths.name(of: file.path)) }
        }
        for key in deleted.keys { deleted[key]?.sort { $0.localizedStandardCompare($1) == .orderedAscending } }
    }

    public func file(_ path: String) -> FileTreeMark? { files[path] }
    public func changedBelow(_ folder: String) -> Int { folders[folder] ?? 0 }
}

/// Repo-relative paths as the engine names them: `/`-separated, "" the root.
public enum FileTreePaths {
    public static func child(_ name: String, of folder: String) -> String { folder.isEmpty ? name : folder + "/" + name }

    public static func parent(of path: String) -> String {
        guard let slash = path.lastIndex(of: "/") else { return "" }
        return String(path[..<slash])
    }

    public static func name(of path: String) -> String {
        guard let slash = path.lastIndex(of: "/") else { return path }
        return String(path[path.index(after: slash)...])
    }

    /// The folders `path` is in, outermost first (not the root, not `path` itself): `a/b/c.txt` → `a`, `a/b`.
    public static func ancestors(of path: String) -> [String] {
        var out: [String] = []
        var index = path.startIndex
        while let slash = path[index...].firstIndex(of: "/") {
            out.append(String(path[..<slash]))
            index = path.index(after: slash)
        }
        return out
    }

    /// `path` is `folder` or lies below it ("" holds everything).
    public static func isWithin(_ path: String, _ folder: String) -> Bool {
        folder.isEmpty || path == folder || path.hasPrefix(folder + "/")
    }
}

/// The tree's state as a value: listings, open folders, what each waits for (testable without an engine).
public struct FileTreeModel: Sendable, Equatable {
    public private(set) var listings: [String: FileTreeListing] = [:]
    public private(set) var expanded: Set<String> = []
    /// Keyed by the folder's path ("" = the root).
    public private(set) var folderStates: [String: FileTreeFolderState] = [:]

    public init(expanded: some Sequence<String> = [String]()) {
        self.expanded = Set(expanded.filter { !$0.isEmpty })
    }

    public var rootListing: FileTreeListing? { listings[""] }
    public var rootState: FileTreeFolderState? { folderStates[""] }
    /// What the project remembers: the open folders, sorted.
    public var expandedPaths: [String] { expanded.sorted() }

    /// A folder is on screen when every folder it is in is open.
    public func isVisible(_ folder: String) -> Bool {
        FileTreePaths.ancestors(of: folder).allSatisfy(expanded.contains)
    }

    /// Opens `folder`; true when its children must be asked for (never listed, failed, or listed before `version`).
    public mutating func expand(_ folder: String, version: Int?) -> Bool {
        guard !folder.isEmpty else { return false }
        expanded.insert(folder)
        return needsListing(folder, version: version)
    }

    public mutating func collapse(_ folder: String) {
        expanded.remove(folder)
    }

    /// "모두 접기": `folder` and every open folder below it ("" — all of them).
    public mutating func collapseAll(in folder: String) {
        expanded = expanded.filter { !FileTreePaths.isWithin($0, folder) }
    }

    /// Opens every folder `path` is in; returns those whose children must be asked for, outermost first.
    public mutating func reveal(_ path: String, version: Int?) -> [String] {
        FileTreePaths.ancestors(of: path).filter { expand($0, version: version) }
    }

    /// The folder has no listing yet, a failed one, or one read at another `treeVersion`.
    public func needsListing(_ folder: String, version: Int?) -> Bool {
        guard let listing = listings[folder] else { return true }
        if case .failed = folderStates[folder] { return true }
        if let version, listing.treeVersion != version { return true }
        return false
    }

    /// §84.2: what a changed `treeVersion` asks for again — the root and every open folder on screen, outermost first.
    /// Open folders under a closed one wait until they show again.
    public var refreshPaths: [String] {
        [""] + expanded.filter(isVisible).sorted { a, b in
            let da = a.split(separator: "/").count, db = b.split(separator: "/").count
            return da != db ? da < db : a < b
        }
    }

    /// A request for `folder` went out: a folder never listed shows "loading"; one listed keeps its children meanwhile.
    public mutating func beginLoading(_ folder: String) {
        if listings[folder] == nil { folderStates[folder] = .loading }
    }

    public mutating func apply(_ reply: DirReply) {
        listings[reply.path] = FileTreeListing(reply)
        folderStates[reply.path] = nil
        // Open folders that are no longer in it are gone (a deleted, renamed or now-empty folder) — unless the listing was cut:
        // a folder past the cut is still there.
        guard !reply.truncated else { return }
        let names = Set(reply.entries.filter(\.isDirectory).map(\.name))
        for gone in expanded where FileTreePaths.parent(of: gone) == reply.path && !names.contains(FileTreePaths.name(of: gone)) {
            drop(gone)
        }
    }

    /// `list_dir` refused `folder`: `not_a_folder` drops it with everything below; anything else is that folder's retry.
    public mutating func fail(_ folder: String, code: String?, message: String) {
        if code == "not_a_folder", !folder.isEmpty {
            drop(folder)
        } else {
            folderStates[folder] = .failed(message)
        }
    }

    /// Forgets `folder` and everything below it.
    public mutating func drop(_ folder: String) {
        expanded = expanded.filter { !FileTreePaths.isWithin($0, folder) }
        listings = listings.filter { !FileTreePaths.isWithin($0.key, folder) }
        folderStates = folderStates.filter { !FileTreePaths.isWithin($0.key, folder) }
    }

    /// The rows on screen: the root's children, an open folder's under it (folders first, as the engine sorted them), its
    /// deleted changed files after them, then "N more" when the listing was cut.
    public func rows(marks: FileTreeMarks = FileTreeMarks()) -> [FileTreeRow] {
        var out: [FileTreeRow] = []
        appendChildren(of: "", depth: 0, marks: marks, into: &out)
        return out
    }

    private func appendChildren(of folder: String, depth: Int, marks: FileTreeMarks, into out: inout [FileTreeRow]) {
        if case let .failed(message) = folderStates[folder], !folder.isEmpty {
            out.append(FileTreeRow(id: folder + "\u{0}failed", path: folder, name: "", depth: depth, kind: .failed(message)))
        }
        guard let listing = listings[folder] else {
            if folderStates[folder] == .loading, !folder.isEmpty {
                out.append(FileTreeRow(id: folder + "\u{0}loading", path: folder, name: "", depth: depth, kind: .loading))
            }
            return
        }
        var listed = Set<String>()
        for entry in listing.entries {
            let path = FileTreePaths.child(entry.name, of: folder)
            listed.insert(entry.name)
            if entry.isDirectory {
                let open = expanded.contains(path)
                out.append(FileTreeRow(id: path, path: path, name: entry.name, depth: depth, kind: .folder(expanded: open)))
                if open { appendChildren(of: path, depth: depth + 1, marks: marks, into: &out) }
            } else {
                out.append(FileTreeRow(id: path, path: path, name: entry.name, depth: depth, kind: .file))
            }
        }
        for name in marks.deleted[folder] ?? [] where !listed.contains(name) {
            let path = FileTreePaths.child(name, of: folder)
            out.append(FileTreeRow(id: path, path: path, name: name, depth: depth, kind: .deletedFile))
        }
        if listing.more > 0 {
            out.append(FileTreeRow(id: folder + "\u{0}more", path: folder, name: "", depth: depth, kind: .more(listing.more)))
        }
    }
}

/// The keys of the tree (§84.4): ↑ ↓ move, → opens a folder or steps into it, ← closes it or steps out to its folder, ↩ opens.
public enum FileTreeKey: Sendable { case up, down, left, right, open }

public enum FileTreeKeyAction: Sendable, Equatable {
    case select(String)
    case expand(String)
    case collapse(String)
    /// A file into the pane.
    case open(String)
    /// The "N more" row: Go to File.
    case goToFile
    case retry(String)
    case none
}

public enum FileTreeKeys {
    /// What `key` does with the row `selected` (an id of `rows`) selected; nothing selected, ↑ / ↓ take the first row.
    public static func action(_ key: FileTreeKey, selected: String?, rows: [FileTreeRow]) -> FileTreeKeyAction {
        let selectable = rows.filter(\.isSelectable)
        guard let selected, let index = selectable.firstIndex(where: { $0.id == selected }) else {
            switch key {
            case .down, .up, .right, .left: return selectable.first.map { .select($0.id) } ?? .none
            case .open: return .none
            }
        }
        let row = selectable[index]
        switch key {
        case .down: return index + 1 < selectable.count ? .select(selectable[index + 1].id) : .none
        case .up: return index > 0 ? .select(selectable[index - 1].id) : .none
        case .right:
            guard case let .folder(open) = row.kind else { return .none }
            if !open { return .expand(row.path) }
            // Into the folder: its first child, when it has one on screen.
            if index + 1 < selectable.count, selectable[index + 1].depth > row.depth { return .select(selectable[index + 1].id) }
            return .none
        case .left:
            if row.isExpanded { return .collapse(row.path) }
            let parent = row.isFolder || row.isFile ? FileTreePaths.parent(of: row.path) : row.path
            if row.isFolder || row.isFile, parent.isEmpty { return .none }
            return selectable.contains { $0.id == parent } ? .select(parent) : .none
        case .open:
            switch row.kind {
            case let .folder(open): return open ? .collapse(row.path) : .expand(row.path)
            case .file, .deletedFile: return .open(row.path)
            case .more: return .goToFile
            case .failed: return .retry(row.path)
            case .loading: return .none
            }
        }
    }
}

/// §84.4: how the column fits the window. It sits at the far left, outside the sidebar; where the window cannot hold the
/// column, the sidebar and what the detail needs, one of them steps aside — the column, unless the pane shows a project
/// file (opened from the tree, Go to File, a link) or the user brought the column back: then the sidebar does.
public enum FileTreeColumnFit {
    public static let defaultWidth: Double = 220
    public static let minWidth: Double = 160
    public static let maxWidth: Double = 420
    /// The chat never gets narrower than this beside the column (the classic composer keeps Send, §49.2; a terminal ~50 columns).
    public static let minChat: Double = 400
    /// The diff pane's edge tab with its divider.
    public static let edgeTab: Double = 23
    /// The diff pane beside the chat in a laptop window keeps at least this (`SplitPane.leadingFloor`) …
    public static let diffFloor: Double = 240
    /// … and the chat beside it this (`SplitPane.minTrailing`).
    public static let chatBesideDiff: Double = 380

    /// A width the user dragged to, within the column's limits (whole points).
    public static func clamped(_ width: Double) -> Double { min(max(width.rounded(), minWidth), maxWidth) }

    /// A terminal chat's pane as a drawer still leaves the terminal this much beside it (~46 columns).
    public static let terminalBesideDrawer: Double = 360

    /// What the window's detail area (right of the sidebar) needs: the chat alone, the diff beside the chat, or a terminal
    /// chat's review panel beside 80 columns (else it would be a drawer over the terminal); plus an open inspector.
    /// `drawerOK`: for the column the user browses with, a terminal chat's pane may be the drawer (§57.5) with the terminal
    /// still `terminalBesideDrawer` wide beside it.
    public static func detailNeed(paneOpen: Bool, terminal: Bool, inspector: Double = 0, minTerminal: Double, reviewFloor: Double,
                                  drawerOK: Bool = false) -> Double {
        let base: Double
        if !paneOpen { base = edgeTab + minChat }
        else if terminal { base = edgeTab + reviewFloor + (drawerOK ? terminalBesideDrawer : minTerminal) }
        else { base = edgeTab + diffFloor + chatBesideDiff }
        return base + max(0, inspector)
    }

    public enum Yield: Sendable, Equatable {
        /// Everything fits.
        case none
        /// The column steps aside.
        case tree
        /// The sidebar steps aside so the column stays.
        case sidebar
    }

    /// Who steps aside, and how wide the column shows (never wider than the user's `width`, never narrower than `minWidth`).
    public struct Fit: Sendable, Equatable {
        public var yield: Yield
        public var width: Double
        public init(_ yield: Yield, width: Double) {
            self.yield = yield
            self.width = width
        }
    }

    /// The widest the column can be beside a sidebar `sidebar` wide (0: hidden) and a detail that needs `need`, in a window
    /// `window` wide — its 1 pt edge counted, whole points.
    public static func room(window: Double, sidebar: Double, need: Double) -> Double {
        (window - sidebar - need - 1).rounded(.down)
    }

    /// The column's width while the user drags its edge: within its limits and never so wide the detail gets less than `need`
    /// beside the sidebar shown (`sidebar`, 0: hidden). A window not measured yet (0) leaves the limits alone.
    public static func dragged(_ width: Double, window: Double, sidebar: Double, need: Double) -> Double {
        let width = clamped(width)
        guard window > 0 else { return width }
        return min(width, max(minWidth, room(window: window, sidebar: sidebar, need: need)))
    }

    /// Where the window cannot hold the column at the user's `width`, the sidebar (`sidebar` wide while the user has it shown,
    /// 0: hidden for another reason) and a detail needing `need`: the column first gets narrower, down to `minWidth`; then,
    /// with `prefersTree` (a project file in the pane, or the column brought back), the sidebar steps aside; else the column.
    public static func fit(window: Double, width: Double, sidebar: Double, need: Double, prefersTree: Bool) -> Fit {
        guard window > 0 else { return Fit(.none, width: width) }   // not measured yet
        let beside = room(window: window, sidebar: sidebar, need: need)
        if beside >= minWidth { return Fit(.none, width: min(width, beside)) }
        if prefersTree, sidebar > 0 {
            let alone = room(window: window, sidebar: 0, need: need)
            if alone >= minWidth { return Fit(.sidebar, width: min(width, alone)) }
        }
        return Fit(.tree, width: width)
    }
}

/// The column's words (both apps alike, §84.4).
public enum FileTreeText {
    public static var title: String { String(localized: "Files", bundle: .module) }
    public static var noProject: String { String(localized: "Open a project to see its files", bundle: .module) }
    public static var empty: String { String(localized: "No files git does not ignore", bundle: .module) }
    public static var loading: String { String(localized: "Loading…", bundle: .module) }
    public static var notAFolder: String { String(localized: "This folder is no longer in the project", bundle: .module) }

    /// "N more — use Go to File (⌘P)".
    public static func more(_ count: Int) -> String {
        String(localized: "\(count) more — use Go to File (⌘P)", bundle: .module)
    }

    /// A refusal of `list_dir` in the user's words (nil: not one of its own codes).
    public static func refusal(code: String, detail: String) -> String? {
        switch code {
        case "not_a_folder": return notAFolder
        case "list_dir_failed":
            return detail.isEmpty ? String(localized: "Could not list this folder", bundle: .module)
                : String(localized: "Could not list this folder: \(detail)", bundle: .module)
        case "invalid_path": return String(localized: "This path is outside the project", bundle: .module)
        default: return nil
        }
    }

    static func message(_ error: Error) -> String {
        if let client = error as? EngineClientError {
            if case let .refused(raw, code, paths, _) = client {
                return EngineMessages.refusal(code: code, error: raw, paths: paths)
            }
            return client.userMessage
        }
        return error.localizedDescription
    }
}

/// The window's folder tree (§84.4): the model, the row selected, and the requests that fill it.
@MainActor
@Observable
public final class FileTreeStore {
    public private(set) var model = FileTreeModel()
    /// The row selected (a row id).
    public var selection: String?
    /// The engine answered `unknown_command` (older than §84): the column is left out.
    public private(set) var unsupported = false
    /// The project's engine lists folders: its `state` carries `files` (§84.2) and it never refused `list_dir` as unknown.
    /// Without a project the column shows its empty state.
    public var isAvailable: Bool { root == nil || (hasVersion && !unsupported) }
    /// `state.files` was there in the last snapshot (an older engine never sends it).
    public private(set) var hasVersion = false
    /// Bumped by "모두 접기" and a reveal, so the list scrolls to the selection.
    public private(set) var revealTick = 0
    /// The review's changed files as the rows mark them — built again only when they change, not on every key or redraw.
    public private(set) var marks = FileTreeMarks()

    @ObservationIgnored weak var app: AppState?
    /// The `state.files.treeVersion` last seen (nil: none yet). It can go down — an engine that restarted counts anew.
    @ObservationIgnored public private(set) var seenVersion: Int?
    /// The project root the tree is of.
    @ObservationIgnored public private(set) var root: String?
    /// Per folder, the request in flight (its number): another for it waits for that one; an older reply is dropped.
    @ObservationIgnored private var asked: [String: Int] = [:]
    @ObservationIgnored private var seq = 0
    /// Per folder, the asks in a row that came back at another `treeVersion` than the state's. Kept across refreshes (a refresh
    /// does not start the count over); cleared by a reply at the state's version, a new `treeVersion`, the folder's retry row, a new project.
    @ObservationIgnored private var reasks: [String: Int] = [:]
    /// The changed files `marks` was built from.
    @ObservationIgnored private var marksSource: [ChangedFile] = []
    /// A reply read at another `treeVersion` than the state's asks once more, at most this many times in a row.
    static let maxReasks = 2

    /// Whether a request for `folder` is in flight.
    public func isLoading(_ folder: String) -> Bool { asked[folder] != nil }

    /// The review's changed files now (each state): the marks again when they differ.
    func changedFilesSeen(_ files: [ChangedFile]) {
        guard files != marksSource else { return }
        marksSource = files
        let next = FileTreeMarks(changedFiles: files)
        if next != marks { marks = next }
    }

    public init() {}

    func attach(_ app: AppState) { self.app = app }

    // MARK: Project

    /// A project opened, switched or closed: the tree starts again with that project's open folders.
    func reset(root: String?, expanded: [String], version: Int?) {
        self.root = root
        model = FileTreeModel(expanded: expanded)
        selection = nil
        asked = [:]
        reasks = [:]
        seenVersion = version
        hasVersion = version != nil
        unsupported = false
        marksSource = []
        marks = FileTreeMarks()
        if root != nil, version != nil { refresh() }
    }

    /// `state.files.treeVersion` changed (up, or anew after an engine restart): the root and the open folders again.
    func versionSeen(_ version: Int?) {
        if hasVersion != (version != nil) { hasVersion = version != nil }
        guard root != nil, let version, version != seenVersion else { return }
        seenVersion = version
        reasks = [:]   // a new version: a folder that used up its asks is asked again
        refresh()
    }

    // MARK: Requests

    /// Asks again for the root and every open folder on screen (a new `treeVersion`, the window coming to the front, the
    /// header's refresh). They all go at once: the engine answers them from one git call.
    public func refresh() {
        guard root != nil, hasVersion, !unsupported else { return }
        for path in model.refreshPaths { load(path) }
    }

    /// One folder again — its retry row.
    public func retry(_ folder: String) {
        reasks[folder] = nil
        load(folder)
    }

    /// Asks for `folder` unless a request for it is in flight already (an expand, a reveal and a refresh at once ask once:
    /// a reply read at another version asks again by itself).
    private func load(_ folder: String) {
        guard let app, let root, asked[folder] == nil else { return }
        seq += 1
        let mine = seq
        asked[folder] = mine
        // §78: a folder listed before keeps its rows meanwhile — no write, so no window redraws for a refresh.
        if model.listings[folder] == nil { model.beginLoading(folder) }
        Task { [weak self, weak app] in
            guard let app else { return }
            do {
                let reply = try await app.reply(.listDir(path: folder))
                guard let self, self.root == root, self.asked[folder] == mine else { return }
                guard case var .dir(dir) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
                dir.path = folder   // the folder asked for, however the engine spells it
                self.asked[folder] = nil
                // §78: the same listing again (a refresh with nothing changed) is not written — no redraw, nothing to remember.
                var next = self.model
                next.apply(dir)
                if next != self.model {
                    self.model = next
                    self.persist()
                }
                // §84.2: read at another version than the state holds now (older, or an engine that restarted) — ask again,
                // a few times at most (a state on its way says the same version soon after).
                if let seen = self.seenVersion, dir.treeVersion != seen {
                    let count = self.reasks[folder, default: 0]
                    if count < Self.maxReasks {
                        self.reasks[folder] = count + 1
                        self.load(folder)
                    }
                } else {
                    self.reasks[folder] = nil
                }
            } catch {
                guard let self, self.root == root, self.asked[folder] == mine else { return }
                self.asked[folder] = nil
                let code = (error as? EngineClientError)?.refusalCode
                if code == "unknown_command" {
                    self.unsupported = true   // an engine before §84: no folder tree, quietly
                    return
                }
                self.model.fail(folder, code: code, message: FileTreeText.message(error))
                if code == "not_a_folder" {
                    if let selected = self.selection, FileTreePaths.isWithin(selected, folder) { self.selection = nil }
                    self.persist()
                }
            }
        }
    }

    // MARK: The user's

    public func expand(_ folder: String) {
        if model.expand(folder, version: seenVersion) { load(folder) }
        persist()
    }

    public func collapse(_ folder: String) {
        model.collapse(folder)
        persist()
    }

    public func toggle(_ folder: String) {
        if model.expanded.contains(folder) { collapse(folder) } else { expand(folder) }
    }

    /// "모두 접기" on `folder` (and what is open below it); the folder stays selected.
    public func collapseAll(in folder: String) {
        model.collapseAll(in: folder)
        if let selected = selection, selected != folder, FileTreePaths.isWithin(selected, folder) { selection = folder }
        revealTick &+= 1
        persist()
    }

    /// Selects `path`'s row, opening the folders it is in (the file the pane shows).
    public func reveal(_ path: String) {
        guard root != nil, hasVersion, !unsupported, !path.isEmpty else { return }
        // The column shown again over the same file: it is selected and on screen already — nothing to ask or scroll.
        if selection == path, FileTreePaths.ancestors(of: path).allSatisfy(model.expanded.contains) { return }
        for folder in model.reveal(path, version: seenVersion) { load(folder) }
        selection = path
        revealTick &+= 1
        persist()
    }

    private func persist() {
        guard let app, let root else { return }
        let paths = model.expandedPaths
        var state = AppSettings.projectUIState(root: root, defaults: app.defaults)
        guard state.treeExpanded ?? [] != paths else { return }
        state.treeExpanded = paths
        AppSettings.setProjectUIState(state, root: root, defaults: app.defaults)
    }
}

extension AppState {
    /// §84.4: the tree follows the project — a new one starts it again with the folders open last time; a changed
    /// `state.files.treeVersion` asks for the open folders again.
    func fileTreeSnapshotApplied(previous: ReviewState) {
        let root = state.project?.root
        if root != fileTree.root || state.project?.path != previous.project?.path {
            let saved = root.map { AppSettings.projectUIState(root: $0, defaults: defaults).treeExpanded ?? [] } ?? []
            fileTree.reset(root: root, expanded: saved, version: state.files?.treeVersion)
        } else {
            fileTree.versionSeen(state.files?.treeVersion)
        }
        fileTree.changedFilesSeen(changedFiles)
    }
}
